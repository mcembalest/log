import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync as Db, type StatementSync } from "node:sqlite";
import { MAX_MAIL_ROW_BYTES, MAX_MAIL_TOTAL_BYTES, canonicalThreadId, readMailSummary } from "./mail-view.ts";

const NOW = 2_000_000_000_000;

function makeDb() {
	const dir = mkdtempSync(join(tmpdir(), "mail-view-"));
	const path = join(dir, "log.sqlite");
	const db = new Db(path);
	db.exec(`CREATE TABLE log_state (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER, PRIMARY KEY (store, key))`);
	const put = (key: string, value: unknown, store = "mail") => {
		db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(
			store,
			key,
			typeof value === "string" ? value : JSON.stringify(value),
			NOW,
		);
	};
	const openReadOnly = () => new Db(path, { readOnly: true });
	const cleanup = () => {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	};
	return { db, put, openReadOnly, cleanup };
}

test("empty store, missing table, non-mail rows, and empty arrays return zeroed summary without mutating read-only DB", () => {
	// 1. DB without log_state table at all
	const bareDir = mkdtempSync(join(tmpdir(), "mail-view-bare-"));
	const barePath = join(bareDir, "bare.sqlite");
	const bareInit = new Db(barePath);
	bareInit.exec("CREATE TABLE dummy (id INTEGER PRIMARY KEY)");
	bareInit.close();
	const bareRo = new Db(barePath, { readOnly: true });
	try {
		const notes: string[] = [];
		const res = readMailSummary(bareRo, { now: NOW, note: (r) => notes.push(r) });
		assert.deepEqual(res, {
			totalUnread: 0,
			totalMailboxes: 0,
			totalAsks: 0,
			oldestAt: null,
			oldestAgeMs: null,
			mailboxes: [],
			truncated: false,
			partial: false,
		});
		assert.deepEqual(notes, []);
	} finally {
		bareRo.close();
		rmSync(bareDir, { recursive: true, force: true });
	}

	// 2. Empty log_state, unrelated store, and empty mailbox array
	const f = makeDb();
	try {
		f.put("1", [{ text: "ignore other store", at: NOW - 1000 }], "other");
		f.put("2", []);
		const ro = f.openReadOnly();
		try {
			const res = readMailSummary(ro, { now: NOW });
			assert.deepEqual(res, {
				totalUnread: 0,
				totalMailboxes: 0,
				totalAsks: 0,
				oldestAt: null,
				oldestAgeMs: null,
				mailboxes: [],
				truncated: false,
				partial: false,
			});
		} finally {
			ro.close();
		}
	} finally {
		f.cleanup();
	}
});

