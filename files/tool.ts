import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, normalize } from "node:path";
import { Todos } from "../todos/todos.ts";
import { configure, defineExtension, defineTool, type ConversationId } from "@earendil-works/pi-durable";
import { logHome } from "../server/places.ts";
import { shareLine } from "../server/optional.ts";
import { describe, dress, told } from "./clothes.ts";
import {
	Artifact,
	ArtifactIndex,
	markIndexChanged,
	instructions,
	thirdInput,
	TYPES,
	type ArtifactDoc,
	type ArtifactEntry,
	type ArtifactIndexDoc,
	type RoomEntry,
	type ArtifactWriter,
} from "./docs.ts";
import { applyEdits, askingMessage, deleteIn, flagNotes, flagUp, idOf, isRoom, listText, maxAsked, mustChange, nameOf, noTodo, resolveTargetInfo, roomActIn, roomArg, roomCreateIn, roomOf, syncRooms, thingOf, version, withTodoLines } from "./folders.ts";
import { BINARY, canonicalPath, fileInfo, ingestSoon, OUTSIDE, writable, writeThrough } from "./filebacked.ts";
import { droppedNotes, notesGuard, type DroppedNotes } from "./notes.ts";
import { mailAdmission, mailbox, post, type MailAdmission } from "../harness/mail.ts";
import { checkRefs, refsLine } from "../harness/refs.ts";
import { ORGANS } from "../server/organs.ts";
import { organAliases, resolveAddress } from "./address.ts";

// Organ names threads can address (core, ui, todos, library, log-room, ...), from this instance's organs config.
export const ORGAN_ALIASES: Record<string, number> = organAliases(ORGANS);

type FileInfoResult = Awaited<ReturnType<typeof fileInfo>>;

export interface CreateInOpts {
	title?: string;
	type?: string;
	source?: string;
	language?: string;
	message?: string;
	from?: number | string;
	writer?: ArtifactWriter;
	call?: string;
	model?: { provider: string; modelId: string };
	file?: FileInfoResult;
	room?: number | string;
	as?: number;
}

export interface UpdateInOpts {
	source?: string;
	edits?: readonly { oldText: string; newText: string }[];
	message?: string;
	by?: number | string;
	writer?: ArtifactWriter;
	base?: number;
	title?: string;
	path?: string;
	as?: number;
	asked?: boolean;
}

export interface UpdateInResult {
	id: number | string;
	title: string;
	type?: string;
	version?: number;
	room?: boolean;
	same?: boolean;
	renamed?: boolean;
	path?: string;
	dropped?: DroppedNotes;
	writer?: ArtifactWriter;
}

export interface ArtifactToolArgs {
	action: string;
	id?: string | number;
	room?: string | number;
	title?: string;
	path?: string;
	base?: number;
	type?: string;
	language?: string;
	source?: string;
	edits?: { oldText: string; newText: string }[];
	version?: number;
	text?: string;
	now?: boolean;
	steer?: boolean;
	kind?: "ask" | "report" | "fyi";
	refs?: string[];
	panel?: boolean;
	clothes?: Record<string, unknown>;
	layout?: Record<string, unknown>;
	put?: Record<string, unknown>;
	take?: string;
	thread?: number;
	cel?: string;
	view?: string;
	height?: number;
	off?: boolean;
	todo?: string;
}

export const touch = (index: ArtifactIndexDoc, id: number | string, fields: Partial<ArtifactEntry>): void => {
	const item = index.items.find((i) => i.id === id);
	if (item) { Object.assign(item, fields); markIndexChanged(item); }
};

