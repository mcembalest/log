import test from "node:test";
import assert from "node:assert/strict";
import { ORGANS } from "../server/organs.ts";
import {
	droppedGates,
	errorAfter,
	expirePending,
	gateCount,
	liveLines,
	merge,
	namedTodos,
	openGates,
	staleIds,
	sweepGates,
	todoView,
	withError,
	withPending,
	withPriority,
	type JobRecord,
	type TodoItem,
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
		{ id: "t-run", text: "Running", status: "active", worker: "w-run" },
		{ id: "t-wait", text: "Waiting", status: "pending", waits: "t-run" },
		{ id: "t-idle", text: "Idle", status: "active", touched: now - 10_000 },
		{ id: "t-quiet", text: "Quiet pending", status: "pending", touched: now - 10_000 },
	];
	const jobs: JobRecord[] = [
		{ id: "j-run", todo: "t-run", name: "w-run", addr: "1.2", outcome: "running", model: "claude-opus-4-6", start: now - 60_000, events: [{ at: now - 1000 }] },
	];
	const live = liveLines(items, jobs, now);
	assert.equal(live["t-fail"]?.state, "failed");
	assert.equal(live["t-tap"]?.state, "tap");
	assert.equal(live["t-run"]?.state, "running");
	assert.equal(live["t-run"]?.live, true);
	assert.equal(live["t-wait"]?.state, "waiting");
	assert.equal(live["t-wait"]?.waits, "t-run");
	assert.equal(live["t-idle"]?.state, "idle");
	assert.equal(live["t-idle"]?.live, false);
	assert.equal(live["t-quiet"], undefined);
});

test("briefing groupTodos folds idle someday+active items into Someday while surfacing running/starred/gated ones", async () => {
	const modPath = "../web/src/lib/briefing.ts";
	const { groupTodos, simpleGroups, briefing } = (await import(modPath)) as {
		groupTodos: (todos: TodoItem[], now?: number, live?: Record<string, { live?: boolean; at?: number }>) => {
			mine: TodoItem[];
			later: TodoItem[];
			someday: TodoItem[];
		};
		simpleGroups: (
			g: ReturnType<typeof groupTodos>,
			todos: TodoItem[],
			now?: number,
			live?: Record<string, { live?: boolean; at?: number }>,
		) => { log: TodoItem[]; someday: TodoItem[]; today: TodoItem[]; wait: TodoItem[]; parked: TodoItem[] };
		briefing: (todos: TodoItem[], now?: number, live?: Record<string, { live: boolean }>) => { parts: unknown[]; empty: string };
	};
	const now = Date.parse("2026-12-25T12:00:00Z");
	const todos: TodoItem[] = [
		{ id: "someday-active-idle", text: "Parked active item", status: "active", someday: true, touched: now - 86_400_000 },
		{ id: "someday-active-running", text: "Parked item running now", status: "active", someday: true, worker: "w1", touched: now - 1000 },
		{ id: "someday-starred", text: "Starred item", status: "active", someday: true, priority: true, touched: now - 1000 },
		{ id: "someday-gated", text: "Gated someday", status: "pending", someday: true, gate: "Pick?", gateAt: now - 1000 },
		{ id: "normal-active", text: "Active work", status: "active", touched: now - 1000 },
	];
	const live = {
		"someday-active-idle": { live: false, at: now - 86_400_000 },
		"someday-active-running": { live: true, at: now - 1000 },
	};
	const g = groupTodos(todos, now, live);
	const s = simpleGroups(g, todos, now, live);

	assert.deepEqual(
		s.someday.map((t) => t.id),
		["someday-active-idle"],
	);
	assert.deepEqual(
		s.log.map((t) => t.id).sort(),
		["normal-active", "someday-active-running", "someday-starred"],
	);
	assert.deepEqual(
		g.mine.map((t) => t.id),
		["someday-gated"],
	);
	const b = briefing(todos, now, live);
	assert.ok(b.parts.length >= 1);
});