test("sorting by asks desc, count desc, oldestAgeMs desc and bounded limit while preserving global totals", () => {
	const f = makeDb();
	try {
		// Thread 10: 0 asks, 3 letters, age 5000
		f.put("10", [
			{ by: "a", at: NOW - 5000, data: { kind: "fyi" }, text: "x" },
			{ by: "b", at: NOW - 2000, data: { kind: "report" }, text: "y" },
			{ by: "c", at: NOW - 1000, data: { kind: "fyi" }, text: "z" },
		]);
		// Thread 20: 2 asks, 2 letters, age 1000
		f.put("20", [
			{ by: "alice", at: NOW - 1000, data: { kind: "ask" }, text: "q1" },
			{ by: "bob", at: NOW - 500, data: { kind: "ask" }, text: "q2" },
		]);
		// Thread 30: 1 ask, 3 letters, age 2000
		f.put("30", [
			{ by: "carol", at: NOW - 2000, data: { kind: "ask" }, text: "q" },
			{ by: "dave", at: NOW - 1500, data: { kind: "report" }, text: "r1" },
			{ by: "eve", at: NOW - 1000, data: { kind: "fyi" }, text: "f1" },
		]);
		// Thread 40: 1 ask, 2 letters, age 9000 (same asks as 30, fewer count -> after 30)
		f.put("40", [
			{ by: "frank", at: NOW - 9000, data: { kind: "ask" }, text: "old ask" },
			{ by: "grace", at: NOW - 1000, data: { kind: "fyi" }, text: "f" },
		]);
		// Thread 50: 1 ask, 2 letters, age 4000 (same asks & count as 40, younger -> after 40)
		f.put("50", [
			{ by: "heidi", at: NOW - 4000, data: { kind: "ask" }, text: "younger ask" },
			{ by: "ivan", at: NOW - 1000, data: { kind: "fyi" }, text: "f" },
		]);

		const titles: Record<number, string> = { 20: "Ops", 30: "Engineering", 40: "Design" };
		const res = readMailSummary(f.db, {
			now: NOW,
			limit: 3,
			resolveTitle: (id) => titles[id] ?? null,
		});

		assert.equal(res.totalUnread, 12);
		assert.equal(res.totalMailboxes, 5);
		assert.equal(res.totalAsks, 5);
		assert.equal(res.oldestAt, new Date(NOW - 9000).toISOString());
		assert.equal(res.oldestAgeMs, 9000);
		assert.deepEqual(
			res.mailboxes.map((m) => m.thread),
			[20, 30, 40],
		);
		assert.deepEqual(
			res.mailboxes.map((m) => m.title),
			["Ops", "Engineering", "Design"],
		);

		// Default limit is 12
		for (let i = 100; i < 115; i++) {
			f.put(String(i), [{ by: "bot", at: NOW - 100, data: { kind: "fyi" }, text: "hi" }]);
		}
		const defaultBounded = readMailSummary(f.db, { now: NOW });
		assert.equal(defaultBounded.totalMailboxes, 20);
		assert.equal(defaultBounded.mailboxes.length, 12);
	} finally {
		f.cleanup();
	}
});

test("kind counting handles ask, report, fyi, and missing/unknown kinds", () => {
	const f = makeDb();
	try {
		f.put("7", [
			{ by: "u1", at: NOW - 10_000, data: { kind: "ask" }, text: "need help" },
			{ by: "u2", at: NOW - 8_000, data: { kind: "report" }, text: "done" },
			{ by: "u3", at: NOW - 6_000, data: { kind: "fyi" }, text: "heads up" },
			{ by: "u4", at: NOW - 4_000, data: {}, text: "no kind" },
			{ by: "u5", at: NOW - 2_000, text: "no data object" },
			{ by: "u6", at: NOW - 1_000, data: { kind: "fact" }, text: "other kind" },
		]);
		const res = readMailSummary(f.db, { now: NOW });
		assert.equal(res.totalUnread, 6);
		assert.equal(res.totalMailboxes, 1);
		assert.equal(res.totalAsks, 1);
		assert.deepEqual(res.mailboxes[0], {
			thread: 7,
			title: null,
			count: 6,
			asks: 1,
			reports: 1,
			fyis: 1,
			oldestAgeMs: 10_000,
			senders: ["u1", "u2", "u3", "u4"],
		});
	} finally {
		f.cleanup();
	}
});

test("malformed JSON, non-array payloads, and oversized rows are skipped with note callback without throwing", () => {
	const f = makeDb();
	try {
		f.put("1", "{broken json");
		f.put("2", JSON.stringify({ not: "an array" }));
		f.put("3", JSON.stringify([{ by: "ok", at: NOW - 3000, data: { kind: "ask" }, text: "hello" }]));
		// Oversized row > 262144 bytes
		f.put("4", JSON.stringify([{ by: "big", at: NOW - 5000, data: { kind: "ask" }, text: "x".repeat(MAX_MAIL_ROW_BYTES + 100) }]));

		const notes: string[] = [];
		const res = readMailSummary(f.db, { now: NOW, note: (r) => notes.push(r) });
		assert.equal(res.totalMailboxes, 1);
		assert.equal(res.totalUnread, 1);
		assert.equal(res.totalAsks, 1);
		assert.equal(res.mailboxes[0].thread, 3);
		assert.ok(notes.includes("mail"));
		assert.equal(notes.length, 3, "three invalid/oversized rows each recorded a note");
	} finally {
		f.cleanup();
	}
});

