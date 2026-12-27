// Pure circuit geometry for Codemode wiring diagrams: multiplicity primitives (#73's 7-primitive grammar), depth
// stacks, Sys1 fan-out and SQL compound box sizing, byte-weighted wire widths. No React, no DOM, no CSS: the React
// renderers (CircuitDepthStack, Sys1Wiring, SqlWiring, CodemodeBox) and the static docs (scripts/build-docs.ts) import
// these exact functions, so a live wiring diagram and its docs figure share one geometry.
import { multiplicityTag, type MultiplicityKind, type MultiplicitySpec } from "./js-dataflow-runtime.ts"
import type { Sys1CallInfo, Sys1Fanout, Sys1HeadAgg } from "./js-dataflow-types.ts"
import type { SqlPlan, SqlPlanNode } from "./sql-plan.ts"

export const BOX_H = 50

export const wireWidth = (bytes?: number) => {
  if (!bytes || bytes <= 0) return 1.35
  return Math.min(3.2, 1.35 + Math.log10(1 + bytes / 256) * 0.72)
}

export type DepthVariant = "box" | "sys1" | "sys2" | "loop"
export type DepthMode = "parallel" | "sequential"

export type DepthPlateItem = {
  k: number
  status: "ok" | "error" | "running" | "parked" | "cancelled"
  tip: string
}

export type DepthStackSpec = {
  count: number
  layers: number
  mode: DepthMode
  dx: number
  dy: number
  extraGap: number
  padR: number
  padT: number
  truncated: boolean
}

const MAX_PARALLEL_PLATES = 6
const MAX_SEQUENTIAL_PLATES = 5

export function depthStackSpec(
  count?: number,
  variant: DepthVariant = "box",
  mode: DepthMode = "sequential",
): DepthStackSpec {
  if (!count || count < 2) {
    return { count: 0, layers: 1, mode, dx: 0, dy: 0, extraGap: 0, padR: 0, padT: 0, truncated: false }
  }
  const maxPlates = mode === "parallel" ? MAX_PARALLEL_PLATES : MAX_SEQUENTIAL_PLATES
  const layers = Math.min(count, maxPlates)
  const truncated = count > maxPlates

  // Parallel fan-out: tightly laminated touching sheets (flush 2px step, zero air gap)
  // Sequential iterations: spaced architectural tiers (5.4–6.4px step) with room for k -> k+1 causal wires
  const dx =
    mode === "parallel"
      ? variant === "sys1"
        ? 2.3
        : 2.0
      : variant === "loop"
        ? 6.4
        : variant === "sys1"
          ? 5.6
          : 5.4
  const dy =
    mode === "parallel"
      ? variant === "sys1"
        ? 2.2
        : 1.9
      : variant === "loop"
        ? 6.4
        : variant === "sys1"
          ? 5.4
          : 5.2

  const extraGap = truncated ? (mode === "parallel" ? 1.2 : 4.0) : 0
  const spanR = (layers - 1) * dx + extraGap
  const spanT = (layers - 1) * dy + extraGap
  // Sequential spaced tiers reserve extra right gutter for stepped k -> k+1 causal relay arrows
  const rightGutter = mode === "parallel" ? 9 : 18
  return {
    count,
    layers,
    mode,
    dx,
    dy,
    extraGap,
    padR: Math.ceil(spanR + rightGutter),
    padT: Math.ceil(spanT + 12),
    truncated,
  }
}

/** Map visible back-plate slot i (1 = just behind front, layers-1 = rearmost) to 1-based iteration k. */
export function plateIterationIndex(i: number, layers: number, count: number): number {
  if (count <= layers) return Math.max(1, count - i)
  if (i === layers - 1) return 1
  const frac = 1 - i / (layers - 1)
  return Math.max(2, Math.min(count - 1, Math.round(1 + frac * (count - 1))))
}

// ============================================================================
// 7-Primitive Multiplicity Geometry
// ============================================================================
// Pure geometry (relative to the front box at 0,0,w,h; plates recede up-right with +dx right / +dy up) so layout,
// renderers and tests agree. Each primitive owns an orthogonal set of marks, so it reads with zero text at schematic:
//   copy         spider + prongs on the wire          parallel-1d  flush laminate + ⊗ bracket
//   tensor-2d    rows × cols lattice                  tensor-nd    lattice slabs receding in depth
//   sequential   spaced tiers + relay ticks (+ ↻ arc)  recursive    concentric nested frames
//   sparse       tapered ghost slots + lit slots + ◇ gate

