// Fractal Kanban Inner Boundary projection & direct-manipulation reducer for #todos.
// Pure, zero-I/O composition over canonical TodosDoc + liveLines + observe + sheaf + workspace rooms/artifacts.
// Slice 1: Global Inner Boundary (your_move | in_motion | ready_for_review | interior).
// Slice 2: Fractal Room Kanban (shipped | your_review | queued | pruned) scoped to a room subsite.
import { projectTodoPrs, shortSha, type PrProjection } from "./prs.ts";
import {
	lastSeen,
	ownerId,
	ownerOf,
	withPending,
	type JobRecord,
	type LiveLine,
	type TodoBoundary,
	type TodoDisposition,
	type TodoItem,
	type TodoOwner,
	type TodoRetry,
	type TodoScope,
	type TodosDoc,
	type TodoStatus,
} from "./todos.ts";

export const DEFAULT_MOTION_DECAY_MS = 6 * 3_600_000; // 6h: quiet work decays back into interior
export const DEFAULT_REVIEW_WINDOW_MS = 48 * 3_600_000; // 48h: freshly landed deliverables stay reviewable
export const DEFAULT_STALL_MS = 48 * 3_600_000; // 48h: open goals without a real move surface as stalled
export const DISMISSED_REVIEW_TTL_MS = 14 * 86_400_000; // 14d retention for synthetic review dismissals
export const MAX_SYNTHETIC_DELIVERABLES = 4;
export const MAX_ROOM_SHIPPED = 30;
export const DUE_RE = /^\d{4}-\d{2}-\d{2}$/;
const READY_REVIEW_RE = /\bready for (?:(?:max(?:'s)?|your|the user(?:'s)?)\s+)?(?:review|feedback|eyes)\b/i;
export const DELIVERABLE_EXT_RE = /\.(?:pdf|png|jpg|jpeg|webp|mp4|mov|html|svg)$/i;
const SYSTEM_TODO_ID_RE =
	/^(?:fix-log|scoped-mcp|mcp-|loggpt-|mesh-|todos-|ui-|usage-|workers-|audit-listeners|cf-cleanup|tidy-places|providers|browser|anthropic-reauth|queue-steer|threads-design|num-records|how-log-works|explorer-universe|moments-review|codemode-reliability|share-setup|share-writeup|scan-|voice-inbox|local-models|workflows)\b/i;
const SYSTEM_ROOM_TITLE_RE = /^log(?:\s+room)?$/i;

export type BoundaryLane = "your_move" | "in_motion" | "ready_for_review" | "interior";
export type RoomBoundaryLane = "shipped" | "your_review" | "queued" | "pruned";
export type BoundaryCardKind = "todo" | "room_motion" | "deliverable" | "commit" | "job";
export type InteriorReason = "quiet" | "someday" | "quieted" | "wont_do";
export type BoundaryJumpLinkKind =
	| "thread"
	| "artifact"
	| "room_todos"
	| "room_topos"
	| "todo"
	| "pr"
	| "deliverable";
export type BoundaryJumpLink = {
	kind: BoundaryJumpLinkKind;
	label: string;
	hash?: string;
	url?: string;
	targetId?: number;
	todoId?: string;
	path?: string;
};
export type BoundaryGoalStatus =
	| "needs_you"
	| "in_motion"
	| "ready_for_review"
	| "stalled"
	| "queued"
	| "someday";
export type BoundaryGoalSource = "memory" | "room" | "todo";
export type BoundaryGoal = {
	id: string;
	title: string;
	scope: TodoScope;
	status: BoundaryGoalStatus;
	source: BoundaryGoalSource[];
	outcome: string;
	bottleneck?: string;
	nextMove: {
		text: string;
		who: "max" | "log";
		actionable: boolean;
	};
	lastRealMoveAt: number | null;
	lastRealMoveLabel?: string;
	stalledDays?: number;
	roomId?: number;
	roomTitle?: string;
	ownerId?: number;
	ownerLabel?: string;
	primaryTodoId?: string;
	todoIds: string[];
	primaryArtifactId?: number;
	primaryArtifactTitle?: string;
	gate?: BoundaryGateInfo;
	prs?: PrProjection[];
	counts: {
		openTodos: number;
		gates: number;
		liveWorkers: number;
		shipped: number;
		artifacts: number;
	};
	links: BoundaryJumpLink[];
	advance: {
		target: TodoOwner;
		targetLabel: string;
		prompt: string;
		todoId?: string;
		roomId?: number;
		disabledReason?: string;
	};
	priority?: boolean;
};
export type BoundaryCardAction =
	| "gate_answer"
	| "done"
	| "reopen"
	| "wont_do"
	| "pin"
	| "quiet"
	| "unpin"
	| "dismiss_review"
	| "start"
	| "advance"
	| "open"
	| "zoom_room";

