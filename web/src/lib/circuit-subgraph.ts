// Progressive-discovery helpers for Codemode circuit diagrams (pure, no React).
//
// - Semantic level of detail (LOD) for a rendered scale, so a fitted bird's-eye circuit keeps every real node, wire,
//   loop deck and compound sub-circuit while dropping only text that would be unreadable at that scale.
// - Subgraph extraction with explicit boundary ports, so any loop / compound / stage can be unpacked into its own
//   standalone circuit (stacked modal) that `layoutCircuit()` lays out cleanly with no orphaned wires.
// - Region partitioning (loop decks, compound sub-circuits, layer stages) that names structure instead of black-boxing it.
// - Touch disambiguation for bird's-eye taps, where individual boxes are smaller than a fingertip.
import type { CircuitLayout, PlacedNode } from "@/lib/dataflow-layout"
import type { DataflowEdge, DataflowNode, JsDataflowGraph, ReturnEntry } from "@/lib/js-dataflow-types"
import type { SqlPlan, SqlPlanNode } from "@/lib/sql-plan"

// ============================================================================
// Semantic level of detail
// ============================================================================

export type CircuitLod = "schematic" | "compact" | "full"

export const LOD_SCHEMATIC_BELOW = 0.45
export const LOD_COMPACT_BELOW = 0.72
/** Below this rendered scale, taps are disambiguated by region instead of relying on tiny hit targets. */
export const TOUCH_PICK_BELOW = 0.58
/** Comfortable rendered touch target size (px). */
export const COMFORT_TOUCH_PX = 32
/** Fingertip search radius (px, in screen space). */
export const TOUCH_RADIUS_PX = 22

export function lodForScale(effScale: number): CircuitLod {
  if (!Number.isFinite(effScale) || effScale < LOD_SCHEMATIC_BELOW) return "schematic"
  if (effScale < LOD_COMPACT_BELOW) return "compact"
  return "full"
}

/** Optical stroke compensation so wires, borders and pins stay crisp when the whole circuit is rendered small. */
export function lodStrokeBoost(lod: CircuitLod, renderScale = 1): number {
  if (lod === "schematic") return Math.min(2.4, Math.max(1.15, 0.75 / Math.max(0.18, renderScale)))
  if (lod === "compact") return 1.15
  return 1
}

// ============================================================================
// Subgraph extraction
// ============================================================================

export type BoundaryPort = {
  /** Outside node id, or "RETURN" for the script's return value */
  nodeId: string
  kind: "node" | "return"
  name: string
  sym: string
  line?: number
  /** Wire labels (variable names / return keys) crossing the boundary */
  edgeLabels: string[]
  /** Member nodes on the inside of the boundary this port connects to */
  memberIds: string[]
}

export type ExtractedSubgraph = {
  title: string
  graph: JsDataflowGraph
  memberIds: string[]
  boundaryInputs: BoundaryPort[]
  boundaryOutputs: BoundaryPort[]
}

export const nodeName = (n: DataflowNode) => n.varName || n.toolName || n.opLabel

const pushUnique = (list: string[], v: string | undefined) => {
  if (v && !list.includes(v)) list.push(v)
}

function cloneMember(n: DataflowNode, sel: Set<string>): DataflowNode {
  const copy: DataflowNode = { ...n }
  if (n.loopInfo) copy.loopInfo = { ...n.loopInfo, bodyNodeIds: n.loopInfo.bodyNodeIds.filter((id) => sel.has(id)) }
  if (n.explicitLoopBodyIds) copy.explicitLoopBodyIds = n.explicitLoopBodyIds.filter((id) => sel.has(id))
  return copy
}

/**
 * Build a standalone circuit from `nodeIds`, keeping every internal edge and node annotation (loops, SQL plans,
 * depth stacks, calls). Wires that cross the boundary become explicit ports: upstream inputs enter through the top
 * terminal (members without internal parents become roots), and downstream consumers / script returns, plus any
 * internal sink, exit through the bottom terminal so nothing is left dangling.
 */
