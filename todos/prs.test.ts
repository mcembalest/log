import test from "node:test";
import assert from "node:assert/strict";
import { formatHoldup } from "../web/src/lib/holdup.ts";
import {
	DEFAULT_PR_OVERDUE_MS,
	extractTodoIdsFromPr,
	liveLines,
	merge,
	normalizeTodoPr,
	prPhase,
	prTransitionKey,
	reconcilePrs,
	sameTransitionKey,
	sharedList,
	todoLine,
	todoTool,
	todoView,
	type PrObservation,
	type TodoItem,
	type TodosDoc,
} from "./todos.ts";

// ---- Canonical PR obligation offline acceptance fixtures (post-PR #31 structural fix) ----

test("PR fixture (a)+(b): PR #31-shaped green PR waiting on external review survives restart, surfaces owner+next+move, and unchanged scans emit 0 duplicates", async () => {
	const t0 = 1_798_300_000_000;
	const baseItems: TodoItem[] = [
		{
			id: "scoped-mcp",
			text: "First-class opt-in scoped Log MCP + MCP Events",
			status: "active",
			owner: 17437,
			created: t0 - 86_400_000,
			touched: t0 - 3_600_000,
		},
	];
	const pr31Obs: PrObservation = {
		repo: "https://github.com/mcembalest/log.git",
		number: 31,
		head: "131777c89abcdef0123456789abcdef012345678",
		branch: "fix/mcp-gateway-duet-probes",
		title: "MCP gateway: answer safe post-connect probes locally",
		url: "https://github.com/mcembalest/log/pull/31",
		state: "open",
		checks: "pass",
		review: { status: "pending", reviewer: "LogGPT", requestedAt: t0 },
		mergeCriterion: "LogGPT review + CI green",
		deployGate: { status: "pending", summary: "pre-remote mcp-edge-method-parity (TS + Go)", ref: "key:mcp-edge-method-parity" },
		body: "Fixes safe post-connect probes.\n\nTodo: scoped-mcp",
		source: "worker",
	};

	const first = reconcilePrs(baseItems, [pr31Obs], { now: t0 });
	assert.equal(first.changed, true);
	assert.equal(first.unknownPrs.length, 0);
	assert.equal(first.actions.length, 1);
	assert.equal(first.actions[0].kind, "handoff");
	assert.equal(first.actions[0].delivery, "followUp");
	assert.equal(first.actions[0].target, 17437);
	assert.equal(first.actions[0].todoId, "scoped-mcp");
	assert.equal(first.actions[0].key, "mcembalest/log#31@131777c89abcdef0123456789abcdef012345678:ready-review");

	// Simulate restart round-trip through JSON doc storage (as Todos defineDoc persists in log.sqlite).
	const afterRestart: TodoItem[] = JSON.parse(JSON.stringify(first.items));
	const item = afterRestart[0];
	assert.equal(item.owner, 17437);
	assert.ok(item.next?.includes("mcembalest/log#31"));
	assert.equal(item.prs?.length, 1);
	assert.equal(item.prs?.[0].repo, "mcembalest/log");

	// User-visible projections: todoView.detail, liveLines, formatHoldup, todoLine.
	const view = todoView({ todos: () => afterRestart, messages: () => [], repos: () => [] });
	const detail = await view.detail("scoped-mcp");
	assert.ok(detail);
	assert.equal(detail.todo.owner, 17437);
	assert.equal(detail.prs.length, 1);
	assert.equal(detail.prs[0].phase, "ready-review");
	assert.equal(detail.prs[0].whoseMove, "reviewer");
	assert.equal(detail.prs[0].actor, "LogGPT");
	assert.match(detail.prs[0].nextAction, /CI pass on 131777c.*LogGPT/);

	const live = liveLines(afterRestart, [], t0 + 60_000);
	assert.equal(live["scoped-mcp"]?.state, "pr");
	assert.equal(live["scoped-mcp"]?.prs?.[0].phase, "ready-review");
	const holdup = formatHoldup(live["scoped-mcp"] as never, afterRestart[0] as never, t0 + 60_000, "row");
	assert.ok(holdup);
	assert.equal(holdup.state, "pr");
	assert.equal(holdup.tone, "amber");
	assert.equal(holdup.label, "PR #31");
	assert.match(todoLine(afterRestart[0]), /prs: #31@131777c\(ready-review:LogGPT\)/);

	// Repeated unchanged scans (even with short SHA vs full SHA) produce 0 duplicate wakes/todos/mutations.
	const scan2 = reconcilePrs(afterRestart, [{ ...pr31Obs, head: "131777c", source: "github" }], { now: t0 + 600_000 });
	assert.equal(scan2.changed, false);
	assert.equal(scan2.actions.length, 0);
	assert.equal(scan2.items.length, 1);

	const scan3 = reconcilePrs(scan2.items, [{ ...pr31Obs, source: "github" }], { now: t0 + 1_200_000 });
	assert.equal(scan3.changed, false);
	assert.equal(scan3.actions.length, 0);
});

test("PR fixture (c): new head invalidates prior head-specific review (reconcilePrs and merge)", () => {
	const t0 = 1_798_310_000_000;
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
					state: "open",
					checks: "pass",
					review: { status: "approved", reviewer: "LogGPT", reviewedHead: "131777c", requestedAt: t0 - 3_600_000 },
					notifiedKey: "mcembalest/log#31@131777c:ready-merge",
					escalatedAt: t0 - 1_000,
					updatedAt: t0 - 3_600_000,
				},
			],
		},
	];

	// New commit pushed while GitHub/cache still echoes old approval for 131777c.
	const res = reconcilePrs(
		items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: "99aabb1",
				state: "open",
				checks: "pass",
				review: { status: "approved", reviewer: "LogGPT", reviewedHead: "131777c" },
				source: "github",
			},
		],
		{ now: t0 },
	);
	assert.equal(res.changed, true);
	const pr = res.items[0].prs?.[0];
	assert.ok(pr);
	assert.equal(pr.head, "99aabb1");
	assert.equal(pr.review?.status, "stale");
	assert.equal(pr.review?.reviewedHead, "131777c");
	assert.equal(pr.escalatedAt, undefined);
	assert.equal(prPhase(pr), "review-stale");
	assert.equal(res.actions.length, 1);
	assert.equal(res.actions[0].key, "mcembalest/log#31@99aabb1:review-stale");
	assert.match(res.actions[0].text, /stale/);

	// Manual merge() patch with a new head also invalidates prior head-specific approval.
	const merged = merge(
		items,
		[{ id: "scoped-mcp", text: "Scoped MCP", status: "active", prs: [{ repo: "mcembalest/log", number: 31, head: "ccdd223", state: "open", checks: "pass" }] }],
		t0 + 1000,
	);
	assert.equal(merged[0].prs?.[0].review?.status, "stale");
	assert.equal(merged[0].prs?.[0].review?.reviewedHead, "131777c");
});

