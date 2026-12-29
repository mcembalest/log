import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ORGANS } from "../server/organs.ts";
import {
	discoverRepos,
	droppedGates,
	errorAfter,
	expirePending,
	gateConfig,
	gateCount,
	liveLines,
	merge,
	namedTodos,
	openGates,
	sharedList,
	staleIds,
	strayCopy,
	strayGates,
	sweepGates,
	todoTool,
	todoView,
	withError,
	withPending,
	withPriority,
	type JobRecord,
	type TodoItem,
	type TodosDoc,
	type ViewMessage,
} from "./todos.ts";

const todosTid = ORGANS.todos;

test("todoView includes owner-thread [todo <id>] messages and tags their thread", async () => {
	const items: TodoItem[] = [
		{ id: "owned-item", text: "Owned task", status: "active", owner: 144782, created: 1000, touched: 2000 },
		{ id: "main-item", text: "Main task", status: "pending", owner: "main", created: 1000, touched: 2000 },
	];
	const mainMsgs: ViewMessage[] = [
		{ id: 10, role: "user", at: 1000, text: "[todo owned-item] Started in main" },
		{ id: 11, role: "assistant", at: 1100, text: "Noted", cost: 0.02 },
	];
	const byThread: Record<number, ViewMessage[]> = {
		...(todosTid != null
			? {
					[todosTid]: [
						{ id: 20, role: "user", at: 2000, text: "[todo main-item] Keep running" },
						{ id: 21, role: "assistant", at: 2100, text: "Cleared gate", cost: 0.03 },
					],
				}
			: {}),
		144782: [
			{ id: 30, role: "user", at: 3000, text: "[todo owned-item] Yes, install Lean and start" },
			{ id: 31, role: "assistant", at: 3100, text: "On it", cost: 0.05 },
			{ id: 32, role: "user", at: 4000, text: "Unrelated follow-up" },
			{ id: 33, role: "assistant", at: 4100, text: "Unrelated reply", cost: 0.99 },
		],
	};
	const view = todoView({
		todos: () => items,
		messages: () => mainMsgs,
		threadMessages: (id) => (id !== undefined ? (byThread[id] ?? []) : (todosTid != null ? (byThread[todosTid] ?? []) : [])),
	});

	const owned = await view.detail("owned-item");
	assert.ok(owned);
	assert.equal(owned.messages.length, 2);
	assert.deepEqual(
		owned.messages.map((m) => ({ id: m.id, thread: m.thread })),
		[
			{ id: 10, thread: undefined },
			{ id: 30, thread: 144782 },
		],
	);
	assert.equal(owned.around.steps, 2);
	assert.equal(Number((owned.around.cost ?? 0).toFixed(2)), 0.07);

	const main = await view.detail("main-item");
	assert.ok(main);
	if (todosTid != null) {
		assert.equal(main.messages.length, 1);
		assert.equal(main.messages[0].id, 20);
		assert.equal(main.messages[0].thread, todosTid);
		assert.equal(main.around.steps, 1);
		assert.equal(Number((main.around.cost ?? 0).toFixed(2)), 0.03);
	}
});

test("todoView deduplicates identical messages within 2s and handles 0-arg threadMessages", async () => {
	const items: TodoItem[] = [{ id: "dup-item", text: "Dup task", status: "active", owner: 200055, created: 1000, touched: 2000 }];
	const shared: ViewMessage[] = [
		{ id: 50, role: "user", at: 5000, text: "[todo dup-item] Same answer" },
		{ id: 51, role: "assistant", at: 5100, text: "Handled", cost: 0.04 },
	];
	const view = todoView({
		todos: () => items,
		messages: () => [{ id: 49, role: "user", at: 4500, text: "[todo dup-item] Same answer" }],
		threadMessages: () => shared,
	});

	const d = await view.detail("dup-item");
	assert.ok(d);
	assert.equal(d.messages.length, 1);
	assert.equal(d.around.steps, 1);
	assert.equal(Number((d.around.cost ?? 0).toFixed(2)), 0.04);
});