// Create and update, inside a commit: the tool's, or the HTTP API's (POST /api/artifacts, POST /api/artifacts/<id>).
// file: fileInfo()'s answer, for an artifact backed by a file; a file already open answers its artifact (existed).
export const createIn = async (tx: any, { title, type, source, language, message, from, writer, call, model, file, room, as }: CreateInOpts) => {
	const index: ArtifactIndexDoc = await tx.doc(ArtifactIndex);
	const home = roomArg(index, room, as);
	if (file) {
		const open = index.items.find((i) => i.path === file.path);
		if (open) return { id: open.id, title: open.title, type: open.type, version: open.version, path: open.path, readOnly: !!open.readOnly, existed: true };
		({ source, type, language } = file);
		title = String(title ?? "").trim() || basename(file.path);
	}
	title = String(title ?? "").trim() || "Untitled";
	type = type && TYPES.includes(type) ? type : "html";
	if (typeof source !== "string" || (!source && !file)) throw new Error("create needs source (or path)");
	const thread = await tx.createConversation({ ownership: { kind: "ownerless" } });
	await configure(tx, thread.id, { ...(model && { model: { provider: model.provider, modelId: model.modelId } }), instructions: instructions(thread.id, title, file?.path), ...noTodo(thread.id) });
	const doc: ArtifactDoc = await tx.doc(Artifact, thread.id);
	doc.title = title;
	doc.type = type;
	if (language) doc.language = String(language);
	if (file) Object.assign(doc, { path: file.path, readOnly: file.readOnly });
	version(doc, source, message || (file ? `opened ${file.path}` : ""), from, writer);
	const now = Date.now();
	const fileFields = file ? { path: file.path, readOnly: file.readOnly } : {};
	index.items.push({ id: thread.id, title, type, version: 1, ...fileFields, ...(call && { call }), from, at: now, updatedAt: now, home });
	await syncRooms(tx, index);
	return { id: thread.id as number, title, type, version: 1, ...fileFields, home };
};
// base: the version the change was made from; any artifact refuses a change made from an older one before side effects.
// asked: the user's own message asked the artifact's own thread for this change (the tool sets it); no notes flag then, since
// they asked for the edit and watches the artifact beside its thread.
export const updateIn = async (tx: any, id: number | string, { source, edits, message, by, writer, base, title, path, as, asked }: UpdateInOpts): Promise<UpdateInResult> => {
	const ix: ArtifactIndexDoc = await tx.doc(ArtifactIndex);
	if (thingOf(ix, id)) mustChange(ix, id, as, "change");
	if (isRoom(ix, id)) {
		// A room: only its title changes here (its members change by move).
		const name = String(title ?? "").trim();
		if (!name) throw new Error(`${nameOf(ix, id)} is a room: update {id, title} renames it; its members change with move`);
		const r = roomOf(ix, id)!;
		if (id === ix.root || name === r.title) return { id, title: r.title, room: true, same: true };
		r.title = name;
		markIndexChanged(r as RoomEntry);
		await syncRooms(tx, ix);
		return { id, title: name, room: true };
	}
	const doc: ArtifactDoc = await tx.doc(Artifact, id);
	if (!doc.version) throw new Error(`no artifact ${id}`);
	const conflict = (why: string) => new Error(`conflict: ${why}; nothing was written. Read the artifact (artifact read) and make the change again on the newest version.`);
	// Pre-side-effect version CAS across both in-memory and file-backed artifacts for every mutation (source, edits, title, path).
	if (base !== undefined && Number(base) !== doc.version) throw conflict(`this change was made from v${base}, but the newest is v${doc.version}`);
	const rawPath = path !== undefined ? String(path).trim() : "";
	const name = String(title ?? "").trim();
	const hasContent = typeof source === "string" || Array.isArray(edits);
	if (!hasContent && !name && !rawPath) throw new Error("update needs source, edits, title or path");
	// Validate path move/attach preconditions before any disk or doc side effect.
	type PathPlan =
		| { kind: "none" }
		| { kind: "attach"; to: string; there: boolean }
		| { kind: "move"; to: string; skipDisk: boolean };
	let pathPlan: PathPlan = { kind: "none" };
	if (rawPath) {
		let to = rawPath.replace(/^~(?=\/|$)/, homedir());
		if (!isAbsolute(to)) throw new Error(`${path}: give an absolute path (or ~/...)`);
		to = canonicalPath(normalize(to));
		if (!doc.path) {
			if (BINARY.test(to)) throw new Error(`${to} is a binary file name; an artifact's file is text`);
			const open = ix.items.find((i) => i.path && (normalize(i.path) === to || canonicalPath(i.path) === to));
			if (open) throw new Error(`${to} is already artifact ${open.id}`);
			// A retried commit finds the file already written with the newest source: that's the attach.
			const there = existsSync(to);
			if (there && readFileSync(to, "utf8") !== doc.source) throw new Error(`${to} already exists; nothing was written`);
			pathPlan = { kind: "attach", to, there };
		} else if (to !== doc.path) {
			if (BINARY.test(to)) throw new Error(`${to} is a binary file name; an artifact's file is text`);
			const open = ix.items.find((i) => i.id !== id && i.path && (normalize(i.path) === to || canonicalPath(i.path) === to));
			if (open) throw new Error(`${to} is already artifact ${open.id}`);
			// The same file under another name (a symlinked dir): only re-path; renaming, writing or deleting would lose it.
			const alias = existsSync(doc.path) && existsSync(to) && realpathSync(doc.path) === realpathSync(to);
			// A retried commit finds the file already at `to` (the rename ran, the commit didn't land): that's the move.
			const done = !existsSync(doc.path) && existsSync(to) && readFileSync(to, "utf8") === doc.source;
			if (!done && !alias && existsSync(to)) throw new Error(`${to} already exists; nothing was moved`);
			pathPlan = { kind: "move", to, skipDisk: done || alias };
		}
	}
	// Validate content & disk state before any move, rename, or write side effect.
	let next: string | undefined;
	if (hasContent) {
		if (doc.path) {
			const diskPath = pathPlan.kind === "move" && pathPlan.skipDisk && !existsSync(doc.path) ? pathPlan.to : doc.path;
			if (doc.readOnly || !writable(diskPath)) throw new Error(`read-only: ${diskPath} can't be written by log's server, so artifact ${id} can't change`);
			let disk: string;
			try {
				disk = readFileSync(diskPath, "utf8");
			} catch (e) {
				throw new Error(`couldn't read ${diskPath}: ${e instanceof Error ? e.message : String(e)}`);
			}
			if (disk !== doc.source) {
				ingestSoon(diskPath);
				throw conflict(`${diskPath} changed on disk since v${doc.version} (it becomes a new version, "${OUTSIDE}")`);
			}
			// A whole new source over an outside edit it may not have seen.
			if (typeof source === "string" && base === undefined && doc.versions.at(-1)?.message === OUTSIDE)
				throw conflict(`v${doc.version} was ${OUTSIDE}; pass base: ${doc.version} once you have read it`);
		} else if (pathPlan.kind === "attach" && pathPlan.there && !writable(pathPlan.to)) {
			throw new Error(`read-only: ${pathPlan.to} can't be written by log's server, so artifact ${id} can't change`);
		}
		next = typeof source === "string" ? source : applyEdits(doc.source, edits ?? []);
	}
	// A move: a file-backed artifact's file goes to a new path (renamed on disk; folders made). No new version.
	// On an artifact with no file yet, the same call makes it file-backed in place (same id, thread, room, versions):
	// the newest version's source is written to a new file there, and from then on it's like any file-backed artifact.
	let moved = false;
	if (pathPlan.kind === "attach") {
		if (!pathPlan.there) {
			mkdirSync(dirname(pathPlan.to), { recursive: true });
			writeFileSync(pathPlan.to, doc.source);
		}
		doc.path = pathPlan.to;
		doc.readOnly = !writable(pathPlan.to);
		touch(ix, id, { path: pathPlan.to, readOnly: doc.readOnly });
		await configure(tx, id as ConversationId, { instructions: instructions(id, name || doc.title, pathPlan.to) });
		moved = true;
	} else if (pathPlan.kind === "move") {
		if (!pathPlan.skipDisk) {
			mkdirSync(dirname(pathPlan.to), { recursive: true });
			if (existsSync(doc.path!)) renameSync(doc.path!, pathPlan.to);
			else writeFileSync(pathPlan.to, doc.source);
		}
		doc.path = pathPlan.to;
		doc.readOnly = !writable(pathPlan.to);
		touch(ix, id, { path: pathPlan.to, readOnly: doc.readOnly });
		await configure(tx, id as ConversationId, { instructions: instructions(id, name || doc.title, pathPlan.to) });
		moved = true;
	}
	// A rename: the title in the doc, the index, and the thread's instructions. No new version.
	if (name && name !== doc.title) {
		doc.title = name;
		touch(ix, id, { title: name });
		await configure(tx, id as ConversationId, { instructions: instructions(id, name, doc.path) });
		await syncRooms(tx, ix);
	}
	if (!hasContent) {
		if (name || moved || rawPath) return { id, title: doc.title, type: doc.type, version: doc.version, same: true, ...(name && { renamed: true }), ...(moved && { path: doc.path }) };
		throw new Error("update needs source, edits, title or path");
	}
	if (next === doc.source) return { id, title: doc.title, type: doc.type, version: doc.version, same: true, ...(name && { renamed: true }), ...(moved && { path: doc.path }) };
	// Written before the commit lands: a failed write fails the commit, and a commit that failed after it shows up as
	// an outside edit, so the file and the versions never disagree for long.
	if (doc.path) {
		if (doc.readOnly || !writable(doc.path)) throw new Error(`read-only: ${doc.path} can't be written by log's server, so artifact ${id} can't change`);
		writeThrough(doc.path, next!);
	}
	// The user's notes: checked for every writer but the user's own web edits; flagged by the caller once the commit lands.
	const ownAsk = asked && writer?.kind === "thread" && idOf(writer.id) === idOf(id);
	const dropped = doc.type === "markdown" && writer?.kind !== "max" && !ownAsk ? droppedNotes(doc.source, next!, notesGuard(doc.versions)) : undefined;
	const n = version(doc, next!, message ?? "", by, writer);
	touch(await tx.doc(ArtifactIndex), id, { version: n });
	return { id, title: doc.title, type: doc.type, version: n, ...(dropped && { dropped, writer }) };
};

