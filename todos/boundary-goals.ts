// First-class Goal projection for #todos and fractal Room Kanban headers.
// Pure, zero-I/O synthesis grounded in memory:goals/index + active project rooms + canonical Todos.
import { projectTodoPrs, shortSha, type PrProjection } from "./prs.ts";
import { lastSeen, ownerId, type JobRecord, type LiveLine, type TodoItem, type TodoOwner, type TodoScope } from "./todos.ts";
import {
	buildCardLinks,
	buildGateInfo,
	classifyTodoScope,
	DEFAULT_MOTION_DECAY_MS,
	DEFAULT_REVIEW_WINDOW_MS,
	DEFAULT_STALL_MS,
	DELIVERABLE_EXT_RE,
	enclosingRoomOf,
	hasDedicatedOwnerMotion,
	hasReadyReviewSignal,
	isUserBlocked,
	subsiteOfRoom,
	type BoundaryArtifactInput,
	type BoundaryCommitInput,
	type BoundaryGoal,
	type BoundaryGoalSource,
	type BoundaryGoalStatus,
	type BoundaryJumpLink,
	type GlobalBoundaryInput,
	type PlaceIndex,
} from "./boundary-types.ts";

export type MemoryGoalSeed = {
	slug: string;
	title: string;
	outcome: string;
	artifactId?: number;
	roomId?: number;
	todoId?: string;
	path?: string;
	raw: string;
};

const GOAL_STATUS_RANK: Record<BoundaryGoalStatus, number> = {
	needs_you: 0,
	ready_for_review: 1,
	in_motion: 2,
	stalled: 3,
	queued: 4,
	someday: 5,
};

const normTokens = (s: string): string[] =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.split(/\s+/)
		.filter((w) => w.length >= 3 && !["the", "and", "for", "with", "from", "that", "this", "goal", "goals", "into", "your", "max"].includes(w));

const slugOf = (s: string): string =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 36) || "goal";

const cleanOutcome = (raw: string): string => {
	let s = raw
		.replace(/\[e\d+(?:,\s*e\d+)*\]/g, "")
		.replace(/\((?:Max|the user)[^)]*\d{4}-\d{2}-\d{2}[^)]*\)/gi, "")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
	// Strip leading punctuation/parenthetical noise left after removing bold title or date notes.
	s = s.replace(/^[.:;—–\-\s]+/, "").trim();
	s = s.replace(/\s+([.,;:])/g, "$1");
	if (s.length > 220) {
		const cut = s.slice(0, 220);
		const dot = cut.lastIndexOf(". ");
		s = dot >= 80 ? cut.slice(0, dot + 1) : `${cut.trimEnd()}…`;
	}
	return s;
};

export function parseGoalsMarkdown(markdown: string | undefined): MemoryGoalSeed[] {
	if (!markdown?.trim()) return [];
	const lines = markdown.split(/\r?\n/);
	const blocks: string[] = [];
	let cur: string[] = [];
	for (const line of lines) {
		if (/^-\s+/.test(line)) {
			if (cur.length) blocks.push(cur.join("\n"));
			cur = [line];
		} else if (cur.length && (/^\s+-\s+/.test(line) || /^\s+\S/.test(line))) {
			cur.push(line);
		}
	}
	if (cur.length) blocks.push(cur.join("\n"));

	const seeds: MemoryGoalSeed[] = [];
	for (const block of blocks) {
		const firstLine = block.split("\n")[0] ?? "";
		const boldMatch = /^-\s+\*\*([^*]+)\*\*(.*)$/.exec(firstLine);
		if (!boldMatch) continue;
		const title = boldMatch[1].trim().replace(/[:.\s]+$/, "");
		if (!title) continue;

		const restFirst = boldMatch[2] ?? "";
		const subLines = block
			.split("\n")
			.slice(1)
			.map((l) => l.replace(/^\s*-\s+/, "").trim())
			.filter(Boolean);

		const fullText = `${firstLine}\n${subLines.join("\n")}`;
		const artifactMatch = /\bartifact\s+(\d+)\b/i.exec(fullText);
		const roomMatch = /\broom\s+[^\d\n]*?(\d+)\b/i.exec(fullText);
		const todoMatch = /\bTodo:\s*([a-z0-9][a-z0-9-]*)\b/i.exec(fullText);
		const pathMatch = /(~\/[^\s),;]+)/.exec(fullText);

		// Prefer a crisp sub-goal headline if the lead sentence is mostly metadata.
		let outcome = cleanOutcome(restFirst);
		if ((!outcome || outcome.length < 24) && subLines.length) {
			outcome = cleanOutcome(subLines[0]);
		}
		if (!outcome) outcome = title;

		seeds.push({
			slug: slugOf(title),
			title,
			outcome,
			...(artifactMatch ? { artifactId: Number(artifactMatch[1]) } : {}),
			...(roomMatch ? { roomId: Number(roomMatch[1]) } : {}),
			...(todoMatch ? { todoId: todoMatch[1] } : {}),
			...(pathMatch ? { path: pathMatch[1] } : {}),
			raw: fullText,
		});
	}
	return seeds;
}

