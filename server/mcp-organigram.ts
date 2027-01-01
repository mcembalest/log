// Read-only Organigram projection for the MCP App (server/mcp-organigram-app.ts). No graph schema of its own: it builds
// the native ToposEntities list (explorer/topos-entities.ts catalogue/organList) from the threads a grant may see,
// then lays it out with the same buildMeshGraph the web Organigram draws, and keeps only granted nodes and the edges
// between them. What it never carries: mesh events or SSE, message text, thoughts, grants, MCP clients, accounts or
// devices. buildMeshGraph gets no snapshot and no sheaf, so it has none of those to place; the filter below drops
// even its generic placeholders (Log web, model host, device rows).
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { catalogue, organList } from "../explorer/topos-entities.ts";
import { buildMeshGraph, quadPath } from "../web/src/components/explorer/mesh-layout.ts";
import { EDGE_GRAMMAR } from "../web/src/components/explorer/visual-grammar.ts";
import type { ToposEntities } from "../web/src/components/explorer/topos-types.ts";

type Item = { id: number; title?: string; home?: number | null };
export type OrganigramTree = { root: number; rooms: Item[]; artifacts: Item[] };
/** Thread ids the grant may see, with their (already clipped) titles, exactly as scoped-mcp's index() returns them. */
export type Permitted = ReadonlyMap<number, { id: number; title: string; kind: string }>;

export type SceneNode = {
	id: string; label: string; sub?: string; role: string; zone: string; shape: string;
	x: number; y: number; r: number; w?: number; h?: number; cid?: number; status: string; total?: number;
};
export type SceneLink = { id: string; from: string; to: string; flowKind: string; d: string; width: number; dash?: string; stroke: string };
export type OrganigramScene = { width: number; height: number; nodes: SceneNode[]; links: SceneLink[] };

/** Nodes of the ring that stand for structure, not for a thread: kept so the picture reads as the Organigram. */
const STRUCTURAL = new Set(["rexcel", "other"]);
/** Zones that describe who talks to Log from outside. Never in this projection. */
const OUTSIDE = new Set(["web", "external", "host", "unconnected", "device"]);

export const STAGE_BOUNDS = { w: [320, 2400], h: [240, 2400] } as const;
export const DEFAULT_STAGE = { w: 1180, h: 660 } as const;

/** The grant's slice of the native Topos list: no sources (devices and accounts), no deleted threads. */
export function organigramTopos({ tree, permitted, db, organs, now = Date.now() }: {
	tree: OrganigramTree; permitted: Permitted; db: DatabaseSync; organs: Record<string, number>; now?: number;
}): { topos: ToposEntities; lastEntry: number } {
	const ok = (id: number) => permitted.has(id);
	const titled = (i: Item): Item => ({ ...i, title: permitted.get(i.id)?.title ?? "" });
	const rooms = tree.rooms.filter(i => ok(i.id)).map(titled);
	const items = tree.artifacts.filter(i => ok(i.id)).map(titled);
	const grantedOrgans = Object.fromEntries(Object.entries(organs).filter(([, id]) => ok(id)));
	const organRows = organList(grantedOrgans);
	const totals = new Map<number, number>();
	let lastEntry = 0;
	for (const r of db.prepare("SELECT conversation_id AS cid, count(*) AS n, max(id) AS last FROM entries GROUP BY conversation_id").all() as Array<{ cid: number; n: number; last: number }>) {
		const cid = Number(r.cid);
		if (!ok(cid)) continue;
		totals.set(cid, Number(r.n));
		lastEntry = Math.max(lastEntry, Number(r.last) || 0);
	}
	const threads = [...catalogue({ rooms, items, organs: organRows, root: tree.root }).values()]
		.filter(t => ok(t.id))
		.map(t => ({ ...t, total: totals.get(t.id) ?? 0 }));
	return {
		topos: { at: now, root: tree.root, sources: [], organs: organRows, ...(grantedOrgans.room ? { organRoom: grantedOrgans.room } : {}), threads },
		lastEntry,
	};
}

/** Native layout, then only granted nodes and edges whose ends both survive. */
export function organigramScene(topos: ToposEntities, organs: Record<string, number>, stage: { w: number; h: number } = DEFAULT_STAGE): OrganigramScene {
	const granted = new Set(topos.threads.map(t => t.id));
	const total = new Map(topos.threads.map(t => [t.id, t.total]));
	const ring = Object.fromEntries(Object.entries(organs).filter(([, id]) => granted.has(id)));
	const graph = buildMeshGraph(null, ring, null, { topos, stage });
	const nodes: SceneNode[] = [];
	for (const n of graph.nodes) {
		if (OUTSIDE.has(n.zone)) continue;
		if (n.cid !== undefined ? !granted.has(n.cid) : !STRUCTURAL.has(n.id)) continue;
		nodes.push({
			id: n.id, label: n.zone === "core" ? "Main chat" : n.label, ...(n.sub ? { sub: n.sub } : {}), role: n.zone === "core" ? "Main chat" : n.role, zone: n.zone, shape: n.shape,
			x: n.x, y: n.y, r: n.r, ...(n.w !== undefined && { w: n.w }), ...(n.h !== undefined && { h: n.h }),
			...(n.cid !== undefined && { cid: n.cid, total: total.get(n.cid) ?? 0 }), status: n.status,
		});
	}
	const kept = new Map(nodes.map(n => [n.id, n]));
	const links: SceneLink[] = [];
	for (const l of graph.links) {
		const a = kept.get(l.from), b = kept.get(l.to);
		if (!a || !b) continue;
		const g = EDGE_GRAMMAR[l.flowKind];
		links.push({ id: l.id, from: l.from, to: l.to, flowKind: l.flowKind, d: quadPath(a, b, l.bend), width: g.width, ...(g.dash ? { dash: g.dash } : {}), stroke: g.strokeVar });
	}
	return { width: graph.width, height: graph.height, nodes, links };
}

/** Changes when the granted structure, titles or any granted thread's entries change; cheap to compare. */
export function organigramRevision(topos: ToposEntities, lastEntry: number): string {
	const { at: _at, ...shape } = topos;
	return `e${lastEntry}-${createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 12)}`;
}
