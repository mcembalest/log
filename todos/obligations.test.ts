import test from "node:test";
import assert from "node:assert/strict";
import type { Live } from "../web/src/lib/holdup.ts";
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
			rows: Array<{ id: string; tone: string; overdue: boolean; prs: Array<Record<string, unknown>> }>;
			byOwner: Record<number, { openCount: number; somedayCount: number; yourMoveCount: number; gateCount: number; overdueCount: number; failedCount: number; prCount: number; prHoldCount: number; deployGateCount: number; unknownOwnerPrCount: number; tone: string; rows: Array<{ id: string; yourMove: boolean; bucket: string; prs: Array<Record<string, unknown>> }> }>;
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

test("projectObligations promotes live blocked/asking worker items (including children) into Your move / today", async () => {
	const { projectObligations } = await loadObligations();
	const now = Date.parse("2026-12-27T18:00:00Z");
	const items: TodoItem[] = [
		{ id: "parent-work", text: "Parent", status: "active", owner: 17437, touched: now - 60_000 },
		{ id: "child-asking", text: "Child asking user", status: "active", parent: "parent-work", who: "log", owner: 16103, touched: now - 30_000 },
	];
	const live = liveLines(
		items,
		[{ id: "j-ask-1", todo: "child-asking", name: "ask-job", outcome: "asking", result: "Approve paid billing?", start: now - 20_000, events: [{ at: now - 1000 }] }],
		now,
	) as Record<string, Live>;
	assert.equal(live["child-asking"]?.state, "blocked");
	const proj = projectObligations(items, live, { now });
	const usage = proj.byOwner[16103];
	assert.ok(usage);
	assert.equal(usage.yourMoveCount, 1);
	assert.equal(usage.tone, "amber");
	assert.equal(usage.rows[0].id, "child-asking");
	assert.equal(usage.rows[0].yourMove, true);
	assert.equal(usage.rows[0].bucket, "today");
});
