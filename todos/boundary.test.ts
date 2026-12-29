import test from "node:test";
import assert from "node:assert/strict";
import {
	applyBoundaryAction,
	DEFAULT_MOTION_DECAY_MS,
	DEFAULT_REVIEW_WINDOW_MS,
	merge,
	projectGlobalBoundary,
	projectRoomBoundary,
	type BoundaryArtifactInput,
	type BoundaryRoomInput,
	type LiveLine,
	type TodoItem,
	type TodosDoc,
} from "./todos.ts";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 28, 14, 0, 0);

const ROOMS: BoundaryRoomInput[] = [
	{ id: 16670, title: "Log room", room: 1 },
	{ id: 197502, title: "Research", room: 1 },
	{ id: 267519, title: "Codemode", room: 197502 },
	{ id: 128950, title: "Music Videos", room: 1 },
];

const ARTIFACTS: BoundaryArtifactInput[] = [
	{ id: 17437, title: "Log", room: 16670 },
	{ id: 25243, title: "UI", room: 16670 },
	{ id: 16694, title: "Todos", room: 16670 },
	{ id: 346615, title: "Codemode Theory Paper", room: 267519, path: "/media/codemode-theory-paper.pdf", updatedAt: NOW - 2 * HOUR },
];

test("Slice 1: Global Inner Boundary partitions into 4 canonical lanes and decays idle epics into interior", () => {
	const todos: TodoItem[] = [
		// Open decision gate -> your_move (inline choices)
		{
			id: "deploy-gate",
			text: "Approve remote MCP edge deploy",
			status: "pending",
			owner: 17437,
			gate: "Enable remote MCP edge?",
			choices: ["Enable", "Hold"],
			detail: "All 6 release gates passed.",
			gateAt: NOW - 30 * 60_000,
			created: NOW - 2 * HOUR,
			touched: NOW - 30 * 60_000,
		},
		// Explicit user personal task -> your_move
		{
			id: "lox",
			text: "Work through Crafting Interpreters",
			status: "active",
			who: "max",
			owner: "main",
			due: "2026-12-27", // overdue
			created: NOW - 5 * DAY,
			touched: NOW - 5 * DAY,
		},
		// Parked gate -> your_move (parked: true, sorted after active gates)
		{
			id: "austria",
			text: "Austrian citizenship: order birth certificate",
			status: "pending",
			owner: "main",
			gate: "Tap Ready when you have 10 minutes",
			choices: ["Ready now", "After trip"],
			parked: true,
			gateAt: NOW - 10 * DAY,
			created: NOW - 14 * DAY,
			touched: NOW - 10 * DAY,
		},
		// Live running worker -> in_motion
		{
			id: "todos-boundary",
			text: "Re-engineer #todos as fractal Kanban inner boundary",
			status: "active",
			who: "log",
			owner: 16694,
			created: NOW - HOUR,
			touched: NOW - 10 * 60_000,
		},
		// Open PR with pending deployGate -> in_motion even if touched 14h ago
		{
			id: "scoped-mcp",
			text: "Scoped Log MCP + MCP Events",
			status: "active",
			owner: 17437,
			created: NOW - 3 * DAY,
			touched: NOW - 14 * HOUR,
			prs: [
				{
					repo: "mcembalest/log",
					number: 31,
					head: "7c28912abcdef",
					state: "merged",
					mergeSha: "7c28912abcdef",
					deployGate: { status: "pending", summary: "Gate D parity before remote deploy" },
				},
			],
		},
		// Idle 2-week internal organ epic with stale yesterday CI timestamp -> decays into interior!
		{
			id: "num-records",
			text: "Every number opens its records",
			status: "active",
			who: "log",
			owner: 25243,
			created: NOW - 14 * DAY,
			touched: NOW - 6 * DAY,
		},
		// Someday epic -> interior (someday)
		{
			id: "cwm",
			text: "World model from tasks to configurations",
			status: "active",
			owner: 197502,
			someday: true,
			created: NOW - 19 * DAY,
			touched: NOW - 19 * DAY,
		},
		// Open deliverable explicitly ready for Max's feedback -> ready_for_review
		{
			id: "bitb-s1",
			text: "The Boy in the Bubble: full 3:59 cut (v4), ready for Max's feedback",
			status: "active",
			who: "log",
			owner: 128950,
			created: NOW - 5 * DAY,
			touched: NOW - 4 * DAY,
		},
		// Freshly shipped done todo (<48h) -> ready_for_review
		{
			id: "workers-event-sweep",
			text: "Workers: event-driven job sweep",
			status: "done",
			disposition: "done",
			owner: 17437,
			outcome: "Merged in a2439ca (#135) and live on :4747",
			done: NOW - 2 * HOUR,
			created: NOW - DAY,
			touched: NOW - 2 * HOUR,
		},
		// Old done todo (>48h) -> not in ready_for_review
		{
			id: "ancient-done",
			text: "Old completed work",
			status: "done",
			owner: 17437,
			outcome: "Shipped last week",
			done: NOW - 5 * DAY,
		},
		// Won't do item -> interior (wont_do), never ready_for_review
		{
			id: "drop-idea",
			text: "Abandoned side quest",
			status: "done",
			disposition: "wont_do",
			owner: 16670,
			outcome: "Out of scope",
			done: NOW - HOUR,
		},
	];

	const live: Record<string, LiveLine> = {
		"todos-boundary": { live: true, state: "running", at: NOW - 2 * 60_000, doing: "Building todos/boundary.ts" },
		// Stale yesterday CI timestamp on idle epic must NOT keep num-records in_motion
		"num-records": { live: false, state: "idle", at: NOW - 28 * HOUR, outcome: "DONE" },
	};

	const snap = projectGlobalBoundary({
		todos,
		live,
		rooms: ROOMS,
		artifacts: ARTIFACTS,
		observe: {
			threads: [{ id: 346615, title: "Codemode Theory Paper", state: "placed", lastVisibleAt: new Date(NOW - 5 * 60_000).toISOString() }],
		},
		now: NOW,
	});

	assert.equal(snap.version, 1);
	assert.deepEqual(
		snap.lanes.your_move.map((c) => c.todoId),
		["deploy-gate", "lox", "austria"],
	);
	assert.deepEqual(snap.lanes.your_move[0].gate?.choices, ["Enable", "Hold"]);
	assert.equal(snap.lanes.your_move[1].overdue, true);
	assert.equal(snap.lanes.your_move[2].parked, true);
	assert.equal(snap.counts.gates, 1); // parked gate doesn't inflate open gate count

	// In Motion: live todo + open PR deploy gate + auto-synthesized active Codemode room (and NOT duplicate parent Research!)
	const motionIds = snap.lanes.in_motion.map((c) => c.id);
	assert.ok(motionIds.includes("todo:todos-boundary"));
	assert.ok(motionIds.includes("todo:scoped-mcp"));
	assert.ok(motionIds.includes("room:267519"), "active nested room Codemode surfaces automatically");
	assert.ok(!motionIds.includes("room:197502"), "parent Research does not duplicate active child room Codemode");
	assert.ok(!motionIds.includes("todo:num-records"), "stale 2-week epic decays into interior");
	assert.ok(!motionIds.includes("todo:cwm"), "someday epic stays in interior");

	// Ready for Review: freshly done todo + open ready-for-feedback todo + fresh PDF artifact
	const reviewIds = snap.lanes.ready_for_review.map((c) => c.id);
	assert.ok(reviewIds.includes("todo:workers-event-sweep"));
	assert.ok(reviewIds.includes("todo:bitb-s1"));
	assert.ok(reviewIds.includes("artifact:346615"));
	assert.ok(!reviewIds.includes("todo:ancient-done"));
	assert.ok(!reviewIds.includes("todo:drop-idea"));

	// Interior: decayed quiet epic + someday + won't_do
	const interiorById = new Map(snap.lanes.interior.map((c) => [c.todoId, c.interiorReason]));
	assert.equal(interiorById.get("num-records"), "quiet");
	assert.equal(interiorById.get("cwm"), "someday");
	assert.equal(interiorById.get("drop-idea"), "wont_do");
});

