// Slice 1: Global Inner Boundary projection (your_move | in_motion | ready_for_review | interior) for #todos.
// Pure, zero-I/O composition over canonical TodosDoc + liveLines + observe + sheaf + workspace rooms/artifacts.
import { projectTodoLane } from "./boundary-lane.ts";
import { projectTodoPrs } from "./prs.ts";
import { lastSeen, ownerId, type TodoItem } from "./todos.ts";
import { projectGoals } from "./boundary-goals.ts";
import {
	buildCardLinks,
	buildGateInfo,
	buildPlaceIndex,
	classifyRoomScope,
	classifyTodoScope,
	countOpenTodosByOwner,
	dayIso,
	DEFAULT_MOTION_DECAY_MS,
	DEFAULT_REVIEW_WINDOW_MS,
	DEFAULT_STALL_MS,
	DELIVERABLE_EXT_RE,
	enclosingRoomOf,
	extractCommitHint,
	formatMotionLabel,
	hasDedicatedOwnerMotion,
	hasReadyReviewSignal,
	isUserBlocked,
	MAX_SYNTHETIC_DELIVERABLES,
	subsiteOfRoom,
	type BoundaryCard,
	type BoundaryCardAction,
	type BoundaryRoomSummary,
	type GlobalBoundaryInput,
	type GlobalBoundarySnapshot,
	type InteriorReason,
} from "./boundary-types.ts";

export { applyBoundaryAction } from "./boundary-actions.ts";
export { parseGoalsMarkdown, projectGoals, projectRoomGoal, type MemoryGoalSeed } from "./boundary-goals.ts";
export { projectRoomBoundary } from "./boundary-room.ts";
export {
	DEFAULT_MOTION_DECAY_MS,
	DEFAULT_REVIEW_WINDOW_MS,
	DEFAULT_STALL_MS,
	type ApplyBoundaryActionResult,
	type BoundaryAction,
	type BoundaryArtifactInput,
	type BoundaryCard,
	type BoundaryCardAction,
	type BoundaryCardKind,
	type BoundaryCommitInput,
	type BoundaryDispatch,
	type BoundaryGateInfo,
	type BoundaryGoal,
	type BoundaryGoalSource,
	type BoundaryGoalStatus,
	type BoundaryJumpLink,
	type BoundaryJumpLinkKind,
	type BoundaryLane,
	type BoundaryMotionInfo,
	type BoundaryObserveInput,
	type BoundaryReviewInfo,
	type BoundaryRoomInput,
	type BoundaryRoomSummary,
	type BoundarySheafInput,
	type GlobalBoundaryInput,
	type GlobalBoundarySnapshot,
	type InteriorReason,
	type RoomBoundaryInput,
	type RoomBoundaryLane,
	type RoomBoundarySnapshot,
	type RoomCard,
} from "./boundary-types.ts";

// ---- Slice 1: Global Inner Boundary Projection ----

