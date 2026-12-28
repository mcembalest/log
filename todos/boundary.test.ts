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
});
