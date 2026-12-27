// Publication-grade 3D depth-stack primitives for iterative & parallel Codemode wiring diagrams.
// Cleanly distinguishes two fundamentally different computational idioms:
//   1. Parallel fan-out (`mode = "parallel"`, e.g. Promise.all / ×14 Sys1): tightly laminated touching
//      cards firing simultaneously (flush 2px offset, ⊗ ×N badge, no causal wire between copies).
//   2. Sequential loop iterations (`mode = "sequential"`, e.g. for/while refinement loops): spaced tiers
//      with stepped causal k -> k+1 relay wires between adjacent tiers + vertical feedback arc.
import { useState } from "react"
import { cn } from "cn"
import type { CircuitLod } from "@/lib/circuit-subgraph"
import type { LoopIterationSlice } from "@/lib/js-dataflow-runtime"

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

const PLATE_PALETTE: Record<DepthVariant, { tint: string; stroke: string; badgeBg: string; badgeText: string; axis: string }> = {
  box: {
    tint: "fill-foreground/[0.03] dark:fill-white/[0.045]",
    stroke: "stroke-foreground",
    badgeBg: "fill-background/95 stroke-border/80",
    badgeText: "fill-foreground/75",
    axis: "stroke-foreground/50",
  },
  sys1: {
    tint: "fill-emerald-500/[0.055] dark:fill-emerald-400/[0.075]",
    stroke: "stroke-emerald-600 dark:stroke-emerald-400",
    badgeBg: "fill-background/95 stroke-emerald-600/55 dark:stroke-emerald-400/55",
    badgeText: "fill-emerald-700 dark:fill-emerald-300",
    axis: "stroke-emerald-600/60 dark:stroke-emerald-400/60",
  },
  sys2: {
    tint: "fill-indigo-500/[0.06] dark:fill-indigo-400/[0.085]",
    stroke: "stroke-indigo-600 dark:stroke-indigo-400",
    badgeBg: "fill-background/95 stroke-indigo-500/55 dark:stroke-indigo-400/55",
    badgeText: "fill-indigo-700 dark:fill-indigo-300",
    axis: "stroke-indigo-600/65 dark:stroke-indigo-400/65",
  },
  loop: {
    tint: "fill-violet-500/[0.055] dark:fill-violet-400/[0.08]",
    stroke: "stroke-violet-600 dark:stroke-violet-400",
    badgeBg: "fill-background/95 stroke-violet-500/55 dark:stroke-violet-400/55",
    badgeText: "fill-violet-700 dark:fill-violet-300",
    axis: "stroke-violet-600/65 dark:stroke-violet-400/65",
  },
}

