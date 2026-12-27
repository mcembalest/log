// Unified JS AST + Tool/SQL/Sys1 monoidal ASIC dataflow circuit renderer for Codemode.
// Implements a synchronous Sugiyama layered DAG layout with virtual dummy waypoints (guaranteeing zero
// wire-box collisions), 2-pass barycenter crossing minimization, copy spiders (Δ ×k), pure transform chips,
// multi-input join/set-diff gates with distinct input port pins, Chow/branch gates (◇), loop scopes (↻),
// hover-to-trace causal cone highlighting, and click-to-inspect source popovers.
// Semantic zoom: `lod` / `renderScale` (driven by CircuitViewport, or by the mobile inline zero-scroll fit) keep every
// node, wire, loop deck and compound sub-circuit while shedding only text that would be unreadable at that scale.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { cn } from "cn"
import { SqlCompoundBox, SqlScrollBody, sqlNeedsScroll } from "@/components/SqlWiring"
import { CodemodeGwernCard, type GwernAnchor } from "@/components/CodemodeGwernCard"
import { CircuitDepthPlates, CopySpiderMark, LoopDeckEnclosure } from "@/components/CircuitDepthStack"
import { PureChip } from "@/components/CircuitPureChip"
import {
  BOX_H,
  MorphismBox,
  Terminal,
  fmtBytes,
  fmtMs,
  wireWidth,
  type CodemodeSummary,
} from "@/components/CodemodeBox"
import { laneLabels } from "@/lib/circuit-geometry"
import type { DataflowNode, JsDataflowGraph } from "@/lib/js-dataflow"
import { TERM_Y, layoutCircuit, nodeDepthVariant, renderedMultiplicity, type CircuitLayout } from "@/lib/dataflow-layout"
import {
  TOUCH_PICK_BELOW,
  lodForScale,
  lodStrokeBoost,
  loopDeckRegion,
  partitionCircuitRegions,
  pickTouchTarget,
  type CircuitLod,
  type CircuitRegion,
} from "@/lib/circuit-subgraph"
import { useMobile } from "@/lib/mobile"
import "./circuit-styles.css"

/** Inline mobile diagrams fit inside this height so chat never scrolls inside a circuit. */
const MOBILE_INLINE_MAX_H = 310

/** One quiet line describing the structure that a fitted circuit is carrying. */
function structureCount(graph: JsDataflowGraph, layout: CircuitLayout): string {
  const loops = layout.placedLoops.length
  const sql = graph.nodes.filter((n) => n.call?.sqlPlan || n.sqlPlan).length
  return [
    `${graph.nodes.length} nodes`,
    loops ? `${loops} ${loops === 1 ? "loop" : "loops"}` : "",
    sql ? `${sql} SQL` : "",
    graph.joinCount ? `${graph.joinCount} ${graph.joinCount === 1 ? "join" : "joins"}` : "",
  ]
    .filter(Boolean)
    .join(", ")
}

// ============================================================================
// Main AST Dataflow Circuit Component
// ============================================================================

