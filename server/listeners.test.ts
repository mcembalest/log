import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { classifyPressure, pressureDeferral, type HostStats } from "./custodian.ts";
import { dailySource, listenerRequestId, openListenerStore, startListeners, type ListenerDeliverMeta, type ListenerSource } from "./listeners.ts";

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

describe("startListeners durable pending-intent handoff", () => {
	const makeSource = (batches: Array<{ ids: string[]; cursor: string }>): ListenerSource => {
		let idx = 0;
		return {
			describe: () => "synthetic",
			checkParams: (p) => p,
			start: async () => "c0",
			poll: async (_p, cursor) => batches[idx++] ?? { ids: [], cursor },
			event: async (id) => ({ id, from: "mesh", subject: `req ${id}`, snippet: `body ${id}`, date: "2026-12-26" }),
			body: async (id) => `payload:${id}`,
			note: (l, ev, body) => `[event · listener ${l.name}] ${ev.id}: ${body ?? ""}`,
			latest: async () => [],
		};
	};

	const withStore = async (fn: (dbPath: string, home: string) => Promise<void>) => {
		const home = mkdtempSync(join(tmpdir(), "log-listener-durable-"));
		const dbPath = join(home, "log.sqlite");
		try {
			await fn(dbPath, home);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	};

	it("(1) restart before submission delivers exactly one durable local handoff even after cursor advances", async () => {
		await withStore(async (dbPath, home) => {
			let t = 1_700_000_000_000;
			const store1 = openListenerStore(dbPath, { home });
			const lid = store1.add({ thread: 328368, name: "mesh-q", source: "synth", params: {}, action: "note", every: 3_600_000, cap: 20 }, t);
			store1.setCursor(lid, "c0");

			// Simulate crash right after staging intent + advancing cursor, before deliver() ever runs.
			const expectedKey = listenerRequestId(lid, 328368, "evt-1");
			store1.stage(lid, "evt-1", t, "[event · listener mesh-q] evt-1: payload:evt-1", expectedKey, "c1");
			store1.setLastRun(lid, t);
			assert.equal(store1.get(lid)?.cursor, "c1");
			assert.equal(store1.pending(lid).length, 1);
			store1.close();

			// Restart with fresh store + scheduler only 5s later (well before every=1h) and empty source poll.
			t += 5_000;
			const store2 = openListenerStore(dbPath, { home });
			const delivered: Array<{ thread: number; text: string; meta?: ListenerDeliverMeta }> = [];
			const sched = startListeners({
				store: store2,
				sources: { synth: makeSource([{ ids: [], cursor: "c1" }]) },
				deliver: async (thread, text, meta) => {
					delivered.push({ thread, text, meta });
					return { status: "placed" };
				},
				now: () => t,
				log: () => {},
				timer: false,
			});
			await sched.tick();
			assert.equal(delivered.length, 1);
			assert.equal(delivered[0].thread, 328368);
			assert.equal(delivered[0].meta?.requestId, expectedKey);
			assert.equal(store2.pending(lid).length, 0);
			assert.equal(store2.stats(lid).fired, 1);

			// Subsequent tick produces zero extra turns.
			t += 3_600_000;
			await sched.tick();
			assert.equal(delivered.length, 1);
			store2.close();
		});
	});

	it("(2) restart after submission but before ack replays the same requestId for one idempotent local handoff", async () => {
		await withStore(async (dbPath, home) => {
			let t = 1_700_000_000_000;
			// Simulates pi-durable's requestId-deduped submission table surviving across process restart.
			const committedByReqId = new Map<string, { thread: number; text: string }>();
			let committedTurns = 0;
			const submitIdempotent = (thread: number, text: string, meta?: ListenerDeliverMeta) => {
				const key = meta?.requestId ?? `${thread}:${text}`;
				if (!committedByReqId.has(key)) {
					committedByReqId.set(key, { thread, text });
					committedTurns++;
				}
				return { id: key, status: "placed" };
			};

			// First run: stages intent, submits into pi-durable, then crashes before confirm() runs.
			const store1 = openListenerStore(dbPath, { home });
			const lid = store1.add({ thread: 328368, name: "mesh-q", source: "synth", params: {}, action: "note", every: 3_600_000, cap: 20 }, t);
			store1.setCursor(lid, "c0");
			const sched1 = startListeners({
				store: store1,
				sources: { synth: makeSource([{ ids: ["evt-2"], cursor: "c2" }]) },
				deliver: async (thread, text, meta) => {
					submitIdempotent(thread, text, meta);
					// Simulate crash after submission, before store.confirm() runs: throw pending-like abort or leave unconfirmed.
					const crash = new Error("process terminated before ack") as Error & { pending?: boolean };
					crash.pending = true;
					throw crash;
				},
				now: () => t,
				log: () => {},
				timer: false,
			});
			await sched1.tick();
			assert.equal(committedTurns, 1);
			assert.equal(store1.pending(lid).length, 1);
			assert.equal(store1.stats(lid).fired, 0);
			store1.close();

			// Restart: replays the exact same requestId, hits dedupe -> still 1 committed turn, now acked.
			t += 5_000;
			const store2 = openListenerStore(dbPath, { home });
			const replayedKeys: string[] = [];
			const sched2 = startListeners({
				store: store2,
				sources: { synth: makeSource([{ ids: [], cursor: "c2" }]) },
				deliver: async (thread, text, meta) => {
					if (meta?.requestId) replayedKeys.push(meta.requestId);
					return submitIdempotent(thread, text, meta);
				},
				now: () => t,
				log: () => {},
				timer: false,
			});
			await sched2.tick();
			assert.deepEqual(replayedKeys, [listenerRequestId(lid, 328368, "evt-2")]);
			assert.equal(committedTurns, 1);
			assert.equal(store2.pending(lid).length, 0);
			assert.equal(store2.stats(lid).fired, 1);
			store2.close();
		});
	});

	it("(3) empty polls produce zero turns and zero staged intents", async () => {
		await withStore(async (dbPath, home) => {
			let t = 1_700_000_000_000;
			const store = openListenerStore(dbPath, { home });
			const lid = store.add({ thread: 328368, name: "mesh-q", source: "synth", params: {}, action: "note", every: 60_000, cap: 20 }, t);
			store.setCursor(lid, "c0");
			let deliveries = 0;
			const sched = startListeners({
				store,
				sources: { synth: makeSource([{ ids: [], cursor: "c0" }, { ids: [], cursor: "c1" }]) },
				deliver: async () => {
					deliveries++;
				},
				now: () => t,
				log: () => {},
				timer: false,
			});
			await sched.tick();
			t += 60_000;
			await sched.tick();
			assert.equal(deliveries, 0);
			assert.equal(store.stats(lid).seen, 0);
			assert.equal(store.pending(lid).length, 0);
			assert.equal(store.get(lid)?.cursor, "c1");
			store.close();
		});
	});

	it("(4) unsupported provider wakes stay durably pending for scheduled reader rather than faking once-only delivery", async () => {
		await withStore(async (dbPath, home) => {
			let t = 1_700_000_000_000;
			const store = openListenerStore(dbPath, { home });
			const lid = store.add({ thread: 328368, name: "mesh-q", source: "synth", params: {}, action: "note", every: 60_000, cap: 20 }, t);
			store.setCursor(lid, "c0");
			let wakeSupported = false;
			let confirmedTurns = 0;
			const sched = startListeners({
				store,
				sources: { synth: makeSource([{ ids: ["evt-unsupported"], cursor: "c1" }]) },
				deliver: async () => {
					if (!wakeSupported) return { status: "pending" };
					confirmedTurns++;
					return { status: "delivered" };
				},
				now: () => t,
				log: () => {},
				timer: false,
			});

			// Poll receives evt-unsupported; provider wake is unsupported -> stays pending (matched=2), NOT fired (matched=1) or failed (-1).
			await sched.tick();
			assert.equal(confirmedTurns, 0);
			assert.equal(store.pending(lid).length, 1);
			assert.equal(store.pending(lid)[0].event_id, "evt-unsupported");
			assert.equal(store.pending(lid)[0].request_id, listenerRequestId(lid, 328368, "evt-unsupported"));
			assert.equal(store.stats(lid).fired, 0);
			assert.equal(store.stats(lid).pending, 1);
			assert.equal(store.stats(lid).failed, 0);

			// Pending intents are never pruned by age before the scheduled reader picks them up.
			store.prune(t + 60 * 86_400_000);
			assert.equal(store.pending(lid).length, 1);

			// Once the scheduled reader / delivery path accepts it, it transitions cleanly to confirmed once.
			wakeSupported = true;
			t += 60_000;
			await sched.tick();
			assert.equal(confirmedTurns, 1);
			assert.equal(store.pending(lid).length, 0);
			assert.equal(store.stats(lid).fired, 1);
			assert.equal(store.stats(lid).pending, 0);
			store.close();
		});
	});
});

describe("startListeners backpressure", () => {
	const countingSource = (polls: string[], name: string): ListenerSource => ({
		describe: () => name,
		checkParams: (p) => p,
		start: async () => "c0",
		poll: async (_p, cursor) => {
			polls.push(name);
			return { ids: [`${name}-${polls.length}`], cursor: `${cursor}+` };
		},
		event: async (id) => ({ id, from: name, subject: id, snippet: "", date: "2026-12-30" }),
		body: async () => "",
		note: (l, ev) => `[event · listener ${l.name}] ${ev.id}`,
		latest: async () => [],
	});

	it("defers due daily rounds under shedding pressure without touching cursor, last_run or paused, and runs them once pressure drops", async () => {
		const home = mkdtempSync(join(tmpdir(), "log-listener-pressure-"));
		try {
			const t = 1_700_000_000_000;
			const store = openListenerStore(join(home, "log.sqlite"), { home });
			const daily = store.add({ thread: 1, name: "daily-round", source: "daily", params: {}, action: "note", every: 60_000, cap: 20 }, t);
			const sw = store.add({ thread: 2, name: "sw", source: "software", params: {}, action: "note", every: 60_000, cap: 20 }, t);
			store.setCursor(daily, "d0");
			store.setCursor(sw, "s0");
			const polls: string[] = [];
			const delivered: string[] = [];
			const logs: string[] = [];
			let reason: string | undefined = "host shedding: load/core 2.00 (shedding at 1.5)";
			const asked: string[] = [];
			const sched = startListeners({
				store,
				sources: { daily: countingSource(polls, "daily"), software: countingSource(polls, "software") },
				deliver: async (_thread, text) => { delivered.push(text); return { status: "placed" }; },
				shouldDefer: (source) => { asked.push(source); return reason; },
				now: () => t,
				log: (s) => logs.push(s),
				timer: false,
			});
			await sched.tick();
			await sched.tick();
			assert.deepEqual(polls, ["software"], "only the non-daily listener ran");
			assert.ok(asked.every((s) => s === "daily"));
			const held = store.get(daily)!;
			assert.equal(held.cursor, "d0");
			assert.equal(held.last_run, null);
			assert.equal(held.paused, 0);
			assert.equal(logs.filter((s) => s.includes("deferred")).length, 1, "logged once per stretch");

			reason = undefined;
			await sched.tick();
			assert.deepEqual(polls, ["software", "daily"]);
			assert.equal(store.get(daily)!.cursor, "d0+");
			assert.equal(store.get(daily)!.last_run, t);
			assert.ok(delivered.some((s) => s.includes("daily-1") || s.includes("daily-2")));
			store.close();
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	it("runs daily rounds normally under nominal pressure through the custodian's pressureDeferral", async () => {
		const home = mkdtempSync(join(tmpdir(), "log-listener-nominal-"));
		try {
			const t = 1_700_000_000_000;
			const store = openListenerStore(join(home, "log.sqlite"), { home });
			const daily = store.add({ thread: 1, name: "daily-round", source: "daily", params: {}, action: "note", every: 60_000, cap: 20 }, t);
			store.setCursor(daily, "d0");
			const polls: string[] = [];
			const calm: HostStats = { cpus: 8, load1: 1, load5: 1, load15: 1, loadPerCore: 0.125, freeMemBytes: 1, totalMemBytes: 2, diskFreeBytes: 500, diskTotalBytes: 1000 };
			assert.equal(classifyPressure(calm), "nominal");
			const sched = startListeners({
				store,
				sources: { daily: countingSource(polls, "daily") },
				deliver: async () => ({ status: "placed" }),
				shouldDefer: pressureDeferral({ now: () => t, sample: () => ({ host: calm, pressure: classifyPressure(calm) }) }),
				now: () => t,
				log: () => {},
				timer: false,
			});
			await sched.tick();
			assert.deepEqual(polls, ["daily"]);
			assert.equal(store.get(daily)!.cursor, "d0+");
			store.close();
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});