test("merge carries spans, priority/someday precedence, detail, retry, cost fields, and done invariants", () => {
	const t1 = 1_000_000;
	const t2 = 2_000_000;
	const t3 = 3_000_000;

	const first = merge(
		[],
		[
			{
				id: "alpha",
				text: "Ship feature",
				status: "active",
				gate: "Publish now?",
				choices: ["Yes", "Later"],
				detail: "Details for decision",
				retry: { why: "previous attempt failed", n: 2 },
				priority: true,
				someday: true,
				cap: 150,
			},
		],
		t1,
		42,
	);
	assert.equal(first.length, 1);
	assert.deepEqual(first[0].spans, [[t1, null]]);
	assert.equal(first[0].owner, 42);
	assert.equal(first[0].priority, true);
	assert.equal(first[0].someday, undefined); // priority wins over someday
	assert.equal(first[0].gateAt, t1);
	assert.deepEqual(first[0].retry, { why: "previous attempt failed", n: 2 });
	assert.equal(first[0].cap, 150);

	// Carry server-held fields while gate stays the same; drop detail when gate clears; clear retry with null
	const withAlert: TodoItem[] = [{ ...first[0], costAlertAt: t1, parked: true, error: { why: "boom", at: t1 } }];
	const cleared = merge(
		withAlert,
		[{ id: "alpha", text: "Ship feature", status: "pending", retry: null, cap: 0 }],
		t2,
	);
	assert.deepEqual(cleared[0].spans, [[t1, t2]]);
	assert.equal(cleared[0].detail, undefined); // gate removed -> gate detail drops
	assert.equal(cleared[0].parked, undefined);
	assert.equal(cleared[0].retry, undefined);
	assert.equal(cleared[0].cap, undefined);
	assert.equal(cleared[0].costAlertAt, t1); // latched
	assert.equal(cleared[0].priority, true); // carried when omitted
	assert.deepEqual(cleared[0].error, { why: "boom", at: t1 });

	// Explicit someday parks an unstarred write; marking done clears priority, error, cap, parked
	const parked = merge(cleared, [{ id: "alpha", text: "Ship feature", status: "pending", someday: true }], t3);
	assert.equal(parked[0].priority, undefined);
	assert.equal(parked[0].someday, true);

	const finished = merge(withAlert, [{ id: "alpha", text: "Ship feature", status: "done", outcome: "Shipped." }], t3);
	assert.equal(finished[0].done, t3);
	assert.equal(finished[0].priority, undefined);
	assert.equal(finished[0].someday, undefined);
	assert.equal(finished[0].parked, undefined);
	assert.equal(finished[0].error, undefined);
	assert.equal(finished[0].cap, undefined);
	assert.equal(finished[0].costAlertAt, t1);
});

test("withPending, expirePending, and merge tap clearing", () => {
	const base: TodoItem[] = [
		{ id: "g1", text: "Deploy?", status: "pending", gate: "Ship v2?", choices: ["Ship", "Hold"], created: 1000, gateAt: 1000 },
	];
	// Non-choice text is talk, not a tap
	const talk = withPending(base, "g1", "Can you explain more?", 2000);
	assert.equal(talk[0].pending, undefined);
	assert.equal(gateCount(talk), 1);

	// Exact choice sets pending and removes from openGates
	const tapped = withPending(base, "g1", "  Ship ", 2000);
	assert.deepEqual(tapped[0].pending, { text: "Ship", at: 2000 });
	assert.equal(openGates(tapped).length, 0);

	// Unchanged write preserves pending; changing next clears pending
	const kept = merge(tapped, [{ id: "g1", text: "Deploy?", status: "pending", gate: "Ship v2?", choices: ["Ship", "Hold"] }], 2500);
	assert.deepEqual(kept[0].pending, { text: "Ship", at: 2000 });
	const handled = merge(tapped, [{ id: "g1", text: "Deploy?", status: "active", next: "Deploying now" }], 3000);
	assert.equal(handled[0].pending, undefined);

	// Expiring past PENDING_MS moves pending -> unhandled
	const notYet = expirePending(tapped, 2000 + 1000, 5000);
	assert.equal(notYet.changed, false);
	const expired = expirePending(tapped, 2000 + 6000, 5000);
	assert.equal(expired.changed, true);
	assert.equal(expired.items[0].pending, undefined);
	assert.deepEqual(expired.items[0].unhandled, { text: "Ship", at: 2000 });
});

