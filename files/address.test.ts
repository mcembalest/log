import assert from "node:assert/strict";
import test from "node:test";
import { ADDRESS_DEPTH_MAX, addressMap, addressOf, aliasId, idAtAddress, normalizeAddress, organAliases, resolveAddress, slugSegment, SEGMENT_MAX } from "./address.ts";
import { ancestryVisibility, homePath, listText, resolveTarget, resolveTargetInfo, roomArg, roomIndex, type ArtifactIndexView, type ThingLike } from "./folders.ts";

const IX: ArtifactIndexView = {
	root: 1,
	rooms: [
		{ id: 1, title: "Main chat", home: null },
		{ id: 100, title: "Log Room", home: 1 },
		{ id: 101, title: "UI", home: 100 },
		{ id: 102, title: "Archive", home: 100 },
		{ id: 200, title: "Research", home: 1 },
		{ id: 300, title: "CodeMode", home: 1 },
		{ id: 400, title: "Archive", home: 1 },
	],
	items: [
		{ id: 201, title: "Languages", home: 200 },
		{ id: 301, title: "Paper Draft", home: 300 },
		{ id: 302, title: "Figures", home: 300 },
		{ id: 500, title: "Log", home: 1 },
	],
};

const clone = (ix: ArtifactIndexView): { root?: number; rooms: any[]; items: any[] } => ({
	root: ix.root,
	rooms: (ix.rooms ?? []).map((r) => ({ ...r })),
	items: ix.items.map((i) => ({ ...i })),
});

test("slugSegment: lowercase ASCII kebab-case, collapsed, trimmed, bounded, with fallback", () => {
	assert.equal(slugSegment("Log Room"), "log-room");
	assert.equal(slugSegment("  Paper  Draft!! v2 "), "paper-draft-v2");
	assert.equal(slugSegment("--UI--"), "ui");
	assert.equal(slugSegment("a/b\\c.d_e"), "a-b-c-d-e");
	assert.equal(slugSegment("Café Crème"), "cafe-creme");
	assert.equal(slugSegment(""), "untitled");
	assert.equal(slugSegment("   "), "untitled");
	assert.equal(slugSegment("!!!???"), "untitled");
	assert.equal(slugSegment("日本語"), "untitled");
	assert.equal(slugSegment("🚀 Launch"), "launch");
	const long = slugSegment("word ".repeat(40));
	assert.ok(long.length <= SEGMENT_MAX, long);
	assert.doesNotMatch(long, /^-|-$/);
	assert.match(long, /^[a-z0-9-]+$/);
	assert.equal(slugSegment("x".repeat(100)), "x".repeat(SEGMENT_MAX));
});

test("addressOf: root is main; nested rooms and artifacts are kebab paths below it", () => {
	assert.equal(addressOf(IX, 1), "main");
	assert.equal(addressOf(IX, 100), "log-room");
	assert.equal(addressOf(IX, 101), "log-room/ui");
	assert.equal(addressOf(IX, 201), "research/languages");
	assert.equal(addressOf(IX, 301), "codemode/paper-draft");
	assert.equal(addressOf(IX, 302), "codemode/figures");
	assert.equal(addressOf(IX, 500), "log");
});

test("addressOf: same title in different rooms keeps bare segments in each", () => {
	assert.equal(addressOf(IX, 102), "log-room/archive");
	assert.equal(addressOf(IX, 400), "archive");
});

test("addressOf: unknown or unlisted ids fall back to the number", () => {
	assert.equal(addressOf(IX, 999999), "999999");
	assert.equal(addressOf({ items: [] }, 7), "7");
});