export function AstDataflowDiagram({
  graph,
  summary,
  width,
  axisSpan,
  spacious = false,
  zoom = 1,
  layout: externalLayout,
  lod: lodProp,
  renderScale,
  fitBoth,
  terminalLabels,
  externalHoveredId,
  onHoverNode,
  onSelectNode,
  onSelectReturn,
  onUnpackRegion,
  onExpandCircuit,
}: {
  graph: JsDataflowGraph
  summary?: CodemodeSummary
  width: number
  axisSpan: number
  spacious?: boolean
  zoom?: number
  /** Precomputed layout (e.g. shared with a CircuitViewport that needs the content size) */
  layout?: CircuitLayout
  /** Semantic level of detail; defaults to "full" (or the fitted LOD in mobile inline mode) */
  lod?: CircuitLod
  /** Absolute display scale set by an external viewport; disables the built-in fit / pan chrome */
  renderScale?: number
  /** Fit both width and height with zero scroll (defaults to on for mobile inline diagrams) */
  fitBoth?: boolean
  terminalLabels?: { top?: string; bottom?: string }
  externalHoveredId?: string | null
  onHoverNode?: (id: string | null) => void
  onSelectNode?: (node: DataflowNode, iterIndex?: number) => void
  onSelectReturn?: () => void
  /** Unpack a loop deck / compound / stage into its own stacked circuit */
  onUnpackRegion?: (region: CircuitRegion) => void
  /** Open the full interactive circuit (mobile inline: tapping a heavily scaled-down diagram) */
  onExpandCircuit?: () => void
}) {
  const mobile = useMobile()
  const [localHoveredId, setLocalHoveredId] = useState<string | null>(null)
  const hoveredId = externalHoveredId !== undefined ? externalHoveredId : localHoveredId
  const setHover = (id: string | null) => {
    setLocalHoveredId(id)
    onHoverNode?.(id)
  }
  const [fitView, setFitView] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Gwern-style ephemeral hover preview state (desktop inline diagram only; click hardens into full CodemodeModal)
  const gwernEnabled = !spacious && !!onSelectNode
  const [gwernAnchor, setGwernAnchor] = useState<GwernAnchor | null>(null)
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearGwernTimers = () => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  useEffect(() => () => clearGwernTimers(), [])

  // Keep live streaming data inside an open Gwern card fresh whenever graph updates
  const liveGwernAnchor = useMemo(() => {
    if (!gwernAnchor) return null
    const fresh = graph.nodes.find((n) => n.id === gwernAnchor.node.id)
    return fresh ? { ...gwernAnchor, node: fresh } : null
  }, [gwernAnchor, graph.nodes])

  const handleNodeHover = (node: DataflowNode, over: boolean, el?: SVGGElement | null) => {
    setHover(over ? node.id : null)
    if (!gwernEnabled) return
    if (over && el) {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
        closeTimerRef.current = null
      }
      if (openTimerRef.current) clearTimeout(openTimerRef.current)
      const rect = el.getBoundingClientRect()
      const snap = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
      const delay = gwernAnchor ? 40 : 135
      openTimerRef.current = setTimeout(() => {
        setGwernAnchor({ node, rect: snap })
      }, delay)
    } else if (!over) {
      if (openTimerRef.current) {
        clearTimeout(openTimerRef.current)
        openTimerRef.current = null
      }
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
      closeTimerRef.current = setTimeout(() => {
        setGwernAnchor(null)
      }, 190)
    }
  }

  const handleCardEnter = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  const handleCardLeave = () => {
    clearGwernTimers()
    closeTimerRef.current = setTimeout(() => {
      setGwernAnchor(null)
      setHover(null)
    }, 140)
  }

  const handleSelectAndHarden = (node: DataflowNode, iterIndex?: number) => {
    clearGwernTimers()
    setGwernAnchor(null)
    onSelectNode?.(node, iterIndex)
  }

  // Track which nodes are actively executing for live animated dataflow pulses
  const runningIds = useMemo(() => {
    const s = new Set<string>()
    for (const n of graph.nodes) {
      if (n.call?.status === "running" || (n.call?.sys1Fanout && n.call.sys1Fanout.runningCount > 0)) {
        s.add(n.id)
      }
    }
    return s
  }, [graph.nodes])

  const ownLayout = useMemo(
    () => (!externalLayout && width > 0 ? layoutCircuit(graph, width, summary, spacious) : undefined),
    [externalLayout, graph, width, summary, spacious],
  )
  const layout = externalLayout ?? ownLayout
  const viewportMode = renderScale !== undefined
  const mobileFit = !viewportMode && (fitBoth ?? mobile)
  const inlineFit =
    mobileFit && layout && width > 0 ? Math.min(1, width / layout.wd, MOBILE_INLINE_MAX_H / Math.max(1, layout.height)) : 1
  const smartTapInline = mobileFit && inlineFit < 0.6 && (!!onExpandCircuit || !!onUnpackRegion)
  const inlineRegions = useMemo(
    () => (smartTapInline && layout ? partitionCircuitRegions(graph, layout) : []),
    [smartTapInline, graph, layout],
  )

  // Center initial scroll position on narrow viewports so the core circuit starts in view
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !layout?.needsScroll || fitView || viewportMode || mobileFit) return
    const target = Math.max(0, Math.round((layout.wd - width) / 2))
    el.scrollLeft = target
  }, [layout?.wd, layout?.needsScroll, width, fitView, viewportMode, mobileFit])

  // Precompute upstream + downstream causal cone for hover-to-trace highlighting
  const activeSet = useMemo(() => {
    if (!hoveredId) return null
    const set = new Set<string>([hoveredId])
    const up = new Map<string, string[]>()
    const down = new Map<string, string[]>()
    for (const e of graph.edges) {
      ;(up.get(e.to) ?? (up.set(e.to, []), up.get(e.to)!)).push(e.from)
      ;(down.get(e.from) ?? (down.set(e.from, []), down.get(e.from)!)).push(e.to)
    }
    const qUp = [hoveredId]
    while (qUp.length) {
      const cur = qUp.pop()!
      for (const p of up.get(cur) ?? []) {
        if (!set.has(p)) {
          set.add(p)
          qUp.push(p)
        }
      }
    }
    const qDown = [hoveredId]
    while (qDown.length) {
      const cur = qDown.pop()!
      for (const c of down.get(cur) ?? []) {
        if (!set.has(c)) {
          set.add(c)
          qDown.push(c)
        }
      }
    }
    return set
  }, [hoveredId, graph.edges])

  // Input/output name summaries for click-to-inspect popovers
  const ioMeta = useMemo(() => {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]))
    const ins = new Map<string, string[]>()
    const outs = new Map<string, string[]>()
    for (const e of graph.edges) {
      const fn = byId.get(e.from)
      const tn = byId.get(e.to)
      if (!fn || !tn) continue
      const inName = e.label || fn.varName || fn.opLabel
      const outName = tn.varName || tn.opLabel
      ;(ins.get(e.to) ?? (ins.set(e.to, []), ins.get(e.to)!)).push(inName)
      ;(outs.get(e.from) ?? (outs.set(e.from, []), outs.get(e.from)!)).push(outName)
    }
    for (const r of graph.returns) {
      ;(outs.get(r.from) ?? (outs.set(r.from, []), outs.get(r.from)!)).push(r.key ? `return.${r.key}` : "return")
    }
    return { ins, outs }
  }, [graph])

  if (!layout) return null

  // Terminal labels stay single words; counts and sizes sit beside the terminal as right-hand tabular metrics
  const retLabel = terminalLabels?.bottom ?? (summary?.live ? "running…" : "return")
  const retMetrics =
    terminalLabels?.bottom || summary?.live
      ? []
      : [graph.returnKeys.length > 1 ? `{${graph.returnKeys.length} keys}` : "", summary?.inBytes ? fmtBytes(summary.inBytes) : ""].filter(Boolean)

  const scrollSql = layout.placedNodes.filter((p) => {
    const plan = p.node.call?.sqlPlan ?? p.node.sqlPlan
    return !!plan && p.h - p.padT - p.padB > BOX_H + 10 && sqlNeedsScroll(plan, p.w - p.padR)
  })
  const enclosedLoopSet = new Set(layout.placedLoops.map((lp) => lp.loopNode.id))

  const baseScale = viewportMode
    ? renderScale
    : mobileFit
      ? inlineFit
      : layout.needsScroll && fitView && width > 0
        ? Math.min(1, width / layout.wd)
        : 1
  const effScale = viewportMode ? renderScale : baseScale * zoom
  const lod: CircuitLod = lodProp ?? (mobileFit ? lodForScale(effScale) : "full")
  const full = lod === "full"
  const sb = lodStrokeBoost(lod, effScale)
  const scrollOverlays = !viewportMode && effScale === 1 && full
  const dispW = Math.round(layout.wd * effScale)
  const dispH = Math.round(layout.height * effScale)
  const needsPan = !viewportMode && !mobileFit && dispW > width + 2
  const topLabel = terminalLabels?.top ?? "script"
  const topMetric = terminalLabels?.top ? "" : (layout.topParallelMark ?? "")

  // Mobile inline smart tap: a clear node opens directly, a loop deck unpacks, anything else opens the full circuit
  const onInlineTapCapture = smartTapInline
    ? (e: React.MouseEvent<HTMLDivElement>) => {
        const svg = e.currentTarget.querySelector("svg")
        if (!svg) return
        const r = svg.getBoundingClientRect()
        const pick = pickTouchTarget(
          (e.clientX - r.left) / effScale,
          (e.clientY - r.top) / effScale,
          Math.min(effScale, TOUCH_PICK_BELOW - 0.01),
          graph,
          layout,
          inlineRegions,
        )
        e.stopPropagation()
        e.preventDefault()
        if (pick?.kind === "node" && onSelectNode) handleSelectAndHarden(pick.node)
        else if (pick?.kind === "region" && pick.region.kind === "loop" && onUnpackRegion) onUnpackRegion(pick.region)
        else if (onExpandCircuit) onExpandCircuit()
        else if (pick?.kind === "region" && onUnpackRegion) onUnpackRegion(pick.region)
      }
    : undefined

  return (
    <div className="log-circuit relative w-full min-w-0" data-lod={lod}>
      {layout.needsScroll && zoom === 1 && !viewportMode && !mobileFit && (
        <div className="mb-0.5 flex items-center justify-end gap-1.5 font-mono text-[9px] text-muted-foreground/70">
          {!fitView && <span>↔ pan</span>}
          <button
            type="button"
            onClick={() => setFitView((v) => !v)}
            className="rounded border border-border/60 bg-background/80 px-1.5 py-px text-muted-foreground transition-colors hover:text-foreground"
          >
            {fitView ? "1:1 pan" : "fit"}
          </button>
        </div>
      )}
      <div
        ref={scrollRef}
        className={cn("w-full min-w-0", needsPan ? "overflow-x-auto pb-1" : "flex justify-center", smartTapInline && "cursor-zoom-in")}
        onClickCapture={onInlineTapCapture}
      >
        <div className="relative" style={{ width: dispW, height: dispH }}>
        <svg
          width={dispW}
          height={dispH}
          viewBox={`0 0 ${layout.wd} ${layout.height}`}
          className="block overflow-visible"
          role="img"
          aria-label={`JS dataflow circuit: ${graph.nodes.length} nodes, ${graph.pureNodeCount} pure ops, ${graph.joinCount} joins`}
        >
          {/* 3D Stacked Loop Deck Enclosures (behind wires & nodes so depth layers frame the loop body) */}
          {layout.placedLoops.map((deck) => {
            const info = deck.loopNode.loopInfo!
            const lp = deck.loopNode.loopProgress
            const deckHot = activeSet !== null && deck.memberIds.some((id) => activeSet.has(id))
            const deckDim = activeSet !== null && !deckHot
            const deckRunning = !!summary?.live && (lp?.running ?? 0) > 0
            return (
              <LoopDeckEnclosure
                key={`deck_${deck.loopNode.id}`}
                x={deck.x}
                y={deck.y}
                w={deck.w}
                h={deck.h}
                iterations={info.iterations}
                exact={info.exact}
                done={lp?.done}
                running={deckRunning}
                isRefinement={info.isRefinement}
                feedbackLabel={info.feedbackLabel}
                dimmed={deckDim}
                highlighted={deckHot}
                slices={info.slices}
                lod={lod}
                strokeBoost={sb}
                onSelectIteration={onSelectNode ? (k) => handleSelectAndHarden(deck.loopNode, k) : undefined}
                onSelectDeck={onUnpackRegion ? () => onUnpackRegion(loopDeckRegion(deck, graph)) : undefined}
              />
            )
          })}

          {/* Routed signal traces + live/causal animated dataflow pulses */}
          <g fill="none" strokeLinecap="round">
            {layout.wires.map((w) => {
              const hot =
                activeSet !== null &&
                ((w.from !== "SCRIPT" && activeSet.has(w.from) && (w.to === "RETURN" || activeSet.has(w.to))) ||
                  (w.from === "SCRIPT" && activeSet.has(w.to)))
              const dim = activeSet !== null && !hot
              const activeFlow =
                summary?.live === true &&
                (runningIds.has(w.from) || runningIds.has(w.to) || (w.from === "SCRIPT" && runningIds.size > 0))
              const fastFlow = activeFlow && (w.emerald || w.strokeW >= 2.1)
              // A gated-out sparse slot's strand stays a faint dashed ghost unless it is on the hovered trace
              const ghost = w.strand === "ghost"
              return (
                <g key={w.id} data-strand={w.strand}>
                  <path
                    d={w.d}
                    stroke="currentColor"
                    data-role={w.refinement ? "model" : w.kind === "return" ? "return" : w.kind === "control" ? "gate" : undefined}
                    className={cn(
                      "transition-opacity duration-150",
                      // Baseline wires are ink; the causal trace, live flow, settled return and Sys2 -> Sys1 refinement carry the accent
                      hot || activeFlow || w.emerald || w.refinement ? "cx-c-accent" : w.kind === "control" && w.strand !== "lit" ? "cx-c-muted" : "cx-c-ink",
                    )}
                    strokeOpacity={dim ? 0.12 : hot ? (ghost ? 0.4 : 0.85) : ghost ? 0.2 : activeFlow ? 0.55 : w.refinement ? 0.78 : w.kind === "effect" ? 0.24 : w.emerald ? 0.72 : 0.42}
                    strokeWidth={(hot ? Math.max(1.9, w.strokeW + 0.5) : w.strokeW) * sb}
                    strokeDasharray={w.dashed ? `${3 * sb} ${3 * sb}` : undefined}
                  />
                  {(activeFlow || hot) && !ghost && (
                    <path
                      d={w.d}
                      stroke="currentColor"
                      className={cn("cx-c-accent", hot ? "cm-wire-flow" : fastFlow ? "cm-wire-flow-fast" : "cm-wire-flow")}
                      strokeOpacity={hot ? 0.95 : 0.9}
                      strokeWidth={Math.max(1.6, w.strokeW + 0.35) * sb}
                    />
                  )}
                </g>
              )
            })}
          </g>

          {/* Copy spiders (Δ ×k) & output variable tags right below source nodes */}
          <g>
            {layout.placedNodes.map((p) => {
              const deg = graph.outDegree[p.node.id] ?? 0
              const cxNode = p.x + (p.w - p.padR) / 2
              const botY = p.y + p.h
              const dim = activeSet !== null && !activeSet.has(p.node.id)
              if (p.spiderY !== undefined && deg >= 2) {
                // Wire-level copy spider Δ: variable name left of the split, copy count as a tabular metric to its right
                const copies = p.node.copy?.copies ?? deg
                return (
                  <g key={`sp_${p.node.id}`} style={{ opacity: dim ? 0.2 : 1, transition: "opacity 140ms ease" }}>
                    <CopySpiderMark
                      cx={cxNode}
                      y0={botY}
                      y1={p.spiderY}
                      copies={copies}
                      strokeW={wireWidth(p.node.call?.outputBytes)}
                      strokeBoost={sb}
                    />
                    {full && p.node.varName && (
                      <text x={cxNode - 7} y={p.spiderY + 2.8} textAnchor="end" fill="currentColor" fillOpacity={0.72} fontSize={8.2} fontWeight={600} className="font-mono">
                        {p.node.varName}
                      </text>
                    )}
                    {full && (
                      <text x={cxNode + 7} y={p.spiderY + 2.8} fill="currentColor" fillOpacity={0.55} fontSize={8} className="font-mono tabular-nums">
                        Δ×{copies}
                      </text>
                    )}
                  </g>
                )
              }
              // Single-wire variable tag right below tool boxes so the binding name (ver, readme, brief) is visible
              if (full && p.node.kind === "tool" && p.node.varName && deg === 1) {
                return (
                  <text
                    key={`vt_${p.node.id}`}
                    x={cxNode + 5.5}
                    y={botY + 10.5}
                    fill="currentColor"
                    fillOpacity={dim ? 0.16 : 0.55}
                    fontSize={8}
                    className="font-mono"
                  >
                    {p.node.varName}
                  </text>
                )
              }
              return null
            })}
          </g>

          {/* Sparse wire labels (control branch T/F or renamed return keys) */}
          <g>
            {layout.wires.map((w) => {
              if (!full || !w.label || w.lx === undefined || w.ly === undefined) return null
              const dim = activeSet !== null && !activeSet.has(w.from) && !activeSet.has(w.to)
              const pw = Math.max(12, w.label.length * 5.0 + 6)
              return (
                <g key={`lbl_${w.id}`} style={{ opacity: dim ? 0.16 : 1 }}>
                  <rect
                    x={w.lx - pw / 2}
                    y={w.ly - 5.5}
                    width={pw}
                    height={11}
                    rx={w.refinement ? 5.5 : 3}
                    className={cn("cx-f-surface", w.refinement ? "cx-s-accent" : "cx-s-border")}
                    strokeWidth={0.75}
                  />
                  <text
                    x={w.lx}
                    y={w.ly + 2.8}
                    textAnchor="middle"
                    fill="currentColor"
                    fillOpacity={w.refinement ? 0.92 : 0.78}
                    fontSize={7.8}
                    fontWeight={w.kind === "control" || w.refinement ? 700 : 500}
                    className={cn("font-mono", w.refinement ? "cx-f-accent" : w.kind === "control" ? "cx-f-muted" : "cx-f-ink")}
                  >
                    {w.label}
                  </text>
                </g>
              )
            })}
          </g>

          {/* Terminals + global latency scale indicator */}
          <Terminal x={layout.cx} y={TERM_Y} label={topLabel} top bare={lod === "schematic"} />
          {topMetric && full && (
            <text x={layout.cx + 9} y={TERM_Y + 3} fill="currentColor" fillOpacity={0.5} fontSize={8.5} className="font-mono tabular-nums">
              {topMetric}
            </text>
          )}
          {axisSpan > 1 && full && (
            <text
              x={layout.wd - 4}
              y={TERM_Y - 8}
              textAnchor="end"
              fill="currentColor"
              fillOpacity={0.42}
              fontSize={8.5}
              className="font-mono tabular-nums"
            >
              bar / {fmtMs(axisSpan)}
            </text>
          )}
          <Terminal
            x={layout.cx}
            y={layout.retY}
            label={retLabel}
            emerald={!summary?.live && !!summary?.inBytes}
            bare={lod === "schematic"}
            onClick={onSelectReturn}
          />
          {retMetrics.length > 0 && full && (
            <text
              x={layout.cx + 9}
              y={layout.retY + 3}
              fillOpacity={0.6}
              fontSize={8.5}
              className={cn("font-mono tabular-nums", !summary?.live && summary?.inBytes ? "cx-f-accent" : "cx-f-ink")}
            >
              {retMetrics.map((m, i) => (
                <tspan key={m} dx={i ? 8 : 0}>
                  {m}
                </tspan>
              ))}
            </text>
          )}

          {/* Nodes: Tool / SQL / Sys1 boxes + Pure JS / Join / Gate / Loop chips */}
          {/* Multiplicity geometry for pure / SQL nodes (tool boxes draw their own inside MorphismBox) */}
          {layout.placedNodes.map((p) => {
            if (p.node.kind === "loop" || (p.node.kind === "tool" && p.node.call)) return null
            const m = renderedMultiplicity(p.node)
            if (!m) return null
            const dim = activeSet !== null && !activeSet.has(p.node.id)
            return (
              <g key={`mult_${p.node.id}`} style={{ opacity: dim ? 0.28 : 1, transition: "opacity 140ms ease" }}>
                <CircuitDepthPlates
                  x={p.x}
                  y={p.y + p.padT}
                  w={p.w - p.padR}
                  h={p.h - p.padT - p.padB}
                  rx={p.node.sqlPlan ? 9 : 5}
                  variant={nodeDepthVariant(p.node)}
                  multiplicity={m}
                  role={p.node.sqlPlan ? "sql" : p.node.kind === "gate" ? "gate" : "structure"}
                  highlighted={hoveredId === p.node.id}
                  lod={lod}
                  laneLabels={laneLabels(p.node.batchCalls)}
                />
              </g>
            )
          })}

          {layout.placedNodes.map((p) => {
            const dim = activeSet !== null && !activeSet.has(p.node.id)
            const hot = hoveredId === p.node.id
            if (p.node.kind === "tool" && p.node.call) {
              const effectiveCall =
                p.node.sqlPlan && !p.node.call.sqlPlan ? { ...p.node.call, sqlPlan: p.node.sqlPlan } : p.node.call
              return (
                <MorphismBox
                  key={p.node.id}
                  call={effectiveCall}
                  x={p.x}
                  y={p.y + p.padT}
                  w={p.w - p.padR}
                  h={p.h - p.padT - p.padB}
                  axisSpan={axisSpan}
                  batchCount={p.node.batchCount}
                  batchBytes={p.node.batchBytes}
                  batchMs={p.node.batchMs}
                  batchCalls={p.node.batchCalls}
                  stackCount={p.node.stackDepth}
                  stackMode={p.node.stackMode}
                  multiplicity={renderedMultiplicity(p.node)}
                  dimmed={dim}
                  highlighted={hot}
                  suppressTitle={gwernEnabled}
                  allowScrollOverlay={scrollOverlays}
                  lod={lod}
                  renderScale={effScale}
                  onHover={(over, el) => handleNodeHover(p.node, over, el)}
                  onSelect={onSelectNode ? () => handleSelectAndHarden(p.node) : undefined}
                  onSelectIteration={onSelectNode ? (k) => handleSelectAndHarden(p.node, k) : undefined}
                />
              )
            }
            if (p.node.sqlPlan && p.h - p.padT - p.padB > BOX_H + 10) {
              const title = p.node.varName ? `${p.node.varName} = ${p.node.opLabel}` : p.node.opLabel
              const meta = p.node.detail ?? p.node.sqlPlan.engine
              return (
                <g
                  key={p.node.id}
                  style={{ opacity: dim ? 0.3 : 1, transition: "opacity 140ms ease" }}
                  onMouseEnter={(e) => handleNodeHover(p.node, true, e.currentTarget)}
                  onMouseLeave={() => handleNodeHover(p.node, false)}
                >
                  <SqlCompoundBox
                    plan={p.node.sqlPlan}
                    x={p.x}
                    y={p.y + p.padT}
                    w={p.w - p.padR}
                    h={p.h - p.padT - p.padB}
                    title={title}
                    meta={meta}
                    barFrac={0}
                    bad={false}
                    running={!!summary?.live}
                    scrollOverlay={scrollOverlays && sqlNeedsScroll(p.node.sqlPlan, p.w - p.padR)}
                    lod={lod}
                    renderScale={effScale}
                    onHeaderPopover={(hdr) => (
                      <g
                        onClick={
                          onSelectNode
                            ? (e) => {
                                e.stopPropagation()
                                handleSelectAndHarden(p.node)
                              }
                            : undefined
                        }
                      >
                        {hdr}
                      </g>
                    )}
                  />
                </g>
              )
            }
            return (
              <PureChip
                key={p.node.id}
                placed={p}
                inputs={ioMeta.ins.get(p.node.id) ?? []}
                outputs={ioMeta.outs.get(p.node.id) ?? []}
                dimmed={dim}
                highlighted={hot}
                live={summary?.live}
                enclosedInDeck={enclosedLoopSet.has(p.node.id)}
                suppressTitle={gwernEnabled}
                lod={lod}
                renderScale={effScale}
                onHover={(over, el) => handleNodeHover(p.node, over, el)}
                onSelect={onSelectNode ? handleSelectAndHarden : undefined}
              />
            )
          })}
        </svg>

        {/* Scroll overlays for wide nested SQL DAGs */}
        {scrollOverlays && scrollSql.map((p) => (
          <SqlScrollBody key={`scroll-${p.node.id}`} plan={(p.node.call?.sqlPlan ?? p.node.sqlPlan)!} boxX={p.x} boxY={p.y + p.padT} boxW={p.w - p.padR} />
        ))}
        </div>
      </div>

      {mobileFit && inlineFit < 0.99 && (
        <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[9.5px] text-muted-foreground/70">
          <span className="truncate">{onExpandCircuit || onSelectNode ? "tap to explore & pinch" : "fitted"}</span>
          <span className="shrink-0 tabular-nums">{structureCount(graph, layout)}</span>
        </div>
      )}

      {/* Ephemeral Gwern-style hover preview (click to harden into full CodemodeModal) */}
      {liveGwernAnchor && (
        <CodemodeGwernCard
          anchor={liveGwernAnchor}
          inputs={ioMeta.ins.get(liveGwernAnchor.node.id) ?? []}
          outputs={ioMeta.outs.get(liveGwernAnchor.node.id) ?? []}
          onCardEnter={handleCardEnter}
          onCardLeave={handleCardLeave}
          onHarden={handleSelectAndHarden}
        />
      )}
    </div>
  )
}