test("sweepGates parks stale open gates and withPriority unparks someday", () => {
	const DAY = 86_400_000;
	const now = 20 * DAY;
	const items: TodoItem[] = [
		{ id: "old", text: "Old gate", status: "pending", gate: "Choose?", gateAt: now - 8 * DAY },
		{ id: "fresh", text: "Fresh gate", status: "pending", gate: "Choose?", gateAt: now - 2 * DAY },
		{ id: "tapped", text: "Tapped gate", status: "pending", gate: "Choose?", gateAt: now - 9 * DAY, pending: { text: "Approve", at: now - 1000 } },
		{ id: "parked-someday", text: "Later", status: "pending", someday: true },
	];
	const swept = sweepGates(items, now, { cap: 3, parkDays: 7 });
	assert.equal(swept.changed, true);
	assert.equal(swept.items[0].parked, true);
	assert.equal(swept.items[1].parked, undefined);
	assert.equal(swept.items[2].parked, true); // matches TodoLifecycle.tla Park: parks any open gate past parkDays
	assert.equal(sweepGates(swept.items, now, { cap: 3, parkDays: 7 }).changed, false);

	const starred = withPriority(items, "parked-someday", true, now);
	assert.equal(starred.changed, true);
	assert.equal(starred.wasSomeday, true);
	assert.equal(starred.items[3].priority, true);
	assert.equal(starred.items[3].someday, undefined);
});

test("withError and errorAfter trip on repeated failures and clear on recovery", () => {
	const now = 10_000_000;
	const items: TodoItem[] = [{ id: "job-todo", text: "Run job", status: "active" }];
	const jobs: JobRecord[] = [
		{ id: "j1", todo: "job-todo", outcome: "FAILED", result: "exit 1", end: now - 3000 },
		{ id: "j2", todo: "job-todo", outcome: "FAILED", result: "exit 2", end: now - 2000 },
		{ id: "j3", todo: "job-todo", outcome: "FAILED", result: "exit 3", end: now - 1000 },
	];
	const err = errorAfter(items, jobs, jobs[2], now);
	assert.ok(err);
	assert.equal(err.why, "its jobs failed 3 times: exit 3");

	const marked = withError(items, "job-todo", err);
	assert.equal(marked[0].error?.why, "its jobs failed 3 times: exit 3");

	const okJob: JobRecord = { id: "j4", todo: "job-todo", outcome: "DONE", end: now };
	assert.equal(errorAfter(marked, [...jobs, okJob], okJob, now), null);
	const recovered = withError(marked, "job-todo", undefined);
	assert.equal(recovered[0].error, undefined);
});

test("staleIds, droppedGates, and namedTodos", () => {
	const doc = {
		rev: 10,
		revs: { a: 9, b: 10 },
		items: [
			{ id: "a", text: "A", status: "active" as const, gate: "Ask A?" },
			{ id: "b", text: "B", status: "pending" as const },
		],
	};
	const next: TodoItem[] = [
		{ id: "a", text: "A", status: "active" },
		{ id: "b", text: "B edited", status: "pending" },
	];
	assert.deepEqual(staleIds(doc, next, 9), ["b"]);
	assert.deepEqual(staleIds(doc, next, 10), []);
	assert.deepEqual(
		droppedGates(doc.items, next).map((t) => t.id),
		["a"],
	);
	assert.deepEqual(namedTodos("See [todo a] and Todo: b. Also todo missing.", doc.items), ["a", "b"]);
});

test("liveLines computes holdup states and precedence accurately", () => {
	const now = 50_000_000;
	const items: TodoItem[] = [
		{ id: "t-fail", text: "Failed", status: "active", error: { why: "crashed", at: now - 5000 } },
		{ id: "t-tap", text: "Gated", status: "pending", gate: "Approve?", gateAt: now - 4000 },
		{ id: "t-ask-user", text: "Asking user explicitly", status: "active", worker: "w-ask-user" },
		{ id: "t-ask-owner", text: "Asking owner internally", status: "active", who: "log", worker: "w-ask-owner" },
		{ id: "t-blocked-raw", text: "Blocked without user recipient", status: "active", who: "log", worker: "w-blocked-raw" },
		{ id: "t-run", text: "Running", status: "active", worker: "w-run" },
		{ id: "t-wait", text: "Waiting", status: "pending", waits: "t-run" },
		{ id: "t-idle", text: "Idle", status: "active", touched: now - 10_000 },
		{ id: "t-quiet", text: "Quiet pending", status: "pending", touched: now - 10_000 },
	];
	const jobs: JobRecord[] = [
		{ id: "j-ask-user", todo: "t-ask-user", name: "w-ask-user", addr: "1.3", outcome: "asking", recipient: "user", result: "Need account choice?", start: now - 30_000, events: [{ at: now - 500 }] },
		{ id: "j-ask-owner", todo: "t-ask-owner", name: "w-ask-owner", from: "16103", addr: "1.4", outcome: "asking", result: "Which test fixture to reuse?", start: now - 30_000, events: [{ at: now - 500 }] },
		{ id: "j-blocked-raw", todo: "t-blocked-raw", name: "w-blocked-raw", from: "17437", addr: "1.5", outcome: "blocked", result: "Waiting on owner retry", start: now - 40 * 60_000, events: [{ at: now - 40 * 60_000 }] },
		{ id: "j-run", todo: "t-run", name: "w-run", addr: "1.2", outcome: "running", model: "claude-opus-4-6", start: now - 60_000, events: [{ at: now - 1000 }] },
	];
	const live = liveLines(items, jobs, now);
	assert.equal(live["t-fail"]?.state, "failed");
	assert.equal(live["t-tap"]?.state, "tap");
	assert.equal(live["t-ask-user"]?.state, "blocked");
	assert.equal(live["t-ask-user"]?.recipient, "user");
	assert.equal(live["t-ask-user"]?.live, true);
	assert.equal(live["t-ask-user"]?.why, "Need account choice?");
	assert.equal(live["t-ask-owner"]?.state, "running");
	assert.equal(live["t-ask-owner"]?.recipient, "owner");
	assert.equal(live["t-ask-owner"]?.live, true);
	assert.equal(live["t-blocked-raw"]?.state, "idle");
	assert.equal(live["t-blocked-raw"]?.recipient, "owner");
	assert.equal(live["t-blocked-raw"]?.live, false);
	assert.equal(live["t-run"]?.state, "running");
	assert.equal(live["t-run"]?.live, true);
	assert.equal(live["t-wait"]?.state, "waiting");
	assert.equal(live["t-wait"]?.waits, "t-run");
	assert.equal(live["t-idle"]?.state, "idle");
	assert.equal(live["t-idle"]?.live, false);
	assert.equal(live["t-quiet"], undefined);
});