test("sibling collisions: lowest id keeps the bare slug, later ones get -<id>, stable as newer siblings arrive", () => {
	const ix = clone(IX);
	ix.items.push({ id: 303, title: "figures", home: 300 }, { id: 304, title: "Figures!", home: 300 });
	ix.rooms.push({ id: 305, title: "FIGURES", home: 300 }); // rooms and items share the namespace
	assert.equal(addressOf(ix, 302), "codemode/figures");
	assert.equal(addressOf(ix, 303), "codemode/figures-303");
	assert.equal(addressOf(ix, 304), "codemode/figures-304");
	assert.equal(addressOf(ix, 305), "codemode/figures-305");
	const before = addressMap(ix).byId;
	ix.items.push({ id: 9000, title: "Figures", home: 300 });
	const after = addressMap(ix).byId;
	for (const [id, a] of before) assert.equal(after.get(id), a, `address of ${id} changed`);
	assert.equal(after.get(9000), "codemode/figures-9000");
});

test("sibling collisions are decided by id, not list order", () => {
	const ix = clone(IX);
	ix.items.unshift({ id: 350, title: "Figures", home: 300 }); // listed first, but newer than 302
	assert.equal(addressOf(ix, 302), "codemode/figures");
	assert.equal(addressOf(ix, 350), "codemode/figures-350");
});

test("reserved top-level segments: main and all-digit slugs never shadow the root or numeric ids", () => {
	const ix = clone(IX);
	ix.rooms.push({ id: 600, title: "Main", home: 1 }, { id: 601, title: "2024", home: 1 }, { id: 602, title: "2024", home: 100 });
	assert.equal(addressOf(ix, 600), "main-600");
	assert.equal(addressOf(ix, 601), "2024-601");
	assert.equal(addressOf(ix, 602), "log-room/2024");
	assert.equal(resolveTarget(ix, "main"), 1);
	assert.equal(resolveTarget(ix, "2024"), 2024); // numeric ids always win
	assert.equal(resolveTarget(ix, "2024-601"), 601);
});

test("empty, unicode and punctuation titles get usable addresses", () => {
	const ix = clone(IX);
	ix.items.push({ id: 700, title: "", home: 200 }, { id: 701, title: "???", home: 200 }, { id: 702, title: "Ünïcödé — Notes", home: 200 });
	assert.equal(addressOf(ix, 700), "research/untitled");
	assert.equal(addressOf(ix, 701), "research/untitled-701");
	assert.equal(addressOf(ix, 702), "research/unicode-notes");
	assert.equal(resolveTarget(ix, "research/untitled-701"), 701);
});

test("renames and moves: the address follows the index, the id stays", () => {
	const ix = clone(IX);
	ix.rooms.find((r) => r.id === 300).title = "Code Mode";
	assert.equal(addressOf(ix, 302), "code-mode/figures");
	ix.items.find((i) => i.id === 302).home = 100;
	assert.equal(addressOf(ix, 302), "log-room/figures");
	ix.rooms.find((r) => r.id === 100).home = 200; // move a room: everything under it follows
	assert.equal(addressOf(ix, 101), "research/log-room/ui");
	assert.equal(resolveTarget(ix, "research/log-room/ui"), 101);
	assert.throws(() => resolveTarget(ix, "log-room/ui"), /no thread matching/);
});

test("addressMap: deterministic both ways; reverse lookup is case-insensitive and tolerant", () => {
	const a = addressMap(IX);
	const b = addressMap(clone(IX));
	assert.deepEqual([...a.byId], [...b.byId]);
	assert.deepEqual([...a.byAddress], [...b.byAddress]);
	for (const [id, addr] of a.byId) assert.equal(a.byAddress.get(addr), id);
	assert.equal(a.byId.size, 11);
	assert.equal(normalizeAddress("/Log Room/UI/"), "log-room/ui");
	assert.equal(normalizeAddress("main/log-room/ui"), "log-room/ui");
	assert.equal(idAtAddress(IX, "/LOG-ROOM/ui"), 101);
	assert.equal(idAtAddress(IX, "Main/Log Room/UI"), 101);
	assert.equal(idAtAddress(IX, "main"), 1);
	assert.equal(idAtAddress(IX, "/main"), 1);
	assert.equal(idAtAddress(IX, "log-room/nope"), undefined);
	assert.equal(idAtAddress(IX, ""), undefined);
});

