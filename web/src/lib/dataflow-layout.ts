// Sugiyama layered DAG layout with virtual dummy waypoints & 2-pass barycenter crossing minimization.
import {
  BOX_H,
  boundaryShape,
  depthStackSpec,
  laneLabels,
  multiplicityBandWidth,
  multiplicityGeometry,
  sqlCompoundHeight,
  sqlPreferredWidth,
  stackToMultiplicity,
  sys1CompoundHeight,
  sys1PreferredWidth,
  TRAP_INSET,
  wireWidth,
  type DepthVariant,
  type MultiplicityLane,
} from "./circuit-geometry.ts"
import type { MultiplicitySpec } from "./js-dataflow-runtime.ts"
import type { CodemodeSummary } from "./js-dataflow-types.ts"
import type { DataflowEdge, DataflowNode, JsDataflowGraph, ReturnEntry } from "./js-dataflow.ts"

export const PURE_H = 34
export const GATE_H = 38
export const LOOP_H = 36
const LAYER_GAP = 34
const NODE_GAP = 10
const WP_W = 14
const WP_GAP = 8
const PAD_X = 10
export const TERM_Y = 20
const TOP_FAN = 24
const BOT_FAN = 26
const MAX_W = 1280

// ============================================================================
// Sugiyama Layered Layout with Virtual Waypoints & Barycenter Crossing Min
// ============================================================================

type LayoutItem =
  | { kind: "node"; id: string; node: DataflowNode; w: number; h: number; padR: number; padT: number; padB: number; layer: number; srcIdx: number }
  | { kind: "wp"; id: string; edgeKey: string; fromNodeId: string; toNodeId: string | "RETURN"; w: number; h: number; layer: number; srcIdx: number }

export type PlacedNode = {
  node: DataflowNode
  x: number
  y: number
  w: number
  h: number
  /** Extra right & top bounding-box margin reserved for 3D depth-stacked back plates (sequential time, tensor slabs) */
  padR: number
  padT: number
  /** Lane / slot tray reserved under the front box (parallel-1d and sparse multiplicity run along width) */
  padB: number
  /** Absolute lane / slot cards in that tray, left to right (wires fan out to their columns and fan in from them) */
  lanes?: (MultiplicityLane & { cx: number })[]
  layer: number
  /** Spider anchor below the node if outDegree >= 2 */
  spiderY?: number
  /** Exact x coordinates of incoming data port ticks on top edge */
  inPorts: { x: number; from: string }[]
}

export type PlacedLoopDeck = {
  loopNode: DataflowNode
  x: number
  y: number
  w: number
  h: number
  memberIds: string[]
}

export type RoutedWire = {
  id: string
  from: string
  to: string
  d: string
  kind: "data" | "control" | "effect" | "return" | "entry"
  strokeW: number
  label?: string
  lx?: number
  ly?: number
  dashed?: boolean
  emerald?: boolean
  refinement?: boolean
  /** One strand of a multi-strand fan-out / fan-in at a lane tray: lit (active lane) or ghost (gated-out sparse slot) */
  strand?: "lit" | "ghost"
}

export function nodeDepthVariant(n: DataflowNode): DepthVariant {
  if (n.call?.sys1Fanout) return "sys1"
  if (n.call?.sys2 || /\b(llm_query|complete)\b/i.test(n.toolName ?? "")) return "sys2"
  if (n.kind === "loop") return "loop"
  return "box"
}

function measureNode(
  n: DataflowNode,
  maxRoom: number,
  spacious = false,
  loopHasEnclosure = false,
): { w: number; h: number; padR: number; padT: number; padB: number } {
  let w: number
  let h: number
  const sqlPlan = n.call?.sqlPlan ?? n.sqlPlan
  if (sqlPlan) {
    w = sqlPreferredWidth(sqlPlan, Math.min(maxRoom, spacious ? 680 : 520))
    h = sqlCompoundHeight(sqlPlan)
  } else if (n.kind === "tool" && n.call) {
    if (n.call.sys1Fanout) {
      w = sys1PreferredWidth(n.call.sys1Fanout, Math.min(maxRoom, spacious ? 720 : 580))
      h = sys1CompoundHeight(n.call.sys1Fanout, w)
    } else {
      w = spacious ? 240 : 168
      h = BOX_H
    }
  } else if (n.kind === "tool") {
    w = spacious ? 216 : 152
    h = BOX_H
  } else {
    const topLen = (n.varName?.length ?? 0) + Math.min(n.opLabel.length, spacious ? 18 : 12) + 4
    const detLen = n.detail?.length ?? 0
    const est = Math.max(topLen * 5.7 + 24, detLen * 5.3 + 18)
    const cap = spacious ? 236 : 168
    if (n.kind === "join") {
      w = Math.max(spacious ? 160 : 126, Math.min(cap, est))
      h = GATE_H
    } else if (n.kind === "gate") {
      w = Math.max(spacious ? 164 : 128, Math.min(cap + 6, est))
      h = GATE_H
    } else if (n.kind === "loop") {
      w = Math.max(spacious ? 168 : 132, Math.min(cap + 12, est))
      h = LOOP_H
    } else {
      w = Math.max(spacious ? 148 : 114, Math.min(cap, est))
      h = PURE_H
    }
  }

  // scatter / gather draw as trapezoids: pay back the slanted sides so their words keep the same room
  if (boundaryShape(n.opClass)) w += 2 * TRAP_INSET
  // Width axis: parallel lanes and sparse slots widen the node (narrow scatter -> wide body -> narrow gather)
  const spec = renderedMultiplicity(n, loopHasEnclosure)
  w = multiplicityBandWidth(spec, w, maxRoom)
  const geom = multiplicityGeometry(spec, w, h, nodeDepthVariant(n))
  const padR = geom?.padR ?? 0
  const padT = geom?.padT ?? 0
  const padB = geom?.bandH ?? 0
  return { w: w + padR, h: h + padT + padB, padR, padT, padB }
}

