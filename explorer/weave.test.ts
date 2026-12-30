import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { closeEventIndexes } from "./event-index.ts";
import { handleExplorer } from "./http.ts";
import { weave, weaveMinutes, weavePreview } from "./weave.ts";

const HOUR = 3_600_000;
const T0 = Date.parse("2026-12-01T12:00:00Z");

const open = (dbPath: string) => {
	const db = new DatabaseSync(dbPath);
	db.exec("CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, commit_seq INTEGER NOT NULL, record TEXT NOT NULL)");
	return db;
};
const add = (db: DatabaseSync, id: number, thread: number, record: unknown, seq = id) =>
	db.prepare("INSERT INTO entries VALUES (?, ?, ?, ?)").run(id, thread, seq, JSON.stringify(record));
const said = (at: number) => ({ kind: "log.user", data: { at, text: "hi" } });
const answered = (at: number) => ({ kind: "pi.assistant", model: [{ role: "assistant", timestamp: at }] });

const within = async (work: (db: DatabaseSync, dbPath: string, dir: string) => Promise<void>) => {
	const dir = mkdtempSync(join(tmpdir(), "log-weave-test-"));
	const dbPath = join(dir, "log.sqlite");
	const db = open(dbPath);
	try {
		await work(db, dbPath, dir);
	} finally {
		closeEventIndexes();
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
};
const rooms = [{ id: 10, title: "Room" }];
const items = [{ id: 20, title: "Thread", home: 10 }, { id: 30, title: "Other", home: 99 }];
const read = (dbPath: string) => weave({ dbPath, rooms, items, todos: [], now: T0 + 48 * HOUR });
const total = (cells: number[]) => cells.reduce((sum, v, i) => sum + (i % 3 ? v : 0), 0);

test("counts each message once while catching up, and keeps deleted threads", () =>
	within(async (db, dbPath) => {
		add(db, 5, 1, said(T0));
		add(db, 6, 1, answered(T0 + 1000));
		add(db, 7, 1, { kind: "pi.tool-result", at: T0 });
		add(db, 8, 1, { kind: "log.user", data: { at: 0 } });
		const first = await read(dbPath);
		const slot = Math.floor(T0 / HOUR);
		assert.deepEqual(first.threads.find((t) => t.id === 1)?.hours, [slot, 1, 1]);
		assert.deepEqual(first.bounds, { minAt: T0, maxAt: T0 + 48 * HOUR });
		assert.deepEqual(first.threads.map((t) => [t.id, t.home]), [[1, null], [10, 1], [20, 10], [30, 1]]);

		add(db, 9_000, 1, said(T0 + 2000)); // beyond several empty pages
		add(db, 9_001, 77, said(T0 + 2 * HOUR));
		await Promise.all([read(dbPath), read(dbPath)]);
		closeEventIndexes(); // a restart reads the same file
		const again = await read(dbPath);
		assert.deepEqual(again.threads.find((t) => t.id === 1)?.hours, [slot, 2, 1]);
		const gone = again.threads.find((t) => t.id === 77);
		assert.equal(gone?.deleted, true);
		assert.deepEqual(gone?.hours, [slot + 2, 1, 0]);
	}));

test("starts over when log.sqlite was restored under it", () =>
	within(async (db, dbPath) => {
		for (let id = 1; id <= 4; id++) add(db, id, 1, said(T0 + id));
		await read(dbPath);
		db.exec("DELETE FROM entries WHERE id > 2");
		add(db, 3, 20, said(T0), 103);
		const shorter = await read(dbPath);
		assert.equal(total(shorter.threads.find((t) => t.id === 1)!.hours), 2);
		assert.equal(total(shorter.threads.find((t) => t.id === 20)!.hours), 1);
		// The same last id with another commit is another history.
		db.exec("UPDATE entries SET commit_seq = 203, conversation_id = 30 WHERE id = 3");
		const replaced = await read(dbPath);
		assert.equal(total(replaced.threads.find((t) => t.id === 20)!.hours), 0);
		assert.equal(total(replaced.threads.find((t) => t.id === 30)!.hours), 1);
	}));

test("reads who wrote to whom from every record shape, and how far each message got", () =>
	within(async (db, dbPath) => {
		db.exec(`
			CREATE TABLE log_state (store TEXT, key TEXT, value TEXT, at INTEGER);
			CREATE TABLE blackboard (id INTEGER PRIMARY KEY, from_thread INTEGER, to_thread INTEGER, kind TEXT, text TEXT, status TEXT, created_at INTEGER);
			CREATE TABLE memory (topic TEXT, at INTEGER, by TEXT);
			CREATE TABLE runs (id TEXT, kind TEXT, thread TEXT, status TEXT, started INTEGER, ended INTEGER, record TEXT);
		`);
		const third = (data: object) => ({ kind: "log.third", data: { at: T0, ...data } });
		add(db, 1, 20, third({ by: 'artifact 30 "Other"', text: "(report)  done   now" }));
		add(db, 2, 20, answered(T0 + 1));
		add(db, 3, 10, third({ by: "log (main chat)" }));
		add(db, 4, 10, answered(T0 + 1));
		add(db, 5, 30, third({ by: "MCP app loggpt / send", text: "hello" }));
		add(db, 6, 30, third({ by: "mail", text: "x third person: from artifact 20 y third person: from MCP app log-claude, z" }));
		add(db, 7, 30, third({ by: "mail", letters: [{ from: 10, kind: "ask", bbId: 3, text: "a?" }, { from: 30, kind: "fyi" }, { by: "room 20", kind: "fyi" }] }));
		add(db, 8, 30, third({ by: "Rexcel jobs" }));
		db.prepare("INSERT INTO memory VALUES ('t', ?, '20')").run(T0 + 5);
		const bb = db.prepare("INSERT INTO blackboard VALUES (?, ?, ?, ?, ?, ?, ?)");
		bb.run(3, 10, 30, "ask", "already delivered", "open", T0);
		bb.run(4, 10, 20, "ask", "waiting", "plugged", T0 + 9);
		bb.run(5, 10, 20, "ask", "done", "read", T0 + 9);
		db.prepare("INSERT INTO log_state VALUES ('mail', '20', ?, 0)").run(
			JSON.stringify([{ id: "a", bbId: 4, data: { from: 10 } }, { id: "b", by: "artifact 30", at: T0 + 10, text: "later" }]),
		);
		db.prepare("INSERT INTO runs VALUES ('r1', 'job', '10', 'RUNNING', ?, NULL, '{\"name\":\"Build\"}')").run(T0);

		const w = await read(dbPath);
		assert.deepEqual(
			w.links.map((l) => [l.id, l.from, l.to, l.kind, l.truth]),
			[
				["1", 30, 20, "tell", "incorporated"],
				["3", 1, 10, "tell", "read"],
				["5", "app:loggpt", 30, "tell", "submitted"],
				["6", 20, 30, "tell", "submitted"],
				["6.1", "app:log-claude", 30, "tell", "submitted"],
				["7", 10, 30, "ask", "submitted"],
				["7.1", 20, 30, "fyi", "submitted"],
				["bb:4", 10, 20, "ask", "queued"],
				["mail:b", 30, 20, "tell", "queued"],
			],
		);
		assert.equal(w.links[0].preview, undefined);
		assert.equal(await weavePreview({ dbPath, id: "1" }), "done now");
		assert.equal(await weavePreview({ dbPath, id: "7.9" }), null);
		assert.deepEqual(w.workers, [{ id: "r1", thread: 10, name: "Build", status: "running", started: T0, ended: null }]);
		const state = (id: number) => w.threads.find((t) => t.id === id)?.stateReason;
		assert.equal(state(10), "1 worker active");
		assert.equal(state(20), "2 queued mail");
	}));

test("minutes add up to the hours, and the routes refuse a span too long to read by the minute", () =>
	within(async (db, dbPath, home) => {
		for (let i = 0; i < 200; i++) add(db, i + 1, i % 2 ? 1 : 20, i % 3 ? said(T0 + i * 97_000) : answered(T0 + i * 97_000));
		const w = await read(dbPath);
		const m = await weaveMinutes({ dbPath, since: T0, until: T0 + 24 * HOUR });
		for (const id of [1, 20]) {
			const perHour = new Map<number, number[]>();
			const cells = m.threads[id];
			for (let i = 0; i < cells.length; i += 3) {
				const h = Math.floor(cells[i] / 60);
				const sum = perHour.get(h) ?? [0, 0];
				perHour.set(h, [sum[0] + cells[i + 1], sum[1] + cells[i + 2]]);
			}
			assert.deepEqual([...perHour].flatMap(([h, v]) => [h, ...v]), w.threads.find((t) => t.id === id)!.hours);
		}

		const get = async (path: string) => {
			let status = 200;
			let body: unknown;
			const res = { writeHead: (s: number) => ((status = s), res), end: () => res, setHeader: () => {} };
			const ctx = { dbPath, home, rooms: () => rooms, items: () => items, decisions: () => "", openTodos: async () => [], allTodos: async () => [], root: 1, json: (_q: unknown, _s: unknown, v: unknown) => (body = v) };
			assert.equal(await handleExplorer({ method: "GET" }, res, new URL(path, "http://x"), ctx), true);
			return { status, body };
		};
		assert.equal(((await get("/api/explorer/weave?fresh=1")).body as typeof w).threads.length, 4);
		assert.deepEqual((await get(`/api/explorer/weave/minutes?since=${T0}&until=${T0 + 24 * HOUR}`)).body, m);
		for (const q of [`since=${T0}&until=${T0 + 193 * HOUR}`, `since=${T0}`, `since=${T0}&until=${T0}`, "since=a&until=b"])
			assert.equal((await get(`/api/explorer/weave/minutes?${q}`)).status, 400);
	}));