const roomDepth = (roomId: number, idx: PlaceIndex): number => {
	let depth = 0;
	const seen = new Set<number>([roomId]);
	let cur = idx.parentOf.get(roomId);
	while (cur != null && !seen.has(cur)) {
		seen.add(cur);
		depth++;
		if (cur === idx.rootId) break;
		cur = idx.parentOf.get(cur);
	}
	return depth;
};

const pickPrimaryArtifact = (
	members: ReadonlySet<number>,
	idx: PlaceIndex,
	preferredId?: number,
): BoundaryArtifactInput | undefined => {
	if (preferredId !== undefined) {
		const pref = idx.artifactById.get(preferredId);
		if (pref) return pref;
	}
	const candidates: BoundaryArtifactInput[] = [];
	for (const mid of members) {
		const list = idx.artifactsByRoom.get(mid);
		if (list) candidates.push(...list);
	}
	if (!candidates.length) return undefined;
	candidates.sort((a, b) => {
		const atA = a.updatedAt ?? a.createdAt ?? 0;
		const atB = b.updatedAt ?? b.createdAt ?? 0;
		if (atA !== atB) return atB - atA;
		// Prefer markdown design docs / memos over raw code snippets when timestamps tie.
		const mdA = a.type === "markdown" ? 1 : 0;
		const mdB = b.type === "markdown" ? 1 : 0;
		return mdB - mdA;
	});
	return candidates[0];
};

const pickDeliverableArtifact = (
	members: ReadonlySet<number>,
	idx: PlaceIndex,
	now: number,
	reviewWindowMs: number,
): BoundaryArtifactInput | undefined => {
	const found: BoundaryArtifactInput[] = [];
	for (const mid of members) {
		for (const a of idx.artifactsByRoom.get(mid) ?? []) {
			if (!a.path || !DELIVERABLE_EXT_RE.test(a.path)) continue;
			const at = a.updatedAt ?? a.createdAt ?? 0;
			if (at && now - at <= reviewWindowMs) found.push(a);
		}
	}
	found.sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));
	return found[0];
};

const titlesMatch = (a: string, b: string): boolean => {
	const al = a.toLowerCase();
	const bl = b.toLowerCase();
	if (al === bl || al.includes(bl) || bl.includes(al)) return Math.min(al.length, bl.length) >= 4;
	const ta = normTokens(a);
	const tb = new Set(normTokens(b));
	if (!ta.length || !tb.size) return false;
	const overlap = ta.filter((w) => tb.has(w)).length;
	return overlap >= 2 || (overlap === 1 && Math.min(ta.length, tb.size) === 1 && ta.some((w) => tb.has(w) && w.length >= 5));
};

type GoalCandidate = {
	id: string;
	title: string;
	scope: TodoScope;
	sources: Set<BoundaryGoalSource>;
	memorySeed?: MemoryGoalSeed;
	roomId?: number;
	isSystemRoomGoal?: boolean;
	todoIds: Set<string>;
};

