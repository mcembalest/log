import type { IncomingMessage } from "node:http";
import { conf } from "../server/config.ts";
import { sameOrigin, tokenFile } from "../server/origin.ts";
import { MEMBRANE_THREADS, TODO_ORGAN_THREADS } from "../server/organs.ts";
import { namedTodos, ownerId, todoLine, type TodoItem } from "../todos/todos.ts";
import { configure, defineDoc, type AgentChange, type ConversationId } from "@earendil-works/pi-durable";
import {
	ArtifactIndex,
	markIndexChanged,
	EVENT,
	THIRD,
	thirdInput,
	USER,
	type ArtifactDoc,
	type ArtifactEntry,
	type ArtifactIndexDoc,
	type ArtifactVersion,
	type ArtifactWriter,
	type RoomEntry,
} from "./docs.ts";
import type { DroppedNotes } from "./notes.ts";
import { addressMap, addressOf, aliasId, idAtAddress } from "./address.ts";

export type RoomMember = {
	id: number;
	kind: "room" | "artifact";
	title: string;
	type?: string;
	how: "home";
};

export type RoomDoc = {
	title: string;
	home: number | null;
	members: RoomMember[];
};

export type ThingLike = { id: number; title: string; home?: number | null; type?: string };
export type ArtifactIndexView = {
	readonly items: readonly ThingLike[];
	readonly rooms?: readonly ThingLike[];
	readonly root?: number;
};

// ---- Rooms ----
// A room is the same kind of thing as an artifact: a durable conversation (its thread) plus a document, here a Room doc
// that holds its members. The root conversation (the main chat) is the outermost room. Every artifact and room has one
// home room (index entry `home`); the home relation is a tree rooted at the main chat. Its home owns it: the home room
// (and the thing's own thread, and the user) may update, move, retitle and delete it; anyone may read it or tell its thread.
// The index is the source of truth: ArtifactIndex.items (artifacts, the shape old views read, plus home)
// and ArtifactIndex.rooms (rooms, the main chat first, with home null); `root` is the main chat's id. Each room's Room
// doc mirrors its members (syncRooms, in the same commit), and a room's thread is told what it contains.
export const Room = defineDoc<RoomDoc>({
	kind: "rexcel.room",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ title: "", home: null, members: [] }),
	checkpointWhen: () => true, // each write replaces the whole member list
});

