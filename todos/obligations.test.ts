import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Live } from "../web/src/lib/holdup.ts";
import { buildShadowRoutingSnapshot } from "../usage/shadow-routing.ts";
import { liveLines, type TodoItem } from "./todos.ts";

const modPath = "../web/src/lib/obligations.ts";
const loadObligations = () =>
	import(modPath) as Promise<{
		ownerIdOf: (owner: TodoItem["owner"] | string | undefined, rootId?: number) => number;
		extractPrHolds: (todo: TodoItem, live?: Live, now?: number) => Array<Record<string, unknown>>;
		projectObligations: (
			todos: readonly TodoItem[],
			live?: Record<string, Live>,
			opts?: { now?: number; rootId?: number; roomOf?: (id: number) => number | undefined; includeSomeday?: boolean },
		) => {
			rows: Array<{ id: string; tone: string; overdue: boolean; yourMove: boolean; gated: boolean; bucket: string; prs: Array<Record<string, unknown>> }>;
			byOwner: Record<number, { openCount: number; somedayCount: number; yourMoveCount: number; gateCount: number; overdueCount: number; failedCount: number; prCount: number; prHoldCount: number; deployGateCount: number; unknownOwnerPrCount: number; tone: string; rows: Array<{ id: string; yourMove: boolean; gated: boolean; bucket: string; prs: Array<Record<string, unknown>> }> }>;
			byRoom: Record<number, { openCount: number; somedayCount: number; gateCount: number; failedCount: number; tone: string }>;
			totals: { somedayCount: number; prCount: number; deployGateCount: number; unknownOwnerPrCount: number };
		};
	}>;

test("ownerIdOf maps 'main', undefined, and invalid values to rootId while preserving positive numeric thread ids", async () => {
	const { ownerIdOf } = await loadObligations();
	assert.equal(ownerIdOf("main"), 1);
	assert.equal(ownerIdOf("main", 7), 7);
	assert.equal(ownerIdOf(undefined), 1);
	assert.equal(ownerIdOf(17437), 17437);
	assert.equal(ownerIdOf("25243"), 25243);
	assert.equal(ownerIdOf("not-a-number"), 1);
});