test("a cyclic home chain still terminates", () => {
	const ix: ArtifactIndexView = { root: 1, rooms: [{ id: 1, title: "Main chat", home: null }, { id: 2, title: "A", home: 3 }, { id: 3, title: "B", home: 2 }], items: [] };
	const a = addressOf(ix, 2);
	assert.match(a, /^[a-z0-9/-]+$/);
});

// A chain of `levels` nested rooms below the main chat: ids base+1 (top) .. base+levels (deepest), titled by `title(i)`.
const chain = (base: number, levels: number, title: (i: number) => string, home: number = 1): any[] =>
	Array.from({ length: levels }, (_, i) => ({ id: base + i + 1, title: title(i), home: i === 0 ? home : base + i }));

test("adversarial: two 65-level chains sharing 64 trailing labels never collide, never truncate, never misresolve", () => {
	const levels = ADDRESS_DEPTH_MAX + 1;
	const a = chain(1000, levels, (i) => (i === 0 ? "Alpha" : `L${i}`));
	const b = chain(2000, levels, (i) => (i === 0 ? "Beta" : `L${i}`));
	const ix: ArtifactIndexView = { root: 1, rooms: [{ id: 1, title: "Main chat", home: null }, ...a, ...b], items: [] };
	const maps = addressMap(ix);
	const deepA = 1000 + levels, deepB = 2000 + levels;
	// Over the cap: numeric ids, not a path missing its top ancestor.
	assert.equal(addressOf(ix, deepA), String(deepA));
	assert.equal(addressOf(ix, deepB), String(deepB));
	assert.notEqual(addressOf(ix, deepA), addressOf(ix, deepB));
	// The partial path the old depth cap produced (the 64 shared trailing labels) resolves to nothing.
	const partial = Array.from({ length: ADDRESS_DEPTH_MAX }, (_, i) => `l${i + 1}`).join("/");
	assert.equal(idAtAddress(ix, partial, maps), undefined);
	assert.equal(resolveAddress(ix, partial), undefined);
	assert.throws(() => resolveTargetInfo(ix, partial));
	// Numeric fallbacks resolve to exactly their own thread.
	assert.equal(resolveAddress(ix, addressOf(ix, deepA)), deepA);
	assert.equal(resolveAddress(ix, addressOf(ix, deepB)), deepB);
	assert.deepEqual(resolveTargetInfo(ix, addressOf(ix, deepB)), { id: deepB, title: `L${levels - 1}`, room: true, address: String(deepB) });
	// Exactly at the cap (64 segments) both chains keep full, distinct, rooted paths that round-trip.
	const atCapA = 1000 + ADDRESS_DEPTH_MAX, atCapB = 2000 + ADDRESS_DEPTH_MAX;
	const pa = addressOf(ix, atCapA), pb = addressOf(ix, atCapB);
	assert.equal(pa.split("/").length, ADDRESS_DEPTH_MAX);
	assert.ok(pa.startsWith("alpha/"), pa);
	assert.ok(pb.startsWith("beta/"), pb);
	assert.equal(resolveAddress(ix, pa), atCapA);
	assert.equal(resolveAddress(ix, pb), atCapB);
	// Every path address has exactly its full ancestry: segment count equals depth below the main chat.
	for (const r of [...a, ...b]) {
		const depth = homePath(ix, r.id).length - 1;
		const addr = maps.byId.get(r.id)!;
		if (depth > ADDRESS_DEPTH_MAX) assert.equal(addr, String(r.id));
		else assert.equal(addr.split("/").length, depth, addr);
	}
	// Injective both ways.
	const addrs = [...maps.byId.values()];
	assert.equal(new Set(addrs).size, addrs.length);
	for (const [id, addr] of maps.byId) assert.equal(resolveAddress(ix, addr), id, addr);
	for (const [addr, id] of maps.byAddress) assert.equal(maps.byId.get(id), addr);
});