const ACTIONS = ["create", "update", "read", "delete", "tell", "room", "move", "list", "flag", "wear", "panel"];

// Detailed reference kept out of every turn's direct tool schema; loaded on demand via pi-durable 1.10 api("log_artifacts").
export const ARTIFACT_INSTRUCTIONS =
	"Types: react (TSX default export; may import react, lucide-react, @xyflow/react, elkjs, @log/ui, @/design-kit, @/components/ui/<name>, cn from @/lib/utils; Tailwind works), " +
	"html (whole page; Tailwind works), markdown, svg, code. No network.\n" +
	"Visual schemes: artifacts inherit Log's primary root visual scheme automatically via tokens (--surface, --surface-2, --fg, --muted, --border, --accent, --accent-ink, --alert, --viz-1..7). Opt any figure/section into another registered scheme (e.g. secondary) with data-scheme=\"secondary\", or opt a whole artifact in via frontmatter `scheme: secondary` (markdown), `// @scheme: secondary` (react), `<html data-scheme=\"secondary\">` or `<meta name=\"log:scheme\" content=\"secondary\">` (html), or `<svg data-scheme=\"secondary\">` (svg).\n" +
	"File-backed & CAS: create {path} opens a text file (same path opens same artifact; binaries refused; read-only if server can't write); each version writes to the file, outside edits become versions, and passing base enforces pre-side-effect version CAS on every artifact (both in-memory and file-backed) across source, edits, title, and path updates.\n" +
	"Rooms: a room is a thread holding artifacts/rooms (main chat is outermost). Every thing has one home room. Home room may update/move/retitle/delete; anyone may read/tell. delete {id} on a room moves members up.\n" +
	"Tell & Flag: tell queues as follow-up if the target is busy (no mid-turn steer) or mails for next wake if idle; pass now: true to wake an idle thread, or steer: true only for explicit urgent mid-turn corrections; give kind (ask|report|fyi) and verifiable refs [commit:<hash>[@<repo>], entry:<id>, todo:<id>, path:<file>]. flag {text} goes to main chat (or todo owner if todo named).\n" +
	"Clothes: shape the whole window (thread, artifact, split). wear {clothes: {garments, theme?, css?, layout?}} replaces outfit; wear {put: garment} adds/replaces by id; wear {take: id} removes; wear {layout} sets layout only; wear {} reads.\n" +
	"Garment: {id?, where, title?, summary?, expiresAt?, height?, folded?, bare?} holding one of artifact (id, live), cel (address, live terminal), view ('meaning'), url (https page), live ({state, headline?, progress?, startedAt?, rows?, foot?}), or inline html/svg/markdown.\n" +
	"where: top | bottom | side | behind | instead | full | float (minimizable corner popup; expiresAt for ephemeral) | room (room panel above grid: best stage for canvases/tui).\n" +
	"theme: {accent, background, foreground, font: sans|serif|mono, radius} (background+foreground repaint every surface—pick strong contrast). css: nested in whole window (bare rules style root; rules like h1 {...} or [data-artifact-thread] {...} style insides; :scope does nothing). layout: {split: 0.15-0.85, side: left|right, stack?: true}.\n" +
	"panel {id | cel | view} puts at top (off: true unpins); create {..., panel: true} creates and pins. thread: dress another thread only when the user asks.\n" +
	"Craft: one distinct idea per thread, fast to appear, no stock gradients/starfields, no clipped labels. Verify dark+light with `node ~/Workers/tests/clothes-shot.mjs <id>` and read ~/Workers/shots/clothes-<id>-phone-{dark,light}.png; beat Plain or stay plain.";

export const artifactNamespace = {
	name: "log_artifacts",
	description: "Detailed guide for artifact clothes/garments/theme/css/layout/screenshots, rooms, and file-backed conflicts",
	instructions: ARTIFACT_INSTRUCTIONS,
};