test("PR fixture (d): external squash merge closes source-merge only and preserves open pre-remote deployGate", () => {
	const t0 = 1_798_320_000_000;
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
					state: "open",
					checks: "pass",
					review: { status: "approved", reviewer: "LogGPT", reviewedHead: "131777c" },
					deployGate: { status: "pending", summary: "pre-remote mcp-edge-method-parity (TS + Go)", ref: "key:mcp-edge-method-parity" },
					notifiedKey: "mcembalest/log#31@131777c:ready-merge",
					updatedAt: t0 - 1_000,
				},
			],
		},
	];

	// Authoritative GitHub squash merge (no deployGate field in GH payload).
	const res = reconcilePrs(
		items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: "131777c",
				state: "merged",
				mergeSha: "7c289121531dd9dea3ca5fd1b87dd51554b91dc8",
				source: "github",
			},
		],
		{ now: t0 },
	);
	assert.equal(res.changed, true);
	const todo = res.items[0];
	const pr = todo.prs?.[0];
	assert.ok(pr);
	// Source merge closes PR state only; does NOT mark todo done or clear deployGate!
	assert.equal(todo.status, "active");
	assert.equal(pr.state, "merged");
	assert.equal(pr.mergeSha, "7c289121531dd9dea3ca5fd1b87dd51554b91dc8");
	assert.equal(pr.deployGate?.status, "pending");
	assert.equal(pr.deployGate?.summary, "pre-remote mcp-edge-method-parity (TS + Go)");
	assert.equal(prPhase(pr), "merged:deploy-gate-pending");
	assert.equal(res.actions.length, 1);
	assert.equal(res.actions[0].key, "mcembalest/log#31@7c289121531dd9dea3ca5fd1b87dd51554b91dc8:merged:deploy-gate-pending");
	assert.match(res.actions[0].text, /source merged \(7c28912\); deploy gate open/);

	// Still shows up as an active PR obligation in liveLines until deployGate is satisfied.
	const live = liveLines(res.items, [], t0 + 1000);
	assert.equal(live["scoped-mcp"]?.state, "pr");
	assert.equal(live["scoped-mcp"]?.prs?.[0].deployGate?.status, "pending");

	// Re-scanning the same merged PR emits 0 duplicates.
	const repeat = reconcilePrs(
		res.items,
		[{ repo: "mcembalest/log", number: 31, head: "131777c", state: "merged", mergeSha: "7c28912", source: "github" }],
		{ now: t0 + 60_000 },
	);
	assert.equal(repeat.changed, false);
	assert.equal(repeat.actions.length, 0);
});

