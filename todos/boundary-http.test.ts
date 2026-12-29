import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { sheaf, SheafRoomNotFoundError } from "../explorer/sheaf.ts";
import { observe } from "../server/observe.ts";
import { applyBoundaryCommitOnDoc, boundaryView, parseBoundaryAction } from "./boundary-http.ts";
import type { BoundaryDispatch, GlobalBoundarySnapshot, RoomBoundarySnapshot } from "./boundary.ts";
import type { JobRecord, TodosDoc } from "./todos.ts";

type FakeRes = {
	status: number;
	headers: Record<string, string>;
	body: string;
	setHeader: (k: string, v: string) => void;
	writeHead: (code: number, headers?: Record<string, string>) => FakeRes;
	end: (chunk?: string) => FakeRes;
};

const makeRes = (): FakeRes => {
	const r: FakeRes = {
		status: 200,
		headers: {},
		body: "",
		setHeader(k, v) {
			r.headers[k.toLowerCase()] = v;
		},
		writeHead(code, headers) {
			r.status = code;
			if (headers) {
				for (const [k, v] of Object.entries(headers)) r.headers[k.toLowerCase()] = v;
			}
			return r;
		},
		end(chunk) {
			if (chunk) r.body += chunk;
			return r;
		},
	};
	return r;
};

const makeReq = (method: string, path: string): IncomingMessage =>
	({ method, url: path, headers: {} }) as IncomingMessage;

const callRoute = async (
	handler: ReturnType<typeof boundaryView>["handle"],
	method: string,
	path: string,
	payload?: unknown,
) => {
	const req = makeReq(method, path);
	const res = makeRes();
	const url = new URL(`http://127.0.0.1:4747${path}`);
	const rawBody =
		payload === undefined ? "" : typeof payload === "string" ? payload : JSON.stringify(payload);
	const handled = await handler(req, res as unknown as ServerResponse, url, {
		json: (_q, s, v) => {
			s.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(v));
		},
		body: async () => rawBody,
	});
	return {
		handled,
		status: res.status,
		headers: res.headers,
		json: res.body ? JSON.parse(res.body) : undefined,
	};
};

test("parseBoundaryAction validates every BoundaryAction variant and rejects invalid inputs", () => {
	assert.equal(parseBoundaryAction(null).ok, false);
	assert.equal(parseBoundaryAction({}).ok, false);
	assert.equal(parseBoundaryAction({ action: "nope" }).ok, false);
	assert.equal(parseBoundaryAction({ action: "quick_add", text: "   " }).ok, false);
	assert.equal(parseBoundaryAction({ action: "quick_add", text: "ok", kind: "bogus" }).ok, false);
	assert.equal(parseBoundaryAction({ action: "quick_add", text: "ok", roomId: -5 }).ok, false);
	assert.equal(parseBoundaryAction({ action: "gate_answer", id: "t1" }).ok, false);
	assert.equal(parseBoundaryAction({ action: "dismiss_review" }).ok, false);

	const qa = parseBoundaryAction({ action: "quick_add", text: "Ship slice 1", kind: "room", roomId: 16670, priority: true });
	assert.equal(qa.ok, true);
	if (qa.ok && qa.value.action === "quick_add") {
		assert.equal(qa.value.roomId, 16670);
		assert.equal(qa.value.priority, true);
	}

	const dr = parseBoundaryAction({ action: "dismiss_review", cardId: "artifact:42" });
	assert.equal(dr.ok, true);
});