export function projectGoals(opts: {
	input: GlobalBoundaryInput;
	idx: PlaceIndex;
	byId: ReadonlyMap<string, TodoItem>;
	live: Readonly<Record<string, LiveLine>>;
	openByOwner: ReadonlyMap<number, number>;
	now: number;
	decayMs?: number;
	reviewWindowMs?: number;
	stallMs?: number;
	jobs?: readonly JobRecord[];
	commits?: readonly BoundaryCommitInput[];
}): BoundaryGoal[] {
	const { input, idx, byId, live, openByOwner, now } = opts;
	const decayMs = opts.decayMs ?? input.motionDecayMs ?? DEFAULT_MOTION_DECAY_MS;
	const reviewWindowMs = opts.reviewWindowMs ?? input.reviewWindowMs ?? DEFAULT_REVIEW_WINDOW_MS;
	const stallMs = opts.stallMs ?? input.stallMs ?? DEFAULT_STALL_MS;

	const seeds = parseGoalsMarkdown(input.goalsMarkdown);
	const sheafNodeById = new Map((input.sheaf?.nodes ?? []).map((n) => [n.id, n]));

	// 1. Discover qualifying project rooms via mereotopological depth.
	const allRooms: number[] = [];
	for (const rid of idx.isRoom) {
		if (rid === idx.rootId || idx.muted.has(rid)) continue;
		allRooms.push(rid);
	}

	const roomSubsites = new Map<number, Set<number>>();
	const roomTodos = new Map<number, TodoItem[]>();
	const roomActivity = new Map<number, { turns: number; lastAt: number; activeWorkers: number; activeTurns: number }>();

	for (const rid of allRooms) {
		const members = subsiteOfRoom(rid, idx);
		roomSubsites.set(rid, members);
		const rTodos: TodoItem[] = [];
		for (const t of input.todos) {
			const oid = ownerId(t.owner, idx.rootId);
			if (oid !== undefined && members.has(oid)) rTodos.push(t);
		}
		roomTodos.set(rid, rTodos);
		let turns = 0;
		let lastAt = 0;
		let activeWorkers = 0;
		let activeTurns = 0;
		for (const mid of members) {
			turns += sheafNodeById.get(mid)?.turnCount ?? 0;
			activeWorkers += idx.activeWorkers.get(mid) ?? 0;
			activeTurns += idx.activeTurns.get(mid) ?? 0;
			const la = idx.lastAt.get(mid) ?? 0;
			if (la > lastAt) lastAt = la;
		}
		roomActivity.set(rid, { turns, lastAt, activeWorkers, activeTurns });
	}

	const recentProjectCutoff = now - 30 * 86_400_000;
	const depth2ProjectRooms = new Set<number>();
	const parentHasDepth2Project = new Set<number>();

	for (const rid of allRooms) {
		if (idx.systemNodes.has(rid)) continue;
		if (roomDepth(rid, idx) !== 2) continue;
		const act = roomActivity.get(rid)!;
		const openGoalTodos = (roomTodos.get(rid) ?? []).filter(
			(t) => t.status !== "done" && !t.someday && classifyTodoScope(t, ownerId(t.owner, idx.rootId) ?? idx.rootId, idx, byId) === "goal",
		);
		const hasSeed = seeds.some(
			(s) =>
				s.roomId === rid ||
				(s.artifactId !== undefined && roomSubsites.get(rid)?.has(s.artifactId)) ||
				titlesMatch(s.title, idx.titles.get(rid) ?? ""),
		);
		const active =
			openGoalTodos.length > 0 ||
			hasSeed ||
			act.activeTurns > 0 ||
			act.activeWorkers > 0 ||
			act.turns >= 5 ||
			act.lastAt >= recentProjectCutoff;
		if (active) {
			depth2ProjectRooms.add(rid);
			const p = idx.parentOf.get(rid);
			if (p != null) parentHasDepth2Project.add(p);
		}
	}

	const selectedProjectRooms = new Set<number>(depth2ProjectRooms);
	for (const rid of allRooms) {
		if (idx.systemNodes.has(rid)) continue;
		if (roomDepth(rid, idx) !== 1) continue;
		if (parentHasDepth2Project.has(rid)) continue;
		const act = roomActivity.get(rid)!;
		const openGoalTodos = (roomTodos.get(rid) ?? []).filter(
			(t) => t.status !== "done" && !t.someday && classifyTodoScope(t, ownerId(t.owner, idx.rootId) ?? idx.rootId, idx, byId) === "goal",
		);
		const hasSeed = seeds.some(
			(s) =>
				s.roomId === rid ||
				(s.artifactId !== undefined && roomSubsites.get(rid)?.has(s.artifactId)) ||
				titlesMatch(s.title, idx.titles.get(rid) ?? ""),
		);
		if (openGoalTodos.length > 0 || hasSeed || act.activeTurns > 0 || act.activeWorkers > 0 || act.lastAt >= now - 14 * 86_400_000) {
			selectedProjectRooms.add(rid);
		}
	}

	// 2. Build candidates from selected project rooms.
	const candidates: GoalCandidate[] = [];
	const candidateByRoom = new Map<number, GoalCandidate>();
	const coveredTodos = new Set<string>();

	for (const rid of selectedProjectRooms) {
		const title = idx.titles.get(rid) ?? `Room ${rid}`;
		const members = roomSubsites.get(rid) ?? new Set([rid]);
		const todoIds = new Set<string>();
		for (const t of input.todos) {
			const oid = ownerId(t.owner, idx.rootId);
			if (oid === undefined || !members.has(oid)) continue;
			const scope = classifyTodoScope(t, oid, idx, byId);
			if (scope === "goal" || t.priority || t.gate) {
				todoIds.add(t.id);
				coveredTodos.add(t.id);
			}
		}
		const cand: GoalCandidate = {
			id: `goal:room:${rid}`,
			title,
			scope: "goal",
			sources: new Set<BoundaryGoalSource>(["room"]),
			roomId: rid,
			todoIds,
		};
		candidates.push(cand);
		candidateByRoom.set(rid, cand);
	}

	// 3. Merge memory:goals/index seeds into matching room candidates or create dedicated goal candidates.
	for (const seed of seeds) {
		const seedRoomFromArtifact = seed.artifactId !== undefined ? enclosingRoomOf(seed.artifactId, idx) : undefined;
		const resolvedRoomId =
			seed.roomId && (idx.isRoom.has(seed.roomId) || idx.titles.has(seed.roomId))
				? seed.roomId
				: seedRoomFromArtifact && seedRoomFromArtifact !== idx.rootId
					? seedRoomFromArtifact
					: undefined;

		let matched: GoalCandidate | undefined;
		if (resolvedRoomId !== undefined) matched = candidateByRoom.get(resolvedRoomId);
		if (!matched && seed.todoId) {
			matched = candidates.find((c) => c.todoIds.has(seed.todoId!));
		}
		if (!matched) {
			matched = candidates.find((c) => titlesMatch(seed.title, c.title));
		}

		if (matched) {
			matched.sources.add("memory");
			if (!matched.memorySeed) matched.memorySeed = seed;
			if (seed.todoId && byId.has(seed.todoId)) {
				matched.todoIds.add(seed.todoId);
				coveredTodos.add(seed.todoId);
			}
			continue;
		}

		// Standalone memory goal (e.g. Log-as-design, Austria, Charitable Reader, NYC schools).
		const todoIds = new Set<string>();
		if (seed.todoId && byId.has(seed.todoId)) {
			todoIds.add(seed.todoId);
			coveredTodos.add(seed.todoId);
		} else {
			// Match an open goal todo by title if clearly corresponding (e.g. "Austrian citizenship" -> austria).
			for (const t of input.todos) {
				if (t.status === "done" || coveredTodos.has(t.id)) continue;
				const oid = ownerId(t.owner, idx.rootId) ?? idx.rootId;
				if (classifyTodoScope(t, oid, idx, byId) !== "goal") continue;
				if (titlesMatch(seed.title, t.text) || titlesMatch(seed.title, t.id)) {
					todoIds.add(t.id);
					coveredTodos.add(t.id);
				}
			}
		}

		const isSysRoom = resolvedRoomId !== undefined && idx.systemNodes.has(resolvedRoomId);
		const cand: GoalCandidate = {
			id: resolvedRoomId !== undefined ? `goal:room:${resolvedRoomId}` : todoIds.size === 1 ? `goal:todo:${[...todoIds][0]}` : `goal:mem:${seed.slug}`,
			title: seed.title,
			scope: "goal",
			sources: new Set<BoundaryGoalSource>(["memory", ...(resolvedRoomId !== undefined ? (["room"] as const) : []), ...(todoIds.size ? (["todo"] as const) : [])]),
			memorySeed: seed,
			...(resolvedRoomId !== undefined ? { roomId: resolvedRoomId } : {}),
			...(isSysRoom ? { isSystemRoomGoal: true } : {}),
			todoIds,
		};
		candidates.push(cand);
		if (resolvedRoomId !== undefined && !candidateByRoom.has(resolvedRoomId)) {
			candidateByRoom.set(resolvedRoomId, cand);
		}
	}

	// 4. Add remaining standalone open non-someday goal todos not covered by any room or memory seed.
	for (const t of input.todos) {
		if (t.status === "done" || t.someday || t.boundary === "interior" || coveredTodos.has(t.id)) continue;
		const oid = ownerId(t.owner, idx.rootId) ?? idx.rootId;
		if (classifyTodoScope(t, oid, idx, byId) !== "goal") continue;
		const rid = enclosingRoomOf(oid, idx);
		const hasOpenParent = Boolean(t.parent && byId.get(t.parent)?.status !== "done");
		if (hasOpenParent && !t.gate && !t.priority && !live[t.id]?.live) continue;
		coveredTodos.add(t.id);
		candidates.push({
			id: `goal:todo:${t.id}`,
			title: t.text,
			scope: "goal",
			sources: new Set<BoundaryGoalSource>(["todo"]),
			...(rid && rid !== idx.rootId ? { roomId: rid } : {}),
			todoIds: new Set([t.id]),
		});
	}

	// 5. Materialize each candidate into a full BoundaryGoal with honest lastRealMoveAt, bottleneck, nextMove, links, advance.
	const goals: BoundaryGoal[] = candidates.map((cand) =>
		materializeGoal(cand, { input, idx, byId, live, openByOwner, now, decayMs, reviewWindowMs, stallMs, jobs: opts.jobs, commits: opts.commits }),
	);

	goals.sort((a, b) => {
		const ra = GOAL_STATUS_RANK[a.status];
		const rb = GOAL_STATUS_RANK[b.status];
		if (ra !== rb) return ra - rb;
		const pa = a.priority ? 1 : 0;
		const pb = b.priority ? 1 : 0;
		if (pa !== pb) return pb - pa;
		return (b.lastRealMoveAt ?? 0) - (a.lastRealMoveAt ?? 0);
	});

	return goals;
}