test("PR fixture (e): failed, draft, and explicitly held PRs stay explicit with holdReason intact across independent branches", () => {
	const t0 = 1_798_330_000_000;
	const items: TodoItem[] = [
		{
			id: "scoped-mcp",
			text: "Scoped MCP",
			status: "pending",
			owner: 17437,
			prs: [
				{
					repo: "mcembalest/log",
					number: 31,
					head: "fe98403",
					branch: "fix/mcp-gateway-duet-probes",
					state: "open",
					checks: "pass",
					holdReason: "explicit hold pending LogGPT review",
					updatedAt: t0 - 20 * 3_600_000,
				},
			],
		},
	];

	// GitHub scan omits holdReason, adds independent draft PR #51 and failing PR #52 on the same todo.
	const res = reconcilePrs(
		items,
		[
			{ repo: "mcembalest/log", number: 31, head: "fe98403", state: "open", checks: "pass", source: "github" },
			{ repo: "mcembalest/log", number: 51, head: "aaa1111", branch: "feat/draft-work", state: "draft", body: "Todo: scoped-mcp", source: "github" },
			{ repo: "mcembalest/log", number: 52, head: "bbb2222", branch: "fix/broken-ci", state: "open", checks: "fail", body: "Todo: scoped-mcp", source: "github" },
		],
		{ now: t0 },
	);
	const prs = res.items[0].prs ?? [];
	assert.equal(prs.length, 3);

	const pr31 = prs.find((p) => p.number === 31)!;
	const pr51 = prs.find((p) => p.number === 51)!;
	const pr52 = prs.find((p) => p.number === 52)!;

	// Hold preserved intact; deliberate open-ended hold does NOT spam overdue escalation.
	assert.equal(pr31.holdReason, "explicit hold pending LogGPT review");
	assert.equal(prPhase(pr31), "held");
	assert.equal(pr31.escalatedAt, undefined);

	// Draft stays explicit and quiet (no spurious ready handoff).
	assert.equal(prPhase(pr51), "draft");

	// Failing CI emits exactly 1 actionable handoff to owner.
	assert.equal(prPhase(pr52), "checks-fail");
	assert.equal(res.actions.length, 1);
	assert.equal(res.actions[0].number, 52);
	assert.equal(res.actions[0].phase, "checks-fail");
	assert.equal(res.actions[0].delivery, "followUp");

	// Pending todo with active PR obligations is NOT dropped from liveLines.
	const live = liveLines(res.items, [], t0);
	assert.equal(live["scoped-mcp"]?.state, "pr");
	assert.equal(live["scoped-mcp"]?.prs?.length, 3);
});

test("PR fixture (f): external PR without Todo: trailer is flagged ownershipUnknown without guessing from shared GitHub login", () => {
	const t0 = 1_798_340_000_000;
	const items: TodoItem[] = [
		{ id: "fix-log", text: "Fix Log", status: "active", owner: 17437 },
		{ id: "triage-inbox", text: "Unassigned PR triage", status: "active", owner: "main" },
	];
	const externalObs: PrObservation = {
		repo: "mcembalest/log",
		number: 99,
		head: "deadbeef1234",
		branch: "hotfix/manual-from-laptop",
		title: "Manual hotfix opened outside Log",
		state: "open",
		checks: "pass",
		author: "mcembalest", // shared GitHub login — must NEVER be used to guess ownership!
		body: "Quick manual patch with no trailer.",
		source: "github",
	};

	assert.deepEqual(extractTodoIdsFromPr(externalObs, new Set(["fix-log", "triage-inbox"])), []);

	// Without trackUnknownOnTodoId: returned in unknownPrs and emits 1 unknown-owner followUp action to triageTarget.
	const r1 = reconcilePrs(items, [externalObs], { now: t0, triageTarget: 16694 });
	assert.equal(r1.unknownPrs.length, 1);
	assert.equal(r1.unknownPrs[0].ownershipUnknown, true);
	assert.equal(r1.actions.length, 1);
	assert.equal(r1.actions[0].kind, "unknown-owner");
	assert.equal(r1.actions[0].target, 16694);
	assert.equal(r1.actions[0].delivery, "followUp");
	assert.equal(r1.actions[0].key, "mcembalest/log#99@deadbeef1234:unknown-owner");
	assert.match(r1.actions[0].text, /unknown ownership.*not guessed from GitHub login/);

	// Passing knownUnknownKeys deduplicates subsequent scans.
	const r1Dup = reconcilePrs(items, [externalObs], {
		now: t0 + 60_000,
		triageTarget: 16694,
		knownUnknownKeys: new Set([r1.actions[0].key]),
	});
	assert.equal(r1Dup.actions.length, 0);

	// With trackUnknownOnTodoId: persisted durably on canonical todo with ownershipUnknown: true, 0 duplicates on repeat scan.
	const r2 = reconcilePrs(items, [externalObs], { now: t0, triageTarget: 16694, trackUnknownOnTodoId: "triage-inbox" });
	assert.equal(r2.changed, true);
	assert.equal(r2.actions.length, 1);
	const tracked = r2.items.find((t) => t.id === "triage-inbox")!.prs?.[0];
	assert.equal(tracked?.ownershipUnknown, true);
	assert.equal(prTransitionKey(tracked!), "mcembalest/log#99@deadbeef1234:unknown-owner");

	const r2Repeat = reconcilePrs(r2.items, [externalObs], { now: t0 + 60_000, triageTarget: 16694, trackUnknownOnTodoId: "triage-inbox" });
	assert.equal(r2Repeat.changed, false);
	assert.equal(r2Repeat.actions.length, 0);
});