test("Slice 1: Motion decays smoothly back to interior once quiet past motionDecayMs", () => {
	const todo: TodoItem = {
		id: "recent-work",
		text: "Short active sprint",
		status: "active",
		who: "log",
		owner: 17437,
		created: NOW - 10 * HOUR,
		touched: NOW - 2 * HOUR,
	};
	const activeSnap = projectGlobalBoundary({ todos: [todo], rooms: ROOMS, artifacts: ARTIFACTS, now: NOW });
	assert.deepEqual(activeSnap.lanes.in_motion.map((c) => c.todoId), ["recent-work"]);
	assert.equal(activeSnap.lanes.interior.length, 0);

	// Advance time past DEFAULT_MOTION_DECAY_MS (6h)
	const quietSnap = projectGlobalBoundary({
		todos: [todo],
		rooms: ROOMS,
		artifacts: ARTIFACTS,
		now: NOW + DEFAULT_MOTION_DECAY_MS + HOUR,
	});
	assert.equal(quietSnap.lanes.in_motion.length, 0);
	assert.deepEqual(quietSnap.lanes.interior.map((c) => c.todoId), ["recent-work"]);
	assert.equal(quietSnap.lanes.interior[0].interiorReason, "quiet");
});

test("Direct-manipulation actions: quick_add, gate_answer, done, wont_do, pin/quiet/unpin, dismiss_review, start", () => {
	let doc: TodosDoc = {
		items: [
			{
				id: "pick-db",
				text: "Choose vector index",
				status: "pending",
				owner: 17437,
				gate: "Which index?",
				choices: ["SQLite", "DuckDB"],
				gateAt: NOW - HOUR,
				created: NOW - 2 * HOUR,
				touched: NOW - HOUR,
			},
			{
				id: "idle-epic",
				text: "Long-term cleanup",
				status: "active",
				who: "log",
				owner: 25243,
				created: NOW - 10 * DAY,
				touched: NOW - 10 * DAY,
			},
			{
				id: "bitb-s1",
				text: "Cut v4 ready for Max's feedback",
				status: "active",
				owner: 128950,
				created: NOW - 3 * DAY,
				touched: NOW - 2 * DAY,
			},
		],
		rev: 10,
		revs: {},
	};

	// 1. quick_add personal task -> lands immediately in your_move, zero dispatch
	const rAddPersonal = applyBoundaryAction(doc, { action: "quick_add", text: "Renew passport", due: "2027-01-15" }, NOW);
	assert.equal(rAddPersonal.ok, true);
	assert.equal(rAddPersonal.dispatch, undefined);
	assert.equal(rAddPersonal.todoId, "renew-passport");
	doc = rAddPersonal.doc;
	let snap = projectGlobalBoundary({ todos: doc.items, rooms: ROOMS, artifacts: ARTIFACTS, now: NOW });
	assert.ok(snap.lanes.your_move.some((c) => c.todoId === "renew-passport"));

	// 2. quick_add room dispatch -> active item owned by room + dispatch descriptor
	const rAddRoom = applyBoundaryAction(doc, { action: "quick_add", kind: "room", text: "Run ablation sweep", roomId: 267519 }, NOW);
	assert.equal(rAddRoom.ok, true);
	assert.deepEqual(rAddRoom.dispatch, {
		target: 267519,
		kind: "room_dispatch",
		todoId: "run-ablation-sweep",
		text: "Run ablation sweep",
	});
	doc = rAddRoom.doc;
	snap = projectGlobalBoundary({ todos: doc.items, rooms: ROOMS, artifacts: ARTIFACTS, now: NOW });
	assert.ok(snap.lanes.in_motion.some((c) => c.todoId === "run-ablation-sweep"));

	// 3. Inline gate_answer -> marks pending, immediately moves card from your_move -> in_motion, emits dispatch
	const rGate = applyBoundaryAction(doc, { action: "gate_answer", id: "pick-db", choice: "DuckDB" }, NOW);
	assert.equal(rGate.ok, true);
	assert.deepEqual(rGate.dispatch, { target: 17437, kind: "gate_answer", todoId: "pick-db", text: "DuckDB" });
	doc = rGate.doc;
	snap = projectGlobalBoundary({ todos: doc.items, rooms: ROOMS, artifacts: ARTIFACTS, now: NOW });
	assert.ok(!snap.lanes.your_move.some((c) => c.todoId === "pick-db"));
	assert.ok(snap.lanes.in_motion.some((c) => c.todoId === "pick-db" && c.motion?.state === "handling"));

	// 4. pin -> pulls quiet epic onto in_motion; quiet -> pushes it back to interior (quieted)
	const rPin = applyBoundaryAction(doc, { action: "pin", id: "idle-epic" }, NOW);
	assert.equal(rPin.ok, true);
	doc = rPin.doc;
	snap = projectGlobalBoundary({ todos: doc.items, rooms: ROOMS, artifacts: ARTIFACTS, now: NOW });
	assert.ok(snap.lanes.in_motion.some((c) => c.todoId === "idle-epic"));

	const rQuiet = applyBoundaryAction(doc, { action: "quiet", id: "idle-epic" }, NOW);
	assert.equal(rQuiet.ok, true);
	doc = rQuiet.doc;
	snap = projectGlobalBoundary({ todos: doc.items, rooms: ROOMS, artifacts: ARTIFACTS, now: NOW });
	assert.ok(snap.lanes.interior.some((c) => c.todoId === "idle-epic" && c.interiorReason === "quieted"));

	// 5. dismiss_review on open deliverable + synthetic artifact (and re-surfaces if updated later!)
	const rDismissTodo = applyBoundaryAction(doc, { action: "dismiss_review", id: "bitb-s1" }, NOW);
	assert.equal(rDismissTodo.ok, true);
	doc = rDismissTodo.doc;
	const rDismissArt = applyBoundaryAction(doc, { action: "dismiss_review", cardId: "artifact:346615" }, NOW);
	assert.equal(rDismissArt.ok, true);
	doc = rDismissArt.doc;
	snap = projectGlobalBoundary({
		todos: doc.items,
		rooms: ROOMS,
		artifacts: ARTIFACTS,
		dismissedReviews: doc.dismissedReviews,
		now: NOW,
	});
	assert.ok(!snap.lanes.ready_for_review.some((c) => c.todoId === "bitb-s1"));
	assert.ok(!snap.lanes.ready_for_review.some((c) => c.id === "artifact:346615"));

	// When bitb-s1 receives a new update later (touched > reviewDismissedAt), it automatically re-surfaces!
	const updatedItems = merge(doc.items, [{ ...doc.items.find((t) => t.id === "bitb-s1")!, text: "Cut v5 ready for Max's feedback" }], NOW + HOUR);
	const mergedAll = doc.items.map((t) => (t.id === "bitb-s1" ? updatedItems[0] : t));
	snap = projectGlobalBoundary({ todos: mergedAll, rooms: ROOMS, artifacts: ARTIFACTS, dismissedReviews: doc.dismissedReviews, now: NOW + HOUR });
	assert.ok(snap.lanes.ready_for_review.some((c) => c.todoId === "bitb-s1"));

	// 6. wont_do -> sets status:"done", disposition:"wont_do", lands in interior (not ready_for_review)
	const rWont = applyBoundaryAction(doc, { action: "wont_do", id: "idle-epic", reason: "Not needed" }, NOW);
	assert.equal(rWont.ok, true);
	doc = rWont.doc;
	const idleItem = doc.items.find((t) => t.id === "idle-epic")!;
	assert.equal(idleItem.status, "done");
	assert.equal(idleItem.disposition, "wont_do");
	snap = projectGlobalBoundary({ todos: doc.items, rooms: ROOMS, artifacts: ARTIFACTS, now: NOW });
	assert.ok(!snap.lanes.ready_for_review.some((c) => c.todoId === "idle-epic"));
	assert.ok(snap.lanes.interior.some((c) => c.todoId === "idle-epic" && c.interiorReason === "wont_do"));

	// 7. start on a wont_do/pruned item reopens as active and returns start dispatch
	const rStart = applyBoundaryAction(doc, { action: "start", id: "idle-epic" }, NOW + 1000);
	assert.equal(rStart.ok, true);
	assert.equal(rStart.doc.items.find((t) => t.id === "idle-epic")?.status, "active");
	assert.equal(rStart.doc.items.find((t) => t.id === "idle-epic")?.disposition, undefined);
	assert.equal(rStart.dispatch?.kind, "start");

	// 8. done check-off on personal task
	const rDone = applyBoundaryAction(rStart.doc, { action: "done", id: "renew-passport", outcome: "Submitted form" }, NOW + 2000);
	assert.equal(rDone.ok, true);
	const donePassport = rDone.doc.items.find((t) => t.id === "renew-passport")!;
	assert.equal(donePassport.status, "done");
	assert.equal(donePassport.disposition, "done");
	assert.equal(donePassport.outcome, "Submitted form");
});

