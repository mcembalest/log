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
	return { db, path, put, openReadOnly, cleanup };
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

// Wraps a real DB and records every SQL string prepared and EVERY row SQLite returns through
// get(), all() or iterate(), with the bytes of any body/value column it carried.
function recording(db: Db, hooks: { beforeGet?: (sql: string, params: Array<string | number>) => void } = {}) {
	const sql: string[] = [];
	const rows: Array<{ key: string; hasBody: boolean; bodyBytes: number }> = [];
	const record = <T,>(r: T): T => {
		if (r && typeof r === "object") {
			const row = r as Record<string, unknown>;
			if (!("key" in row) && !("body" in row) && !("value" in row)) return r; // schema probes
			let bodyBytes = 0;
			for (const col of ["body", "value"]) {
				const v = row[col];
				if (typeof v === "string") bodyBytes += Buffer.byteLength(v);
			}
			rows.push({ key: String(row.key ?? ""), hasBody: "body" in row || "value" in row, bodyBytes });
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
					if (prop === "get") {
						return (...params: Array<string | number>) => {
							hooks.beforeGet?.(text, params);
							return record(target.get(...params));
						};
					}
					const v: unknown = Reflect.get(target, prop, target);
					return typeof v === "function" ? v.bind(target) : v;
				},
			});
		},
	};
	const fetched = () => rows.filter((r) => r.hasBody);
	const readBodies = () => rows.reduce((n, r) => n + r.bodyBytes, 0);
	return { db: wrapped as unknown as Db, sql, rows, fetched, readBodies };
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
			assert.deepEqual(rec.rows.map((r) => r.key), ["77", "77"], "only the granted row: metadata, then body");
			assert.deepEqual(rec.fetched().map((r) => r.key), ["77"]);
			assert.ok(rec.readBodies() < 40 * 1024);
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
		assert.deepEqual(rec.fetched().map((r) => r.key), ["7"]);
		assert.ok(rec.rows.every((r) => r.key === "7"));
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
		assert.equal(res.totalMailboxes, 5);
		assert.equal(res.totalUnread, 5);
		assert.equal(res.truncated, true);
		assert.equal(res.partial, true);
		assert.deepEqual(notes, ["mail"]);
		assert.equal(rec.fetched().length, 5, "the 6th body is never fetched");
		assert.ok(rec.readBodies() <= budget, `read ${rec.readBodies()} body bytes, budget ${budget}`);
		assert.equal(rec.readBodies(), rowBytes * 5);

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

// 262,144-byte mailbox JSON (exactly MAX_MAIL_ROW_BYTES).
function rowOfExactly(bytes: number, tag: string): string {
	const shell = JSON.stringify([{ by: tag, at: NOW - 1000, data: { kind: "fyi" }, text: "" }]);
	const v = JSON.stringify([{ by: tag, at: NOW - 1000, data: { kind: "fyi" }, text: "q".repeat(bytes - Buffer.byteLength(shell)) }]);
	assert.equal(Buffer.byteLength(v), bytes);
	return v;
}

test("budget regression (a): maxTotalBytes 0 or negative fetches zero body bytes", () => {
	const f = makeDb();
	try {
		f.put("1", rowOfExactly(MAX_MAIL_ROW_BYTES, "a"));
		f.put("2", rowOfExactly(MAX_MAIL_ROW_BYTES, "b"));
		for (const maxTotalBytes of [0, -1, -1e12, 0.5]) {
			for (const allowedThreads of [null, [1, 2]]) {
				const rec = recording(f.db);
				const res = readMailSummary(rec.db, { now: NOW, maxTotalBytes, allowedThreads });
				assert.equal(rec.readBodies(), 0, `maxTotalBytes ${maxTotalBytes}`);
				assert.equal(rec.fetched().length, 0);
				assert.equal(res.totalMailboxes, 0);
				assert.equal(res.truncated, true);
				assert.equal(res.partial, true);
			}
		}
	} finally {
		f.cleanup();
	}
});

test("budget regression (b): 1 MiB over five granted 256 KiB rows fetches exactly four", () => {
	const f = makeDb();
	try {
		for (let i = 1; i <= 5; i++) f.put(String(i), rowOfExactly(MAX_MAIL_ROW_BYTES, `s${i}`));
		for (const allowedThreads of [[1, 2, 3, 4, 5], null]) {
			const rec = recording(f.db);
			const res = readMailSummary(rec.db, { now: NOW, maxTotalBytes: 1_048_576, allowedThreads });
			assert.ok(rec.readBodies() <= 1_048_576, `read ${rec.readBodies()}`);
			assert.equal(rec.readBodies(), 4 * MAX_MAIL_ROW_BYTES);
			assert.deepEqual(rec.fetched().map((r) => r.key), ["1", "2", "3", "4"], "0 body bytes for the 5th");
			assert.equal(res.totalMailboxes, 4);
			assert.equal(res.truncated, true);
			assert.equal(res.partial, true);
		}
	} finally {
		f.cleanup();
	}
});

