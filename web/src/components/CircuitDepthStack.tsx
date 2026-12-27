// Multiplicity primitives for Codemode wiring diagrams: the 7-primitive grammar (copy, parallel-1d, tensor-2d,
// tensor-nd, sequential, recursive, sparse), each with orthogonal geometry that stays unmistakable with zero text.
//   - parallel-1d (Promise.all / Sys1 fan-out): flush laminated sheets touching, closed by a ⊗ bracket.
//   - sequential (for / while): spaced tiers with air gaps, stepped k -> k+1 relay ticks, optional ↻ feedback arc.
//   - tensor-2d / tensor-nd: rows × cols lattice bonded to the node, extra axes as slabs receding in depth.
//   - recursive: concentric nested frames; sparse: tapered ghost slots with only m of N lit and gated forward.
//   - copy: wire-level Δ spider (CopySpiderMark), never a compute stack.
// Color comes from circuit-styles.css via data-role / data-multiplicity (ink, accent, alert), not hue maps.
import { useState } from "react"
import { cn } from "cn"
import type { CircuitLod } from "@/lib/circuit-subgraph"
import {
  multiplicityTag,
  type LoopIterationSlice,
  type MultiplicityKind,
  type MultiplicitySpec,
} from "@/lib/js-dataflow-runtime"

