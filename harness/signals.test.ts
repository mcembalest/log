import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createSignalBroker, GateDecision, JobSettled } from "./signals.ts";

test("await_signal parks on first call, persists waiter, and delivers gate decision on wake", async () => {
	const home = mkdtempSync(join(tmpdir(), "log-signals-"));
	try {
		const delivered: { taskId: unknown; key: string; value: unknown }[] = [];
		const broker = createSignalBroker({
			home,
			ctx,
			harness: () => ({
				signal: async (taskId, _token, key, value) => {
					delivered.push({ taskId, key, value });
					return "delivered";
				},
			}),
		});

		const ext = broker.extension();
		const tool = ext.tools?.[0] as any;
		assert.equal(tool.name, "await_signal");
		assert.deepEqual(tool.callers, ["tools"]);
		assert.equal(tool.replay, "safe");

		// First invocation: returns a ToolPark sleep and records waiter in log_state.
		const park = await tool.execute(
			{ kind: "gate", id: "pi-19", timeoutMs: 5000 },
			{
				taskId: "task-1",
				conversationId: 17437,
				wake: undefined,
				checkpoint: undefined,
				now: () => 1000,
				readSignal: async () => undefined,
			},
			ctx,
		);
		assert.equal(park.kind, "sleep");
		assert.equal(park.until, 6000);
		assert.deepEqual(park.signals, [GateDecision.key("gate:pi-19")]);
		assert.equal(broker.listWaiters().length, 1);

		// Deliver gate decision: signals the parked task and cleans up the waiter record.
		const r = await broker.deliverGate("pi-19", { choice: "Upgrade now", by: "max", at: 2000 });
		assert.equal(r.delivered, 1);
		assert.equal(delivered.length, 1);
		assert.equal(delivered[0]?.taskId, "task-1");
		assert.equal(broker.listWaiters().length, 0);

		// Second invocation (after wake): reads signal and returns structuredOutput.
		const res = await tool.execute(
			{ kind: "gate", id: "pi-19", timeoutMs: 5000 },
			{
				taskId: "task-1",
				conversationId: 17437,
				wake: { reason: "signal" },
				checkpoint: park.checkpoint,
				now: () => 2100,
				readSignal: async () => ({ kind: "value", value: delivered[0]?.value }),
			},
			ctx,
		);
		assert.equal(res.structuredOutput.status, "delivered");
		assert.equal(res.structuredOutput.signal.choice, "Upgrade now");
		assert.deepEqual(tool.subject({ kind: "gate", id: "pi-19" }, { structuredOutput: res.structuredOutput }), {
			kind: "gate",
			id: "pi-19",
			status: "delivered",
		});
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("await_signal returns expired on timeout wake and handles job + HTTP delivery", async () => {
	const home = mkdtempSync(join(tmpdir(), "log-signals-"));
	try {
		const calls: { token: string; value: unknown }[] = [];
		const broker = createSignalBroker({
			home,
			ctx,
			harness: () => ({
				signal: async (_taskId, token, _key, value) => {
					calls.push({ token: token.name, value });
					return "delivered";
				},
			}),
		});
		const tool = broker.extension().tools?.[0] as any;

		// Job signal park
		const park = await tool.execute(
			{ kind: "job", id: "20261222-100000-0.0" },
			{
				taskId: "task-2",
				conversationId: 16685,
				wake: undefined,
				checkpoint: undefined,
				now: () => 5000,
				readSignal: async () => undefined,
			},
			ctx,
		);
		assert.deepEqual(park.signals, [JobSettled.key("job:20261222-100000-0.0")]);

		// GET /api/signals lists the parked waiter
		let out: any;
		const json = (_req: any, _res: any, data: unknown) => {
			out = data;
		};
		assert.equal(
			await broker.handle({ method: "GET" } as any, {} as any, new URL("http://localhost/api/signals"), { json, body: async () => "" }),
			true,
		);
		assert.equal(out.waiters.length, 1);

		// POST /api/signal delivers the job settlement
		assert.equal(
			await broker.handle(
				{ method: "POST" } as any,
				{} as any,
				new URL("http://localhost/api/signal"),
				{ json, body: async () => JSON.stringify({ kind: "job", id: "20261222-100000-0.0", outcome: "done", result: "DONE: tests green" }) },
			),
			true,
		);
		assert.equal(out.delivered, 1);
		assert.equal(calls[0]?.token, "log.job.settled");

		// Timeout wake with no signal returns expired
		const expired = await tool.execute(
			{ kind: "custom", id: "ping" },
			{
				taskId: "task-3",
				conversationId: 17437,
				wake: { reason: "timer" },
				checkpoint: { kind: "custom", id: "ping", key: "custom:ping" },
				now: () => 9000,
				readSignal: async () => undefined,
			},
			ctx,
		);
		assert.equal(expired.structuredOutput.status, "expired");
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});


test("tracked job settlement survives a crash after the waiter resumes before the owner receipt", async () => {
	const home = mkdtempSync(join(tmpdir(), "log-signals-job-receipt-"));
	try {
		let calls = 0;
		const args = { kind: "job", id: "run-1" };
		const base = { taskId: "task-1", conversationId: 7, wake: undefined, checkpoint: undefined, now: () => 1000, readSignal: async () => undefined };
		let resume: (value: unknown) => Promise<unknown>;
		const first = createSignalBroker({ home, ctx, harness: () => ({ signal: async (_task, _token, _key, value) => {
			calls++;
			await resume(value);
			// The resumed task already finished, before the broker got its acknowledgement.
			throw new Error("crash after waiter resumed");
		} }) });
		const tool = first.extension().tools?.[0] as any;
		const park = await tool.execute(args, base, ctx);
		resume = (value) => tool.execute(args, { ...base, checkpoint: park.checkpoint, wake: { reason: "signal" }, readSignal: async () => ({ kind: "value", value }) }, ctx);
		const payload = { at: 2000, outcome: "DONE", result: "ok" };
		await assert.rejects(first.deliverJob(args.id, payload, true), /crash after waiter resumed/);
		assert.equal(first.listWaiters().length, 0);
		// A new broker after a process crash has the same delivery evidence without signalling twice.
		const restarted = createSignalBroker({ home, ctx, harness: () => ({ signal: async () => { calls++; return "duplicate"; } }) });
		const retry = await restarted.deliverJob(args.id, payload, true);
		assert.deepEqual(retry.results, [{ taskId: "task-1", conversationId: 7, result: "delivered" }]);
		assert.equal(calls, 1);
		assert.deepEqual((await restarted.deliverJob(args.id, { ...payload, at: 3000 }, true)).results, []);
		restarted.clearJobDeliveries(args.id, payload.at);
		assert.deepEqual((await restarted.deliverJob(args.id, payload, true)).results, []);
	} finally { rmSync(home, { recursive: true, force: true }); }
});