export type BoundaryRoomInput = {
	id: number;
	title: string;
	room?: number | null;
};

export type BoundaryArtifactInput = {
	id: number;
	title: string;
	room?: number | null;
	type?: string;
	path?: string;
	updatedAt?: number;
	createdAt?: number;
};

export type BoundaryObserveInput = {
	threads?: ReadonlyArray<{
		id: number;
		title?: string | null;
		state?: string;
		mail?: number | null;
		oldestAskMs?: number | null;
		lastVisibleAt?: string | null;
	}>;
	workers?: ReadonlyArray<{
		id: string;
		owner?: number | null;
		outcome?: string | null;
		model?: string | null;
		commit?: string | null;
		ageMs?: number | null;
		name?: string | null;
		todo?: string | null;
	}>;
};

export type BoundarySheafInput = {
	root?: number;
	nodes?: ReadonlyArray<{
		id: number;
		title: string;
		home: number | null;
		room: boolean;
		type?: string;
		path?: string;
		state?: string;
		stateReason?: string;
		turnCount?: number;
		lastAt?: number | null;
		openTodos?: number;
		gates?: number;
		queuedMail?: number;
		runningWorkers?: number;
		waits?: number;
	}>;
	workers?: ReadonlyArray<{
		id: string;
		from?: number;
		thread?: number;
		started: number;
		ended: number | null;
		status: string;
		name?: string;
		label?: string;
		todo?: string;
		commit?: string;
	}>;
};

export type BoundaryCommitInput = {
	hash: string;
	subject: string;
	at: number;
	repo?: string;
	todoId?: string;
	roomId?: number;
};

export type BoundaryGateInfo = {
	text: string;
	choices: string[];
	detail?: string;
	gateAt?: number;
	retry?: TodoRetry;
	pending?: { text: string; at: number };
	parked?: boolean;
};

export type BoundaryMotionInfo = {
	state: string;
	label: string;
	at: number;
	live: boolean;
	activeTurns: number;
	activeWorkers: number;
	prs?: PrProjection[];
};

export type BoundaryReviewInfo = {
	kind: "done_todo" | "ready_todo" | "artifact";
	summary: string;
	at: number;
	path?: string;
	artifactId?: number;
	commit?: string;
};

export type BoundaryCard = {
	id: string;
	kind: BoundaryCardKind;
	lane: BoundaryLane;
	scope: TodoScope;
	title: string;
	subtitle?: string;
	todoId?: string;
	roomId?: number;
	roomTitle?: string;
	ownerId?: number;
	ownerLabel?: string;
	status?: TodoStatus;
	disposition?: TodoDisposition;
	boundary?: TodoBoundary;
	priority?: boolean;
	someday?: boolean;
	due?: string;
	overdue?: boolean;
	parked?: boolean;
	gate?: BoundaryGateInfo;
	motion?: BoundaryMotionInfo;
	review?: BoundaryReviewInfo;
	interiorReason?: InteriorReason;
	lastRealMoveAt?: number | null;
	links?: BoundaryJumpLink[];
	actions: BoundaryCardAction[];
	updatedAt: number;
};

export type BoundaryRoomSummary = {
	roomId: number;
	title: string;
	scope: TodoScope;
	toposHash: string;
	inMotion: number;
	yourReview: number;
	queued: number;
	shipped: number;
	pruned: number;
	activeTurns: number;
	activeWorkers: number;
	lastAt: number | null;
};

export type GlobalBoundarySnapshot = {
	version: 1;
	at: number;
	decayMs: number;
	reviewWindowMs: number;
	counts: {
		your_move: number;
		in_motion: number;
		ready_for_review: number;
		interior: number;
		gates: number;
		activeRooms: number;
		goals: number;
		goalsNeedsYou: number;
		goalsInMotion: number;
		goalsStalled: number;
		system: number;
	};
	goals: BoundaryGoal[];
	lanes: {
		your_move: BoundaryCard[];
		in_motion: BoundaryCard[];
		ready_for_review: BoundaryCard[];
		interior: BoundaryCard[];
	};
	rooms: BoundaryRoomSummary[];
};