test("boundaryView routes GET /api/todos/boundary, /room/:id, POST /action with SWR + invalidation and leaves /api/todos untouched", async () => {
	const NOW = Date.parse("2026-12-28T15:00:00Z");
	let clock = NOW;
	const doc: TodosDoc = {
		rev: 5,
		revs: {},
		items: [
			{
				id: "gate-1",
				text: "Approve deploy",
				status: "active",
				owner: 17437,
				gate: "Ship now?",
				choices: ["Yes", "Later"],
				gateAt: NOW - 60_000,
				touched: NOW - 60_000,
			},
			{
				id: "done-1",
				text: "Land boundary projection",
				status: "done",
				disposition: "done",
				owner: 16694,
				outcome: "Merged PR #142 e83ecba",
				done: NOW - 300_000,
				touched: NOW - 300_000,
			},
		],
	};
	const rooms = [{ id: 16670, title: "Log room", home: 1 }];
	const artifacts = [
		{ id: 17437, title: "Log", home: 16670, type: "markdown", updatedAt: NOW - 120_000 },
		{ id: 16694, title: "Todos", home: 16670, type: "markdown", updatedAt: NOW - 120_000 },
		{ id: 99001, title: "Paper.pdf", home: 16670, type: "code", path: "/tmp/paper.pdf", updatedAt: NOW - 120_000 },
	];
	const jobs: JobRecord[] = [
		{ id: "run-1", from: "17437", outcome: "DONE", name: "Build routes", end: NOW - 180_000 },
	];

	let sheafCalls = 0;
	let observeCalls = 0;
	const dispatches: BoundaryDispatch[] = [];

	const view = boundaryView({
		root: 1,
		todos: () => doc.items,
		dismissedReviews: () => doc.dismissedReviews,
		jobs: () => jobs,
		rooms: () => rooms,
		artifacts: () => artifacts,
		now: () => clock,
		observe: () => {
			observeCalls++;
			return {
				threads: [{ id: 17437, title: "Log", state: "placed", lastVisibleAt: new Date(clock).toISOString() }],
				workers: [],
			};
		},
		sheaf: ({ room }) => {
			sheafCalls++;
			if (room !== undefined && room !== 1 && room !== 16670) {
				throw new SheafRoomNotFoundError(room);
			}
			return {
				root: 1,
				nodes: [
					{ id: 1, title: "Main", home: null, room: true, state: "done", lastAt: clock - 10_000 },
					{ id: 16670, title: "Log room", home: 1, room: true, state: "working", lastAt: clock - 10_000 },
					{ id: 17437, title: "Log", home: 16670, room: false, state: "working", lastAt: clock - 10_000 },
					{ id: 16694, title: "Todos", home: 16670, room: false, state: "done", lastAt: clock - 60_000 },
				],
				workers: [],
			};
		},
		commitAction: async (action, now) => applyBoundaryCommitOnDoc(doc, action, now, 1),
		dispatch: async (d) => {
			dispatches.push(d);
			return true;
		},
	});

	// Non-boundary routes must fall through untouched.
	assert.equal((await callRoute(view.handle, "GET", "/api/todos")).handled, false);
	assert.equal((await callRoute(view.handle, "GET", "/api/todos/gate-1")).handled, false);
	assert.equal((await callRoute(view.handle, "POST", "/api/todos/gate-1/priority", { priority: true })).handled, false);

	// 1. Global boundary GET (miss -> hit -> fresh miss).
	const r1 = await callRoute(view.handle, "GET", "/api/todos/boundary");
	assert.equal(r1.handled, true);
	assert.equal(r1.status, 200);
	assert.match(r1.headers["server-timing"] ?? "", /desc="miss"/);
	const snap1 = r1.json as GlobalBoundarySnapshot;
	assert.equal(snap1.version, 1);
	assert.equal(snap1.lanes.your_move.some((c) => c.todoId === "gate-1"), true);
	assert.equal(snap1.lanes.ready_for_review.some((c) => c.todoId === "done-1"), true);
	assert.equal(snap1.rooms.some((rm) => rm.roomId === 16670), true);
	assert.equal(sheafCalls, 1);
	assert.equal(observeCalls, 1);

	const r2 = await callRoute(view.handle, "GET", "/api/todos/boundary");
	assert.equal(r2.status, 200);
	assert.match(r2.headers["server-timing"] ?? "", /desc="hit"/);
	assert.equal(sheafCalls, 1);

	const r3 = await callRoute(view.handle, "GET", "/api/todos/boundary?fresh=1");
	assert.equal(r3.status, 200);
	assert.match(r3.headers["server-timing"] ?? "", /desc="miss"/);
	assert.equal(sheafCalls, 2);

	const badDays = await callRoute(view.handle, "GET", "/api/todos/boundary?days=999");
	assert.equal(badDays.status, 400);

	// 2. Room boundary GET (valid + invalid id + unknown room).
	const rmOk = await callRoute(view.handle, "GET", "/api/todos/boundary/room/16670");
	assert.equal(rmOk.status, 200);
	const roomSnap = rmOk.json as RoomBoundarySnapshot;
	assert.equal(roomSnap.room.id, 16670);
	assert.equal(roomSnap.room.toposHash, "#topos/room/16670");
	assert.equal(roomSnap.lanes.your_review.some((c) => c.todoId === "gate-1"), true);
	assert.equal(roomSnap.lanes.shipped.some((c) => c.todoId === "done-1"), true);
	assert.equal(roomSnap.lanes.shipped.some((c) => c.id === "job:run-1"), true);

	const rmBad = await callRoute(view.handle, "GET", "/api/todos/boundary/room/abc");
	assert.equal(rmBad.status, 400);
	const rmMissing = await callRoute(view.handle, "GET", "/api/todos/boundary/room/999999");
	assert.equal(rmMissing.status, 404);
	assert.equal(rmMissing.json.error, "unknown_room");

	// 3. POST /api/todos/boundary/action: gate_answer invalidates cache and dispatches.
	const actGate = await callRoute(view.handle, "POST", "/api/todos/boundary/action", {
		action: "gate_answer",
		id: "gate-1",
		choice: "Yes",
	});
	assert.equal(actGate.status, 200);
	assert.equal(actGate.json.ok, true);
	assert.equal(actGate.json.dispatched, true);
	assert.equal(actGate.json.rev, 6);
	assert.equal(dispatches.length, 1);
	assert.equal(dispatches[0].kind, "gate_answer");
	assert.equal(dispatches[0].text, "Yes");

	// Cache invalidated immediately without ?fresh=1.
	const afterGate = await callRoute(view.handle, "GET", "/api/todos/boundary");
	assert.match(afterGate.headers["server-timing"] ?? "", /desc="miss"/);
	assert.equal((afterGate.json as GlobalBoundarySnapshot).counts.gates, 0);

	// Synthetic deliverable dismissal persists in doc.dismissedReviews.
	const actDismiss = await callRoute(view.handle, "POST", "/api/todos/boundary/action", {
		action: "dismiss_review",
		cardId: "artifact:99001",
	});
	assert.equal(actDismiss.status, 200);
	assert.equal(typeof doc.dismissedReviews?.["artifact:99001"], "number");

	// Quick-add room dispatch.
	const actAdd = await callRoute(view.handle, "POST", "/api/todos/boundary/action", {
		action: "quick_add",
		text: "Audit mobile tabs",
		kind: "room",
		roomId: 16670,
	});
	assert.equal(actAdd.status, 200);
	assert.equal(actAdd.json.ok, true);
	assert.equal(actAdd.json.dispatched, true);
	assert.equal(dispatches[1].kind, "room_dispatch");
	assert.equal(dispatches[1].target, 16670);

	// Domain error returns 409 (not 404, so clients don't confuse with missing route).
	const actMissingTodo = await callRoute(view.handle, "POST", "/api/todos/boundary/action", {
		action: "done",
		id: "does-not-exist",
	});
	assert.equal(actMissingTodo.status, 409);
	assert.equal(actMissingTodo.json.ok, false);

	// Bad JSON returns 400.
	const actBadJson = await callRoute(view.handle, "POST", "/api/todos/boundary/action", "{not-json");
	assert.equal(actBadJson.status, 400);

	clock += 1000;
});