export function extractSubgraph(graph: JsDataflowGraph, nodeIds: string[], opts?: { title?: string }): ExtractedSubgraph {
  const known = new Set(graph.nodes.map((n) => n.id))
  const sel = new Set(nodeIds.filter((id) => known.has(id)))
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const nodes = graph.nodes.filter((n) => sel.has(n.id)).map((n) => cloneMember(n, sel))
  const edges: DataflowEdge[] = graph.edges.filter((e) => sel.has(e.from) && sel.has(e.to)).map((e) => ({ ...e }))

  const inputs = new Map<string, BoundaryPort>()
  const outputs = new Map<string, BoundaryPort>()
  const exitKeys = new Map<string, string[]>()
  const portFor = (map: Map<string, BoundaryPort>, outside: DataflowNode) => {
    let p = map.get(outside.id)
    if (!p) {
      p = { nodeId: outside.id, kind: "node", name: nodeName(outside), sym: outside.sym, line: outside.line, edgeLabels: [], memberIds: [] }
      map.set(outside.id, p)
    }
    return p
  }

  for (const e of graph.edges) {
    const inFrom = sel.has(e.from)
    const inTo = sel.has(e.to)
    if (inFrom === inTo) continue
    if (inTo) {
      const src = byId.get(e.from)
      if (!src) continue
      const p = portFor(inputs, src)
      pushUnique(p.edgeLabels, e.label || nodeName(src))
      pushUnique(p.memberIds, e.to)
    } else {
      const dst = byId.get(e.to)
      if (!dst) continue
      const p = portFor(outputs, dst)
      const src = byId.get(e.from)
      pushUnique(p.edgeLabels, e.label || (src ? nodeName(src) : undefined))
      pushUnique(p.memberIds, e.from)
      const keys = exitKeys.get(e.from) ?? []
      pushUnique(keys, nodeName(dst))
      exitKeys.set(e.from, keys)
    }
  }

  let retPort: BoundaryPort | undefined
  for (const r of graph.returns) {
    if (!sel.has(r.from)) continue
    retPort ??= { nodeId: "RETURN", kind: "return", name: "return", sym: "⊤", edgeLabels: [], memberIds: [] }
    pushUnique(retPort.edgeLabels, r.key ? `return.${r.key}` : "return")
    pushUnique(retPort.memberIds, r.from)
    const keys = exitKeys.get(r.from) ?? []
    pushUnique(keys, r.key ? `return.${r.key}` : "return")
    exitKeys.set(r.from, keys)
  }

  // Exit wires: every member that feeds the outside, then every internal sink (side effects, dead ends)
  const hasInternalChild = new Set(edges.map((e) => e.from))
  const returns: ReturnEntry[] = []
  for (const n of nodes) {
    const keys = exitKeys.get(n.id)
    if (keys?.length) for (const key of keys) returns.push({ from: n.id, key })
    else if (!hasInternalChild.has(n.id)) returns.push({ from: n.id })
  }

  const outDegree: Record<string, number> = {}
  for (const e of edges) if (e.kind === "data") outDegree[e.from] = (outDegree[e.from] ?? 0) + 1
  const exitFroms = new Set<string>()
  for (const r of returns) {
    if (exitFroms.has(r.from)) continue
    exitFroms.add(r.from)
    outDegree[r.from] = (outDegree[r.from] ?? 0) + Math.max(1, exitKeys.get(r.from)?.length ?? 1)
  }

  const pureNodeCount = nodes.filter((n) => n.kind !== "tool").length
  const sub: JsDataflowGraph = {
    nodes,
    edges,
    returns,
    returnKeys: Array.from(new Set(returns.map((r) => r.key).filter((k): k is string => !!k))),
    pureNodeCount,
    joinCount: nodes.filter((n) => n.kind === "join").length,
    spiderCount: Object.values(outDegree).filter((d) => d >= 2).length,
    rich: true,
    outDegree,
    parsed: graph.parsed,
  }

  const boundaryOutputs = [...outputs.values()]
  if (retPort) boundaryOutputs.push(retPort)
  return {
    title: opts?.title ?? `${nodes.length} ${nodes.length === 1 ? "node" : "nodes"}`,
    graph: sub,
    memberIds: nodes.map((n) => n.id),
    boundaryInputs: [...inputs.values()],
    boundaryOutputs,
  }
}

// ============================================================================
// Region partitioning
// ============================================================================

export type Rect = { x: number; y: number; w: number; h: number }

export type CircuitRegionKind = "loop" | "compound" | "stage"

export type CircuitRegion = {
  id: string
  kind: CircuitRegionKind
  /** Short name, e.g. "Loop files", "SQL hits", "bash (4 stages)", "Stage 2" */
  title: string
  /** Structural signature, e.g. "4 parallel, SQL + join" */
  signature: string
  nodeIds: string[]
  focusNodeId?: string
  bounds: Rect
}