test("allowedThreads strictly isolates counts, mailboxes, oldestAt, and notes", () => {
	const f = makeDb();
	try {
		f.put("2", [{ by: "alice", at: NOW - 2000, data: { kind: "fyi" }, text: "allowed" }]);
		f.put("3", [{ by: "bob", at: NOW - 99_000, data: { kind: "ask" }, text: "unauthorized secret" }]);
		f.put("4", "{broken json in unauthorized thread");

		const notes: string[] = [];
		const res = readMailSummary(f.db, {
			now: NOW,
			allowedThreads: new Set([2]),
			note: (r) => notes.push(r),
		});
		assert.equal(res.totalUnread, 1);
		assert.equal(res.totalMailboxes, 1);
		assert.equal(res.totalAsks, 0);
		assert.equal(res.oldestAgeMs, 2000);
		assert.equal(res.oldestAt, new Date(NOW - 2000).toISOString());
		assert.deepEqual(
			res.mailboxes.map((m) => m.thread),
			[2],
		);
		assert.deepEqual(notes, [], "disallowed malformed thread must not leak notes");

		const emptyScope = readMailSummary(f.db, { now: NOW, allowedThreads: new Set() });
		assert.equal(emptyScope.totalUnread, 0);
		assert.deepEqual(emptyScope.mailboxes, []);
	} finally {
		f.cleanup();
	}
});

test("zero raw body leakage and secret-like sender sanitization", () => {
	const f = makeDb();
	const bodySecret = "TOP_SECRET_LETTER_BODY_987654";
	try {
		f.put("9", [
			{ by: "sk-proj-supersecretkey123", at: NOW - 5000, data: { kind: "ask" }, text: bodySecret },
			{ by: "ghp_1234567890abcdef", at: NOW - 4000, data: { kind: "fyi" }, text: bodySecret },
			{ by: "AKIAIOSFODNN7EXAMPLE", at: NOW - 3000, data: { kind: "fyi" }, text: bodySecret },
			{ by: "Bearer my-jwt-value", at: NOW - 2500, data: { kind: "fyi" }, text: bodySecret },
			{ by: "alice@example.com", at: NOW - 2000, data: { kind: "fyi" }, text: bodySecret },
			{ by: "line1\nline2", at: NOW - 1500, data: { kind: "fyi" }, text: bodySecret },
			{ by: "Engineering", at: NOW - 1400, data: { kind: "report" }, text: bodySecret },
			{ by: "Engineering", at: NOW - 1300, data: { kind: "report" }, text: bodySecret },
			{ data: { from: 42, kind: "fyi" }, at: NOW - 1200, text: bodySecret },
			{ by: "Ops", at: NOW - 1100, data: { kind: "fyi" }, text: bodySecret },
			{ by: "Design", at: NOW - 1000, data: { kind: "fyi" }, text: bodySecret },
			{ by: "ExtraFifthSender", at: NOW - 900, data: { kind: "fyi" }, text: bodySecret },
		]);

		const res = readMailSummary(f.db, {
			now: NOW,
			resolveTitle: () => "my-secret-title",
		});
		const serialized = JSON.stringify(res);
		assert.doesNotMatch(serialized, new RegExp(bodySecret));
		assert.doesNotMatch(serialized, /sk-proj|ghp_|AKIA|Bearer|alice@|line1|my-secret-title/);
		assert.equal(res.mailboxes[0].title, null);
		assert.deepEqual(res.mailboxes[0].senders, ["Engineering", "42", "Ops", "Design"]);
	} finally {
		f.cleanup();
	}
});

test("out-of-range finite numeric timestamps do not throw and yield null or valid fallback", () => {
	const f = makeDb();
	try {
		// Only out-of-range timestamp -> must not throw RangeError in toISOString()
		f.put("11", [{ by: "alice", at: 1e20, data: { kind: "fyi" }, text: "far future" }]);
		const onlyOutOfRange = readMailSummary(f.db, { now: NOW });
		assert.equal(onlyOutOfRange.totalUnread, 1);
		assert.equal(onlyOutOfRange.oldestAt, null);
		assert.equal(onlyOutOfRange.oldestAgeMs, null);
		assert.equal(onlyOutOfRange.mailboxes[0].oldestAgeMs, null);

		// Out-of-range letter.at falls back to valid data.at
		f.put("12", [
			{ by: "bob", at: 1e20, data: { kind: "ask", at: NOW - 3000 }, text: "fallback" },
			{ by: "carol", at: 8.64e15 + 1, data: { kind: "fyi" }, text: "just past max date" },
		]);
		const withFallback = readMailSummary(f.db, { now: NOW });
		assert.equal(withFallback.totalUnread, 3);
		assert.equal(withFallback.oldestAt, new Date(NOW - 3000).toISOString());
		assert.equal(withFallback.oldestAgeMs, 3000);
		assert.equal(withFallback.mailboxes.find((m) => m.thread === 12)?.oldestAgeMs, 3000);
	} finally {
		f.cleanup();
	}
});