export function projectRoomGoal(opts: {
	roomId: number;
	input: GlobalBoundaryInput;
	idx: PlaceIndex;
	byId: ReadonlyMap<string, TodoItem>;
	live: Readonly<Record<string, LiveLine>>;
	openByOwner: ReadonlyMap<number, number>;
	now: number;
	decayMs?: number;
	reviewWindowMs?: number;
	stallMs?: number;
	jobs?: readonly JobRecord[];
	commits?: readonly BoundaryCommitInput[];
}): BoundaryGoal | undefined {
	const { roomId, input, idx, byId, live, openByOwner, now } = opts;
	if (!idx.isRoom.has(roomId) && !idx.titles.has(roomId)) return undefined;
	const decayMs = opts.decayMs ?? input.motionDecayMs ?? DEFAULT_MOTION_DECAY_MS;
	const reviewWindowMs = opts.reviewWindowMs ?? input.reviewWindowMs ?? DEFAULT_REVIEW_WINDOW_MS;
	const stallMs = opts.stallMs ?? input.stallMs ?? DEFAULT_STALL_MS;

	const title = idx.titles.get(roomId) ?? `Room ${roomId}`;
	const members = subsiteOfRoom(roomId, idx);
	const isSysRoom = idx.systemNodes.has(roomId);
	const seeds = parseGoalsMarkdown(input.goalsMarkdown);
	const memorySeed = seeds.find(
		(s) =>
			s.roomId === roomId ||
			(s.artifactId !== undefined && members.has(s.artifactId)) ||
			titlesMatch(s.title, title),
	);
	const todoIds = new Set<string>();
	for (const t of input.todos) {
		const oid = ownerId(t.owner, idx.rootId);
		if (oid === undefined || !members.has(oid)) continue;
		if (!isSysRoom || t.priority || t.gate || classifyTodoScope(t, oid, idx, byId) === "goal") {
			todoIds.add(t.id);
		}
	}
	if (memorySeed?.todoId && byId.has(memorySeed.todoId)) todoIds.add(memorySeed.todoId);

	return materializeGoal(
		{
			id: `goal:room:${roomId}`,
			title: memorySeed?.title ?? title,
			scope: isSysRoom && !memorySeed ? "system" : "goal",
			sources: new Set<BoundaryGoalSource>(["room", ...(memorySeed ? (["memory"] as const) : []), ...(todoIds.size ? (["todo"] as const) : [])]),
			...(memorySeed ? { memorySeed } : {}),
			roomId,
			...(isSysRoom ? { isSystemRoomGoal: true } : {}),
			todoIds,
		},
		{ input, idx, byId, live, openByOwner, now, decayMs, reviewWindowMs, stallMs, jobs: opts.jobs, commits: opts.commits },
	);
}