test("Slice 2: Fractal Room Kanban scopes cleanly to a room subsite with 4 lanes and zero duplicate bookkeeping", () => {
	const todos: TodoItem[] = [
		// Inside Codemode (267519) via artifact 346615 and room 267519
		{
			id: "cm-paper-ship",
			text: "Draft §2 formal semantics",
			status: "done",
			disposition: "done",
			owner: 346615,
			outcome: "Synced in commit 9a8b7c6",
			done: NOW - 4 * HOUR,
		},
		{
			id: "cm-gate",
			text: "Pick benchmark suite for Table 1",
			status: "pending",
			owner: 267519,
			gate: "Run SWE-bench Lite or Terminal-Bench?",
			choices: ["SWE-bench Lite", "Terminal-Bench"],
			gateAt: NOW - HOUR,
		},
		{
			id: "cm-queued",
			text: "Add dual-RLM latency chart",
			status: "pending",
			owner: 267519,
			next: "Plot p50/p95 across 3 circuit depths",
			touched: NOW - 3 * HOUR,
		},
		{
			id: "cm-pruned",
			text: "Compare against legacy v1 harness",
			status: "done",
			disposition: "wont_do",
			owner: 267519,
			outcome: "Superseded by v2",
			done: NOW - DAY,
		},
		{
			id: "cm-someday",
			text: "Publish interactive appendix",
			status: "pending",
			owner: 346615,
			someday: true,
		},
		// Outside Codemode (Log room) -> must NOT leak into Codemode room Kanban
		{
			id: "log-only",
			text: "Unrelated Log room task",
			status: "active",
			owner: 17437,
			touched: NOW - HOUR,
		},
	];

	const roomSnap = projectRoomBoundary({
		roomId: 267519,
		todos,
		rooms: ROOMS,
		artifacts: ARTIFACTS,
		observe: {
			threads: [{ id: 346615, state: "placed", lastVisibleAt: new Date(NOW - 5 * 60_000).toISOString() }],
		},
		commits: [
			// Already covered by cm-paper-ship outcome 9a8b7c6 -> deduplicated!
			{ hash: "9a8b7c61234", subject: "Draft §2 formal semantics", at: NOW - 4 * HOUR, repo: "codemode", roomId: 267519 },
			// Fresh unlinked room commit -> appears automatically in Shipped & Synced!
			{ hash: "deadbeef123", subject: "Tighten proof of Lemma 3", at: NOW - 2 * HOUR, repo: "codemode", roomId: 267519 },
		],
		jobs: [
			{ id: "run-cm-1", name: "Compile LaTeX PDF", from: "346615", outcome: "DONE", end: NOW - HOUR, result: "Built 14-page PDF" },
		],
		now: NOW,
	});

	assert.ok(roomSnap);
	assert.equal(roomSnap.room.id, 267519);
	assert.equal(roomSnap.room.title, "Codemode");
	assert.equal(roomSnap.room.toposHash, "#topos/room/267519");
	assert.deepEqual(
		roomSnap.room.ancestors.map((a) => a.title),
		["Main", "Research"],
	);
	assert.equal(roomSnap.room.activeTurns, 1);

	// Shipped & Synced: done todo + deduplicated extra commit + completed job (no unrelated Log task)
	const shippedIds = roomSnap.lanes.shipped.map((c) => c.id);
	assert.ok(shippedIds.includes("todo:cm-paper-ship"));
	assert.ok(shippedIds.includes("commit:deadbee"));
	assert.ok(!shippedIds.includes("commit:9a8b7c6"), "commit already covered by done todo is deduplicated");
	assert.ok(shippedIds.includes("job:run-cm-1"));
	assert.ok(!shippedIds.some((id) => id.includes("log-only")));

	// Your Review: gate + fresh PDF artifact in subsite
	const reviewIds = roomSnap.lanes.your_review.map((c) => c.id);
	assert.ok(reviewIds.includes("todo:cm-gate"));
	assert.ok(reviewIds.includes("artifact:346615"));

	// Queued Options: cm-queued with one-tap start action
	assert.deepEqual(roomSnap.lanes.queued.map((c) => c.todoId), ["cm-queued"]);
	assert.ok(roomSnap.lanes.queued[0].actions.includes("start"));

	// Pruned / Won't Do: wont_do + someday
	const prunedIds = roomSnap.lanes.pruned.map((c) => c.todoId);
	assert.ok(prunedIds.includes("cm-pruned"));
	assert.ok(prunedIds.includes("cm-someday"));

	// Unknown room returns undefined
	assert.equal(projectRoomBoundary({ roomId: 999999, todos, rooms: ROOMS, artifacts: ARTIFACTS, now: NOW }), undefined);
});