test("adversarial: items under an over-cap room and deeper descendants also fall back to numbers", () => {
	const levels = ADDRESS_DEPTH_MAX + 3;
	const rooms = chain(5000, levels, (i) => `R${i % 2}`);
	const ix: ArtifactIndexView = { root: 1, rooms: [{ id: 1, title: "Main chat", home: null }, ...rooms], items: [{ id: 9001, title: "Doc", home: 5000 + ADDRESS_DEPTH_MAX }, { id: 9002, title: "Doc", home: 5000 + ADDRESS_DEPTH_MAX - 1 }] };
	assert.equal(addressOf(ix, 9001), "9001");
	assert.equal(addressOf(ix, 9002).split("/").length, ADDRESS_DEPTH_MAX);
	assert.equal(resolveAddress(ix, addressOf(ix, 9002)), 9002);
	for (let i = ADDRESS_DEPTH_MAX + 1; i <= levels; i++) assert.equal(addressOf(ix, 5000 + i), String(5000 + i));
});

test("adversarial: cycles terminate and fall back to numeric ids; descendants of a cycle too", () => {
	const ix: ArtifactIndexView = {
		root: 1,
		rooms: [
			{ id: 1, title: "Main chat", home: null },
			{ id: 2, title: "A", home: 3 },
			{ id: 3, title: "B", home: 4 },
			{ id: 4, title: "C", home: 2 },
			{ id: 5, title: "Self", home: 5 },
			{ id: 6, title: "Fine", home: 1 },
		],
		items: [{ id: 7, title: "Leaf", home: 2 }, { id: 8, title: "Leaf", home: 6 }],
	};
	const maps = addressMap(ix);
	for (const id of [2, 3, 4, 5, 7]) assert.equal(maps.byId.get(id), String(id));
	assert.equal(addressOf(ix, 8), "fine/leaf");
	assert.equal(resolveAddress(ix, "fine/leaf"), 8);
	assert.equal(resolveAddress(ix, "7"), 7);
	// No cycle member is reachable by any path address.
	for (const id of maps.byAddress.values()) assert.ok(![2, 3, 4, 5, 7].includes(id));
	// homePath is cycle-safe: each room at most once.
	const hp = homePath(ix, 7).map((t) => t.id);
	assert.equal(new Set(hp).size, hp.length);
});

test("homePath: complete ancestry past the old 64 cap, rooted at the main chat", () => {
	const rooms = chain(7000, 100, (i) => `N${i}`);
	const ix: ArtifactIndexView = { root: 1, rooms: [{ id: 1, title: "Main chat", home: null }, ...rooms], items: [] };
	const hp = homePath(ix, 7100);
	assert.equal(hp.length, 101);
	assert.equal(hp[0].id, 1);
	assert.equal(hp[100].id, 7100);
});

// The #312 reference: each thing walks its own full chain (O(N x depth)); the indexed pass must agree with it exactly.
const referenceAddresses = (ix: ArtifactIndexView): Map<number, string> => {
	const rooms = new Map((ix.rooms ?? []).map((r) => [r.id, r]));
	// Sibling segments are unchanged by the indexed pass; take each thing's own segment from the tail of its address.
	const seg = addressMap(ix).byId;
	const out = new Map<number, string>();
	const leaf = (id: number) => seg.get(id)!.split("/").pop()!;
	for (const t of [...(ix.rooms ?? []), ...ix.items]) {
		if (t.id === ix.root || out.has(t.id)) continue;
		const path: number[] = [];
		const visited = new Set<number>();
		let ok = true;
		for (let x: ThingLike | undefined = t; x; x = x.home == null ? undefined : rooms.get(x.home)) {
			if (x.id === ix.root) break;
			if (visited.has(x.id) || path.length >= ADDRESS_DEPTH_MAX) { ok = false; break; }
			visited.add(x.id);
			path.unshift(x.id);
		}
		out.set(t.id, ok ? path.map(leaf).join("/") : String(t.id));
	}
	return out;
};