export type { MultiplicityKind, MultiplicitySpec }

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
function plateIterationIndex(i: number, layers: number, count: number): number {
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

const VARIANT_ROLE: Record<DepthVariant, string> = { box: "structure", sys1: "sys1", sys2: "sys2", loop: "loop" }

const statusDashClass = (status?: DepthPlateItem["status"]) =>
  status === "error" ? "cx-f-alert" : status === "running" || status === "parked" ? "cx-f-accent" : "cx-f-role"

/** Wire-level copy spider Δ: one wire splits into c prongs (never a compute stack). */
export function CopySpiderMark({
  cx,
  y0,
  y1,
  copies,
  strokeW = 1.35,
  strokeBoost = 1,
}: {
  cx: number
  y0: number
  y1: number
  copies: number
  strokeW?: number
  strokeBoost?: number
}) {
  const g = multiplicityGeometry({ kind: "copy", copies }, 0, 0)
  if (!g?.spider) return null
  const sb = Math.min(strokeBoost, 1.8)
  const n = g.spider.prongs
  const spread = 3.2 * sb
  return (
    <g data-multiplicity="copy" pointerEvents="none">
      <line x1={cx} y1={y0} x2={cx} y2={y1} className="cx-mark" strokeOpacity={0.55} strokeWidth={strokeW * strokeBoost} />
      {/* Δ: downward triangle at the split point */}
      <path
        d={`M${cx - 3.4 * sb} ${y1 - 2.6 * sb} L${cx + 3.4 * sb} ${y1 - 2.6 * sb} L${cx} ${y1 + 2.4 * sb} Z`}
        className="cx-mark-fill"
        fillOpacity={0.9}
      />
      {/* prongs: one stub per copy */}
      {Array.from({ length: n }, (_, k) => {
        const off = (k - (n - 1) / 2) * spread
        return (
          <line
            key={k}
            x1={cx}
            y1={y1 + 2}
            x2={cx + off}
            y2={y1 + 6 * sb}
            className="cx-mark"
            strokeOpacity={0.6}
            strokeWidth={1.1 * sb}
            strokeLinecap="round"
          />
        )
      })}
    </g>
  )
}

export function CircuitDepthPlates({
  x,
  y,
  w,
  h,
  rx = 7,
  count,
  variant = "box",
  mode = "sequential",
  multiplicity,
  role,
  doneCount,
  running,
  plateItems,
  highlighted,
  lod = "full",
  onSelectIteration,
}: {
  x: number
  y: number
  w: number
  h: number
  rx?: number
  count?: number
  variant?: DepthVariant
  mode?: DepthMode
  /** Explicit primitive; otherwise derived from count + mode */
  multiplicity?: MultiplicitySpec
  /** Semantic role (defaults from variant) */
  role?: string
  doneCount?: number
  running?: boolean
  plateItems?: DepthPlateItem[]
  highlighted?: boolean
  lod?: CircuitLod
  onSelectIteration?: (k: number) => void
}) {
  const [hoveredPlate, setHoveredPlate] = useState<number | null>(null)
  const spec = multiplicity ?? stackToMultiplicity(count, mode)
  const geom = multiplicityGeometry(spec, w, h, variant)
  if (!spec || !geom || spec.kind === "copy") return null
  const n =
    spec.kind === "parallel-1d"
      ? spec.count
      : spec.kind === "sequential"
        ? spec.steps
        : spec.kind === "sparse"
          ? spec.total
          : (count ?? 0)
  const isParallel = spec.kind === "parallel-1d"
  const full = lod === "full"
  const showTag = lod !== "schematic" && !!geom.tag
  const innerRx = Math.max(2, Math.min(rx, 5))
  const itemByK = new Map<number, DepthPlateItem>()
  for (const it of plateItems ?? []) itemByK.set(it.k, it)
  const totalDx = geom.plates.length ? geom.plates[geom.plates.length - 1].dx : 0
  const totalDy = geom.plates.length ? geom.plates[geom.plates.length - 1].dy : 0

  // Shape tag (top-right): `×N` parallel, `k=1→K` sequential, `[N×Q]` tensors, `m/N` sparse, `d=3` recursive
  const tag =
    running && doneCount !== undefined && (spec.kind === "parallel-1d" || spec.kind === "sequential")
      ? `${spec.kind === "sequential" ? "k=" : ""}${doneCount}/${n}`
      : geom.tag
  const tagW = Math.max(24, tag.length * 4.7 + 8)
  const tagRight = x + w + (geom.lattice ? geom.lattice.w + 3 + (geom.lattice.slabs - 1) * geom.lattice.slabStep : totalDx) + 2
  const tagX = tagRight - tagW
  const tagY = y - (geom.lattice ? (geom.lattice.slabs - 1) * geom.lattice.slabStep : totalDy) - 11

  const plateEls = geom.plates
    .slice()
    .reverse()
    .map((p) => {
      const px = x + p.dx
      const py = y - p.dy
      const layers = geom.plates.length + 1
      const k = plateIterationIndex(p.i, layers, Math.max(n, layers))
      const item = itemByK.get(k)
      const isHot = hoveredPlate === p.i
      const interactive = !!onSelectIteration && !p.ghost
      const strokeOp = isHot
        ? 0.92
        : highlighted
          ? Math.max(0.32, 0.72 - p.i * 0.08)
          : isParallel
            ? Math.max(0.28, 0.56 - p.i * 0.055)
            : Math.max(0.24, 0.54 - p.i * 0.07)
      const regW = Math.max(14, Math.min(34, w * 0.2))
      return (
        <g
          key={p.i}
          transform={isHot ? "translate(0 -1.2)" : undefined}
          className={cn(interactive && "cursor-pointer")}
          onMouseEnter={interactive ? () => setHoveredPlate(p.i) : undefined}
          onMouseLeave={interactive ? () => setHoveredPlate((cur) => (cur === p.i ? null : cur)) : undefined}
          onClick={
            interactive
              ? (e) => {
                  e.stopPropagation()
                  onSelectIteration(k)
                }
              : undefined
          }
        >
          <title>
            {item?.tip ??
              (p.ghost
                ? `Inactive slot (gated out)`
                : isParallel
                  ? `Parallel copy #${k} of ${n}, click to inspect`
                  : `Iteration k=${k} of ${n}, click to inspect`)}
          </title>
          {p.ghost ? (
            <rect x={px + 0.6} y={py + 0.6} width={p.w - 1.2} height={p.h - 1.2} rx={rx} className="cx-ghost cx-node" strokeWidth={0.9} />
          ) : (
            <>
              {/* Opaque occluding base, then the role-tinted plate with a crisp hairline */}
              <rect x={px + 0.6} y={py + 0.6} width={p.w - 1.2} height={p.h - 1.2} rx={rx} className="cx-f-surface cx-node" />
              <rect
                x={px + 0.6}
                y={py + 0.6}
                width={p.w - 1.2}
                height={p.h - 1.2}
                rx={rx}
                className={cn("cx-node", p.lit ? "cx-lit" : "cx-f-role-soft", isHot || highlighted ? "cx-s-accent" : "cx-s-role")}
                strokeOpacity={p.lit ? Math.max(0.5, strokeOp + 0.2) : strokeOp}
                strokeWidth={isHot ? 1.35 : isParallel ? 0.9 : 1.0}
              />
            </>
          )}
          {spec.kind === "sequential" && (
            <rect
              x={px + 9}
              y={py + 2.0}
              width={regW}
              height={1.8}
              rx={0.9}
              className={statusDashClass(item?.status)}
              fillOpacity={Math.max(0.38, 0.85 - p.i * 0.1)}
            />
          )}
          {isParallel && item?.status === "error" && <rect x={px + 9} y={py + 1.0} width={16} height={1.4} rx={0.7} className="cx-f-alert" />}
        </g>
      )
    })

  const relayStroke = highlighted ? "cx-s-accent" : "cx-s-role"

  return (
    <g data-multiplicity={spec.kind} data-role={role ?? VARIANT_ROLE[variant]} data-lod={lod}>
      {plateEls}

      {/* sequential: stepped causal k -> k+1 relay wires between spaced tiers */}
      {spec.kind === "sequential" && (
        <g pointerEvents="none">
          {geom.plates.map((p) => {
            const prev = p.i === 1 ? { dx: 0, dy: 0 } : geom.plates[p.i - 2]
            if (geom.truncated && p.i === geom.plates.length) {
              return (
                <g key={`gap_${p.i}`} className="cx-f-role" fillOpacity={0.55}>
                  {[0.28, 0.52, 0.76].map((t, idx) => (
                    <circle key={idx} cx={x + w + prev.dx + (p.dx - prev.dx) * t + 5.5} cy={y - prev.dy + 14 - (p.dy - prev.dy) * t} r={0.95} />
                  ))}
                </g>
              )
            }
            const fx = x + p.dx + w
            const fy = y - p.dy + Math.min(18, h * 0.34)
            const tx = x + prev.dx + w + 1
            const ty = y - prev.dy + Math.min(24, h * 0.46)
            const arcX = Math.max(fx, tx) + 7.5
            return (
              <g key={`cw_${p.i}`} className={relayStroke}>
                <path d={`M${fx} ${fy} C${arcX} ${fy} ${arcX} ${ty} ${tx} ${ty}`} fill="none" strokeOpacity={0.72} strokeWidth={1.1} strokeLinecap="round" />
                <path
                  d={`M${tx + 3.2} ${ty - 2.2} L${tx + 0.3} ${ty} L${tx + 3.2} ${ty + 2.2}`}
                  fill="none"
                  strokeOpacity={0.8}
                  strokeWidth={1.05}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            )
          })}
          {geom.feedback && (
            <path
              d={`M${x + w + totalDx + 4} ${y + h - 6} C${x + w + totalDx + 14} ${y + h - 6} ${x + w + totalDx + 14} ${y - totalDy + 6} ${x + w + totalDx + 4} ${y - totalDy + 6}`}
              fill="none"
              className={relayStroke}
              strokeOpacity={0.7}
              strokeWidth={1.2}
              strokeDasharray="3 2"
            />
          )}
        </g>
      )}

      {/* parallel-1d: ⊗ bracket closing the flush laminate (simultaneous copies, no k -> k+1 causality) */}
      {geom.bracket && (
        <g pointerEvents="none" className={highlighted ? "cx-s-accent" : "cx-s-role"} strokeLinecap="round" fill="none">
          <path
            d={`M${x + geom.bracket.x - 3} ${y + geom.bracket.y0} H${x + geom.bracket.x} V${y + geom.bracket.y1} H${x + geom.bracket.x - 3}`}
            strokeOpacity={0.7}
            strokeWidth={1.1}
          />
          <circle cx={x + geom.bracket.x} cy={y + (geom.bracket.y0 + geom.bracket.y1) / 2} r={3} className="cx-f-surface" strokeWidth={1} />
          <path
            d={`M${x + geom.bracket.x - 2.1} ${y + (geom.bracket.y0 + geom.bracket.y1) / 2 - 2.1} l4.2 4.2 M${x + geom.bracket.x + 2.1} ${y + (geom.bracket.y0 + geom.bracket.y1) / 2 - 2.1} l-4.2 4.2`}
            strokeWidth={0.9}
          />
        </g>
      )}

      {/* tensor-2d / tensor-nd: explicit rows × cols lattice attached to the node, slabs receding for extra axes */}
      {geom.lattice && (
        <g pointerEvents="none">
          {Array.from({ length: geom.lattice.slabs }, (_, s) => geom.lattice!.slabs - 1 - s).map((s) => {
            const L = geom.lattice!
            const lx = x + L.x + s * L.slabStep
            const ly = y + L.y - s * L.slabStep
            return (
              <g key={`slab_${s}`}>
                <rect x={lx} y={ly} width={L.w} height={L.h} rx={innerRx * 0.6} className="cx-plate cx-inner" strokeWidth={0.9} strokeOpacity={s === 0 ? 0.8 : 0.45} />
                {s === 0 && (
                  <g className="cx-lattice" strokeWidth={0.6} strokeOpacity={0.55}>
                    {Array.from({ length: L.rows - 1 }, (_, r) => (
                      <line key={`r${r}`} x1={lx} x2={lx + L.w} y1={ly + (r + 1) * L.cell} y2={ly + (r + 1) * L.cell} />
                    ))}
                    {Array.from({ length: L.cols - 1 }, (_, c) => (
                      <line key={`c${c}`} y1={ly} y2={ly + L.h} x1={lx + (c + 1) * L.cell} x2={lx + (c + 1) * L.cell} />
                    ))}
                  </g>
                )}
              </g>
            )
          })}
          {/* hairline bond to the node face */}
          <line x1={x + w} x2={x + geom.lattice.x} y1={y + h / 2} y2={y + h / 2} className="cx-mark" strokeWidth={1} strokeOpacity={0.6} />
          {(geom.lattice.moreRows || geom.lattice.moreCols) && (
            <circle cx={x + geom.lattice.x + geom.lattice.w + 2} cy={y + geom.lattice.y + geom.lattice.h + 2} r={0.9} className="cx-mark-fill" />
          )}
        </g>
      )}

      {/* recursive: concentric frames, parent enclosing child frame(s) */}
      {geom.frames && (
        <g pointerEvents="none" fill="none">
          <line x1={x + w} x2={x + geom.frames[0].x} y1={y + h / 2} y2={y + h / 2} className="cx-mark" strokeWidth={1} strokeOpacity={0.6} />
          {geom.frames.map((f, i) => (
            <rect
              key={`fr_${i}`}
              x={x + f.x}
              y={y + f.y}
              width={f.w}
              height={f.h}
              rx={Math.max(1.5, innerRx - i)}
              className={cn("cx-mark", i === 0 && "cx-plate")}
              strokeWidth={i === 0 ? 1.1 : 0.9}
              strokeOpacity={Math.max(0.45, 0.9 - i * 0.15)}
            />
          ))}
          {geom.children?.map((c, i) => (
            <rect key={`ch_${i}`} x={x + c.x} y={y + c.y} width={c.w} height={c.h} rx={1} className="cx-mark-fill" fillOpacity={0.45} />
          ))}
        </g>
      )}

      {/* sparse: lit slots wired forward through the ◇ gate into the front box */}
      {geom.gate && (
        <g pointerEvents="none">
          {geom.plates
            .filter((p) => p.lit)
            .map((p) => (
              <line
                key={`lw_${p.i}`}
                x1={x + p.dx + p.w - 1}
                y1={y - p.dy + 4}
                x2={x + geom.gate!.cx}
                y2={y + geom.gate!.cy - geom.gate!.r}
                className="cx-mark"
                strokeWidth={0.9}
                strokeOpacity={0.7}
              />
            ))}
          <path
            d={`M${x + geom.gate.cx - geom.gate.r - 1} ${y + geom.gate.cy} H${x + w + 1}`}
            className="cx-mark"
            strokeWidth={1.1}
            strokeOpacity={0.8}
          />
          <path
            d={`M${x + geom.gate.cx} ${y + geom.gate.cy - geom.gate.r} l${geom.gate.r} ${geom.gate.r} l${-geom.gate.r} ${geom.gate.r} l${-geom.gate.r} ${-geom.gate.r} Z`}
            className="cx-mark-fill"
          />
        </g>
      )}

      {showTag && (
        <g pointerEvents="none" className={full ? undefined : "cx-micro"}>
          <rect x={tagX} y={tagY} width={tagW} height={11} rx={Math.min(3.5, innerRx)} className="cx-f-surface cx-s-border cx-inner" strokeWidth={0.8} />
          <text
            x={tagX + tagW / 2}
            y={tagY + 8}
            textAnchor="middle"
            fontSize={7.6}
            fontWeight={600}
            className={cn("font-mono tabular-nums", running ? "cx-f-accent" : "cx-mark-fill")}
          >
            {tag}
          </text>
        </g>
      )}
    </g>
  )
}

export function LoopDeckEnclosure({
  x,
  y,
  w,
  h,
  iterations,
  exact,
  done,
  running,
  isRefinement,
  feedbackLabel,
  dimmed,
  highlighted,
  slices,
  lod = "full",
  strokeBoost = 1,
  onSelectIteration,
  onSelectDeck,
}: {
  x: number
  y: number
  w: number
  h: number
  iterations: number
  exact: boolean
  done?: number
  running?: boolean
  isRefinement: boolean
  feedbackLabel: string
  dimmed?: boolean
  highlighted?: boolean
  slices?: LoopIterationSlice[]
  /** Semantic LOD: below full the feedback wire label is dropped, schematic also drops the k badge text */
  lod?: CircuitLod
  strokeBoost?: number
  onSelectIteration?: (k: number) => void
  /** Click on the deck body (not an iteration tier): unpack the loop sub-circuit */
  onSelectDeck?: () => void
}) {
  const sb = strokeBoost
  const [hoveredPlate, setHoveredPlate] = useState<number | null>(null)
  const effectiveK = iterations >= 2 ? iterations : 3
  const spec = depthStackSpec(effectiveK, "loop", "sequential")
  const totalDx = (spec.layers - 1) * spec.dx + spec.extraGap
  const totalDy = (spec.layers - 1) * spec.dy + spec.extraGap
  const backIndices: number[] = []
  for (let i = spec.layers - 1; i >= 1; i--) backIndices.push(i)

  const tierPos = (i: number) => {
    const gap = spec.truncated && i === spec.layers - 1 ? spec.extraGap : 0
    return { px: x + i * spec.dx + gap, py: y - i * spec.dy - gap }
  }

  const sliceByK = new Map<number, LoopIterationSlice>()
  for (const s of slices ?? []) sliceByK.set(s.k, s)

  const depthBadge =
    running && done !== undefined && exact
      ? `k=${done}/${iterations}`
      : exact && iterations >= 2
        ? `k=1→${iterations}`
        : "k=1→K"

  const badgeW = Math.max(40, depthBadge.length * 4.8 + 10)
  const badgeX = x + totalDx + 8
  const badgeY = y - totalDy - 12

  // Vertical inter-iteration feedback wire along right flank of the spaced sequential loop deck
  const fbOutX = x + w + totalDx + 16
  const fbStartY = y + h - 18
  const fbEndY = y + 18
  const fbMidY = (fbStartY + fbEndY) / 2
  const fbPath = `M${x + w} ${fbStartY} C${fbOutX} ${fbStartY} ${fbOutX} ${fbEndY} ${x + w + 2} ${fbEndY}`
  const fbPillW = Math.max(42, feedbackLabel.length * 4.8 + 10)

  // Ink deck for deterministic loops; a Sys2 refinement loop is model intelligence and takes the accent
  const accentStroke = "cx-s-role"
  const accentText = "cx-f-role"

  return (
    <g
      data-role={isRefinement && feedbackLabel.includes("Sys2") ? "sys2" : "loop"}
      data-multiplicity="sequential"
      data-lod={lod}
      style={{ opacity: dimmed ? 0.25 : 1, transition: "opacity 140ms ease" }}
    >
      {/* Spaced sequential iteration tiers receding in depth (k = 1 -> K) */}
      {backIndices.map((i) => {
        const { px, py } = tierPos(i)
        const k = plateIterationIndex(i, spec.layers, effectiveK)
        const sl = sliceByK.get(k)
        const isHot = hoveredPlate === i
        const canClick = !!onSelectIteration && (!!sl || exact)
        const strokeOp = isHot ? 0.92 : highlighted ? Math.max(0.28, 0.68 - i * 0.08) : Math.max(0.22, 0.48 - i * 0.06)

        return (
          <g
            key={i}
            className={cn(canClick && "cursor-pointer")}
            onMouseEnter={canClick ? () => setHoveredPlate(i) : undefined}
            onMouseLeave={canClick ? () => setHoveredPlate((c) => (c === i ? null : c)) : undefined}
            onClick={
              canClick
                ? (e) => {
                    e.stopPropagation()
                    onSelectIteration(k)
                  }
                : undefined
            }
          >
            <title>
              {sl
                ? `Sequential loop iteration k=${k}/${iterations}\n${sl.calls.length} call${sl.calls.length === 1 ? "" : "s"} (${sl.status})\nclick to inspect`
                : `Sequential loop tier k=${k}${exact ? ` of ${iterations}` : ""}`}
            </title>
            <rect x={px} y={py} width={w} height={h} rx={10} className="cx-f-surface cx-node" />
            <rect
              x={px}
              y={py}
              width={w}
              height={h}
              rx={10}
              className={cn("cx-node cx-f-role-soft", isHot ? "cx-s-accent" : accentStroke)}
              strokeOpacity={strokeOp}
              strokeWidth={(isHot ? 1.35 : 1.0) * sb}
            />
            {/* Tier interior circuit register lines + crisp k=N tier tag on spaced shoulder */}
            <line
              x1={px + 14}
              y1={py + 3.0}
              x2={px + Math.min(w - 14, 14 + w * 0.28)}
              y2={py + 3.0}
              className={sl?.status === "error" ? "cx-s-alert" : accentStroke}
              strokeOpacity={Math.max(0.24, 0.58 - i * 0.08)}
              strokeWidth={1.6}
              strokeLinecap="round"
            />
            <line
              x1={px + w * 0.42}
              y1={py + 3.0}
              x2={px + Math.min(w - 14, w * 0.68)}
              y2={py + 3.0}
              className="cx-s-muted"
              strokeOpacity={Math.max(0.16, 0.38 - i * 0.06)}
              strokeWidth={1.6}
              strokeLinecap="round"
            />
          </g>
        )
      })}

      {/* Front active circuit tier */}
      <g
        className={cn(onSelectDeck && "cursor-zoom-in")}
        onClick={
          onSelectDeck
            ? (e) => {
                e.stopPropagation()
                onSelectDeck()
              }
            : undefined
        }
      >
        {onSelectDeck && <title>Unpack loop sub-circuit</title>}
        <rect x={x} y={y} width={w} height={h} rx={10} className="cx-f-surface cx-node" />
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={10}
          className={cn("cx-node cx-f-role-soft", highlighted ? "cx-s-accent" : accentStroke)}
          strokeOpacity={highlighted ? 0.8 : 0.55}
          strokeWidth={(highlighted ? 1.5 : 1.15) * sb}
          strokeDasharray={`${5 * sb} ${3 * sb}`}
        />
      </g>

      {/* Stepped causal k -> k+1 relay ticks connecting each back tier forward to the next tier */}
      <g pointerEvents="none">
        {backIndices.map((i) => {
          if (spec.truncated && i === spec.layers - 1) return null
          const pFrom = tierPos(i)
          const pTo = i === 1 ? { px: x, py: y } : tierPos(i - 1)
          const fx = pFrom.px + w - 12
          const fy = pFrom.py
          const tx = pTo.px + w - 12
          const ty = pTo.py
          return (
            <g key={`step_${i}`}>
              <path
                d={`M${fx} ${fy + 1} L${tx} ${ty - 1}`}
                fill="none"
                className={cn(running ? "cx-s-accent" : accentStroke)}
                strokeOpacity={0.72}
                strokeWidth={1.15 * sb}
              />
              <circle cx={tx} cy={ty} r={1.6} className={cn(running ? "cx-f-accent" : accentText)} fillOpacity={0.85} />
            </g>
          )
        })}
      </g>

      {/* Oblique causal depth axis + k=1->K badge on top-left corner */}
      <g pointerEvents="none">
        <line
          x1={x + 1}
          y1={y + 2}
          x2={x + totalDx + 1}
          y2={y - totalDy + 2}
          className={accentStroke}
          strokeOpacity={0.6}
          strokeWidth={1.05 * sb}
        />
        {lod !== "schematic" && (
          <>
            <rect
              x={badgeX}
              y={badgeY}
              width={badgeW}
              height={12}
              rx={4}
              className={cn("cx-f-surface cx-inner", running ? "cx-s-accent" : "cx-s-border")}
              strokeWidth={0.85}
            />
            <text
              x={badgeX + badgeW / 2}
              y={badgeY + 8.6}
              textAnchor="middle"
              fontSize={7.8}
              fontWeight={600}
              className={cn("font-mono tabular-nums", running ? "cx-f-accent" : accentText)}
            >
              {depthBadge}
            </text>
          </>
        )}
      </g>

      {/* Vertical inter-iteration causal feedback wire (carries refined Q / state from tier k -> k+1) */}
      <g pointerEvents="none">
        <path
          d={fbPath}
          fill="none"
          className={cn(
            running || highlighted ? "cx-s-accent cm-loop-flow" : accentStroke,
          )}
          strokeOpacity={running || highlighted ? 0.92 : 0.7}
          strokeWidth={(running || highlighted ? 1.6 : 1.35) * sb}
          strokeDasharray={`${4 * sb} ${3 * sb}`}
        />
        <path
          d={`M${x + w + 7} ${fbEndY - 3.5} L${x + w + 1.5} ${fbEndY} L${x + w + 7} ${fbEndY + 3.5}`}
          fill="none"
          className={running || highlighted ? "cx-s-accent" : accentStroke}
          strokeOpacity={running || highlighted ? 0.95 : 0.82}
          strokeWidth={1.35 * sb}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {lod === "full" && (
          <>
            <rect
              x={fbOutX - fbPillW / 2 - 2}
              y={fbMidY - 6.5}
              width={fbPillW}
              height={13}
              rx={6.5}
              className={cn("cx-f-surface", running ? "cx-s-accent" : "cx-s-border")}
              strokeWidth={0.85}
            />
            <text
              x={fbOutX - 2}
              y={fbMidY + 2.8}
              textAnchor="middle"
              fontSize={7.6}
              fontWeight={600}
              className={cn("font-mono", running ? "cx-f-accent" : accentText)}
            >
              {feedbackLabel}
            </text>
          </>
        )}
      </g>
    </g>
  )
}