test("PR fixture (g): one changed actionable followUp receipt to owner + single bounded overdue escalation (zero periodic chatter)", () => {
	const t0 = 1_798_350_000_000;
	const items: TodoItem[] = [
		{ id: "scoped-mcp", text: "Scoped MCP", status: "active", owner: 17437 },
	];
	const obs: PrObservation = {
		repo: "mcembalest/log",
		number: 31,
		head: "131777c",
		state: "open",
		checks: "pass",
		review: { status: "pending", reviewer: "LogGPT", requestedAt: t0 },
		todoId: "scoped-mcp",
		source: "worker",
	};

	// t0: first transition -> exactly 1 handoff action (followUp, never steer), no overdue yet.
	const s1 = reconcilePrs(items, [obs], { now: t0 });
	assert.equal(s1.actions.length, 1);
	assert.equal(s1.actions[0].kind, "handoff");
	assert.equal(s1.actions[0].delivery, "followUp");
	assert.equal(s1.actions[0].target, 17437);

	// t0 + 3h (before 6h default overdueMs): 0 actions.
	const s2 = reconcilePrs(s1.items, [obs], { now: t0 + 3 * 3_600_000 });
	assert.equal(s2.changed, false);
	assert.equal(s2.actions.length, 0);

	// t0 + 6h (at overdueMs): exactly 1 bounded overdue escalation, escalatedAt stamped.
	const s3 = reconcilePrs(s2.items, [], { now: t0 + DEFAULT_PR_OVERDUE_MS });
	assert.equal(s3.changed, true);
	assert.equal(s3.actions.length, 1);
	assert.equal(s3.actions[0].kind, "overdue");
	assert.equal(s3.actions[0].delivery, "followUp");
	assert.equal(s3.actions[0].target, 17437);
	assert.equal(s3.actions[0].key, "mcembalest/log#31@131777c:ready-review:overdue");
	assert.equal(s3.items[0].prs?.[0].escalatedAt, t0 + DEFAULT_PR_OVERDUE_MS);

	// t0 + 12h, t0 + 24h: zero periodic chatter!
	const s4 = reconcilePrs(s3.items, [obs], { now: t0 + 12 * 3_600_000 });
	assert.equal(s4.changed, false);
	assert.equal(s4.actions.length, 0);

	const s5 = reconcilePrs(s4.items, [], { now: t0 + 24 * 3_600_000 });
	assert.equal(s5.changed, false);
	assert.equal(s5.actions.length, 0);
});

