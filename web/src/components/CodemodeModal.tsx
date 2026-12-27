// Full-screen progressive drill-in workspace for Codemode steps.
// Opens from clicking the `{} codemode` pill, the inline expand button, or any node inside a compact inline
// wiring diagram. Supports progressive modal stacking (overview -> node -> upstream/downstream/return) with
// side-by-side annotated code + spacious interactive circuit, bidirectional hover linking, calls table,
// timeline waterfall, and formatted return output. The circuit is a zero-scroll pinchable viewport; loops, compound
// sub-circuits and stages unpack into further stacked `subgraph` layers (fractal progressive discovery).
import { useEffect, useMemo, useState } from "react"
import { Braces, Columns2, Workflow } from "lucide-react"
import { Modal } from "@/components/Modal"
import { Skeleton } from "@/components/ui/skeleton"
import { CircuitPane, CodemodeSubgraphView } from "@/components/CodemodeCircuitPane"
import {
  computeStepSpend,
  cut,
  fmtBytes,
  fmtMs,
  fmtUsd,
  inferEffect,
  targetOf,
  toolCache,
  typeTag,
  type CodemodeCall,
  type CodemodeSummary,
  type ToolPayload,
} from "@/components/CodemodeBox"
import {
  CodemodeNodeInspector,
  ReturnPayloadView,
  type CodemodeInspectTarget,
} from "@/components/CodemodeNodeInspector"
import { CodemodeScriptView } from "@/components/CodemodeScriptView"
import { buildJsDataflow, type DataflowNode, type JsDataflowGraph } from "@/lib/js-dataflow"
import { subgraphTargetOf, type CircuitRegion } from "@/lib/circuit-subgraph"
import { useMobile } from "@/lib/mobile"
import { cn } from "@/lib/utils"
import "./circuit-styles.css"

// Spatial annotation parts (never a middot chain): primary label left, tabular metrics right, quiet secondary below.
type HeaderParts = { primary?: string; metrics: string[]; secondary?: string[]; errors?: number }

function scriptTitleOf(code: string, calls?: CodemodeCall[], graph?: JsDataflowGraph): HeaderParts {
  const firstLine = code
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("// @options:") && !/^\/\/\s*@show\s*:/i.test(l))
  if (firstLine?.startsWith("//")) {
    const cleaned = firstLine
      .replace(/^\/\/\s*/, "")
      .replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*/i, "")
      .trim()
    if (cleaned.length >= 3) return { primary: cut(cleaned, 72), metrics: [] }
  }
  const metrics: string[] = []
  if (calls?.length) metrics.push(`${calls.length} ${calls.length === 1 ? "call" : "calls"}`)
  if (graph?.pureNodeCount) metrics.push(`${graph.pureNodeCount} ops`)
  return { primary: "codemode", metrics }
}

function summaryPartsOf(summary?: CodemodeSummary, calls?: CodemodeCall[], graph?: JsDataflowGraph): HeaderParts {
  const metrics: string[] = []
  const secondary: string[] = []
  if (calls) metrics.push(`${calls.length} ${calls.length === 1 ? "call" : "calls"}`)
  if (summary?.wallMs !== undefined) metrics.push(fmtMs(summary.wallMs))
  if (graph?.pureNodeCount) metrics.push(`${graph.pureNodeCount} ops`)
  if (summary?.outBytes) {
    secondary.push(`${fmtBytes(summary.outBytes)} in code → ${fmtBytes(summary.inBytes)} to root`)
  } else if (summary?.inBytes) {
    secondary.push(`${fmtBytes(summary.inBytes)} to root`)
  }
  if (summary) {
    const spend = computeStepSpend(summary, calls)
    secondary.push(`model ${fmtUsd(spend.modelCostUsd)}`, `machine ${fmtUsd(spend.machineCostUsd)}`)
  }
  return { metrics, secondary, errors: summary?.errors || undefined }
}

const hasParts = (p: HeaderParts) => !!(p.primary || p.metrics.length || p.secondary?.length || p.errors)