export const roomOf = (ix: ArtifactIndexView, id: number | string | null | undefined): ThingLike | undefined => ix.rooms?.find((r) => r.id === id);
const itemOf = (ix: ArtifactIndexView, id: number | string | null | undefined): ThingLike | undefined => ix.items.find((i) => i.id === id);
export const thingOf = (ix: ArtifactIndexView, id: number | string | null | undefined): ThingLike | undefined => roomOf(ix, id) ?? itemOf(ix, id);
// The listed rooms by id, built once per snapshot pass; the first listing of an id wins, as roomOf's find does.
export const roomIndex = (ix: ArtifactIndexView): Map<number | string, ThingLike> => {
	const out = new Map<number | string, ThingLike>();
	for (const r of ix.rooms ?? []) if (!out.has(r.id)) out.set(r.id, r);
	return out;
};
export const isRoom = (ix: ArtifactIndexView, id: number | string | null | undefined): boolean => !!roomOf(ix, id);
// The rooms from the main chat down to id (id itself last), following homes. Complete: never capped by depth, so no
// top ancestor (and its scope) is silently dropped; cycle-safe: a looping chain stops before the first repeat.
// Indexed: one room map per snapshot (pass roomIndex(ix) when walking many ids), so a walk is O(depth), not O(depth x rooms).
export const homePath = (ix: ArtifactIndexView, id: number | string | null | undefined, rooms: ReadonlyMap<number | string, ThingLike> = roomIndex(ix)): ThingLike[] => {
	const out: ThingLike[] = [];
	const visited = new Set<number | string>();
	for (let t = (id == null ? undefined : rooms.get(id)) ?? itemOf(ix, id); t && !visited.has(t.id); t = t.home == null ? undefined : rooms.get(t.home)) {
		visited.add(t.id);
		out.push(t);
	}
	return out.reverse();
};
// For many ids at once: whether ok holds for every thing on homePath(ix, id), memoized over one room index so a whole
// snapshot costs O(N) even on a 1000-deep chain. Same walk as homePath, cycles included: a looping chain's value is
// ok over the whole loop and everything between it and id.
export const ancestryVisibility = (ix: ArtifactIndexView, ok: (id: number) => boolean): ((id: number) => boolean) => {
	const rooms = roomIndex(ix);
	const things = new Map(rooms); // thingOf's order: a room wins over an item with the same id
	for (const i of ix.items) if (!things.has(i.id)) things.set(i.id, i);
	const memo = new Map<number | string, boolean>();
	return (id) => {
		const start = things.get(id);
		if (!start) return true; // homePath is empty: nothing to hide
		if (memo.has(start.id)) return memo.get(start.id)!;
		const stack: ThingLike[] = [];
		const at = new Map<number | string, number>();
		let base = true;
		for (let t: ThingLike | undefined = start; t; t = t.home == null ? undefined : rooms.get(t.home)) {
			if (memo.has(t.id)) { base = memo.get(t.id)!; break; }
			const loop = at.get(t.id);
			if (loop !== undefined) {
				// A cycle: every thing on it sees the whole loop.
				const v = stack.slice(loop).every((x) => ok(x.id));
				for (const x of stack.splice(loop)) memo.set(x.id, v);
				base = v;
				break;
			}
			at.set(t.id, stack.length);
			stack.push(t);
		}
		for (let i = stack.length - 1; i >= 0; i--) memo.set(stack[i].id, (base = base && ok(stack[i].id)));
		return memo.get(start.id)!;
	};
};
// homePath is a display/context projection that tolerates cycles; it is not a cycle guard. Validate the full
// destination ancestry; also fail closed for an already cyclic chain.
export function roomMoveWouldCycle(ix: ArtifactIndexView, target: number | string, parent: number): boolean {
	const rooms = new Map(ix.rooms?.map(r => [r.id, r]) ?? []);
	const seen = new Set<number | string>();
	for (let t = rooms.get(parent); t; t = t.home == null ? undefined : rooms.get(t.home)) {
		if (t.id === target || seen.has(t.id)) return true;
		seen.add(t.id);
	}
	return false;
}
export const roomScopes = async (harness: any, ctx: any, cid: number): Promise<string[]> => {
	const ix = await harness?.snapshot(ArtifactIndex, ctx).catch(() => undefined);
	return ix ? homePath(ix, cid).map((t) => `room:${t.id}`) : [];
};
export const roomLiveContext = async (harness: any, ctx: any, cid: number): Promise<{ scopes: string[]; instructions?: string }> => {
	const ix = await harness?.snapshot(ArtifactIndex, ctx).catch(() => undefined);
	if (!ix) return { scopes: [] };
	const scopes = homePath(ix, cid).map((t) => `room:${t.id}`);
	const instructions = cid !== ix.root && isRoom(ix, cid) ? roomInstructions(ix, cid) : undefined;
	return { scopes, ...(instructions ? { instructions } : {}) };
};
// Where a conversation acts from: a room in itself, an artifact's thread in its home, anything else in the main chat.
const roomFor = (ix: ArtifactIndexView, conv: number | string | undefined): number | undefined =>
	isRoom(ix, conv) ? (conv as number) : (itemOf(ix, conv)?.home ?? ix.root);