/** A placed node's lane / slot cards in absolute coordinates (undefined unless its multiplicity runs along width). */
export function placedLanes(p: { node: DataflowNode; x: number; y: number; w: number; h: number; padR: number; padT: number; padB: number }, loopHasEnclosure = false) {
  const spec = renderedMultiplicity(p.node, loopHasEnclosure)
  if (spec?.kind !== "parallel-1d" && spec?.kind !== "sparse") return undefined
  const geom = multiplicityGeometry(spec, p.w - p.padR, p.h - p.padT - p.padB, nodeDepthVariant(p.node), laneLabels(p.node.batchCalls))
  return geom?.lanes?.map((l) => ({ ...l, x: p.x + l.x, y: p.y + p.padT + l.y, cx: p.x + l.x + l.w / 2 }))
}

/**
 * The compute multiplicity drawn on a node's own geometry (copy spiders live on the wire, and an enclosed loop's
 * sequential tiers are drawn by its Loop Deck enclosure instead).
 */
export function renderedMultiplicity(n: DataflowNode, loopHasEnclosure = false): MultiplicitySpec | undefined {
  // scatter / gather are 1 -> N and N -> 1 boundary distributors, never repeated copies
  if (n.opClass === "scatter" || n.opClass === "gather") return undefined
  if (n.kind === "loop") return loopHasEnclosure ? undefined : stackToMultiplicity(n.stackDepth, "sequential")
  const m = n.multiplicity ?? stackToMultiplicity(n.stackDepth, n.stackMode ?? "sequential")
  return m?.kind === "copy" ? undefined : m
}

export type CircuitLayout = ReturnType<typeof layoutCircuit>