// Counts reads of `home` on every listed thing, so a test can see how many ancestry steps a pass takes.
const counted = (ix: ArtifactIndexView) => {
	const reads = { n: 0 };
	const wrap = (t: ThingLike) => new Proxy(t, { get: (o, k) => (k === "home" && reads.n++, (o as any)[k]) });
	return { reads, ix: { root: ix.root, rooms: (ix.rooms ?? []).map(wrap), items: ix.items.map(wrap) } as ArtifactIndexView };
};

test("performance: a 1000-deep chain snapshot resolves in O(N) ancestry steps, with #312's fallbacks intact", () => {
	const N = 1000;
	const rooms = chain(10_000, N, (i) => `Deep ${i % 3}`);
	// Plus 1000 artifacts spread along the chain, so per-id lookups must be indexed too (not items.find per thing).
	const spread = Array.from({ length: N }, (_, k) => ({ id: 30_001 + k, title: `Doc ${k}`, home: 10_001 + k }));
	const base: ArtifactIndexView = { root: 1, rooms: [{ id: 1, title: "Main chat", home: null }, ...rooms], items: [{ id: 20_001, title: "Leaf", home: 10_000 + ADDRESS_DEPTH_MAX }, { id: 20_002, title: "Leaf", home: 10_000 + N }, ...spread] };
	const { ix, reads } = counted(base);
	const maps = addressMap(ix);
	// Each thing's chain is walked once across the snapshot, not once per descendant (a constant few reads per thing; the old pass read ~65 per thing, ~63k in all).
	const things = base.rooms!.length + base.items.length;
	assert.ok(reads.n <= 8 * things, `addressMap read ${reads.n} homes for ${things} things`);
	// Correctness: at-cap paths are full and rooted; everything deeper (and the leaf below it) is its own numeric id.
	for (let i = 1; i <= N; i++) {
		const id = 10_000 + i, addr = maps.byId.get(id)!;
		if (i > ADDRESS_DEPTH_MAX) assert.equal(addr, String(id));
		else assert.equal(addr.split("/").length, i, addr);
	}
	assert.equal(maps.byId.get(20_001), "20001");
	assert.equal(maps.byId.get(20_002), "20002");
	// main, the 64 rooms within the cap and the 63 docs under rooms 1..63 (a doc under room 64 is 65 deep: numeric).
	assert.equal(maps.byAddress.size, 1 + ADDRESS_DEPTH_MAX + (ADDRESS_DEPTH_MAX - 1));
	assert.deepEqual(new Map([...maps.byId].filter(([id]) => id !== 1)), referenceAddresses(base));

	// Scoped visibility over the same snapshot: at most one ok() per thing, not one per (thing, ancestor) pair.
	let checks = 0;
	reads.n = 0;
	const hidden = 10_000 + 500;
	const visible = ancestryVisibility(ix, (id) => (checks++, id !== hidden));
	const all = [...(ix.rooms ?? []), ...ix.items];
	const seen = all.map((t) => visible(t.id));
	assert.ok(checks <= all.length, `${checks} ok() calls for ${all.length} things`);
	assert.ok(reads.n <= 2 * all.length, `visibility read ${reads.n} homes`);
	// Hidden-path privacy: nothing at or below the ungranted room is visible; everything above it is.
	all.forEach((t, k) => {
		const home = t.id > 30_000 ? t.home! : t.id;
		const below = t.id === 20_002 || (home >= hidden && home <= 10_000 + N);
		assert.equal(seen[k], !below, `thing ${t.id}`);
		assert.equal(seen[k], homePath(base, t.id).every((x) => x.id !== hidden));
	});

	// Wall clock: generous enough for slow CI, far below the quadratic pass (Astra: 292ms for a 1000-chain).
	const rounds = 5, t0 = performance.now();
	for (let r = 0; r < rounds; r++) {
		const m = addressMap(base).byId;
		const vis = ancestryVisibility(base, (id) => id !== hidden);
		for (const t of all) if (vis(t.id)) m.get(t.id);
	}
	const ms = (performance.now() - t0) / rounds;
	assert.ok(ms < 60, `1000-chain snapshot pass took ${ms.toFixed(1)}ms`);
});