export const regionLabel = (r: CircuitRegion) => (r.signature ? `${r.title} — ${r.signature}` : r.title)

/** Stacked-modal target that unpacks a region into its own circuit layer. */
export const subgraphTargetOf = (r: CircuitRegion) => ({
  kind: "subgraph" as const,
  title: r.title,
  subtitle: r.signature || undefined,
  nodeIds: r.nodeIds,
  focusNodeId: r.focusNodeId,
})

const COMPOUND_MIN_H = 60

const TAG_ORDER = ["SQL", "Sys1", "Sys2", "loop", "join", "gate", "bash", "python", "regex", "map", "filter", "reduce", "sort", "read", "write", "tool"]

function classTag(n: DataflowNode): string {
  if (n.call?.sys1Fanout) return "Sys1"
  if (n.call?.sys2 || /\b(llm_query|complete)\b/i.test(n.toolName ?? "")) return "Sys2"
  if (n.call?.sqlPlan || n.sqlPlan) return "SQL"
  if (n.kind === "loop") return "loop"
  if (n.kind === "join" || n.opClass === "join" || n.opClass === "diff" || n.opClass === "intersect") return "join"
  if (n.kind === "gate") return "gate"
  if (n.kind === "tool") {
    const t = (n.toolName ?? n.call?.name ?? "").toLowerCase()
    if (t === "bash") return "bash"
    if (["read", "grep", "find", "ls", "history"].includes(t)) return "read"
    if (["write", "edit"].includes(t)) return "write"
    return "tool"
  }
  if (/python/i.test(n.opLabel)) return "python"
  if (n.opClass === "regex" || n.opClass === "map" || n.opClass === "filter" || n.opClass === "reduce" || n.opClass === "sort") return n.opClass
  return ""
}

/** Up to `max` distinct structural class tags, most significant first (e.g. "SQL + join"). */
export function structuralTags(nodes: DataflowNode[], max = 2): string[] {
  const seen = new Set(nodes.map(classTag).filter(Boolean))
  return TAG_ORDER.filter((t) => seen.has(t)).slice(0, max)
}

function sqlStats(plan: SqlPlan) {
  let ops = 0
  let joins = 0
  const walk = (n: SqlPlanNode) => {
    ops++
    if (n.op === "join") joins++
    n.children.forEach(walk)
  }
  walk(plan.root)
  return { ops, joins }
}

const frontRect = (p: PlacedNode): Rect => ({ x: p.x, y: p.y + p.padT, w: p.w - p.padR, h: p.h - p.padT })

function unionRect(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x))
  const y0 = Math.min(...rects.map((r) => r.y))
  const x1 = Math.max(...rects.map((r) => r.x + r.w))
  const y1 = Math.max(...rects.map((r) => r.y + r.h))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** Unpackable region for a placed loop deck (also used when a deck header is clicked directly). */
export function loopDeckRegion(deck: CircuitLayout["placedLoops"][number], graph: JsDataflowGraph): CircuitRegion {
  const ln = deck.loopNode
  const set = new Set(deck.memberIds)
  const members = graph.nodes.filter((n) => set.has(n.id))
  const k = ln.loopInfo?.iterations ?? ln.loopProgress?.total ?? 0
  const bits = [
    k >= 2 ? `k=1→${k}` : "",
    `${Math.max(0, deck.memberIds.length - 1)} body ${deck.memberIds.length === 2 ? "op" : "ops"}`,
    structuralTags(members.filter((n) => n.id !== ln.id)).join(" + "),
  ].filter(Boolean)
  return {
    id: `loop:${ln.id}`,
    kind: "loop",
    title: `Loop ${nodeName(ln)}`,
    signature: bits.join(", "),
    nodeIds: [...deck.memberIds],
    focusNodeId: ln.id,
    bounds: { x: deck.x, y: deck.y, w: deck.w, h: deck.h },
  }
}