test("boundaryView composes real sheaf() and observe() against a live SQLite fixture", async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-boundary-http-"));
	try {
		const dbPath = join(dir, "log.sqlite");
		const db = new DatabaseSync(dbPath);
		db.exec(`
			CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, commit_seq INTEGER NOT NULL, record TEXT NOT NULL);
			CREATE TABLE submissions (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL, request_id TEXT, status TEXT NOT NULL, record TEXT NOT NULL);
			CREATE TABLE log_state (store TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (store, key));
			CREATE TABLE runs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, thread TEXT, todo TEXT, place TEXT, status TEXT, started INTEGER, ended INTEGER, cost REAL, result TEXT, checks TEXT, record TEXT NOT NULL, at INTEGER NOT NULL);
			CREATE TABLE blackboard (id INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, key TEXT, from_thread INTEGER NOT NULL, to_thread INTEGER, kind TEXT NOT NULL, text TEXT NOT NULL, payload TEXT, refs TEXT, status TEXT NOT NULL DEFAULT 'open', gate_tier TEXT, gate_p REAL, gate_cost REAL NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, read_at INTEGER);
			CREATE TABLE keys (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL, entry_id INTEGER, name TEXT NOT NULL, kind TEXT, retired INTEGER NOT NULL DEFAULT 0);
		`);
		const now = Date.now();
		db.prepare("INSERT INTO entries (id, conversation_id, commit_seq, record) VALUES (?, ?, ?, ?)").run(
			1,
			1,
			1,
			JSON.stringify({
				id: 1,
				conversationId: 1,
				kind: "log.user",
				data: { text: "hello boundary", at: now - 5_000 },
			}),
		);
		db.prepare(
			"INSERT INTO runs (id, kind, thread, todo, place, status, started, ended, cost, result, checks, record, at) VALUES (?, 'job', '201', NULL, NULL, 'running', ?, NULL, 0, NULL, NULL, ?, ?)",
		).run("run-live-1", now - 3_000, JSON.stringify({ id: "run-live-1", name: "Draft build", from: "201", start: now - 3_000 }), now - 3_000);
		db.close();

		const doc: TodosDoc = {
			rev: 1,
			items: [
				{ id: "my-task", text: "Review draft", status: "pending", who: "max", owner: "main", touched: now - 10_000 },
			],
		};
		const rooms = [{ id: 200, title: "Research", home: 1 }];
		const items = [{ id: 201, title: "Paper", home: 200, type: "markdown", updatedAt: now - 5_000, at: now - 5_000 }];

		const view = boundaryView({
			root: 1,
			todos: () => doc.items,
			dismissedReviews: () => doc.dismissedReviews,
			jobs: () => [],
			rooms: () => rooms,
			artifacts: () => items,
			observe: (t) => observe({ threads: true, workers: true }, { home: dir, now: t }),
			sheaf: ({ days, room }) => sheaf({ dbPath, home: dir, rooms, items, todos: doc.items, days, root: 1, ...(room !== undefined ? { room } : {}) }),
			commitAction: async (action, t) => applyBoundaryCommitOnDoc(doc, action, t, 1),
		});

		const g = await callRoute(view.handle, "GET", "/api/todos/boundary");
		assert.equal(g.status, 200);
		const snap = g.json as GlobalBoundarySnapshot;
		assert.equal(snap.lanes.your_move.some((c) => c.todoId === "my-task"), true);

		const r = await callRoute(view.handle, "GET", "/api/todos/boundary/room/200");
		assert.equal(r.status, 200);
		const roomSnap = r.json as RoomBoundarySnapshot;
		assert.equal(roomSnap.room.id, 200);
		assert.ok(roomSnap.room.activeWorkers >= 1, "live SheafWorker.thread should count toward room activeWorkers");

		const missing = await callRoute(view.handle, "GET", "/api/todos/boundary/room/9999");
		assert.equal(missing.status, 404);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("boundaryView parses advance action, propagates goalsMarkdown/systemRoomIds, and returns truthful dispatched receipt", async () => {
	const now = 1_798_600_000_000;
	const doc: TodosDoc = {
		rev: 1,
		items: [
			{ id: "leibnix", text: "Leibnix experiments", status: "pending", owner: 220, next: "Run Exp 1", touched: now - 3 * 86_400_000 },
		],
	};

	// parseBoundaryAction validates advance payloads
	assert.equal(parseBoundaryAction({ action: "advance" }).ok, false);
	assert.equal(parseBoundaryAction({ action: "advance", roomId: 220 }).ok, false);
	const parsed = parseBoundaryAction({ action: "advance", roomId: 220, goalId: "goal:room:220", prompt: "Run Exp 1" });
	assert.equal(parsed.ok, true);

	let shouldSucceed = true;
	const dispatchedCalls: unknown[] = [];
	const view = boundaryView({
		root: 1,
		todos: () => doc.items,
		jobs: () => [],
		rooms: () => [
			{ id: 100, title: "Log room", home: 1 },
			{ id: 200, title: "Research", home: 1 },
			{ id: 220, title: "Leibnix", home: 200 },
		],
		artifacts: () => [],
		goalsMarkdown: () => "- **Leibnix: best possible OS** — tailor OS per job.",
		systemRoomIds: () => [100],
		observe: () => ({ threads: [], workers: [] }),
		sheaf: () => ({ root: 1, nodes: [] }),
		commitAction: async (action, t) => applyBoundaryCommitOnDoc(doc, action, t, 1),
		dispatch: async (d) => {
			dispatchedCalls.push(d);
			if (!shouldSucceed) throw new Error("target unavailable");
			return true;
		},
		now: () => now,
	});

	const snapRes = await callRoute(view.handle, "GET", "/api/todos/boundary");
	assert.equal(snapRes.status, 200);
	const snap = snapRes.json as GlobalBoundarySnapshot;
	assert.ok(snap.goals.some((g) => g.id === "goal:room:220" && g.source.includes("memory")));

	// Confirmed dispatch returns dispatched: true + dispatchTarget
	const okAdv = await callRoute(view.handle, "POST", "/api/todos/boundary/action", {
		action: "advance",
		id: "leibnix",
		goalId: "goal:room:220",
		roomId: 220,
	});
	assert.equal(okAdv.status, 200);
	assert.equal((okAdv.json as Record<string, unknown>).ok, true);
	assert.equal((okAdv.json as Record<string, unknown>).dispatched, true);
	assert.equal((okAdv.json as Record<string, unknown>).dispatchTarget, 220);
	assert.equal(dispatchedCalls.length, 1);

	// Throwing dispatch preserves truthful dispatched: false receipt (PR #146 semantics)
	shouldSucceed = false;
	const failAdv = await callRoute(view.handle, "POST", "/api/todos/boundary/action", {
		action: "advance",
		goalId: "goal:room:220",
		roomId: 220,
		target: 220,
		prompt: "Retry Exp 1",
	});
	assert.equal(failAdv.status, 200);
	assert.equal((failAdv.json as Record<string, unknown>).ok, true);
	assert.equal((failAdv.json as Record<string, unknown>).dispatched, false);
	assert.equal((failAdv.json as Record<string, unknown>).dispatchTarget, 220);
});