test("ancestryVisibility and indexed homePath agree with homePath on random forests with cycles", () => {
	let seed = 312;
	const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
	for (let round = 0; round < 40; round++) {
		const n = 30;
		const rooms: ThingLike[] = [{ id: 1, title: "Main chat", home: null }];
		for (let i = 2; i <= n; i++) rooms.push({ id: i, title: `R${rand(4)}`, home: rand(6) === 0 ? null : rand(8) === 0 ? 99 : 1 + rand(n) });
		const items: ThingLike[] = Array.from({ length: 10 }, (_, k) => ({ id: 100 + k, title: `I${rand(3)}`, home: 1 + rand(n) }));
		const ix: ArtifactIndexView = { root: 1, rooms, items };
		const denied = new Set(Array.from({ length: 4 }, () => 2 + rand(n - 1)));
		const ok = (id: number) => !denied.has(id);
		const visible = ancestryVisibility(ix, ok);
		const index = roomIndex(ix);
		const order = [...rooms, ...items, { id: 555, title: "", home: null }].sort(() => rand(3) - 1);
		for (const t of order) {
			const hp = homePath(ix, t.id);
			assert.deepEqual(homePath(ix, t.id, index), hp);
			assert.equal(visible(t.id), hp.every((x) => ok(x.id)), `round ${round} thing ${t.id}`);
		}
		// Addresses: indexed pass equals the per-thing reference walk, cycles and all.
		assert.deepEqual(new Map([...addressMap(ix).byId].filter(([id]) => id !== 1)), referenceAddresses(ix));
	}
});

test("organ aliases: roles plus core, library and log-room", () => {
	const aliases = organAliases({ log: 500, ui: 101, room: 100, ref: 200, todos: 0 as number, memory: 801 });
	assert.equal(aliases.core, 500);
	assert.equal(aliases.log, 500);
	assert.equal(aliases.ui, 101);
	assert.equal(aliases["log-room"], 100);
	assert.equal(aliases.library, 200);
	assert.equal(aliases.memory, 801);
	assert.equal(aliases.todos, undefined);
	assert.equal(aliasId(aliases, " Core "), 500);
	assert.equal(aliasId(aliases, "toString"), undefined);
	assert.equal(aliasId(undefined, "core"), undefined);
});

test("resolveTargetInfo: numeric first, then address, then alias, then names; address on every result", () => {
	const aliases = organAliases({ log: 500, ui: 101, room: 100, memory: 801 });
	assert.deepEqual(resolveTargetInfo(IX, 101), { id: 101, title: "UI", room: true, address: "log-room/ui" });
	assert.deepEqual(resolveTargetInfo(IX, "101"), { id: 101, title: "UI", room: true, address: "log-room/ui" });
	assert.deepEqual(resolveTargetInfo(IX, "log-room/ui"), { id: 101, title: "UI", room: true, address: "log-room/ui" });
	assert.equal(resolveTarget(IX, "/codemode/figures"), 302);
	assert.equal(resolveTarget(IX, "main"), 1);
	assert.equal(resolveTargetInfo(IX, "main").address, "main");
	assert.equal(resolveTarget(IX, "core", aliases), 500);
	assert.equal(resolveTarget(IX, "ui", aliases), 101);
	assert.equal(resolveTarget(IX, "log-room", aliases), 100);
	// An alias to a thread not on the list still resolves, with its id as address.
	assert.deepEqual(resolveTargetInfo(IX, "memory", aliases), { id: 801, title: "thread 801", room: false, address: "801" });
	// Without aliases, core is just a name lookup.
	assert.throws(() => resolveTarget(IX, "core"), /no thread matching "core"/);
	// Address wins over alias: a top-level thing at "archive".
	assert.equal(resolveTarget(IX, "archive", { archive: 102 }), 400);
	// Flat names still work when neither matches.
	assert.equal(resolveTarget(IX, "Languages"), 201);
	assert.equal(resolveTarget(IX, "paper"), 301);
	assert.equal(resolveTarget(IX, "UI"), 101);
});