test("todoTool patch preserves prs when omitted, renders active PR tags, and clears prs on explicit null", async () => {
	const prevRoot = sharedList.root;
	const prevThreads = new Set(sharedList.threads);
	try {
		sharedList.root = 1 as never;
		sharedList.threads = new Set([1]);
		const doc: TodosDoc = { items: [], rev: 0, revs: {} };
		const api = {
			conversationId: 1 as never,
			commit: async (fn: (tx: { doc: () => Promise<TodosDoc> }) => Promise<void>) => {
				await fn({ doc: async () => doc });
			},
		};
		const textOf = (res: unknown) =>
			((res as { output?: Array<{ type: string; text?: string }> })?.output ?? []).map((x) => x.text ?? "").join("\n");

		const add = await todoTool.execute(
			{
				set: [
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
								state: "open",
								checks: "pass",
								review: { status: "pending", reviewer: "LogGPT" },
							},
						],
					},
				],
			},
			api as never,
			{} as never,
		);
		assert.match(textOf(add), /PR mcembalest\/log#31@131777c ready-review: LogGPT/);
		assert.equal(doc.items[0].prs?.length, 1);

		// Unrelated patch omits prs -> preserved!
		await todoTool.execute({ set: [{ id: "scoped-mcp", next: "Waiting on LogGPT review" }] }, api as never, {} as never);
		assert.equal(doc.items[0].prs?.length, 1);

		// Explicit prs: null clears prs.
		await todoTool.execute({ set: [{ id: "scoped-mcp", prs: null }] }, api as never, {} as never);
		assert.equal(doc.items[0].prs, undefined);
	} finally {
		sharedList.root = prevRoot;
		sharedList.threads = prevThreads;
	}
});

test("PR fixture (h): head change resets stale checks to unknown unless explicitly bound to new head (applyObservation and normalizeTodoPr)", () => {
	const t0 = 1_798_360_000_000;
	const items: TodoItem[] = [
		{ id: "scoped-mcp", text: "Scoped MCP", status: "active", owner: 17437 },
	];

	// Head A passes CI with mergeCriterion -> ready-review handoff emitted.
	const headA = reconcilePrs(
		items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: "aaaa111",
				state: "open",
				checks: "pass",
				mergeCriterion: "review",
				review: { status: "pending", reviewer: "LogGPT", requestedAt: t0 },
				todoId: "scoped-mcp",
				source: "github",
			},
		],
		{ now: t0 },
	);
	assert.equal(headA.actions.length, 1);
	assert.equal(headA.actions[0].phase, "ready-review");
	assert.equal(headA.items[0].prs?.[0].checks, "pass");

	// New head B arrives with checks omitted -> MUST NOT carry head A's "pass" or emit premature ready-review!
	const headBOmitted = reconcilePrs(
		headA.items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: "bbbb222",
				state: "open",
				source: "github",
			},
		],
		{ now: t0 + 60_000 },
	);
	assert.equal(headBOmitted.changed, true);
	const prB = headBOmitted.items[0].prs?.[0];
	assert.ok(prB);
	assert.equal(prB.head, "bbbb222");
	assert.equal(prB.checks, "unknown");
	assert.equal(prPhase(prB), "open-pending");
	assert.equal(headBOmitted.actions.length, 0);

	// Once CI explicitly passes on head B -> transitions to ready-review and emits 1 handoff for B.
	const headBPass = reconcilePrs(
		headBOmitted.items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: "bbbb222",
				state: "open",
				checks: "pass",
				source: "github",
			},
		],
		{ now: t0 + 120_000 },
	);
	assert.equal(headBPass.changed, true);
	assert.equal(headBPass.items[0].prs?.[0].checks, "pass");
	assert.equal(headBPass.actions.length, 1);
	assert.equal(headBPass.actions[0].key, "mcembalest/log#31@bbbb222:ready-review");

	// normalizeTodoPr directly + merge(): head change with omitted checks resets to "unknown"; same head preserves; explicit checks bound to B kept.
	const prevPr = headA.items[0].prs![0];
	const normNewHeadOmitted = normalizeTodoPr({ repo: "mcembalest/log", number: 31, head: "cccc333", state: "open" }, prevPr, t0 + 180_000);
	assert.ok(normNewHeadOmitted);
	assert.equal(normNewHeadOmitted.checks, "unknown");
	assert.equal(prPhase(normNewHeadOmitted), "open-pending");

	const normNewHeadExplicit = normalizeTodoPr(
		{ repo: "mcembalest/log", number: 31, head: "cccc333", state: "open", checks: "pass" },
		prevPr,
		t0 + 180_000,
	);
	assert.ok(normNewHeadExplicit);
	assert.equal(normNewHeadExplicit.checks, "pass");
	assert.equal(prPhase(normNewHeadExplicit), "ready-review");

	const normSameHeadOmitted = normalizeTodoPr({ repo: "mcembalest/log", number: 31, head: "aaaa111", state: "open" }, prevPr, t0 + 180_000);
	assert.ok(normSameHeadOmitted);
	assert.equal(normSameHeadOmitted.checks, "pass");

	const mergedNewHead = merge(
		headA.items,
		[{ id: "scoped-mcp", text: "Scoped MCP", status: "active", prs: [{ repo: "mcembalest/log", number: 31, head: "dddd444", state: "open" }] }],
		t0 + 240_000,
	);
	assert.equal(mergedNewHead[0].prs?.[0].checks, "unknown");
	assert.equal(prPhase(mergedNewHead[0].prs![0]), "open-pending");
});