// Static figures can cap the preferred compound and lane widths before routing.
// The app leaves this unset so its interactive canvas retains the full layout.
export function layoutCircuit(graph: JsDataflowGraph, containerW: number, summary?: CodemodeSummary, spacious = false, maxNodeWidth = Infinity) {
  const { nodes, edges, returns, outDegree } = graph
  const byId = new Map<string, DataflowNode>()
  const srcIdxMap = new Map<string, number>()
  nodes.forEach((n, idx) => {
    byId.set(n.id, n)
    srcIdxMap.set(n.id, idx)
  })

  // Adjacency
  const parents = new Map<string, string[]>()
  const children = new Map<string, string[]>()
  for (const n of nodes) {
    parents.set(n.id, [])
    children.set(n.id, [])
  }
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue
    parents.get(e.to)!.push(e.from)
    children.get(e.from)!.push(e.to)
  }

  // 1. Longest-path topological layering (with cycle guard)
  const layer = new Map<string, number>()
  const visiting = new Set<string>()
  const computeLayer = (id: string): number => {
    if (layer.has(id)) return layer.get(id)!
    if (visiting.has(id)) return 0
    visiting.add(id)
    const ps = parents.get(id) ?? []
    let best = 0
    for (const p of ps) best = Math.max(best, computeLayer(p) + 1)
    visiting.delete(id)
    layer.set(id, best)
    return best
  }
  for (const n of nodes) computeLayer(n.id)

  // Keep Promise.all siblings aligned on the same horizontal wave
  const pgGroups = new Map<number, DataflowNode[]>()
  for (const n of nodes) {
    if (n.parallelGroup !== undefined) {
      const list = pgGroups.get(n.parallelGroup) ?? []
      list.push(n)
      pgGroups.set(n.parallelGroup, list)
    }
  }
  for (const grp of pgGroups.values()) {
    if (grp.length < 2) continue
    // Only align siblings that have no edges between themselves
    const ids = new Set(grp.map((g) => g.id))
    const hasInternal = edges.some((e) => ids.has(e.from) && ids.has(e.to))
    if (!hasInternal) {
      const maxL = Math.max(...grp.map((g) => layer.get(g.id) ?? 0))
      for (const g of grp) layer.set(g.id, maxL)
    }
  }

  // Re-propagate downstream after parallelGroup alignment
  const propagateDownstream = () => {
    let changed = true
    let guard = 0
    while (changed && guard++ < 25) {
      changed = false
      for (const e of edges) {
        const lf = layer.get(e.from) ?? 0
        const lt = layer.get(e.to) ?? 0
        if (lt <= lf) {
          layer.set(e.to, lf + 1)
          changed = true
        }
      }
    }
  }
  propagateDownstream()

  // Keep post-loop nodes (gather collectors, subsequent loops/stages) strictly below the loop body's
  // deepest layer so every loop body forms a clean, non-overlapping 3D Stacked Loop Deck enclosure.
  for (const n of nodes) {
    if (n.kind !== "loop" || !n.loopInfo || n.loopInfo.bodyNodeIds.length === 0) continue
    const members = new Set([n.id, ...n.loopInfo.bodyNodeIds])
    const maxBodyL = Math.max(...Array.from(members).map((id) => layer.get(id) ?? 0))
    let bumped = false
    for (const e of edges) {
      if (members.has(e.from) && !members.has(e.to)) {
        const cur = layer.get(e.to) ?? 0
        if (cur <= maxBodyL) {
          layer.set(e.to, maxBodyL + 1)
          bumped = true
        }
      }
    }
    if (bumped) propagateDownstream()
  }

  const maxLayer = Math.max(0, ...Array.from(layer.values()))

  // Sink-pull return-only projections to the final compute layer so upper layers stay clean & uncrowded
  for (const n of nodes) {
    if (n.isReturnProj && (children.get(n.id)?.length ?? 0) === 0 && maxLayer > (layer.get(n.id) ?? 0)) {
      layer.set(n.id, maxLayer)
    }
  }

  // 2. Build layer buckets + virtual dummy waypoints for edges spanning Δlayer > 1
  const layers: LayoutItem[][] = Array.from({ length: maxLayer + 1 }, () => [])
  const maxRoom = Math.min(maxNodeWidth, Math.max(360, Math.min(containerW, spacious ? 1800 : MAX_W)))
  const itemById = new Map<string, LayoutItem>()

  // Track which loop nodes have a multi-node body eligible for a 3D stacked Loop Deck enclosure
  const enclosedLoopIds = new Set<string>()
  for (const n of nodes) {
    if (n.kind === "loop" && n.loopInfo && n.loopInfo.bodyNodeIds.length > 0) {
      enclosedLoopIds.add(n.id)
    }
  }

  for (const n of nodes) {
    const L = layer.get(n.id) ?? 0
    const { w, h, padR, padT, padB } = measureNode(n, maxRoom, spacious, enclosedLoopIds.has(n.id))
    const item: LayoutItem = { kind: "node", id: n.id, node: n, w, h, padR, padT, padB, layer: L, srcIdx: srcIdxMap.get(n.id) ?? 0 }
    layers[L].push(item)
    itemById.set(n.id, item)
  }

  // Track chain of item ids for every edge & return entry (for smooth multi-segment routing)
  const edgeChains = new Map<string, string[]>()
  const upAdj = new Map<string, string[]>()
  const downAdj = new Map<string, string[]>()
  const linkAdj = (a: string, b: string) => {
    ;(downAdj.get(a) ?? (downAdj.set(a, []), downAdj.get(a)!)).push(b)
    ;(upAdj.get(b) ?? (upAdj.set(b, []), upAdj.get(b)!)).push(a)
  }

  // Only create waypoints for data/control edges (subtle effect spines don't need dedicated lanes if short)
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue
    const lf = layer.get(e.from) ?? 0
    const lt = layer.get(e.to) ?? 0
    const chain = [e.from]
    let prev = e.from
    for (let L = lf + 1; L < lt; L++) {
      const wpId = `wp_${e.id}_${L}`
      const wp: LayoutItem = {
        kind: "wp",
        id: wpId,
        edgeKey: e.id,
        fromNodeId: e.from,
        toNodeId: e.to,
        w: WP_W,
        h: 0,
        layer: L,
        srcIdx: srcIdxMap.get(e.from) ?? 0,
      }
      layers[L].push(wp)
      itemById.set(wpId, wp)
      linkAdj(prev, wpId)
      chain.push(wpId)
      prev = wpId
    }
    linkAdj(prev, e.to)
    chain.push(e.to)
    edgeChains.set(e.id, chain)
  }

  // Virtual waypoints for return entries originating above maxLayer (so return wires never slice behind lower boxes!)
  const returnChains: string[][] = []
  const seenRetFrom = new Set<string>()
  returns.forEach((ret, rIdx) => {
    if (!byId.has(ret.from)) {
      returnChains.push([])
      return
    }
    const lf = layer.get(ret.from) ?? 0
    const chain = [ret.from]
    let prev = ret.from
    // Deduplicate identical source return channels
    if (!seenRetFrom.has(ret.from)) {
      seenRetFrom.add(ret.from)
      for (let L = lf + 1; L <= maxLayer; L++) {
        const wpId = `rwp_${rIdx}_${L}`
        const wp: LayoutItem = {
          kind: "wp",
          id: wpId,
          edgeKey: `ret_${rIdx}`,
          fromNodeId: ret.from,
          toNodeId: "RETURN",
          w: WP_W,
          h: 0,
          layer: L,
          srcIdx: srcIdxMap.get(ret.from) ?? 0,
        }
        layers[L].push(wp)
        itemById.set(wpId, wp)
        linkAdj(prev, wpId)
        chain.push(wpId)
        prev = wpId
      }
    }
    returnChains.push(chain)
  })

  // 3. 2-Pass Barycenter Crossing Minimization (keeping Layer 0 faithful to source/Promise.all order)
  const rankOf = new Map<string, number>()
  const refreshRanks = (L: number) => {
    layers[L].forEach((it, idx) => rankOf.set(it.id, idx))
  }
  for (let L = 0; L <= maxLayer; L++) refreshRanks(L)

  const sortByBarycenter = (L: number, adj: Map<string, string[]>) => {
    const score = new Map<string, number>()
    layers[L].forEach((it, idx) => {
      const nbrs = adj.get(it.id) ?? []
      if (!nbrs.length) {
        score.set(it.id, idx)
      } else {
        const sum = nbrs.reduce((s, nb) => s + (rankOf.get(nb) ?? idx), 0)
        score.set(it.id, sum / nbrs.length)
      }
    })
    layers[L].sort((a, b) => {
      const sa = score.get(a.id) ?? 0
      const sb = score.get(b.id) ?? 0
      if (Math.abs(sa - sb) > 0.01) return sa - sb
      return a.srcIdx - b.srcIdx
    })
    refreshRanks(L)
  }

  for (let pass = 0; pass < 2; pass++) {
    for (let L = 1; L <= maxLayer; L++) sortByBarycenter(L, upAdj)
    for (let L = maxLayer - 1; L >= 1; L--) sortByBarycenter(L, downAdj)
  }

  // 4. Horizontal Coordinates: compute exact intrinsic width & align items to parent barycenters without overlap
  // Reserve right flank & top clearance for 3D Stacked Loop Deck enclosures so receding plates + k->k+1 wires
  // never collide with adjacent sibling branches on the same or spanned layers.
  const memberToLoop = new Map<string, string>()
  const loopDeckMetrics = new Map<string, { rightClear: number; topClear: number; memberSet: Set<string> }>()
  for (const lid of enclosedLoopIds) {
    const ln = byId.get(lid)
    if (!ln?.loopInfo) continue
    const effectiveK = ln.loopInfo.iterations >= 2 ? ln.loopInfo.iterations : 3
    const spec = depthStackSpec(effectiveK, "loop", "sequential")
    const totalDx = (spec.layers - 1) * spec.dx + spec.extraGap
    const totalDy = (spec.layers - 1) * spec.dy + spec.extraGap
    const fbPillW = Math.max(42, ln.loopInfo.feedbackLabel.length * 4.8 + 10)
    const rightClear = Math.ceil(10 + totalDx + 16 + fbPillW / 2 + 12)
    const topClear = Math.ceil(10 + totalDy + 20)
    const memberSet = new Set([lid, ...ln.loopInfo.bodyNodeIds])
    for (const mid of memberSet) memberToLoop.set(mid, lid)
    loopDeckMetrics.set(lid, { rightClear, topClear, memberSet })
  }

  const nodeGap = spacious ? 16 : NODE_GAP
  const layerGap = spacious ? 42 : LAYER_GAP
  const gapBetween = (a: LayoutItem, b: LayoutItem) => {
    const base = a.kind === "wp" || b.kind === "wp" ? WP_GAP : nodeGap
    const la = a.kind === "node" ? memberToLoop.get(a.id) : undefined
    const lb = b.kind === "node" ? memberToLoop.get(b.id) : undefined
    if (la && la !== lb) return Math.max(base, loopDeckMetrics.get(la)?.rightClear ?? 84)
    if (lb && lb !== la) return Math.max(base, 18)
    return base
  }
  const rowWidth = (row: LayoutItem[]) =>
    row.reduce((s, it, i) => s + it.w + (i > 0 ? gapBetween(row[i - 1], it) : 0), 0)

  const maxRowW = Math.max(240, ...layers.map(rowWidth))
  const loopRightExtra = enclosedLoopIds.size > 0 ? 86 : 0
  const loopLeftExtra = enclosedLoopIds.size > 0 ? 14 : 0
  const intrinsicW = Math.ceil(maxRowW + PAD_X * 2 + loopRightExtra + loopLeftExtra)
  const wd = Math.max(Math.min(Math.max(containerW, 320), spacious ? 1800 : MAX_W), intrinsicW)
  const cx = Math.round((wd - loopRightExtra + loopLeftExtra) / 2)

  const itemX = new Map<string, number>()
  const itemCx = (id: string) => {
    const it = itemById.get(id)!
    return (itemX.get(id) ?? cx) + it.w / 2
  }

  // Place each layer centered initially, then nudge toward parent barycenter while respecting strict non-overlap
  for (let L = 0; L <= maxLayer; L++) {
    const row = layers[L]
    if (!row.length) continue
    const rw = rowWidth(row)
    let curX = cx - rw / 2
    const xs = row.map((it, i) => {
      if (i > 0) curX += gapBetween(row[i - 1], it)
      const x = curX
      curX += it.w
      return x
    })

    if (L > 0) {
      // Desired x centered under parents
      const desired = row.map((it, i) => {
        const ps = upAdj.get(it.id) ?? []
        if (!ps.length) return xs[i]
        const avgCx = ps.reduce((s, p) => s + itemCx(p), 0) / ps.length
        return Math.max(PAD_X, Math.min(wd - PAD_X - it.w, avgCx - it.w / 2))
      })
      // Two-pass projection strictly inside [PAD_X, wd - PAD_X] with zero overlaps or edge clipping
      const placedX = [...desired]
      if (placedX[0] < PAD_X) placedX[0] = PAD_X
      for (let i = 1; i < row.length; i++) {
        const minX = placedX[i - 1] + row[i - 1].w + gapBetween(row[i - 1], row[i])
        if (placedX[i] < minX) placedX[i] = minX
      }
      const lastIdx = row.length - 1
      const maxLast = wd - PAD_X - row[lastIdx].w
      if (placedX[lastIdx] > maxLast) placedX[lastIdx] = maxLast
      for (let i = lastIdx - 1; i >= 0; i--) {
        const maxX = placedX[i + 1] - row[i].w - gapBetween(row[i], row[i + 1])
        if (placedX[i] > maxX) placedX[i] = maxX
      }
      row.forEach((it, i) => itemX.set(it.id, placedX[i]))
    } else {
      row.forEach((it, i) => itemX.set(it.id, xs[i]))
    }
  }

  // Multi-layer loop-deck clearance pass: ensure any sibling node/waypoint to the right of a loop deck on ANY
  // layer spanned by the loop stays clear of the loop enclosure's widest member + receding 3D right flank.
  let extraRightEdge = 0
  for (const [, meta] of loopDeckMetrics.entries()) {
    let minL = Infinity
    let maxL = -Infinity
    let maxMemberRight = -Infinity
    let minMemberLeft = Infinity
    for (const mid of meta.memberSet) {
      const it = itemById.get(mid)
      if (!it) continue
      minL = Math.min(minL, it.layer)
      maxL = Math.max(maxL, it.layer)
      const ix = itemX.get(mid) ?? PAD_X
      minMemberLeft = Math.min(minMemberLeft, ix)
      maxMemberRight = Math.max(maxMemberRight, ix + it.w)
    }
    if (!Number.isFinite(minL) || !Number.isFinite(maxMemberRight)) continue
    const clearX = maxMemberRight + meta.rightClear
    for (let L = minL; L <= maxL; L++) {
      const row = layers[L]
      let sawLoopOrRight = false
      for (let i = 0; i < row.length; i++) {
        const it = row[i]
        const inThisLoop = it.kind === "node" && meta.memberSet.has(it.id)
        if (inThisLoop) {
          sawLoopOrRight = true
          continue
        }
        const curX = itemX.get(it.id) ?? PAD_X
        if (sawLoopOrRight || curX >= minMemberLeft) {
          const prev = i > 0 ? row[i - 1] : undefined
          const minAfterPrev = prev ? (itemX.get(prev.id) ?? PAD_X) + prev.w + gapBetween(prev, it) : PAD_X
          const needX = Math.max(curX, sawLoopOrRight ? clearX : curX, minAfterPrev)
          if (needX > curX) {
            itemX.set(it.id, needX)
            extraRightEdge = Math.max(extraRightEdge, needX + it.w + PAD_X)
          }
        }
      }
    }
  }

  // 5. Vertical Coordinates per Layer (reserve top headroom above loop-deck headers for receding 3D depth plates)
  const loopHeadExtraByLayer = new Map<number, number>()
  for (const lid of enclosedLoopIds) {
    const ll = layer.get(lid)
    const meta = loopDeckMetrics.get(lid)
    if (ll !== undefined && meta) {
      const need = ll === 0 ? Math.max(38, meta.topClear) : Math.max(34, meta.topClear - 8)
      loopHeadExtraByLayer.set(ll, Math.max(loopHeadExtraByLayer.get(ll) ?? 0, need))
    }
  }
  const layerY: number[] = []
  const layerH: number[] = []
  let curY = TERM_Y + TOP_FAN
  for (let L = 0; L <= maxLayer; L++) {
    curY += loopHeadExtraByLayer.get(L) ?? 0
    layerY.push(curY)
    const maxH = Math.max(PURE_H, ...layers[L].filter((it) => it.kind === "node").map((it) => it.h))
    layerH.push(maxH)
    curY += maxH + (L < maxLayer ? layerGap : 0)
  }

  const placedNodes: PlacedNode[] = []
  const placedMap = new Map<string, PlacedNode>()
  for (let L = 0; L <= maxLayer; L++) {
    for (const it of layers[L]) {
      if (it.kind !== "node") continue
      const x = itemX.get(it.id) ?? PAD_X
      // Top-align every node to layerY[L] so incoming wires travel strictly inside the box-free LAYER_GAP band above
      const y = layerY[L]
      const hasSpider = (outDegree[it.id] ?? 0) >= 2
      const pn: PlacedNode = {
        node: it.node,
        x,
        y,
        w: it.w,
        h: it.h,
        padR: it.padR,
        padT: it.padT,
        padB: it.padB,
        layer: L,
        spiderY: hasSpider ? y + it.h + 11 : undefined,
        inPorts: [],
      }
      if (it.padB > 0) pn.lanes = placedLanes(pn, enclosedLoopIds.has(it.id))
      placedNodes.push(pn)
      placedMap.set(it.id, pn)
    }
  }

  // Compute clean 3D Stacked Loop Deck enclosures for loop nodes whose body subgraph has no interleaved foreign nodes
  const placedLoops: PlacedLoopDeck[] = []
  for (const lid of enclosedLoopIds) {
    const ln = byId.get(lid)
    const lpn = placedMap.get(lid)
    if (!ln?.loopInfo || !lpn) continue
    const memberIds = [lid, ...ln.loopInfo.bodyNodeIds.filter((id) => placedMap.has(id))]
    if (memberIds.length < 2) continue
    const memberSet = new Set(memberIds)
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const mid of memberIds) {
      const mp = placedMap.get(mid)!
      minX = Math.min(minX, mp.x)
      minY = Math.min(minY, mp.y)
      maxX = Math.max(maxX, mp.x + mp.w)
      maxY = Math.max(maxY, mp.y + mp.h)
    }
    const ex = minX - 10
    const ey = minY - 10
    const ew = maxX - minX + 20
    const eh = maxY - minY + 20
    // Only emit unified tray if no unrelated node overlaps the enclosure rectangle
    const collidesForeign = placedNodes.some(
      (p) => !memberSet.has(p.node.id) && p.x < ex + ew && p.x + p.w > ex && p.y < ey + eh && p.y + p.h > ey,
    )
    if (!collidesForeign) {
      placedLoops.push({ loopNode: ln, x: ex, y: ey, w: ew, h: eh, memberIds })
    }
  }

  // Compute exact incoming port x positions on multi-input targets (sorted left-to-right by source x!)
  const inEdgesByTarget = new Map<string, DataflowEdge[]>()
  for (const e of edges) {
    if (!placedMap.has(e.from) || !placedMap.has(e.to)) continue
    const list = inEdgesByTarget.get(e.to) ?? []
    list.push(e)
    inEdgesByTarget.set(e.to, list)
  }
  const edgeTargetX = new Map<string, number>()
  for (const [tid, list] of inEdgesByTarget.entries()) {
    const tp = placedMap.get(tid)!
    const frontW = tp.w - tp.padR
    // Sort incoming edges by source x so ports never cross right before entering the gate!
    const sorted = [...list].sort((a, b) => {
      const chainA = edgeChains.get(a.id)
      const chainB = edgeChains.get(b.id)
      const prevA = chainA && chainA.length >= 2 ? chainA[chainA.length - 2] : a.from
      const prevB = chainB && chainB.length >= 2 ? chainB[chainB.length - 2] : b.from
      return itemCx(prevA) - itemCx(prevB)
    })
    sorted.forEach((e, idx) => {
      const frac = sorted.length === 1 ? 0.5 : (idx + 0.7) / (sorted.length + 0.4)
      const px = tp.x + frontW * frac
      edgeTargetX.set(e.id, px)
      if (e.kind !== "effect") tp.inPorts.push({ x: px, from: e.from })
    })
  }

  // 6. Route Wires: Entry fan-out, Internal Data/Control/Effect splines, Return fan-in
  const wires: RoutedWire[] = []
  // Lane / slot columns a wire can address (the "... xN" ellipsis band stands for lanes, it isn't one)
  const visibleLanes = (p: PlacedNode) => (p.lanes ?? []).filter((l) => !l.ellipsis)
  const dataInDeg = (id: string) => (inEdgesByTarget.get(id) ?? []).filter((e) => e.kind !== "effect").length

  // Top entry wires from `script` terminal into root nodes (in-degree == 0)
  const roots = placedNodes.filter((p) => (parents.get(p.node.id)?.length ?? 0) === 0 && p.layer === 0)
  const rootGroups = new Set(roots.map((r) => r.node.parallelGroup).filter((g) => g !== undefined))
  const topParallelMark = roots.length > 1 && rootGroups.size === 1 ? `⊗ ×${roots.length}` : roots.length > 1 ? `⊗ ×${roots.length}` : undefined

  const entryPath = (rx: number, ry: number) =>
    Math.abs(rx - cx) < 1
      ? `M${cx} ${TERM_Y}V${ry}`
      : `M${cx} ${TERM_Y}C${cx} ${TERM_Y + TOP_FAN * 0.58} ${rx} ${ry - TOP_FAN * 0.58} ${rx} ${ry}`
  for (const r of roots) {
    const ry = r.y + r.padT
    const lanes = visibleLanes(r)
    if (lanes.length >= 2) {
      // A root running along width: one strand from the script terminal to each lane's column
      lanes.forEach((ln, i) =>
        wires.push({
          id: i ? `entry_${r.node.id}~${i}` : `entry_${r.node.id}`,
          from: "SCRIPT",
          to: r.node.id,
          d: entryPath(ln.cx, ry),
          kind: "entry",
          strokeW: 1.1,
          dashed: !ln.lit,
          strand: ln.lit ? "lit" : "ghost",
        }),
      )
      continue
    }
    wires.push({ id: `entry_${r.node.id}`, from: "SCRIPT", to: r.node.id, d: entryPath(r.x + (r.w - r.padR) / 2, ry), kind: "entry", strokeW: 1.25 })
  }

  // Helper to build a smooth multi-segment spline (straight vertical through waypoint channels!)
  const routePoints = (pts: [number, number][]): string => {
    if (pts.length < 2) return ""
    let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`
    for (let i = 0; i < pts.length - 1; i++) {
      const [x1, y1] = pts[i]
      const [x2, y2] = pts[i + 1]
      if (Math.abs(x1 - x2) < 0.6) {
        d += `V${y2.toFixed(1)}`
      } else {
        const dy = Math.max(8, (y2 - y1) * 0.52)
        d += `C${x1.toFixed(1)} ${(y1 + dy).toFixed(1)} ${x2.toFixed(1)} ${(y2 - dy).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`
      }
    }
    return d
  }

  // Internal edges
  for (const e of edges) {
    const fp = placedMap.get(e.from)
    const tp = placedMap.get(e.to)
    if (!fp || !tp) continue
    const chain = edgeChains.get(e.id) ?? [e.from, e.to]
    const startX = fp.x + (fp.w - fp.padR) / 2
    const startY = fp.spiderY ?? fp.y + fp.h
    const endX = edgeTargetX.get(e.id) ?? tp.x + (tp.w - tp.padR) / 2
    const endY = tp.y + tp.padT

    const pts: [number, number][] = [[startX, startY]]
    // If this node sits in a taller layer (beside a SQL/Sys1 box), drop straight down through its own column
    // to the bottom of the layer band so horizontal bends occur strictly inside the box-free LAYER_GAP.
    const srcLayerBot = layerY[fp.layer] + layerH[fp.layer]
    if (startY < srcLayerBot - 4) {
      pts.push([startX, srcLayerBot])
    }
    for (let k = 1; k < chain.length - 1; k++) {
      const wp = itemById.get(chain[k])!
      const wpx = itemCx(wp.id)
      pts.push([wpx, layerY[wp.layer] - 2])
      pts.push([wpx, layerY[wp.layer] + layerH[wp.layer] + 2])
    }
    pts.push([endX, endY])

    const bytes = fp.node.batchBytes ?? fp.node.call?.outputBytes
    const sw = e.refinement ? 1.65 : e.kind === "effect" ? 1.0 : e.kind === "control" ? 1.35 : wireWidth(bytes)
    const isRunning = fp.node.call?.status === "running" || fp.node.call?.status === "parked"

    // Only label control edges ("T" / "F" / shell banners) or Sys2->Sys1 refinement feedback wires (avoid cluttering every wire!)
    const showLabel = e.refinement ? "Sys2 → Sys1" : e.kind === "control" && e.label ? e.label : undefined
    // Place fan-out control labels slightly closer to their target (t=0.68) so sibling fan-out wires have spread apart
    const tLbl = e.kind === "control" && Math.abs(pts[0][0] - pts[pts.length - 1][0]) > 24 ? 0.68 : 0.5
    const lx = showLabel ? pts[0][0] + (pts[pts.length - 1][0] - pts[0][0]) * tLbl : undefined
    const ly = showLabel ? pts[0][1] + (pts[pts.length - 1][1] - pts[0][1]) * tLbl : undefined

    const wire: RoutedWire = {
      id: e.id,
      from: e.from,
      to: e.to,
      d: routePoints(pts),
      kind: e.kind,
      strokeW: sw,
      label: showLabel,
      lx,
      ly,
      dashed: e.refinement || e.kind === "effect" || e.kind === "control" || isRunning,
      refinement: e.refinement,
    }

    // Width-axis multiplicity: fan out into a lane tray's columns, fan in from its lit lanes, or zip lane k -> lane k
    const srcLanes = e.kind !== "effect" && fp.spiderY === undefined ? visibleLanes(fp).filter((l) => l.lit) : []
    const dstLanes = e.kind !== "effect" && (fp.node.opClass === "scatter" || fp.node.kind === "gate" || dataInDeg(tp.node.id) === 1) ? visibleLanes(tp) : []
    const strands: { pts: [number, number][]; lit: boolean }[] = []
    if (srcLanes.length >= 2 && dstLanes.length === srcLanes.length && chain.length === 2) {
      srcLanes.forEach((sl, i) => strands.push({ pts: [[sl.cx, startY], [dstLanes[i].cx, endY]], lit: dstLanes[i].lit }))
    } else if (dstLanes.length >= 2) {
      const head = pts.slice(0, -1)
      dstLanes.forEach((dl, i) => strands.push({ pts: [...(i ? [head[head.length - 1]] : head), [dl.cx, endY]], lit: dl.lit }))
    } else if (srcLanes.length >= 2) {
      const drop = pts.length > 2 && pts[1][0] === startX && pts[1][1] === srcLayerBot
      const rest = pts.slice(drop ? 2 : 1)
      srcLanes.forEach((sl, i) =>
        strands.push({ pts: [[sl.cx, startY], ...(drop ? [[sl.cx, srcLayerBot] as [number, number]] : []), ...(i ? [rest[0]] : rest)], lit: true }),
      )
    }
    if (!strands.length) {
      wires.push(wire)
      continue
    }
    strands.forEach((st, i) =>
      wires.push({
        ...wire,
        id: i ? `${e.id}~${i}` : e.id,
        d: routePoints(st.pts),
        strokeW: Math.min(sw, 1.6),
        // The strands themselves say "fan out": no mid-wire label crossing them
        label: undefined,
        lx: undefined,
        ly: undefined,
        // Solid for every lit lane (a scatter's control edge included), faint dashed only for a ghosted slot
        dashed: !st.lit || !!e.refinement || isRunning,
        strand: st.lit ? "lit" : "ghost",
      }),
    )
  }

  // Return collector wires -> bottom `return` terminal
  const hasBottomSpider = placedNodes.some((p) => p.layer === maxLayer && p.spiderY !== undefined)
  const botFan = hasBottomSpider ? BOT_FAN + 18 : BOT_FAN + 6
  const retY = curY + botFan
  const retPairs: ReturnEntry[] = returns.length
    ? returns
    : placedNodes.filter((p) => (children.get(p.node.id)?.length ?? 0) === 0).map((p) => ({ from: p.node.id, key: p.node.varName }))

  // Group return entries by source node so multiple keys extracted from one node (e.g. eda.a, eda.b, eda.c)
  // share a single clean wire & combined label instead of stacking overlapping pill labels on top of each other.
  const retByFrom = new Map<string, { firstIdx: number; keys: string[] }>()
  retPairs.forEach((ret, rIdx) => {
    if (!placedMap.has(ret.from)) return
    const fp = placedMap.get(ret.from)!
    const lbl = ret.key && ret.key !== fp.node.varName ? ret.key : ret.prop ? `.${ret.prop}` : ""
    const rec = retByFrom.get(ret.from)
    if (!rec) {
      retByFrom.set(ret.from, { firstIdx: rIdx, keys: lbl ? [lbl] : [] })
    } else if (lbl && !rec.keys.includes(lbl)) {
      rec.keys.push(lbl)
    }
  })

  for (const [fromId, rec] of retByFrom.entries()) {
    const fp = placedMap.get(fromId)!
    const chain = returnChains[rec.firstIdx] ?? [fromId]
    const startX = fp.x + (fp.w - fp.padR) / 2
    const startY = fp.spiderY ?? fp.y + fp.h
    const pts: [number, number][] = [[startX, startY]]
    const srcLayerBot = layerY[fp.layer] + layerH[fp.layer]
    if (startY < srcLayerBot - 4) {
      pts.push([startX, srcLayerBot])
    }
    for (let k = 1; k < chain.length; k++) {
      const wp = itemById.get(chain[k])
      if (wp && wp.kind === "wp") {
        const wpx = itemCx(wp.id)
        pts.push([wpx, layerY[wp.layer] - 2])
        pts.push([wpx, layerY[wp.layer] + layerH[wp.layer] + 2])
      }
    }
    pts.push([cx, retY])

    const showRetLabel =
      rec.keys.length === 1
        ? rec.keys[0]
        : rec.keys.length > 1
          ? `${rec.keys[0]} +${rec.keys.length - 1}`
          : undefined
    const lastPrev = pts[pts.length - 2]
    // A lane tray returning directly: fan in from every lit lane's bottom into the first hop of the return wire
    const retLanes = fp.spiderY === undefined ? visibleLanes(fp).filter((l) => l.lit) : []
    if (retLanes.length >= 2) {
      const drop = pts.length > 2 && pts[1][0] === startX && pts[1][1] === srcLayerBot
      const rest = pts.slice(drop ? 2 : 1)
      retLanes.slice(1).forEach((ln, i) =>
        wires.push({
          id: `ret_${rec.firstIdx}_${fromId}~${i + 1}`,
          from: fromId,
          to: "RETURN",
          d: routePoints([[ln.cx, startY], ...(drop ? [[ln.cx, srcLayerBot] as [number, number]] : []), rest[0]]),
          kind: "return",
          strokeW: 1.2,
          dashed: !!summary?.live,
          emerald: !summary?.live && !!summary?.inBytes,
          strand: "lit",
        }),
      )
      pts[0] = [retLanes[0].cx, startY]
      if (drop) pts[1] = [retLanes[0].cx, srcLayerBot]
    }
    wires.push({
      id: `ret_${rec.firstIdx}_${fromId}`,
      from: fromId,
      to: "RETURN",
      d: routePoints(pts),
      kind: "return",
      strokeW: wireWidth(summary?.inBytes ? Math.round(summary.inBytes / Math.max(1, retByFrom.size)) : undefined),
      label: showRetLabel,
      lx: showRetLabel ? lastPrev[0] + (cx - lastPrev[0]) * 0.36 : undefined,
      ly: showRetLabel ? lastPrev[1] + (retY - lastPrev[1]) * 0.52 : undefined,
      emerald: !summary?.live && !!summary?.inBytes,
      dashed: !!summary?.live,
    })
  }

  // De-overlap any wire label pills that land on the same horizontal band (e.g. sibling fan-out banners)
  const labeledWires = wires
    .filter((w) => w.label && w.lx !== undefined && w.ly !== undefined)
    .sort((a, b) => a.lx! - b.lx!)
  for (let i = 1; i < labeledWires.length; i++) {
    const prev = labeledWires[i - 1]
    const cur = labeledWires[i]
    if (Math.abs(cur.ly! - prev.ly!) < 13) {
      const prevW = Math.max(12, prev.label!.length * 5.0 + 6)
      const curW = Math.max(12, cur.label!.length * 5.0 + 6)
      const minDist = (prevW + curW) / 2 + 6
      if (cur.lx! - prev.lx! < minDist) {
        cur.ly = prev.ly! + 13.5
      }
    }
  }

  const height = retY + TERM_Y
  const loopMaxX = placedLoops.reduce((m, lp) => Math.max(m, Math.ceil(lp.x + lp.w + 92)), 0)
  const finalWd = Math.max(wd, loopMaxX, Math.ceil(extraRightEdge))
  const finalIntrinsic = Math.max(intrinsicW, loopMaxX, Math.ceil(extraRightEdge))
  return {
    wd: finalWd,
    cx,
    height,
    retY,
    intrinsicW: finalIntrinsic,
    needsScroll: finalIntrinsic > containerW + 2,
    placedNodes,
    placedLoops,
    wires,
    topParallelMark,
  }
}