// Renders HeaderParts inside a Modal title / sub (phrasing content only: the sub is a <p>).
function HeaderLine({ parts }: { parts: HeaderParts }) {
  const metrics =
    parts.metrics.length > 0 || parts.errors ? (
      <span className={cn("cx-metrics font-normal", parts.primary && "cx-metric")}>
        {parts.metrics.map((m, i) => (
          <span key={i}>{m}</span>
        ))}
        {!!parts.errors && <span className="cx-c-alert">{parts.errors} err</span>}
      </span>
    ) : null
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {parts.primary ? (
        <span className="cx-row">
          <span className="cx-primary">{parts.primary}</span>
          {metrics}
        </span>
      ) : (
        metrics
      )}
      {parts.secondary && parts.secondary.length > 0 && (
        <span className="cx-secondary cx-metrics flex-wrap">
          {parts.secondary.map((m, i) => (
            <span key={i}>{m}</span>
          ))}
        </span>
      )}
    </span>
  )
}

function SpaciousCallsTable({
  calls,
  summary,
  graph,
  onSelectCall,
}: {
  calls: CodemodeCall[]
  summary?: CodemodeSummary
  graph?: JsDataflowGraph
  onSelectCall: (call: CodemodeCall) => void
}) {
  const maxMs = Math.max(
    1,
    summary?.wallMs ?? 0,
    ...calls.map((c) => c.durationMs ?? (c.start !== undefined && c.end !== undefined ? c.end - c.start : 0)),
  )
  const nodeByCallId = useMemo(() => {
    const map = new Map<number, DataflowNode>()
    for (const n of graph?.nodes ?? []) {
      if (n.call) map.set(n.call.id, n)
    }
    return map
  }, [graph])

  if (!calls.length) {
    return <div className="py-10 text-center font-mono text-xs text-muted-foreground">Pure compute script — no external tool calls.</div>
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-border/60">
      <table className="w-full border-collapse font-mono text-xs">
        <thead>
          <tr className="border-b border-border/60 bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
            <th className="w-9 px-3 py-2">#</th>
            <th className="px-3 py-2">Tool</th>
            <th className="px-3 py-2">Target</th>
            <th className="w-36 px-3 py-2">Duration</th>
            <th className="w-20 px-3 py-2 text-right">Output</th>
            <th className="w-16 px-3 py-2 text-right">Line</th>
          </tr>
        </thead>
        <tbody>
          {calls.map((c, idx) => {
            const eff = inferEffect(c)
            const bad = c.status === "error"
            const running = c.status === "running" || c.status === "parked"
            const ms = c.durationMs ?? (c.start !== undefined && c.end !== undefined ? c.end - c.start : undefined)
            const pct = ms !== undefined ? Math.max(2, Math.min(100, (ms / maxMs) * 100)) : 0
            const tgt = c.sys2?.promptPreview || targetOf(c.args, c.subject)
            const matched = nodeByCallId.get(c.id)
            const glyph = bad ? "✕" : eff === "write" ? "●" : eff === "model" ? "◆" : "○"

            return (
              <tr
                key={c.id}
                onClick={() => onSelectCall(c)}
                className="cursor-pointer border-b border-border/35 transition-colors last:border-b-0 hover:bg-muted/50"
              >
                <td className="px-3 py-2 tabular-nums text-muted-foreground">{idx + 1}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <div className="flex items-center gap-1.5">
                    <span className={cn(bad || eff === "write" ? "cx-c-alert" : eff === "model" ? "cx-c-accent" : "cx-c-muted")}>
                      {glyph}
                    </span>
                    <span className="font-semibold text-foreground">{c.name}</span>
                    <span className="rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">{typeTag(c)}</span>
                    {matched?.varName && (
                      <span className="cx-c-ink text-[10.5px] font-medium">{matched.varName}</span>
                    )}
                  </div>
                </td>
                <td className="max-w-md truncate px-3 py-2 text-muted-foreground" title={tgt}>
                  {tgt || "—"}
                </td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/10">
                      <div
                        className={cn(
                          "h-full rounded-full",
                          bad || eff === "write" ? "cx-bg-alert" : eff === "model" ? "cx-bg-accent" : "cx-bg-ink opacity-70",
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="w-12 shrink-0 text-right tabular-nums text-muted-foreground">
                      {running ? "…" : fmtMs(ms) || "—"}
                    </span>
                  </div>
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                  {c.outputBytes ? fmtBytes(c.outputBytes) : "—"}
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
                  {matched?.line ? `L${matched.line}` : "—"}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function SpaciousTimeline({
  calls,
  summary,
  onSelectCall,
}: {
  calls: CodemodeCall[]
  summary?: CodemodeSummary
  onSelectCall: (call: CodemodeCall) => void
}) {
  const sorted = useMemo(
    () => [...calls].sort((a, b) => (a.start ?? a.id) - (b.start ?? b.id)),
    [calls],
  )
  const starts = sorted.map((c) => c.start).filter((x): x is number => x !== undefined)
  const ends = sorted.map((c) => c.end).filter((x): x is number => x !== undefined)
  const hasTime = starts.length > 0
  const t0 = summary?.t0 ?? (starts.length ? Math.min(...starts) : 0)
  const t1 = summary?.t1 ?? (ends.length ? Math.max(...ends) : t0 + (summary?.wallMs ?? 1))
  const span = Math.max(1, summary?.wallMs ?? t1 - t0)

  if (!sorted.length) {
    return <div className="py-10 text-center font-mono text-xs text-muted-foreground">No timed tool calls.</div>
  }

  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/60 p-3 font-mono text-xs">
      <div className="mb-1 flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
        <div className="cx-row">
          <span className="cx-primary">Execution waterfall</span>
          <span className="cx-metric cx-metrics">
            <span>{sorted.length} calls</span>
            <span>0 → {fmtMs(span)}</span>
          </span>
        </div>
        <span className="cx-secondary">click any bar to inspect</span>
      </div>
      {sorted.map((c, idx) => {
        const eff = inferEffect(c)
        const bad = c.status === "error"
        const running = c.status === "running" || c.status === "parked"
        const ms = c.durationMs ?? (c.start !== undefined && c.end !== undefined ? c.end - c.start : undefined)
        const leftPct = hasTime && c.start !== undefined ? Math.max(0, Math.min(98, ((c.start - t0) / span) * 100)) : (idx / sorted.length) * 100
        const widthPct =
          hasTime && c.start !== undefined
            ? Math.max(1.2, Math.min(100 - leftPct, (((c.end ?? c.start + (ms ?? 1)) - c.start) / span) * 100))
            : Math.max(4, 100 / sorted.length)
        const tgt = c.sys2?.promptPreview || targetOf(c.args, c.subject)
        const glyph = bad ? "✕" : eff === "write" ? "●" : eff === "model" ? "◆" : "○"

        return (
          <button
            key={c.id}
            type="button"
            onClick={() => onSelectCall(c)}
            className="group grid grid-cols-[minmax(140px,260px)_1fr_92px] items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted/60 max-sm:grid-cols-[120px_1fr_64px]"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span className={cn("shrink-0", bad || eff === "write" ? "cx-c-alert" : eff === "model" ? "cx-c-accent" : "cx-c-muted")}>
                {glyph}
              </span>
              <span className="shrink-0 font-semibold text-foreground">{c.name}</span>
              <span className="truncate text-[11px] text-muted-foreground">{tgt}</span>
            </div>
            <div className="relative h-4 overflow-hidden rounded bg-foreground/[0.06]">
              <div
                className={cn(
                  "absolute top-0.5 bottom-0.5 rounded-[3px] transition-opacity",
                  bad
                    ? "cx-bg-alert"
                    : eff === "model"
                      ? "cx-bg-accent opacity-85"
                      : eff === "write"
                        ? "cx-bg-alert opacity-75"
                        : "cx-bd-ink cx-bg-surface border",
                  running && "animate-pulse",
                )}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
              />
            </div>
            <div className="flex justify-end text-[11px] tabular-nums text-muted-foreground">
              {running ? (
                "…"
              ) : (
                <span className="cx-metrics">
                  {!!fmtMs(ms) && <span>{fmtMs(ms)}</span>}
                  {!!c.outputBytes && <span>{fmtBytes(c.outputBytes)}</span>}
                </span>
              )}
            </div>
          </button>
        )
      })}
    </div>
  )
}

function DiagramCanvas({
  graph,
  calls,
  summary,
  hoveredNodeId,
  onHoverNode,
  onSelectNode,
  onSelectCall,
  onSelectReturn,
  onUnpackRegion,
}: {
  graph?: JsDataflowGraph
  calls?: CodemodeCall[]
  summary?: CodemodeSummary
  hoveredNodeId: string | null
  onHoverNode: (id: string | null) => void
  onSelectNode: (node: DataflowNode, iterIndex?: number) => void
  onSelectCall: (call: CodemodeCall) => void
  onSelectReturn: () => void
  onUnpackRegion: (region: CircuitRegion) => void
}) {
  if (graph && graph.nodes.length > 0) {
    return (
      <CircuitPane
        graph={graph}
        summary={summary}
        hoveredNodeId={hoveredNodeId}
        onHoverNode={onHoverNode}
        onSelectNode={onSelectNode}
        onSelectReturn={onSelectReturn}
        onUnpackRegion={onUnpackRegion}
      />
    )
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      {calls && calls.length > 0 ? (
        <SpaciousCallsTable calls={calls} summary={summary} graph={graph} onSelectCall={onSelectCall} />
      ) : (
        <div className="py-12 text-center font-mono text-xs text-muted-foreground">
          Pure compute script — no tool calls or dataflow nodes detected.
        </div>
      )}
    </div>
  )
}

export function CodemodeModal({
  id,
  initialCall,
  initialTarget,
  onClose,
}: {
  id: string
  initialCall?: ToolPayload
  initialTarget?: CodemodeInspectTarget
  onClose: () => void
}) {
  const mobile = useMobile()
  const [payload, setPayload] = useState<ToolPayload | "missing" | undefined>(() => initialCall ?? toolCache.get(id))
  const [stack, setStack] = useState<CodemodeInspectTarget[]>(() => [initialTarget ?? { kind: "overview" }])
  const initialTab = initialTarget?.kind === "overview" ? initialTarget.initialTab : undefined
  const [layout, setLayout] = useState<"split" | "code" | "diagram" | "result">(() =>
    initialTab === "code" ? "code" : initialTab === "circuit" ? "diagram" : "split",
  )
  const [rightTab, setRightTab] = useState<"circuit" | "calls" | "timeline" | "result">(() =>
    initialTab === "calls" ? "calls" : initialTab === "result" ? "result" : "circuit",
  )
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)

  // Fetch / poll live tool payload if missing or still running
  useEffect(() => {
    if (payload && payload !== "missing" && payload.result) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const load = () =>
      fetch(`/api/tool/${encodeURIComponent(id)}`)
        .then((r) => (r.ok ? r.json() : "missing"))
        .then(
          (c: ToolPayload | "missing") => {
            if (!live) return
            if (c !== "missing") toolCache.set(id, c)
            setPayload(c)
            if (c !== "missing" && !c.result) timer = setTimeout(load, 900)
          },
          () => live && setPayload("missing"),
        )
    load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, payload])

  const data = payload && payload !== "missing" ? payload : undefined
  const code = typeof data?.arguments.code === "string" ? data.arguments.code : ""
  const calls = data?.calls
  const summary = data?.summary
  const result = data?.result

  const graph = useMemo(
    () => (code.trim().length > 0 && calls ? buildJsDataflow(code, calls) : undefined),
    [code, calls],
  )
  // Phones open straight into the full-screen pinchable circuit unless a tab was asked for
  const [mobileTab, setMobileTab] = useState<"code" | "circuit" | "calls" | "result">(() =>
    initialTarget?.kind === "overview" ? (initialTarget.initialTab ?? (graph?.nodes.length || calls?.length ? "circuit" : "code")) : "circuit",
  )

  const nodeById = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph])
  const callById = useMemo(() => new Map((calls ?? []).map((c) => [c.id, c])), [calls])
  const nodeByCallId = useMemo(() => {
    const map = new Map<number, DataflowNode>()
    for (const n of graph?.nodes ?? []) {
      if (n.call) map.set(n.call.id, n)
    }
    return map
  }, [graph])

  const push = (target: CodemodeInspectTarget) => {
    setStack((prev) => {
      const top = prev[prev.length - 1]
      if (top && JSON.stringify(top) === JSON.stringify(target)) return prev
      return [...prev, target]
    })
  }

  const pop = () => {
    setStack((prev) => {
      if (prev.length <= 1) {
        onClose()
        return prev
      }
      return prev.slice(0, -1)
    })
  }

  const openFullWorkspace = () => {
    setStack((prev) => {
      if (prev[0]?.kind === "overview") return [prev[0]]
      return [{ kind: "overview" }]
    })
  }

  const handleSelectNode = (node: DataflowNode, iterIndex?: number) => push({ kind: "node", nodeId: node.id, iterIndex })
  const handleSelectCall = (call: CodemodeCall) => {
    const matched = nodeByCallId.get(call.id)
    if (matched) push({ kind: "node", nodeId: matched.id })
    else push({ kind: "call", callId: call.id })
  }
  const handleSelectReturn = () => push({ kind: "return" })
  const handleUnpackRegion = (region: CircuitRegion) => push(subgraphTargetOf(region))

  const overviewTitleParts = scriptTitleOf(code, calls, graph)
  const overviewTitle = <HeaderLine parts={overviewTitleParts} />
  const overviewSubParts = summaryPartsOf(summary, calls, graph)
  const overviewSub = hasParts(overviewSubParts) ? <HeaderLine parts={overviewSubParts} /> : undefined

  return (
    <>
      {stack.map((layer, depth) => {
        const isBase = depth === 0
        const onLayerClose = isBase ? onClose : pop
        const onLayerBack = depth > 0 ? pop : undefined

        if (layer.kind === "overview") {
          const layoutControls = !mobile ? (
            <div className="mr-1 inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-muted/40 p-0.5 font-mono text-[11px]">
              {(
                [
                  ["split", "Split"],
                  ["code", "Code"],
                  ["diagram", "Diagram"],
                  ["result", "Result"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setLayout(k)}
                  className={cn(
                    "rounded px-2 py-0.5 transition-colors",
                    layout === k ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {lbl}
                </button>
              ))}
            </div>
          ) : undefined

          const mobileUnder = mobile ? (
            <div className="flex items-center gap-1 px-2 pb-1 font-mono text-xs">
              {(
                [
                  ["code", "Code"],
                  ["circuit", "Circuit"],
                  ["calls", `Calls${calls ? ` (${calls.length})` : ""}`],
                  ["result", "Result"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setMobileTab(k)}
                  className={cn(
                    "flex-1 rounded-md py-1.5 text-center transition-colors",
                    mobileTab === k ? "bg-foreground/12 font-semibold text-foreground" : "text-muted-foreground",
                  )}
                >
                  {lbl}
                </button>
              ))}
            </div>
          ) : undefined

          return (
            <Modal
              key={`overview-${depth}`}
              wide
              fill
              title={overviewTitle}
              sub={overviewSub}
              icon={<Braces className="cx-c-ink size-4" />}
              back={onLayerBack}
              actions={layoutControls}
              under={mobileUnder}
              onClose={onLayerClose}
              data-modal="codemode"
              className="log-circuit"
            >
              {payload === undefined && (
                <div className="mx-auto w-full max-w-5xl p-6">
                  <Skeleton className="h-48 rounded-lg bg-black/5 dark:bg-white/5" />
                </div>
              )}
              {payload === "missing" && (
                <div className="p-8 text-center text-sm text-muted-foreground">This codemode step is no longer in the log.</div>
              )}
              {data && mobile && (
                <div className={cn("flex min-h-0 flex-1 flex-col", mobileTab === "circuit" ? "px-1 pt-1" : "p-3")}>
                  {mobileTab === "code" && code && (
                    <CodemodeScriptView
                      code={code}
                      graph={graph}
                      hoveredNodeId={hoveredNodeId}
                      onHoverNode={setHoveredNodeId}
                      onSelectNode={handleSelectNode}
                      className="min-h-0 flex-1"
                    />
                  )}
                  {mobileTab === "circuit" && (
                    <DiagramCanvas
                      graph={graph}
                      calls={calls}
                      summary={summary}
                      hoveredNodeId={hoveredNodeId}
                      onHoverNode={setHoveredNodeId}
                      onSelectNode={handleSelectNode}
                      onSelectCall={handleSelectCall}
                      onSelectReturn={handleSelectReturn}
                      onUnpackRegion={handleUnpackRegion}
                    />
                  )}
                  {mobileTab === "calls" && (
                    <div className="flex flex-col gap-4 overflow-y-auto pb-8">
                      <SpaciousCallsTable calls={calls ?? []} summary={summary} graph={graph} onSelectCall={handleSelectCall} />
                      <SpaciousTimeline calls={calls ?? []} summary={summary} onSelectCall={handleSelectCall} />
                    </div>
                  )}
                  {mobileTab === "result" && (
                    <div className="overflow-y-auto pb-8">
                      <ReturnPayloadView result={result} summary={summary} calls={calls} graph={graph} onDrill={push} />
                    </div>
                  )}
                </div>
              )}

              {data && !mobile && (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {layout === "code" && (
                    <div className="flex min-h-0 flex-1 flex-col p-4">
                      <CodemodeScriptView
                        code={code}
                        graph={graph}
                        hoveredNodeId={hoveredNodeId}
                        onHoverNode={setHoveredNodeId}
                        onSelectNode={handleSelectNode}
                        className="min-h-0 flex-1"
                      />
                    </div>
                  )}

                  {layout === "result" && (
                    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                      <div className="mx-auto max-w-5xl">
                        <ReturnPayloadView result={result} summary={summary} calls={calls} graph={graph} onDrill={push} />
                      </div>
                    </div>
                  )}

                  {(layout === "split" || layout === "diagram") && (
                    <div
                      className={cn(
                        "grid min-h-0 flex-1 overflow-hidden",
                        layout === "split" && code ? "grid-cols-[minmax(360px,46%)_minmax(0,54%)]" : "grid-cols-1",
                      )}
                    >
                      {layout === "split" && code && (
                        <div className="flex min-h-0 flex-col border-r border-border/50 p-3.5">
                          <CodemodeScriptView
                            code={code}
                            graph={graph}
                            hoveredNodeId={hoveredNodeId}
                            onHoverNode={setHoveredNodeId}
                            onSelectNode={handleSelectNode}
                            className="min-h-0 flex-1"
                          />
                        </div>
                      )}

                      <div className="flex min-h-0 flex-col overflow-hidden">
                        {/* Right pane sub-toolbar: Circuit | Calls | Timeline | Result + Zoom */}
                        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/20 px-4 py-2 font-mono text-[11px]">
                          <div className="inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-background/70 p-0.5">
                            {(
                              [
                                ["circuit", "circuit"],
                                ["calls", `calls${calls ? ` (${calls.length})` : ""}`],
                                ["timeline", "timeline"],
                                ["result", "return"],
                              ] as const
                            ).map(([k, lbl]) => (
                              <button
                                key={k}
                                type="button"
                                onClick={() => setRightTab(k)}
                                className={cn(
                                  "rounded px-2 py-0.5 transition-colors",
                                  rightTab === k ? "bg-foreground/12 font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                                )}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>

                          {rightTab === "circuit" && (
                            <span className="hidden text-[10px] text-muted-foreground xl:inline">
                              click a node to drill in, ctrl+scroll or pinch to zoom
                            </span>
                          )}
                        </div>

                        {rightTab === "circuit" && (
                          <DiagramCanvas
                            graph={graph}
                            calls={calls}
                            summary={summary}
                            hoveredNodeId={hoveredNodeId}
                            onHoverNode={setHoveredNodeId}
                            onSelectNode={handleSelectNode}
                            onSelectCall={handleSelectCall}
                            onSelectReturn={handleSelectReturn}
                            onUnpackRegion={handleUnpackRegion}
                          />
                        )}

                        {rightTab === "calls" && (
                          <div className="min-h-0 flex-1 overflow-auto p-4">
                            <SpaciousCallsTable calls={calls ?? []} summary={summary} graph={graph} onSelectCall={handleSelectCall} />
                          </div>
                        )}

                        {rightTab === "timeline" && (
                          <div className="min-h-0 flex-1 overflow-auto p-4">
                            <SpaciousTimeline calls={calls ?? []} summary={summary} onSelectCall={handleSelectCall} />
                          </div>
                        )}

                        {rightTab === "result" && (
                          <div className="min-h-0 flex-1 overflow-auto p-5">
                            <ReturnPayloadView result={result} summary={summary} calls={calls} graph={graph} onDrill={push} />
                          </div>
                        )}

                        {/* Quick Return Output footer strip when viewing circuit/calls/timeline */}
                        {rightTab !== "result" && (
                          <button
                            type="button"
                            onClick={handleSelectReturn}
                            className="cx-bg-accent-soft flex shrink-0 items-center justify-between gap-3 border-t border-border/50 px-4 py-2 text-left font-mono text-[11px] transition-[filter] hover:brightness-[0.97] dark:hover:brightness-125"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="cx-c-accent font-semibold">return</span>
                              {graph && graph.returnKeys.length > 0 && (
                                <span className="truncate text-muted-foreground">{`{ ${graph.returnKeys.join(", ")} }`}</span>
                              )}
                            </span>
                            {summary?.live ? (
                              <span className="cx-c-accent shrink-0 tabular-nums">running…</span>
                            ) : (
                              <span className="cx-metrics shrink-0 text-muted-foreground">
                                {!!summary?.inBytes && <span>{fmtBytes(summary.inBytes)}</span>}
                                {result?.isError ? <span className="cx-c-alert">error</span> : <span>inspect output →</span>}
                              </span>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Modal>
          )
        }

        if (layer.kind === "return") {
          const hasOverviewBelow = stack.some((s, i) => i < depth && s.kind === "overview")
          return (
            <Modal
              key={`return-${depth}`}
              wide
              fill
              title={
                <span className="cx-row">
                  <span className="cx-primary">return</span>
                  <span className="cx-secondary font-normal">script output</span>
                </span>
              }
              sub={overviewSub}
              icon={<Braces className="cx-c-accent size-4" />}
              back={onLayerBack}
              actions={
                !hasOverviewBelow ? (
                  <button
                    type="button"
                    onClick={openFullWorkspace}
                    className="mr-1 inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 font-mono text-[11px] text-foreground transition-colors hover:bg-muted"
                  >
                    <Columns2 className="size-3.5" />
                    Full script & circuit
                  </button>
                ) : undefined
              }
              onClose={onLayerClose}
              data-modal="codemode-return"
              className="log-circuit"
            >
              <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-5 pt-5 pb-12 max-sm:px-3.5">
                <ReturnPayloadView result={result} summary={summary} calls={calls} graph={graph} onDrill={push} />
                {code && (
                  <CodemodeScriptView
                    code={code}
                    graph={graph}
                    onSelectNode={handleSelectNode}
                    title="Full script"
                    className="max-h-[460px]"
                  />
                )}
              </div>
            </Modal>
          )
        }

        if (layer.kind === "subgraph") {
          const hasOverviewBelow = stack.some((s, i) => i < depth && s.kind === "overview")
          return (
            <Modal
              key={`subgraph-${depth}-${layer.nodeIds.join(",")}`}
              wide
              fill
              title={layer.title}
              sub={
                layer.subtitle ? (
                  <span className="cx-metrics flex-wrap">
                    {layer.subtitle.split(/,\s+/).map((part, i) => (
                      <span key={i}>{part}</span>
                    ))}
                  </span>
                ) : undefined
              }
              icon={<Workflow className="cx-c-ink size-4" />}
              back={onLayerBack}
              actions={
                !hasOverviewBelow ? (
                  <button
                    type="button"
                    onClick={openFullWorkspace}
                    className="mr-1 inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 font-mono text-[11px] text-foreground transition-colors hover:bg-muted"
                  >
                    <Columns2 className="size-3.5" />
                    {mobile ? "Full circuit" : "Full script & circuit"}
                  </button>
                ) : undefined
              }
              onClose={onLayerClose}
              data-modal="codemode-subgraph"
              className="log-circuit"
            >
              {graph ? (
                <CodemodeSubgraphView graph={graph} target={layer} summary={summary} onDrill={push} />
              ) : (
                <div className="mx-auto w-full max-w-5xl p-6">
                  <Skeleton className="h-48 rounded-lg bg-black/5 dark:bg-white/5" />
                </div>
              )}
            </Modal>
          )
        }

        // Node or Call drill-in modal
        const node = layer.kind === "node" ? nodeById.get(layer.nodeId) : nodeByCallId.get(layer.callId)
        const call = layer.kind === "call" ? callById.get(layer.callId) : node?.call
        const hasOverviewBelow = stack.some((s, i) => i < depth && s.kind === "overview")
        const nodeTitle = call ? (
          `${call.name}${node?.varName ? ` → ${node.varName}` : ""}`
        ) : node ? (
          node.varName && node.opLabel !== node.varName ? (
            <span className="cx-row">
              <span className="cx-primary">{node.varName}</span>
              <span className="cx-secondary font-normal">{node.opLabel}</span>
            </span>
          ) : (
            node.varName || node.opLabel
          )
        ) : (
          "Node"
        )
        const nodeSubParts: HeaderParts = {
          primary: (call ? typeTag(call) : node?.kind) || undefined,
          metrics: [
            node?.line ? `L${node.line}` : "",
            call?.durationMs !== undefined ? fmtMs(call.durationMs) : "",
            call?.outputBytes ? fmtBytes(call.outputBytes) : "",
          ].filter(Boolean),
        }
        const nodeEff = call ? (call.status === "error" ? "error" : inferEffect(call)) : undefined
        const nodeIconTone =
          nodeEff === "error" || nodeEff === "write" ? "cx-c-alert" : nodeEff === "model" ? "cx-c-accent" : "cx-c-ink"

        return (
          <Modal
            key={`node-${depth}-${layer.kind === "node" ? layer.nodeId : layer.callId}`}
            wide
            fill
            title={nodeTitle}
            sub={hasParts(nodeSubParts) ? <HeaderLine parts={nodeSubParts} /> : undefined}
            icon={<Braces className={cn(nodeIconTone, "size-4")} />}
            back={onLayerBack}
            actions={
              !hasOverviewBelow ? (
                <button
                  type="button"
                  onClick={openFullWorkspace}
                  className="mr-1 inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 font-mono text-[11px] text-foreground transition-colors hover:bg-muted"
                >
                  <Columns2 className="size-3.5" />
                  Full script & circuit
                </button>
              ) : undefined
            }
            onClose={onLayerClose}
            data-modal="codemode-node"
            className="log-circuit"
          >
            {payload === undefined ? (
              <div className="mx-auto w-full max-w-5xl p-6">
                <Skeleton className="h-48 rounded-lg bg-black/5 dark:bg-white/5" />
              </div>
            ) : (
              <CodemodeNodeInspector
                node={node}
                call={call}
                code={code}
                graph={graph}
                summary={summary}
                initialIter={layer.kind === "node" ? layer.iterIndex : undefined}
                onDrill={push}
              />
            )}
          </Modal>
        )
      })}
    </>
  )
}