export type MultiplicityMark =
  | "spider"
  | "prongs"
  | "laminate"
  | "bracket"
  | "lattice"
  | "slabs"
  | "tiers"
  | "relay"
  | "feedback"
  | "frames"
  | "ghost"
  | "lit"
  | "gate"

export type GeomRect = { x: number; y: number; w: number; h: number }

export type MultiplicityGeometry = {
  kind: MultiplicityKind
  padR: number
  padT: number
  /** Back plates, nearest-first (index 1 = just behind the front box) */
  plates: { i: number; dx: number; dy: number; w: number; h: number; ghost?: boolean; lit?: boolean }[]
  /** Air gap between adjacent plates along the depth diagonal (0 = flush lamination) */
  airGap: number
  truncated: boolean
  lattice?: GeomRect & { rows: number; cols: number; cell: number; slabs: number; slabStep: number; moreRows: boolean; moreCols: boolean }
  /** Concentric frames, outermost first; `children` sit inside the innermost frame */
  frames?: GeomRect[]
  children?: GeomRect[]
  relays: number
  feedback: boolean
  bracket?: { x: number; y0: number; y1: number }
  gate?: { cx: number; cy: number; r: number }
  spider?: { prongs: number }
  /** Shape tag text (dropped at schematic LOD) */
  tag: string
  /** Non-text marks this primitive draws (all survive schematic LOD) */
  marks: MultiplicityMark[]
}

const MAX_LATTICE = 6
const MAX_SPARSE_SLOTS = 8
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Legacy depth-stack inputs (count + parallel/sequential idiom) expressed in the multiplicity grammar. */
export function stackToMultiplicity(count?: number, mode: DepthMode = "sequential"): MultiplicitySpec | undefined {
  if (!count || count < 2) return undefined
  return mode === "parallel" ? { kind: "parallel-1d", count } : { kind: "sequential", steps: count, feedback: false }
}