test("PR fixture (i): unknown-triage PR atomically migrates to explicit verified todoId with provenance intact, restart safety, and single owner handoff", () => {
	const t0 = 1_798_370_000_000;
	const items: TodoItem[] = [
		{ id: "triage-inbox", text: "Unassigned PR triage", status: "active", owner: "main" },
		{ id: "actual", text: "Actual owning todo", status: "active", owner: 17437 },
	];

	// Step 1: external PR arrives with no trailer -> tracked on triage-inbox with ownershipUnknown: true.
	const externalObs: PrObservation = {
		repo: "mcembalest/log",
		number: 99,
		head: "deadbeef1234",
		branch: "hotfix/manual-from-laptop",
		title: "Manual hotfix opened outside Log",
		url: "https://github.com/mcembalest/log/pull/99",
		state: "open",
		checks: "pass",
		deployGate: { status: "pending", summary: "verify live config before restart" },
		author: "mcembalest",
		body: "Quick manual patch with no trailer.",
		source: "github",
	};
	const s1 = reconcilePrs(items, [externalObs], { now: t0, triageTarget: 16694, trackUnknownOnTodoId: "triage-inbox" });
	assert.equal(s1.changed, true);
	assert.equal(s1.actions.length, 1);
	assert.equal(s1.actions[0].kind, "unknown-owner");
	assert.equal(s1.actions[0].target, 16694);
	assert.equal(s1.items.find((t) => t.id === "triage-inbox")?.prs?.length, 1);
	assert.equal(s1.items.find((t) => t.id === "actual")?.prs, undefined);

	// Step 2a (guard): unverified / nonexistent todoId must NOT clear ownershipUnknown or migrate.
	const bogus = reconcilePrs(
		s1.items,
		[{ repo: "mcembalest/log", number: 99, head: "deadbeef1234", state: "open", todoId: "does-not-exist", author: "mcembalest", source: "manual" }],
		{ now: t0 + 30_000, triageTarget: 16694, trackUnknownOnTodoId: "triage-inbox" },
	);
	assert.equal(bogus.changed, false);
	assert.equal(bogus.actions.length, 0);
	assert.equal(bogus.items.find((t) => t.id === "triage-inbox")?.prs?.[0].ownershipUnknown, true);
	assert.equal(bogus.items.find((t) => t.id === "actual")?.prs, undefined);

	// Step 2b: explicit verified todoId: "actual" arrives (omitting title/branch/url/checks/deployGate to verify provenance carry).
	const migrated = reconcilePrs(
		bogus.items,
		[{ repo: "mcembalest/log", number: 99, head: "deadbeef1234", state: "open", todoId: "actual", source: "manual" }],
		{ now: t0 + 60_000, triageTarget: 16694, trackUnknownOnTodoId: "triage-inbox" },
	);
	assert.equal(migrated.changed, true);
	assert.equal(migrated.unknownPrs.length, 0);

	// Triage todo is cleanly emptied; actual todo owns the migrated PR with provenance intact and ownershipUnknown cleared.
	const triageAfter = migrated.items.find((t) => t.id === "triage-inbox")!;
	const actualAfter = migrated.items.find((t) => t.id === "actual")!;
	assert.equal(triageAfter.prs, undefined);
	assert.equal(actualAfter.prs?.length, 1);
	const migratedPr = actualAfter.prs![0];
	assert.equal(migratedPr.ownershipUnknown, undefined);
	assert.equal(migratedPr.title, "Manual hotfix opened outside Log");
	assert.equal(migratedPr.branch, "hotfix/manual-from-laptop");
	assert.equal(migratedPr.url, "https://github.com/mcembalest/log/pull/99");
	assert.equal(migratedPr.checks, "pass");
	assert.equal(migratedPr.deployGate?.summary, "verify live config before restart");

	// Exactly one actionable handoff delivered to actual's owner (17437), NOT triage-inbox's owner ("main").
	assert.equal(migrated.actions.length, 1);
	assert.equal(migrated.actions[0].kind, "handoff");
	assert.equal(migrated.actions[0].delivery, "followUp");
	assert.equal(migrated.actions[0].target, 17437);
	assert.equal(migrated.actions[0].todoId, "actual");
	assert.equal(migrated.actions[0].key, "mcembalest/log#99@deadbeef1234:green-open");

	// Step 3: Restart round-trip + repeated scans (both with todoId and plain GitHub scan without todoId) emit 0 duplicates.
	const afterRestart: TodoItem[] = JSON.parse(JSON.stringify(migrated.items));
	const repeatWithId = reconcilePrs(
		afterRestart,
		[{ repo: "mcembalest/log", number: 99, head: "deadbeef", state: "open", todoId: "actual", source: "manual" }],
		{ now: t0 + 120_000, triageTarget: 16694, trackUnknownOnTodoId: "triage-inbox" },
	);
	assert.equal(repeatWithId.changed, false);
	assert.equal(repeatWithId.actions.length, 0);

	const repeatPlainGh = reconcilePrs(
		repeatWithId.items,
		[{ ...externalObs, head: "deadbeef", source: "github" }],
		{ now: t0 + 180_000, triageTarget: 16694, trackUnknownOnTodoId: "triage-inbox" },
	);
	assert.equal(repeatPlainGh.changed, false);
	assert.equal(repeatPlainGh.actions.length, 0);
	assert.equal(repeatPlainGh.items.find((t) => t.id === "triage-inbox")?.prs, undefined);
	assert.equal(repeatPlainGh.items.find((t) => t.id === "actual")?.prs?.length, 1);

	// Step 4: Explicit `Todo: actual` trailer in PR body also triggers atomic migration from unknown triage.
	const trailerMigrated = reconcilePrs(
		s1.items,
		[{ ...externalObs, body: "Added trailer.\n\nTodo: actual", source: "github" }],
		{ now: t0 + 60_000, triageTarget: 16694, trackUnknownOnTodoId: "triage-inbox" },
	);
	assert.equal(trailerMigrated.items.find((t) => t.id === "triage-inbox")?.prs, undefined);
	assert.equal(trailerMigrated.items.find((t) => t.id === "actual")?.prs?.length, 1);
	assert.equal(trailerMigrated.actions.length, 1);
	assert.equal(trailerMigrated.actions[0].target, 17437);
	assert.equal(trailerMigrated.actions[0].todoId, "actual");
});

