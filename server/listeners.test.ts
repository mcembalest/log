import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { dailySource } from "./listeners.ts";

const makeDb = () => {
	const db = new DatabaseSync(":memory:");
	db.exec(`
		CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL, record TEXT NOT NULL);
		CREATE TABLE documents (id INTEGER PRIMARY KEY, kind TEXT NOT NULL);
		CREATE TABLE document_revisions (document_id INTEGER NOT NULL, seq INTEGER NOT NULL, content TEXT NOT NULL);
	`);
	return db;
};

const localMs = (y: number, mo: number, d: number, h: number, m: number) => new Date(y, mo - 1, d, h, m, 0, 0).getTime();

describe("dailySource", () => {
	it("skips idle daily-round when nothing is new, no mail waits, and no open todo is owned", async () => {
		const db = makeDb();
		let t = localMs(2026, 12, 23, 7, 0);
		const src = dailySource({ db, now: () => t, mailboxOf: () => [] });
		const l = { id: 23, thread: 20545, name: "daily-round", params: { at: "07:39", label: "∂team" } };
		const cur0 = await src.start(l.params, l);

		t = localMs(2026, 12, 23, 7, 40);
		const r1 = await src.poll(l.params, cur0, l);
		assert.deepEqual(r1.ids, []);
		assert.equal(JSON.parse(r1.cursor).day, "2026-12-23");
	});

	it("wakes custom non-daily-round reminder even when idle, and formats a reminder note", async () => {
		const db = makeDb();
		let t = localMs(2026, 12, 18, 8, 40);
		const src = dailySource({ db, now: () => t, mailboxOf: () => [] });
		const l = {
			id: 50,
			thread: 20545,
			name: "e3-results",
			params: { at: "10:30", label: "E3 ladder runs should be done: write results into ∂team, then remove this listener" },
		};
		const cur0 = await src.start(l.params, l);
		assert.equal(JSON.parse(cur0).day, null); // 10:30 is still ahead today

		t = localMs(2026, 12, 18, 10, 29);
		assert.deepEqual((await src.poll(l.params, cur0, l)).ids, []);

		t = localMs(2026, 12, 18, 10, 31);
		const r1 = await src.poll(l.params, cur0, l);
		assert.deepEqual(r1.ids, ["daily-50-2026-12-18"]);
		const ev = await src.event(r1.ids[0]);
		assert.ok(ev);
		const note = src.note(l, ev);
		assert.match(note, /^\[event · reminder e3-results\] E3 ladder runs should be done/);
		assert.match(note, /Listener #50, daily at 10:30/);
		assert.match(note, /op: "remove", id: 50/);

		// Does not refire the same day
		t = localMs(2026, 12, 18, 11, 0);
		assert.deepEqual((await src.poll(l.params, r1.cursor, l)).ids, []);
	});

	it("does not fire immediately when a daily listener is added after today's `at` time", async () => {
		const db = makeDb();
		let t = localMs(2026, 12, 18, 14, 0);
		const src = dailySource({ db, now: () => t, mailboxOf: () => [] });
		const l = { id: 99, thread: 118269, name: "rags-arrival", params: { at: "09:00", label: "check package" } };
		const cur0 = await src.start(l.params, l);
		assert.equal(JSON.parse(cur0).day, "2026-12-18");

		t = localMs(2026, 12, 18, 14, 1);
		assert.deepEqual((await src.poll(l.params, cur0, l)).ids, []);

		t = localMs(2026, 12, 19, 9, 1);
		const r2 = await src.poll(l.params, cur0, l);
		assert.deepEqual(r2.ids, ["daily-99-2026-12-19"]);
	});

	it("does not let a custom reminder event trigger a spurious daily-round on an idle thread", async () => {
		const db = makeDb();
		let t = localMs(2026, 12, 18, 8, 0);
		const src = dailySource({ db, now: () => t, mailboxOf: () => [] });
		const round = { id: 23, thread: 20545, name: "daily-round", params: { at: "07:39", label: "∂team" } };
		const cur0 = await src.start(round.params, round);

		// Reminder fired at 10:30
		db.prepare("INSERT INTO entries (conversation_id, record) VALUES (?, ?)").run(
			20545,
			JSON.stringify({ kind: "log.event", data: { text: "[event · reminder e3-results] check runs" } }),
		);

		t = localMs(2026, 12, 19, 7, 40);
		const r = await src.poll(round.params, cur0, round);
		assert.deepEqual(r.ids, []);
	});

	it("wakes daily-round when mail waits, a new non-daily entry arrived, or an open todo is owned", async () => {
		const db = makeDb();
		let t = localMs(2026, 12, 18, 7, 0);
		const src = dailySource({ db, now: () => t, mailboxOf: () => [{ text: "hi" }] });
		const round = { id: 23, thread: 20545, name: "daily-round", params: { at: "07:39", label: "∂team" } };
		const cur0 = await src.start(round.params, round);

		t = localMs(2026, 12, 18, 7, 40);
		const r = await src.poll(round.params, cur0, round);
		assert.deepEqual(r.ids, ["daily-23-2026-12-18"]);
		const ev = await src.event(r.ids[0]);
		assert.ok(ev);
		const note = src.note(round, ev);
		assert.match(note, /^\[event · daily round\] ∂team:/);
	});
});