export const nameOf = (ix: ArtifactIndexView, id: number | string | null | undefined): string => {
	if (id === ix.root) return "the main chat";
	const r = roomOf(ix, id);
	if (r) return `room ${id} "${r.title}"`;
	const i = itemOf(ix, id);
	return i ? `artifact ${id} "${i.title}"` : String(id);
};
const normName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
export interface ResolvedTarget {
	id: number;
	title: string;
	room: boolean;
	address: string;
}
// Resolve a thread target, in order: a numeric id (always wins, unchanged); "main" / "main chat"; a canonical address
// ("log-room/ui", "/codemode/figures", address.ts); an organ alias (aliases: name -> id, e.g. core -> the log organ,
// from organAliases(readOrgans()) at the tool boundary so this stays pure); then a room/artifact name
// (case-insensitive exact, normalized, unique prefix, unique substring; a unique room wins among several hits).
// Returns the exact resolved title, canonical address and stable numeric id.
export const resolveTargetInfo = (ix: ArtifactIndexView, raw: number | string | null | undefined, aliases?: Record<string, number>): ResolvedTarget => {
	let built: ReturnType<typeof addressMap> | undefined;
	const addresses = () => (built ??= addressMap(ix));
	const infoFor = (id: number): ResolvedTarget => {
		const address = addresses().byId.get(id) ?? addressOf(ix, id);
		const r = roomOf(ix, id);
		if (r) return { id, title: r.title, room: true, address };
		const i = itemOf(ix, id);
		if (i) return { id, title: i.title, room: false, address };
		return { id, title: id === ix.root ? "Main chat" : `thread ${id}`, room: id === ix.root, address };
	};
	if (raw === undefined || raw === null) throw new Error("tell needs a thread id or name");
	if (typeof raw === "number" && Number.isFinite(raw)) return infoFor(raw);
	const text = String(raw).trim();
	if (!text) throw new Error("tell needs a thread id or name");
	if (/^\d+$/.test(text)) return infoFor(Number(text));
	const q = text.toLowerCase();
	if ((q === "main" || q === "main chat") && ix.root !== undefined) return infoFor(ix.root);
	const maps = addresses();
	const at = idAtAddress(ix, text, maps) ?? aliasId(aliases, text);
	if (at !== undefined) return infoFor(at);
	const qNorm = normName(text);
	const seen = new Set<number>();
	const all: ResolvedTarget[] = [];
	for (const r of ix.rooms ?? []) {
		if (seen.has(r.id)) continue;
		seen.add(r.id);
		all.push({ id: r.id, title: r.title, room: true, address: maps.byId.get(r.id) ?? String(r.id) });
	}
	for (const i of ix.items) {
		if (seen.has(i.id)) continue;
		seen.add(i.id);
		all.push({ id: i.id, title: i.title, room: false, address: maps.byId.get(i.id) ?? String(i.id) });
	}
	const tiers: ((t: { title: string }) => boolean)[] = [
		(t) => t.title.trim().toLowerCase() === q,
		(t) => qNorm.length > 0 && normName(t.title) === qNorm,
		(t) => t.title.trim().toLowerCase().startsWith(q) || (qNorm.length > 0 && normName(t.title).startsWith(qNorm)),
		(t) => t.title.trim().toLowerCase().includes(q) || (qNorm.length > 0 && normName(t.title).includes(qNorm)),
	];
	for (const match of tiers) {
		const hits = all.filter(match);
		if (hits.length === 1) return hits[0];
		if (hits.length > 1) {
			const rooms = hits.filter((h) => h.room);
			if (rooms.length === 1) return rooms[0];
			const sample = hits.slice(0, 5).map((h) => `${h.id} "${h.title}" (${h.address})`).join(", ");
			throw new Error(`ambiguous thread "${text}": ${sample}${hits.length > 5 ? "…" : ""}. Pass its address (e.g. ${hits[0].address}) or numeric id.`);
		}
	}
	throw new Error(`no thread matching "${text}"`);
};
export const resolveTarget = (ix: ArtifactIndexView, raw: number | string | null | undefined, aliases?: Record<string, number>): number => resolveTargetInfo(ix, raw, aliases).id;
// as: the conversation asking (a tool call's); undefined for the user themselves (the view's HTTP calls).
const mayChange = (ix: ArtifactIndexView, id: number | string, as: number | undefined): boolean => {
	const t = thingOf(ix, id);
	return as === undefined || as === id || (t?.home != null && t.home === as);
};
export const mustChange = (ix: ArtifactIndexView, id: number | string, as: number | undefined, what: string): void => {
	if (!mayChange(ix, id, as))
		throw new Error(`${nameOf(ix, as)} doesn't own ${nameOf(ix, id)}, so it can't ${what} it; its home, ${nameOf(ix, thingOf(ix, id)?.home)}, does (tell it)`);
};
// A room argument: empty -> where `as` acts from; a numeric id (unchanged: "no room <id>" unless it is a room); else a
// room's address, alias or name (resolveTargetInfo), failing clearly when that is not a room.
export const roomArg = (ix: ArtifactIndexView, raw: number | string | null | undefined, as?: number, aliases?: Record<string, number>): number => {
	const id = raw === undefined || raw === null || raw === "" ? roomFor(ix, as) : idOf(raw);
	if (typeof id === "string") {
		let hit: ResolvedTarget;
		try {
			hit = resolveTargetInfo(ix, id, aliases);
		} catch (e) {
			throw new Error(`no room ${raw}: ${e instanceof Error ? e.message : String(e)}`);
		}
		if (!isRoom(ix, hit.id)) throw new Error(`no room ${raw}: it is ${nameOf(ix, hit.id)} (${hit.address}), not a room`);
		return hit.id;
	}
	if (typeof id !== "number" || !isRoom(ix, id)) throw new Error(`no room ${raw}`);
	return id;
};