test("merge() preserves disposition, boundary, and reviewDismissedAt without bumping touched on dismissal", () => {
	const initial: TodoItem[] = [
		{
			id: "t1",
			text: "Ship feature",
			status: "done",
			disposition: "done",
			done: NOW - HOUR,
			created: NOW - DAY,
			touched: NOW - HOUR,
		},
	];
	// Stamping reviewDismissedAt keeps touched unchanged
	const afterDismiss = merge(initial, [{ id: "t1", text: "Ship feature", status: "done", reviewDismissedAt: NOW }], NOW);
	assert.equal(afterDismiss[0].reviewDismissedAt, NOW);
	assert.equal(afterDismiss[0].touched, NOW - HOUR);
	assert.equal(afterDismiss[0].disposition, "done");

	// Reopening clears disposition automatically
	const reopened = merge(
		[{ id: "t2", text: "Dropped", status: "done", disposition: "wont_do", done: NOW - HOUR, created: NOW - DAY, touched: NOW - HOUR }],
		[{ id: "t2", text: "Dropped", status: "pending" }],
		NOW,
	);
	assert.equal(reopened[0].status, "pending");
	assert.equal(reopened[0].disposition, undefined);
	assert.equal(DEFAULT_REVIEW_WINDOW_MS, 48 * HOUR);

	// scope is preserved when omitted and cleared on explicit null
	const scoped = merge([], [{ id: "t3", text: "Core goal", status: "active", scope: "goal" }], NOW);
	assert.equal(scoped[0].scope, "goal");
	const kept = merge(scoped, [{ id: "t3", text: "Core goal", status: "active" }], NOW + HOUR);
	assert.equal(kept[0].scope, "goal");
	const cleared = merge(kept, [{ id: "t3", text: "Core goal", status: "active", scope: null }], NOW + 2 * HOUR);
	assert.equal(cleared[0].scope, undefined);
});

