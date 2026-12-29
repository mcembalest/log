// Slice 2: Fractal Room Kanban projection (shipped | your_review | queued | pruned) scoped to a room subsite.
import { projectTodoPrs, shortSha } from "./prs.ts";
import { lastSeen, ownerId } from "./todos.ts";
import { projectRoomGoal } from "./boundary-goals.ts";
import {
	ancestorsOfRoom,
	buildCardLinks,
	buildGateInfo,
	buildPlaceIndex,
	classifyRoomScope,
	classifyTodoScope,
	countOpenTodosByOwner,
	dayIso,
	DEFAULT_MOTION_DECAY_MS,
	DEFAULT_REVIEW_WINDOW_MS,
	DELIVERABLE_EXT_RE,
	extractCommitHint,
	formatMotionLabel,
	hasDedicatedOwnerMotion,
	hasReadyReviewSignal,
	isUserBlocked,
	MAX_ROOM_SHIPPED,
	subsiteOfRoom,
	type BoundaryCardAction,
	type RoomBoundaryInput,
	type RoomBoundarySnapshot,
	type RoomCard,
} from "./boundary-types.ts";

// ---- Slice 2: Fractal Room Kanban Projection ----

export function projectRoomBoundary(input: RoomBoundaryInput): RoomBoundarySnapshot | undefined {
	const now = input.now ?? Date.now();
	const decayMs = input.motionDecayMs ?? DEFAULT_MOTION_DECAY_MS;
	const reviewWindowMs = input.reviewWindowMs ?? DEFAULT_REVIEW_WINDOW_MS;
	const live = input.live ?? {};
	const dismissed = input.dismissedReviews ?? {};
	const idx = buildPlaceIndex(input, now);
	const { roomId } = input;
	if (!idx.isRoom.has(roomId) && !idx.titles.has(roomId)) return undefined;

	const title = idx.titles.get(roomId) ?? `Room ${roomId}`;
	const members = subsiteOfRoom(roomId, idx);
	const ancestors = ancestorsOfRoom(roomId, idx);
	const today = dayIso(now);

	let activeTurns = 0;
	let activeWorkers = 0;
	for (const mid of members) {
		activeTurns += idx.activeTurns.get(mid) ?? 0;
		activeWorkers += idx.activeWorkers.get(mid) ?? 0;
	}

	const byId = new Map(input.todos.map((t) => [t.id, t]));
	const openByOwner = countOpenTodosByOwner(input.todos, idx.rootId);
	const roomScope = classifyRoomScope(roomId, idx);
	const shipped: RoomCard[] = [];
	const your_review: RoomCard[] = [];
	const queued: RoomCard[] = [];
	const pruned: RoomCard[] = [];

	const roomTodoIds = new Set<string>();
	const coveredCommits = new Set<string>();

	for (const t of input.todos) {
		const oid = ownerId(t.owner, idx.rootId);
		if (oid === undefined || !members.has(oid)) continue;
		roomTodoIds.add(t.id);
		const ownerLabel = idx.titles.get(oid) ?? String(oid);
		const scope = classifyTodoScope(t, oid, idx, byId);
		const line = live[t.id];
		const allPrs = projectTodoPrs(t, now);
		const activePrs = allPrs.filter((p) => p.active);
		const updatedAt = Math.max(lastSeen(t), line?.at ?? 0);
		const lastRealMoveAt = updatedAt > 0 ? updatedAt : null;
		const overdue = Boolean(t.due && t.due < today);
		const links = buildCardLinks({
			todoId: t.id,
			ownerId: oid,
			ownerLabel,
			roomId,
			roomTitle: title,
			prs: allPrs,
			rootId: idx.rootId,
		});

		for (const p of allPrs) if (p.mergeSha) coveredCommits.add(p.mergeSha.slice(0, 7));

		// Done items -> Shipped or Pruned (won't_do).
		if (t.status === "done") {
			if (t.disposition === "wont_do") {
				pruned.push({
					id: `todo:${t.id}`,
					kind: "todo",
					lane: "pruned",
					scope,
					title: t.text,
					...(t.outcome ? { subtitle: t.outcome } : {}),
					todoId: t.id,
					roomId,
					roomTitle: title,
					ownerId: oid,
					ownerLabel,
					status: "done",
					disposition: "wont_do",
					interiorReason: "wont_do",
					lastRealMoveAt,
					links,
					actions: ["reopen", "open"],
					updatedAt,
				});
			} else {
				const doneAt = t.done ?? updatedAt;
				const mergedPr = allPrs.find((p) => p.state === "merged");
				const commitHash = mergedPr?.mergeSha ?? extractCommitHint(t.outcome);
				if (commitHash) coveredCommits.add(commitHash.slice(0, 7));
				shipped.push({
					id: `todo:${t.id}`,
					kind: "todo",
					lane: "shipped",
					scope,
					title: t.text,
					...(t.outcome ? { subtitle: t.outcome } : {}),
					todoId: t.id,
					roomId,
					roomTitle: title,
					ownerId: oid,
					ownerLabel,
					status: "done",
					disposition: "done",
					...(commitHash ? { commit: { hash: shortSha(commitHash) } } : {}),
					lastRealMoveAt: doneAt > 0 ? doneAt : null,
					links,
					actions: ["open", "reopen"],
					updatedAt: doneAt,
				});
			}
			continue;
		}

		// Open items in the room:
		const gate = buildGateInfo(t);
		const userBlocked = isUserBlocked(line);
		const needsReview =
			Boolean(gate && !t.pending) ||
			userBlocked ||
			(t.who === "max" && !t.someday && t.boundary !== "interior") ||
			(t.boundary !== "interior" && hasReadyReviewSignal(t, activePrs)) ||
			activePrs.some((p) => p.deployGate?.status === "pending" || p.whoseMove === "max");

		if (needsReview) {
			const actions: BoundaryCardAction[] = [];
			if (gate && !t.pending) actions.push("gate_answer");
			if (!gate && hasReadyReviewSignal(t, activePrs)) actions.push("dismiss_review");
			actions.push("done", "wont_do", "open");
			your_review.push({
				id: `todo:${t.id}`,
				kind: "todo",
				lane: "your_review",
				scope,
				title: t.text,
				...(t.next && !gate ? { subtitle: t.next } : {}),
				todoId: t.id,
				roomId,
				roomTitle: title,
				ownerId: oid,
				ownerLabel,
				status: t.status,
				...(t.priority ? { priority: true } : {}),
				...(t.due ? { due: t.due } : {}),
				...(overdue ? { overdue: true } : {}),
				...(t.parked ? { parked: true } : {}),
				...(gate ? { gate } : {}),
				...(activePrs.length
					? {
							motion: {
								state: activePrs[0].phase,
								label: formatMotionLabel(t, line, activePrs, false),
								at: updatedAt,
								live: Boolean(line?.live),
								activeTurns: 0,
								activeWorkers: line?.live ? 1 : 0,
								prs: activePrs,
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

		if (t.someday || t.boundary === "interior") {
			pruned.push({
				id: `todo:${t.id}`,
				kind: "todo",
				lane: "pruned",
				scope,
				title: t.text,
				...(t.next ? { subtitle: t.next } : {}),
				todoId: t.id,
				roomId,
				roomTitle: title,
				ownerId: oid,
				ownerLabel,
				status: t.status,
				...(t.boundary ? { boundary: t.boundary } : {}),
				...(t.someday ? { someday: true } : {}),
				interiorReason: t.boundary === "interior" ? "quieted" : "someday",
				lastRealMoveAt,
				links,
				actions: ["advance", "start", "open", "wont_do"],
				updatedAt,
			});
			continue;
		}

		const dedicatedActive = hasDedicatedOwnerMotion(oid, idx, openByOwner);
		const inMotion =
			Boolean(line?.live) ||
			activePrs.length > 0 ||
			Boolean(t.pending) ||
			(t.status === "active" && ((t.touched ?? 0) >= now - decayMs || dedicatedActive));

		queued.push({
			id: `todo:${t.id}`,
			kind: "todo",
			lane: "queued",
			scope,
			title: t.text,
			subtitle: inMotion ? formatMotionLabel(t, line, activePrs, dedicatedActive) : t.next,
			todoId: t.id,
			roomId,
			roomTitle: title,
			ownerId: oid,
			ownerLabel,
			status: t.status,
			...(t.boundary ? { boundary: t.boundary } : {}),
			...(t.priority ? { priority: true } : {}),
			...(t.due ? { due: t.due } : {}),
			...(overdue ? { overdue: true } : {}),
			inMotion,
			...(inMotion
				? {
						motion: {
							state: line?.live ? line.state : activePrs[0]?.phase ?? (dedicatedActive ? "working" : "active"),
							label: formatMotionLabel(t, line, activePrs, dedicatedActive),
							at: updatedAt,
							live: Boolean(line?.live) || dedicatedActive || Boolean(t.pending),
							activeTurns: dedicatedActive ? (idx.activeTurns.get(oid) ?? 0) : 0,
							activeWorkers: (dedicatedActive ? (idx.activeWorkers.get(oid) ?? 0) : 0) + (line?.live ? 1 : 0),
							...(activePrs.length ? { prs: activePrs } : {}),
						},
					}
				: {}),
			lastRealMoveAt,
			links,
			actions: ["advance", ...(t.status !== "active" ? (["start"] as const) : []), "done", "wont_do", "open"],
			updatedAt,
		});
	}

	// Automatically enrich Shipped & Synced from room commits and DONE jobs (zero manual bookkeeping).
	for (const c of input.commits ?? []) {
		const belongs = c.roomId === roomId || (c.todoId && roomTodoIds.has(c.todoId));
		if (!belongs) continue;
		const short = c.hash.slice(0, 7);
		if (coveredCommits.has(short)) continue;
		coveredCommits.add(short);
		shipped.push({
			id: `commit:${short}`,
			kind: "commit",
			lane: "shipped",
			scope: roomScope,
			title: c.subject,
			subtitle: c.repo ? `${c.repo} · ${short}` : short,
			...(c.todoId ? { todoId: c.todoId } : {}),
			roomId,
			roomTitle: title,
			commit: { hash: short, ...(c.repo ? { repo: c.repo } : {}) },
			lastRealMoveAt: c.at,
			links: buildCardLinks({ todoId: c.todoId, roomId, roomTitle: title, rootId: idx.rootId }),
			actions: ["open"],
			updatedAt: c.at,
		});
	}

	for (const j of input.jobs ?? []) {
		if (j.outcome !== "DONE") continue;
		const fromId = j.from === "main" ? idx.rootId : /^\d+$/.test(String(j.from ?? "")) ? Number(j.from) : undefined;
		const belongs = (fromId !== undefined && members.has(fromId)) || (j.todo != null && roomTodoIds.has(j.todo));
		if (!belongs) continue;
		if (j.todo && shipped.some((c) => c.todoId === j.todo)) continue;
		const endAt = j.end ?? j.closed ?? j.start ?? j.set ?? 0;
		if (!endAt || now - endAt > 7 * 86_400_000) continue;
		shipped.push({
			id: `job:${j.id ?? endAt}`,
			kind: "job",
			lane: "shipped",
			scope: roomScope,
			title: j.name || j.brief || j.id || "Completed job",
			...(j.result ? { subtitle: String(j.result).slice(0, 140) } : {}),
			...(j.todo ? { todoId: j.todo } : {}),
			roomId,
			roomTitle: title,
			...(fromId !== undefined ? { ownerId: fromId, ownerLabel: idx.titles.get(fromId) } : {}),
			...(j.id ? { jobId: j.id } : {}),
			lastRealMoveAt: endAt,
			links: buildCardLinks({
				todoId: j.todo,
				ownerId: fromId,
				ownerLabel: fromId !== undefined ? idx.titles.get(fromId) : undefined,
				roomId,
				roomTitle: title,
				rootId: idx.rootId,
			}),
			actions: ["open"],
			updatedAt: endAt,
		});
	}

	// Fresh deliverable artifacts inside this room subsite -> Your Review (unless dismissed).
	for (const a of input.artifacts ?? []) {
		if (!members.has(a.id) || !a.path || !DELIVERABLE_EXT_RE.test(a.path)) continue;
		const at = a.updatedAt ?? a.createdAt ?? 0;
		if (!at || now - at > reviewWindowMs) continue;
		const cid = `artifact:${a.id}`;
		if (dismissed[cid] && dismissed[cid] >= at) continue;
		your_review.push({
			id: cid,
			kind: "deliverable",
			lane: "your_review",
			scope: roomScope,
			title: a.title,
			subtitle: a.path,
			roomId,
			roomTitle: title,
			ownerId: a.id,
			ownerLabel: a.title,
			review: { kind: "artifact", summary: a.path, at, path: a.path, artifactId: a.id },
			lastRealMoveAt: at,
			links: buildCardLinks({
				ownerId: a.id,
				ownerLabel: a.title,
				roomId,
				roomTitle: title,
				artifactId: a.id,
				artifactTitle: a.title,
				path: a.path,
				rootId: idx.rootId,
			}),
			actions: ["dismiss_review", "open"],
			updatedAt: at,
		});
	}

	shipped.sort((a, b) => b.updatedAt - a.updatedAt);
	your_review.sort((a, b) => (a.parked ? 1 : 0) - (b.parked ? 1 : 0) || (b.gate ? 1 : 0) - (a.gate ? 1 : 0) || b.updatedAt - a.updatedAt);
	queued.sort((a, b) => Number(!!b.inMotion) - Number(!!a.inMotion) || Number(!!b.priority) - Number(!!a.priority) || b.updatedAt - a.updatedAt);
	pruned.sort((a, b) => b.updatedAt - a.updatedAt);

	const cappedShipped = shipped.slice(0, MAX_ROOM_SHIPPED);
	const goal = projectRoomGoal({
		roomId,
		input,
		idx,
		byId,
		live,
		openByOwner,
		now,
		decayMs,
		reviewWindowMs,
		stallMs: input.stallMs,
		jobs: input.jobs,
		commits: input.commits,
	});

	return {
		version: 1,
		at: now,
		room: {
			id: roomId,
			title,
			scope: roomScope,
			ancestors,
			memberCount: members.size,
			activeTurns,
			activeWorkers,
			toposHash: `#topos/room/${roomId}`,
		},
		...(goal ? { goal } : {}),
		counts: {
			shipped: cappedShipped.length,
			your_review: your_review.length,
			queued: queued.length,
			pruned: pruned.length,
		},
		lanes: {
			shipped: cappedShipped,
			your_review,
			queued,
			pruned,
		},
	};
}

