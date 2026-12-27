// Types, pure room-subsite restriction, and boundary-stub projection for Topos SheafData.
// Treats the room ownership tree as a poset: a room's downward-closed subsite contains the room and all
// descendant rooms/artifacts. Edges with exactly one endpoint inside the subsite become explicit crossing stubs
// with stable IDs (never dropped silently, never double-counted).
import { buildActivityHistogram, type ActivityBucket, type ActivityEvent, type TimeBounds, type TimeWindowLod } from "./time-window.ts";

export type SheafState = "running" | "gated" | "blocked" | "idle" | "muted";
export type OmegaTruth = "incorporated" | "read" | "submitted" | "queued" | "unknown";

export interface SheafTurn {
	at: number;
	side: "in" | "out";
	w: number;
}

export interface SheafWorker {
	id: string;
	thread: number;
	name: string;
	cel?: string;
	status: string;
	started: number;
	ended: number | null;
	cost: number;
}

export interface SheafEdge {
	id: string;
	from: number;
	to: number;
	at: number;
	kind: string;
	truth: OmegaTruth;
	applied?: string | null;
	bbId?: number | null;
	refsOk?: number;
	refsBad?: number;
	preview?: string;
	/** Set only in room-scoped views when one endpoint lies outside the room subsite. */
	crossing?: "in" | "out";
}

export interface SheafNode {
	id: number;
	title: string;
	home: number | null;
	room: boolean;
	type?: string;
	path?: string;
	state: SheafState;
	stateReason?: string;
	turns: SheafTurn[];
	turnCount: number;
	usd: number;
	lastAt: number | null;
	openTodos: number;
	gates: number;
	queuedMail: number;
	runningWorkers: number;
	waits: number;
}

export type SheafClientKind = "web" | "mcp";
export type SheafClientStatus = "connected" | "scoped" | "historical";

export interface SheafClientEvidence {
	thread: number;
	count: number;
	lastAt: number;
	preview?: string;
}

export interface SheafClient {
	id: string;
	label: string;
	kind: SheafClientKind;
	status: SheafClientStatus;
	readOnly: boolean;
	/** Currently authorized read grant thread IDs (strictly current grant; never unioned with historical provenance). */
	threads: number[];
	/** Currently authorized send grant thread IDs, intersected with current read grant `threads`. */
	send: number[];
	/** Threads with prior observed MCP activity in window that are NOT in current `threads` (revoked/narrowed). */
	historicalThreads: number[];
	evidence: SheafClientEvidence[];
	lastAt: number | null;
	eventCount: number;
}

/** A real mereotopological connection cutting across rooms: a memory topic written by >=2 threads, or a cross-thread todo link. */
export type MereoOverlapKind = "memory" | "todo";

export interface MereoOverlap {
	id: string;
	kind: MereoOverlapKind;
	/** Memory topic, or todo text. */
	label: string;
	/** Distinct known thread IDs taking part, ascending. */
	threads: number[];
	/** Distinct top-level rooms (children of root, or root itself) containing those threads, ascending. */
	rooms: number[];
	/** Memory rows written (memory) or 1 (todo). */
	weight: number;
	lastAt: number | null;
	/** Todo link relation, when kind is "todo". */
	rel?: "waits" | "parent";
	todo?: string;
}

export interface SheafData {
	since: number;
	now: number;
	days: number;
	root: number;
	/** Global DB time span across entries and runs (enables smooth "All" span presets). */
	bounds?: TimeBounds;
	/** Server-computed activity density histogram over [since, now] for continuous scrubbing/zooming. */
	histogram?: ActivityBucket[];
	/** Resolution hint derived from window span (fine <= 6h, medium <= 3d, coarse > 3d). */
	lod?: TimeWindowLod;
	scope: SheafScope;
	truncation: SheafTruncation;
	nodes: SheafNode[];
	workers: SheafWorker[];
	edges: SheafEdge[];
	boundaryStubs: SheafBoundaryStub[];
	clients: SheafClient[];
	/** Real cross-room overlaps (shared memory topics, cross-thread todo waits/parents). Always populated (possibly empty). */
	overlaps: MereoOverlap[];
	counts: {
		states: Record<SheafState, number>;
		truths: Record<OmegaTruth, number>;
		activeWorkers: number;
		clients: number;
	};
}

export interface SheafSeed {
	id: number;
	title: string;
	home: number | null;
	room: boolean;
}

export interface SheafAncestor {
	id: number;
	title: string;
}

export type SheafScope =
	| { kind: "global" }
	| {
			kind: "room";
			roomId: number;
			title: string;
			ancestors: SheafAncestor[];
			nodeCount: number;
	  };

export interface SheafTruncation {
	edgesCut: boolean;
	edgeLimit: number;
	oldestEdgeAt: number | null;
	workersCut: boolean;
	workerLimit: number;
	oldestWorkerAt: number | null;
	overlapsCut: boolean;
	overlapLimit: number;
}