test("liveLines orders jobs chronologically and clears stale failed jobs once todo is touched", () => {
	const now = 50_000_000;
	const items: TodoItem[] = [
		{ id: "t-reordered", text: "Out-of-order jobs", status: "active", touched: now - 100_000 },
		{ id: "t-resolved", text: "Resolved after transient fail", status: "active", touched: now - 10_000 },
		{ id: "t-still-failed", text: "Unresolved failed job", status: "active", touched: now - 60_000 },
		{ id: "t-explicit-err", text: "Explicit error stays failed", status: "active", touched: now - 1000, error: { why: "persistent", at: now - 50_000 } },
	];
	const jobs: JobRecord[] = [
		// Newer DONE listed before older FAILED (unsorted input)
		{ id: "j-newer-done", todo: "t-reordered", outcome: "DONE", end: now - 5000, closed: now - 5000 },
		{ id: "j-older-fail", todo: "t-reordered", outcome: "FAILED", result: "check fail", end: now - 50_000, closed: now - 50_000 },
		// Transient fail followed by newer todo touch (e.g. deployGate satisfied)
		{ id: "j-transient-fail", todo: "t-resolved", outcome: "FAILED", result: "LIVE SHA MISMATCH", end: now - 20_000, closed: now - 20_000 },
		// Unresolved fail after last todo touch
		{ id: "j-live-fail", todo: "t-still-failed", outcome: "FAILED", result: "exit 1", end: now - 5000, closed: now - 5000 },
	];
	const live = liveLines(items, jobs, now);
	assert.equal(live["t-reordered"]?.state, "idle");
	assert.equal(live["t-reordered"]?.outcome, "DONE");
	assert.equal(live["t-resolved"]?.state, "idle");
	assert.equal(live["t-still-failed"]?.state, "failed");
	assert.equal(live["t-still-failed"]?.why, "exit 1");
	assert.equal(live["t-explicit-err"]?.state, "failed");
	assert.equal(live["t-explicit-err"]?.why, "persistent");
});