export type RoomCard = Omit<BoundaryCard, "lane"> & {
	lane: RoomBoundaryLane;
	inMotion?: boolean;
	commit?: { hash: string; repo?: string };
	jobId?: string;
};

export type RoomBoundarySnapshot = {
	version: 1;
	at: number;
	room: {
		id: number;
		title: string;
		scope: TodoScope;
		ancestors: { id: number; title: string }[];
		memberCount: number;
		activeTurns: number;
		activeWorkers: number;
		toposHash: string;
	};
	goal?: BoundaryGoal;
	counts: {
		shipped: number;
		your_review: number;
		queued: number;
		pruned: number;
	};
	lanes: {
		shipped: RoomCard[];
		your_review: RoomCard[];
		queued: RoomCard[];
		pruned: RoomCard[];
	};
};

export type GlobalBoundaryInput = {
	todos: readonly TodoItem[];
	live?: Readonly<Record<string, LiveLine>>;
	observe?: BoundaryObserveInput;
	sheaf?: BoundarySheafInput;
	rooms?: readonly BoundaryRoomInput[];
	artifacts?: readonly BoundaryArtifactInput[];
	dismissedReviews?: Readonly<Record<string, number>>;
	goalsMarkdown?: string;
	systemRoomIds?: readonly number[];
	systemOwnerIds?: readonly number[];
	rootId?: number;
	now?: number;
	motionDecayMs?: number;
	reviewWindowMs?: number;
	stallMs?: number;
};

export type RoomBoundaryInput = GlobalBoundaryInput & {
	roomId: number;
	jobs?: readonly JobRecord[];
	commits?: readonly BoundaryCommitInput[];
};

export type BoundaryAction =
	| {
			action: "quick_add";
			text: string;
			kind?: "personal" | "room";
			scope?: TodoScope;
			owner?: TodoOwner;
			roomId?: number;
			due?: string;
			priority?: boolean;
			id?: string;
	  }
	| { action: "gate_answer"; id: string; choice: string }
	| { action: "done"; id: string; outcome?: string }
	| { action: "reopen"; id: string }
	| { action: "wont_do"; id: string; reason?: string }
	| { action: "pin"; id: string }
	| { action: "quiet"; id: string }
	| { action: "unpin"; id: string }
	| { action: "dismiss_review"; id?: string; cardId?: string }
	| { action: "start"; id: string }
	| {
			action: "advance";
			id?: string;
			goalId?: string;
			roomId?: number;
			target?: TodoOwner;
			prompt?: string;
			title?: string;
	  };

export type BoundaryDispatch = {
	target: TodoOwner;
	kind: "gate_answer" | "room_dispatch" | "start" | "advance";
	todoId?: string;
	goalId?: string;
	roomId?: number;
	text: string;
};

export type ApplyBoundaryActionResult = {
	ok: boolean;
	error?: string;
	doc: TodosDoc;
	changed: boolean;
	todoId?: string;
	goalId?: string;
	roomId?: number;
	cardId?: string;
	dispatch?: BoundaryDispatch;
};

// ---- Workspace topology helpers ----

export type PlaceIndex = {
	rootId: number;
	titles: Map<number, string>;
	parentOf: Map<number, number | null>;
	isRoom: Set<number>;
	muted: Set<number>;
	systemNodes: Set<number>;
	activeTurns: Map<number, number>;
	activeWorkers: Map<number, number>;
	lastAt: Map<number, number>;
	nodeState: Map<number, string>;
	artifactById: Map<number, BoundaryArtifactInput>;
	artifactsByRoom: Map<number, BoundaryArtifactInput[]>;
};

const parseIsoMs = (iso: string | null | undefined): number => {
	if (!iso) return 0;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : 0;
};