test("Goal Engine: false-positive ownerActive spam is suppressed for shared Main/organ threads, while todo-scoped and dedicated project motion surfaces", () => {
	const rooms = [
		{ id: 100, title: "Log room", room: 1 },
		{ id: 200, title: "Research", room: 1 },
		{ id: 210, title: "Leibnix", room: 200 },
	];
	const artifacts = [
		{ id: 101, title: "UI", room: 100, type: "markdown" },
		{ id: 102, title: "Log", room: 100, type: "markdown" },
		{ id: 211, title: "Leibnix memo", room: 210, type: "markdown", updatedAt: NOW - 4 * DAY },
	];
	const todos: TodoItem[] = [
		// Untouched todos owned by Main (1) and UI (101) — must NOT enter in_motion when Main/UI are busy!
		{ id: "tidy-places", text: "Reorganize places", status: "active", owner: "main", touched: NOW - 3 * DAY },
		{ id: "ui-coherence", text: "Daily UI sweep", status: "active", owner: 101, touched: NOW - 2 * DAY },
		{ id: "num-records", text: "Clickable numbers", status: "active", owner: 101, touched: NOW - 5 * DAY },
		// System todo with a real todo-scoped live worker -> DOES enter in_motion
		{ id: "fix-log", text: "Clean repo", status: "active", owner: 102, touched: NOW - 4 * DAY },
		// Dedicated single-todo project room (Leibnix 210) running -> DOES enter in_motion
		{ id: "leibnix", text: "Leibnix OS experiments", status: "active", owner: 210, touched: NOW - 4 * DAY },
	];
	const live: Record<string, LiveLine> = {
		"fix-log": { live: true, state: "running", doing: "Running typecheck", at: NOW - 60_000 },
	};
	const observe = {
		threads: [
			{ id: 1, title: "Main", state: "placed" },
			{ id: 101, title: "UI", state: "placed" },
			{ id: 102, title: "Log", state: "placed" },
			{ id: 210, title: "Leibnix", state: "placed" },
		],
		workers: [{ id: "w-ui", owner: 101, outcome: "running", ageMs: 10_000 }],
	};

	const snap = projectGlobalBoundary({
		todos,
		live,
		observe,
		rooms,
		artifacts,
		systemRoomIds: [100],
		now: NOW,
	});

	const motionIds = snap.lanes.in_motion.map((c) => c.todoId).filter(Boolean);
	assert.ok(!motionIds.includes("tidy-places"), "busy Main must not falsely mark untouched Main todos in_motion");
	assert.ok(!motionIds.includes("ui-coherence"), "busy UI organ must not falsely mark untouched UI todos in_motion");
	assert.ok(!motionIds.includes("num-records"), "busy UI organ must not falsely mark untouched UI todos in_motion");
	assert.ok(motionIds.includes("fix-log"), "todo-scoped live worker keeps todo in_motion");
	assert.ok(motionIds.includes("leibnix"), "dedicated single-todo project room keeps todo in_motion");

	for (const c of snap.lanes.in_motion) {
		assert.notEqual(c.motion?.label, "Owner thread active");
	}

	// Verify scope classification: Log room + plumbing ids are "system", Leibnix is "goal"
	const byCardId = new Map([...snap.lanes.in_motion, ...snap.lanes.interior].map((c) => [c.todoId, c]));
	assert.equal(byCardId.get("tidy-places")?.scope, "system");
	assert.equal(byCardId.get("ui-coherence")?.scope, "system");
	assert.equal(byCardId.get("fix-log")?.scope, "system");
	assert.equal(byCardId.get("leibnix")?.scope, "goal");
	assert.ok(snap.counts.system >= 4);

	// Room Kanban also suppresses false ownerActive inMotion on shared organ rooms
	const logRoomSnap = projectRoomBoundary({
		roomId: 100,
		todos,
		live,
		observe,
		rooms,
		artifacts,
		systemRoomIds: [100],
		now: NOW,
	});
	assert.ok(logRoomSnap);
	assert.equal(logRoomSnap.room.scope, "system");
	const uiCard = logRoomSnap.lanes.queued.find((c) => c.todoId === "ui-coherence");
	assert.equal(uiCard?.inMotion, false);
	const fixCard = logRoomSnap.lanes.queued.find((c) => c.todoId === "fix-log");
	assert.equal(fixCard?.inMotion, true);
});

