import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { closeEventIndexes } from "./event-index.ts";
import { handleExplorer } from "./http.ts";
import { SheafRoomNotFoundError } from "./sheaf-scope.ts";
import { clearTimewireCache, timewire } from "./timewire.ts";

const makeDb = () => {
	const dir = mkdtempSync(join(tmpdir(), "log-timewire-test-"));
	const dbPath = join(dir, "log.sqlite");
	const db = new DatabaseSync(dbPath);
	db.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, commit_seq INTEGER NOT NULL, record TEXT NOT NULL);
		CREATE TABLE log_state (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (store, key));
		CREATE TABLE runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, thread TEXT, todo TEXT, place TEXT, status TEXT, started INTEGER, ended INTEGER, cost REAL, result TEXT, checks TEXT, record TEXT NOT NULL, at INTEGER NOT NULL);
	`);
	return { dir, dbPath, db };
};

const addEntry = (db: DatabaseSync, id: number, cid: number, record: Record<string, unknown>) => {
	db.prepare("INSERT INTO entries (id, conversation_id, commit_seq, record) VALUES (?, ?, ?, ?)").run(
		id,
		cid,
		id,
		JSON.stringify(record),
	);
};

const addRun = (db: DatabaseSync, id: string, thread: string | null, started: number, recKind: string, colKind = "job") => {
	db.prepare(
		"INSERT INTO runs (id, kind, thread, status, started, record, at) VALUES (?, ?, ?, 'DONE', ?, ?, ?)",
	).run(id, colKind, thread, started, JSON.stringify({ id, kind: recKind }), started);
};

const utc = (ymd: string, hour = 15) => Date.parse(`${ymd}T${String(hour).padStart(2, "0")}:00:00Z`);

test("timewire rolls up dense days, room tree, all link sources, runs, and derived moments", async () => {
	clearTimewireCache();
	const { dir, dbPath, db } = makeDb();
	try {
		// Day 0: 2026-11-01 (Main only)
		addEntry(db, 10, 1, { kind: "log.user", data: { at: utc("2026-11-01"), text: "hello" } });
		addEntry(db, 11, 1, { kind: "pi.assistant", model: [{ timestamp: utc("2026-11-01") + 1000 }] });
		// Ignored kind (tool-result) must not be counted
		addEntry(db, 12, 1, { kind: "pi.tool-result", at: utc("2026-11-01") + 2000 });

		// Day 1: 2026-11-02 (gap day with 0 entries)

		// Day 2: 2026-11-03 (First non-root wires join + legacy data.by links + runs)
		addEntry(db, 20, 200, { kind: "log.user", data: { at: utc("2026-11-03"), text: "start organ" } });
		addEntry(db, 21, 300, {
			kind: "log.third",
			data: { at: utc("2026-11-03") + 1000, by: 'artifact 200 "Core"' },
		});
		addEntry(db, 22, 301, {
			kind: "log.third",
			data: { at: utc("2026-11-03") + 2000, by: "log (main chat)" },
		});
		// Self-link must be skipped
		addEntry(db, 23, 200, {
			kind: "log.third",
			data: { at: utc("2026-11-03") + 3000, from: 200, by: 'artifact 200 "Core"' },
		});
		addRun(db, "r1", "200", utc("2026-11-03"), "agent");
		addRun(db, "r2", "200", utc("2026-11-03") + 5000, "agent");
		addRun(db, "r3", "301", utc("2026-11-03") + 9000, "shell", "run");

		// Day 3: 2026-11-04 (explicit data.from, MCP app, batched mail, deleted historical thread 999)
		addEntry(db, 30, 1, { kind: "log.user", data: { at: utc("2026-11-04"), text: "m1" } });
		addEntry(db, 31, 1, { kind: "log.user", data: { at: utc("2026-11-04") + 100, text: "m2" } });
		addEntry(db, 32, 200, { kind: "log.third", data: { at: utc("2026-11-04"), from: 1, by: "log (main chat)" } });
		addEntry(db, 33, 200, { kind: "log.third", data: { at: utc("2026-11-04") + 500, by: "MCP app loggpt / send" } });
		addEntry(db, 34, 301, {
			kind: "log.third",
			data: {
				at: utc("2026-11-04") + 900,
				by: "mail",
				text: [
					"2 messages from other threads, read now:",
					'1. [Nov 4 · third person: from artifact 200 "Core", not the user] hi',
					"2. [Nov 4 · third person: from log (main chat), not the user] hi2",
				].join("\n"),
			},
		});
		addEntry(db, 35, 999, { kind: "log.event", data: { at: utc("2026-11-04") + 1200, text: "old thread" } });
		db.close();

		const rooms = [
			{ id: 100, title: "Organs", home: 1 },
			{ id: 300, title: "Research", home: 1 },
			{ id: 310, title: "SubLab", home: 300 },
		];
		const items = [
			{ id: 200, title: "Core", home: 100 },
			{ id: 301, title: "Paper", home: 310 },
		];
		const res = await timewire({
			dbPath,
			rooms,
			items,
			root: 1,
			tz: "UTC",
			organs: { room: 100, log: 200 },
			now: utc("2026-11-04", 20),
		});

		assert.deepEqual(res.days, ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"]);
		assert.equal(res.lastEntryId, 35);
		assert.deepEqual(res.daily.user, [1, 0, 1, 2]);
		assert.deepEqual(res.daily.assistant, [1, 0, 0, 0]);
		assert.deepEqual(res.daily.event, [0, 0, 0, 1]);
		assert.deepEqual(res.daily.runsAgent, [0, 0, 2, 0]);
		assert.deepEqual(res.daily.runsShell, [0, 0, 1, 0]);
		assert.deepEqual(res.daily.activeThreads, [1, 0, 3, 4]);
		assert.deepEqual(res.daily.newThreads, [1, 0, 3, 1]);

		// Room tree depths and topRoomId
		const subRoom = res.rooms.find((r) => r.id === 310);
		assert.ok(subRoom);
		assert.equal(subRoom.topRoomId, 300);
		assert.equal(subRoom.depth, 2);
		assert.equal(res.rooms.find((r) => r.id === 100)?.isOrganRoom, true);

		// Threads: Main first, nested item inherits topRoomId=300, organ tagged, deleted tagged
		assert.equal(res.threads[0].id, 1);
		assert.deepEqual(res.threads[0].counts, [2, 0, 0, 2]);
		const paper = res.threads.find((t) => t.id === 301);
		assert.ok(paper);
		assert.equal(paper.topRoomId, 300);
		assert.equal(paper.firstDay, 2);
		assert.deepEqual(paper.counts, [1, 1]);
		const core = res.threads.find((t) => t.id === 200);
		assert.equal(core?.isOrgan, true);
		assert.equal(core?.organRole, "log");
		const ghost = res.threads.find((t) => t.id === 999);
		assert.equal(ghost?.deleted, true);
		assert.equal(ghost?.topRoomId, null);

		// Between threads: 2 on day 2 (200->300, 1->301; self-link 200->200 dropped), 3 on day 3 (1->200, 200->301, 1->301).
		// From outside: the user's own messages on 3 days, and loggpt->200.
		assert.equal(res.links.filter((l) => l.fromKind === "thread").length, 5);
		assert.deepEqual(
			res.links.filter((l) => l.fromKind === "source").map((l) => [l.from, l.to, l.day, l.count]).sort(),
			[["app:loggpt", 200, 3, 1], ["device:unnamed", 1, 0, 1], ["device:unnamed", 1, 3, 2], ["device:unnamed", 200, 2, 1]],
		);
		assert.ok(res.links.some((l) => l.from === 200 && l.to === 300 && l.day === 2 && l.fromKind === "thread"));
		assert.ok(res.links.some((l) => l.from === 200 && l.to === 301 && l.day === 3 && l.fromKind === "thread"));
		assert.ok(!res.links.some((l) => l.from === 200 && l.to === 200));

		// Derived moments
		const mById = Object.fromEntries(res.moments.map((m) => [m.id, m]));
		assert.equal(mById.first_wire.date, "2026-11-03");
		assert.equal(mById.peak_shield.date, "2026-11-03");
		assert.equal(mById.peak_shield.value, 2);
		assert.equal(mById.peak_crosstalk.date, "2026-11-04");
		assert.equal(mById.peak_crosstalk.value, 4);
		assert.equal(mById.peak_user.date, "2026-11-04");
	} finally {
		closeEventIndexes();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timewire persists rollup in log_state and incrementally merges new entries across restarts", async () => {
	clearTimewireCache();
	const { dir, dbPath, db } = makeDb();
	try {
		addEntry(db, 1, 1, { kind: "log.user", data: { at: utc("2026-12-01"), text: "day1" } });
		addEntry(db, 2, 10, { kind: "log.user", data: { at: utc("2026-12-01") + 1000, text: "day1b" } });

		const first = await timewire({
			dbPath,
			rooms: [{ id: 10, title: "R1", home: 1 }],
			tz: "UTC",
			now: utc("2026-12-01", 20),
		});
		assert.equal(first.lastEntryId, 2);
		assert.deepEqual(first.daily.user, [2]);

		// Verify persisted in log_state
		const persisted = db
			.prepare("SELECT value FROM log_state WHERE store = 'explorer.timewire' AND key = 'v2:UTC'")
			.get() as { value?: string } | undefined;
		assert.ok(persisted?.value);
		assert.equal(JSON.parse(persisted.value).lastEntryId, 2);

		// Simulate server restart (clear in-memory cache) and append a new day's entry
		clearTimewireCache();
		addEntry(db, 3, 10, { kind: "log.user", data: { at: utc("2026-12-02"), text: "day2" } });
		addEntry(db, 4, 10, { kind: "log.third", data: { at: utc("2026-12-02") + 500, from: 1 } });

		const second = await timewire({
			dbPath,
			rooms: [{ id: 10, title: "R1", home: 1 }],
			tz: "UTC",
			now: utc("2026-12-02", 20),
		});
		assert.equal(second.lastEntryId, 4);
		assert.deepEqual(second.days, ["2026-12-01", "2026-12-02"]);
		assert.deepEqual(second.daily.user, [2, 1]);
		assert.deepEqual(second.daily.total, [2, 2]);
		assert.deepEqual(second.links.filter((l) => l.fromKind === "thread"), [{ from: 1, fromKind: "thread", to: 10, day: 1, count: 1 }]);
	} finally {
		db.close();
		closeEventIndexes();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("timewire supports ?room=<id> subsite scoping and HTTP handler routes + errors", async () => {
	clearTimewireCache();
	const { dir, dbPath, db } = makeDb();
	try {
		addEntry(db, 1, 1, { kind: "log.user", data: { at: utc("2026-12-10"), text: "main" } });
		addEntry(db, 2, 50, { kind: "log.user", data: { at: utc("2026-12-10"), text: "roomA" } });
		addEntry(db, 3, 51, { kind: "log.third", data: { at: utc("2026-12-10"), from: 50 } });
		addEntry(db, 4, 60, { kind: "log.user", data: { at: utc("2026-12-10"), text: "roomB" } });
		addRun(db, "ra", "51", utc("2026-12-10"), "agent");
		addRun(db, "rb", "60", utc("2026-12-10"), "agent");
		db.close();

		const rooms = [
			{ id: 50, title: "Room A", home: 1 },
			{ id: 60, title: "Room B", home: 1 },
		];
		const items = [{ id: 51, title: "Doc A1", home: 50 }];

		const scoped = await timewire({ dbPath, rooms, items, root: 1, room: 50, tz: "UTC", now: utc("2026-12-10", 20) });
		assert.deepEqual(scoped.scope, { roomId: 50, title: "Room A" });
		assert.deepEqual(
			scoped.threads.map((t) => t.id).sort((a, b) => a - b),
			[50, 51],
		);
		assert.deepEqual(scoped.daily.runsAgent, [1]);
		assert.deepEqual(scoped.daily.user, [1]);
		assert.deepEqual(scoped.links.map((l) => [l.from, l.to]).sort(), [["device:unnamed", 50], [50, 51]].sort());

		await assert.rejects(
			timewire({ dbPath, rooms, items, root: 1, room: 9999, tz: "UTC" }),
			SheafRoomNotFoundError,
		);

		// Exercise HTTP handler
		const callHttp = async (path: string) => {
			let status = 200;
			let bodyText = "";
			let jsonVal: unknown;
			const headers: Record<string, string> = {};
			const res = {
				setHeader: (k: string, v: string) => {
					headers[k.toLowerCase()] = v;
				},
				writeHead: (code: number) => {
					status = code;
					return {
						end: (txt = "") => {
							bodyText = txt;
						},
					};
				},
			};
			const handled = await handleExplorer(
				{ method: "GET" },
				res,
				new URL(`http://localhost:4747${path}`),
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
						jsonVal = v;
					},
				},
			);
			return { handled, status, bodyText, jsonVal, headers };
		};

		const ok = await callHttp("/api/explorer/timetube?fresh=1");
		assert.equal(ok.handled, true);
		assert.equal(ok.status, 200);
		assert.ok(ok.headers["server-timing"]?.includes('cache;desc="miss"'));
		assert.equal((ok.jsonVal as { threads: unknown[] }).threads.length, 4);

		// Legacy /api/explorer/timewire alias shares the same cached rollup
		const aliasHit = await callHttp("/api/explorer/timewire");
		assert.equal(aliasHit.handled, true);
		assert.equal(aliasHit.status, 200);
		assert.ok(aliasHit.headers["server-timing"]?.includes('cache;desc="hit"'));
		assert.equal((aliasHit.jsonVal as { threads: unknown[] }).threads.length, 4);

		const badRoom = await callHttp("/api/explorer/timewire?room=abc");
		assert.equal(badRoom.status, 400);

		const missingRoom = await callHttp("/api/explorer/timewire?room=9999");
		assert.equal(missingRoom.status, 404);
		assert.equal(JSON.parse(missingRoom.bodyText).error, "unknown_room");
	} finally {
		closeEventIndexes();
		rmSync(dir, { recursive: true, force: true });
	}
});