test("projectObligations rolls up threads to owning rooms, respects child-todo folding, someday folding, and urgency ordering", async () => {
	const { projectObligations } = await loadObligations();
	const now = Date.UTC(2026, 11, 27, 17, 0, 0); // 2026-12-27 17:00 UTC
	const todos: TodoItem[] = [
		// Main: overdue user gate + parked gate + quiet someday
		{
			id: "overdue-gate",
			text: "Approve urgent release",
			status: "pending",
			owner: "main",
			gate: "Ship now?",
			due: "2026-12-26",
			created: now - 86_400_000,
			touched: now - 3_600_000,
		},
		{
			id: "parked-gate",
			text: "Old parked question",
			status: "pending",
			owner: "main",
			gate: "Still want this?",
			parked: true,
			created: now - 10 * 86_400_000,
			touched: now - 10 * 86_400_000,
		},
		{
			id: "quiet-someday",
			text: "Idle someday idea",
			status: "active",
			owner: 25243,
			someday: true,
			created: now - 5 * 86_400_000,
			touched: now - 5 * 86_400_000,
		},
		// Core (17437, in Log room 16670): open parent + quiet child (folded) + gated child (must surface!) + failed worker
		{
			id: "fix-log",
			text: "Fix Log",
			status: "active",
			owner: 17437,
			created: now - 86_400_000,
			touched: now - 2_000,
		},
		{
			id: "fix-log-quiet-child",
			text: "Quiet subtask under fix-log",
			status: "pending",
			parent: "fix-log",
			owner: 17437,
			created: now - 86_400_000,
			touched: now - 3_000,
		},
		{
			id: "fix-log-gated-child",
			text: "Gated subtask under fix-log",
			status: "pending",
			parent: "fix-log",
			owner: 17437,
			gate: "Pick strategy?",
			created: now - 86_400_000,
			touched: now - 1_000,
		},
		{
			id: "broken-worker",
			text: "Worker errored out",
			status: "active",
			owner: 16685,
			error: { why: "3 fails", at: now - 60_000, attempts: [] },
			created: now - 86_400_000,
			touched: now - 60_000,
		},
		// Done item: ignored completely
		{
			id: "already-done",
			text: "Finished item",
			status: "done",
			owner: 17437,
			done: now - 10_000,
		},
	];

	const roomMap: Record<number, number> = { 1: 1, 17437: 16670, 25243: 16670, 16685: 16670 };
	const proj = projectObligations(todos, {}, { now, rootId: 1, roomOf: (id) => roomMap[id] });

	// Quiet child is folded; gated child surfaces; done is excluded; quiet someday excluded from default rows but counted!
	const rowIds = proj.rows.map((r) => r.id);
	assert.ok(!rowIds.includes("already-done"));
	assert.ok(!rowIds.includes("fix-log-quiet-child"));
	assert.ok(!rowIds.includes("quiet-someday"));
	assert.ok(rowIds.includes("fix-log-gated-child"));

	// Urgency sort: destructive (broken-worker) first, then amber overdue (overdue-gate) before non-overdue gate!
	assert.equal(proj.rows[0].id, "broken-worker");
	assert.equal(proj.rows[0].tone, "destructive");
	assert.equal(proj.rows[1].id, "overdue-gate");
	assert.equal(proj.rows[1].overdue, true);
	assert.equal(proj.rows[1].tone, "amber");

	// Per-owner checks
	assert.equal(proj.byOwner[1].openCount, 2); // overdue-gate + parked-gate
	assert.equal(proj.byOwner[1].gateCount, 1); // parked-gate is NOT an active unparked gate
	assert.equal(proj.byOwner[1].overdueCount, 1);
	assert.equal(proj.byOwner[25243].openCount, 0);
	assert.equal(proj.byOwner[25243].somedayCount, 1);
	assert.equal(proj.byOwner[17437].openCount, 2); // fix-log + fix-log-gated-child
	assert.equal(proj.byOwner[16685].failedCount, 1);

	// Room rollup combines 17437 + 25243 + 16685 under Log room (16670), keeping Main (1) separate!
	assert.equal(proj.byRoom[16670].openCount, 3); // fix-log, fix-log-gated-child, broken-worker
	assert.equal(proj.byRoom[16670].somedayCount, 1); // quiet-someday
	assert.equal(proj.byRoom[16670].gateCount, 1);
	assert.equal(proj.byRoom[16670].failedCount, 1);
	assert.equal(proj.byRoom[16670].tone, "destructive");
	assert.equal(proj.byRoom[1].openCount, 2);
	assert.equal(proj.byRoom[1].tone, "amber");

	// includeSomeday: true includes quiet-someday in rows while keeping counts identical
	const withSomeday = projectObligations(todos, {}, { now, rootId: 1, roomOf: (id) => roomMap[id], includeSomeday: true });
	assert.ok(withSomeday.rows.some((r) => r.id === "quiet-someday"));
	assert.equal(withSomeday.totals.somedayCount, 1);
});

test("projectObligations surfaces canonical PR holds, post-merge deployGate, and unknown-owner PRs from both liveLines and raw Todo.prs fallback", async () => {
	const { extractPrHolds, projectObligations } = await loadObligations();
	const now = 1_798_400_000_000;
	const items: TodoItem[] = [
		{
			id: "scoped-mcp",
			text: "Scoped MCP",
			status: "active",
			owner: 17437,
			prs: [
				{
					repo: "mcembalest/log",
					number: 31,
					head: "131777c",
					state: "merged",
					mergeSha: "7c28912",
					deployGate: { status: "pending", summary: "mcp-edge-method-parity before remote deploy" },
					updatedAt: now - 3_600_000,
				},
			],
		},
		{
			id: "someday-with-pr",
			text: "Someday item that has a failing PR",
			status: "pending",
			someday: true,
			owner: 25243,
			prs: [
				{
					repo: "mcembalest/log",
					number: 88,
					head: "deadbeef1234",
					state: "open",
					checks: "fail",
					updatedAt: now - 60_000,
				},
			],
		},
		{
			id: "triage-pr",
			text: "Unknown external PR",
			status: "pending",
			owner: 16694,
			prs: [
				{
					repo: "mcembalest/log",
					number: 99,
					head: "abc1234",
					state: "open",
					ownershipUnknown: true,
					updatedAt: now - 60_000,
				},
			],
		},
	];

	// 1. Parity with server-computed liveLines (GET /api/todos)
	const live = liveLines(items, [], now) as Record<string, Live>;
	const fromLive = projectObligations(items, live, { now });

	// 2. Fallback from raw Todo.prs (before GET /api/todos finishes)
	const fromRaw = projectObligations(items, {}, { now });

	for (const proj of [fromLive, fromRaw]) {
		// Merged PR with pending deployGate stays active & amber on owner 17437!
		const mcp = proj.byOwner[17437];
		assert.equal(mcp.openCount, 1);
		assert.equal(mcp.prCount, 1);
		assert.equal(mcp.deployGateCount, 1);
		assert.equal(mcp.prHoldCount, 1);
		assert.equal(mcp.tone, "amber");
		assert.equal(mcp.rows[0].prs[0].phase, "merged:deploy-gate-pending");

		// Someday item with failing PR is surfaced out of someday into openCount with destructive tone!
		const ui = proj.byOwner[25243];
		assert.equal(ui.openCount, 1);
		assert.equal(ui.somedayCount, 0);
		assert.equal(ui.tone, "destructive");
		assert.equal(ui.rows[0].prs[0].checksFail, true);

		// Unknown-owner PR flagged explicitly with amber tone!
		const todosOwner = proj.byOwner[16694];
		assert.equal(todosOwner.unknownOwnerPrCount, 1);
		assert.equal(todosOwner.tone, "amber");
		assert.equal(todosOwner.rows[0].prs[0].ownershipUnknown, true);

		assert.equal(proj.totals.prCount, 3);
		assert.equal(proj.totals.deployGateCount, 1);
		assert.equal(proj.totals.unknownOwnerPrCount, 1);
	}

	// Satisfied deployGate on merged PR is no longer an active hold.
	const satisfied: TodoItem = {
		id: "done-pr",
		text: "Merged cleanly",
		status: "active",
		owner: 17437,
		prs: [
			{
				repo: "mcembalest/log",
				number: 75,
				head: "c93a533",
				state: "merged",
				mergeSha: "ebf7079",
				deployGate: { status: "satisfied", summary: "deployed" },
			},
		],
	};
	assert.deepEqual(extractPrHolds(satisfied, undefined, now), []);
});