test("budget regression (c): owner read never fetches bodies of non-canonical or oversized keys", () => {
	const f = makeDb();
	try {
		const malformed = ["007", "+7", "0", "-1", "7 ", " 8", "abc", "9007199254740993"];
		malformed.forEach((key, i) => {
			f.put(key, i % 2 ? rowOfExactly(MAX_MAIL_ROW_BYTES, "m") : "w".repeat(MAX_MAIL_ROW_BYTES + 4096 * (i + 1)));
		});
		f.put("12", rowOfExactly(MAX_MAIL_ROW_BYTES + 1, "big")); // canonical but over the row cap
		const small = JSON.stringify([{ by: "ok", at: NOW - 500, data: { kind: "ask" }, text: "hi" }]);
		f.put("5", small);

		const rec = recording(f.db);
		const notes: string[] = [];
		const res = readMailSummary(rec.db, { now: NOW, note: (r) => notes.push(r) });
		assert.deepEqual(rec.fetched().map((r) => r.key), ["5"]);
		assert.equal(rec.readBodies(), Buffer.byteLength(small));
		assert.deepEqual(res.mailboxes.map((m) => m.thread), [5]);
		assert.equal(res.partial, true);
		assert.equal(res.truncated, false);
		assert.equal(notes.length, malformed.length + 1);
	} finally {
		f.cleanup();
	}
});

test("budget regression (d): non-finite maxTotalBytes or limit throws RangeError before any SQL", () => {
	const f = makeDb();
	try {
		f.put("1", rowOfExactly(MAX_MAIL_ROW_BYTES, "a"));
		for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
			for (const opts of [{ maxTotalBytes: bad }, { limit: bad }, { maxTotalBytes: bad, allowedThreads: [1] }, { maxTotalBytes: bad, allowedThreads: [] }]) {
				const rec = recording(f.db);
				assert.throws(() => readMailSummary(rec.db, { now: NOW, ...opts }), RangeError);
				assert.deepEqual(rec.sql, []);
				assert.equal(rec.rows.length, 0);
				assert.equal(rec.readBodies(), 0);
			}
		}
		// Finite values above the ceiling are clamped, not rejected.
		assert.equal(readMailSummary(f.db, { now: NOW, maxTotalBytes: 1e15, limit: 1e9 }).totalMailboxes, 1);
	} finally {
		f.cleanup();
	}
});

test("budget regression (e): a row growing past the remaining budget between phases is withheld by SQL", () => {
	const f = makeDb();
	try {
		const small = JSON.stringify([{ by: "ok", at: NOW - 500, data: { kind: "ask" }, text: "hi" }]);
		f.put("1", small);
		f.put("2", small);
		f.put("3", small);
		const budget = Buffer.byteLength(small) * 3 + 100;

		for (const readOnly of [true, false]) {
			f.put("2", small);
			const reader = readOnly ? f.openReadOnly() : new Db(f.path);
			try {
				let grown = false;
				const rec = recording(reader, {
					beforeGet: (sql, params) => {
						// Grow thread 2 after its metadata passed the budget check, before its body fetch.
						if (!grown && /key = \?/.test(sql) && params[1] === "2") {
							grown = true;
							f.put("2", rowOfExactly(8_192, "grown"));
						}
					},
				});
				const res = readMailSummary(rec.db, { now: NOW, maxTotalBytes: budget, allowedThreads: readOnly ? [1, 2, 3] : null });
				assert.equal(grown, true);
				assert.deepEqual(rec.fetched().map((r) => [r.key, r.bodyBytes]), [
					["1", Buffer.byteLength(small)],
					["2", 0],
				]);
				assert.ok(rec.readBodies() <= budget);
				assert.equal(res.truncated, true);
				assert.equal(res.partial, true);
				assert.deepEqual(res.mailboxes.map((m) => m.thread), [1]);
			} finally {
				reader.close();
			}
		}
	} finally {
		f.cleanup();
	}
});

test("unscoped metadata pagination visits every row across page boundaries exactly once", () => {
	const f = makeDb();
	try {
		const letter = JSON.stringify([{ by: "bot", at: NOW - 10, data: { kind: "fyi" }, text: "." }]);
		f.db.exec("BEGIN");
		for (let i = 1; i <= 1_234; i++) f.put(String(i), letter);
		f.put("", letter); // empty key sorts first and must not stall the keyset cursor
		f.db.exec("COMMIT");
		const rec = recording(f.db);
		const res = readMailSummary(rec.db, { now: NOW });
		assert.equal(res.totalMailboxes, 1_234);
		assert.equal(res.totalUnread, 1_234);
		assert.equal(res.truncated, false);
		assert.equal(res.partial, true, "the empty key is skipped as non-canonical");
		const fetchedKeys = rec.fetched().map((r) => r.key);
		assert.equal(new Set(fetchedKeys).size, 1_234);
		assert.equal(fetchedKeys.length, 1_234);
	} finally {
		f.cleanup();
	}
});
