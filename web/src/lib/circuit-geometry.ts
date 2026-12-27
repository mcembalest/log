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
// Pure geometry (relative to the front box at 0,0,w,h) so layout, renderers and tests agree. Multiplicity owns
// orthogonal axes: WIDTH is space (parallel copies and sparse slots sit side by side in a lane tray under the box,
// between a narrow scatter and a narrow gather), Z-DEPTH is time (sequential tiers recede up-right, +dx right / +dy
// up) and a tensor's 3rd+ axis. Each primitive owns an orthogonal set of marks, so it reads with zero text at schematic:
//   copy         spider + prongs on the wire          parallel-1d  side-by-side lanes in a tray (width)
//   tensor-2d    rows x cols lattice                  tensor-nd    lattice slabs receding in depth
//   sequential   spaced tiers + relay ticks (+ arc)    recursive    concentric nested frames
//   sparse       side-by-side slots, m lit of N, the rest ghosted, a diamond gate on the entry (width)

export type MultiplicityMark =
  | "spider"
  | "prongs"
  | "lanes"
  | "slots"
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

/** One lane (parallel-1d) or slot (sparse) card in the tray under the front box, relative to the box origin. */
export type MultiplicityLane = GeomRect & {
  /** 1-based copy index (the ellipsis band carries 0) */
  k: number
  label: string
  /** Active lane: every parallel copy, only the m lit slots of a sparse m/N */
  lit: boolean
  /** The "... xN" band standing for the elided middle lanes of a wide parallel-1d */
  ellipsis?: boolean
}

