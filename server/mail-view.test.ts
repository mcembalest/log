import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { MAX_MAIL_ROW_BYTES, readMailSummary } from "./mail-view.ts";

const NOW = 2_000_000_000_000;

function makeDb() {
	const dir = mkdtempSync(join(tmpdir(), "mail-view-"));
	const path = join(dir, "log.sqlite");
	const db = new DatabaseSync(path);
	db.exec(`CREATE TABLE log_state (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER, PRIMARY KEY (store, key))`);
	const put = (key: string, value: unknown, store = "mail") => {
		db.prepare("INSERT OR REPLACE INTO log_state (store, key, value, at) VALUES (?, ?, ?, ?)").run(
			store,
			key,
			typeof value === "string" ? value : JSON.stringify(value),
			NOW,
		);
	};
	const openReadOnly = () => new DatabaseSync(path, { readOnly: true });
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
	const bareInit = new DatabaseSync(barePath);
	bareInit.exec("CREATE TABLE dummy (id INTEGER PRIMARY KEY)");
	bareInit.close();
	const bareRo = new DatabaseSync(barePath, { readOnly: true });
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