test("malformed non-object items in mailbox arrays are not counted and trigger mail note", () => {
	const f = makeDb();
	try {
		f.put("21", [null, 42, "bad", { by: "alice", at: NOW - 2000, data: { kind: "ask" }, text: "valid" }]);
		f.put("22", [null, "bad"]);

		const notes: string[] = [];
		const res = readMailSummary(f.db, { now: NOW, note: (r) => notes.push(r) });
		assert.equal(res.totalMailboxes, 1);
		assert.equal(res.totalUnread, 1);
		assert.equal(res.totalAsks, 1);
		assert.equal(res.oldestAt, new Date(NOW - 2000).toISOString());
		assert.equal(res.oldestAgeMs, 2000);
		assert.deepEqual(res.mailboxes, [
			{
				thread: 21,
				title: null,
				count: 1,
				asks: 1,
				reports: 0,
				fyis: 0,
				oldestAgeMs: 2000,
				senders: ["alice"],
			},
		]);
		assert.deepEqual(notes, ["mail", "mail"]);
	} finally {
		f.cleanup();
	}
});

// Wraps a real DB and records every SQL string prepared and every row stepped (with body bytes).
function recording(db: Db) {
	const sql: string[] = [];
	const rows: Array<{ key: string; bodyBytes: number }> = [];
	const record = (r: unknown) => {
		const row = r as { key?: unknown; body?: unknown };
		if (typeof row?.key === "string") {
			rows.push({ key: row.key, bodyBytes: typeof row.body === "string" ? Buffer.byteLength(row.body) : 0 });
		}
		return r;
	};
	const wrapped = {
		prepare(text: string): StatementSync {
			sql.push(text);
			const stmt = db.prepare(text);
			return new Proxy(stmt, {
				get(target, prop) {
					if (prop === "iterate") {
						return function* (...params: Array<string | number>) {
							for (const r of target.iterate(...params)) yield record(r);
						};
					}
					if (prop === "all") return (...params: Array<string | number>) => target.all(...params).map(record);
					const v: unknown = Reflect.get(target, prop, target);
					return typeof v === "function" ? v.bind(target) : v;
				},
			});
		},
	};
	return { db: wrapped as unknown as Db, sql, rows };
}

test("scoped read authorizes before SQL: 185 x 32 KiB mailboxes, one granted, reads exactly one row", () => {
	const f = makeDb();
	try {
		const body = "x".repeat(32 * 1024);
		for (let i = 1; i <= 185; i++) {
			f.put(String(i), [{ by: "bot", at: NOW - i * 1000, data: { kind: i % 2 ? "ask" : "fyi" }, text: body }]);
		}
		const ro = f.openReadOnly();
		try {
			const rec = recording(ro);
			const res = readMailSummary(rec.db, { now: NOW, allowedThreads: new Set([77]) });
			assert.deepEqual(rec.rows.map((r) => r.key), ["77"], "only the granted row is stepped");
			assert.ok(rec.rows[0].bodyBytes < 40 * 1024);
			assert.ok(rec.sql.some((q) => /key IN \(\?\)/.test(q)), "granted keys are bound into SQL");
			assert.ok(rec.sql.every((q) => !/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|PRAGMA)\b/i.test(q)));
			assert.equal(res.totalMailboxes, 1);
			assert.equal(res.totalUnread, 1);
			assert.deepEqual(res.mailboxes.map((m) => m.thread), [77]);
			assert.equal(res.truncated, false);
			assert.equal(res.partial, false);

			// Empty (or fully non-canonical) grant never touches SQLite at all.
			const none = recording(ro);
			assert.equal(readMailSummary(none.db, { now: NOW, allowedThreads: new Set<number>() }).totalUnread, 0);
			assert.equal(readMailSummary(none.db, { now: NOW, allowedThreads: ["007", "0", -1, 1.5, " 7"] }).totalUnread, 0);
			assert.deepEqual(none.sql, []);

			// Bounded latency: scoped reads stay well below a full 6 MB scan.
			const samples: number[] = [];
			for (let i = 0; i < 60; i++) {
				const t = performance.now();
				readMailSummary(ro, { now: NOW, allowedThreads: new Set([77]) });
				samples.push(performance.now() - t);
			}
			samples.sort((a, b) => a - b);
			const p50 = samples[Math.floor(samples.length / 2)];
			assert.ok(p50 < 2, `scoped p50 ${p50.toFixed(3)}ms`);
		} finally {
			ro.close();
		}
	} finally {
		f.cleanup();
	}
});