test("briefing groupTodos folds idle someday+active items into Someday and promotes only user-targeted blockers, gates, or who:max", async () => {
	const modPath = "../web/src/lib/briefing.ts";
	const { groupTodos, simpleGroups, briefing } = (await import(modPath)) as {
		groupTodos: (todos: TodoItem[], now?: number, live?: Record<string, { live?: boolean; at?: number; state?: string; recipient?: "user" | "owner" }>) => {
			mine: TodoItem[];
			later: TodoItem[];
			someday: TodoItem[];
		};
		simpleGroups: (
			g: ReturnType<typeof groupTodos>,
			todos: TodoItem[],
			now?: number,
			live?: Record<string, { live?: boolean; at?: number; state?: string; recipient?: "user" | "owner" }>,
		) => { log: TodoItem[]; someday: TodoItem[]; today: TodoItem[]; wait: TodoItem[]; parked: TodoItem[] };
		briefing: (todos: TodoItem[], now?: number, live?: Record<string, { live?: boolean; state?: string; recipient?: "user" | "owner" }>) => { parts: unknown[]; empty: string };
	};
	const now = Date.parse("2026-12-25T12:00:00Z");
	const todos: TodoItem[] = [
		{ id: "someday-active-idle", text: "Parked active item", status: "active", someday: true, touched: now - 86_400_000 },
		{ id: "someday-active-running", text: "Parked item running now", status: "active", someday: true, worker: "w1", touched: now - 1000 },
		{ id: "someday-starred", text: "Starred item", status: "active", someday: true, priority: true, touched: now - 1000 },
		{ id: "someday-gated", text: "Gated someday", status: "pending", someday: true, gate: "Pick?", choices: ["A", "B"], detail: "Choose A or B", gateAt: now - 1000 },
		{ id: "internal-asking", text: "Internal asking worker", status: "active", who: "log", worker: "w2", touched: now - 1000 },
		{ id: "user-blocked-worker", text: "User-targeted blocked worker", status: "active", who: "log", worker: "w3", touched: now - 1000 },
		{ id: "max-direct", text: "Directly Max-owned item", status: "pending", who: "max", touched: now - 1000 },
		{ id: "normal-active", text: "Active work", status: "active", touched: now - 1000 },
	];
	const live = {
		"someday-active-idle": { live: false, at: now - 86_400_000 },
		"someday-active-running": { live: true, at: now - 1000, state: "running" },
		// Raw blocked state without recipient:"user" stays in Log's move.
		"internal-asking": { live: true, at: now - 500, state: "blocked", recipient: "owner" as const },
		"user-blocked-worker": { live: true, at: now - 500, state: "blocked", recipient: "user" as const },
	};
	const g = groupTodos(todos, now, live);
	const s = simpleGroups(g, todos, now, live);

	assert.deepEqual(
		s.someday.map((t) => t.id),
		["someday-active-idle"],
	);
	assert.deepEqual(
		s.log.map((t) => t.id).sort(),
		["internal-asking", "normal-active", "someday-active-running", "someday-starred"],
	);
	assert.deepEqual(
		g.mine.map((t) => t.id).sort(),
		["max-direct", "someday-gated", "user-blocked-worker"],
	);
	assert.deepEqual(
		s.today.map((t) => t.id),
		["user-blocked-worker"],
	);
	const b = briefing(todos, now, live);
	assert.ok(b.parts.length >= 1);
});

// Minimal in-memory harness for todoTool.execute matching pi-durable's ToolApi.
const makeTodoHarness = (initial: Record<number, TodosDoc> = {}) => {
	const docs = new Map<number, TodosDoc>();
	for (const [k, v] of Object.entries(initial)) docs.set(Number(k), structuredClone(v));
	const docFor = (id: number): TodosDoc => {
		let d = docs.get(id);
		if (!d) {
			d = { items: [] };
			docs.set(id, d);
		}
		return d;
	};
	const call = async (conversationId: number, args: Record<string, unknown>): Promise<string> => {
		const api = {
			conversationId,
			commit: async (fn: (tx: { doc: (_spec: unknown, owner: number) => Promise<TodosDoc> }) => Promise<void>) => {
				await fn({ doc: async (_spec, owner) => docFor(owner) });
			},
		};
		const res = await (todoTool as unknown as {
			execute: (rawArgs: unknown, api: unknown, context: unknown) => Promise<{ output: { type: string; text: string }[] }>;
		}).execute(args, api, {});
		return res.output.map((b) => b.text).join("\n");
	};
	return { call, docFor };
};

const withSharedList = async (
	setup: { root?: number; threads?: number[]; ownedBy?: (id: number) => Set<string>; ids?: () => Set<string> },
	fn: () => Promise<void>,
) => {
	const prevRoot = sharedList.root;
	const prevThreads = new Set(sharedList.threads);
	const prevIds = sharedList.ids;
	const prevOwnedBy = sharedList.ownedBy;
	try {
		sharedList.root = setup.root as typeof sharedList.root;
		sharedList.threads.clear();
		for (const id of setup.threads ?? []) sharedList.threads.add(id);
		if (setup.ids) sharedList.ids = setup.ids;
		if (setup.ownedBy) sharedList.ownedBy = setup.ownedBy as typeof sharedList.ownedBy;
		await fn();
	} finally {
		sharedList.root = prevRoot;
		sharedList.threads.clear();
		for (const id of prevThreads) sharedList.threads.add(id);
		sharedList.ids = prevIds;
		sharedList.ownedBy = prevOwnedBy;
	}
};

