// Interactive circuit panes for CodemodeModal: the whole-script circuit and unpacked sub-circuit layers.
// Both render inside a zero-scroll CircuitViewport (fit at 1x, pinch into full detail). Bird's-eye taps on a loop deck
// or a dense cluster unpack that region into the next stacked layer; clear taps drill into a node.
import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { AstDataflowDiagram } from "@/components/AstDataflowDiagram"
import { CircuitViewport } from "@/components/CircuitViewport"
import type { CodemodeSummary } from "@/components/CodemodeBox"
import type { CodemodeInspectTarget } from "@/components/CodemodeNodeInspector"
import { layoutCircuit } from "@/lib/dataflow-layout"
import type { DataflowNode, JsDataflowGraph } from "@/lib/js-dataflow"
import {
  TOUCH_PICK_BELOW,
  extractSubgraph,
  partitionCircuitRegions,
  pickTouchTarget,
  subgraphTargetOf,
  type BoundaryPort,
  type CircuitRegion,
} from "@/lib/circuit-subgraph"
import { cn } from "@/lib/utils"

type SubgraphTarget = Extract<CodemodeInspectTarget, { kind: "subgraph" }>

function useElementWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setWidth(Math.floor(el.clientWidth))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

export function CircuitPane({
  graph,
  summary,
  hoveredNodeId,
  onHoverNode,
  onSelectNode,
  onSelectReturn,
  onUnpackRegion,
  terminalLabels,
  className,
}: {
  graph: JsDataflowGraph
  summary?: CodemodeSummary
  hoveredNodeId?: string | null
  onHoverNode?: (id: string | null) => void
  onSelectNode: (node: DataflowNode, iterIndex?: number) => void
  onSelectReturn?: () => void
  onUnpackRegion: (region: CircuitRegion) => void
  terminalLabels?: { top?: string; bottom?: string }
  className?: string
}) {
  const [hostRef, width] = useElementWidth()
  const layout = useMemo(
    () => (width > 0 ? layoutCircuit(graph, Math.max(320, width - 24), summary, true) : undefined),
    [graph, width, summary],
  )
  const regions = useMemo(() => (layout ? partitionCircuitRegions(graph, layout) : []), [graph, layout])
  const axisSpan = Math.max(1000, summary?.wallMs ?? 1000)

  // Readable scale: native per-element clicks are precise. Bird's-eye: resolve the tap by region / nearest node.
  const onTapContent = (x: number, y: number, effScale: number) => {
    if (!layout || effScale >= TOUCH_PICK_BELOW) return false
    const pick = pickTouchTarget(x, y, effScale, graph, layout, regions)
    if (!pick) return false
    if (pick.kind === "region") onUnpackRegion(pick.region)
    else onSelectNode(pick.node)
    return true
  }

  return (
    <div ref={hostRef} className={cn("relative flex min-h-0 flex-1 flex-col", className)}>
      {layout && (
        <CircuitViewport
          contentW={layout.wd}
          contentH={layout.height}
          regions={regions}
          onUnpackRegion={onUnpackRegion}
          onTapContent={onTapContent}
        >
          {({ lod, renderScale }) => (
            <AstDataflowDiagram
              graph={graph}
              summary={summary}
              width={layout.wd}
              axisSpan={axisSpan}
              spacious
              layout={layout}
              lod={lod}
              renderScale={renderScale}
              terminalLabels={terminalLabels}
              externalHoveredId={hoveredNodeId}
              onHoverNode={onHoverNode}
              onSelectNode={onSelectNode}
              onSelectReturn={onSelectReturn}
              onUnpackRegion={onUnpackRegion}
            />
          )}
        </CircuitViewport>
      )}
    </div>
  )
}

const CHIP_LIMIT = 4

function BoundaryChips({
  label,
  ports,
  onPick,
}: {
  label: string
  ports: BoundaryPort[]
  onPick: (port: BoundaryPort) => void
}) {
  const [open, setOpen] = useState(false)
  if (!ports.length) return null
  const shown = open ? ports : ports.slice(0, CHIP_LIMIT)
  const hidden = ports.length - shown.length
  return (
    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
      <span className="w-7 shrink-0 text-[10px] uppercase tracking-wider text-muted-foreground/70">{label}</span>
      {shown.map((p) => (
        <button
          key={p.nodeId}
          type="button"
          onClick={() => onPick(p)}
          title={p.edgeLabels.join(", ")}
          className={cn(
            "inline-flex max-w-[16rem] items-center gap-1.5 rounded-md border px-2 py-1 transition-colors",
            p.kind === "return"
              ? "border-emerald-500/45 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
              : "border-border/70 bg-muted/40 text-foreground hover:border-cyan-500/55 hover:bg-muted/80",
          )}
        >
          {p.kind === "node" && <span className="text-muted-foreground">{p.sym}</span>}
          <span className="truncate font-medium">{p.kind === "return" ? p.edgeLabels.join(", ") || "return" : p.name}</span>
          {p.kind === "node" && p.line ? <span className="shrink-0 text-[10px] text-muted-foreground/75">L{p.line}</span> : null}
        </button>
      ))}
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:text-foreground"
        >
          +{hidden}
        </button>
      )}
    </div>
  )
}

/** One unpacked sub-circuit layer: boundary chips (drill upstream / downstream) around its own zero-scroll circuit. */
export function CodemodeSubgraphView({
  graph,
  target,
  summary,
  onDrill,
}: {
  graph: JsDataflowGraph
  target: SubgraphTarget
  summary?: CodemodeSummary
  onDrill: (target: CodemodeInspectTarget) => void
}) {
  const [hovered, setHovered] = useState<string | null>(null)
  const sub = useMemo(() => extractSubgraph(graph, target.nodeIds, { title: target.title }), [graph, target.nodeIds, target.title])
  const pickPort = (p: BoundaryPort) => onDrill(p.kind === "return" ? { kind: "return" } : { kind: "node", nodeId: p.nodeId })
  const names = (ports: BoundaryPort[]) =>
    ports.length === 0 ? undefined : ports.length === 1 ? ports[0].name : `${ports[0].name} +${ports.length - 1}`

  if (!sub.graph.nodes.length) {
    return <div className="py-12 text-center font-mono text-xs text-muted-foreground">This sub-circuit is no longer in the script.</div>
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/40 px-3 py-2">
        <BoundaryChips label="in" ports={sub.boundaryInputs} onPick={pickPort} />
        <BoundaryChips label="out" ports={sub.boundaryOutputs} onPick={pickPort} />
        {!sub.boundaryInputs.length && !sub.boundaryOutputs.length && (
          <span className="font-mono text-[10.5px] text-muted-foreground/70">self-contained sub-circuit</span>
        )}
      </div>
      <CircuitPane
        graph={sub.graph}
        summary={summary ? { ...summary, inBytes: 0, outBytes: 0 } : undefined}
        hoveredNodeId={hovered}
        onHoverNode={setHovered}
        onSelectNode={(n, iterIndex) => onDrill({ kind: "node", nodeId: n.id, iterIndex })}
        onSelectReturn={sub.boundaryOutputs.some((p) => p.kind === "return") ? () => onDrill({ kind: "return" }) : undefined}
        onUnpackRegion={(r) => onDrill(subgraphTargetOf(r))}
        terminalLabels={{
          top: names(sub.boundaryInputs) ? `in · ${names(sub.boundaryInputs)}` : "entry",
          bottom: names(sub.boundaryOutputs) ? `out · ${names(sub.boundaryOutputs)}` : "exit",
        }}
      />
    </div>
  )
}
