import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { handleExplorer } from "./http.ts";
import { restrictSheaf, sheaf, SheafRoomNotFoundError } from "./sheaf.ts";

const makeDb = () => {
	const dir = mkdtempSync(join(tmpdir(), "log-sheaf-test-"));
	const dbPath = join(dir, "log.sqlite");
	const db = new DatabaseSync(dbPath);
	db.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, commit_seq INTEGER NOT NULL, record TEXT NOT NULL);
		CREATE TABLE submissions (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, request_id TEXT, status TEXT NOT NULL, record TEXT NOT NULL);
		CREATE TABLE log_state (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (store, key));
		CREATE TABLE runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, thread TEXT, todo TEXT, place TEXT, status TEXT, started INTEGER, ended INTEGER, cost REAL, result TEXT, checks TEXT, record TEXT NOT NULL, at INTEGER NOT NULL);
		CREATE TABLE blackboard (id INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, key TEXT, from_thread INTEGER NOT NULL, to_thread INTEGER, kind TEXT NOT NULL, text TEXT NOT NULL, payload TEXT, refs TEXT, status TEXT NOT NULL DEFAULT 'open', gate_tier TEXT, gate_p REAL, gate_cost REAL NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, read_at INTEGER);
		CREATE TABLE keys (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL, entry_id INTEGER, name TEXT NOT NULL, kind TEXT, retired INTEGER NOT NULL DEFAULT 0);
	`);
	return { dir, dbPath, db };
};

test("sheaf classifies node states, worker spurs, and multi-valued Omega truth edges from SQLite", () => {
	const { dir, dbPath, db } = makeDb();
	try {
		const now = Date.now();
		const rooms = [{ id: 10, title: "Research", home: 1 }];
		const items = [
			{ id: 11, title: "Observations.md", home: 10, type: "markdown" },
			{ id: 12, title: "Launch.md", home: 1, type: "markdown" },
			{ id: 13, title: "Archive.md", home: 10, type: "markdown" },
		];
		const todos = [{ id: "t1", text: "Approve draft", status: "active", owner: 12, gate: "Ship now?" }];

		// Entries: Main -> Observations (incorporated via key write), Observations -> Launch (read only), Launch -> Research (submitted, no answer)
		const insEntry = db.prepare(`INSERT INTO entries (id, conversation_id, commit_seq, record) VALUES (?, ?, ?, ?)`);
		// 1) Mail to 11 (bbId 1) + assistant reply + durable key -> incorporated
		insEntry.run(1, 11, 1, JSON.stringify({ kind: "log.third", data: { at: now - 300_000, by: "log (main chat)", kind: "ask", letters: [{ bbId: 1, at: now - 300_000 }], text: "Check field data" } }));
		insEntry.run(2, 11, 2, JSON.stringify({ model: [{ role: "assistant", timestamp: now - 240_000, usage: { cost: { total: 0.42 } }, content: [{ type: "text", text: "Checked" }] }] }));
		db.prepare(`INSERT INTO keys (conversation_id, entry_id, name, kind, retired) VALUES (?, ?, ?, ?, 0)`).run(11, 3, "field-verified", "constraint");

		// 2) Mail to 12 (bbId 2) + assistant reply without downstream write -> read
		insEntry.run(4, 12, 4, JSON.stringify({ kind: "log.third", data: { at: now - 200_000, by: "artifact 11", kind: "report", letters: [{ bbId: 2, at: now - 200_000 }], text: "Notes ready" } }));
		insEntry.run(5, 12, 5, JSON.stringify({ model: [{ role: "assistant", timestamp: now - 150_000, usage: { cost: { total: 0.12 } }, content: [{ type: "text", text: "Thanks" }] }] }));

		// 3) Mail to 10 (bbId 3) delivered, submission placed (running!) and unanswered -> submitted
		insEntry.run(6, 10, 6, JSON.stringify({ kind: "log.third", data: { at: now - 60_000, by: "artifact 12", kind: "ask", letters: [{ bbId: 3, at: now - 60_000 }], text: "Need summary" } }));
		db.prepare(`INSERT INTO submissions (id, conversation_id, request_id, status, record) VALUES (?, ?, ?, ?, ?)`).run(100, 10, "mail:b3", "placed", JSON.stringify({ entry: 6 }));

		// 4) Queued mail to 11 in log_state('mail') (bbId 4) -> queued
		db.prepare(`INSERT INTO log_state (store, key, value, at) VALUES ('mail', '11', ?, ?)`).run(
			JSON.stringify([{ id: "m4", bbId: 4, by: "artifact 12", at: now - 30_000, text: "Follow up" }]),
			now - 30_000,
		);

		const insBb = db.prepare(`INSERT INTO blackboard (id, topic, from_thread, to_thread, kind, text, refs, status, created_at) VALUES (?, 'mail', ?, ?, ?, ?, ?, ?, ?)`);
		insBb.run(1, 1, 11, "ask", "Check field data", JSON.stringify([{ ref: "entry:1", ok: true, why: "ok" }]), "read", now - 300_000);
		insBb.run(2, 11, 12, "report", "Notes ready", "[]", "read", now - 200_000);
		insBb.run(3, 12, 10, "ask", "Need summary", "[]", "submitted", now - 60_000);
		insBb.run(4, 12, 11, "fyi", "Follow up", "[]", "plugged", now - 30_000);

		// Worker spur on 11 (completed) and active worker on 1 (running)
		const insRun = db.prepare(`INSERT INTO runs (id, kind, thread, status, started, ended, cost, record, at) VALUES (?, 'run', ?, ?, ?, ?, ?, ?, ?)`);
		insRun.run("r1", "11", "DONE", now - 280_000, now - 250_000, 0.35, JSON.stringify({ name: "bench-a", cel: "1.0" }), now - 250_000);
		insRun.run("r2", "1", "RUNNING", now - 20_000, null, 0.05, JSON.stringify({ name: "live-check", cel: "1.1" }), now - 20_000);

		const res = sheaf({ dbPath, rooms, items, todos, days: 7, root: 1 });
		const byId = new Map(res.nodes.map((n) => [n.id, n]));

		assert.equal(byId.get(1)?.state, "running"); // active worker r2
		assert.equal(byId.get(10)?.state, "running"); // placed submission
		assert.equal(byId.get(12)?.state, "gated"); // open todo gate
		assert.equal(byId.get(11)?.state, "blocked"); // queued mail in log_state
		assert.equal(byId.get(13)?.state, "muted"); // no activity

		const edgeByBb = new Map(res.edges.map((e) => [e.bbId, e]));
		assert.equal(edgeByBb.get(1)?.truth, "incorporated");
		assert.equal(edgeByBb.get(1)?.applied, "key:field-verified");
		assert.equal(edgeByBb.get(2)?.truth, "read");
		assert.equal(edgeByBb.get(3)?.truth, "submitted");
		assert.equal(edgeByBb.get(4)?.truth, "queued");

		assert.equal(res.workers.length, 2);
		assert.equal(res.counts.activeWorkers, 1);
		assert.equal(res.counts.truths.incorporated, 1);
		assert.equal(res.counts.truths.read, 1);
		assert.equal(res.counts.truths.submitted, 1);
		assert.equal(res.counts.truths.queued, 1);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("sheaf exposes real boundary clients from public grant metadata + MCP provenance without leaking secrets or imaginary threads", () => {
	const { dir, dbPath, db } = makeDb();
	try {
		const now = Date.now();
		const rooms = [{ id: 10, title: "Workspace", home: 1 }];
		const items = [
			{ id: 11, title: "Notes", type: "markdown", home: 10 },
			{ id: 12, title: "Archive", type: "markdown", home: 10 },
		];

		writeFileSync(
			join(dir, "mcp-grants.json"),
			JSON.stringify({
				grants: [
					{
						id: "client-rw",
						threads: [1, 11, 99999],
						send: [11, 99999],
						tokenHash: "SUPER_SECRET_HASH_DO_NOT_LEAK",
						secret: "TOP_SECRET_TOKEN",
					},
					{
						id: "client-ro",
						threads: [12],
						send: [],
						tokenHash: "ANOTHER_SECRET_HASH",
					},
					{
						// Prior activity on thread 11, now narrowed to read-only on thread 1 (send still lists 11, must intersect with read!)
						id: "client-narrowed",
						threads: [1],
						send: [1, 11],
					},
				],
			}),
		);

		const insEntry = db.prepare(`INSERT INTO entries (id, conversation_id, commit_seq, record) VALUES (?, ?, ?, ?)`);
		insEntry.run(1, 1, 1, JSON.stringify({ kind: "log.user", data: { at: now - 120_000, text: "Hello from web" } }));
		insEntry.run(5, 11, 5, JSON.stringify({ kind: "log.user", data: { at: now - 20_000, text: "Direct web reply in artifact thread" } }));
		insEntry.run(
			2,
			11,
			2,
			JSON.stringify({ kind: "log.third", data: { at: now - 60_000, by: "MCP app client-rw / send", kind: "ask", text: "Sync notes" } }),
		);
		// (a) Revoked client: observed in log.sqlite, absent from current mcp-grants.json
		insEntry.run(
			3,
			11,
			3,
			JSON.stringify({ kind: "log.third", data: { at: now - 30_000, by: "MCP app client-revoked / reply to entry 2", kind: "fyi", text: "Older note" } }),
		);
		// (b) Prior activity in a no-longer-granted thread (11) for client-narrowed
		insEntry.run(
			4,
			11,
			4,
			JSON.stringify({ kind: "log.third", data: { at: now - 45_000, by: "MCP app client-narrowed / send", kind: "ask", text: "Before narrowing" } }),
		);

		const res = sheaf({ dbPath, home: dir, rooms, items, todos: [], days: 7, root: 1 });
		const rawJson = JSON.stringify(res);
		assert.ok(!rawJson.includes("SUPER_SECRET_HASH_DO_NOT_LEAK"), "must never leak token hashes");
		assert.ok(!rawJson.includes("TOP_SECRET_TOKEN"), "must never leak secrets");
		assert.ok(!rawJson.includes("ANOTHER_SECRET_HASH"), "must never leak secondary hashes");

		const byClient = new Map(res.clients.map((c) => [c.id, c]));
		assert.equal(res.counts.clients, 5);

		const web = byClient.get("log-web");
		assert.equal(web?.kind, "web");
		assert.equal(web?.status, "connected");
		assert.equal(web?.readOnly, false);
		assert.equal(web?.eventCount, 2);
		// Actual web authorization covers the whole Log enclosure (all known threads), not Main-only.
		assert.deepEqual([...(web?.threads ?? [])].sort((a, b) => a - b), [1, 10, 11, 12]);
		assert.deepEqual([...(web?.send ?? [])].sort((a, b) => a - b), [1, 10, 11, 12]);
		assert.deepEqual(web?.historicalThreads, []);
		// Observed web evidence stays strictly per-thread (never fabricates activity on untouched thread 10 or muted thread 12).
		assert.deepEqual(
			web?.evidence.map((ev) => ({ thread: ev.thread, count: ev.count })),
			[
				{ thread: 11, count: 1 },
				{ thread: 1, count: 1 },
			],
		);

		// Room-scoped restriction narrows both web authorization and observed evidence to the subsite.
		const roomScoped = restrictSheaf(res, 10);
		const webInRoom = roomScoped.clients.find((c) => c.id === "log-web");
		assert.deepEqual([...(webInRoom?.threads ?? [])].sort((a, b) => a - b), [10, 11, 12]);
		assert.deepEqual([...(webInRoom?.send ?? [])].sort((a, b) => a - b), [10, 11, 12]);
		assert.deepEqual(webInRoom?.evidence.map((ev) => ev.thread), [11]);
		assert.equal(webInRoom?.eventCount, 1);

		const rw = byClient.get("client-rw");
		assert.equal(rw?.kind, "mcp");
		assert.equal(rw?.status, "connected");
		assert.equal(rw?.readOnly, false);
		assert.deepEqual(rw?.threads, [1, 11]); // 99999 filtered out
		assert.deepEqual(rw?.send, [11]);
		assert.deepEqual(rw?.historicalThreads, []);
		assert.equal(rw?.eventCount, 1);
		assert.equal(rw?.evidence[0]?.thread, 11);

		const ro = byClient.get("client-ro");
		assert.equal(ro?.kind, "mcp");
		assert.equal(ro?.status, "scoped");
		assert.equal(ro?.readOnly, true);
		assert.deepEqual(ro?.threads, [12]);
		assert.deepEqual(ro?.send, []);
		assert.deepEqual(ro?.historicalThreads, []);
		assert.equal(ro?.eventCount, 0);
		// Does not fabricate activity on untouched muted thread 12
		assert.equal(res.nodes.find((n) => n.id === 12)?.state, "muted");

		// (a) Revoked client: strictly historical, NEVER implies current authorization or read+send
		const revoked = byClient.get("client-revoked");
		assert.equal(revoked?.kind, "mcp");
		assert.equal(revoked?.status, "historical");
		assert.equal(revoked?.readOnly, true);
		assert.deepEqual(revoked?.threads, []);
		assert.deepEqual(revoked?.send, []);
		assert.deepEqual(revoked?.historicalThreads, [11]);
		assert.equal(revoked?.eventCount, 1);

		// (b) Narrowed client: `threads` = current read grant only, `send` intersected with `threads`, prior thread 11 isolated to `historicalThreads`
		const narrowed = byClient.get("client-narrowed");
		assert.equal(narrowed?.kind, "mcp");
		assert.equal(narrowed?.status, "scoped"); // no activity on currently granted thread 1
		assert.equal(narrowed?.readOnly, false);
		assert.deepEqual(narrowed?.threads, [1]);
		assert.deepEqual(narrowed?.send, [1]);
		assert.deepEqual(narrowed?.historicalThreads, [11]);
		assert.equal(narrowed?.eventCount, 1);
		assert.equal(narrowed?.evidence[0]?.thread, 11);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("sheaf overlaps: memory topics written by >=2 threads and cross-thread todo links, live topics only", () => {
	const { dir, dbPath, db } = makeDb();
	try {
		const now = Date.now();
		db.exec(`CREATE TABLE memory (id INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, text TEXT NOT NULL, cites TEXT NOT NULL DEFAULT '[]', at INTEGER NOT NULL, by TEXT NOT NULL, "commit" TEXT, deleted INTEGER NOT NULL DEFAULT 0)`);
		const rooms = [
			{ id: 10, title: "Research", home: 1 },
			{ id: 20, title: "Ops", home: 1 },
			{ id: 21, title: "Ops/Sub", home: 20 },
		];
		const items = [
			{ id: 11, title: "Notes", home: 10 },
			{ id: 22, title: "Deploy", home: 21 },
		];
		const mem = db.prepare(`INSERT INTO memory (topic, text, at, by, deleted) VALUES (?, 'x', ?, ?, ?)`);
		mem.run("me/shared", now - 5000, "11", 0);
		mem.run("me/shared", now - 4000, "22", 0);
		mem.run("me/shared", now - 3000, "11", 0);
		mem.run("me/solo", now - 3000, "11", 0); // one thread only: not an overlap
		mem.run("me/solo", now - 2000, "11", 0);
		mem.run("me/humans", now - 2000, "max", 0); // non-numeric writers ignored
		mem.run("me/humans", now - 1000, "11", 0);
		mem.run("me/gone", now - 2000, "10", 0); // newest version deleted: not live
		mem.run("me/gone", now - 1500, "20", 0);
		mem.run("me/gone", now - 1000, "20", 1);
		mem.run("me/ghost", now - 1000, "11", 0); // unknown thread 999 ignored
		mem.run("me/ghost", now - 900, "999", 0);

		const todos = [
			{ id: "a", text: "Ship deploy", status: "active", owner: 22 },
			{ id: "b", text: "Wait for deploy before notes", status: "pending", owner: 11, waits: "a" },
			{ id: "c", text: "Sub-step same owner", status: "pending", owner: 22, parent: "a" }, // same owner: not an overlap
			{ id: "d", text: "Main parent", status: "active", owner: "main" },
			{ id: "e", text: "Child under main", status: "active", owner: 10, parent: "d" },
			{ id: "f", text: "Done link", status: "done", owner: 11, waits: "a" }, // done: skipped
		];

		const res = sheaf({ dbPath, rooms, items, todos, days: 7, root: 1 });
		assert.ok(Array.isArray(res.overlaps));
		const memOv = res.overlaps.filter((o) => o.kind === "memory");
		assert.deepEqual(
			memOv.map((o) => o.label),
			["me/shared"],
		);
		assert.deepEqual(memOv[0].threads, [11, 22]);
		assert.deepEqual(memOv[0].rooms, [10, 20]); // 22 -> 21 -> 20 (top-level room)
		assert.equal(memOv[0].weight, 3);

		const todoOv = res.overlaps.filter((o) => o.kind === "todo");
		const byTodo = new Map(todoOv.map((o) => [o.todo, o]));
		assert.equal(todoOv.length, 2);
		assert.equal(byTodo.get("b")?.rel, "waits");
		assert.deepEqual(byTodo.get("b")?.threads, [11, 22]);
		assert.deepEqual(byTodo.get("b")?.rooms, [10, 20]);
		assert.equal(byTodo.get("e")?.rel, "parent");
		assert.deepEqual(byTodo.get("e")?.threads, [1, 10]);
		assert.deepEqual(byTodo.get("e")?.rooms, [1, 10]);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("sheaf overlaps is an empty array when the memory table is absent", () => {
	const { dir, dbPath, db } = makeDb();
	try {
		const res = sheaf({ dbPath, rooms: [], items: [], todos: [], days: 7, root: 1 });
		assert.deepEqual(res.overlaps, []);
		assert.deepEqual(res.scope, { kind: "global" });
		assert.deepEqual(res.boundaryStubs, []);
		assert.equal(res.truncation.edgesCut, false);
		assert.equal(res.truncation.workersCut, false);
		assert.equal(res.truncation.overlapsCut, false);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("room-scoped sheaf filters in SQL before MAX_EDGES/MAX_WORKERS caps, reports honest truncation, and preserves crossing stubs", () => {
	const { dir, dbPath, db } = makeDb();
	try {
		const now = Date.now();
		const rooms = [
			{ id: 10, title: "BusyRoom", home: 1 },
			{ id: 20, title: "Music Videos", home: 1 },
			{ id: 21, title: "Music Videos / Cuts", home: 20 },
		];
		const items = [
			{ id: 11, title: "NoisyA", home: 10, type: "markdown" },
			{ id: 12, title: "NoisyB", home: 10, type: "markdown" },
			{ id: 22, title: "Track1", home: 20, type: "markdown" },
			{ id: 23, title: "Cut1", home: 21, type: "markdown" },
		];

		const insBb = db.prepare(
			`INSERT INTO blackboard (id, topic, from_thread, to_thread, kind, text, refs, status, created_at) VALUES (?, 'mail', ?, ?, ?, ?, '[]', 'read', ?)`,
		);
		const insRun = db.prepare(
			`INSERT INTO runs (id, kind, thread, status, started, ended, cost, record, at) VALUES (?, 'run', ?, 'DONE', ?, ?, 0.01, ?, ?)`,
		);
		db.exec(`CREATE TABLE memory (id INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, text TEXT NOT NULL, cites TEXT NOT NULL DEFAULT '[]', at INTEGER NOT NULL, by TEXT NOT NULL, "commit" TEXT, deleted INTEGER NOT NULL DEFAULT 0)`);
		const insMem = db.prepare(`INSERT INTO memory (topic, text, at, by, deleted) VALUES (?, 'x', ?, ?, 0)`);

		// Quiet room (20 + child 21) had older activity 3 days ago: 2 internal edges + 1 incoming crossing + 1 outgoing crossing + 1 worker + 1 shared memory overlap.
		const quietT = now - 3 * 86_400_000;
		insBb.run(1, 22, 23, "ask", "Internal parent->child", quietT);
		insBb.run(2, 23, 22, "report", "Internal child->parent", quietT + 10_000);
		insBb.run(3, 11, 22, "fyi", "Crossing in from BusyRoom", quietT + 20_000);
		insBb.run(4, 23, 12, "ask", "Crossing out to BusyRoom", quietT + 30_000);
		insRun.run("quiet-w1", "23", quietT + 5_000, quietT + 15_000, JSON.stringify({ name: "render-cut" }), quietT + 15_000);
		insMem.run("quiet/shared-motif", quietT, "22");
		insMem.run("quiet/shared-motif", quietT + 1000, "23");

		// BusyRoom floods the last 2 hours with 160 edges (> MAX_EDGES=140), 190 workers (> MAX_WORKERS=180), and 90 memory overlaps (> MAX_OVERLAPS=80).
		for (let i = 0; i < 160; i++) {
			insBb.run(100 + i, 11, 12, "fyi", `noise ${i}`, now - 2 * 3_600_000 + i * 10_000);
		}
		for (let i = 0; i < 190; i++) {
			const t = now - 2 * 3_600_000 + i * 5_000;
			insRun.run(`busy-w-${i}`, "11", t, t + 1000, JSON.stringify({ name: `job-${i}` }), t + 1000);
		}
		for (let i = 0; i < 90; i++) {
			const t = now - 3_600_000 + i * 1000;
			insMem.run(`busy/topic-${i}`, t, "11");
			insMem.run(`busy/topic-${i}`, t + 500, "12");
		}

		// 1) Legacy global view is honestly marked truncated and hides the 3-day-old quiet room edges/worker/overlap.
		const globalRes = sheaf({ dbPath, rooms, items, todos: [], days: 7, root: 1 });
		assert.deepEqual(globalRes.scope, { kind: "global" });
		assert.equal(globalRes.edges.length, 140);
		assert.equal(globalRes.truncation.edgesCut, true);
		assert.equal(globalRes.truncation.edgeLimit, 140);
		assert.equal(globalRes.truncation.oldestEdgeAt, globalRes.edges[0].at);
		assert.equal(globalRes.workers.length, 180);
		assert.equal(globalRes.truncation.workersCut, true);
		assert.equal(globalRes.truncation.overlapsCut, true);
		assert.equal(globalRes.overlaps.some((o) => o.label === "quiet/shared-motif"), false);
		assert.equal(globalRes.edges.some((e) => e.id === "bb:1"), false);
		assert.equal(globalRes.edges.some((e) => e.crossing !== undefined), false);
		assert.deepEqual(globalRes.boundaryStubs, []);

		// 2) Room-scoped view for Music Videos (20) restricts BEFORE LIMIT: recovers ALL 4 edges + worker + overlap with zero truncation.
		const roomRes = sheaf({ dbPath, rooms, items, todos: [], days: 7, root: 1, room: 20 });
		assert.deepEqual(roomRes.scope, {
			kind: "room",
			roomId: 20,
			title: "Music Videos",
			ancestors: [
				{ id: 1, title: "Main" },
				{ id: 20, title: "Music Videos" },
			],
			nodeCount: 4, // 20, 21, 22, 23
		});
		assert.equal(roomRes.truncation.edgesCut, false);
		assert.equal(roomRes.truncation.workersCut, false);
		assert.equal(roomRes.truncation.overlapsCut, false);
		assert.equal(roomRes.truncation.oldestEdgeAt, quietT);
		assert.deepEqual(
			roomRes.overlaps.map((o) => o.label),
			["quiet/shared-motif"],
		);
		assert.deepEqual(
			roomRes.nodes.map((n) => n.id).sort((a, b) => a - b),
			[20, 21, 22, 23],
		);
		assert.deepEqual(
			roomRes.workers.map((w) => w.id),
			["quiet-w1"],
		);

		// Crossing edges counted once with stable IDs and explicit boundary stubs; external nodes NOT added to `nodes`.
		assert.deepEqual(
			roomRes.edges.map((e) => [e.id, e.crossing ?? "internal"]),
			[
				["bb:1", "internal"],
				["bb:2", "internal"],
				["bb:3", "in"],
				["bb:4", "out"],
			],
		);
		assert.deepEqual(roomRes.boundaryStubs, [
			{ id: 11, title: "NoisyA", home: 10, room: false, roomId: 10, roomTitle: "BusyRoom", inCount: 1, outCount: 0, edgeIds: ["bb:3"] },
			{ id: 12, title: "NoisyB", home: 10, room: false, roomId: 10, roomTitle: "BusyRoom", inCount: 0, outCount: 1, edgeIds: ["bb:4"] },
		]);

		// 3) Functoriality: restrict(parent) ∘ restrict(child) == sheaf({ room: child }) for nested room 21 ⊆ 20.
		const childDirect = sheaf({ dbPath, rooms, items, todos: [], since: roomRes.since, until: roomRes.now, root: 1, room: 21 });
		const childComposed = restrictSheaf(roomRes, 21);
		assert.deepEqual({ ...childComposed, now: 0, since: 0, days: 0 }, { ...childDirect, now: 0, since: 0, days: 0 });
		assert.deepEqual(childDirect.scope, {
			kind: "room",
			roomId: 21,
			title: "Music Videos / Cuts",
			ancestors: [
				{ id: 1, title: "Main" },
				{ id: 20, title: "Music Videos" },
				{ id: 21, title: "Music Videos / Cuts" },
			],
			nodeCount: 2, // 21, 23
		});
		// From child room 21's POV: bb:1 (22->23) is crossing "in", bb:2 (23->22) is crossing "out", bb:4 (23->12) is crossing "out", bb:3 (11->22) is outside.
		assert.deepEqual(
			childDirect.edges.map((e) => [e.id, e.crossing]),
			[
				["bb:1", "in"],
				["bb:2", "out"],
				["bb:4", "out"],
			],
		);
		assert.deepEqual(childDirect.boundaryStubs, [
			{ id: 12, title: "NoisyB", home: 10, room: false, roomId: 10, roomTitle: "BusyRoom", inCount: 0, outCount: 1, edgeIds: ["bb:4"] },
			{ id: 22, title: "Track1", home: 20, room: false, roomId: 20, roomTitle: "Music Videos", inCount: 1, outCount: 1, edgeIds: ["bb:1", "bb:2"] },
		]);
		// Identity: restricting childDirect to itself is a no-op.
		assert.deepEqual(restrictSheaf(childDirect, 21), childDirect);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("room-scoped sheaf rejects unknown/non-room IDs cleanly in API and HTTP route (400/404) with isolated SWR keys", async () => {
	const { dir, dbPath, db } = makeDb();
	try {
		const rooms = [{ id: 10, title: "Lab", home: 1 }];
		const items = [{ id: 11, title: "Doc", home: 10, type: "markdown" }];

		assert.throws(() => sheaf({ dbPath, rooms, items, todos: [], days: 7, root: 1, room: 9999 }), SheafRoomNotFoundError);
		// Artifact ID (not a room) also fails cleanly.
		assert.throws(() => sheaf({ dbPath, rooms, items, todos: [], days: 7, root: 1, room: 11 }), SheafRoomNotFoundError);

		const callHttp = async (query: string) => {
			let status = 200;
			let body: unknown = null;
			const headers: Record<string, string> = {};
			const res = {
				setHeader(k: string, v: string) {
					headers[k.toLowerCase()] = v;
				},
				writeHead(code: number, h?: Record<string, string>) {
					status = code;
					if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v;
					return {
						end(raw: string) {
							body = raw;
						},
					};
				},
			};
			const handled = await handleExplorer(
				{ method: "GET" },
				res,
				new URL(`http://localhost:4747/api/explorer/sheaf${query}`),
				{
					dbPath,
					home: dir,
					rooms: () => rooms,
					items: () => items,
					decisions: () => "",
					openTodos: async () => [],
					allTodos: async () => [],
					root: 1,
					json: (_req, _res, v) => {
						body = v;
					},
				},
			);
			assert.equal(handled, true);
			return { status, body, headers };
		};

		const badParam = await callHttp("?room=notanumber");
		assert.equal(badParam.status, 400);

		const missingRoom = await callHttp("?room=9999&fresh=1");
		assert.equal(missingRoom.status, 404);
		assert.deepEqual(JSON.parse(String(missingRoom.body)), { error: "unknown_room", roomId: 9999 });

		const globalHttp = await callHttp("?days=7&fresh=1");
		assert.equal(globalHttp.status, 200);
		assert.equal((globalHttp.body as any).scope.kind, "global");
		assert.equal((globalHttp.body as any).nodes.length, 3);

		const roomHttp = await callHttp("?days=7&room=10");
		assert.equal(roomHttp.status, 200);
		assert.equal((roomHttp.body as any).scope.kind, "room");
		assert.equal((roomHttp.body as any).scope.roomId, 10);
		assert.equal((roomHttp.body as any).nodes.length, 2);

		// General time-window query (?since=&until=) validation & historical slice recovery
		const badRange = await callHttp("?since=2000&until=1000");
		assert.equal(badRange.status, 400);

		const now = Date.now();
		const oldAt = now - 3 * 86_400_000;
		const insBb = db.prepare(
			`INSERT INTO blackboard (topic, from_thread, to_thread, kind, text, refs, status, created_at) VALUES ('t', ?, ?, ?, ?, '[]', 'read', ?)`,
		);
		insBb.run(1, 11, "ask", "old-window-edge", oldAt);
		for (let i = 0; i < 150; i++) {
			insBb.run(1, 20, "fyi", `new-edge-${i}`, now - (150 - i) * 1000);
		}
		const sliced = await callHttp(`?since=${oldAt - 600_000}&until=${oldAt + 600_000}&fresh=1`);
		assert.equal(sliced.status, 200);
		const slicedEdges = (sliced.body as any).edges as Array<{ preview?: string }>;
		assert.equal(slicedEdges.some((e) => e.preview?.includes("old-window-edge")), true);
		assert.equal(slicedEdges.length, 1);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