test("PR fixture (j): distinct full SHAs sharing a 7-char prefix are never collapsed in prTransitionKey or reconcilePrs", () => {
	const t0 = 1_798_380_000_000;
	const items: TodoItem[] = [
		{ id: "scoped-mcp", text: "Scoped MCP", status: "active", owner: 17437 },
	];

	// Exact repro: 1111111aaa -> 1111111bbb (same 7-char prefix, both green/open).
	const s1 = reconcilePrs(
		items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: "1111111aaa",
				state: "open",
				checks: "pass",
				todoId: "scoped-mcp",
				source: "github",
			},
		],
		{ now: t0 },
	);
	assert.equal(s1.changed, true);
	assert.equal(s1.actions.length, 1);
	assert.equal(s1.actions[0].key, "mcembalest/log#31@1111111aaa:green-open");

	const s2 = reconcilePrs(
		s1.items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: "1111111bbb",
				state: "open",
				checks: "pass",
				todoId: "scoped-mcp",
				source: "github",
			},
		],
		{ now: t0 + 60_000 },
	);
	assert.equal(s2.changed, true);
	assert.equal(s2.actions.length, 1);
	assert.equal(s2.actions[0].key, "mcembalest/log#31@1111111bbb:green-open");
	assert.equal(s2.items[0].prs?.[0].head, "1111111bbb");
	assert.equal(s2.items[0].prs?.[0].notifiedKey, "mcembalest/log#31@1111111bbb:green-open");
	assert.equal(sameTransitionKey(s1.actions[0].key, s2.actions[0].key), false);

	// 40-char full SHAs sharing the same 7-char prefix also stay distinct across restarts.
	const fullA = "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
	const fullB = "1111111bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
	const rA = reconcilePrs(
		items,
		[{ repo: "mcembalest/log", number: 31, head: fullA, state: "open", checks: "pass", todoId: "scoped-mcp", source: "github" }],
		{ now: t0 },
	);
	assert.equal(rA.actions.length, 1);
	assert.equal(rA.actions[0].key, `mcembalest/log#31@${fullA}:green-open`);
	const afterRestart: TodoItem[] = JSON.parse(JSON.stringify(rA.items));
	const rB = reconcilePrs(
		afterRestart,
		[{ repo: "mcembalest/log", number: 31, head: fullB, state: "open", checks: "pass", todoId: "scoped-mcp", source: "github" }],
		{ now: t0 + 60_000 },
	);
	assert.equal(rB.actions.length, 1);
	assert.equal(rB.actions[0].key, `mcembalest/log#31@${fullB}:green-open`);
	// Display text remains compact (7-char short SHA) while identity key uses full SHA.
	assert.match(rB.actions[0].text, /\(1111111\)/);
});