function materializeGoal(
	cand: GoalCandidate,
	ctx: {
		input: GlobalBoundaryInput;
		idx: PlaceIndex;
		byId: ReadonlyMap<string, TodoItem>;
		live: Readonly<Record<string, LiveLine>>;
		openByOwner: ReadonlyMap<number, number>;
		now: number;
		decayMs: number;
		reviewWindowMs: number;
		stallMs: number;
		jobs?: readonly JobRecord[];
		commits?: readonly BoundaryCommitInput[];
	},
): BoundaryGoal {
	const { idx, byId, live, openByOwner, now, decayMs, reviewWindowMs, stallMs } = ctx;
	const linkedTodos = [...cand.todoIds].map((id) => byId.get(id)).filter((t): t is TodoItem => Boolean(t));
	if (linkedTodos.length) cand.sources.add("todo");

	const openTodos = linkedTodos.filter((t) => t.status !== "done");
	const nonSomedayOpen = openTodos.filter((t) => !t.someday && t.boundary !== "interior");
	const doneTodos = linkedTodos.filter((t) => t.status === "done" && t.disposition !== "wont_do");

	const isDedicatedProjectRoom = cand.roomId !== undefined && !cand.isSystemRoomGoal && cand.sources.has("room");
	const members = isDedicatedProjectRoom && cand.roomId !== undefined ? subsiteOfRoom(cand.roomId, idx) : new Set<number>();
	const primaryArtifact = isDedicatedProjectRoom
		? pickPrimaryArtifact(members, idx, cand.memorySeed?.artifactId)
		: cand.memorySeed?.artifactId !== undefined
			? idx.artifactById.get(cand.memorySeed.artifactId)
			: undefined;
	const deliverableArtifact = isDedicatedProjectRoom
		? pickDeliverableArtifact(members, idx, now, reviewWindowMs)
		: undefined;

	// Choose primary todo: open gate > user-blocked > priority > active > newest open.
	const primaryTodo = [...openTodos].sort((a, b) => {
		const ag = a.gate && !a.parked && !a.pending ? 1 : 0;
		const bg = b.gate && !b.parked && !b.pending ? 1 : 0;
		if (ag !== bg) return bg - ag;
		const ab = isUserBlocked(live[a.id]) ? 1 : 0;
		const bb = isUserBlocked(live[b.id]) ? 1 : 0;
		if (ab !== bb) return bb - ab;
		const ap = a.priority ? 1 : 0;
		const bp = b.priority ? 1 : 0;
		if (ap !== bp) return bp - ap;
		const as = a.status === "active" && !a.someday ? 1 : 0;
		const bs = b.status === "active" && !b.someday ? 1 : 0;
		if (as !== bs) return bs - as;
		return lastSeen(b) - lastSeen(a);
	})[0];

	const allActivePrs: PrProjection[] = [];
	let openGates = 0;
	let liveWorkers = 0;
	let hasUnparkedGate = false;
	let hasUserBlocked = false;
	let hasExplicitMax = false;
	let hasReadyReview = false;
	let hasTodoMotion = false;
	let gateTodo: TodoItem | undefined;
	let reviewTodo: TodoItem | undefined;
	let priority = false;

	// Honest lastRealMoveAt tracker (NEVER populated from generic Main/organ busyness).
	let lastRealMoveAt = 0;
	let lastRealMoveLabel: string | undefined;
	const noteMove = (at: number | undefined, label: string) => {
		if (typeof at === "number" && Number.isFinite(at) && at > lastRealMoveAt) {
			lastRealMoveAt = at;
			lastRealMoveLabel = label;
		}
	};

	for (const t of linkedTodos) {
		if (t.priority) priority = true;
		const line = live[t.id];
		const prs = projectTodoPrs(t, now);
		const activePrs = prs.filter((p) => p.active);
		allActivePrs.push(...activePrs);

		for (const p of prs) {
			if (p.updatedAt) noteMove(p.updatedAt, `PR #${p.number} (${p.phase})`);
		}
		if (t.status === "done") {
			const doneAt = t.done ?? t.touched ?? 0;
			if (t.disposition !== "wont_do") {
				noteMove(doneAt, `Shipped: ${t.id}`);
				const notDismissed = !(t.reviewDismissedAt && t.reviewDismissedAt >= doneAt);
				if (doneAt > 0 && now - doneAt <= reviewWindowMs && notDismissed && (t.outcome?.trim() || prs.some((p) => p.state === "merged"))) {
					hasReadyReview = true;
					reviewTodo ??= t;
				}
			}
			continue;
		}

		const oid = ownerId(t.owner, idx.rootId) ?? idx.rootId;
		if (t.gate && !t.pending) {
			if (!t.parked) {
				openGates++;
				hasUnparkedGate = true;
				gateTodo ??= t;
			} else if (!gateTodo) {
				gateTodo = t;
			}
			noteMove(t.gateAt ?? t.touched, `Gate opened on ${t.id}`);
		}
		if (isUserBlocked(line)) {
			hasUserBlocked = true;
			noteMove(line?.at, line?.why || `Blocked on ${t.id}`);
		}
		if (t.who === "max" && !t.someday && t.boundary !== "interior") {
			hasExplicitMax = true;
		}
		const reviewAt = Math.max(t.touched ?? 0, t.created ?? 0);
		if (t.boundary !== "interior" && !(t.reviewDismissedAt && t.reviewDismissedAt >= reviewAt) && hasReadyReviewSignal(t, activePrs)) {
			hasReadyReview = true;
			reviewTodo ??= t;
		}
		if (line?.live) {
			liveWorkers++;
			hasTodoMotion = true;
			noteMove(line.at ?? now, line.doing ? `Running: ${line.doing}` : `Worker active on ${t.id}`);
		} else if (typeof line?.at === "number" && line.state !== "idle") {
			noteMove(line.at, `Worker ${line.state} on ${t.id}`);
		}
		if (t.pending) {
			hasTodoMotion = true;
			noteMove(t.pending.at, `Tapped: ${t.pending.text}`);
		}
		if (activePrs.length > 0) hasTodoMotion = true;
		if (hasDedicatedOwnerMotion(oid, idx, openByOwner)) hasTodoMotion = true;
		if (t.status === "active" && !t.someday && (t.touched ?? 0) >= now - decayMs) hasTodoMotion = true;
		noteMove(t.touched ?? t.created, `Updated: ${t.id}`);
	}

	// Room-level real signals (only for dedicated non-system project rooms, or explicit primary artifact).
	let roomLiveTurns = 0;
	let roomLiveWorkers = 0;
	let artifactCount = 0;
	if (isDedicatedProjectRoom) {
		for (const mid of members) {
			roomLiveTurns += idx.activeTurns.get(mid) ?? 0;
			roomLiveWorkers += idx.activeWorkers.get(mid) ?? 0;
			const arts = idx.artifactsByRoom.get(mid) ?? [];
			artifactCount += arts.length;
			for (const a of arts) {
				const at = a.updatedAt ?? a.createdAt;
				if (at) noteMove(at, `Artifact: ${a.title}`);
			}
			const la = idx.lastAt.get(mid);
			if (la) noteMove(la, `Activity in ${idx.titles.get(mid) ?? cand.title}`);
		}
		liveWorkers += roomLiveWorkers;
	} else if (primaryArtifact) {
		artifactCount = 1;
		const at = primaryArtifact.updatedAt ?? primaryArtifact.createdAt;
		if (at) noteMove(at, `Artifact: ${primaryArtifact.title}`);
	}

	if (deliverableArtifact) {
		const at = deliverableArtifact.updatedAt ?? deliverableArtifact.createdAt ?? 0;
		if (at) noteMove(at, `Deliverable: ${deliverableArtifact.title}`);
		hasReadyReview = true;
	}

	for (const c of ctx.commits ?? []) {
		if ((isDedicatedProjectRoom && c.roomId === cand.roomId) || (c.todoId && cand.todoIds.has(c.todoId))) {
			noteMove(c.at, `Commit ${shortSha(c.hash)}: ${c.subject}`);
		}
	}

	const roomFreshMotion =
		isDedicatedProjectRoom &&
		(roomLiveTurns > 0 || roomLiveWorkers > 0 || (lastRealMoveAt > 0 && lastRealMoveAt >= now - decayMs));

	const isOpenGoal =
		nonSomedayOpen.length > 0 ||
		isDedicatedProjectRoom ||
		Boolean(cand.isSystemRoomGoal && cand.memorySeed);

	const stalledMs = lastRealMoveAt > 0 ? now - lastRealMoveAt : 0;
	const isStalled = isOpenGoal && lastRealMoveAt > 0 && stalledMs > stallMs;

	let status: BoundaryGoalStatus;
	if (hasUnparkedGate || hasUserBlocked || hasExplicitMax) status = "needs_you";
	else if (hasReadyReview) status = "ready_for_review";
	else if (hasTodoMotion || roomFreshMotion) status = "in_motion";
	else if (isStalled) status = "stalled";
	else if (isOpenGoal) status = "queued";
	else status = "someday";

	// Outcome (what "done" means).
	const sameArtTitle = primaryArtifact && primaryArtifact.title.trim().toLowerCase() === cand.title.trim().toLowerCase();
	const outcome =
		cand.memorySeed?.outcome ||
		primaryTodo?.outcome?.trim() ||
		primaryTodo?.text ||
		(primaryArtifact && !sameArtTitle
			? `Advance ${cand.title} via ${primaryArtifact.title}`
			: `Active project room: ${cand.title}`);

	// Bottleneck & concrete Next Move.
	let bottleneck: string | undefined;
	let nextMoveText: string;
	let nextMoveWho: "max" | "log" = "log";

	const gateInfo = gateTodo ? buildGateInfo(gateTodo) : undefined;
	const pendingDeployPr = allActivePrs.find((p) => p.deployGate?.status === "pending");
	if (gateInfo && !gateInfo.parked) {
		bottleneck = gateInfo.text;
		nextMoveText = gateInfo.text;
		nextMoveWho = "max";
	} else if (hasUserBlocked && primaryTodo) {
		const why = live[primaryTodo.id]?.why || "Blocked waiting for your input";
		bottleneck = why;
		nextMoveText = why;
		nextMoveWho = "max";
	} else if (reviewTodo) {
		const summary = reviewTodo.next || reviewTodo.outcome || reviewTodo.text;
		bottleneck = `Ready for your review: ${summary}`;
		nextMoveText = summary;
		nextMoveWho = "max";
	} else if (deliverableArtifact) {
		bottleneck = `Fresh deliverable ready for review: ${deliverableArtifact.title}`;
		nextMoveText = `Review ${deliverableArtifact.title}`;
		nextMoveWho = "max";
	} else if (pendingDeployPr?.deployGate) {
		bottleneck = `Deploy gate pending on PR #${pendingDeployPr.number}: ${pendingDeployPr.deployGate.summary}`;
		nextMoveText = pendingDeployPr.deployGate.summary;
		nextMoveWho = "log";
	} else if (gateInfo?.parked) {
		bottleneck =
			status === "stalled"
				? `Parked gate (${Math.floor(stalledMs / 86_400_000)}d): ${gateInfo.text}`
				: `Parked gate: ${gateInfo.text}`;
		nextMoveText = gateInfo.text;
		nextMoveWho = "max";
	} else if (primaryTodo?.next?.trim()) {
		nextMoveText = primaryTodo.next.trim();
		nextMoveWho = primaryTodo.who === "max" ? "max" : "log";
		if (status === "stalled") bottleneck = `No real move in ${Math.floor(stalledMs / 86_400_000)}d`;
	} else if (primaryArtifact) {
		nextMoveText = sameArtTitle
			? `Review ${cand.title} and execute its next concrete milestone.`
			: `Review ${primaryArtifact.title} and execute the next concrete milestone for ${cand.title}.`;
		if (status === "stalled") bottleneck = `No real move in ${Math.floor(stalledMs / 86_400_000)}d`;
	} else if (primaryTodo) {
		nextMoveText = primaryTodo.text;
		nextMoveWho = primaryTodo.who === "max" ? "max" : "log";
	} else {
		nextMoveText = `Define and execute the first concrete step toward: ${cand.title}`;
		if (status === "someday") bottleneck = "No active room or todo yet";
	}

	const primaryOwnerId =
		primaryTodo !== undefined
			? ownerId(primaryTodo.owner, idx.rootId) ?? idx.rootId
			: cand.roomId ?? cand.memorySeed?.artifactId ?? idx.rootId;
	const ownerLabel = idx.titles.get(primaryOwnerId) ?? (primaryOwnerId === idx.rootId ? "Main" : String(primaryOwnerId));
	const roomTitle = cand.roomId !== undefined ? idx.titles.get(cand.roomId) : undefined;

	// Build redundant 1-click jump links honoring e382565.
	const links: BoundaryJumpLink[] = buildCardLinks({
		todoId: primaryTodo?.id,
		ownerId: primaryOwnerId,
		ownerLabel,
		roomId: cand.roomId,
		roomTitle,
		artifactId: primaryArtifact?.id,
		artifactTitle: primaryArtifact?.title,
		path: primaryArtifact?.path,
		prs: allActivePrs,
		rootId: idx.rootId,
	});
	if (deliverableArtifact && deliverableArtifact.id !== primaryArtifact?.id) {
		links.push({
			kind: "deliverable",
			label: deliverableArtifact.title,
			hash: `#artifact/${deliverableArtifact.id}`,
			targetId: deliverableArtifact.id,
			...(deliverableArtifact.path ? { path: deliverableArtifact.path } : {}),
		});
	}

	// 1-tap Advance dispatch target + prompt.
	const advanceTargetId = cand.roomId && !cand.isSystemRoomGoal
		? cand.roomId
		: primaryTodo
			? ownerId(primaryTodo.owner, idx.rootId) ?? idx.rootId
			: cand.memorySeed?.artifactId ?? cand.roomId ?? idx.rootId;
	const advanceTarget: TodoOwner = advanceTargetId === idx.rootId ? "main" : advanceTargetId;
	const advanceTargetLabel = idx.titles.get(advanceTargetId) ?? (advanceTarget === "main" ? "Main" : String(advanceTarget));
	const advancePrompt = primaryTodo
		? `Advance ${primaryTodo.id} (${cand.title}): ${nextMoveText}`
		: `Advance goal "${cand.title}": ${nextMoveText}`;

	return {
		id: cand.id,
		title: cand.title,
		scope: cand.scope,
		status,
		source: [...cand.sources],
		outcome,
		...(bottleneck ? { bottleneck } : {}),
		nextMove: {
			text: nextMoveText,
			who: nextMoveWho,
			actionable: true,
		},
		lastRealMoveAt: lastRealMoveAt > 0 ? lastRealMoveAt : null,
		...(lastRealMoveLabel ? { lastRealMoveLabel } : {}),
		...(isStalled ? { stalledDays: Math.max(1, Math.floor(stalledMs / 86_400_000)) } : {}),
		...(cand.roomId !== undefined ? { roomId: cand.roomId, roomTitle } : {}),
		ownerId: primaryOwnerId,
		ownerLabel,
		...(primaryTodo ? { primaryTodoId: primaryTodo.id } : {}),
		todoIds: [...cand.todoIds],
		...(primaryArtifact ? { primaryArtifactId: primaryArtifact.id, primaryArtifactTitle: primaryArtifact.title } : {}),
		...(gateInfo ? { gate: gateInfo } : {}),
		...(allActivePrs.length ? { prs: allActivePrs } : {}),
		counts: {
			openTodos: openTodos.length,
			gates: openGates,
			liveWorkers,
			shipped: doneTodos.length,
			artifacts: artifactCount,
		},
		links,
		advance: {
			target: advanceTarget,
			targetLabel: advanceTargetLabel,
			prompt: advancePrompt,
			...(primaryTodo ? { todoId: primaryTodo.id } : {}),
			...(cand.roomId !== undefined ? { roomId: cand.roomId } : {}),
			...(gateInfo
				? {
						disabledReason: gateInfo.parked
							? "Choose an option on the parked gate above"
							: "Choose an option on the open gate above",
					}
				: {}),
		},
		...(priority ? { priority: true } : {}),
	};
}