export function multiplicityGeometry(
  spec: MultiplicitySpec | undefined,
  w: number,
  h: number,
  variant: DepthVariant = "box",
): MultiplicityGeometry | undefined {
  if (!spec) return undefined
  const base = { kind: spec.kind, plates: [], airGap: 0, truncated: false, relays: 0, feedback: false, tag: multiplicityTag(spec) }

  switch (spec.kind) {
    case "copy": {
      if (spec.copies < 2) return undefined
      return { ...base, padR: 0, padT: 0, spider: { prongs: Math.min(spec.copies, 5) }, marks: ["spider", "prongs"] }
    }
    case "parallel-1d":
    case "sequential": {
      const parallel = spec.kind === "parallel-1d"
      const n = parallel ? spec.count : spec.steps >= 2 ? spec.steps : 3
      const ds = depthStackSpec(n, variant, parallel ? "parallel" : "sequential")
      if (ds.layers <= 1) return undefined
      const plates = []
      for (let i = 1; i < ds.layers; i++) {
        const gap = ds.truncated && i === ds.layers - 1 ? ds.extraGap : 0
        plates.push({ i, dx: i * ds.dx + gap, dy: i * ds.dy + gap, w, h })
      }
      const span = (ds.layers - 1) * ds.dx + ds.extraGap
      const feedback = !parallel && !!spec.feedback
      if (parallel) {
        return {
          ...base,
          padR: ds.padR,
          padT: ds.padT,
          plates,
          truncated: ds.truncated,
          // Flush lamination: the diagonal step is no larger than the plate stroke, so sheets touch
          airGap: 0,
          bracket: { x: w + span + 3, y0: -(ds.layers - 1) * ds.dy + 2, y1: h - 2 },
          marks: ["laminate", "bracket"],
        }
      }
      return {
        ...base,
        padR: ds.padR + (feedback ? 10 : 0),
        padT: ds.padT,
        plates,
        truncated: ds.truncated,
        airGap: Math.hypot(ds.dx, ds.dy) - 1.5,
        relays: ds.layers - 1 - (ds.truncated ? 1 : 0),
        feedback,
        marks: feedback ? ["tiers", "relay", "feedback"] : ["tiers", "relay"],
      }
    }
    case "tensor-2d":
    case "tensor-nd": {
      const dims = spec.kind === "tensor-2d" ? [spec.rows, spec.cols] : spec.dims
      const rowsN = dims.length >= 2 ? dims[dims.length - 2] : dims[0]
      const colsN = dims.length >= 2 ? dims[dims.length - 1] : 1
      const rows = clamp(rowsN || 3, 1, MAX_LATTICE)
      const cols = clamp(colsN || 3, 1, MAX_LATTICE)
      const slabs = spec.kind === "tensor-nd" ? clamp(dims.length - 1, 2, 3) : 1
      const slabStep = 3.5
      const cell = clamp((h - 10) / rows, 3.5, 8)
      const lw = cols * cell
      const lh = rows * cell
      const lattice = {
        x: w + 3,
        y: Math.max(2, (h - lh) / 2),
        w: lw,
        h: lh,
        rows,
        cols,
        cell,
        slabs,
        slabStep,
        moreRows: rowsN > MAX_LATTICE,
        moreCols: colsN > MAX_LATTICE,
      }
      const depth = (slabs - 1) * slabStep
      return {
        ...base,
        padR: Math.ceil(lw + 8 + depth),
        padT: Math.ceil(12 + depth),
        lattice,
        marks: slabs > 1 ? ["lattice", "slabs"] : ["lattice"],
      }
    }
    case "recursive": {
      const levels = clamp(spec.depth ?? 3, 2, 4)
      const s = clamp(h - 8, 18, 34)
      const ox = w + 4
      const oy = (h - s) / 2
      const step = s / (2 * levels + 1)
      const frames: GeomRect[] = []
      for (let i = 0; i < levels; i++) frames.push({ x: ox + i * step, y: oy + i * step, w: s - 2 * i * step, h: s - 2 * i * step })
      const inner = frames[frames.length - 1]
      const kids = clamp(spec.branching ?? 1, 1, 3)
      const kw = (inner.w - 2 - (kids - 1) * 1.2) / kids
      const children: GeomRect[] = []
      if (spec.branching && spec.branching >= 2) {
        for (let k = 0; k < kids; k++) children.push({ x: inner.x + 1 + k * (kw + 1.2), y: inner.y + 1, w: kw, h: inner.h - 2 })
      }
      return { ...base, padR: Math.ceil(s + 10), padT: 12, frames, children, marks: ["frames"] }
    }
    case "sparse": {
      const total = Math.max(2, spec.total)
      const slots = Math.min(total, MAX_SPARSE_SLOTS)
      const active = clamp(spec.active, 0, total)
      // Lit slots keep the m/N ratio but never light every slot while m < N, and the front box is always lit
      const litN = active >= total ? slots : clamp(Math.round((active / total) * slots), 1, slots - 1)
      const lit = new Set<number>([0])
      for (let k = 1; k < litN; k++) lit.add(Math.round((k * (slots - 1)) / Math.max(1, litN - 1)))
      const dx = 2.6
      const dy = 2.4
      const taper = Math.min(3, (w * 0.3) / slots)
      const plates = []
      for (let i = 1; i < slots; i++) {
        plates.push({ i, dx: i * dx, dy: i * dy, w: w - i * taper, h: h - i * 1.2, ghost: !lit.has(i), lit: lit.has(i) })
      }
      const span = (slots - 1) * dx
      return {
        ...base,
        padR: Math.ceil(span + 16),
        padT: Math.ceil((slots - 1) * dy + 12),
        plates,
        truncated: total > MAX_SPARSE_SLOTS,
        airGap: 0,
        gate: { cx: w + span + 8, cy: h / 2, r: 4 },
        marks: ["ghost", "lit", "gate"],
      }
    }
  }
}

// ---- Sys1 fan-out compound sizing ----

const HEADER_H = 34
const FAN_H = 18
const HEAD_H = 54
const ROW_GAP = 8
const COL_GAP = 8
const ROUTE_H = 20
const FOOTER_H = 14
const PAD_X = 12
const MIN_HEAD_W = 148
const MAX_HEAD_W = 280
export const SYS1_DIMS = { HEADER_H, FAN_H, HEAD_H, ROW_GAP, COL_GAP, ROUTE_H, FOOTER_H, PAD_X, MIN_HEAD_W, MAX_HEAD_W }