export const artifactTool = defineTool({
	name: "artifact",
	subject: (args: any) => {
		const out: Record<string, string> = { action: String(args?.action ?? "list") };
		if (args?.id != null) out.id = String(args.id);
		if (args?.title) out.title = String(args.title).slice(0, 80);
		if (args?.path) out.path = String(args.path).slice(0, 120);
		if (args?.room != null) out.room = String(args.room);
		if (args?.put?.id) out.garment = String(args.put.id);
		if (args?.take) out.garment = String(args.take);
		return out;
	},
	description:
		"Artifacts, rooms, thread mail, flags, and thread clothes. " +
		"create {title, type, source, room?, panel?} or create {path, room?} (don't repeat source in chat); " +
		"update {id, source | edits[] | title | path, base?}; read {id, version?}; delete {id} (the user asks first). " +
		"Rooms: room {title, room?}, move {id, room}, list {room?}. " +
		"Mail/Flags: tell {id, text, kind: ask|report|fyi, refs?, now?, steer?}; flag {text, todo?} (goes to main chat or todo owner). " +
		"Clothes: wear {clothes | put | take | layout | {}} or panel {id | cel | view, height?, off?}. " +
		"For full clothes/garments/theme/css/layout/screenshot & file-backed rules, call describeNamespace('log_artifacts') in codemode.",
	parameters: {
		type: "object",
		required: ["action"],
		properties: {
			action: { anyOf: ACTIONS.map((s) => ({ type: "string", const: s })) },
			id: { type: "string", description: "the artifact's or room's id, or its address (e.g. 'log-room/ui')" },
			room: { type: "string", description: "create/room: the home of the new thing; move: the new home; list: which room (default: your own); an id, address or name" },
			title: { type: "string", description: "create: a short name; update: a new name" },
			path: { type: "string", description: "create: open this file as the artifact (absolute or ~/...); update: move the artifact's file there, or give a file-less artifact its file there (written with the newest version)" },
			base: { type: "number", description: "update: the version this change was made from (checked before any mutation on both in-memory and file-backed artifacts)" },
			type: { anyOf: TYPES.map((s) => ({ type: "string", const: s })), description: "create: react | html | markdown | svg | code" },
			language: { type: "string", description: "create, type code: its language (ts, py, ...)" },
			source: { type: "string", description: "create: the source; update: the whole new source" },
			edits: {
				type: "array",
				description: "update: exact-text replacements, applied in order; each oldText must be unique",
				items: { type: "object", required: ["oldText", "newText"], properties: { oldText: { type: "string" }, newText: { type: "string" } } },
			},
			version: { type: "number", description: "read: which version (default the newest)" },
			text: { type: "string", description: "tell: the message for the thread; flag: what the user must decide, and why" },
			now: { type: "boolean", description: "tell: true to wake an idle thread now instead of mailing it; queues as follow-up if busy" },
			steer: { type: "boolean", description: "tell: true only for explicit urgent corrections that must steer a busy target mid-turn (default queues follow-up / mailbox with no mid-turn context shift)" },
			kind: { type: "string", enum: ["ask", "report", "fyi"], description: "tell: what the message is: ask (wants an answer or an action), report (says what was done), fyi (context, no reply)" },
			refs: { type: "array", items: { type: "string" }, description: "tell: what the receiver can check instead of taking your word: commit:<hash>[@<repo>], entry:<id>, todo:<id>, path:<file>, artifact:<id>; each is checked on send and shown ✓/✗" },
			panel: { type: "boolean", description: "create: also wear it at the top of your thread's view" },
			clothes: { type: "object", description: "wear: the whole outfit {garments: [garment], theme?, css?, layout?}" },
			layout: { type: "object", description: "wear: only the layout {split?, side?, stack?}; {} clears it" },
			put: { type: "object", description: "wear: one garment to add or replace (by id)" },
			take: { type: "string", description: "wear: the id of a garment to remove" },
			thread: { type: "number", description: "wear: another thread's id, to dress its view (only when the user asks)" },
			cel: { type: "string", description: "panel: a cel's address to show live (e.g. 1.0)" },
			view: { type: "string", description: "panel: one of Log's views: meaning (your thread's)" },
			height: { type: "number", description: "panel: its height in px (default fits)" },
			off: { type: "boolean", description: "panel: true unpins it" },
			todo: { type: "string", description: "flag: the id of the todo it is about; a flag about a todo another thread owns goes to that owner alone, not up the rooms (\"todo <id>\" in the text names one too)" },
		},
	},
	execute: async (rawArgs, api, context) => {
		const args = rawArgs as ArtifactToolArgs;
		const as = api.conversationId;
		const index = async (): Promise<ArtifactIndexDoc> => (await api.snapshot(ArtifactIndex, context)) ?? { items: [], rooms: [] };
		// A room argument given as an address, alias or name becomes its numeric id here; empty and numeric ones pass
		// through unchanged, so their defaults and errors ("no room <id>") stay exactly as they were.
		const roomIn = async (raw: unknown): Promise<number | string | undefined> => {
			if (raw === undefined || raw === null || raw === "" || typeof raw === "number" || /^\d+$/.test(String(raw).trim())) return raw as any;
			return roomArg(await index(), String(raw), as, ORGAN_ALIASES);
		};
		const room = ["create", "room", "move", "list"].includes(String(args.action)) ? await roomIn(args.room) : args.room;
		if (args.action === "create") {
			const { model } = await api.agent(context);
			const file = args.path ? await fileInfo(args.path) : undefined;
			const a = await api.commit(async (tx) => createIn(tx, { ...args, room, file, message: await askingMessage(tx, as), from: as, writer: { kind: "thread", id: as }, as, call: api.callId, model }), context);
			await api.details({ artifact: a as any }, context);
			if (args.panel === true && !a.existed) told(as, await api.commit((tx) => dress(tx, as, { put: { where: "top", artifact: a.id, ...(args.height && { height: args.height }) } }), context));
			const where = a.path ? ` (the file ${a.path}${a.readOnly ? ", read-only" : ""})` : "";
			return {
				output: [{ type: "text", text: a.existed ? `${a.path} is already artifact ${a.id} "${a.title}", v${a.version}.` : `Created artifact ${a.id} "${a.title}" (${a.type}), v1${where}. The user sees it as a card and iterates on it in its own thread.` }],
			};
		}
		if (args.action === "room") {
			const { model } = await api.agent(context);
			const r = await api.commit(async (tx) => roomCreateIn(tx, { ...args, room, as, model, call: api.callId }), context);
			await api.details({ artifact: { id: r.id, title: r.title, room: true } }, context);
			return { output: [{ type: "text", text: `Created room ${r.id} "${r.title}" in ${nameOf(await index(), r.home)}. It has its own thread; put things in it with create {room: ${r.id}} or move.` }] };
		}
		if (args.action === "wear" || args.action === "panel") {
			const who = args.thread != null ? Number(args.thread) : as;
			if (!Number.isInteger(who) || who <= 0) throw new Error("thread: a thread id");
			let change: Record<string, unknown> = {};
			if (args.action === "panel") {
				const what = args.cel ? { cel: args.cel } : args.view ? { view: args.view } : { artifact: args.id };
				const id = args.cel ? `cel:${String(args.cel).replace(/^cel\(|\)$/g, "")}` : args.view ? `view:${args.view}` : `artifact:${Number(String(args.id ?? "").replace(/^a/, ""))}`;
				change = args.off === true ? { take: id } : { put: { where: "top", ...what, ...(args.title && { title: args.title }), ...(args.height && { height: args.height }) } };
			} else change = args.clothes ? { clothes: args.clothes } : args.put ? { put: args.put } : args.take ? { take: args.take } : args.layout !== undefined ? { layout: args.layout } : {};
			const c = await api.commit((tx) => dress(tx, who, change), context);
			if (args.action === "panel" || args.clothes || args.put || args.take || args.layout !== undefined) told(who, c);
			return { output: [{ type: "text", text: `${who === as ? "Your" : `Thread ${who}'s`} view wears: ${describe(c)}.` }] };
		}
		if (args.action === "list") {
			const ix = await index();
			return { output: [{ type: "text", text: listText(ix, roomArg(ix, room, as)) }] };
		}
		if (args.action === "flag") {
			// Straight to the main chat, which makes it a gated todo (a todo another thread owns: to its owner).
			const said = String(args.text ?? "").trim();
			if (!said) throw new Error("flag needs text");
			const ix = await index();
			const to = await flagUp(ix, as, said, (cid) => api.conversation(cid as ConversationId, context), context, { todos: () => api.snapshot(Todos, ix.root as ConversationId, context).then((d) => d?.items as any), todo: args.todo, main: true });
			return { output: [{ type: "text", text: `Flagged to ${to}.` }] };
		}
		if (args.action === "tell") {
			return await executeTell({ to: args.id, text: args.text, kind: args.kind, refs: args.refs, now: args.now, steer: args.steer }, api, context);
		}
		// An id given as an address ("log-room/ui") or organ alias ("core") becomes its numeric id; numeric ids, and
		// anything that is neither, pass through as before (so "no artifact <x>" and the like read the same).
		const id = typeof args.id === "string" && !/^\d+$/.test(args.id.trim()) ? (resolveAddress(await index(), args.id, ORGAN_ALIASES) ?? idOf(args.id)!) : idOf(args.id)!;
		if (args.action === "move") {
			const said = await api.commit(async (tx) => roomActIn(tx, args.action, { id, room, as }), context);
			return { output: [{ type: "text", text: said }] };
		}
		if (args.action === "read") {
			const ix = await index();
			if (isRoom(ix, id)) return { output: [{ type: "text", text: listText(ix, id as number) }] };
			const doc = await api.snapshot(Artifact, id as ConversationId, context);
			if (!doc?.version) throw new Error(`no artifact ${id}`);
			const v = args.version ? doc.versions.find((x) => x.n === Number(args.version)) : undefined;
			if (args.version && !v) throw new Error(`artifact ${id} has versions 1-${doc.version}`);
			const source = v ? v.source : doc.source;
			const listed = (ix.items ?? []).some((i) => i.id === id);
			const file = doc.path ? ` · file ${doc.path}${doc.readOnly ? " (read-only)" : ""}` : "";
			const share = shareLine(Number(id), logHome());
			const deleted = listed ? "" : " · deleted from list";
			return { output: [{ type: "text", text: `${doc.title} (${doc.type}) v${v ? v.n : doc.version} of ${doc.version}${deleted}${file}${share ? ` · ${share}` : ""}\n\n${source}` }] };
		}
		if (args.action === "update") {
			const a = await api.commit(async (tx) => updateIn(tx, id, { ...args, message: await askingMessage(tx, as), by: as, writer: { kind: "thread", id: as }, as, asked: await maxAsked(tx, as) }), context);
			flagNotes(id, a);
			if (a.room) return { output: [{ type: "text", text: a.same ? `No change; room ${id} stays "${a.title}".` : `Room ${id} is now "${a.title}".` }] };
			await api.details({ artifact: { id, title: a.title, type: a.type ?? "html", version: a.version ?? 0 } }, context);
			return { output: [{ type: "text", text: a.path ? `${id} moved to ${a.path}; still v${a.version}.` : a.renamed ? `${id} is now "${a.title}"; still v${a.version}.` : a.same ? `No change; ${id} stays v${a.version}.` : `${id} is now v${a.version}.` }] };
		}
		if (args.action === "delete") {
			// Off the list; its doc, versions and thread stay in the durable history.
			const gone = await api.commit(async (tx) => deleteIn(tx, id, as), context);
			if (!gone) throw new Error(`no artifact or room ${id} on the list`);
			return { output: [{ type: "text", text: `Deleted ${gone.room ? "room " : ""}${id} "${gone.title}" from the list${gone.room ? "; what was homed in it moved up to its home" : ""} (its history stays in the log).` }] };
		}
		throw new Error(`action is ${ACTIONS.join(", ")}`);
	},
});

export interface TellToolArgs {
	to: string | number;
	text: string;
	kind?: "ask" | "report" | "fyi";
	refs?: string[];
	now?: boolean;
	steer?: boolean;
}

type PinnedTellTarget = { id: number; title: string; requestId?: string };
// Where a tell went, and how far the receiver's Pi record got (TellHandling below). No receipt claims the receiver
// reviewed, acted on or resolved a tell: Pi records placement and turn completion, not substance.
export type TellDelivery = "queued_followUp" | "queued_steer" | "placed" | "mailbox" | "submitted" | "withdrawn";
// Pi's `done` means the receiver's turn finished with the tell in context (`turn_completed`), not that it was acted on
// or resolved; `unanswered` keeps a placed entry (the turn ended without an answer); `withdrawn` never reached the
// transcript; `unknown` is a record we cannot read.
export type TellHandling = "pending" | "turn_completed" | "unanswered" | "withdrawn" | "unknown";
// The parts of Pi's SubmissionRecord a receipt reports: status, the transcript entry if placed, and the reason.
export type SubmissionView = { status?: string; entry?: number | string; reason?: string };

// Pi's Submission exposes its record through `status(context)` (an async method), not a `status` field: reading
// `sub.status` as a string saw a function, so a busy target's queued follow-up was reported as placed. Unknown shapes
// return undefined, and the caller only claims "queued" on an explicit "queued".
export const submissionRecord = async (sub: unknown, context: unknown): Promise<SubmissionView | undefined> => {
	const s = sub as { status?: unknown } | null | undefined;
	const raw: any = typeof s?.status === "function" ? await (s.status as (ctx: unknown) => Promise<unknown>).call(s, context) : s;
	return viewOf(raw);
};
const viewOf = (raw: any): SubmissionView | undefined => {
	if (!raw || typeof raw !== "object") return undefined;
	const entry = raw.entry ?? raw.entryId;
	const view: SubmissionView = {
		...(typeof raw.status === "string" ? { status: raw.status } : {}),
		...((typeof entry === "number" && Number.isFinite(entry)) || (typeof entry === "string" && entry) ? { entry } : {}),
		...(typeof raw.reason === "string" && raw.reason ? { reason: raw.reason } : {}),
	};
	return view.status || view.entry !== undefined ? view : undefined;
};

export const submissionStatus = async (sub: unknown, context: unknown): Promise<string | undefined> => {
	const s = sub as { status?: unknown } | null | undefined;
	if (typeof s?.status === "function") {
		const record = (await (s.status as (ctx: unknown) => Promise<{ status?: unknown } | undefined>).call(s, context)) ?? undefined;
		return typeof record?.status === "string" ? record.status : undefined;
	}
	return typeof s?.status === "string" ? s.status : undefined;
};

// Whether a letter with this exact id still waits in the target's mailbox; an unreadable store reads as no letter.
// The mailbox's admission record for this exact letter id (kept after drain); an unreadable store reads as none.
const admittedLetter = (id: number, requestId: string, home: string): MailAdmission | undefined => {
	try {
		return mailAdmission(id, requestId, home);
	} catch {
		return undefined;
	}
};
const pendingLetter = (id: number, requestId: string, home: string): boolean => {
	try {
		return mailbox(id, home).some((l: any) => l?.id === requestId);
	} catch {
		return false;
	}
};

export const executeTell = async (
	args: { to?: string | number; text?: string; kind?: string; refs?: string[]; now?: boolean; steer?: boolean },
	api: any,
	context: any,
	opts: { home?: string; aliases?: Record<string, number> } = {},
) => {
	const as = api.conversationId as number;
	const home = opts.home ?? logHome();
	const said = String(args.text ?? "").trim();
	if (!said) throw new Error("tell needs text");
	const ix = (await api.snapshot(ArtifactIndex, context)) ?? { items: [], rooms: [] };
	// Pin resolved target + requestId across retries via pi-durable memo so name changes or new collisions cannot retarget a retry.
	const existingPin = typeof api.memo === "function" ? (await api.memo("tell.target", context)) as PinnedTellTarget | undefined : undefined;
	let id: number;
	let title: string;
	let requestId: string | undefined;
	if (existingPin && typeof existingPin.id === "number" && Number.isFinite(existingPin.id)) {
		id = existingPin.id;
		title = thingOf(ix, id)?.title ?? existingPin.title ?? (id === ix.root ? "Main chat" : `thread ${id}`);
		requestId = typeof existingPin.requestId === "string" && existingPin.requestId ? existingPin.requestId : undefined;
	} else {
		const resolved = resolveTargetInfo(ix, args.to, opts.aliases ?? ORGAN_ALIASES);
		id = resolved.id;
		title = resolved.title;
		requestId = typeof api.callId === "string" && api.callId ? `tell:${as}:${api.callId}` : undefined;
		if (typeof api.memo === "function") {
			const pinned = (await api.memo("tell.target", { id, title, ...(requestId ? { requestId } : {}) }, context)) as PinnedTellTarget | undefined;
			if (pinned && typeof pinned.id === "number") {
				id = pinned.id;
				title = thingOf(ix, id)?.title ?? pinned.title ?? title;
				requestId = typeof pinned.requestId === "string" && pinned.requestId ? pinned.requestId : requestId;
			}
		}
	}
	const conv = await api.conversation(id as ConversationId, context);
	if (!conv) throw new Error(`no artifact thread ${id}`);
	// A todo it names: its state as of now, read here at delivery, not as the sender saw it.
	const items = ((await api.snapshot(Todos, ix.root as ConversationId, context))?.items ?? []) as any[];
	// Typed between threads: a kind, and refs checked here.
	const kind = args.kind && ["ask", "report", "fyi"].includes(args.kind) ? args.kind : undefined;
	const checked = checkRefs(args.refs, { todoIds: new Set(items.map((t) => t.id)), db: `${home}/log.sqlite`, artifactIndex: ix });
	const head = kind ? `(${kind}) ` : "";
	const draft = thirdInput(withTodoLines(ix, head + said + refsLine(checked), said, items), as === ix.root || !thingOf(ix, as) ? "log (main chat)" : nameOf(ix, as));
	const steer = args.steer === true;
	const wakeNow = args.now === true;
	const whenBusy = steer ? "steer" : "followUp";
	const label = `${id} ("${title}")`;
	const finish = async (delivery: TellDelivery, handling: TellHandling, text: string, extra: Record<string, unknown> = {}) => {
		if (typeof api.details === "function") {
			await api.details({ tell: { id, title, delivery, handling, ...(steer && delivery === "queued_steer" ? { steer: true } : {}), ...extra } }, context);
		}
		return { output: [{ type: "text" as const, text }] };
	};
	// A receipt from Pi's full record. queued/placed are submitted-pending; `done` is only "turn completed"; an
	// `unanswered` record with an entry is placed (durably in the transcript) and is never called withdrawn; only one
	// without an entry is withdrawn. Anything else is unknown, never queued or placed.
	const entryNote = (rec: SubmissionView | undefined) => (rec?.entry !== undefined ? ` Entry ${rec.entry}.` : "");
	const recExtra = (rec: SubmissionView | undefined) => ({
		...(rec?.entry !== undefined ? { entry: rec.entry } : {}),
		...(rec?.reason ? { reason: rec.reason } : {}),
	});
	const fromRecord = (rec: SubmissionView | undefined) => {
		const s = rec?.status;
		const x = recExtra(rec);
		if (s === "queued") {
			if (steer) return finish("queued_steer", "pending", `Steered ${label} mid-turn (delivery: queued steer; handling: pending next tool-round boundary).`, x);
			return finish("queued_followUp", "pending", `Queued follow-up for ${label} (delivery: queued followUp, no mid-turn interrupt; handling: pending until the current turn finishes, or its next tool call after threads.promoteAfterSec).`, x);
		}
		if (s === "placed") return finish("placed", "pending", `Delivered to ${label} now (delivery: placed/wake; handling: pending).${entryNote(rec)}`, x);
		if (s === "done")
			return finish("placed", "turn_completed", `Delivered to ${label} earlier (delivery: placed; handling: turn completed — the receiver's turn finished with it in context; that does not mean it was acted on or resolved).${entryNote(rec)}`, x);
		if (s === "unanswered" && rec?.entry !== undefined)
			return finish("placed", "unanswered", `Placed in ${label}'s transcript as entry ${rec.entry} (delivery: placed; handling: unanswered${rec.reason ? ` — reason: ${rec.reason}` : ""}). The entry is durably there; no resend needed.`, x);
		if (s === "unanswered")
			return finish("withdrawn", "withdrawn", `Tell to ${label} was withdrawn before placement (delivery: withdrawn${rec?.reason ? `, reason: ${rec.reason}` : ""}; handling: none). It is not in the target's transcript; resend if it still matters.`, x);
		if (s) return finish("submitted", "unknown", `Submitted to ${label} (delivery: submitted; Pi status "${s}" unrecognized; handling: unknown).${entryNote(rec)}`, x);
		return finish("submitted", "unknown", `Submitted to ${label} (delivery: submitted, placement unconfirmed; handling: unknown).`, x);
	};
	// Pi's request-id domain for this target: the committed record for `rid`, or undefined (also when unreadable).
	// A tool's api.conversation() returns a ConversationHandle ({ id, submit, admit, abort, waitForIdle }) with no
	// commit; the read goes through the tool's own api.commit, and conv.commit only serves hosts without one.
	const piRecord = async (rid: string): Promise<SubmissionView | undefined> => {
		const commit = typeof api.commit === "function" ? api.commit.bind(api) : typeof conv.commit === "function" ? conv.commit.bind(conv) : undefined;
		if (!commit) return undefined;
		try {
			return viewOf(await commit((tx: any) => tx.submissionByRequest(conv.id ?? id, rid), context));
		} catch {
			return undefined;
		}
	};
	// Idle targets get mail: fyi is passive (never wakes the target; it rides the next natural wake), anything else is
	// deferred (delivered at the next wake, or by the bounded sweep when triage finds it needs one).
	const mailMode = kind === "fyi" ? "passive" : "deferred";
	const mailed = (replayed: boolean) =>
		finish(
			"mailbox",
			"pending",
			`Mailed to ${label} (delivery: mailbox; handling: pending next wake${replayed ? ", already mailed" : ""} — ` +
				(mailMode === "passive"
					? "passive fyi: never wakes the target, it rides the next natural wake"
					: "deferred: delivered at the next wake, or by the bounded mail sweep if triage finds it needs one") +
				"; pass now: true to wake immediately).",
			{ mailbox: mailMode, ...(replayed ? { replayed: true } : {}) },
		);
	// A replayed tell whose letter the mailbox already drained: report the mail delivery's own Pi record.
	const drained = async (deliveryRequestId: string | undefined) => {
		const rec = deliveryRequestId ? await piRecord(deliveryRequestId) : undefined;
		const s = rec?.status;
		const handling: TellHandling =
			s === "queued" || s === "placed" ? "pending" : s === "done" ? "turn_completed" : s === "unanswered" ? (rec?.entry !== undefined ? "unanswered" : "withdrawn") : "unknown";
		const how =
			handling === "pending" ? "pending"
			: handling === "turn_completed" ? "turn completed — the receiver's turn finished with it in context; that does not mean it was acted on or resolved"
			: handling === "unanswered" ? `unanswered${rec?.reason ? ` — reason: ${rec.reason}` : ""}, entry durably in the transcript`
			: handling === "withdrawn" ? `withdrawn${rec?.reason ? ` — reason: ${rec.reason}` : ""}; not in the target's transcript`
			: "unknown — the mail delivery's Pi record is unreadable";
		return finish(
			"mailbox",
			handling,
			`Already mailed to ${label} and delivered with its mail (delivery: mailbox, drained${s ? `, Pi ${s}` : ""}; handling: ${how}). Not sent again.${entryNote(rec)}`,
			{ mailbox: mailMode, replayed: true, drained: true, ...(deliveryRequestId ? { deliveryRequestId } : {}), ...recExtra(rec) },
		);
	};
	const entryData = draft.entry.data as Record<string, unknown>;
	Object.assign(entryData, {
		from: as,
		to: Number(id),
		toTitle: title,
		...(kind && { kind }),
		...(checked.length && { refs: checked }),
		how: steer ? "steer" : wakeNow ? "now" : "followUp",
		deliveryMode: whenBusy,
		...(steer ? { steer: true } : {}),
	});
	if (wakeNow) {
		const sub = await conv.submit({ ...draft, whenBusy, ...(requestId ? { requestId } : {}) } as any, context);
		// Pi returns the existing submission for a replayed requestId, so a crash/replay reports its real state.
		return fromRecord(await submissionRecord(sub, context));
	}
	// Crash/replay of a routine tell. Evidence, in order: the memo (written after post), the mailbox's own admission
	// record (written with the letter, kept after drain — covers a crash between post and memo), the pending letter, and
	// Pi's request-id domain for this requestId (an earlier direct admission). Any hit answers without a second send.
	if (requestId) {
		const memoMailed = typeof api.memo === "function" ? ((await api.memo("tell.mailed", context)) as { requestId?: string } | undefined) : undefined;
		const admission = admittedLetter(id, requestId, home);
		if (admission?.deliveredAt !== undefined) return drained(admission.deliveryRequestId);
		if (memoMailed?.requestId === requestId || admission || pendingLetter(id, requestId, home)) {
			if (memoMailed?.requestId !== requestId && typeof api.memo === "function") await api.memo("tell.mailed", { requestId }, context);
			return mailed(true);
		}
		const direct = await piRecord(requestId);
		if (direct) return fromRecord(direct);
	}
	// Routine tells queue as followUp on a busy thread (no mid-turn context shift) and mail on idle;
	// only explicit steer: true interrupts a busy target mid-turn. whenIdle: "reject" means a routine tell never starts a
	// run of its own (an idle target, even one with a queued reset, refuses it and writes nothing).
	let sub: unknown;
	try {
		sub = await conv.submit({ ...draft, whenBusy, whenIdle: "reject", ...(requestId ? { requestId } : {}) } as any, context);
	} catch (e) {
		const err = e as { name?: string; message?: string } | null;
		if (err?.name !== "ConversationIdle" && !/idle/i.test(String(err?.message))) throw e;
		entryData.how = "mail";
		entryData.deliveryMode = "mailbox";
		delete entryData.steer;
		const res = post(
			id as number,
			{ ...(requestId ? { id: requestId } : {}), text: draft.content, by: draft.entry.data.by, at: draft.entry.data.at, data: entryData },
			home,
		);
		if (requestId && typeof api.memo === "function") await api.memo("tell.mailed", { requestId }, context);
		return mailed(!res.posted && res.reason === "same_id");
	}
	// Admission on a busy target queues; a replayed requestId may already be placed, answered or withdrawn.
	return fromRecord(await submissionRecord(sub, context));
};

export const tellTool = defineTool({
	name: "tell",
	subject: (args: any) => ({ to: String(args?.to ?? ""), ...(args?.kind ? { kind: String(args.kind) } : {}), ...(args?.steer ? { steer: true } : {}) }),
	description:
		"Send a message to another thread by address, name or id (e.g. to: 'log-room/ui', 'codemode/figures', 'core', 'library', or '267519'). " +
		"An address is the thread's room path in kebab-case ('main' is the main chat; artifact list shows each one's); organ names (core, ui, todos, workers, memory, library, usage, artifacts, mesh, log-room) work too. " +
		"Routine tells queue as follow-up if the target is busy (no mid-turn context shift) or mail for next wake if idle. " +
		"Pass now: true to wake an idle thread immediately; pass steer: true only for explicit urgent corrections that must steer a busy target mid-turn. " +
		"Defaults to kind: 'fyi'; use 'ask' (wants answer/action) or 'report' (says what was done), plus optional refs.",
	parameters: {
		type: "object",
		required: ["to", "text"],
		properties: {
			to: { type: "string", description: "Target thread: an address ('log-room/ui', 'codemode/figures', 'main'), an organ name ('core', 'ui', 'library'), a name ('codemode'), or numeric thread id" },
			text: { type: "string", description: "Message for the target thread" },
			kind: { type: "string", enum: ["ask", "report", "fyi"], description: "ask | report | fyi (default: fyi)" },
			refs: { type: "array", items: { type: "string" }, description: "Verifiable refs: commit:<hash>[@<repo>], entry:<id>, todo:<id>, path:<file>, artifact:<id>" },
			now: { type: "boolean", description: "true to wake an idle thread immediately; queues as follow-up if busy" },
			steer: { type: "boolean", description: "true only for explicit urgent corrections that must interrupt a busy target mid-turn" },
		},
	},
	execute: async (rawArgs, api, context) => {
		const args = rawArgs as TellToolArgs;
		return await executeTell({ to: args.to, text: args.text, kind: args.kind ?? "fyi", refs: args.refs, now: args.now, steer: args.steer }, api, context);
	},
});

export const artifactExtension = defineExtension({ name: "artifacts", namespaces: [artifactNamespace], tools: [artifactTool, tellTool] });

// The chat's line for a direct tell call (log.ts's toMessage).
export const tellStep = (c: { id: string; name: string; arguments?: Record<string, any> }) => {
	const a = c.arguments ?? {};
	const to = a.to ?? a.id ?? "";
	const kind = a.kind ?? "fyi";
	const text = String(a.text ?? "").trim();
	const summary = `tell ${to}${kind ? ` (${kind})` : ""}${a.steer ? " steer" : ""}${a.now ? " now" : ""}`;
	return { id: c.id, name: c.name, summary, artifact: { action: "tell", ...(to !== "" && { id: to }), ...(text && { text: text.length > 280 ? `${text.slice(0, 279)}…` : text }), call: c.id } };
};

// The chat's line for an artifact call (log.ts's toMessage): what it did, and which artifact, for the card.
export const artifactStep = (c: { id: string; name: string; arguments?: Record<string, any> }) => {
	const a = c.arguments ?? {};
	const summary =
		a.action === "create" && a.path
			? `open ${a.path}`
			: a.action === "create"
				? `create ${a.type ?? ""} "${a.title ?? ""}"${a.room ? ` in room ${a.room}` : ""}`
				: a.action === "room"
					? `room "${a.title ?? ""}"${a.room ? ` in room ${a.room}` : ""}`
					: a.action === "flag"
						? "flag for the user"
						: `${a.action ?? ""} ${a.id ?? a.room ?? ""}${a.version ? ` v${a.version}` : ""}${a.room && a.id ? ` → room ${a.room}` : ""}`;
	const text = a.action === "tell" && String(a.text ?? "").trim();
	return { id: c.id, name: c.name, summary, artifact: { action: a.action, ...(a.id && { id: a.id }), ...(text && { text: text.length > 280 ? `${text.slice(0, 279)}…` : text }), call: c.id } };
};