export interface SheafBoundaryStub {
	/** Stable outside thread ID (matches the external endpoint of crossing edges). */
	id: number;
	title: string;
	home: number | null;
	room: boolean;
	/** Nearest enclosing room ID outside the subsite (or self if room). */
	roomId: number;
	roomTitle: string;
	inCount: number;
	outCount: number;
	/** Stable crossing edge IDs touching this external thread (each counted once). */
	edgeIds: string[];
}

export class SheafRoomNotFoundError extends Error {
	readonly code = "UNKNOWN_ROOM";
	readonly roomId: number;
	constructor(roomId: number) {
		super(`Unknown room: ${roomId}`);
		this.name = "SheafRoomNotFoundError";
		this.roomId = roomId;
	}
}

/** Downward-closed subsite for `roomId` over the room ownership poset, or `null` if unknown or not a room. */
export const subsiteOf = (seeds: ReadonlyArray<SheafSeed>, roomId: number): Set<number> | null => {
	const byId = new Map(seeds.map((s) => [s.id, s]));
	const target = byId.get(roomId);
	if (!target || !target.room) return null;
	const children = new Map<number, number[]>();
	for (const s of seeds) {
		if (s.home === null) continue;
		let list = children.get(s.home);
		if (!list) children.set(s.home, (list = []));
		list.push(s.id);
	}
	const visited = new Set<number>([roomId]);
	const queue = [roomId];
	while (queue.length) {
		const cur = queue.shift()!;
		for (const child of children.get(cur) ?? []) {
			if (visited.has(child)) continue;
			visited.add(child);
			queue.push(child);
		}
	}
	return visited;
};

/** Path from the outermost ancestor (usually `root`) down to `roomId` inclusive. */
export const ancestorsOf = (seeds: ReadonlyArray<SheafSeed>, roomId: number): SheafAncestor[] => {
	const byId = new Map(seeds.map((s) => [s.id, s]));
	const chain: SheafAncestor[] = [];
	const seen = new Set<number>();
	let cur: number | null = roomId;
	while (cur !== null && !seen.has(cur)) {
		seen.add(cur);
		const node = byId.get(cur);
		if (!node) break;
		chain.push({ id: node.id, title: node.title });
		cur = node.home;
	}
	chain.reverse();
	return chain;
};

export const classifyCrossing = (from: number, to: number, subsite: ReadonlySet<number>): "in" | "out" | undefined => {
	const fIn = subsite.has(from);
	const tIn = subsite.has(to);
	if (fIn && !tIn) return "out";
	if (!fIn && tIn) return "in";
	return undefined;
};

const enclosingRoom = (seed: SheafSeed | undefined, seedsById: ReadonlyMap<number, SheafSeed>, root: number): { roomId: number; roomTitle: string } => {
	if (!seed) {
		const rootSeed = seedsById.get(root);
		return { roomId: root, roomTitle: rootSeed?.title ?? `#${root}` };
	}
	if (seed.room) return { roomId: seed.id, roomTitle: seed.title };
	let cur = seed.home;
	for (let hops = 0; hops < 16 && cur !== null; hops++) {
		const parent = seedsById.get(cur);
		if (!parent) break;
		if (parent.room) return { roomId: parent.id, roomTitle: parent.title };
		cur = parent.home;
	}
	const rootSeed = seedsById.get(root);
	return { roomId: root, roomTitle: rootSeed?.title ?? `#${root}` };
};

export const buildBoundaryStubs = (
	edges: ReadonlyArray<SheafEdge>,
	subsite: ReadonlySet<number>,
	seedsById: ReadonlyMap<number, SheafSeed>,
	root: number,
): SheafBoundaryStub[] => {
	const byExt = new Map<number, { stub: SheafBoundaryStub; seenEdges: Set<string> }>();
	for (const e of edges) {
		const crossing = e.crossing ?? classifyCrossing(e.from, e.to, subsite);
		if (!crossing) continue;
		const extId = crossing === "in" ? e.from : e.to;
		let entry = byExt.get(extId);
		if (!entry) {
			const ext = seedsById.get(extId);
			const enc = enclosingRoom(ext, seedsById, root);
			entry = {
				stub: {
					id: extId,
					title: ext?.title ?? `#${extId}`,
					home: ext?.home ?? null,
					room: ext?.room ?? false,
					roomId: enc.roomId,
					roomTitle: enc.roomTitle,
					inCount: 0,
					outCount: 0,
					edgeIds: [],
				},
				seenEdges: new Set(),
			};
			byExt.set(extId, entry);
		}
		if (entry.seenEdges.has(e.id)) continue;
		entry.seenEdges.add(e.id);
		if (crossing === "in") entry.stub.inCount++;
		else entry.stub.outCount++;
		entry.stub.edgeIds.push(e.id);
	}
	return [...byExt.values()].map((v) => v.stub).sort((a, b) => a.id - b.id);
};