export function projectGlobalBoundary(input: GlobalBoundaryInput): GlobalBoundarySnapshot {
	const now = input.now ?? Date.now();
	const decayMs = input.motionDecayMs ?? DEFAULT_MOTION_DECAY_MS;
	const reviewWindowMs = input.reviewWindowMs ?? DEFAULT_REVIEW_WINDOW_MS;
	const live = input.live ?? {};
	const dismissed = input.dismissedReviews ?? {};
	const idx = buildPlaceIndex(input, now);
	const today = dayIso(now);

	const byId = new Map(input.todos.map((t) => [t.id, t]));
	const openByOwner = countOpenTodosByOwner(input.todos, idx.rootId);
	const your_move: BoundaryCard[] = [];
	const in_motion: BoundaryCard[] = [];
	const ready_for_review: BoundaryCard[] = [];
	const interior: BoundaryCard[] = [];

	const roomsWithMotionTodo = new Set<number>();
	const reviewCoveredArtifacts = new Set<number>();
	let openGateCount = 0;

	// Helper to attach owner/room metadata to a todo card.
	const ownerMeta = (t: TodoItem) => {
		const oid = ownerId(t.owner, idx.rootId) ?? idx.rootId;
		const rid = enclosingRoomOf(oid, idx);
		const ownerLabel = idx.titles.get(oid) ?? (oid === idx.rootId ? "Main" : String(oid));
		const roomTitle = rid !== undefined ? idx.titles.get(rid) : undefined;
		const scope = classifyTodoScope(t, oid, idx, byId);
		return { oid, rid, ownerLabel, roomTitle, scope };
	};

	for (const t of input.todos) {
		const { oid, rid, ownerLabel, roomTitle, scope } = ownerMeta(t);
		const line = live[t.id];
		const allPrs = projectTodoPrs(t, now);
		const dedicatedActive = hasDedicatedOwnerMotion(oid, idx, openByOwner);
		const lane = projectTodoLane(t, {
			now, line, prs: allPrs, dedicatedActive, decayMs, reviewWindowMs,
			hasOpenParent: Boolean(t.parent && byId.get(t.parent)?.status !== "done"),
		});
		if (!lane) continue;
		const updatedAt = Math.max(lastSeen(t), line?.at ?? 0);
		const lastRealMoveAt = updatedAt > 0 ? updatedAt : null;
		const links = buildCardLinks({
			todoId: t.id,
			ownerId: oid,
			ownerLabel,
			roomId: rid,
			roomTitle,
			prs: allPrs,
			rootId: idx.rootId,
		});

		const card = { id: `todo:${t.id}`, kind: "todo" as const, lane, scope, title: t.text };
		const owner = {
			todoId: t.id,
			...(rid !== undefined ? { roomId: rid, roomTitle } : {}),
			ownerId: oid,
			ownerLabel,
			status: t.status,
		};

		// ---- Done items ----
		if (t.status === "done") {
			if (lane === "interior") {
				interior.push({
					...card,
					...(t.outcome ? { subtitle: t.outcome } : {}),
					...owner,
					disposition: "wont_do",
					interiorReason: "wont_do",
					lastRealMoveAt,
					links,
					actions: ["reopen", "open"],
					updatedAt,
				});
				continue;
			}
			const doneAt = t.done ?? t.touched ?? 0;
			const mergedPr = allPrs.find((p) => p.state === "merged");
			const summary = t.outcome?.trim() || (mergedPr ? `Merged PR #${mergedPr.number}` : "Completed");
			const commit = mergedPr?.mergeSha ?? extractCommitHint(t.outcome);
			ready_for_review.push({
				...card,
				subtitle: summary,
				...owner,
				disposition: "done",
				review: {
					kind: "done_todo",
					summary,
					at: doneAt,
					...(commit ? { commit } : {}),
				},
				lastRealMoveAt: doneAt,
				links,
				actions: ["dismiss_review", "open", ...(rid && rid !== idx.rootId ? (["zoom_room"] as const) : [])],
				updatedAt: doneAt,
			});
			continue;
		}

		// ---- Open items ----
		const overdue = Boolean(t.due && t.due < today);
		if (lane === "your_move") {
			const unparkedGate = Boolean(t.gate && !t.parked && !t.pending);
			const parkedGate = Boolean(t.gate && t.parked && !t.pending);
			const userBlocked = isUserBlocked(line);
			if (unparkedGate) openGateCount++;
			const gate = buildGateInfo(t);
			const actions: BoundaryCardAction[] = [];
			if (gate) actions.push("gate_answer");
			actions.push("done", "wont_do", "quiet", "open");
			if (rid && rid !== idx.rootId) actions.push("zoom_room");
			your_move.push({
				...card,
				...(t.next && !gate ? { subtitle: t.next } : {}),
				...owner,
				...(t.boundary ? { boundary: t.boundary } : {}),
				...(t.priority ? { priority: true } : {}),
				...(t.due ? { due: t.due } : {}),
				...(overdue ? { overdue: true } : {}),
				...(parkedGate ? { parked: true } : {}),
				...(gate ? { gate } : {}),
				...(userBlocked
					? {
							motion: {
								state: "blocked",
								label: line?.why || "Blocked waiting for you",
								at: line?.at ?? updatedAt,
								live: false,
								activeTurns: 0,
								activeWorkers: 0,
							},
						}
					: {}),
				lastRealMoveAt,
				links,
				actions,
				updatedAt,
			});
			continue;
		}

		if (lane === "ready_for_review") {
			const reviewAt = Math.max(t.touched ?? 0, t.created ?? 0);
			const summary = t.next || t.outcome || t.text;
			ready_for_review.push({
				...card,
				subtitle: summary,
				...owner,
				...(t.boundary ? { boundary: t.boundary } : {}),
				...(t.priority ? { priority: true } : {}),
				review: {
					kind: "ready_todo",
					summary,
					at: reviewAt,
				},
				lastRealMoveAt,
				links,
				actions: ["dismiss_review", "done", "wont_do", "open", ...(rid && rid !== idx.rootId ? (["zoom_room"] as const) : [])],
				updatedAt,
			});
			continue;
		}

		if (lane === "in_motion") {
			const hasLiveWorker = Boolean(line?.live);
			const activePrs = allPrs.filter((p) => p.active);
			const hasActivePr = activePrs.length > 0;
			const dedicatedTurns = dedicatedActive ? (idx.activeTurns.get(oid) ?? 0) : 0;
			const dedicatedWorkers = dedicatedActive ? (idx.activeWorkers.get(oid) ?? 0) : 0;
			if (rid !== undefined) roomsWithMotionTodo.add(rid);
			const motionAt = Math.max(
				t.pending?.at ?? 0,
				line?.live ? (line.at ?? now) : 0,
				activePrs.reduce((m, p) => Math.max(m, p.updatedAt ?? 0), 0),
				t.touched ?? 0,
			);
			const motionState = t.pending
				? "handling"
				: line?.live
					? line.state
					: hasActivePr
						? activePrs[0].phase
						: dedicatedActive
							? "working"
							: "active";
			const label = formatMotionLabel(t, line, activePrs, dedicatedActive);
			const actions: BoundaryCardAction[] = [
				t.boundary === "pinned" ? "unpin" : "pin",
				"quiet",
				"done",
				"wont_do",
				"open",
			];
			if (rid && rid !== idx.rootId) actions.push("zoom_room");
			in_motion.push({
				...card,
				subtitle: label,
				...owner,
				...(t.boundary ? { boundary: t.boundary } : {}),
				...(t.priority ? { priority: true } : {}),
				...(t.due ? { due: t.due } : {}),
				...(overdue ? { overdue: true } : {}),
				motion: {
					state: motionState,
					label,
					at: motionAt || now,
					live: hasLiveWorker || dedicatedActive || Boolean(t.pending),
					activeTurns: dedicatedTurns,
					activeWorkers: dedicatedWorkers + (hasLiveWorker ? 1 : 0),
					...(activePrs.length ? { prs: activePrs } : {}),
				},
				lastRealMoveAt: motionAt > 0 ? motionAt : lastRealMoveAt,
				links,
				actions,
				updatedAt: Math.max(updatedAt, motionAt),
			});
			continue;
		}

		const interiorReason: InteriorReason =
			t.boundary === "interior" ? "quieted" : t.someday ? "someday" : "quiet";
		interior.push({
			...card,
			...(t.next ? { subtitle: t.next } : {}),
			...owner,
			...(t.boundary ? { boundary: t.boundary } : {}),
			...(t.someday ? { someday: true } : {}),
			...(t.due ? { due: t.due } : {}),
			...(overdue ? { overdue: true } : {}),
			interiorReason,
			lastRealMoveAt,
			links,
			actions: [t.boundary === "interior" ? "unpin" : "pin", "advance", "start", "done", "wont_do", "open"],
			updatedAt,
		});
	}

	// ---- Auto-synthesized Room Motion cards & Room Summaries (from live sheaf + observe) ----
	const roomIds = new Set<number>();
	for (const r of input.rooms ?? []) roomIds.add(r.id);
	for (const n of input.sheaf?.nodes ?? []) if (n.room && n.id !== idx.rootId) roomIds.add(n.id);

	const rooms: BoundaryRoomSummary[] = [];
	const candidateMotionRooms: Array<{
		roomId: number;
		title: string;
		activeTurns: number;
		activeWorkers: number;
		liveMotionNow: boolean;
		lastAt: number | null;
		members: Set<number>;
	}> = [];
	for (const roomId of roomIds) {
		if (roomId === idx.rootId || idx.muted.has(roomId)) continue;
		const title = idx.titles.get(roomId) ?? `Room ${roomId}`;
		const members = subsiteOfRoom(roomId, idx);

		let rActiveTurns = 0;
		let rActiveWorkers = 0;
		let rLastAt: number | null = null;
		for (const mid of members) {
			rActiveTurns += idx.activeTurns.get(mid) ?? 0;
			rActiveWorkers += idx.activeWorkers.get(mid) ?? 0;
			const la = idx.lastAt.get(mid) ?? 0;
			if (la > (rLastAt ?? 0)) rLastAt = la;
		}

		// Count todos belonging to this room's subsite across the 4 room lanes.
		let rShipped = 0;
		let rYourReview = 0;
		let rQueued = 0;
		let rPruned = 0;
		let rInMotion = 0;
		for (const t of input.todos) {
			const oid = ownerId(t.owner, idx.rootId);
			if (oid === undefined || !members.has(oid)) continue;
			if (t.status === "done") {
				if (t.disposition === "wont_do") rPruned++;
				else rShipped++;
				continue;
			}
			const tPrs = projectTodoPrs(t, now).filter((p) => p.active);
			const tLine = live[t.id];
			if ((t.gate && !t.pending) || isUserBlocked(tLine) || (t.who === "max" && !t.someday) || hasReadyReviewSignal(t, tPrs)) {
				rYourReview++;
			} else if (t.someday || t.boundary === "interior") {
				rPruned++;
			} else {
				rQueued++;
				if (tLine?.live || tPrs.length > 0 || (t.status === "active" && (t.touched ?? 0) >= now - decayMs)) {
					rInMotion++;
				}
			}
		}

		const liveMotionNow = rActiveTurns > 0 || rActiveWorkers > 0;
		const recentlySteered = rLastAt !== null && rLastAt >= now - decayMs;
		if (liveMotionNow) rInMotion = Math.max(rInMotion, 1);

		if (liveMotionNow || recentlySteered || rYourReview > 0 || rQueued > 0 || rShipped > 0 || rPruned > 0) {
			rooms.push({
				roomId,
				title,
				scope: classifyRoomScope(roomId, idx),
				toposHash: `#topos/room/${roomId}`,
				inMotion: rInMotion,
				yourReview: rYourReview,
				queued: rQueued,
				shipped: rShipped,
				pruned: rPruned,
				activeTurns: rActiveTurns,
				activeWorkers: rActiveWorkers,
				lastAt: rLastAt,
			});
		}

		if (!roomsWithMotionTodo.has(roomId) && (liveMotionNow || recentlySteered)) {
			candidateMotionRooms.push({ roomId, title, activeTurns: rActiveTurns, activeWorkers: rActiveWorkers, liveMotionNow, lastAt: rLastAt, members });
		}
	}

	// 1) Skip passive umbrella parent rooms when a child room already carries motion and the parent has no direct motion.
	const activeChildRoomIds = new Set<number>([...roomsWithMotionTodo, ...candidateMotionRooms.map((r) => r.roomId)]);
	const survivingMotionRooms = candidateMotionRooms.filter((r) => {
		const hasActiveChildRoom = [...r.members].some((mid) => mid !== r.roomId && idx.isRoom.has(mid) && activeChildRoomIds.has(mid));
		const directMotion =
			(idx.activeTurns.get(r.roomId) ?? 0) > 0 ||
			(idx.activeWorkers.get(r.roomId) ?? 0) > 0 ||
			(idx.lastAt.get(r.roomId) ?? 0) >= now - decayMs;
		return !(hasActiveChildRoom && !directMotion);
	});
	// 2) Fold active descendant sub-rooms into their surviving parent room on the global boundary
	// (e.g. Track 1..5 fold into Graceland; zooming into Graceland shows them on its room Kanban).
	const foldedChildrenByParent = new Map<number, number>();
	const topLevelMotionRooms = survivingMotionRooms.filter((r) => {
		const enclosingParent = survivingMotionRooms.find((p) => p.roomId !== r.roomId && p.members.has(r.roomId));
		if (enclosingParent) {
			foldedChildrenByParent.set(enclosingParent.roomId, (foldedChildrenByParent.get(enclosingParent.roomId) ?? 0) + 1);
			return false;
		}
		return true;
	});
	for (const r of topLevelMotionRooms) {
		const parts: string[] = [];
		if (r.activeTurns > 0) parts.push(`${r.activeTurns} active ${r.activeTurns === 1 ? "turn" : "turns"}`);
		if (r.activeWorkers > 0) parts.push(`${r.activeWorkers} running ${r.activeWorkers === 1 ? "worker" : "workers"}`);
		const foldedChildren = foldedChildrenByParent.get(r.roomId) ?? 0;
		if (foldedChildren > 0) parts.push(`${foldedChildren} active ${foldedChildren === 1 ? "sub-room" : "sub-rooms"}`);
		const label = parts.length ? parts.join(" · ") : "Recently active";
		const topArtifact = (idx.artifactsByRoom.get(r.roomId) ?? [])[0];
		in_motion.push({
			id: `room:${r.roomId}`,
			kind: "room_motion",
			lane: "in_motion",
			scope: classifyRoomScope(r.roomId, idx),
			title: r.title,
			subtitle: label,
			roomId: r.roomId,
			roomTitle: r.title,
			ownerId: r.roomId,
			ownerLabel: r.title,
			motion: {
				state: r.liveMotionNow ? "working" : "recent",
				label,
				at: r.lastAt ?? now,
				live: r.liveMotionNow,
				activeTurns: r.activeTurns,
				activeWorkers: r.activeWorkers,
			},
			lastRealMoveAt: r.lastAt,
			links: buildCardLinks({
				ownerId: r.roomId,
				ownerLabel: r.title,
				roomId: r.roomId,
				roomTitle: r.title,
				artifactId: topArtifact?.id,
				artifactTitle: topArtifact?.title,
				rootId: idx.rootId,
			}),
			actions: ["zoom_room", "advance", "open"],
			updatedAt: r.lastAt ?? now,
		});
	}

	// ---- Auto-synthesized Deliverable Artifacts in Ready for Review (bounded, dismissible) ----
	let synthCount = 0;
	const deliverableCandidates = [...(input.artifacts ?? [])]
		.filter((a) => {
			if (!a.path || !DELIVERABLE_EXT_RE.test(a.path)) return false;
			const at = a.updatedAt ?? a.createdAt ?? 0;
			if (!at || now - at > reviewWindowMs) return false;
			const rid = enclosingRoomOf(a.id, idx);
			if (rid !== undefined && idx.muted.has(rid)) return false;
			if (reviewCoveredArtifacts.has(a.id)) return false;
			const cid = `artifact:${a.id}`;
			if (dismissed[cid] && dismissed[cid] >= at) return false;
			return true;
		})
		.sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));

	for (const a of deliverableCandidates) {
		if (synthCount >= MAX_SYNTHETIC_DELIVERABLES) break;
		const at = a.updatedAt ?? a.createdAt ?? now;
		const rid = enclosingRoomOf(a.id, idx);
		const roomTitle = rid !== undefined ? idx.titles.get(rid) : undefined;
		ready_for_review.push({
			id: `artifact:${a.id}`,
			kind: "deliverable",
			lane: "ready_for_review",
			scope: rid !== undefined ? classifyRoomScope(rid, idx) : "goal",
			title: a.title,
			subtitle: a.path,
			...(rid !== undefined ? { roomId: rid, roomTitle } : {}),
			ownerId: a.id,
			ownerLabel: a.title,
			review: {
				kind: "artifact",
				summary: a.path ?? a.title,
				at,
				path: a.path,
				artifactId: a.id,
			},
			lastRealMoveAt: at,
			links: buildCardLinks({
				ownerId: a.id,
				ownerLabel: a.title,
				roomId: rid,
				roomTitle,
				artifactId: a.id,
				artifactTitle: a.title,
				path: a.path,
				rootId: idx.rootId,
			}),
			actions: ["dismiss_review", "open", ...(rid && rid !== idx.rootId ? (["zoom_room"] as const) : [])],
			updatedAt: at,
		});
		synthCount++;
	}

	// ---- Canonical lane ordering ----
	your_move.sort((a, b) => {
		const aParked = a.parked ? 1 : 0;
		const bParked = b.parked ? 1 : 0;
		if (aParked !== bParked) return aParked - bParked;
		const aGate = a.gate ? 1 : 0;
		const bGate = b.gate ? 1 : 0;
		if (aGate !== bGate) return bGate - aGate;
		const aOver = a.overdue ? 1 : 0;
		const bOver = b.overdue ? 1 : 0;
		if (aOver !== bOver) return bOver - aOver;
		const aPri = a.priority ? 1 : 0;
		const bPri = b.priority ? 1 : 0;
		if (aPri !== bPri) return bPri - aPri;
		return (a.gate?.gateAt ?? a.updatedAt) - (b.gate?.gateAt ?? b.updatedAt);
	});

	in_motion.sort((a, b) => {
		const aLive = a.motion?.live ? 1 : 0;
		const bLive = b.motion?.live ? 1 : 0;
		if (aLive !== bLive) return bLive - aLive;
		const aPin = a.boundary === "pinned" || a.priority ? 1 : 0;
		const bPin = b.boundary === "pinned" || b.priority ? 1 : 0;
		if (aPin !== bPin) return bPin - aPin;
		return b.updatedAt - a.updatedAt;
	});

	ready_for_review.sort((a, b) => b.updatedAt - a.updatedAt);

	const interiorOrder: Record<InteriorReason, number> = { quiet: 0, someday: 1, quieted: 2, wont_do: 3 };
	interior.sort((a, b) => {
		const ra = interiorOrder[a.interiorReason ?? "quiet"];
		const rb = interiorOrder[b.interiorReason ?? "quiet"];
		if (ra !== rb) return ra - rb;
		return b.updatedAt - a.updatedAt;
	});

	rooms.sort(
		(a, b) =>
			b.activeWorkers + b.activeTurns - (a.activeWorkers + a.activeTurns) ||
			b.yourReview - a.yourReview ||
			b.inMotion - a.inMotion ||
			(b.lastAt ?? 0) - (a.lastAt ?? 0),
	);

	const goals = projectGoals({
		input,
		idx,
		byId,
		live,
		openByOwner,
		now,
		decayMs,
		reviewWindowMs,
		stallMs: input.stallMs,
	});

	const allBoundaryCards = [...your_move, ...in_motion, ...ready_for_review, ...interior];
	const systemCount = allBoundaryCards.filter((c) => c.scope === "system").length;

	return {
		version: 1,
		at: now,
		decayMs,
		reviewWindowMs,
		counts: {
			your_move: your_move.length,
			in_motion: in_motion.length,
			ready_for_review: ready_for_review.length,
			interior: interior.length,
			gates: openGateCount,
			activeRooms: rooms.filter((r) => r.inMotion > 0 || r.activeTurns > 0 || r.activeWorkers > 0).length,
			goals: goals.length,
			goalsNeedsYou: goals.filter((g) => g.status === "needs_you").length,
			goalsInMotion: goals.filter((g) => g.status === "in_motion").length,
			goalsStalled: goals.filter((g) => g.status === "stalled").length,
			system: systemCount,
		},
		goals,
		lanes: { your_move, in_motion, ready_for_review, interior },
		rooms,
	};
}