test("resolveTargetInfo: ambiguity errors name addresses to pick from", () => {
	const ix = clone(IX);
	ix.items.push({ id: 800, title: "Notes", home: 200 }, { id: 801, title: "Notes", home: 300 });
	assert.throws(() => resolveTarget(ix, "notes"), /ambiguous thread "notes".*research\/notes.*codemode\/notes/);
	assert.equal(resolveTarget(ix, "research/notes"), 800);
	assert.equal(resolveTarget(ix, "codemode/notes"), 801);
});

test("resolveAddress: exact only (numbers, addresses, aliases), never fuzzy names", () => {
	assert.equal(resolveAddress(IX, 42), 42);
	assert.equal(resolveAddress(IX, "42"), 42);
	assert.equal(resolveAddress(IX, "log-room/ui"), 101);
	assert.equal(resolveAddress(IX, "core", { core: 500 }), 500);
	assert.equal(resolveAddress(IX, "paper"), undefined);
	assert.equal(resolveAddress(IX, "Languages"), undefined);
	assert.equal(resolveAddress(IX, ""), undefined);
	assert.equal(resolveAddress(IX, undefined), undefined);
});

test("roomArg: numbers unchanged; addresses, aliases and names resolve to rooms; non-rooms fail clearly", () => {
	assert.equal(roomArg(IX, 100), 100);
	assert.equal(roomArg(IX, "100"), 100);
	assert.throws(() => roomArg(IX, "302"), /^Error: no room 302$/);
	assert.throws(() => roomArg(IX, 999), /^Error: no room 999$/);
	assert.equal(roomArg(IX, undefined, 302), 300); // an artifact's thread acts from its home
	assert.equal(roomArg(IX, "log-room/ui"), 101);
	assert.equal(roomArg(IX, "Research"), 200);
	assert.equal(roomArg(IX, "log-room", undefined, { "log-room": 100 }), 100);
	assert.equal(roomArg(IX, "main"), 1);
	assert.throws(() => roomArg(IX, "codemode/figures"), /no room codemode\/figures: it is artifact 302 "Figures" \(codemode\/figures\), not a room/);
	assert.throws(() => roomArg(IX, "nowhere"), /no room nowhere: no thread matching "nowhere"/);
});

test("listText shows the room's address and each member's", () => {
	const text = listText(IX, 100);
	assert.equal(
		text,
		'the main chat › room 100 "Log Room" [log-room]\n- room 101 "UI" [log-room/ui]\n- room 102 "Archive" [log-room/archive]',
	);
	assert.match(listText(IX, 200), /- artifact 201 "Languages" \[research\/languages\]/);
	assert.match(listText({ root: 1, rooms: [{ id: 1, title: "Main chat", home: null }], items: [] }, 1), /^the main chat \[main\]\n\(nothing yet\)$/);
});

test("regression: colliding long titles (>48 chars) round-trip both siblings via idAtAddress and resolveAddress", () => {
	const longTitle = "A Very Long Descriptive Thread Title That Definitely Exceeds Forty Eight Characters";
	assert.ok(slugSegment(longTitle).length === SEGMENT_MAX);
	const ix: ArtifactIndexView = {
		root: 1,
		rooms: [
			{ id: 1, title: "Main chat", home: null },
			{ id: 100, title: "Research", home: 1 },
		],
		items: [
			{ id: 501, title: longTitle, home: 100 },
			{ id: 502, title: longTitle, home: 100 },
		],
	};
	const addr1 = addressOf(ix, 501);
	const addr2 = addressOf(ix, 502);
	assert.notEqual(addr1, addr2);
	assert.ok(addr2.endsWith("-502"), addr2);
	assert.ok(addr2.split("/")[1].length > SEGMENT_MAX, addr2);
	assert.equal(normalizeAddress(addr2), addr2);
	assert.equal(idAtAddress(ix, addr1), 501);
	assert.equal(idAtAddress(ix, addr2), 502);
	assert.equal(resolveAddress(ix, addr1), 501);
	assert.equal(resolveAddress(ix, addr2), 502);
	assert.equal(idAtAddress(ix, `/${addr2.toUpperCase()}`), 502);
});

