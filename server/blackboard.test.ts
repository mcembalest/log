import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bradleyGate, markRead, publish, query, routeMessage, summary } from "./blackboard.ts";
import { mailbox, post, sweepMail } from "../harness/mail.ts";

const withTempHome = async (fn: (home: string) => Promise<void> | void) => {
	const home = mkdtempSync(join(tmpdir(), "bb-test-"));
	try {
		await fn(home);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
};

test("Layer 1 blackboard: publish, SQL query pullbacks, and markRead", async () => {
	await withTempHome((home) => {
		const a = publish(
			{
				topic: "workers/runs",
				key: "run-1",
				fromThread: 16685,
				toThread: 1,
				kind: "report",
				text: "DONE: run-1 landed",
				payload: { sha: "065a280", usd: 0.003 },
				refs: ["commit:065a280"],
			},
			{ home, status: "plugged", now: 1000 },
		);
		publish(
			{
				topic: "ui/layout",
				fromThread: 25243,
				toThread: 16685,
				kind: "fyi",
				text: "Sheet grid live",
			},
			{ home, status: "plugged", now: 2000 },
		);

		const byTopic = query({ topic: "workers/runs" }, home);
		assert.equal(byTopic.length, 1);
		assert.equal(byTopic[0].id, a.id);
		assert.deepEqual(byTopic[0].payload, { sha: "065a280", usd: 0.003 });
		assert.deepEqual(byTopic[0].refs, ["commit:065a280"]);
		assert.equal(byTopic[0].status, "plugged");

		const unreadForMain = query({ toThread: 1, status: ["open", "plugged"] }, home);
		assert.equal(unreadForMain.length, 1);

		const changed = markRead([a.id], home, 3000);
		assert.equal(changed, 1);
		assert.equal(query({ toThread: 1, status: ["open", "plugged"] }, home).length, 0);
		assert.equal(query({ toThread: 1, status: "read" }, home)[0].readAt, 3000);
	});
});

test("Layer 3 Bradley plug gate: local plug skips cloud and Layer 4 wake", async () => {
	await withTempHome(async (home) => {
		let cloudCalls = 0;
		let wakes = 0;
		const { row, gate } = await routeMessage(
			{ topic: "status", fromThread: 16685, toThread: 1, kind: "fyi", text: "Nightly vet passed with 0 fixes." },
			{
				home,
				localClassify: async () => ({ p: 0.08, cost: 0, ms: 85 }),
				cloudClassify: async () => {
					cloudCalls++;
					return { p: 0.9, cost: 0.00004, ms: 200 };
				},
				wake: () => {
					wakes++;
				},
			},
		);
		assert.equal(gate.action, "plug");
		assert.equal(gate.tier, "local_d1");
		assert.equal(gate.cost, 0);
		assert.equal(cloudCalls, 0);
		assert.equal(wakes, 0);
		assert.equal(row.status, "plugged");
		assert.equal(query({ toThread: 1, status: "plugged" }, home).length, 1);
	});
});

test("Layer 3 Bradley plug gate: uncertain band escalates to cloud; cloud resolves plug vs wake", async () => {
	await withTempHome(async (home) => {
		let wakes = 0;
		const plugged = await routeMessage(
			{ topic: "status", fromThread: 16685, toThread: 25243, kind: "report", text: "Completed minor library sweep." },
			{
				home,
				localClassify: async () => ({ p: 0.45, cost: 0, ms: 90 }),
				cloudClassify: async () => ({ p: 0.12, cost: 0.00004, ms: 180 }),
				wake: () => {
					wakes++;
				},
			},
		);
		assert.equal(plugged.gate.action, "plug");
		assert.equal(plugged.gate.tier, "cloud_sys1");
		assert.equal(wakes, 0);

		const woken = await routeMessage(
			{ topic: "bug", fromThread: 16685, toThread: 25243, kind: "report", text: "Sheet endpoint 500s on detached blocks." },
			{
				home,
				localClassify: async () => ({ p: 0.55, cost: 0, ms: 90 }),
				cloudClassify: async () => ({ p: 0.88, cost: 0.00004, ms: 180 }),
				wake: () => {
					wakes++;
				},
			},
		);
		assert.equal(woken.gate.action, "wake");
		assert.equal(woken.gate.tier, "cloud_sys1");
		assert.equal(woken.row.status, "woken");
		assert.equal(wakes, 1);
	});
});

test("Layer 3 Bradley plug gate: typed ask fast-path and fail-open on classifier errors", async () => {
	const ask = await bradleyGate(
		{ kind: "ask", topic: "decision", text: "Should we delete the 10 contained folders?" },
		{ localClassify: async () => ({ p: 0.01 }) },
	);
	assert.equal(ask.action, "wake");
	assert.equal(ask.tier, "typed_ask");

	const failOpen = await bradleyGate(
		{ kind: "report", topic: "err", text: "Possible regression" },
		{
			localClassify: async () => {
				throw new Error("mps unavailable");
			},
			cloudClassify: async () => {
				throw new Error("timeout");
			},
		},
	);
	assert.equal(failOpen.action, "wake");
	assert.equal(failOpen.tier, "fail_open");
});

test("harness/mail integration: fyi & low-pWake reports plug into blackboard with 0 wakes; ask wakes", async () => {
	await withTempHome(async (home) => {
		const woken: { cid: string; text: string }[] = [];
		const deliver = async (cid: string, text: string) => {
			woken.push({ cid, text });
		};
		const t0 = 1_000_000;
		// 1. Pure fyi -> plugs directly at $0 without calling cloud or waking Layer 4
		post("101", { text: "(fyi) Minor library update", by: "Library", at: t0, data: { kind: "fyi", from: 16712 } }, home);
		// 2. Low-pWake report (p=0.065, the exact live case the old dual-gate woke!) -> plugs via cloud Sys1
		post("102", { text: "(report) Completed nightly check with 0 issues", by: "Workers", at: t0, data: { kind: "report", from: 16685 } }, home);
		// 3. Explicit ask -> wakes immediately
		post("103", { text: "(ask) Should we delete the 10 contained folders?", by: "Workers", at: t0, data: { kind: "ask", from: 16685 } }, home);

		let cloudCalls = 0;
		const classify = async () => {
			cloudCalls++;
			return { answers: { needs_wake: { probability: 0.065 } }, usage: { cost: { total: 0.00004 } } };
		};

		await sweepMail({ deliver, home, classify, maxAge: 60_000, now: t0 + 120_000 });
		assert.equal(woken.length, 1);
		assert.equal(woken[0].cid, "103");
		assert.equal(cloudCalls, 1); // only thread 102 hit cloud; 101 plugged typed_fyi, 103 woke typed_ask
		assert.equal(mailbox("101", home).length, 1); // waits for natural wake
		assert.equal(mailbox("102", home).length, 1); // waits for natural wake
		assert.equal(mailbox("103", home).length, 0); // delivered

		// Sweeping again at +48h does NOT cold-wake plugged threads 101 or 102!
		await sweepMail({ deliver, home, classify, maxAge: 60_000, now: t0 + 48 * 3_600_000 });
		assert.equal(woken.length, 1);
		assert.equal(cloudCalls, 1);

		publish({ topic: "job", key: "run-1:1", fromThread: 1, kind: "report", text: "x" }, { home, status: "plugged" }); // a job receipt is not mail
		const s = summary(home);
		assert.equal(s.plugged, 2);
		assert.equal(s.pluggedLocal, 1);
		assert.equal(s.pluggedCloud, 1);
	});
});