const members = (ix: ArtifactIndexView, roomId: number): RoomMember[] => [
	...(ix.rooms ?? []).filter((r) => r.home === roomId).map((r): RoomMember => ({ id: r.id, kind: "room", title: r.title, how: "home" })),
	...ix.items.filter((i) => i.home === roomId).map((i): RoomMember => ({ id: i.id, kind: "artifact", title: i.title, type: i.type, how: "home" })),
];
const memberLines = (ix: ArtifactIndexView, roomId: number): string =>
	members(ix, roomId)
		.map((m) => `- ${m.kind} ${m.id} "${m.title}"${m.type ? ` (${m.type})` : ""}`)
		.join("\n") || "(nothing yet)";

export const roomInstructions = (ix: ArtifactIndexView, id: number): string => {
	const r = roomOf(ix, id);
	return (
		`You are the thread of room ${id} ("${r?.title ?? ""}") in log, the user's workspace. A room holds artifacts and other rooms, ` +
		`each with its own thread; the main chat is the outermost room. This room's home: ${homePath(ix, id).slice(0, -1).map((x) => nameOf(ix, x.id)).join(" › ")}.\n` +
		`It contains:\n${memberLines(ix, id)}\n` +
		`You own what is homed here: update, move, retitle and delete it with the artifact tool. Anything you can ` +
		`read, and tell its thread (artifact tell {id, text}). Make new things here (artifact create or room, with room ${id}). ` +
		`When something needs the user's decision, flag it (artifact flag {text}): it goes straight to the main chat. ` +
		`A question that waits on the user goes on a todo, as its gate if you own it or a flag {text, todo} to its owner, never only as a card in your own chat, which they may not open. ` +
		`A message marked "third person" comes from another thread, not from the user. ` +
		`Tell a todo's owner; don't gate or set jobs for a todo you don't own. Be brief.`
	);
};

// Each room's Room doc mirrors its members immediately; thread instructions are only re-configured when the room's
// own title or home changes so adding or editing child artifacts does not bust the room's warm KV cache. Cold gaps
// and lean wakes refresh room instructions via viewHook liveSections.
export const syncRooms = async (tx: any, ix: ArtifactIndexDoc): Promise<void> => {
	for (const r of ix.rooms ?? []) {
		const doc = await tx.doc(Room, r.id);
		const next: RoomDoc = { title: r.title, home: r.home ?? null, members: members(ix, r.id) };
		if (JSON.stringify({ title: doc.title, home: doc.home, members: doc.members }) === JSON.stringify(next)) continue;
		const identityChanged = doc.title !== next.title || doc.home !== next.home;
		Object.assign(doc, next);
		if (r.id !== ix.root && identityChanged) await configure(tx, r.id as ConversationId, { instructions: roomInstructions(ix, r.id) });
	}
};

// The todo tool is offered only in the main chat, internal organ threads, and the Log room (TODO_ORGAN_THREADS):
// membrane organs (organs.mesh) and MCP send-allowlisted threads are explicitly excluded fail-closed and stripped via NO_TODO.
export const NO_TODO: AgentChange = { tools: { remove: [{ name: "todo" } as any] } };
export const HAS_TODO = TODO_ORGAN_THREADS;
export const noTodo = (id: number): AgentChange => (HAS_TODO.has(id) ? {} : NO_TODO);