/** Bash / python / JS sub-stage groups unpacked from one tool call: the parent call plus its reachable `sh_` stages. */
function subStageGroups(graph: JsDataflowGraph): { parent: DataflowNode; ids: string[] }[] {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const kids = new Map<string, string[]>()
  for (const e of graph.edges) (kids.get(e.from) ?? (kids.set(e.from, []), kids.get(e.from)!)).push(e.to)
  const isStage = (id: string) => id.startsWith("sh_")
  const groups: { parent: DataflowNode; ids: string[] }[] = []
  for (const parent of graph.nodes) {
    if (parent.kind !== "tool" || isStage(parent.id)) continue
    const first = (kids.get(parent.id) ?? []).filter((id) => isStage(id) && byId.get(id)?.line === parent.line)
    if (!first.length) continue
    const seen = new Set<string>(first)
    const queue = [...first]
    while (queue.length) {
      const cur = queue.pop()!
      for (const nx of kids.get(cur) ?? []) {
        if (isStage(nx) && !seen.has(nx) && byId.get(nx)?.line === parent.line) {
          seen.add(nx)
          queue.push(nx)
        }
      }
    }
    if (seen.size >= 2) groups.push({ parent, ids: [parent.id, ...graph.nodes.filter((n) => seen.has(n.id)).map((n) => n.id)] })
  }
  return groups
}

/**
 * Meaningful progressive-unpack regions, in priority order: loop decks, compound sub-circuits (SQL operator DAGs,
 * Sys1 fan-outs, unpacked shell/python stage groups), then coherent 2-3 layer stages for wide or tall circuits.
 * Regions that would just repeat the whole circuit are dropped.
 */
export function partitionCircuitRegions(graph: JsDataflowGraph, layout: CircuitLayout): CircuitRegion[] {
  const placed = new Map(layout.placedNodes.map((p) => [p.node.id, p]))
  const total = layout.placedNodes.length
  const out: CircuitRegion[] = []
  const seenSets = new Set<string>()
  const add = (r: CircuitRegion) => {
    const ids = r.nodeIds.filter((id) => placed.has(id))
    if (!ids.length || (ids.length >= total && total > 1)) return
    const key = [...ids].sort().join("|")
    if (seenSets.has(key)) return
    seenSets.add(key)
    out.push({ ...r, nodeIds: ids })
  }

  // 1. Loop decks
  for (const deck of layout.placedLoops) add(loopDeckRegion(deck, graph))

  // 2. Compound sub-circuits
  for (const p of layout.placedNodes) {
    const n = p.node
    const bodyH = p.h - p.padT - p.padB
    const plan = n.call?.sqlPlan ?? n.sqlPlan
    if (plan && bodyH > COMPOUND_MIN_H) {
      const { ops, joins } = sqlStats(plan)
      add({
        id: `sql:${n.id}`,
        kind: "compound",
        title: `SQL ${nodeName(n)}`,
        signature: [`${ops} operators`, joins ? `${joins} ${joins === 1 ? "join" : "joins"}` : "", plan.engine].filter(Boolean).join(", "),
        nodeIds: [n.id],
        focusNodeId: n.id,
        bounds: frontRect(p),
      })
    } else if (n.call?.sys1Fanout && bodyH > COMPOUND_MIN_H) {
      const fan = n.call.sys1Fanout
      add({
        id: `sys1:${n.id}`,
        kind: "compound",
        title: `Sys1 ${nodeName(n)}`,
        signature: `${fan.heads.length} ${fan.heads.length === 1 ? "head" : "heads"}, ${fan.count} parallel`,
        nodeIds: [n.id],
        focusNodeId: n.id,
        bounds: frontRect(p),
      })
    }
  }
  for (const g of subStageGroups(graph)) {
    const rects = g.ids.map((id) => placed.get(id)).filter((p): p is PlacedNode => !!p).map(frontRect)
    if (!rects.length) continue
    const stages = graph.nodes.filter((n) => g.ids.includes(n.id) && n.id !== g.parent.id)
    add({
      id: `stages:${g.parent.id}`,
      kind: "compound",
      title: `${g.parent.toolName ?? g.parent.call?.name ?? "tool"} (${stages.length} stages)`,
      signature: structuralTags(stages).join(" + "),
      nodeIds: g.ids,
      focusNodeId: g.parent.id,
      bounds: unionRect(rects),
    })
  }

  // 3. Layer stages for wide / tall circuits
  const maxLayer = Math.max(0, ...layout.placedNodes.map((p) => p.layer))
  const nLayers = maxLayer + 1
  if (nLayers >= 4 || total >= 8) {
    const size = nLayers <= 5 ? 2 : 3
    const chunks: [number, number][] = []
    for (let L = 0; L < nLayers; L += size) chunks.push([L, Math.min(maxLayer, L + size - 1)])
    if (chunks.length >= 2) {
      const last = chunks[chunks.length - 1]
      if (last[0] === last[1]) {
        chunks.pop()
        chunks[chunks.length - 1][1] = last[1]
      }
    }
    if (chunks.length >= 2) {
      chunks.forEach(([a, b], i) => {
        const inStage = layout.placedNodes.filter((p) => p.layer >= a && p.layer <= b)
        if (inStage.length < 2) return
        const perLayer = new Map<number, number>()
        for (const p of inStage) perLayer.set(p.layer, (perLayer.get(p.layer) ?? 0) + 1)
        const par = Math.max(...perLayer.values())
        const tags = structuralTags(inStage.map((p) => p.node))
        add({
          id: `stage:${a}-${b}`,
          kind: "stage",
          title: `Stage ${i + 1}`,
          signature: [par >= 2 ? `${par} parallel` : `${inStage.length} serial`, tags.join(" + ")].filter(Boolean).join(", "),
          nodeIds: inStage.map((p) => p.node.id),
          bounds: unionRect(inStage.map(frontRect)),
        })
      })
    }
  }
  return out
}