test("mixed blocker routing: internal worker asks stay with owner, unresolved user gates reach Max, shadow payer unknowns stay non-blocking, and direct Max todos are preserved", async () => {
	const { projectObligations } = await loadObligations();
	const now = Date.parse("2026-12-27T18:00:00Z");

	// Real passive shadow-routing snapshot with unverified payer policies / unknown budget stays strictly informational.
	const shadowHome = mkdtempSync(join(tmpdir(), "todos-shadow-unknown-"));
	try {
		const shadow = buildShadowRoutingSnapshot({ home: shadowHome, now });
		assert.equal(shadow.mode, "shadow");
		assert.equal(shadow.liveSwitchingEnabled, false);
		assert.equal(shadow.liveProbesEnabled, false);
		const unknownPlans = shadow.plans.filter(
			(p) =>
				p.holdReason === "paid_continuation_unknown" ||
				p.holdReason === "credit_balance_unknown" ||
				p.holdReason === "billing_unverified" ||
				p.holdReason === "no_personal_candidate_work_only" ||
				p.paidContinuation === "unknown" ||
				p.creditBalance.status === "unknown",
		);
		assert.ok(unknownPlans.length > 0, "expected real shadow payer unknown statuses in dry-run snapshot");

		const items: TodoItem[] = [
			{ id: "parent-work", text: "Parent workstream", status: "active", who: "log", owner: 17437, touched: now - 60_000 },
			// (1) Internal worker question (no user gate, no user recipient) stays with owner 16103.
			{ id: "child-internal-ask", text: "Child internal worker question", status: "active", parent: "parent-work", who: "log", owner: 16103, worker: "ask-internal", touched: now - 30_000 },
			// (2a) Explicit unresolved user gate with choices + detail on a who:log child reaches Max.
			{
				id: "child-user-gate",
				text: "Approve paid billing continuation?",
				status: "active",
				parent: "parent-work",
				who: "log",
				owner: 17437,
				worker: "ask-gated",
				gate: "Approve paid continuation?",
				choices: ["Keep shadow", "Enable paid"],
				detail: "Shadow dry-run shows unknown balance; pick whether to keep shadow-only or enable paid.",
				gateAt: now - 15_000,
				touched: now - 15_000,
			},
			// (2b) Explicit user recipient metadata on an open asking worker also reaches Max -> today.
			{ id: "child-recipient-user", text: "Worker explicitly asking user", status: "active", parent: "parent-work", who: "log", owner: 25243, worker: "ask-user", touched: now - 10_000 },
			// (3) Passive shadow payer unknown tracking todo (no gate, who:log) stays non-blocking.
			{
				id: "shadow-payer-unknown",
				text: `Observe shadow payer statuses (${unknownPlans.map((p) => p.holdReason ?? p.creditBalance.status).slice(0, 2).join(", ")})`,
				status: "active",
				who: "log",
				owner: 16103,
				touched: now - 20_000,
			},
			// (4) Directly Max-owned todos (non-someday preserved in Your move; someday stays quiet).
			{ id: "max-direct", text: "Direct user action item", status: "pending", who: "max", owner: "main", touched: now - 40_000 },
			{ id: "max-someday", text: "Deferred user idea", status: "pending", who: "max", someday: true, owner: "main", touched: now - 50_000 },
		];

		const live = liveLines(
			items,
			[
				{ id: "j-internal", todo: "child-internal-ask", name: "ask-internal", from: "16103", outcome: "asking", result: "Which congestion fixture should I update?", start: now - 20_000, events: [{ at: now - 1000 }] },
				{ id: "j-gated", todo: "child-user-gate", name: "ask-gated", from: "17437", outcome: "asking", result: "Waiting on user decision", start: now - 45 * 60_000, events: [{ at: now - 45 * 60_000 }] },
				{ id: "j-user", todo: "child-recipient-user", name: "ask-user", from: "25243", outcome: "asking", recipient: "user", result: "Pick sidebar icon set?", start: now - 12_000, events: [{ at: now - 1000 }] },
			],
			now,
		) as Record<string, Live>;

		// Verify liveLines states & recipient derivation (never raw outcome alone).
		assert.notEqual(live["child-internal-ask"]?.state, "blocked");
		assert.equal(live["child-internal-ask"]?.recipient, "owner");
		assert.equal(live["child-user-gate"]?.state, "tap");
		assert.equal(live["child-user-gate"]?.live, true);
		assert.equal(live["child-recipient-user"]?.state, "blocked");
		assert.equal(live["child-recipient-user"]?.recipient, "user");
		assert.notEqual(live["shadow-payer-unknown"]?.state, "blocked");

		const proj = projectObligations(items, live, { now, rootId: 1 });

		// (1) & (3): Usage (16103) holds internal worker ask + shadow payer unknown — ZERO items in Your move or gated!
		const usage = proj.byOwner[16103];
		assert.ok(usage);
		assert.equal(usage.yourMoveCount, 0);
		assert.equal(usage.gateCount, 0);
		assert.equal(usage.tone, "brand");
		const internalRow = usage.rows.find((r) => r.id === "child-internal-ask");
		const shadowRow = usage.rows.find((r) => r.id === "shadow-payer-unknown");
		assert.ok(internalRow);
		assert.equal(internalRow.yourMove, false);
		assert.equal(internalRow.gated, false);
		assert.equal(internalRow.bucket, "log");
		assert.ok(shadowRow);
		assert.equal(shadowRow.yourMove, false);
		assert.equal(shadowRow.gated, false);
		assert.equal(shadowRow.bucket, "log");

		// (2a): Explicit unresolved user gate reaches Max -> today (with waiting worker).
		const logOwner = proj.byOwner[17437];
		assert.ok(logOwner);
		assert.equal(logOwner.yourMoveCount, 1);
		assert.equal(logOwner.gateCount, 1);
		assert.equal(logOwner.tone, "amber");
		const gateRow = logOwner.rows.find((r) => r.id === "child-user-gate");
		assert.ok(gateRow);
		assert.equal(gateRow.yourMove, true);
		assert.equal(gateRow.gated, true);
		assert.equal(gateRow.bucket, "today");

		// (2b): Explicit recipient:"user" worker reaches Max -> today.
		const uiOwner = proj.byOwner[25243];
		assert.ok(uiOwner);
		assert.equal(uiOwner.yourMoveCount, 1);
		assert.equal(uiOwner.tone, "amber");
		assert.equal(uiOwner.rows[0].id, "child-recipient-user");
		assert.equal(uiOwner.rows[0].yourMove, true);
		assert.equal(uiOwner.rows[0].bucket, "today");

		// (4): Directly Max-owned todo is preserved in Your move; someday Max todo stays quiet.
		const mainOwner = proj.byOwner[1];
		assert.ok(mainOwner);
		assert.equal(mainOwner.yourMoveCount, 1);
		assert.equal(mainOwner.somedayCount, 1);
		assert.equal(mainOwner.tone, "amber");
		assert.deepEqual(
			mainOwner.rows.map((r) => ({ id: r.id, yourMove: r.yourMove, gated: r.gated, bucket: r.bucket })),
			[{ id: "max-direct", yourMove: true, gated: false, bucket: "wait" }],
		);
	} finally {
		rmSync(shadowHome, { recursive: true, force: true });
	}
});