// Old indexes: the main chat becomes the outermost room, and every artifact without a home is homed there. The cut
// references and second owners (`refs`, `owners`) are stripped. Idempotent; run at every start.
export const migrateRooms = async (
	tx: any,
	rootId: number,
	{ hasTodo = HAS_TODO, membrane = MEMBRANE_THREADS }: { hasTodo?: ReadonlySet<number>; membrane?: ReadonlySet<number> } = {},
): Promise<void> => {
	const ix: ArtifactIndexDoc = await tx.doc(ArtifactIndex);
	ix.rooms ??= [];
	ix.root = rootId;
	if (!roomOf(ix, rootId)) ix.rooms.unshift({ id: rootId, title: "Main chat", home: null, at: Date.now(), updatedAt: Date.now() });
	for (const t of [...ix.items, ...ix.rooms]) {
		const cut = "owners" in t || "refs" in t;
		delete t.owners;
		delete t.refs;
		if (t.id === rootId) continue;
		const fresh = t.home === undefined && !cut;
		if (t.home === undefined || !roomOf(ix, t.home)) { t.home = rootId; markIndexChanged(t); }
		if (fresh && !hasTodo.has(t.id)) await configure(tx, t.id as ConversationId, NO_TODO);
	}
	await syncRooms(tx, ix);
	for (const id of hasTodo) if (id === rootId || roomOf(ix, id) || ix.items.some((t) => t.id === id)) await restoreTodo(tx, id);
	// Fail-closed: actively strip the todo tool from membrane / MCP-send threads on every startup (idempotent).
	for (const id of membrane) if (id !== rootId && (roomOf(ix, id) || ix.items.some((t) => t.id === id))) await configure(tx, id as ConversationId, NO_TODO);
};

// Organ threads may have the tool removed in their stored config; `tools: null` clears the stored filter back to the
// host default (pi-durable configure), which offers todo. Idempotent: clearing an unset filter changes nothing.
export const restoreTodo = async (tx: any, id: number) => configure(tx, id as ConversationId, { tools: null });

export interface RoomCreateOpts {
	title?: string;
	room?: number | string;
	as?: number;
	model?: { provider: string; modelId: string };
	call?: string;
}

export const roomCreateIn = async (tx: any, { title, room, as, model, call }: RoomCreateOpts) => {
	const ix: ArtifactIndexDoc = await tx.doc(ArtifactIndex);
	const home = roomArg(ix, room, as);
	title = String(title ?? "").trim() || "Untitled room";
	const thread = await tx.createConversation({ ownership: { kind: "ownerless" } });
	const now = Date.now();
	(ix.rooms ??= []).push({ id: thread.id, title, home, ...(as !== undefined && { from: as }), ...(call && { call }), at: now, updatedAt: now });
	await configure(tx, thread.id, { ...(model && { model: { provider: model.provider, modelId: model.modelId } }), instructions: roomInstructions(ix, thread.id), ...noTodo(thread.id) });
	await syncRooms(tx, ix);
	return { id: thread.id as number, title, home };
};

// move: {id, room}, asked by the conversation `as`.
export const roomActIn = async (tx: any, action: string, { id, room, as }: { id: number | string; room?: number | string; as?: number }): Promise<string> => {
	const ix: ArtifactIndexDoc = await tx.doc(ArtifactIndex);
	const t = thingOf(ix, id) as RoomEntry | ArtifactEntry | undefined;
	if (!t || id === ix.root) throw new Error(id === ix.root ? "the main chat is the outermost room; it has no home" : `no artifact or room ${id}`);
	const r = roomArg(ix, room, as);
	let said: string;
	if (action === "move") {
		mustChange(ix, id, as, "move");
		if (isRoom(ix, id) && roomMoveWouldCycle(ix, id, r)) throw new Error(`room ${id} can't move into itself or a room inside it`);
		if (t.home === r) return `${nameOf(ix, id)} is already homed in ${nameOf(ix, r)}.`;
		const from = t.home;
		t.home = r;
		said = `Moved ${nameOf(ix, id)} from ${nameOf(ix, from)} to ${nameOf(ix, r)}.`;
	} else throw new Error(`no room action ${action}`);
	markIndexChanged(t);
	await syncRooms(tx, ix);
	return said[0].toUpperCase() + said.slice(1);
};

// Off the list (its doc, versions and thread stay in the durable history). A room's homed members move up to its
// home.
export const deleteIn = async (tx: any, id: number | string, as?: number): Promise<{ title: string; room: boolean } | undefined> => {
	const ix: ArtifactIndexDoc = await tx.doc(ArtifactIndex);
	const t = thingOf(ix, id) as RoomEntry | ArtifactEntry | undefined;
	if (!t) return undefined;
	if (id === ix.root) throw new Error("the main chat can't be deleted");
	mustChange(ix, id, as, "delete");
	const room = isRoom(ix, id);
	const rooms = (ix.rooms ??= []);
	if (room) {
		for (const x of [...ix.items, ...rooms]) {
			if (x.home === id) { x.home = t.home; markIndexChanged(x); }
		}
		rooms.splice(rooms.indexOf(t as RoomEntry), 1);
	} else ix.items.splice(ix.items.indexOf(t as ArtifactEntry), 1);
	await syncRooms(tx, ix);
	return { title: t.title, room };
};

