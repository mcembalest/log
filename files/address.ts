// Thread addresses: human-readable hierarchical path slugs for rooms and artifacts (Slice A1 of Thread Addressing).
// Pure and deterministic over an ArtifactIndexView: the main chat is "main"; everything else is the path of its
// home rooms below the main chat, one kebab-case segment each, joined by "/" (e.g. "log-room/ui", "codemode/figures").
// Numeric ids stay the durable identity; an address is a derived name that follows renames and moves.
import type { ArtifactIndexView, ThingLike } from "./folders.ts";

export const SEGMENT_MAX = 48;
export const ROOT_ADDRESS = "main";

// Non-truncating lookup segment normalizer: NFKD strip diacritics, lowercase, collapse non-a-z0-9 to "-",
// trim leading/trailing "-", fallback "untitled". Used by normalizeAddress so disambiguated "<slug>-<id>"
// segments longer than SEGMENT_MAX are not truncated during lookup.
const normalizeSegment = (title: string): string => {
	const ascii = String(title ?? "")
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.toLowerCase();
	return ascii.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "untitled";
};

// One path segment from a title: lowercase ASCII a-z0-9 and "-", runs of anything else collapsed to one "-",
// no leading/trailing "-", at most SEGMENT_MAX chars; "untitled" when nothing is left.
export const slugSegment = (title: string): string => {
	const seg = normalizeSegment(title).slice(0, SEGMENT_MAX).replace(/-+$/, "");
	return seg || "untitled";
};

// A typed address as a lookup key: trimmed, case-insensitive, optional leading "/" (and "main/"), each segment
// normalized without truncating to SEGMENT_MAX so colliding "<slug>-<id>" addresses round-trip accurately.
export const normalizeAddress = (raw: string): string => {
	const segs = String(raw ?? "").trim().split("/").map((s) => s.trim()).filter(Boolean);
	if (segs.length > 1 && normalizeSegment(segs[0]) === ROOT_ADDRESS) segs.shift();
	return segs.map(normalizeSegment).join("/");
};

export interface AddressMaps {
	byId: Map<number, string>;
	byAddress: Map<string, number>;
}

// Every listed room and artifact once (a room wins over an item with the same id, as thingOf does).
const things = (ix: ArtifactIndexView): ThingLike[] => {
	const seen = new Set<number>();
	const out: ThingLike[] = [];
	for (const t of [...(ix.rooms ?? []), ...ix.items]) {
		if (seen.has(t.id)) continue;
		seen.add(t.id);
		out.push(t);
	}
	return out;
};

// Each thing's own segment among its siblings (same home, rooms and items together): the lowest id with a given slug
// keeps it bare, later ones get "<slug>-<id>", so creating a newer sibling never renames an older one. Directly under
// the main chat, "main" and all-digit slugs are reserved (the root's address and numeric ids) and always get the suffix.
const segments = (ix: ArtifactIndexView, all: readonly ThingLike[], rooms: ReadonlyMap<number, ThingLike>): Map<number, string> => {
	const groups = new Map<number | null, { id: number; seg: string }[]>();
	for (const t of all) {
		if (t.id === ix.root) continue;
		const home = t.home == null || t.home === ix.root || !rooms.has(t.home) ? null : t.home;
		const g = groups.get(home) ?? [];
		g.push({ id: t.id, seg: slugSegment(t.title) });
		groups.set(home, g);
	}
	const out = new Map<number, string>();
	for (const [home, g] of groups) {
		const top = home === null;
		g.sort((a, b) => a.id - b.id);
		const taken = new Set<string>();
		for (const { id, seg } of g) {
			const reserved = top && (seg === ROOT_ADDRESS || /^\d+$/.test(seg));
			let chosen = reserved || taken.has(seg) ? `${seg}-${id}` : seg;
			while (taken.has(chosen)) chosen = `${chosen}-${id}`;
			taken.add(chosen);
			out.set(id, chosen);
		}
	}
	return out;
};

// The most segments a path address may have. Deeper chains (and cyclic ones) are addressed by their numeric id.
export const ADDRESS_DEPTH_MAX = 64;

