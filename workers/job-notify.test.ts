import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "../server/blackboard.ts";
import { noticeJob, parseNotify, planJobNotice, type JobNoticeJob } from "./job-notify.ts";

type Took = { conversationId: number; result: string };
const job = (o: Partial<JobNoticeJob> = {}): JobNoticeJob => ({ id: "run-1", name: "w", outcome: "DONE", result: "ok", end: 1000, from: "7", todo: "t1", ...o });
const rig = (t: { after: (fn: () => void) => void }, o: { took?: Took[]; quiet?: boolean; wake?: () => unknown; signalFails?: boolean } = {}) => {
	const home = mkdtempSync(join(tmpdir(), "job-notify-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const calls = { signals: 0, wakes: [] as string[] };
	const state = { ...o };
	const deps = {
		home,
		quiet: o.quiet ?? false,
		deliverJob: async () => {
			calls.signals++;
			if (state.signalFails) throw new Error("busy");
			return { results: state.took ?? [] };
		},
		wake: async (_t: string, id: string) => {
			const r = state.wake?.();
			if (r !== false) calls.wakes.push(id);
			return r;
		},
	};
	return { calls, state, deps, rows: () => query({ topic: "job" }, home) };
};
const OWNER: Took = { conversationId: 7, result: "delivered" };

test("parseNotify accepts the three intents and rejects the rest", () => {
	assert.equal(parseNotify(undefined), undefined);
	assert.equal(parseNotify("passive"), "passive");
	assert.throws(() => parseNotify("mute"));
});

test("without a notify a job wakes its owner, with a requestId a retry repeats", async (t) => {
	const r = rig(t);
	assert.equal(await noticeJob(job(), r.deps), "wake");
	await noticeJob(job(), r.deps);
	assert.deepEqual(r.calls.wakes, ["job:run-1:1000", "job:run-1:1000"]); // pi-durable keeps one of equal requestIds
	assert.equal(r.rows().length, 0);
});

test("the night rule holds: an ownerless quiet DONE is a receipt; an owned, failed or explicit one wakes", () => {
	const quiet = { resumed: false, quiet: true };
	assert.equal(planJobNotice(job({ from: undefined }), quiet), "receipt");
	assert.equal(planJobNotice(job(), quiet), "wake");
	assert.equal(planJobNotice(job({ from: undefined, outcome: "FAILED" }), quiet), "wake");
	assert.equal(planJobNotice(job({ from: undefined, notify: "wake" }), quiet), "wake");
});

test("passive never wakes, whatever the outcome, and its receipt says what needs attention", async (t) => {
	for (const [outcome, needsAttention] of [["DONE", false], ["VERIFIED", false], ["asking", true], ["FAILED", true], ["stopped", true], ["replaced", true]] as const) {
		for (const from of ["7", undefined]) {
			const r = rig(t);
			assert.equal(await noticeJob(job({ notify: "passive", outcome, from }), r.deps), "receipt");
			assert.deepEqual([r.calls.wakes.length, r.calls.signals], [0, 1]);
			const rows = r.rows();
			assert.equal(rows.length, 1);
			assert.deepEqual([rows[0].status, rows[0].fromThread, rows[0].toThread, rows[0].payload], ["plugged", from ? 7 : 0, null, { outcome, notify: "passive", needsAttention }]);
			assert.deepEqual(rows[0].refs, ["jobs/run-1.json", "todo:t1"]);
		}
	}
});

test("the owner's parked waiter takes the place of a wake, for any intent", async (t) => {
	for (const notify of [undefined, "wake", "waiter", "passive"] as const)
		for (const result of ["delivered", "duplicate"]) {
			const r = rig(t, { took: [{ conversationId: 7, result }] });
			assert.equal(await noticeJob(job({ notify, outcome: "FAILED" }), r.deps), "receipt");
			assert.deepEqual([r.calls.wakes.length, r.rows().length], [0, 1]);
		}
});

test("a waiter that is elsewhere, closed or gone doesn't stand in for the owner", async (t) => {
	for (const took of [[], [{ conversationId: 9, result: "delivered" }], [{ conversationId: 7, result: "closed" }], [{ conversationId: 7, result: "not_found" }]])
		for (const notify of [undefined, "waiter"] as const) {
			const r = rig(t, { took });
			assert.equal(await noticeJob(job({ notify }), r.deps), "wake");
			assert.deepEqual([r.calls.wakes.length, r.rows().length], [1, 0]);
		}
	// A job nobody owns has only its waiters.
	const r = rig(t, { took: [{ conversationId: 9, result: "delivered" }] });
	assert.equal(await noticeJob(job({ from: undefined }), r.deps), "receipt");
});

test("a retry after the waiter resumed keeps the one receipt and wakes nobody", async (t) => {
	const r = rig(t, { took: [OWNER] });
	await noticeJob(job(), r.deps);
	r.state.took = []; // its row is gone once it is delivered
	assert.equal(await noticeJob(job(), r.deps), "receipt");
	assert.deepEqual([r.calls.wakes.length, r.rows().length], [0, 1]);
	// The job goes on and ends again: that is new.
	assert.equal(await noticeJob(job({ end: 2000 }), r.deps), "wake");
	await noticeJob(job({ end: 3000, notify: "passive" }), r.deps);
	assert.equal(r.rows().length, 2);
});

test("a failed wake or signal is retried; nobody to wake leaves a receipt", async (t) => {
	const w = rig(t, { wake: () => { throw new Error("busy"); } });
	await assert.rejects(noticeJob(job(), w.deps));
	assert.equal(w.rows().length, 0);

	const s = rig(t, { signalFails: true });
	await assert.rejects(noticeJob(job({ notify: "passive" }), s.deps), "a parked waiter would otherwise sit until its timeout");
	assert.equal(s.rows().length, 0);
	await assert.rejects(noticeJob(job(), s.deps), "a partially delivered owner waiter must not get a second turn");
	s.state.signalFails = false;
	assert.equal(await noticeJob(job(), s.deps), "wake");

	const gone = rig(t, { wake: () => false });
	assert.equal(await noticeJob(job({ notify: "wake" }), gone.deps), "receipt");
	assert.deepEqual([gone.calls.wakes.length, gone.rows().length], [0, 1]);
});