export type MultiplicityGeometry = {
  kind: MultiplicityKind
  padR: number
  padT: number
  /** Height of the lane / slot tray reserved under the front box (0 when none) */
  bandH: number
  /** Side-by-side lanes (parallel-1d) or slots (sparse) inside the tray, left to right */
  lanes?: MultiplicityLane[]
  /** Back plates, nearest-first (index 1 = just behind the front box); only depth primitives draw them */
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

// Lane tray geometry (width axis): shared by the layout's widths, the React renderers and the static docs.
const LANE_GAP = 8
const LANE_INSET = 6
const LANE_MIN_W = 72
const ELLIPSIS_W = 76
const MAX_FULL_LANES = 4
const SLOT_GAP = 6
const SLOT_MIN_W = 24
/** Lane / slot card height, the gap above it (under the box) and below it (the tray's floor) */
export const LANE_DIMS = { LANE_H: 20, TOP_GAP: 5, BOT_GAP: 3, LANE_GAP, LANE_INSET, LANE_MIN_W, ELLIPSIS_W, SLOT_GAP, SLOT_MIN_W }
const BAND_H = LANE_DIMS.TOP_GAP + LANE_DIMS.LANE_H + LANE_DIMS.BOT_GAP

/** Lanes laid side by side across [inset, w - inset] with fixed gaps; `weights` stretch a cell (the ellipsis band). */
function spreadLanes(w: number, h: number, weights: number[], gap: number): GeomRect[] {
  const inner = Math.max(2 * weights.length, w - 2 * LANE_INSET - gap * (weights.length - 1))
  const unit = inner / weights.reduce((a, b) => a + b, 0)
  const y = h + LANE_DIMS.TOP_GAP
  let x = LANE_INSET
  return weights.map((wt) => {
    const r = { x, y, w: Math.max(2, unit * wt), h: LANE_DIMS.LANE_H }
    x += unit * wt + gap
    return r
  })
}

/** Width a parallel-1d node needs so its lanes sit side by side (the wide waist between scatter and gather). */
export function parallelBandWidth(spec: MultiplicitySpec | undefined, baseW: number, maxRoom: number): number {
  if (spec?.kind !== "parallel-1d" || spec.count < 2) return baseW
  const full = spec.count <= MAX_FULL_LANES
  const cells = full ? spec.count : 4
  const need = 2 * LANE_INSET + (full ? spec.count * LANE_MIN_W : 3 * LANE_MIN_W + ELLIPSIS_W) + (cells - 1) * LANE_GAP
  return Math.max(baseW, Math.min(maxRoom, Math.max(need, Math.round(baseW * 1.3))))
}

/** Width a sparse node needs for min(N, 8) side-by-side slots. */
export function sparseBandWidth(spec: MultiplicitySpec | undefined, baseW: number, maxRoom: number): number {
  if (spec?.kind !== "sparse") return baseW
  const slots = Math.min(Math.max(2, spec.total), MAX_SPARSE_SLOTS)
  const need = 2 * LANE_INSET + slots * SLOT_MIN_W + (slots - 1) * SLOT_GAP
  return Math.max(baseW, Math.min(maxRoom, Math.max(need, Math.round(baseW * 1.3))))
}

/** The node width a multiplicity asks for along the width axis (parallel lanes, sparse slots); others keep baseW. */
export const multiplicityBandWidth = (spec: MultiplicitySpec | undefined, baseW: number, maxRoom: number) =>
  spec?.kind === "parallel-1d" ? parallelBandWidth(spec, baseW, maxRoom) : spec?.kind === "sparse" ? sparseBandWidth(spec, baseW, maxRoom) : baseW

// ---- scatter / gather boundary shapes ----

/** How far a scatter's top (or a gather's bottom) is pulled in from each side. */
export const TRAP_INSET = 10

/** scatter (1 -> N) widens downward, gather (N -> 1) narrows downward; other nodes keep their rectangle. */
export const boundaryShape = (opClass?: string): "widen" | "narrow" | undefined =>
  opClass === "scatter" ? "widen" : opClass === "gather" ? "narrow" : undefined

/** Closed trapezoid outline for a scatter ("widen": narrow top, wide bottom) or gather ("narrow": wide top, narrow bottom). */
export function trapezoidPath(shape: "widen" | "narrow", x: number, y: number, w: number, h: number, inset = TRAP_INSET): string {
  const t = Math.min(inset, w * 0.2)
  const f = (v: number) => String(Math.round(v * 100) / 100)
  const [tl, tr, br, bl] = shape === "widen" ? [x + t, x + w - t, x + w, x] : [x, x + w, x + w - t, x + t]
  return `M${f(tl)} ${f(y)} L${f(tr)} ${f(y)} L${f(br)} ${f(y + h)} L${f(bl)} ${f(y + h)} Z`
}

/** A short lane subtitle per call: a path's file name, else the first short string argument; undefined if none. */
export function laneLabels(calls?: { args: string }[]): string[] | undefined {
  if (!calls || calls.length < 2) return undefined
  const out = calls.map((c) => {
    let v: unknown
    try {
      v = JSON.parse(c.args)
    } catch {
      return ""
    }
    if (!v || typeof v !== "object") return ""
    const o = v as Record<string, unknown>
    const key = ["path", "file", "url", "query", "command", "prompt"].find((k) => typeof o[k] === "string")
    const s = key ? String(o[key]) : (Object.values(o).find((x) => typeof x === "string") as string | undefined) ?? ""
    const base = key === "path" || key === "file" || key === "url" ? (s.split(/[/\\]/).filter(Boolean).pop() ?? s) : s
    return base.replace(/\s+/g, " ").trim()
  })
  return out.every((s) => s) ? out : undefined
}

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
  /** Per-lane subtitles for a parallel-1d (one per copy, e.g. file names); `#k` otherwise */
  labels?: string[],
): MultiplicityGeometry | undefined {
  if (!spec) return undefined
  const base = { kind: spec.kind, plates: [], bandH: 0, airGap: 0, truncated: false, relays: 0, feedback: false, tag: multiplicityTag(spec) }

  switch (spec.kind) {
    case "copy": {
      if (spec.copies < 2) return undefined
      return { ...base, padR: 0, padT: 0, spider: { prongs: Math.min(spec.copies, 5) }, marks: ["spider", "prongs"] }
    }
    case "parallel-1d": {
      // Width, never depth: N copies side by side in a tray under the box, zero z-plates
      const n = spec.count
      if (n < 2) return undefined
      const full = n <= MAX_FULL_LANES
      const rects = spreadLanes(w, h, full ? Array(n).fill(1) : [1, 1, ELLIPSIS_W / LANE_MIN_W, 1], LANE_GAP)
      const lab = (k: number) => labels?.[k - 1] || `#${k}`
      const lanes: MultiplicityLane[] = full
        ? rects.map((r, i) => ({ ...r, k: i + 1, label: lab(i + 1), lit: true }))
        : [
            { ...rects[0], k: 1, label: lab(1), lit: true },
            { ...rects[1], k: 2, label: lab(2), lit: true },
            { ...rects[2], k: 0, label: `… ×${n}`, lit: false, ellipsis: true },
            { ...rects[3], k: n, label: lab(n), lit: true },
          ]
      return { ...base, padR: 0, padT: 0, bandH: BAND_H, lanes, truncated: !full, marks: ["lanes"] }
    }
    case "sequential": {
      // Z-depth is time: spaced tiers receding up-right, k -> k+1 relays, optional outer feedback arc
      const n = spec.steps >= 2 ? spec.steps : 3
      const ds = depthStackSpec(n, variant, "sequential")
      if (ds.layers <= 1) return undefined
      const plates = []
      for (let i = 1; i < ds.layers; i++) {
        const gap = ds.truncated && i === ds.layers - 1 ? ds.extraGap : 0
        plates.push({ i, dx: i * ds.dx + gap, dy: i * ds.dy + gap, w, h })
      }
      const feedback = !!spec.feedback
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
      // Width, never depth: min(N, 8) slots side by side, the m/N share lit, the rest dashed ghosts, a gate on entry
      const total = Math.max(2, spec.total)
      const slots = Math.min(total, MAX_SPARSE_SLOTS)
      const active = clamp(spec.active, 0, total)
      // Lit slots keep the m/N ratio but never light every slot while m < N
      const litN = active >= total ? slots : clamp(Math.round((active / total) * slots), 1, slots - 1)
      const lit = new Set<number>()
      for (let k = 0; k < litN; k++) lit.add(litN === 1 ? 0 : Math.round((k * (slots - 1)) / (litN - 1)))
      const lanes: MultiplicityLane[] = spreadLanes(w, h, Array(slots).fill(1), SLOT_GAP).map((r, i) => ({
        ...r,
        k: i + 1,
        label: `#${i + 1}`,
        lit: lit.has(i),
      }))
      return {
        ...base,
        padR: 0,
        padT: 0,
        bandH: BAND_H,
        lanes,
        truncated: total > MAX_SPARSE_SLOTS,
        // The gate sits on the entry: its lower vertex touches the box's top edge, where the wire comes in
        gate: { cx: w / 2, cy: -4.5, r: 4.5 },
        marks: ["slots", "ghost", "lit", "gate"],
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