// ============================================================================
// Touch disambiguation
// ============================================================================

export type TouchPick = { kind: "node"; node: DataflowNode } | { kind: "region"; region: CircuitRegion } | null

const contains = (r: Rect, x: number, y: number, pad = 0) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad

const distToRect = (r: Rect, x: number, y: number) => {
  const dx = Math.max(r.x - x, 0, x - (r.x + r.w))
  const dy = Math.max(r.y - y, 0, y - (r.y + r.h))
  return Math.hypot(dx, dy)
}

const KIND_RANK: Record<CircuitRegionKind, number> = { loop: 0, compound: 1, stage: 2 }

/**
 * Resolve a tap at SVG coordinates (`xSvg`, `ySvg`) on a circuit rendered at `effScale`.
 * At bird's-eye scale a tap inside a loop deck, or among several boxes smaller than a fingertip, unpacks the
 * enclosing region; a tap that clearly lands on one node (or any tap at readable scale) selects that node.
 */
export function pickTouchTarget(
  xSvg: number,
  ySvg: number,
  effScale: number,
  graph: JsDataflowGraph,
  layout: CircuitLayout,
  regions: CircuitRegion[],
): TouchPick {
  const scale = Math.max(0.02, effScale)
  const radius = TOUCH_RADIUS_PX / scale
  const known = new Set(graph.nodes.map((n) => n.id))
  const scored = layout.placedNodes
    .filter((p) => known.has(p.node.id))
    .map((p) => ({ p, r: frontRect(p), d: distToRect(frontRect(p), xSvg, ySvg) }))
  const direct = scored.filter((s) => s.d === 0).sort((a, b) => a.r.w * a.r.h - b.r.w * b.r.h)[0]
  const near = scored.filter((s) => s.d <= radius).sort((a, b) => a.d - b.d)

  if (effScale >= TOUCH_PICK_BELOW) {
    const hit = direct ?? (near[0] && near[0].d <= radius * 0.6 ? near[0] : undefined)
    return hit ? { kind: "node", node: hit.p.node } : null
  }

  const deck = regions
    .filter((r) => r.kind === "loop" && contains(r.bounds, xSvg, ySvg))
    .sort((a, b) => a.bounds.w * a.bounds.h - b.bounds.w * b.bounds.h)[0]
  if (deck) return { kind: "region", region: deck }

  const small = near.some((s) => Math.min(s.r.w, s.r.h) * scale < COMFORT_TOUCH_PX)
  if (near.length >= 2 && small) {
    const nearIds = near.map((s) => s.p.node.id)
    let best: { region: CircuitRegion; score: number; area: number } | undefined
    for (const region of regions) {
      const ids = new Set(region.nodeIds)
      const score = nearIds.filter((id) => ids.has(id)).length
      if (score < 2 && !(direct && ids.has(direct.p.node.id) && region.nodeIds.length >= 2 && contains(region.bounds, xSvg, ySvg))) continue
      const area = region.bounds.w * region.bounds.h
      if (
        !best ||
        score > best.score ||
        (score === best.score && KIND_RANK[region.kind] < KIND_RANK[best.region.kind]) ||
        (score === best.score && KIND_RANK[region.kind] === KIND_RANK[best.region.kind] && area < best.area)
      ) {
        best = { region, score, area }
      }
    }
    if (best) return { kind: "region", region: best.region }
  }

  const hit = direct ?? near[0]
  return hit ? { kind: "node", node: hit.p.node } : null
}