test("Goal Engine: synthesizes first-class Goals from goals/index + active project rooms + goal todos with honest movement, links, and 1-tap advance", () => {
	const rooms = [
		{ id: 100, title: "Log room", room: 1 },
		{ id: 200, title: "Research", room: 1 },
		{ id: 210, title: "Codemode", room: 200 },
		{ id: 211, title: "Context Allocation", room: 210 }, // Depth 3 sub-room rolls up into Codemode
		{ id: 220, title: "Leibnix", room: 200 },
		{ id: 300, title: "Music Videos", room: 1 },
		{ id: 310, title: "Graceland", room: 300 },
	];
	const artifacts = [
		{ id: 102, title: "Log", room: 100, type: "markdown", path: "~/Artifacts/Log/Log.md", updatedAt: NOW - 2 * HOUR },
		{ id: 212, title: "Paper Draft", room: 210, type: "markdown", path: "~/Code/cm/paper.md", updatedAt: NOW - HOUR },
		{ id: 221, title: "Leibnix memo", room: 220, type: "markdown", path: "~/Artifacts/Research/Leibnix.md", updatedAt: NOW - 5 * DAY },
		{ id: 311, title: "Track 5", room: 310, type: "markdown", updatedAt: NOW - 30 * 60_000 },
	];
	const sheaf = {
		root: 1,
		nodes: [
			{ id: 1, title: "Main", home: null, room: true, state: "working", lastAt: NOW - 10_000 },
			{ id: 100, title: "Log room", home: 1, room: true, state: "idle", lastAt: NOW - HOUR },
			{ id: 200, title: "Research", home: 1, room: true, state: "idle", lastAt: NOW - HOUR },
			{ id: 210, title: "Codemode", home: 200, room: true, state: "idle", turnCount: 120, lastAt: NOW - HOUR },
			{ id: 211, title: "Context Allocation", home: 210, room: true, state: "idle", turnCount: 7, lastAt: NOW - 2 * HOUR },
			{ id: 220, title: "Leibnix", home: 200, room: true, state: "idle", turnCount: 25, lastAt: NOW - 5 * DAY },
			{ id: 300, title: "Music Videos", home: 1, room: true, state: "idle", lastAt: NOW - 30 * 60_000 },
			{ id: 310, title: "Graceland", home: 300, room: true, state: "idle", turnCount: 80, lastAt: NOW - 30 * 60_000 },
		],
	};
	const goalsMarkdown = [
		"# Goals",
		"",
		"- **Log: Personal log and design** (artifact 102).",
		"  - **Log lives primarily as a design, not a codebase**.",
		"- **Austrian citizenship** — life goal. Todo: austria.",
		"- **Leibnix: the best possible OS** — tailor the OS for any job.",
		"- **Start a newspaper called The Charitable Reader** — life goal, no details yet.",
	].join("\n");

	const todos: TodoItem[] = [
		{
			id: "austria",
			text: "Austrian citizenship: make real progress",
			status: "pending",
			owner: "main",
			gate: "Tap Ready when you have 10 minutes",
			choices: ["Ready now", "Later"],
			gateAt: NOW - 3 * DAY,
			touched: NOW - 3 * DAY,
		},
		{
			id: "leibnix",
			text: "Leibnix OS experiments",
			status: "active",
			owner: 220,
			next: "Run 500-crash benchmark in cel 1.111",
			touched: NOW - 5 * DAY,
		},
		{
			id: "bitb-s1",
			text: "The Boy in the Bubble v4, ready for Max's feedback",
			status: "active",
			owner: 300,
			next: "Watch v4 and steer",
			touched: NOW - 4 * DAY,
		},
		{
			id: "fix-log-ts",
			text: "Pay down TS debt",
			status: "active",
			owner: 102,
			touched: NOW - 3 * DAY,
		},
	];

	const snap = projectGlobalBoundary({
		todos,
		rooms,
		artifacts,
		sheaf,
		goalsMarkdown,
		systemRoomIds: [100],
		now: NOW,
	});

	const byGoalId = new Map(snap.goals.map((g) => [g.id, g]));
	// Depth-2 project rooms surface; Depth-3 sub-room & Depth-1 containers do not duplicate as separate goals
	assert.ok(byGoalId.has("goal:room:210"), "Codemode Depth-2 room surfaces as a first-class Goal");
	assert.ok(!byGoalId.has("goal:room:211"), "Depth-3 sub-room rolls up into Codemode");
	assert.ok(!byGoalId.has("goal:room:200"), "Depth-1 container Research does not duplicate Codemode/Leibnix");
	assert.ok(byGoalId.has("goal:room:220"), "Leibnix room merges with memory seed + leibnix todo");
	assert.ok(byGoalId.has("goal:todo:austria"), "Austrian citizenship merges with austria todo");
	assert.ok(byGoalId.has("goal:todo:bitb-s1"), "bitb-s1 surfaces as standalone goal");
	assert.ok(byGoalId.has("goal:room:100"), "Log-as-design seeded from memory surfaces cleanly");
	assert.ok(byGoalId.has("goal:mem:start-a-newspaper-called-the-charita"), "Memory-only life goal surfaces as someday");
	assert.ok(!byGoalId.has("goal:todo:fix-log-ts"), "Internal system plumbing todo does not crowd Goals");

	// Austria has open unparked gate -> needs_you, inline gate, advance disabledReason points to gate
	const austriaGoal = byGoalId.get("goal:todo:austria")!;
	assert.equal(austriaGoal.status, "needs_you");
	assert.ok(austriaGoal.gate);
	assert.equal(austriaGoal.nextMove.who, "max");
	assert.ok(austriaGoal.advance.disabledReason);

	// Codemode is in_motion with redundant jump links (thread, artifact, room_todos, room_topos)
	const cmGoal = byGoalId.get("goal:room:210")!;
	assert.equal(cmGoal.status, "in_motion");
	assert.equal(cmGoal.primaryArtifactId, 212);
	const cmLinkKinds = new Set(cmGoal.links.map((l) => l.kind));
	assert.ok(cmLinkKinds.has("thread") && cmLinkKinds.has("artifact") && cmLinkKinds.has("room_todos") && cmLinkKinds.has("room_topos"));

	// Leibnix is stalled (5d old) with concrete nextMove and 1-tap advance to room 220
	const leibGoal = byGoalId.get("goal:room:220")!;
	assert.equal(leibGoal.status, "stalled");
	assert.equal(leibGoal.stalledDays, 5);
	assert.equal(leibGoal.advance.target, 220);
	assert.match(leibGoal.advance.prompt, /500-crash/);

	// bitb-s1 does NOT borrow Graceland's Track 5 artifact or activity
	const bitbGoal = byGoalId.get("goal:todo:bitb-s1")!;
	assert.equal(bitbGoal.status, "ready_for_review");
	assert.notEqual(bitbGoal.primaryArtifactId, 311);
	assert.equal(bitbGoal.lastRealMoveAt, NOW - 4 * DAY);

	// Room Kanban carries its goal header
	const cmRoomSnap = projectRoomBoundary({
		roomId: 210,
		todos,
		rooms,
		artifacts,
		sheaf,
		goalsMarkdown,
		systemRoomIds: [100],
		now: NOW,
	});
	assert.equal(cmRoomSnap?.goal?.id, "goal:room:210");
	assert.equal(cmRoomSnap?.goal?.advance.target, 210);
});