test("mailbox keys and grants are canonical positive base-10 integers only", () => {
	for (const ok of ["7", "1", "9007199254740991"]) assert.equal(canonicalThreadId(ok), Number(ok));
	for (const bad of ["007", "+7", "0", "-1", "-5", "7 ", " 7", "7.0", "1e3", "0x7", "", "9007199254740993"]) {
		assert.equal(canonicalThreadId(bad), null, JSON.stringify(bad));
	}
	for (const bad of [0, -5, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) assert.equal(canonicalThreadId(bad), null);

	const f = makeDb();
	try {
		f.put("7", [{ by: "real", at: NOW - 1000, data: { kind: "fyi" }, text: "canonical" }]);
		for (const alias of ["007", "+7", "0", "-5", "7 ", " 7"]) {
			f.put(alias, [{ by: "alias", at: NOW - 99_000, data: { kind: "ask" }, text: "alias" }]);
		}

		// Unscoped: aliases are skipped (noted), never merged into thread 7.
		const notes: string[] = [];
		const all = readMailSummary(f.db, { now: NOW, note: (r) => notes.push(r) });
		assert.deepEqual(all.mailboxes.map((m) => [m.thread, m.count, m.senders]), [[7, 1, ["real"]]]);
		assert.equal(all.totalAsks, 0);
		assert.equal(notes.length, 6);
		assert.equal(all.partial, true);
		assert.equal(all.truncated, false);

		// Scoped to 7: only the exact "7" row, no alias bodies, no notes.
		const rec = recording(f.db);
		const scopedNotes: string[] = [];
		const scoped = readMailSummary(rec.db, { now: NOW, allowedThreads: [7], note: (r) => scopedNotes.push(r) });
		assert.deepEqual(rec.rows.map((r) => r.key), ["7"]);
		assert.equal(scoped.totalUnread, 1);
		assert.equal(scoped.oldestAgeMs, 1000);
		assert.deepEqual(scopedNotes, []);
		assert.equal(scoped.partial, false);

		// Non-canonical grants never alias to 7.
		for (const grant of ["007", "+7", "7 ", " 7", "0", "-5"]) {
			const r = readMailSummary(f.db, { now: NOW, allowedThreads: [grant] });
			assert.equal(r.totalUnread, 0, `grant ${JSON.stringify(grant)}`);
		}
		assert.equal(readMailSummary(f.db, { now: NOW, allowedThreads: ["7"] }).totalUnread, 1);
	} finally {
		f.cleanup();
	}
});

test("scoped summaries never leak ungranted sender ids, labels, or titles", () => {
	const f = makeDb();
	try {
		f.put("2", [
			{ data: { from: 3, kind: "ask" }, at: NOW - 5000, text: "from ungranted" },
			{ by: "3", data: { kind: "fyi" }, at: NOW - 4000, text: "string id ungranted" },
			{ by: "UngrantedRoom", data: { kind: "fyi" }, at: NOW - 3000, text: "label" },
			{ data: { from: 2, kind: "report" }, at: NOW - 2000, text: "self" },
			{ by: "MCP app leaky / ask", data: { kind: "ask" }, at: NOW - 1000, text: "mcp label" },
		]);
		f.put("3", [{ by: "x", data: { kind: "ask" }, at: NOW - 500, text: "ungranted box" }]);
		const titles: Record<number, string> = { 2: "Granted Room", 3: "Ungranted Title" };
		const asked: number[] = [];
		const resolveTitle = (id: number) => {
			asked.push(id);
			return titles[id] ?? null;
		};

		const scoped = readMailSummary(f.db, { now: NOW, allowedThreads: [2], resolveTitle });
		const json = JSON.stringify(scoped);
		assert.deepEqual(scoped.mailboxes, [
			{ thread: 2, title: "Granted Room", count: 5, asks: 2, reports: 1, fyis: 2, oldestAgeMs: 5000, senders: ["2"] },
		]);
		assert.doesNotMatch(json, /Ungranted|leaky|"3"|"thread":3/);
		assert.deepEqual(asked, [2], "titles are only resolved for granted threads");

		// Granting 3 as well exposes it as a sender id, still never labels.
		const both = readMailSummary(f.db, { now: NOW, allowedThreads: [2, 3], resolveTitle });
		assert.deepEqual(both.mailboxes.find((m) => m.thread === 2)?.senders, ["3", "2"]);

		// Unscoped callers keep the full sanitized sender labels.
		const all = readMailSummary(f.db, { now: NOW });
		assert.deepEqual(all.mailboxes.find((m) => m.thread === 2)?.senders, ["3", "UngrantedRoom", "2", "MCP app leaky / ask"]);
	} finally {
		f.cleanup();
	}
});

test("cumulative byte budget stops the scan cleanly and reports truncated/partial", () => {
	const f = makeDb();
	try {
		const body = "y".repeat(10_000);
		for (let i = 1; i <= 40; i++) {
			f.put(String(i), [{ by: "bot", at: NOW - i, data: { kind: "fyi" }, text: body }]);
		}
		const rowBytes = Buffer.byteLength(JSON.stringify([{ by: "bot", at: NOW - 1, data: { kind: "fyi" }, text: body }]));

		const rec = recording(f.db);
		const notes: string[] = [];
		const budget = rowBytes * 5 + 10;
		const res = readMailSummary(rec.db, { now: NOW, maxTotalBytes: budget, limit: 50, note: (r) => notes.push(r) });
		const readBodies = rec.rows.reduce((n, r) => n + r.bodyBytes, 0);
		assert.equal(res.totalMailboxes, 5);
		assert.equal(res.totalUnread, 5);
		assert.equal(res.truncated, true);
		assert.equal(res.partial, true);
		assert.deepEqual(notes, ["mail"]);
		assert.ok(rec.rows.length <= 6, `stepped ${rec.rows.length} rows, stopped at budget`);
		assert.ok(readBodies - rec.rows[rec.rows.length - 1].bodyBytes <= budget, "parsed bytes stay within budget");

		// Scoped reads share the same cumulative budget.
		const scoped = readMailSummary(f.db, { now: NOW, maxTotalBytes: rowBytes * 2, allowedThreads: [1, 2, 3, 4] });
		assert.equal(scoped.totalMailboxes, 2);
		assert.equal(scoped.truncated, true);

		// Callers cannot raise the budget past the hard ceiling; within it nothing is truncated.
		const full = readMailSummary(f.db, { now: NOW, maxTotalBytes: MAX_MAIL_TOTAL_BYTES * 10 });
		assert.equal(full.totalMailboxes, 40);
		assert.equal(full.truncated, false);
		assert.equal(full.partial, false);

		// The default ceiling bounds a huge store: 185 x 32 KiB = ~6 MB is truncated under 1 MiB.
		const big = "z".repeat(32 * 1024);
		for (let i = 100; i < 285; i++) f.put(String(i), [{ by: "bot", at: NOW - i, data: { kind: "fyi" }, text: big }]);
		const bounded = readMailSummary(f.db, { now: NOW });
		assert.equal(bounded.truncated, true);
		assert.ok(bounded.totalMailboxes < 40 + 185);
	} finally {
		f.cleanup();
	}
});