test("todoTool.execute handles read, patch set/drop, null removals, and optimistic base checks", async () => {
	const { call, docFor } = makeTodoHarness({
		1: {
			items: [
				{ id: "a", text: "Alpha", status: "active", gate: "Ship?", detail: "Details", owner: "main" },
				{ id: "b", text: "Beta", status: "pending", owner: "main" },
				{ id: "done-1", text: "Finished", status: "done", outcome: "Landed", owner: "main" },
			],
			rev: 5,
			revs: { a: 5, b: 4 },
		},
	});
	await withSharedList({ root: 1, threads: [16694], ids: () => new Set(docFor(1).items.map((t) => t.id)) }, async () => {
		const read = await call(1, {});
		assert.match(read, /\[>\] a\. Alpha \(gate: Ship\?\)/);
		assert.match(read, /1 done items not shown/);
		assert.match(read, /revision 5$/);

		const readAll = await call(1, { done: true });
		assert.match(readAll, /\[x\] done-1\. Finished/);

		const badBaseRead = await call(1, { base: 5 });
		assert.match(badBaseRead, /Refused: send items/);

		// Stale base on item 'a' (changed at rev 5) is refused; disjoint patch on 'b' (last changed at rev 4) succeeds.
		const refusedStale = await call(16694, { base: 4, set: [{ id: "a", next: "later" }] });
		assert.match(refusedStale, /Refused: the list is at revision 5.*a changed/);

		const okDisjoint = await call(16694, { base: 4, set: [{ id: "b", next: "verify" }] });
		assert.match(okDisjoint, /changed:\n\[ \] b\. Beta/);
		assert.match(okDisjoint, /revision 6$/);
		assert.equal(docFor(1).items.find((t) => t.id === "b")?.next, "verify");

		// Clearing gate via null reports dropped gate and removes detail; creating new item missing text/status is refused.
		const badNew = await call(1, { set: [{ id: "c", status: "pending" }] });
		assert.match(badNew, /Refused: c is not on the list/);

		const cleared = await call(1, {
			base: 6,
			set: [
				{ id: "a", gate: null, next: "proceed" },
				{ id: "c", text: "Gamma", status: "pending" },
			],
			drop: ["b"],
		});
		assert.match(cleared, /gate removed on a: Ship\?/);
		assert.match(cleared, /dropped: b/);
		assert.match(cleared, /revision 7$/);
		const aAfter = docFor(1).items.find((t) => t.id === "a");
		assert.equal(aAfter?.gate, undefined);
		assert.equal(aAfter?.detail, undefined);
		assert.equal(docFor(1).items.find((t) => t.id === "b"), undefined);
		assert.equal(docFor(1).items.find((t) => t.id === "c")?.text, "Gamma");

		// Explicitly passing a standalone detail alongside gate: null preserves that new detail.
		await call(1, { base: 7, set: [{ id: "c", gate: "Check?", detail: "Old gate note" }] });
		await call(1, { base: 8, set: [{ id: "c", gate: null, detail: "Standalone note" }] });
		assert.equal(docFor(1).items.find((t) => t.id === "c")?.gate, undefined);
		assert.equal(docFor(1).items.find((t) => t.id === "c")?.detail, "Standalone note");
	});
});