// The lines a tell or a flag naming todos ends with: each named todo's state, read from the list now (at delivery), not
// from the sender's view of it. items: the todo list; explicit: a todo id the caller gave.
const todoLines = (ix: ArtifactIndexView, text: string, items: TodoItem[], explicit?: string): string[] =>
	namedTodos(text, items, explicit)
		.slice(0, 3)
		.map((id) => todoLine(items.find((t) => t.id === id)!, (o) => nameOf(ix, ownerId(o, ix.root))));
// A third-person message's text: body, then the current lines of the todos `named` (the sender's words) names.
export const withTodoLines = (ix: ArtifactIndexView, body: string, named: string, items: TodoItem[], explicit?: string): string =>
	[body, ...todoLines(ix, named, items, explicit)].join("\n");

// Where a flag naming a todo goes: to the todo's owner when that is another thread, not the flagger and not a room the
// flag is passing up through (an owner's home tree stays an ordinary flag: it would only bounce back down); else undefined.
const ownerRoute = (ix: ArtifactIndexView, as: number | string, text: string, items: TodoItem[], explicit?: string) => {
	for (const id of namedTodos(text, items, explicit)) {
		const owner = ownerId(items.find((t) => t.id === id)?.owner, ix.root);
		if (owner === undefined || owner === as || !thingOf(ix, owner)) continue;
		if (homePath(ix, owner).some((x) => x.id === as)) continue;
		return { to: owner, todo: id };
	}
};

export interface FlagUpOpts {
	todos?: () => Promise<TodoItem[] | undefined>;
	todo?: string;
	main?: boolean;
}

// A flag goes up one room: from a thread to its home room's thread, as a third-person message. Answers where it went.
// A flag naming a todo that another thread owns goes to that owner alone, not up the tree. todos(): the list now.
// main: a flag that is plainly the user's call by kind (a package, spending, a deletion, anything public; design and UX ship revertible, not flagged)
// skips the rooms and goes straight to the main chat (rooms would only pass such flags up unchanged).
export const flagUp = async (
	ix: ArtifactIndexView,
	as: number | string,
	text: string,
	conversation: (id: number) => Promise<any>,
	context: any,
	{ todos = async () => [], todo, main = false }: FlagUpOpts = {},
): Promise<string> => {
	const items = (await todos()) ?? [];
	const routed = ownerRoute(ix, as, text, items, todo);
	if (as === ix.root && !routed) throw new Error("you are the main chat, the outermost room: make it a gated todo yourself (todo tool, gate)");
	const to = routed ? routed.to : main ? ix.root! : (thingOf(ix, as)?.home ?? ix.root!);
	const conv = await conversation(to);
	if (!conv) throw new Error(`no thread for ${nameOf(ix, to)}`);
	const ask =
		to === ix.root
			? "Make it a gated todo for the user (todo tool, with gate), unless you can settle it yourself."
			: "Settle it if you can; otherwise pass it up with artifact flag {text}, saying who it came from.";
	const own = routed ? `You own todo ${routed.todo}, so it came to you. ` : "";
	const body = withTodoLines(ix, `Flag for the user from ${nameOf(ix, as)}: ${text}\n\n${own}${ask}`, text, items, todo);
	const draft = { ...thirdInput(body, nameOf(ix, as)), whenBusy: "followUp" };
	const sub = await conv.submit(draft, context);
	if (flagEnv.ctx && flagEnv.conversation && flagEnv.note)
		guardFlag({ ctx: flagEnv.ctx, note: flagEnv.note, sub, draft, from: nameOf(ix, as), to: nameOf(ix, to), conversation: () => flagEnv.conversation!(to) }).catch((e) =>
			console.error("flag guard:", e instanceof Error ? e.message : String(e)),
		);
	return nameOf(ix, to);
};

export interface FlagEnv {
	ctx: any;
	conversation?: (id: number) => Promise<any>;
	note?: (text: string) => Promise<any>;
	index?: () => Promise<ArtifactIndexView | undefined>;
	home?: string;
}