export const restrictClients = (clients: ReadonlyArray<SheafClient>, subsite: ReadonlySet<number>): SheafClient[] => {
	const out: SheafClient[] = [];
	for (const c of clients) {
		const threads = c.threads.filter((tid) => subsite.has(tid));
		const readSet = new Set(threads);
		const send = c.send.filter((tid) => readSet.has(tid));
		const evidence = c.evidence.filter((ev) => subsite.has(ev.thread));
		const historicalThreads = evidence.map((ev) => ev.thread).filter((tid) => !readSet.has(tid));
		if (threads.length === 0 && historicalThreads.length === 0) continue;
		const currentEvidenceCount = evidence.filter((ev) => readSet.has(ev.thread)).reduce((sum, ev) => sum + ev.count, 0);
		const eventCount = evidence.reduce((sum, ev) => sum + ev.count, 0);
		const lastAt = evidence.length ? Math.max(...evidence.map((ev) => ev.lastAt)) : null;
		const status =
			c.kind === "web"
				? "connected"
				: threads.length === 0
					? "historical"
					: currentEvidenceCount > 0
						? "connected"
						: "scoped";
		out.push({
			...c,
			status,
			readOnly: send.length === 0,
			threads,
			send,
			historicalThreads,
			evidence,
			lastAt,
			eventCount,
		});
	}
	return out;
};

/**
 * Pure categorical restriction `restrict(data, roomId)` on an already-fetched SheafData.
 * Satisfies `restrict(restrict(X, A), B) = restrict(X, A ∩ B)` for nested rooms `B ⊆ A` and preserves exact edge IDs.
 */
export const restrictSheaf = (data: SheafData, roomId: number): SheafData => {
	const subsite = subsiteOf(data.nodes, roomId);
	if (!subsite) throw new SheafRoomNotFoundError(roomId);

	const seedsById = new Map<number, SheafSeed>();
	for (const s of data.boundaryStubs) {
		seedsById.set(s.id, { id: s.id, title: s.title, home: s.home, room: s.room });
		if (!seedsById.has(s.roomId)) {
			seedsById.set(s.roomId, { id: s.roomId, title: s.roomTitle, home: null, room: true });
		}
	}
	for (const n of data.nodes) seedsById.set(n.id, { id: n.id, title: n.title, home: n.home, room: n.room });

	const localAncestors = ancestorsOf(data.nodes, roomId);
	const ancestors =
		data.scope.kind === "room" && data.scope.ancestors.length > 0
			? [...data.scope.ancestors.slice(0, -1), ...localAncestors]
			: localAncestors;
	const target = seedsById.get(roomId)!;

	const nodes = data.nodes.filter((n) => subsite.has(n.id));
	const workers = data.workers.filter((w) => subsite.has(w.thread));
	const edges: SheafEdge[] = [];
	for (const e of data.edges) {
		if (!subsite.has(e.from) && !subsite.has(e.to)) continue;
		const crossing = classifyCrossing(e.from, e.to, subsite);
		const copy: SheafEdge = { ...e };
		if (crossing) copy.crossing = crossing;
		else delete copy.crossing;
		edges.push(copy);
	}
	const boundaryStubs = buildBoundaryStubs(edges, subsite, seedsById, data.root);
	const overlaps = data.overlaps.filter((o) => o.threads.some((tid) => subsite.has(tid)));
	const clients = restrictClients(data.clients, subsite);

	const states: Record<SheafState, number> = { running: 0, gated: 0, blocked: 0, idle: 0, muted: 0 };
	for (const n of nodes) states[n.state]++;
	const truths: Record<OmegaTruth, number> = { incorporated: 0, read: 0, submitted: 0, queued: 0, unknown: 0 };
	for (const e of edges) truths[e.truth]++;

	const histogram = data.histogram
		? buildActivityHistogram(
				[
					...nodes.flatMap((n): ActivityEvent[] => n.turns.map((t) => ({ at: t.at, kind: "turn" }))),
					...edges.map((e): ActivityEvent => ({ at: e.at, kind: "edge" })),
					...workers.map((w): ActivityEvent => ({ at: w.started, kind: "worker" })),
				],
				data.since,
				data.now,
				data.histogram.length,
			)
		: undefined;

	return {
		...data,
		...(histogram ? { histogram } : {}),
		scope: { kind: "room", roomId, title: target.title, ancestors, nodeCount: nodes.length },
		truncation: {
			...data.truncation,
			oldestEdgeAt: edges.length ? edges[0].at : null,
			oldestWorkerAt: workers.length ? workers[0].started : null,
		},
		nodes,
		workers,
		edges,
		boundaryStubs,
		clients,
		overlaps,
		counts: {
			states,
			truths,
			activeWorkers: workers.filter((w) => w.ended === null && (w.status === "running" || w.status === "queued" || w.status === "active")).length,
			clients: clients.length,
		},
	};
};