// Every listed thing's path address below the main chat, memoized along the ancestry so a whole snapshot costs O(N)
// map lookups (each thing is walked once, not once per descendant). A thing maps to undefined when its chain loops
// (or hangs below a loop) or exceeds ADDRESS_DEPTH_MAX segments. The walk follows homes through listed rooms only
// and ends at the root or at a missing/non-room home (which segments() also treats as top level), so a complete chain
// is exactly what the sibling segments were chosen against.
const fullPaths = (
	all: readonly ThingLike[],
	rooms: ReadonlyMap<number, ThingLike>,
	seg: ReadonlyMap<number, string>,
	root: number | undefined,
): Map<number, { address: string; depth: number } | undefined> => {
	const memo = new Map<number, { address: string; depth: number } | undefined>();
	const onStack = new Set<number>();
	for (const t of all) {
		if (t.id === root || memo.has(t.id)) continue;
		// Climb until a resolved ancestor, the root, the top, or a thing already on this climb (a cycle).
		const stack: ThingLike[] = [];
		let base: { address: string; depth: number } | undefined = { address: "", depth: 0 };
		for (let x: ThingLike | undefined = t; x; x = x.home == null ? undefined : rooms.get(x.home)) {
			if (x.id === root) break;
			if (memo.has(x.id)) { base = memo.get(x.id); break; }
			if (onStack.has(x.id)) { base = undefined; break; } // cycle: no well-defined ancestry for anything on it or below
			onStack.add(x.id);
			stack.push(x);
		}
		for (let i = stack.length - 1; i >= 0; i--) {
			const x = stack[i];
			onStack.delete(x.id);
			// Too deep: never omit the top ancestors; the thing and everything below it keep their numeric ids.
			base = base === undefined || base.depth >= ADDRESS_DEPTH_MAX ? undefined
				: { address: base.depth ? `${base.address}/${seg.get(x.id) ?? String(x.id)}` : (seg.get(x.id) ?? String(x.id)), depth: base.depth + 1 };
			memo.set(x.id, base);
		}
	}
	return memo;
};

// The deterministic address of every listed thing, and the reverse lookup by normalized address. byAddress holds only
// path addresses; a thing without one (too deep, cyclic) maps to its numeric id in byId and resolves by number.
export const addressMap = (ix: ArtifactIndexView): AddressMaps => {
	const all = things(ix);
	const rooms = new Map((ix.rooms ?? []).map((r) => [r.id, r]));
	const seg = segments(ix, all, rooms);
	const byId = new Map<number, string>();
	const byAddress = new Map<string, number>();
	if (ix.root !== undefined) {
		byId.set(ix.root, ROOT_ADDRESS);
		byAddress.set(ROOT_ADDRESS, ix.root);
	}
	const paths = fullPaths(all, rooms, seg, ix.root);
	for (const t of all) {
		if (t.id === ix.root) continue;
		// The complete chain of rooms from below the main chat down to t (homePath in folders.ts, without the root).
		// Never truncated: a chain deeper than ADDRESS_DEPTH_MAX segments, or one that loops back on itself, has no
		// path address and falls back to the numeric id, so two distinct chains can never share a (partial) path.
		const path = paths.get(t.id);
		if (path === undefined) {
			byId.set(t.id, String(t.id));
			continue;
		}
		const address = path.address;
		byId.set(t.id, address);
		if (!byAddress.has(address)) byAddress.set(address, t.id);
	}
	return { byId, byAddress };
};

export const addressOf = (ix: ArtifactIndexView, id: number): string => {
	if (id === ix.root) return ROOT_ADDRESS;
	return addressMap(ix).byId.get(id) ?? String(id);
};

// The id at a typed address ("log-room/ui", "/main", "Main/Log Room/UI"), or undefined.
export const idAtAddress = (ix: ArtifactIndexView, raw: string, maps: AddressMaps = addressMap(ix)): number | undefined => {
	const key = normalizeAddress(raw);
	return key ? maps.byAddress.get(key) : undefined;
};

// Organ roles (server/organs.ts readOrgans: role -> thread id) as the names threads use for them: each role by its own
// name, plus "core" for the log organ, "library" for ref and "log-room" for room.
const ROLE_ALIASES: Record<string, readonly string[]> = { log: ["core"], ref: ["library"], room: ["log-room"] };
export const organAliases = (organs: Record<string, number>): Record<string, number> => {
	const out: Record<string, number> = {};
	for (const [role, id] of Object.entries(organs)) {
		if (!Number.isInteger(id) || id <= 0) continue;
		for (const name of [role, ...(ROLE_ALIASES[role] ?? [])]) out[name] = id;
	}
	return out;
};
export const aliasId = (aliases: Record<string, number> | undefined, raw: string): number | undefined => {
	if (!aliases) return undefined;
	const key = String(raw ?? "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
	const id = Object.hasOwn(aliases, key) ? aliases[key] : undefined;
	return typeof id === "number" && Number.isFinite(id) ? id : undefined;
};

// Exact (never fuzzy) resolution: a numeric id, the canonical address, or an organ alias, in that order.
export const resolveAddress = (ix: ArtifactIndexView, raw: number | string | null | undefined, aliases?: Record<string, number>): number | undefined => {
	if (raw === undefined || raw === null) return undefined;
	if (typeof raw === "number") return Number.isFinite(raw) ? raw : undefined;
	const text = String(raw).trim();
	if (!text) return undefined;
	if (/^\d+$/.test(text)) return Number(text);
	return idAtAddress(ix, text) ?? aliasId(aliases, text);
};