export const buildPlaceIndex = (input: GlobalBoundaryInput, now: number): PlaceIndex => {
	const rootId = input.rootId ?? input.sheaf?.root ?? 1;
	const titles = new Map<number, string>([[rootId, "Main"]]);
	const parentOf = new Map<number, number | null>([[rootId, null]]);
	const isRoom = new Set<number>([rootId]);
	const muted = new Set<number>();
	const activeTurns = new Map<number, number>();
	const activeWorkers = new Map<number, number>();
	const lastAt = new Map<number, number>();
	const nodeState = new Map<number, string>();
	const artifactById = new Map<number, BoundaryArtifactInput>();
	const artifactsByRoom = new Map<number, BoundaryArtifactInput[]>();

	for (const r of input.rooms ?? []) {
		titles.set(r.id, r.title);
		parentOf.set(r.id, r.room ?? rootId);
		isRoom.add(r.id);
	}
	for (const a of input.artifacts ?? []) {
		artifactById.set(a.id, a);
		if (!titles.has(a.id)) titles.set(a.id, a.title);
		if (!parentOf.has(a.id)) parentOf.set(a.id, a.room ?? rootId);
		const rid = a.room ?? rootId;
		const list = artifactsByRoom.get(rid) ?? [];
		list.push(a);
		artifactsByRoom.set(rid, list);
	}
	for (const n of input.sheaf?.nodes ?? []) {
		titles.set(n.id, n.title);
		parentOf.set(n.id, n.home);
		if (n.room) isRoom.add(n.id);
		if (!n.room && !artifactById.has(n.id)) {
			const syn: BoundaryArtifactInput = {
				id: n.id,
				title: n.title,
				room: n.home,
				...(n.type ? { type: n.type } : {}),
				...(n.path ? { path: n.path } : {}),
				...(typeof n.lastAt === "number" ? { updatedAt: n.lastAt } : {}),
			};
			artifactById.set(n.id, syn);
			const rid = n.home ?? rootId;
			const list = artifactsByRoom.get(rid) ?? [];
			list.push(syn);
			artifactsByRoom.set(rid, list);
		}
		if (n.state) nodeState.set(n.id, n.state);
		if (n.state === "muted") muted.add(n.id);
		if (n.state === "working" || n.state === "placed" || n.state === "queued") {
			activeTurns.set(n.id, Math.max(activeTurns.get(n.id) ?? 0, 1));
		}
		if (n.runningWorkers && n.runningWorkers > 0) {
			activeWorkers.set(n.id, Math.max(activeWorkers.get(n.id) ?? 0, n.runningWorkers));
		}
		if (typeof n.lastAt === "number" && n.lastAt > (lastAt.get(n.id) ?? 0)) {
			lastAt.set(n.id, n.lastAt);
		}
	}
	for (const list of artifactsByRoom.values()) {
		list.sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));
	}
	for (const w of input.sheaf?.workers ?? []) {
		const owner = w.from ?? w.thread;
		if (typeof owner !== "number") continue;
		if (w.ended === null && (w.status === "running" || w.status === "queued" || w.status === "active")) {
			activeWorkers.set(owner, (activeWorkers.get(owner) ?? 0) + 1);
		}
		const ts = w.ended ?? w.started;
		if (ts > (lastAt.get(owner) ?? 0)) lastAt.set(owner, ts);
	}
	for (const th of input.observe?.threads ?? []) {
		if (th.title && !titles.has(th.id)) titles.set(th.id, th.title);
		if (th.state === "placed" || th.state === "queued" || th.state === "unanswered") {
			activeTurns.set(th.id, Math.max(activeTurns.get(th.id) ?? 0, 1));
			nodeState.set(th.id, th.state);
		}
		const vis = parseIsoMs(th.lastVisibleAt);
		if (vis > (lastAt.get(th.id) ?? 0)) lastAt.set(th.id, vis);
	}
	for (const w of input.observe?.workers ?? []) {
		if (typeof w.owner !== "number") continue;
		const running = !w.outcome || /^(running|queued|active|waiting|starting)$/i.test(w.outcome);
		if (running) activeWorkers.set(w.owner, (activeWorkers.get(w.owner) ?? 0) + 1);
		if (typeof w.ageMs === "number" && Number.isFinite(w.ageMs)) {
			const at = Math.max(0, now - w.ageMs);
			if (at > (lastAt.get(w.owner) ?? 0)) lastAt.set(w.owner, at);
		}
	}

	// Build systemNodes (Log system room subsite + explicit system owners).
	const baseIdx: PlaceIndex = {
		rootId,
		titles,
		parentOf,
		isRoom,
		muted,
		systemNodes: new Set<number>(),
		activeTurns,
		activeWorkers,
		lastAt,
		nodeState,
		artifactById,
		artifactsByRoom,
	};
	const sysRoots = new Set<number>(input.systemRoomIds ?? []);
	if (!sysRoots.size) {
		for (const rid of isRoom) {
			if (rid !== rootId && SYSTEM_ROOM_TITLE_RE.test(titles.get(rid) ?? "")) sysRoots.add(rid);
		}
	}
	for (const srid of sysRoots) {
		for (const mid of subsiteOfRoom(srid, baseIdx)) baseIdx.systemNodes.add(mid);
	}
	for (const oid of input.systemOwnerIds ?? []) baseIdx.systemNodes.add(oid);
	return baseIdx;
};