test("PR fixture (k): abbreviated worker head resolves to full SHA without duplicate transition, then distinguishes later colliding full SHAs", () => {
	const t0 = 1_798_390_000_000;
	const full1 = "abc1234567890abcdef01234567890abcdef0123";
	const full2 = "abc1234999999999999999999999999999999999";
	const items: TodoItem[] = [
		{ id: "scoped-mcp", text: "Scoped MCP", status: "active", owner: 17437 },
	];

	// Step 1: worker reports abbreviated 7-char head -> 1 handoff emitted.
	const s1 = reconcilePrs(
		items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: "abc1234",
				state: "open",
				checks: "pass",
				review: { status: "pending", reviewer: "LogGPT", requestedAt: t0 },
				todoId: "scoped-mcp",
				source: "worker",
			},
		],
		{ now: t0 },
	);
	assert.equal(s1.actions.length, 1);
	assert.equal(s1.actions[0].key, "mcembalest/log#31@abc1234:ready-review");

	// Step 2: GitHub resolves abbreviated head to full 40-char SHA -> 0 duplicate actions, canonical head & notifiedKey upgraded!
	const s2 = reconcilePrs(
		s1.items,
		[
			{
				repo: "mcembalest/log",
				number: 31,
				head: full1,
				state: "open",
				checks: "pass",
				source: "github",
			},
		],
		{ now: t0 + 30_000 },
	);
	assert.equal(s2.actions.length, 0);
	assert.equal(s2.changed, true);
	assert.equal(s2.items[0].prs?.[0].head, full1);
	assert.equal(s2.items[0].prs?.[0].notifiedKey, `mcembalest/log#31@${full1}:ready-review`);
	assert.equal(s2.items[0].prs?.[0].updatedAt, t0);

	// Step 3: Restart + repeated scans (both full SHA and abbreviated echo) produce 0 changes and 0 actions.
	const afterRestart: TodoItem[] = JSON.parse(JSON.stringify(s2.items));
	const s3Full = reconcilePrs(
		afterRestart,
		[{ repo: "mcembalest/log", number: 31, head: full1, state: "open", checks: "pass", source: "github" }],
		{ now: t0 + 60_000 },
	);
	assert.equal(s3Full.changed, false);
	assert.equal(s3Full.actions.length, 0);

	const s3Short = reconcilePrs(
		s3Full.items,
		[{ repo: "mcembalest/log", number: 31, head: "abc1234", state: "open", checks: "pass", source: "worker" }],
		{ now: t0 + 90_000 },
	);
	assert.equal(s3Short.changed, false);
	assert.equal(s3Short.actions.length, 0);

	// Step 4: A distinct full SHA sharing the same 7-char prefix `abc1234` DOES emit a new transition!
	const s4 = reconcilePrs(
		s3Short.items,
		[{ repo: "mcembalest/log", number: 31, head: full2, state: "open", checks: "pass", source: "github" }],
		{ now: t0 + 120_000 },
	);
	assert.equal(s4.changed, true);
	assert.equal(s4.actions.length, 1);
	assert.equal(s4.actions[0].key, `mcembalest/log#31@${full2}:ready-review`);
	assert.equal(s4.items[0].prs?.[0].head, full2);

	// Step 5: knownUnknownKeys resolves abbreviated -> full without duplicate, while keeping distinct colliding full SHAs separate.
	const ext1: PrObservation = { repo: "mcembalest/log", number: 99, head: full1, state: "open", source: "github" };
	const ext2: PrObservation = { repo: "mcembalest/log", number: 99, head: full2, state: "open", source: "github" };
	const unkResolved = reconcilePrs(items, [ext1], {
		now: t0,
		triageTarget: 16694,
		knownUnknownKeys: new Set(["mcembalest/log#99@abc1234:unknown-owner"]),
	});
	assert.equal(unkResolved.actions.length, 0);
	const unkColliding = reconcilePrs(items, [ext2], {
		now: t0,
		triageTarget: 16694,
		knownUnknownKeys: new Set([`mcembalest/log#99@${full1}:unknown-owner`]),
	});
	assert.equal(unkColliding.actions.length, 1);
	assert.equal(unkColliding.actions[0].key, `mcembalest/log#99@${full2}:unknown-owner`);
});



