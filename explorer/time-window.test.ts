import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	bracketEntries,
	buildActivityHistogram,
	DAY_MS,
	globalTimeBounds,
	HOUR_MS,
	parseTimeWindow,
	queryTimeWindow,
	TimeWindowError,
} from "./time-window.ts";
import { sheaf } from "./sheaf.ts";
import { explorerThreads } from "./threads.ts";
import { explorer } from "./api.ts";
import { handleExplorer } from "./http.ts";

function makeSyntheticDb(base: number): { dir: string; dbPath: string } {
	const dir = mkdtempSync(join(tmpdir(), "log-time-window-"));
	const dbPath = join(dir, "log.sqlite");
	const db = new DatabaseSync(dbPath);
	db.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, commit_seq INTEGER NOT NULL, record TEXT NOT NULL);
		CREATE TABLE runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, thread TEXT, status TEXT, started INTEGER, ended INTEGER, cost REAL, record TEXT NOT NULL);
		CREATE TABLE submissions (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, request_id TEXT, status TEXT NOT NULL, record TEXT NOT NULL);
		CREATE TABLE standing (id INTEGER PRIMARY KEY, cid INTEGER, key TEXT, topic TEXT, quote TEXT, state TEXT, history INTEGER, ts INTEGER);
		CREATE TABLE keys (conversation_id INTEGER, entry_id INTEGER, name TEXT, kind TEXT, retired INTEGER);
		CREATE TABLE memory (id INTEGER PRIMARY KEY, topic TEXT, text TEXT, at INTEGER, cites TEXT, by TEXT, deleted INTEGER);
		CREATE TABLE pins (path TEXT);
		CREATE TABLE blackboard (id INTEGER PRIMARY KEY, to_thread INTEGER, from_thread INTEGER, kind TEXT, text TEXT, status TEXT, refs TEXT, created_at INTEGER);
	`);
	const ins = db.prepare(`INSERT INTO entries (id, conversation_id, commit_seq, record) VALUES (?, ?, ?, ?)`);
	// 10-day span of entries (ids 1..100, spaced 2.4h apart) so historical bracketing can exclude recent rows.
	for (let i = 1; i <= 100; i++) {
		const ts = base - 10 * DAY_MS + i * Math.round((10 * DAY_MS) / 100);
		const cid = i % 2 === 0 ? 2 : 1;
		if (i % 5 === 0) {
			ins.run(i, cid, i, JSON.stringify({ kind: "log.third", data: { at: ts, by: "room 1", text: `note ${i}` } }));
		} else if (i % 2 === 0) {
			ins.run(i, cid, i, JSON.stringify({ model: [{ role: "assistant", timestamp: ts, usage: { cost: { total: 0.05 } }, content: [{ type: "text", text: `ans ${i}` }] }] }));
		} else {
			ins.run(i, cid, i, JSON.stringify({ kind: "log.user", data: { at: ts, text: `ask ${i}` } }));
		}
	}
	db.prepare(`INSERT INTO runs (id, kind, thread, status, started, ended, cost, record) VALUES (?, 'job', ?, 'done', ?, ?, 0.1, ?)`).run(
		"job-old",
		"2",
		base - 8 * DAY_MS,
		base - 8 * DAY_MS + 60_000,
		JSON.stringify({ name: "Old worker" }),
	);
	db.prepare(`INSERT INTO runs (id, kind, thread, status, started, ended, cost, record) VALUES (?, 'job', ?, 'done', ?, ?, 0.2, ?)`).run(
		"job-new",
		"2",
		base - 2 * HOUR_MS,
		base - HOUR_MS,
		JSON.stringify({ name: "Recent worker" }),
	);
	db.close();
	return { dir, dbPath };
}

test("parseTimeWindow supports since/until, from/to aliases, buckets, adaptive quantization, and validation", () => {
	const wallNow = 1_750_000_000_000;
	const a = parseTimeWindow(new URLSearchParams(`since=${wallNow - 2 * HOUR_MS}&until=${wallNow}&buckets=48`), { wallNow });
	const b = parseTimeWindow(new URLSearchParams(`from=${wallNow - 2 * HOUR_MS}&to=${wallNow}&buckets=48`), { wallNow });
	assert.equal(a.since, b.since);
	assert.equal(a.until, b.until);
	assert.equal(a.buckets, 48);
	assert.equal(a.lod, "fine");
	assert.equal(a.stepMs, 15_000);
	assert.equal(a.cacheKey, b.cacheKey);

	// 2-day span quantizes to 60s so 3s scrub jitter shares one SWR cache key.
	const w1 = parseTimeWindow(new URLSearchParams(`from=${wallNow - 2 * DAY_MS}&to=${wallNow - DAY_MS}`), { wallNow });
	const w2 = parseTimeWindow(new URLSearchParams(`from=${wallNow - 2 * DAY_MS + 3_000}&to=${wallNow - DAY_MS - 3_000}`), { wallNow });
	assert.equal(w1.lod, "medium");
	assert.equal(w1.stepMs, 60_000);
	assert.equal(w1.cacheKey, w2.cacheKey);

	// 20-day span quantizes to 15 min (coarse LOD).
	const wide = parseTimeWindow(new URLSearchParams(`from=${wallNow - 20 * DAY_MS}&to=${wallNow}`), { wallNow });
	assert.equal(wide.lod, "coarse");
	assert.equal(wide.stepMs, 900_000);

	// Conflicting aliases or inverted ranges throw TimeWindowError.
	assert.throws(() => parseTimeWindow(new URLSearchParams(`since=${wallNow - 10_000}&from=${wallNow - 20_000}&until=${wallNow}`), { wallNow }), TimeWindowError);
	assert.throws(() => parseTimeWindow(new URLSearchParams(`from=${wallNow}&to=${wallNow - 10_000}`), { wallNow }), TimeWindowError);
	assert.throws(() => parseTimeWindow(new URLSearchParams(`buckets=999`), { wallNow }), TimeWindowError);
});

test("bracketEntries, globalTimeBounds, buildActivityHistogram, and unified explorer endpoints share exact bounds & two-sided ranges", (t) => {
	const wallNow = Date.now();
	const { dir, dbPath } = makeSyntheticDb(wallNow);
	t.after(() => rmSync(dir, { recursive: true, force: true }));

	const db = new DatabaseSync(dbPath, { readOnly: true });
	const bounds = globalTimeBounds(db, wallNow);
	assert.ok(bounds.minAt <= wallNow - 9 * DAY_MS);
	assert.ok(bounds.maxAt >= wallNow - DAY_MS);

	// Historical 2-day slice [now-8d, now-6d] brackets strictly below latest id when pad=0.
	const histSince = wallNow - 8 * DAY_MS;
	const histUntil = wallNow - 6 * DAY_MS;
	const bracket = bracketEntries(db, histSince, histUntil, { explicitUntil: true, pad: 0 });
	assert.ok(bracket.firstId > 1 && bracket.firstId < bracket.lastId);
	assert.ok(bracket.lastId < 100, `expected historical lastId < 100, got ${bracket.lastId}`);
	db.close();

	// buildActivityHistogram totals match event counts cleanly.
	const hist = buildActivityHistogram(
		[
			{ at: histSince + 1000, kind: "turn" },
			{ at: histSince + 2000, kind: "edge" },
			{ at: histUntil - 1000, kind: "worker" },
		],
		histSince,
		histUntil,
		10,
	);
	assert.equal(hist.length, 10);
	assert.equal(hist.reduce((s, b) => s + b.total, 0), 3);
	assert.equal(hist[0].turns, 1);
	assert.equal(hist[0].edges, 1);
	assert.equal(hist[9].workers, 1);

	const rooms = [{ id: 2, title: "Room Two", home: 1 }];
	const s = sheaf({ dbPath, rooms, items: [], todos: [], since: histSince, until: histUntil, buckets: 24 });
	assert.deepEqual(s.bounds, bounds);
	assert.equal(s.histogram?.length, 24);
	assert.equal(s.lod, "medium");
	assert.equal(s.workers.length, 1);
	assert.equal(s.workers[0].id, "job-old");

	const a = explorerThreads({ dbPath, rooms, items: [], todos: [], since: histSince, until: histUntil });
	assert.deepEqual(a.bounds, bounds);
	assert.equal(a.lod, "medium");
	const r2 = a.threads.find((th) => th.id === 2);
	assert.equal(r2?.jobs.n, 1);

	const e = explorer({ dbPath, rooms, items: [], since: histSince, until: histUntil });
	assert.deepEqual(e.bounds, bounds);
	assert.ok(e.moves.every((m) => m.at >= histSince && m.at <= histUntil));

	const w = queryTimeWindow({ dbPath, since: histSince, until: histUntil, buckets: 16 });
	assert.deepEqual(w.bounds, bounds);
	assert.equal(w.histogram.length, 16);
	assert.ok(w.histogram.some((b) => b.workers > 0));
});

test("handleExplorer serves GET /api/explorer/window and accepts ?from=&to= across sheaf/threads/explorer with 400 on bad range", async (t) => {
	const wallNow = Date.now();
	const { dir, dbPath } = makeSyntheticDb(wallNow);
	t.after(() => rmSync(dir, { recursive: true, force: true }));

	const invoke = async (path: string) => {
		let status = 200;
		let body: unknown = null;
		const res = {
			headers: {} as Record<string, string>,
			setHeader(k: string, v: string) {
				this.headers[k] = v;
			},
			writeHead(code: number) {
				status = code;
				return {
					end(txt: string) {
						body = txt;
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
				rooms: () => [{ id: 2, title: "Room Two", home: 1 }],
				items: () => [],
				decisions: () => "",
				openTodos: async () => [],
				allTodos: async () => [],
				root: 1,
				json: (_req, _res, v) => {
					body = v;
				},
			},
		);
		return { handled, status, body, headers: res.headers };
	};

	const from = wallNow - 8 * DAY_MS;
	const to = wallNow - 6 * DAY_MS;
	const current = await invoke(`/api/explorer/threads?from=${from}&to=${to}`);
	assert.equal(current.handled, true);
	assert.equal(current.status, 200);
	const legacy = await invoke(`/api/explorer/atlas?from=${from}&to=${to}`);
	assert.deepEqual(legacy.body, current.body);
	assert.match(legacy.headers["Server-Timing"], /hit/);
	const win = await invoke(`/api/explorer/window?from=${from}&to=${to}&buckets=20`);
	assert.equal(win.handled, true);
	assert.equal(win.status, 200);
	const winBody = win.body as any;
	assert.equal(winBody.histogram.length, 20);
	assert.ok(winBody.bounds.minAt <= from);

	const sh = await invoke(`/api/explorer/sheaf?from=${from}&to=${to}&buckets=12`);
	assert.equal(sh.status, 200);
	assert.equal((sh.body as any).histogram.length, 12);

	const winRoom = await invoke(`/api/explorer/window?from=${from}&to=${to}&buckets=10&room=2`);
	assert.equal(winRoom.status, 200);
	assert.equal((winRoom.body as any).histogram.length, 10);

	const missingRoom = await invoke(`/api/explorer/window?from=${from}&to=${to}&room=999`);
	assert.equal(missingRoom.status, 404);

	const badRes = await invoke(`/api/explorer/window?from=${to}&to=${from}`);
	assert.equal(badRes.status, 400);
});