test("Direct-manipulation advance action handles both todo-backed and room-backed goals", () => {
	const doc: TodosDoc = {
		rev: 10,
		items: [
			{ id: "leibnix", text: "Leibnix OS experiments", status: "pending", owner: 220, someday: true, next: "Run Exp 1" },
		],
	};

	// 1. Todo-backed advance activates todo, clears someday, and returns dispatch
	const r1 = applyBoundaryAction(
		doc,
		{ action: "advance", id: "leibnix", goalId: "goal:room:220", roomId: 220 },
		NOW,
	);
	assert.equal(r1.ok, true);
	assert.equal(r1.changed, true);
	assert.equal(r1.doc.items[0].status, "active");
	assert.equal(r1.doc.items[0].someday, undefined);
	assert.equal(r1.dispatch?.kind, "advance");
	assert.equal(r1.dispatch?.target, 220);
	assert.equal(r1.dispatch?.todoId, "leibnix");
	assert.equal(r1.dispatch?.text, "Run Exp 1");

	// 2. Room-backed goal advance (no todo) dispatches cleanly without mutating TodosDoc
	const r2 = applyBoundaryAction(
		r1.doc,
		{ action: "advance", goalId: "goal:room:210", roomId: 210, target: 210, prompt: "Draft §3 of Codemode paper" },
		NOW + 1000,
	);
	assert.equal(r2.ok, true);
	assert.equal(r2.changed, false);
	assert.equal(r2.dispatch?.kind, "advance");
	assert.equal(r2.dispatch?.target, 210);
	assert.equal(r2.dispatch?.goalId, "goal:room:210");
	assert.equal(r2.dispatch?.text, "Draft §3 of Codemode paper");

	// 3. Personal quick_add defaults to scope: "goal"
	const r3 = applyBoundaryAction(
		r2.doc,
		{ action: "quick_add", text: "Call embassy about apostille", kind: "personal" },
		NOW + 2000,
	);
	assert.equal(r3.ok, true);
	assert.equal(r3.doc.items.find((t) => t.id === r3.todoId)?.scope, "goal");
});