export const enclosingRoomOf = (id: number | undefined, idx: PlaceIndex): number | undefined => {
	if (id === undefined) return undefined;
	if (id === idx.rootId) return idx.rootId;
	const seen = new Set<number>();
	let cur: number | null | undefined = id;
	while (cur != null && !seen.has(cur)) {
		seen.add(cur);
		if (idx.isRoom.has(cur)) return cur;
		cur = idx.parentOf.get(cur);
	}
	return idx.rootId;
};

export const ancestorsOfRoom = (roomId: number, idx: PlaceIndex): { id: number; title: string }[] => {
	const out: { id: number; title: string }[] = [];
	const seen = new Set<number>([roomId]);
	let cur = idx.parentOf.get(roomId);
	while (cur != null && !seen.has(cur)) {
		seen.add(cur);
		out.unshift({ id: cur, title: idx.titles.get(cur) ?? String(cur) });
		cur = idx.parentOf.get(cur);
	}
	return out;
};

export const subsiteOfRoom = (roomId: number, idx: PlaceIndex): Set<number> => {
	const members = new Set<number>([roomId]);
	const allIds = new Set<number>([...idx.titles.keys(), ...idx.parentOf.keys()]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const id of allIds) {
			if (members.has(id)) continue;
			const p = idx.parentOf.get(id);
			if (p != null && members.has(p)) {
				members.add(id);
				grew = true;
			}
		}
	}
	return members;
};

// ---- Classification helpers ----

