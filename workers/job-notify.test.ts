import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query } from "../server/blackboard.ts";
import { noticeJob, parseNotify, planJobNotice, type JobNoticeJob } from "./job-notify.ts";

const job = (o: Partial<JobNoticeJob> = {}): JobNoticeJob => ({ id: "run-1", name: "w", outcome: "DONE", result: "ok", end: 1000, from: "7", todo: "t1", ...o });
const rig = (o: { waiters?: number; quiet?: boolean; wakeFails?: boolean } = {}) => {
	const home = mkdtempSync(join(tmpdir(), "job-notify-"));
	const calls = { signals: 0, wakes: [] as string[] };
	const deps = {
		home,
		quiet: o.quiet ?? false,
		deliverJob: async () => ((calls.signals++), { delivered: o.waiters ?? 0 }),
		wake: async (_t: string, id: string) => {
			if (o.wakeFails) throw new Error("owner gone");
			calls.wakes.push(id);
		},
	};
	return { home, calls, deps, done: () => rmSync(home, { recursive: true, force: true }) };
};

test("parseNotify accepts the three intents and rejects the rest", () => {
	assert.equal(parseNotify(undefined), undefined);
	assert.equal(parseNotify("passive"), "passive");
	assert.throws(() => parseNotify("mute"));
});

test("default (no notify) keeps today's wake, with a source-backed requestId", async () => {
	const r = rig();
	assert.equal(await noticeJob(job(), r.deps), "wake");
	assert.deepEqual(r.calls.wakes, ["job:run-1:1000"]);
	assert.equal(query({ topic: "job" }, r.home).length, 0);
	r.done();
});

test("legacy night rule survives: ownerless quiet DONE is a receipt; owned one wakes", () => {
	assert.equal(planJobNotice(job({ from: undefined }), { waiters: 0, quiet: true }), "receipt");
	assert.equal(planJobNotice(job(), { waiters: 0, quiet: true }), "wake");
});

test("explicit passive DONE: receipt, no wake, waiter still signalled once", async () => {
	const r = rig({ waiters: 1 });
	assert.equal(await noticeJob(job({ notify: "passive" }), r.deps), "receipt");
	assert.equal(r.calls.wakes.length, 0);
	assert.equal(r.calls.signals, 1);
	const rows = query({ topic: "job" }, r.home);
	assert.equal(rows.length, 1);
	assert.equal(rows[0].status, "plugged");
	assert.equal(rows[0].toThread, 7);
	assert.deepEqual(rows[0].refs, ["jobs/run-1.json", "todo:t1"]);
	r.done();
});

test("passive never swallows an ASK, FAILED, stopped (explicit urgent judgment)", async () => {
	for (const outcome of ["asking", "FAILED", "stopped", "replaced"]) {
		const r = rig();
		assert.equal(await noticeJob(job({ notify: "passive", outcome }), r.deps), "wake", outcome);
		assert.equal(r.calls.wakes.length, 1);
		assert.equal(query({ topic: "job" }, r.home).length, 0);
		r.done();
	}
});

test("waiter intent: parked waiter resumes once with no wake; none parked falls back to a wake", async () => {
	const a = rig({ waiters: 1 });
	assert.equal(await noticeJob(job({ notify: "waiter" }), a.deps), "receipt");
	assert.equal(a.calls.wakes.length, 0);
	a.done();
	const b = rig({ waiters: 0 });
	assert.equal(await noticeJob(job({ notify: "waiter" }), b.deps), "wake");
	assert.equal(b.calls.wakes.length, 1);
	b.done();
});

test("duplicate delivery and restart replay: one receipt row, same wake requestId", async () => {
	const r = rig();
	await noticeJob(job({ notify: "passive" }), r.deps);
	await noticeJob(job({ notify: "passive" }), r.deps);
	assert.equal(query({ topic: "job" }, r.home).length, 1);
	await noticeJob(job(), r.deps);
	await noticeJob(job(), r.deps);
	assert.deepEqual(r.calls.wakes, ["job:run-1:1000", "job:run-1:1000"]); // pi-durable dedups equal requestIds
	r.done();
});

test("a later settle of the same job (ask answered, then done) is a new receipt", async () => {
	const r = rig();
	await noticeJob(job({ notify: "passive", end: 1000 }), r.deps);
	await noticeJob(job({ notify: "passive", end: 2000 }), r.deps);
	assert.equal(query({ topic: "job" }, r.home).length, 2);
	r.done();
});

test("owner missing: passive needs no owner; a failing wake rejects so the sweep retries", async () => {
	const p = rig();
	assert.equal(await noticeJob(job({ notify: "passive", from: undefined }), p.deps), "receipt");
	assert.equal(query({ topic: "job" }, p.home)[0].toThread, null);
	p.done();
	const w = rig({ wakeFails: true });
	await assert.rejects(noticeJob(job(), w.deps));
	w.done();
});

test("measured: 20 routine DONEs + 1 ask + 1 failure — wakes 22 → 2 when senders choose passive", async () => {
	const count = async (notify?: "passive") => {
		const r = rig();
		for (let i = 0; i < 20; i++) await noticeJob(job({ id: `r${i}`, notify }), r.deps);
		await noticeJob(job({ id: "a", outcome: "asking", notify }), r.deps);
		await noticeJob(job({ id: "f", outcome: "FAILED", notify }), r.deps);
		const n = r.calls.wakes.length;
		r.done();
		return n;
	};
	assert.equal(await count(), 22);
	assert.equal(await count("passive"), 2);
});