test("Parked gate goal keeps max as nextMove owner, names parked gate in bottleneck, and guards 1-tap advance", () => {
	const snap = projectGlobalBoundary({
		todos: [
			{
				id: "austria",
				text: "Austrian citizenship: make real progress",
				status: "pending",
				owner: "main",
				who: "log",
				next: "On Ready now, main runs vitalchek-fill.sh",
				gate: "Birth certificate (Austria): tap Ready when you have 10 minutes",
				choices: ["Ready now", "Placed it", "After the trip"],
				gateAt: NOW - 18 * DAY,
				parked: true,
			},
		],
		rooms: [],
		artifacts: [],
		goalsMarkdown: "- **Austrian citizenship** — life goal. Todo: austria.\n",
		now: NOW,
	});
	const g = snap.goals.find((x) => x.id === "goal:todo:austria")!;
	assert.ok(g);
	assert.equal(g.status, "stalled");
	assert.equal(g.counts.gates, 0);
	assert.equal(g.nextMove.who, "max");
	assert.match(g.nextMove.text, /Birth certificate/);
	assert.match(g.bottleneck ?? "", /Parked gate \(18d\): Birth certificate/);
	assert.equal(g.advance.disabledReason, "Choose an option on the parked gate above");
});

test("Global boundary folds active descendant sub-rooms into surviving parent room motion", () => {
	const snap = projectGlobalBoundary({
		todos: [],
		rooms: [
			{ id: 300, title: "Graceland", room: 1 },
			{ id: 301, title: "Track 1", room: 300 },
			{ id: 302, title: "Track 2", room: 300 },
			{ id: 400, title: "Research", room: 1 },
			{ id: 401, title: "Codemode", room: 400 },
		],
		artifacts: [],
		sheaf: {
			nodes: [
				{ id: 300, title: "Graceland", home: 1, room: true, lastAt: NOW - 10 * 60_000 },
				{ id: 301, title: "Track 1", home: 300, room: true, lastAt: NOW - 5 * 60_000 },
				{ id: 302, title: "Track 2", home: 300, room: true, lastAt: NOW - 8 * 60_000 },
				// Research has no direct motion, only child Codemode does
				{ id: 400, title: "Research", home: 1, room: true, lastAt: NOW - 48 * 3600_000 },
				{ id: 401, title: "Codemode", home: 400, room: true, lastAt: NOW - 15 * 60_000 },
			],
		},
		now: NOW,
	});
	const motionIds = snap.lanes.in_motion.map((c) => c.id);
	assert.ok(motionIds.includes("room:300"), "surviving parent Graceland stays on global boundary");
	assert.ok(!motionIds.includes("room:301"), "child Track 1 folds into Graceland");
	assert.ok(!motionIds.includes("room:302"), "child Track 2 folds into Graceland");
	assert.ok(!motionIds.includes("room:400"), "passive umbrella Research defers to Codemode");
	assert.ok(motionIds.includes("room:401"), "active child Codemode surfaces when parent is quiet");
	const graceland = snap.lanes.in_motion.find((c) => c.id === "room:300")!;
	assert.match(graceland.subtitle ?? "", /2 active sub-rooms/);
});