// A flag lost to a failed run: when the run that took it
// ends in an error (a 529, an overload, a credential error: the submission ends unanswered), it is submitted once more
// FLAG_RETRY_MS later; if that run fails too, one third-person line goes to the main chat. In memory only: a restart
// in between drops the retry. The model still decides what the flag means. flagEnv is set by startArtifacts.
export const flagEnv: FlagEnv = { ctx: undefined, conversation: undefined, note: undefined, index: undefined, home: undefined };
export const FLAG_RETRY_MS = Number(process.env.REXCEL_FLAG_RETRY_MS) || 120_000;
export const flagRetryMs = (home?: string): number => Number(process.env.REXCEL_FLAG_RETRY_MS) || conf("limits.flagRetrySec", home) * 1_000;
// The error a submission's run ended in, or undefined when it was answered (or the user stopped it).
export const runError = async (sub: any, ctx: any): Promise<string | undefined> => {
	const rec = await sub.wait(ctx);
	if (rec.status !== "unanswered" || ["aborted", "manual"].includes(rec.reason)) return undefined;
	const why = typeof rec.detail === "string" && rec.detail ? rec.detail : rec.reason;
	return String(why ?? "unanswered").split("\n")[0].slice(0, 200);
};
export interface GuardFlagArgs {
	sub: any;
	draft: any;
	from: string;
	to: string;
	ctx: any;
	conversation: () => Promise<any>;
	note: (text: string) => Promise<any>;
	wait?: (ms: number) => Promise<unknown>;
	ms?: number;
}
// conversation(): the flag's thread, for the retry; note(text): one line to the main chat.
export const guardFlag = async ({ sub, draft, from, to, ctx, conversation, note, wait = (ms) => new Promise((r) => setTimeout(r, ms)), ms = flagRetryMs() }: GuardFlagArgs): Promise<"handled" | "retried" | "noted"> => {
	if (!(await runError(sub, ctx))) return "handled";
	await wait(ms);
	const error = await runError(await (await conversation()).submit(draft, ctx), ctx);
	if (!error) return "retried";
	await note(`flag from ${from} to ${to} wasn't handled: ${error}`);
	return "noted";
};

// The user's notes dropped by a new version (droppedNotes): one flag to the artifact's home thread, by flagUp, with the
// writer, the diff and a one-step restore. The version itself stays; nothing is blocked or reverted.
const notesFlag = async (id: number | string, n: number, dropped: DroppedNotes, writer?: ArtifactWriter) => {
	if (!flagEnv.ctx || !flagEnv.index || !flagEnv.conversation || !dropped) return;
	const ix = await flagEnv.index();
	if (!ix) return;
	const port = Number(process.env.REXCEL_PORT) || 4747;
	const who = writerText({ writer }, (x) => nameOf(ix, x));
	const count = (k: number, what: string) => k && `${what} ${k} line${k === 1 ? "" : "s"}`;
	const did = [count(dropped.lines.length, "removed"), count(dropped.changes.length, "changed")].filter(Boolean).join(" and ");
	const changed = dropped.changes.length ? `\n\nChanged (before → after):\n${dropped.changes.map((c) => `- ${c.before.trim()} → ${c.after.trim()}`).join("\n")}` : "";
	const text =
		`v${n} (writer: ${who}) ${did} of the user's notes (above ## Agent notes). The version stays.${changed}` +
		`\n\n\`\`\`diff\n${dropped.diff}\n\`\`\`\n\nRestore, which puts them back in the newest version (a changed line in place, the rest on top): ` +
		`curl -sX POST http://localhost:${port}/api/artifacts/${id}/restore -H 'content-type: application/json' -H "x-log-token: $(cat ${tokenFile()})" -d '{"version":${n}}'`;
	return flagUp(ix, id, text, flagEnv.conversation, flagEnv.ctx);
};
export const flagNotes = (id: number | string, a?: { version?: number; dropped?: DroppedNotes; writer?: ArtifactWriter }) =>
	a?.dropped && a.version !== undefined && notesFlag(id, a.version, a.dropped, a.writer).catch((e) => console.error("notes flag:", e instanceof Error ? e.message : String(e)));

