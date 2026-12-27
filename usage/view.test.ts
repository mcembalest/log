import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { readUsageOverview } from "../server/mcp-observe.ts";
import { dayStartMs, localDay } from "../server/organs.ts";
import { minEntryIdForTime, run } from "./view.ts";

function makeTempHome(t: test.TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "log-usage-view-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const db = new DatabaseSync(join(dir, "log.sqlite"));
	db.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT);
		CREATE TABLE log_state (store TEXT, key TEXT, value TEXT, PRIMARY KEY (store, key));
		CREATE TABLE documents (id INTEGER PRIMARY KEY, kind TEXT, retired_at INTEGER);
		CREATE TABLE document_revisions (document_id INTEGER, seq INTEGER, content TEXT);
	`);
	db.close();
	mkdirSync(join(dir, "jobs"), { recursive: true });
	return dir;
}

test("minEntryIdForTime stays 0 on small tables and brackets safely with 24h buffer on large tables", (t) => {
	const home = makeTempHome(t);
	const db = new DatabaseSync(join(home, "log.sqlite"));
	const base = dayStartMs("2026-11-01");
	const ins = db.prepare("INSERT INTO entries (id, conversation_id, record) VALUES (?, 1, ?)");

	// Small table (< 4,000 id span) with an out-of-order backdated row at the end: must return 0.
	ins.run(1, JSON.stringify({ kind: "log.user", data: { at: base + 10 * 86_400_000, text: "newer" } }));
	ins.run(2, JSON.stringify({ kind: "log.user", data: { at: base + 2 * 86_400_000, text: "backdated" } }));
	db.close();

	const memSmall = new DatabaseSync(":memory:");
	memSmall.exec(`ATTACH 'file:${home}/log.sqlite?mode=ro' AS l`);
	assert.equal(minEntryIdForTime(memSmall, base + 5 * 86_400_000), 0);
	memSmall.close();

	// Large table (>= 4,000 id span): 5,000 rows spanning 50 days (100 rows/day), plus a 3h-skewed entry and a late backdated entry.
	const homeBig = makeTempHome(t);
	const dbBig = new DatabaseSync(join(homeBig, "log.sqlite"));
	dbBig.exec("BEGIN");
	const insBig = dbBig.prepare("INSERT INTO entries (id, conversation_id, record) VALUES (?, 1, ?)");
	for (let i = 1; i <= 5_000; i++) {
		const ts = base + Math.floor((i - 1) * (86_400_000 / 100));
		const skew = i === 4_000 ? -3 * 3_600_000 : 0;
		insBig.run(i, JSON.stringify({ kind: "log.user", data: { at: ts + skew, text: `m${i}` } }));
	}
	// Backdated entry appended at the end (id 5001, timestamp inside day 42): must still be >= min_id for day 40.
	const targetDay40 = base + 40 * 86_400_000;
	insBig.run(5_001, JSON.stringify({ kind: "log.user", data: { at: targetDay40 + 3_600_000, text: "late-backdated" } }));
	dbBig.exec("COMMIT");
	dbBig.close();

	const memBig = new DatabaseSync(":memory:");
	memBig.exec(`ATTACH 'file:${homeBig}/log.sqlite?mode=ro' AS l`);
	const bound = minEntryIdForTime(memBig, targetDay40);
	assert.ok(bound > 3_500 && bound <= 3_901, `expected safe 24h-buffered lower bound near day 39 (id ~3901), got ${bound}`);
	// Every row with ts >= targetDay40 must have id >= bound (including skewed id 4000 and appended id 5001).
	const missed = memBig.prepare(
		"SELECT count(*) n FROM l.entries WHERE id < ? AND json_extract(record,'$.data.at') >= ?",
	).get(bound, targetDay40) as { n: number };
	assert.equal(missed.n, 0, "bracket must never miss any row in [target, +inf)");
	memBig.close();
});

test("cost-by-day falls back to l.entries thread spend when ledger is omitted and respects explicit ledger", (t) => {
	const home = makeTempHome(t);
	const db = new DatabaseSync(join(home, "log.sqlite"));
	const d1 = "2026-12-20";
	const d2 = "2026-12-21";
	const t1 = dayStartMs(d1) + 3_600_000;
	const t2 = dayStartMs(d2) + 3_600_000;
	const ins = db.prepare("INSERT INTO entries (id, conversation_id, record) VALUES (?, 1, ?)");
	ins.run(3_001, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t1, usage: { cost: { total: 1.25 } } }] }));
	ins.run(3_002, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: t2, usage: { cost: { total: 2.5 } } }] }));
	db.close();

	const offline = run("cost-by-day", { home, jobsHome: home, params: { from: d1, to: "2026-12-22" } }) as Array<Record<string, unknown>>;
	assert.deepEqual(
		offline.map((r) => ({ day: r.day, threads: r.threads, usd: r.usd })),
		[
			{ day: d1, threads: 1.25, usd: 1.25 },
			{ day: d2, threads: 2.5, usd: 2.5 },
		],
	);

	const withLedger = run("cost-by-day", {
		home,
		jobsHome: home,
		params: { from: d1, to: "2026-12-22" },
		ledger: { days: [{ start: dayStartMs(d1), threads: { "1": 9.99 } }] },
	}) as Array<Record<string, unknown>>;
	assert.deepEqual(
		withLedger.map((r) => ({ day: r.day, threads: r.threads, usd: r.usd })),
		[{ day: d1, threads: 9.99, usd: 9.99 }],
	);
});

test("readUsageOverview includes today (exclusive to fix), filters costByDay to window, and isolates cache by home", async (t) => {
	const homeA = makeTempHome(t);
	const homeB = makeTempHome(t);
	const today = localDay();
	const now = dayStartMs(today) + 12 * 3_600_000;
	const yesterday = localDay(now - 86_400_000);
	const fiveDaysAgo = localDay(now - 5 * 86_400_000);

	// Populate homeA with entries on fiveDaysAgo, yesterday, and today + a today job
	const dbA = new DatabaseSync(join(homeA, "log.sqlite"));
	const insA = dbA.prepare("INSERT INTO entries (id, conversation_id, record) VALUES (?, 1, ?)");
	insA.run(3_001, JSON.stringify({ kind: "log.user", data: { at: dayStartMs(fiveDaysAgo) + 3_600_000, from: "web", text: "old msg" } }));
	insA.run(3_002, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: dayStartMs(fiveDaysAgo) + 3_605_000, usage: { cost: { total: 4.0 } } }] }));
	insA.run(3_003, JSON.stringify({ kind: "log.user", data: { at: dayStartMs(yesterday) + 3_600_000, from: "web", text: "yesterday msg" } }));
	insA.run(3_004, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: dayStartMs(yesterday) + 3_605_000, usage: { cost: { total: 2.0 } } }] }));
	insA.run(3_005, JSON.stringify({ kind: "log.user", data: { at: now - 60_000, from: "phone", text: "today msg A" } }));
	insA.run(3_006, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: now - 30_000, usage: { cost: { total: 3.75 } } }] }));
	dbA.close();
	writeFileSync(
		join(homeA, "jobs", "run-today.json"),
		JSON.stringify({ id: "run-20261227-100000-aaaa", set: now - 120_000, start: now - 110_000, end: now - 10_000, outcome: "DONE", model: "opus", usage: { cost: 1.5 } }),
	);

	// Populate homeB with distinct today spend so cache isolation is proven
	const dbB = new DatabaseSync(join(homeB, "log.sqlite"));
	const insB = dbB.prepare("INSERT INTO entries (id, conversation_id, record) VALUES (?, 1, ?)");
	insB.run(3_001, JSON.stringify({ kind: "log.user", data: { at: now - 60_000, from: "web", text: "today msg B" } }));
	insB.run(3_002, JSON.stringify({ kind: "pi.assistant", model: [{ timestamp: now - 30_000, usage: { cost: { total: 7.25 } } }] }));
	dbB.close();

	const ov1 = await readUsageOverview(homeA, { days: 1 }, { now });
	assert.equal(ov1.days, 1);
	assert.equal(ov1.window.from, today);
	assert.equal(ov1.window.to, today);
	assert.notEqual(ov1.window.toExclusive, today);
	assert.equal(Array.isArray(ov1.userMessages) && ov1.userMessages.length, 1, "days=1 must include today's user message");
	assert.equal((ov1.userMessages as Array<{ text: string }>)[0].text, "today msg A");
	assert.equal(Array.isArray(ov1.costByDay) && ov1.costByDay.length, 1, "days=1 costByDay must be filtered to today only");
	assert.equal((ov1.costByDay as Array<{ day: string; threads: number }>)[0].day, today);
	assert.equal((ov1.costByDay as Array<{ day: string; threads: number }>)[0].threads, 3.75);
	assert.equal(Array.isArray(ov1.jobOutcomes) && ov1.jobOutcomes.length, 1, "days=1 must include today's job");

	const ovB = await readUsageOverview(homeB, { days: 1 }, { now });
	assert.equal((ovB.userMessages as Array<{ text: string }>)[0].text, "today msg B");
	assert.equal((ovB.costByDay as Array<{ threads: number }>)[0].threads, 7.25);

	const ov2 = await readUsageOverview(homeA, { days: 2 }, { now });
	assert.equal(ov2.window.from, yesterday);
	assert.equal(ov2.window.to, today);
	assert.deepEqual(
		(ov2.costByDay as Array<{ day: string }>).map((r) => r.day),
		[yesterday, today],
		"days=2 costByDay must exclude fiveDaysAgo and include yesterday + today",
	);
});