export const dayIso = (ms: number): string => {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export const isUserBlocked = (line: LiveLine | undefined): boolean =>
	line?.state === "blocked" && line.recipient === "user";

export const hasReadyReviewSignal = (t: TodoItem, activePrs: readonly PrProjection[]): boolean => {
	if (activePrs.some((p) => p.phase === "ready-review" && p.whoseMove === "max")) return true;
	const hay = `${t.text} ${t.next ?? ""} ${t.outcome ?? ""}`;
	return READY_REVIEW_RE.test(hay);
};

export const extractCommitHint = (text: string | undefined): string | undefined => {
	if (!text) return undefined;
	const m = /\b([0-9a-f]{7,40})\b/i.exec(text);
	return m ? m[1] : undefined;
};

export const classifyRoomScope = (roomId: number, idx: PlaceIndex): TodoScope =>
	idx.systemNodes.has(roomId) ? "system" : "goal";

export const classifyTodoScope = (
	t: TodoItem,
	oid: number,
	idx: PlaceIndex,
	byId: ReadonlyMap<string, TodoItem>,
	seen = new Set<string>(),
): TodoScope => {
	if (t.scope === "goal" || t.scope === "system") return t.scope;
	if (oid !== idx.rootId && idx.systemNodes.has(oid)) return "system";
	if (t.parent && !seen.has(t.parent)) {
		const p = byId.get(t.parent);
		if (p) {
			seen.add(t.id);
			const pOid = ownerId(p.owner, idx.rootId) ?? idx.rootId;
			if (classifyTodoScope(p, pOid, idx, byId, seen) === "system") return "system";
		}
	}
	if (SYSTEM_TODO_ID_RE.test(t.id)) return "system";
	return "goal";
};

export const countOpenTodosByOwner = (todos: readonly TodoItem[], rootId: number): Map<number, number> => {
	const counts = new Map<number, number>();
	for (const t of todos) {
		if (t.status === "done" || t.someday) continue;
		const oid = ownerId(t.owner, rootId) ?? rootId;
		counts.set(oid, (counts.get(oid) ?? 0) + 1);
	}
	return counts;
};

// Dedicated owner activity: ONLY when the owner is a non-root, non-system thread/room specifically dedicated
// to at most one open todo. Never treats busy multi-todo owners (Main, UI, Log, etc.) as motion on every todo.
export const hasDedicatedOwnerMotion = (
	oid: number,
	idx: PlaceIndex,
	openByOwner: ReadonlyMap<number, number>,
): boolean => {
	if (oid === idx.rootId) return false;
	if (idx.systemNodes.has(oid)) return false;
	if ((openByOwner.get(oid) ?? 0) > 1) return false;
	return (idx.activeTurns.get(oid) ?? 0) > 0 || (idx.activeWorkers.get(oid) ?? 0) > 0;
};

export const buildCardLinks = (opts: {
	todoId?: string;
	ownerId?: number;
	ownerLabel?: string;
	roomId?: number;
	roomTitle?: string;
	artifactId?: number;
	artifactTitle?: string;
	path?: string;
	prs?: readonly PrProjection[];
	rootId: number;
}): BoundaryJumpLink[] => {
	const links: BoundaryJumpLink[] = [];
	const seen = new Set<string>();
	const push = (l: BoundaryJumpLink) => {
		const key = `${l.kind}:${l.hash ?? l.url ?? l.targetId ?? l.todoId ?? l.label}`;
		if (seen.has(key)) return;
		seen.add(key);
		links.push(l);
	};
	if (opts.todoId) {
		push({ kind: "todo", label: opts.todoId, hash: `#todo/${encodeURIComponent(opts.todoId)}`, todoId: opts.todoId });
	}
	if (opts.ownerId && opts.ownerId !== opts.rootId) {
		push({
			kind: "thread",
			label: opts.ownerLabel || `Thread ${opts.ownerId}`,
			hash: `#artifact/${opts.ownerId}`,
			targetId: opts.ownerId,
		});
	}
	if (opts.artifactId && opts.artifactId !== opts.ownerId) {
		push({
			kind: "artifact",
			label: opts.artifactTitle || `Artifact ${opts.artifactId}`,
			hash: `#artifact/${opts.artifactId}`,
			targetId: opts.artifactId,
			...(opts.path ? { path: opts.path } : {}),
		});
	} else if (opts.path && opts.artifactId) {
		push({
			kind: "deliverable",
			label: opts.artifactTitle || opts.path.split("/").pop() || "Deliverable",
			hash: `#artifact/${opts.artifactId}`,
			targetId: opts.artifactId,
			path: opts.path,
		});
	}
	if (opts.roomId && opts.roomId !== opts.rootId) {
		push({
			kind: "room_todos",
			label: `${opts.roomTitle || `Room ${opts.roomId}`} board`,
			hash: `#todos/room/${opts.roomId}`,
			targetId: opts.roomId,
		});
		push({
			kind: "room_topos",
			label: `${opts.roomTitle || `Room ${opts.roomId}`} map`,
			hash: `#topos/room/${opts.roomId}`,
			targetId: opts.roomId,
		});
	}
	for (const p of opts.prs ?? []) {
		if (!p.active && p.state !== "merged") continue;
		push({
			kind: "pr",
			label: `PR #${p.number}`,
			...(p.url ? { url: p.url } : {}),
		});
	}
	return links;
};

export const formatMotionLabel = (
	t: TodoItem,
	line: LiveLine | undefined,
	activePrs: readonly PrProjection[],
	dedicatedActive: boolean,
): string => {
	if (t.pending) return `Handling "${t.pending.text}"`;
	if (line?.live) {
		const verb = line.state === "checking" ? "Checking" : line.state === "restarting" ? "Restarting" : "Running";
		return line.doing ? `${verb}: ${line.doing}` : line.cel ? `${verb} on cel ${line.cel}` : verb;
	}
	if (activePrs.length) {
		const p = activePrs[0];
		const sha = shortSha(p.mergeSha ?? p.head);
		return p.deployGate?.status === "pending"
			? `PR #${p.number}@${sha} · deploy gate`
			: `PR #${p.number}@${sha} · ${p.phase}`;
	}
	if (dedicatedActive) return "Dedicated room active";
	if (t.boundary === "pinned") return "Pinned to boundary";
	if (t.priority) return "Starred active work";
	return t.next ? t.next : "Recently active";
};

export const buildGateInfo = (t: TodoItem): BoundaryGateInfo | undefined => {
	if (!t.gate || t.status === "done") return undefined;
	return {
		text: t.gate,
		choices: t.choices?.length ? [...t.choices] : ["Approve"],
		...(t.detail ? { detail: t.detail } : {}),
		...(t.gateAt ? { gateAt: t.gateAt } : {}),
		...(t.retry ? { retry: t.retry } : {}),
		...(t.pending ? { pending: t.pending } : {}),
		...(t.parked ? { parked: true } : {}),
	};
};