test("regression: literal <slug>-<laterId> sibling collision stays injective and stable", () => {
	const ix: ArtifactIndexView = {
		root: 1,
		rooms: [{ id: 1, title: "Main chat", home: null }],
		items: [
			{ id: 5, title: "foo", home: 1 },
			{ id: 10, title: "foo-20", home: 1 },
			{ id: 20, title: "foo", home: 1 },
		],
	};
	const maps = addressMap(ix);
	const a5 = maps.byId.get(5)!;
	const a10 = maps.byId.get(10)!;
	const a20 = maps.byId.get(20)!;
	assert.equal(a5, "foo");
	assert.equal(a10, "foo-20");
	assert.equal(a20, "foo-20-20");
	assert.equal(new Set([a5, a10, a20]).size, 3);
	assert.equal(maps.byId.size, maps.byAddress.size);
	assert.equal(idAtAddress(ix, a5), 5);
	assert.equal(idAtAddress(ix, a10), 10);
	assert.equal(idAtAddress(ix, a20), 20);
	assert.equal(resolveAddress(ix, a5), 5);
	assert.equal(resolveAddress(ix, a10), 10);
	assert.equal(resolveAddress(ix, a20), 20);

	// Adding a newer sibling must never rename an older one.
	const ix2: ArtifactIndexView = {
		...ix,
		items: [...ix.items, { id: 30, title: "foo", home: 1 }],
	};
	assert.equal(addressOf(ix2, 5), a5);
	assert.equal(addressOf(ix2, 10), a10);
	assert.equal(addressOf(ix2, 20), a20);
	assert.equal(addressOf(ix2, 30), "foo-30");
});

test("invariant: strict round-trip bijectivity across home:null vs home:root, dangling homes, foo/foo/foo-3, and 48-char collisions", () => {
	const long48 = "a".repeat(SEGMENT_MAX);
	const ix: ArtifactIndexView = {
		root: 1,
		rooms: [
			{ id: 1, title: "Main chat", home: null },
			{ id: 10, title: "TopShared", home: null },
			{ id: 11, title: "TopShared", home: 1 },
			{ id: 12, title: "TopShared", home: 99999 }, // dangling home falls back to top-level
		],
		items: [
			{ id: 2, title: "foo", home: 1 },
			{ id: 3, title: "foo", home: null },
			{ id: 4, title: "foo-3", home: 1 },
			{ id: 20, title: long48, home: 10 },
			{ id: 21, title: long48, home: 10 },
			{ id: 22, title: `${long48}-extra`, home: 10 },
		],
	};
	const maps = addressMap(ix);
	assert.equal(maps.byId.size, maps.byAddress.size);
	// Top-level home:null, home:root, and dangling home share one collision namespace.
	assert.equal(maps.byId.get(10), "topshared");
	assert.equal(maps.byId.get(11), "topshared-11");
	assert.equal(maps.byId.get(12), "topshared-12");
	// foo (2), foo (3), foo-3 (4) stay distinct.
	assert.equal(maps.byId.get(2), "foo");
	assert.equal(maps.byId.get(3), "foo-3");
	assert.equal(maps.byId.get(4), "foo-3-4");
	// Strict round-trip invariant for every entry in byId.
	for (const [id, addr] of maps.byId) {
		assert.equal(idAtAddress(ix, addr), id, `idAtAddress failed for id=${id} addr=${addr}`);
		assert.equal(resolveAddress(ix, addr), id, `resolveAddress failed for id=${id} addr=${addr}`);
	}
});