test("todoTool.execute enforces owner-scoped writes and preserves omitted done items on whole-list writes", async () => {
	const { call, docFor } = makeTodoHarness({
		1: {
			items: [
				{ id: "owned", text: "Owned by 500", status: "active", owner: 500 },
				{ id: "other", text: "Owned by main", status: "active", owner: "main" },
				{ id: "old-done", text: "Old done", status: "done", outcome: "Kept", owner: "main" },
			],
			rev: 2,
			revs: {},
		},
	});
	const ownedBy = (id: number) =>
		new Set(docFor(1).items.filter((t) => t.status !== "done" && t.owner === id).map((t) => t.id));
	await withSharedList({ root: 1, threads: [16694], ids: () => new Set(docFor(1).items.map((t) => t.id)), ownedBy }, async () => {
		// Owner thread 500 sees only its own todo on read and can patch it on the shared list.
		const ownerRead = await call(500, {});
		assert.match(ownerRead, /owned\. Owned by 500/);
		assert.doesNotMatch(ownerRead, /other\. Owned by main/);

		const refusedOther = await call(500, { set: [{ id: "other", status: "done" }] });
		assert.match(refusedOther, /Refused: this thread changes only the todos it owns.*other isn't yours/);

		const refusedWhole = await call(500, { items: [{ id: "owned", text: "Owned by 500", status: "done" }] });
		assert.match(refusedWhole, /Refused: this thread changes only the todos it owns/);

		const closedOwned = await call(500, { set: [{ id: "owned", status: "done", outcome: "Done by owner" }] });
		assert.match(closedOwned, /\[x\] owned\. Owned by 500/);
		assert.equal(docFor(1).items.find((t) => t.id === "owned")?.status, "done");

		// Once its owned todo is closed, thread 500 owns none and cannot create or edit other shared todos.
		const refusedAfterClose = await call(500, { set: [{ id: "other", next: "hijack" }] });
		assert.match(refusedAfterClose, /\(none\)/);

		// Whole-list write from main keeps omitted done items unless explicitly dropped, and warns over gate cap.
		const { cap } = gateConfig();
		const gatedItems = Array.from({ length: cap + 1 }, (_, i) => ({
			id: `g-${i}`,
			text: `Gate ${i}`,
			status: "pending",
			gate: `Approve ${i}?`,
		}));
		const overCap = await call(1, { items: gatedItems });
		assert.match(overCap, new RegExp(`over the gate cap \\(${cap + 1}/${cap}\\)`));
		assert.ok(docFor(1).items.some((t) => t.id === "old-done"));
		assert.ok(docFor(1).items.some((t) => t.id === "owned" && t.status === "done"));

		// strayCopy and strayGates detect private-plan leaks while ignoring shared-list threads.
		const cid = (n: number) => n as Parameters<typeof strayCopy>[0];
		assert.deepEqual(strayCopy(cid(16694), [{ id: "g-0" }, { id: "g-1" }, { id: "g-2" }]), []);
		assert.deepEqual(strayCopy(cid(999), [{ id: "g-0" }, { id: "g-1" }, { id: "g-2" }]), ["g-0", "g-1", "g-2"]);
		assert.deepEqual(strayGates(cid(16694), [{ id: "x", gate: "Ask?" }]), []);
		assert.deepEqual(strayGates(cid(999), [{ id: "x", gate: "Ask?" }, { id: "y", who: "max" }]), ["x", "y"]);
	});
});

test("discoverRepos deduplicates linked worktrees and symlinks, preferring primary checkouts, and todoView lists each commit once", async () => {
	const root = mkdtempSync(join(tmpdir(), "todos-repos-"));
	const codeDir = join(root, "Code");
	const externalPrimary = join(root, "external-primary");
	mkdirSync(codeDir, { recursive: true });
	mkdirSync(externalPrimary, { recursive: true });
	const gitRun = (cwd: string, args: string[]) =>
		execFileSync("git", ["-C", cwd, ...args], {
			env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" },
			stdio: "pipe",
		});
	try {
		const mainRepo = join(codeDir, "main-repo");
		mkdirSync(mainRepo);
		gitRun(mainRepo, ["init", "-b", "main"]);
		writeFileSync(join(mainRepo, "a.txt"), "hello\n");
		gitRun(mainRepo, ["add", "a.txt"]);
		gitRun(mainRepo, ["commit", "-m", "Landed work\n\nTodo: wt-dedup"]);

		// Linked worktrees sorting both before and after main-repo.
		const wtBefore = join(codeDir, "aaa-worktree");
		const wtAfter = join(codeDir, "zzz-worktree");
		gitRun(mainRepo, ["worktree", "add", "-b", "feat/before", wtBefore]);
		gitRun(mainRepo, ["worktree", "add", "-b", "feat/after", wtAfter]);
		writeFileSync(join(wtAfter, "b.txt"), "branch\n");
		gitRun(wtAfter, ["add", "b.txt"]);
		gitRun(wtAfter, ["commit", "-m", "Branch work\n\nTodo: wt-dedup"]);

		// Symlink to main-repo.
		symlinkSync(mainRepo, join(codeDir, "link-repo"));

		// Standalone worktree whose primary repo lives outside codeDir.
		gitRun(externalPrimary, ["init", "-b", "main"]);
		writeFileSync(join(externalPrimary, "e.txt"), "ext\n");
		gitRun(externalPrimary, ["add", "e.txt"]);
		gitRun(externalPrimary, ["commit", "-m", "External"]);
		const soloWt = join(codeDir, "solo-worktree");
		gitRun(externalPrimary, ["worktree", "add", "-b", "feat/solo", soloWt]);

		// Submodule-style .git file (no commondir file) stays distinct.
		const subGitDir = join(root, "sub-gitdir");
		mkdirSync(subGitDir);
		const subRepo = join(codeDir, "sub-repo");
		mkdirSync(subRepo);
		writeFileSync(join(subRepo, ".git"), `gitdir: ${subGitDir}\n`);

		// Non-git folder is ignored.
		mkdirSync(join(codeDir, "plain-notes"));

		const found = discoverRepos(codeDir);
		assert.deepEqual(found.sort(), [mainRepo, soloWt, subRepo].sort());

		// End-to-end todoView.detail: each commit appears once (never duplicated across sibling worktrees).
		const view = todoView({
			todos: () => [{ id: "wt-dedup", text: "Dedup worktree commits", status: "active", created: 1000, touched: 2000 }],
			messages: () => [],
			repos: () => discoverRepos(codeDir),
		});
		const detail = await view.detail("wt-dedup");
		assert.ok(detail);
		assert.equal(detail.commits.length, 2);
		const landed = detail.commits.find((c) => c.subject === "Landed work");
		const unlanded = detail.commits.find((c) => c.subject === "Branch work");
		assert.ok(landed);
		assert.ok(unlanded);
		assert.equal(landed.repo, mainRepo);
		assert.equal(landed.landed, true);
		assert.equal(unlanded.repo, mainRepo);
		assert.equal(unlanded.landed, false);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});


test("organ is a passive link: merge normalizes, carries and clears it; schema and patch handle it", () => {
	const [a] = merge([], [{ id: "x", text: "X", status: "pending", organ: "UI" }], 1, 500);
	assert.equal(a.organ, "ui");
	assert.equal(a.owner, 500);
	const [b] = merge([a], [{ id: "x", text: "X", status: "active" }], 2);
	assert.equal(b.organ, "ui");
	const [c] = merge([b], [{ id: "x", text: "X", status: "active", organ: "25243" }], 3);
	assert.equal(c.organ, 25243);
	assert.notEqual(c.touched, b.touched);
	const [d] = merge([c], [{ id: "x", text: "X", status: "active", organ: null }], 4);
	assert.equal(d.organ, undefined);
	assert.equal(merge([], [{ id: "y", text: "Y", status: "pending", organ: "bad;value" }])[0].organ, undefined);
	const schema = (todoTool as unknown as { parameters: { properties: { items: { items: { properties: Record<string, unknown> } } } } }).parameters;
	assert.ok(schema.properties.items.items.properties.organ);
	assert.match((todoTool as unknown as { description: string }).description, /organ/);
});

test("todoTool: owner threads add self-owned todos linked to a passive organ without bouncing through Todos", async () => {
	const { call, docFor } = makeTodoHarness({
		1: { items: [{ id: "mine", text: "Mine", status: "active", owner: 500 }, { id: "theirs", text: "Theirs", status: "active", owner: "main" }], rev: 1, revs: {} },
	});
	const ownedBy = (id: number) => new Set(docFor(1).items.filter((t) => t.status !== "done" && t.owner === id).map((t) => t.id));
	await withSharedList({ root: 1, threads: [16694], ids: () => new Set(docFor(1).items.map((t) => t.id)), ownedBy }, async () => {
		const added = await call(500, { set: [{ id: "new-1", text: "Fix chart", status: "pending", organ: "usage" }] });
		assert.match(added, /new-1\. Fix chart \(organ usage\)/);
		const item = docFor(1).items.find((t) => t.id === "new-1");
		assert.equal(item?.owner, 500);
		assert.equal(item?.organ, "usage");
		// The organ link can be cleared by patch; it never transfers ownership.
		await call(500, { set: [{ id: "new-1", organ: null }] });
		assert.equal(docFor(1).items.find((t) => t.id === "new-1")?.organ, undefined);
		// A new todo is always the caller's; someone else's item is still refused, with no pointer to Todos.
		const elsewhere = await call(500, { set: [{ id: "new-2", text: "For UI", status: "pending", owner: 25243 }] });
		assert.match(elsewhere, /Refused: a todo this thread adds is its own/);
		const refused = await call(500, { set: [{ id: "theirs", next: "hijack" }] });
		assert.match(refused, /theirs isn't yours: tell the owner, or add your own/);
		assert.doesNotMatch(refused, /ask Todos/);
		// A thread that owns nothing yet can still start its own.
		const fresh = await call(600, { set: [{ id: "n600", text: "Own work", status: "active", organ: 16694 }] });
		assert.match(fresh, /n600\. Own work \(organ 16694\)/);
		assert.equal(docFor(1).items.find((t) => t.id === "n600")?.owner, 600);
		assert.equal(docFor(600).items.length, 0);
	});
});