// A room's listing: its home path (with the room's address), then its members, each with its address.
export const listText = (ix: ArtifactIndexView, roomId: number): string => {
	const at = addressMap(ix).byId;
	const lines = members(ix, roomId).map((m) => `- ${m.kind} ${m.id} "${m.title}"${m.type ? ` (${m.type})` : ""} [${at.get(m.id) ?? m.id}]`);
	return `${homePath(ix, roomId).map((x) => nameOf(ix, x.id)).join(" › ")} [${at.get(roomId) ?? roomId}]\n${lines.join("\n") || "(nothing yet)"}`;
};

// Whether the newest input of the calling conversation is the user's own (first person, not a cel event or a drop-in).
export const maxAsked = async (tx: any, conversationId: number): Promise<boolean> => {
	const page = await tx.scanEntries({ conversationId, order: "descending" }, 60);
	for (const e of page.items) if (e.kind === USER || e.kind === EVENT || e.kind === THIRD) return e.kind === USER;
	return false;
};

// The message that asked for a change: the newest input of the calling conversation (the user's, or a cel event's).
export const askingMessage = async (tx: any, conversationId: number): Promise<string> => {
	const page = await tx.scanEntries({ conversationId, order: "descending" }, 60);
	for (const e of page.items) {
		if (e.kind === USER || e.kind === EVENT) return String(e.data?.text ?? "").slice(0, 300);
		const m = e.model?.[0];
		if (m?.role === "user") return (typeof m.content === "string" ? m.content : (m.content ?? []).map((c: any) => c.text ?? "").join("")).slice(0, 300);
	}
	return "";
};

// Conversation ids are numbers; the model and URLs send them as text.
export const idOf = (s: unknown): number | string | undefined => (s === undefined ? undefined : /^\d+$/.test(String(s ?? "")) ? Number(s) : String(s));

export const applyEdits = (source: string, edits: readonly { oldText?: unknown; newText?: unknown }[]): string => {
	let out = source;
	for (const [i, e] of edits.entries()) {
		if (typeof e?.oldText !== "string" || typeof e?.newText !== "string" || !e.oldText) throw new Error(`edits[${i}] needs oldText and newText`);
		const at = out.indexOf(e.oldText);
		if (at < 0) throw new Error(`edits[${i}].oldText not found in the current source`);
		if (out.indexOf(e.oldText, at + 1) >= 0) throw new Error(`edits[${i}].oldText occurs more than once; add context to make it unique`);
		out = out.slice(0, at) + e.newText + out.slice(at + e.oldText.length);
	}
	return out;
};

// by: the old free-form author (a conversation id, "http", "outside"), kept so old versions still read. writer: who
// wrote this version, only as far as there is evidence: {kind: "thread", id} (a conversation's
// artifact tool), {kind: "job", id, cel} (a rexcel job whose transcript shows the write), {kind: "commit", hash} (a git
// commit of exactly this content, made just after), {kind: "max", via: "web"} (the view's own save), or
// {kind: "unknown", via?}. Never a guess.
export const version = (doc: ArtifactDoc, source: string, message: string, by?: number | string, writer: ArtifactWriter = { kind: "unknown" }): number => {
	const n = doc.version + 1;
	doc.source = source;
	doc.version = n;
	doc.versions.push({ n, at: Date.now(), message, ...(by !== undefined && { by }), writer, source });
	return n;
};

// A version's writer as a label, for the view and flags; old versions (no writer) by their `by`.
export const writerText = (v?: { writer?: ArtifactWriter; by?: number | string }, name: (id: number | string) => string = String): string => {
	const w = v?.writer;
	if (!w) return typeof v?.by === "number" ? name(v.by) : v?.by === "outside" ? "unknown (outside)" : v?.by ? String(v.by) : "";
	if (w.kind === "thread") return name(w.id);
	if (w.kind === "job") return `cel ${w.cel} (job ${w.id})`;
	if (w.kind === "commit") return `commit ${String(w.hash).slice(0, 10)}`;
	if (w.kind === "max") return "The user (web)";
	return w.via ? `unknown (${w.via})` : "unknown";
};
// An HTTP request's writer: the user when the browser says the request came from log's own page (origin.ts sameOrigin:
// Origin one of the view's own, Sec-Fetch-Site same-origin when sent; a page's script can set neither). A token
// holder (a script) or anything else is an unknown HTTP caller.
export const httpWriter = (req: IncomingMessage): ArtifactWriter => (sameOrigin(req) ? { kind: "max", via: "web" } : { kind: "unknown", via: "http" });