const statusDashClass = (status?: DepthPlateItem["status"], variant: DepthVariant = "box") => {
  if (status === "error") return "fill-red-500/85"
  if (status === "running" || status === "parked") return "fill-amber-500/85"
  if (variant === "sys1") return "fill-emerald-600/65 dark:fill-emerald-400/70"
  if (variant === "sys2" || variant === "loop") return "fill-indigo-500/65 dark:fill-indigo-400/70"
  return "fill-foreground/35"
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
  doneCount,
  running,
  plateItems,
  highlighted,
  onSelectIteration,
}: {
  x: number
  y: number
  w: number
  h: number
  rx?: number
  count: number
  variant?: DepthVariant
  mode?: DepthMode
  doneCount?: number
  running?: boolean
  plateItems?: DepthPlateItem[]
  highlighted?: boolean
  onSelectIteration?: (k: number) => void
}) {
  const [hoveredPlate, setHoveredPlate] = useState<number | null>(null)
  const spec = depthStackSpec(count, variant, mode)
  if (spec.layers <= 1) return null

  const isParallel = spec.mode === "parallel"
  const pal = PLATE_PALETTE[variant]
  const backIndices: number[] = []
  for (let i = spec.layers - 1; i >= 1; i--) backIndices.push(i)

  const platePos = (i: number) => {
    const gap = spec.truncated && i === spec.layers - 1 ? spec.extraGap : 0
    return { px: x + i * spec.dx + gap, py: y - i * spec.dy - gap }
  }

  const totalDx = (spec.layers - 1) * spec.dx + spec.extraGap
  const totalDy = (spec.layers - 1) * spec.dy + spec.extraGap
  const itemByK = new Map<number, DepthPlateItem>()
  for (const it of plateItems ?? []) itemByK.set(it.k, it)

  // Parallel: simultaneous fan-out tensor mark `⊗ ×N`; Sequential: ordered causal range `k=1→K`
  const badgeLabel = isParallel
    ? running && doneCount !== undefined
      ? `⊗ ${doneCount}/${count}`
      : `⊗ ×${count}`
    : running && doneCount !== undefined
      ? `k=${doneCount}/${count}`
      : `k=1→${count}`
  const badgeW = Math.max(32, badgeLabel.length * 4.7 + 8)
  const badgeX = x + w + totalDx - badgeW + 2
  const badgeY = y - totalDy - 11

  // Parallel lamination corner bracket vs sequential stepped causal k -> k+1 connectors
  const ax0x = x + w + 2
  const ax0y = y + h - 4
  const ax1x = x + w + totalDx + 2
  const ax1y = y + h - totalDy - 4

  return (
    <g>
      {backIndices.map((i) => {
        const { px, py } = platePos(i)
        const k = plateIterationIndex(i, spec.layers, count)
        const item = itemByK.get(k)
        const isHot = hoveredPlate === i
        const strokeOp = isHot
          ? 0.92
          : highlighted
            ? Math.max(0.32, 0.72 - i * 0.08)
            : isParallel
              ? Math.max(0.28, 0.56 - i * 0.055)
              : Math.max(0.24, 0.54 - i * 0.07)
        const liftY = isHot ? -1.2 : 0
        const interactive = !!onSelectIteration
        const regW = Math.max(14, Math.min(34, w * 0.2))

        return (
          <g
            key={i}
            transform={liftY ? `translate(0 ${liftY})` : undefined}
            className={cn(interactive && "cursor-pointer")}
            onMouseEnter={interactive ? () => setHoveredPlate(i) : undefined}
            onMouseLeave={interactive ? () => setHoveredPlate((cur) => (cur === i ? null : cur)) : undefined}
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
                (isParallel
                  ? `Parallel copy #${k} of ${count} — click to inspect`
                  : `Sequential iteration k=${k} of ${count} — click to inspect`)}
            </title>
            {/* Opaque occluding base plate */}
            <rect x={px + 0.6} y={py + 0.6} width={w - 1.2} height={h - 1.2} rx={rx} className="fill-background" />
            {/* Semantic depth plate fill + crisp hairline border */}
            <rect
              x={px + 0.6}
              y={py + 0.6}
              width={w - 1.2}
              height={h - 1.2}
              rx={rx}
              className={cn(
                pal.tint,
                isHot ? "stroke-cyan-500 dark:stroke-cyan-400" : highlighted ? "stroke-cyan-500/80 dark:stroke-cyan-400/80" : pal.stroke,
              )}
              strokeOpacity={strokeOp}
              strokeWidth={isHot ? 1.35 : isParallel ? 0.9 : 1.0}
            />
            {/* Status micro-register dash on exposed top strip (richer on spaced sequential tiers, hairline on parallel wafers) */}
            {!isParallel && (
              <>
                <rect
                  x={px + 9}
                  y={py + 2.0}
                  width={regW}
                  height={1.8}
                  rx={0.9}
                  className={statusDashClass(item?.status, variant)}
                  fillOpacity={Math.max(0.38, 0.85 - i * 0.1)}
                />
                {w >= 140 && (
                  <rect
                    x={px + 13 + regW}
                    y={py + 2.0}
                    width={Math.min(26, w * 0.14)}
                    height={1.6}
                    rx={0.8}
                    fill="currentColor"
                    fillOpacity={Math.max(0.08, 0.22 - i * 0.03)}
                  />
                )}
              </>
            )}
            {isParallel && item?.status === "error" && (
              <rect x={px + 9} y={py + 1.0} width={16} height={1.4} rx={0.7} className="fill-red-500/90" />
            )}
          </g>
        )
      })}

      {/* SEQUENTIAL ONLY: stepped causal k -> k+1 relay wires connecting adjacent tiers */}
      {!isParallel && (
        <g pointerEvents="none">
          {backIndices.map((i) => {
            // Skip direct wire across the truncation ellipsis gap; draw ellipsis dots instead
            if (spec.truncated && i === spec.layers - 1) {
              const pBack = platePos(i)
              const pPrev = platePos(i - 1)
              return (
                <g key={`gap_${i}`} fill="currentColor" fillOpacity={0.55}>
                  {[0.28, 0.52, 0.76].map((t, idx) => (
                    <circle
                      key={idx}
                      cx={pPrev.px + w + (pBack.px - pPrev.px) * t + 5.5}
                      cy={pPrev.py + 14 + (pBack.py - pPrev.py) * t}
                      r={0.95}
                    />
                  ))}
                </g>
              )
            }
            const fromP = platePos(i)
            const toP = i === 1 ? { px: x, py: y } : platePos(i - 1)
            const fx = fromP.px + w
            const fy = fromP.py + Math.min(18, h * 0.34)
            const tx = toP.px + w + 1
            const ty = toP.py + Math.min(24, h * 0.46)
            const arcX = Math.max(fx, tx) + 7.5
            return (
              <g key={`cw_${i}`}>
                <path
                  d={`M${fx} ${fy} C${arcX} ${fy} ${arcX} ${ty} ${tx} ${ty}`}
                  fill="none"
                  className={cn(highlighted ? "stroke-cyan-500 dark:stroke-cyan-400" : pal.axis)}
                  strokeOpacity={highlighted ? 0.9 : 0.72}
                  strokeWidth={1.1}
                  strokeLinecap="round"
                />
                <path
                  d={`M${tx + 3.2} ${ty - 2.2} L${tx + 0.3} ${ty} L${tx + 3.2} ${ty + 2.2}`}
                  fill="none"
                  className={cn(highlighted ? "stroke-cyan-500 dark:stroke-cyan-400" : pal.axis)}
                  strokeOpacity={highlighted ? 0.95 : 0.8}
                  strokeWidth={1.05}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </g>
            )
          })}
        </g>
      )}

      {/* PARALLEL ONLY: tight flush lamination corner hairline (signals simultaneous copies, no k -> k+1 causality) */}
      {isParallel && (
        <g pointerEvents="none">
          <line x1={ax0x} y1={ax0y} x2={ax1x} y2={ax1y} className={pal.axis} strokeWidth={1.1} strokeLinecap="round" />
        </g>
      )}

      {/* Crisp top-right depth badge: `⊗ ×N` (parallel fan-out) vs `k=1→K` (sequential causal iterations) */}
      <g pointerEvents="none">
        <rect x={badgeX} y={badgeY} width={badgeW} height={11} rx={3.5} className={pal.badgeBg} strokeWidth={0.8} />
        <text
          x={badgeX + badgeW / 2}
          y={badgeY + 8}
          textAnchor="middle"
          fontSize={7.6}
          fontWeight={600}
          className={cn("font-mono tabular-nums", running ? "fill-emerald-600 dark:fill-emerald-400" : pal.badgeText)}
        >
          {badgeLabel}
        </text>
      </g>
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

  const accentStroke = isRefinement
    ? "stroke-indigo-600 dark:stroke-indigo-400"
    : "stroke-violet-600 dark:stroke-violet-400"
  const accentText = isRefinement
    ? "fill-indigo-700 dark:fill-indigo-300"
    : "fill-violet-700 dark:fill-violet-300"

  return (
    <g style={{ opacity: dimmed ? 0.25 : 1, transition: "opacity 140ms ease" }}>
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
                ? `Sequential loop iteration k=${k}/${iterations} · ${sl.calls.length} call${sl.calls.length === 1 ? "" : "s"} (${sl.status}) — click to inspect`
                : `Sequential loop tier k=${k}${exact ? ` of ${iterations}` : ""}`}
            </title>
            <rect x={px} y={py} width={w} height={h} rx={10} className="fill-background" />
            <rect
              x={px}
              y={py}
              width={w}
              height={h}
              rx={10}
              className={cn(
                isRefinement ? "fill-indigo-500/[0.03] dark:fill-indigo-400/[0.05]" : "fill-violet-500/[0.025] dark:fill-violet-400/[0.045]",
                isHot ? "stroke-cyan-500 dark:stroke-cyan-400" : accentStroke,
              )}
              strokeOpacity={strokeOp}
              strokeWidth={(isHot ? 1.35 : 1.0) * sb}
            />
            {/* Tier interior circuit register lines + crisp k=N tier tag on spaced shoulder */}
            <line
              x1={px + 14}
              y1={py + 3.0}
              x2={px + Math.min(w - 14, 14 + w * 0.28)}
              y2={py + 3.0}
              className={sl?.status === "error" ? "stroke-red-500/75" : accentStroke}
              strokeOpacity={Math.max(0.24, 0.58 - i * 0.08)}
              strokeWidth={1.6}
              strokeLinecap="round"
            />
            <line
              x1={px + w * 0.42}
              y1={py + 3.0}
              x2={px + Math.min(w - 14, w * 0.68)}
              y2={py + 3.0}
              className="stroke-emerald-600 dark:stroke-emerald-400"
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
        <rect x={x} y={y} width={w} height={h} rx={10} className="fill-background" />
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={10}
          className={cn(
            isRefinement ? "fill-indigo-500/[0.035] dark:fill-indigo-400/[0.055]" : "fill-violet-500/[0.03] dark:fill-violet-400/[0.045]",
            highlighted ? "stroke-cyan-500 dark:stroke-cyan-400" : accentStroke,
          )}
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
                className={cn(running ? "stroke-emerald-500 dark:stroke-emerald-400" : accentStroke)}
                strokeOpacity={0.72}
                strokeWidth={1.15 * sb}
              />
              <circle cx={tx} cy={ty} r={1.6} className={cn(running ? "fill-emerald-500" : accentText)} fillOpacity={0.85} />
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
              className={cn(
                "fill-background/95",
                running ? "stroke-emerald-500/70" : isRefinement ? "stroke-indigo-500/60" : "stroke-violet-500/55",
              )}
              strokeWidth={0.85}
            />
            <text
              x={badgeX + badgeW / 2}
              y={badgeY + 8.6}
              textAnchor="middle"
              fontSize={7.8}
              fontWeight={600}
              className={cn("font-mono tabular-nums", running ? "fill-emerald-600 dark:fill-emerald-400" : accentText)}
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
            running ? "stroke-emerald-500 dark:stroke-emerald-400 cm-loop-flow" : highlighted ? "stroke-cyan-500 dark:stroke-cyan-400 cm-loop-flow" : accentStroke,
          )}
          strokeOpacity={running || highlighted ? 0.92 : 0.7}
          strokeWidth={(running || highlighted ? 1.6 : 1.35) * sb}
          strokeDasharray={`${4 * sb} ${3 * sb}`}
        />
        <path
          d={`M${x + w + 7} ${fbEndY - 3.5} L${x + w + 1.5} ${fbEndY} L${x + w + 7} ${fbEndY + 3.5}`}
          fill="none"
          className={running ? "stroke-emerald-500 dark:stroke-emerald-400" : highlighted ? "stroke-cyan-500 dark:stroke-cyan-400" : accentStroke}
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
              className={cn(
                "fill-background/95",
                running ? "stroke-emerald-500/70" : isRefinement ? "stroke-indigo-500/65" : "stroke-violet-500/55",
              )}
              strokeWidth={0.85}
            />
            <text
              x={fbOutX - 2}
              y={fbMidY + 2.8}
              textAnchor="middle"
              fontSize={7.6}
              fontWeight={600}
              className={cn("font-mono", running ? "fill-emerald-600 dark:fill-emerald-400" : accentText)}
            >
              {feedbackLabel}
            </text>
          </>
        )}
      </g>
    </g>
  )
}