export function aggregateSys1Fanout(
  items: { status: string; start?: number; end?: number; durationMs?: number; sys1: Sys1CallInfo }[],
): Sys1Fanout {
  const first = items[0].sys1
  const qIds = Object.keys(first.questions)
  let okCount = 0
  let errCount = 0
  let runningCount = 0
  let totalInputTokens = 0
  let totalCostUsd = 0
  let totalImages = 0
  let totalStateBytes = 0
  const durs: number[] = []

  // Estimate peak concurrency from overlapping [start, end] intervals
  const events: [number, number][] = []
  for (const it of items) {
    if (it.status === "ok") okCount++
    else if (it.status === "error") errCount++
    else if (it.status === "running") runningCount++
    totalInputTokens += it.sys1.inputTokens ?? 0
    totalCostUsd += it.sys1.costUsd ?? 0
    totalImages += it.sys1.imageCount ?? 0
    totalStateBytes += it.sys1.stateBytes ?? 0
    const d = it.durationMs ?? (it.start !== undefined && it.end !== undefined ? it.end - it.start : undefined)
    if (d !== undefined && d >= 0) durs.push(d)
    if (it.start !== undefined) {
      events.push([it.start, 1])
      events.push([it.end ?? it.start + (d ?? 1), -1])
    }
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let cur = 0
  let concurrency = 1
  for (const [, delta] of events) {
    cur += delta
    if (cur > concurrency) concurrency = cur
  }

  const heads: Sys1HeadAgg[] = qIds.map((qid) => {
    const qm = first.questions[qid]
    const labels = qm.labels ? [...qm.labels] : []
    const counts: Record<string, number> = {}
    const probSums: Record<string, number> = {}
    for (const l of labels) {
      counts[l] = 0
      probSums[l] = 0
    }
    let answered = 0
    let trueCount = 0
    let boolSum = 0
    const scoreCounts = new Array(Math.max(1, labels.length)).fill(0)
    let scoreSum = 0
    let confSum = 0
    let confN = 0
    let uncertainCount = 0
    const uncertainSamples: { preview: string; summary: string }[] = []

    for (const it of items) {
      const ans = it.sys1.answers?.[qid]
      if (!ans) continue
      answered++
      const preview = it.sys1.statePreview || "item"
      if (qm.type === "choice") {
        const ch = ans.choice ?? ""
        if (ch) {
          counts[ch] = (counts[ch] ?? 0) + 1
          if (!labels.includes(ch)) labels.push(ch)
        }
        if (ans.probabilities) {
          for (const [k, v] of Object.entries(ans.probabilities)) {
            probSums[k] = (probSums[k] ?? 0) + v
            if (!labels.includes(k)) labels.push(k)
          }
        }
        if (typeof ans.confidence === "number") {
          confSum += ans.confidence
          confN++
          if (ans.confidence < 0.75) {
            uncertainCount++
            if (uncertainSamples.length < 6) {
              uncertainSamples.push({ preview, summary: `${ch} (${Math.round(ans.confidence * 100)}%)` })
            }
          }
        }
      } else if (qm.type === "bool") {
        const p = typeof ans.probability === "number" ? ans.probability : 0
        boolSum += p
        if (p >= 0.5) trueCount++
        const conf = Math.max(p, 1 - p)
        confSum += conf
        confN++
        if (p > 0.25 && p < 0.75) {
          uncertainCount++
          if (uncertainSamples.length < 6) {
            uncertainSamples.push({ preview, summary: `P(true)=${Math.round(p * 100)}%` })
          }
        }
      } else if (qm.type === "score") {
        const s = typeof ans.score === "number" ? ans.score : 0
        scoreSum += s
        const idx = Math.max(0, Math.min(scoreCounts.length - 1, Math.round(s)))
        scoreCounts[idx]++
        if (typeof ans.confidence === "number") {
          confSum += ans.confidence
          confN++
          if (ans.confidence < 0.7) {
            uncertainCount++
            if (uncertainSamples.length < 6) {
              uncertainSamples.push({ preview, summary: `score=${s.toFixed(1)} (${Math.round(ans.confidence * 100)}%)` })
            }
          }
        }
      }
    }

    const meanProbs: Record<string, number> = {}
    for (const l of labels) {
      meanProbs[l] = answered > 0 ? (probSums[l] ?? 0) / answered : 0
    }
    return {
      id: qid,
      type: qm.type,
      instructions: qm.instructions,
      labels,
      answered,
      counts,
      meanProbs,
      trueCount,
      meanBool: answered > 0 ? boolSum / answered : 0,
      scoreCounts,
      meanScore: answered > 0 ? scoreSum / answered : 0,
      meanConf: confN > 0 ? confSum / confN : undefined,
      uncertainCount,
      uncertainSamples,
    }
  })

  const sortedDurs = [...durs].sort((a, b) => a - b)
  const pctAt = (p: number) => (sortedDurs.length ? sortedDurs[Math.min(sortedDurs.length - 1, Math.floor(p * (sortedDurs.length - 1)))] : undefined)
  let routedAuto = 0
  let routedSys2 = 0
  let allConfSum = 0
  let allConfN = 0
  for (const it of items) {
    if (!it.sys1.answers) continue
    let anyAnswered = false
    let anyUncertain = false
    for (const qid of qIds) {
      const qm = first.questions[qid]
      const ans = it.sys1.answers[qid]
      if (!ans) continue
      anyAnswered = true
      if (qm.type === "choice" && typeof ans.confidence === "number") {
        allConfSum += ans.confidence
        allConfN++
        if (ans.confidence < 0.75) anyUncertain = true
      } else if (qm.type === "bool" && typeof ans.probability === "number") {
        const c = Math.max(ans.probability, 1 - ans.probability)
        allConfSum += c
        allConfN++
        if (ans.probability > 0.25 && ans.probability < 0.75) anyUncertain = true
      } else if (qm.type === "score" && typeof ans.confidence === "number") {
        allConfSum += ans.confidence
        allConfN++
        if (ans.confidence < 0.7) anyUncertain = true
      }
    }
    if (anyAnswered) {
      if (anyUncertain) routedSys2++
      else routedAuto++
    }
  }

  return {
    model: first.model,
    count: items.length,
    okCount,
    errCount,
    runningCount,
    concurrency: Math.min(items.length, Math.max(1, concurrency)),
    totalInputTokens,
    totalCostUsd,
    totalImages,
    totalStateBytes,
    avgMs: durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : undefined,
    p50Ms: pctAt(0.5),
    p95Ms: pctAt(0.95),
    routedAuto,
    routedSys2,
    overallConf: allConfN > 0 ? allConfSum / allConfN : undefined,
    heads,
  }
}

// Collapse contiguous homogeneous System One (models.classify) waves—even across 4-slot concurrency throttling—
// into one ASIC fan-out + aggregation compound call before monoidal layout.
export function collapseSys1Calls<
  T extends {
    id: number
    name: string
    status: "running" | "parked" | "ok" | "error" | "cancelled"
    durationMs?: number
    start?: number
    end?: number
    outputBytes?: number
    effect?: "read" | "write" | "model"
    sys1?: Sys1CallInfo
    sys1Fanout?: Sys1Fanout
  },
>(calls: T[]): T[] {
  const sorted = [...calls].sort((a, b) => (a.start ?? a.id) - (b.start ?? b.id) || a.id - b.id)
  const sigOf = (c: T) => (c.sys1 ? `${c.sys1.model}::${Object.keys(c.sys1.questions).sort().join(",")}` : "")
  const out: T[] = []
  let i = 0
  while (i < sorted.length) {
    const first = sorted[i]
    const sig = sigOf(first)
    if (!sig) {
      out.push(first)
      i++
      continue
    }
    const batch: T[] = [first]
    let j = i + 1
    while (j < sorted.length && sigOf(sorted[j]) === sig) {
      batch.push(sorted[j])
      j++
    }
    const fan = aggregateSys1Fanout(batch.map((c) => ({ status: c.status, start: c.start, end: c.end, durationMs: c.durationMs, sys1: c.sys1! })))
    fan.items = batch.map((c) => ({
      id: c.id,
      status: c.status,
      durationMs: c.durationMs ?? (c.start !== undefined && c.end !== undefined ? Math.max(0, c.end - c.start) : undefined),
      start: c.start,
      end: c.end,
      outputBytes: c.outputBytes,
      sys1: c.sys1!,
    }))
    const starts = batch.map((c) => c.start).filter((x): x is number => x !== undefined)
    const ends = batch.map((c) => c.end).filter((x): x is number => x !== undefined)
    const start = starts.length ? Math.min(...starts) : first.start
    const end = ends.length ? Math.max(...ends) : first.end
    const durationMs = start !== undefined && end !== undefined ? Math.max(0, end - start) : batch.reduce((s, c) => s + (c.durationMs ?? 0), 0)
    const status: T["status"] = fan.runningCount > 0 ? "running" : fan.errCount === fan.count ? "error" : "ok"
    out.push({
      ...first,
      name: "sys1",
      status,
      start,
      end,
      durationMs,
      outputBytes: batch.reduce((s, c) => s + (c.outputBytes ?? 0), 0),
      effect: "model",
      sys1Fanout: fan,
    })
    i = j
  }
  return out
}

export function sys1PreferredWidth(fan: Sys1Fanout, maxWidth: number): number {
  const n = Math.max(1, fan.heads.length)
  const want = Math.max(380, n * 215 + (n - 1) * COL_GAP + PAD_X * 2)
  return Math.min(maxWidth, want)
}

export function sys1HeadGrid(nHeads: number, boxW: number) {
  const innerW = Math.max(140, boxW - PAD_X * 2)
  const cols = Math.max(1, Math.min(nHeads, Math.floor((innerW + COL_GAP) / (MIN_HEAD_W + COL_GAP))))
  const rows = Math.max(1, Math.ceil(nHeads / cols))
  const cellW = Math.min(MAX_HEAD_W, (innerW - COL_GAP * (cols - 1)) / cols)
  return { cols, rows, cellW }
}

export function sys1CompoundHeight(fan: Sys1Fanout, boxW = 480): number {
  const { rows } = sys1HeadGrid(Math.max(1, fan.heads.length), boxW)
  const hasRoute = fan.routedAuto + fan.routedSys2 > 0
  return HEADER_H + FAN_H + rows * HEAD_H + Math.max(0, rows - 1) * ROW_GAP + FAN_H + (hasRoute ? ROUTE_H : 0) + FOOTER_H + 8
}

// ---- SQL compound sizing ----

export const SQL_HEADER_H = 34
export const SQL_FOOTER_H = 12
const OP_H = 30
const SQL_LAYER_GAP = 18
const SIBLING_GAP = 8
const SQL_PAD_X = 10
const PAD_TOP = 6
const PAD_BOT = 8
const MIN_LEAF_W = 92
const MAX_NODE_W = 290
export const SQL_DIMS = { SQL_HEADER_H, SQL_FOOTER_H, OP_H, LAYER_GAP: SQL_LAYER_GAP, SIBLING_GAP, PAD_X: SQL_PAD_X, PAD_TOP, PAD_BOT, MIN_LEAF_W, MAX_NODE_W }

export function measurePlan(root: SqlPlanNode) {
  let count = 0
  let maxDepth = 0
  let maxMs = 0.01
  let totalMs = 0
  const reqW = new Map<SqlPlanNode, number>()

  const walk = (n: SqlPlanNode, depthFromRoot: number): number => {
    count++
    if (depthFromRoot > maxDepth) maxDepth = depthFromRoot
    if (n.ms && n.ms > 0) {
      totalMs += n.ms
      if (n.ms > maxMs) maxMs = n.ms
    }
    if (!n.children.length) {
      reqW.set(n, MIN_LEAF_W)
      return MIN_LEAF_W
    }
    const kidReqs = n.children.map((c) => walk(c, depthFromRoot + 1))
    const sum = kidReqs.reduce((a, b) => a + b, 0) + SIBLING_GAP * (n.children.length - 1)
    const need = Math.max(MIN_LEAF_W, sum)
    reqW.set(n, need)
    return need
  }
  const minInnerW = walk(root, 0)
  return { count, maxDepth, minInnerW, maxMs, totalMs, reqW }
}

export function sqlBodyHeight(plan: SqlPlan): number {
  const { maxDepth } = measurePlan(plan.root)
  const layers = maxDepth + 1
  return PAD_TOP + layers * OP_H + Math.max(0, layers - 1) * SQL_LAYER_GAP + PAD_BOT
}

export function sqlCompoundHeight(plan: SqlPlan): number {
  return SQL_HEADER_H + sqlBodyHeight(plan) + SQL_FOOTER_H
}

// Minimum non-overlapping width for the whole SQL compound box.
export function sqlIntrinsicWidth(plan: SqlPlan): number {
  const { minInnerW } = measurePlan(plan.root)
  return minInnerW + SQL_PAD_X * 2
}

export function sqlPreferredWidth(plan: SqlPlan, maxWidth: number): number {
  const intrinsic = sqlIntrinsicWidth(plan)
  const want = Math.max(320, Math.min(intrinsic, 960))
  return Math.min(maxWidth, want)
}

export function sqlNeedsScroll(plan: SqlPlan, boxW: number): boolean {
  return sqlIntrinsicWidth(plan) > boxW + 1
}
