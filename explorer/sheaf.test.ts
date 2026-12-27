import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { sheaf } from "./sheaf.ts";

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
		assert.equal(web?.eventCount, 1);
		assert.deepEqual(web?.threads, [1]);
		assert.deepEqual(web?.historicalThreads, []);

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
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
