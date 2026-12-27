// Pure JS / join / gate / loop chip for Codemode circuit diagrams, with semantic level of detail.
// full: algebraic symbol badge, binding name, op tag, detail line. compact: drops the detail line and secondary op
// tag but keeps the symbol, a larger name, input pins, depth plates and loop progress. schematic: no micro-text; a
// full-height class accent bar, an enlarged symbol, a short label only when it can actually be read, crisp pins.
import { cn } from "cn"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { CircuitDepthPlates } from "@/components/CircuitDepthStack"
import { cut } from "@/components/CodemodeBox"
import { boundaryShape, TRAP_INSET, trapezoidPath } from "@/lib/circuit-geometry"
import { lodStrokeBoost, type CircuitLod } from "@/lib/circuit-subgraph"
import { multiplicityTag } from "@/lib/js-dataflow-runtime"
import type { DataflowNode } from "@/lib/js-dataflow"
import { renderedMultiplicity, type PlacedNode } from "@/lib/dataflow-layout"

// Ink-first grammar: deterministic pure / join / loop chips render in monochrome ink;
// gates (chow / branch / diff) take the alert role. All paint flows through circuit-styles.css.
const pureRole = (node: DataflowNode): "gate" | "loop" | "structure" => {
  if (node.kind === "gate" || node.opClass === "chow" || node.opClass === "branch" || node.opClass === "diff") {
    return "gate"
  }
  return node.kind === "loop" ? "loop" : "structure"
}

// ============================================================================
// Pure / Join / Gate / Loop Chip Component + Source Popover
// ============================================================================

function PureNodePopover({
  node,
  inputs,
  outputs,
  children,
}: {
  node: DataflowNode
  inputs: string[]
  outputs: string[]
  children: React.ReactNode
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="log-circuit w-80 max-w-[calc(100vw-2rem)] text-xs" align="start">
        <div className="flex items-center gap-1.5 pb-1">
          <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-muted px-1 font-mono text-[11px] font-semibold">
            {node.sym}
          </span>
          <span className="font-mono font-semibold">{node.varName || node.opLabel}</span>
          <span className="rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">{node.opLabel}</span>
          <span className="ml-auto flex items-center gap-2 font-mono text-[10px] tabular-nums text-muted-foreground">
            <span>L{node.line}</span>
            <span>0 ms</span>
          </span>
        </div>
        {(inputs.length > 0 || outputs.length > 0) && (
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5 border-b border-border/50 pb-1.5 font-mono text-[10px] text-muted-foreground">
            {inputs.length > 0 && <span>in: <span className="text-foreground">{inputs.join(", ")}</span></span>}
            {outputs.length > 0 && <span>→ <span className="text-foreground">{outputs.join(", ")}</span></span>}
          </div>
        )}
        <pre className="max-h-44 overflow-auto rounded bg-muted/60 p-1.5 font-mono text-[10.5px] whitespace-pre-wrap break-all text-foreground/85">
          {node.source}
        </pre>
      </PopoverContent>
    </Popover>
  )
}

export function PureChip({
  placed,
  inputs,
  outputs,
  dimmed,
  highlighted,
  live,
  enclosedInDeck,
  suppressTitle,
  lod = "full",
  renderScale = 1,
  onHover,
  onSelect,
}: {
  placed: PlacedNode
  inputs: string[]
  outputs: string[]
  dimmed: boolean
  highlighted: boolean
  live?: boolean
  enclosedInDeck?: boolean
  suppressTitle?: boolean
  lod?: CircuitLod
  renderScale?: number
  onHover: (over: boolean, el?: SVGGElement | null) => void
  onSelect?: (node: DataflowNode, iterIndex?: number) => void
}) {
  const { node, inPorts } = placed
  // Front box: the lane tray (padB) under a parallel / sparse chip is drawn by CircuitDepthPlates
  const bx = placed.x
  const y = placed.y + placed.padT
  const bw = placed.w - placed.padR
  const h = placed.h - placed.padT - placed.padB
  // scatter widens (narrow top), gather narrows (narrow bottom): content sits inside the trapezoid's narrow side
  const shape = boundaryShape(node.opClass)
  const inset = shape ? Math.min(TRAP_INSET, bw * 0.2) : 0
  const x = bx + inset
  const w = bw - 2 * inset
  const role = pureRole(node)
  const isGate = node.kind === "gate"
  const isJoin = node.kind === "join"
  const isLoop = node.kind === "loop"
  const lp = node.loopProgress
  const loopActive = isLoop && (!!live || (lp?.running ?? 0) > 0)
  const standaloneDepth = isLoop && !enclosedInDeck && placed.padT > 0 ? (node.stackDepth ?? 0) : 0
  const title = node.varName || node.opLabel
  const sb = lodStrokeBoost(lod, renderScale)
  const full = lod === "full"
  const schematic = lod === "schematic"
  const loopTag = lp
    ? lp.running > 0
      ? `${lp.done}/${lp.total}`
      : lp.ratePerSec
        ? `×${lp.total} ${lp.ratePerSec}/s`
        : `×${lp.total}`
    : ""
  const m = renderedMultiplicity(node)
  const widthTag = m?.kind === "parallel-1d" || m?.kind === "sparse" ? multiplicityTag(m) : ""
  const rightTag = full ? loopTag || widthTag || (node.varName ? node.opLabel : "") : ""
  const badgeW = Math.max(17, node.sym.length * 6.0 + 7)
  const rightBudget = Math.max(6, Math.min(18, Math.floor((w - badgeW - title.length * 5.8 - 14) / 4.7)))
  const shortRight = rightTag ? cut(rightTag, rightBudget) : ""
  const rightW = shortRight ? shortRight.length * 4.7 + 6 : 0
  const titleFont = full ? 10.2 : 11.6
  const titleBudget = Math.max(6, Math.floor((w - badgeW - rightW - 12) / (titleFont * 0.56)))
  const detBudget = Math.max(8, Math.floor((w - 14) / 5.2))
  const tip = [title, node.opLabel, node.detail, `L${node.line}`].filter(Boolean).join(" — ")

  // Schematic: enlarged symbol + short label only when it renders at a legible size on screen
  const symFont = Math.min(h - 10, node.sym.length > 2 ? 14 : 20)
  const symW = Math.max(symFont * 0.75 * Math.max(1, node.sym.length), symFont) + 10
  const labelFont = Math.min(h * 0.46, 15)
  const labelBudget = Math.floor((w - symW - 10) / (labelFont * 0.6))
  const showSchematicLabel = labelFont * renderScale >= 6 && labelBudget >= 3

  const progressBar = isLoop && lp && lp.total > 0 && (
    <g>
      <rect x={x + 5} y={y + h - 4.2} width={Math.max(8, w - 10)} height={2.5 * Math.min(sb, 1.6)} rx={1.25} className="cx-f-ink" fillOpacity={0.1} />
      <rect
        x={x + 5}
        y={y + h - 4.2}
        width={Math.max(4, (w - 10) * Math.min(1, lp.done / Math.max(1, lp.total)))}
        height={2.5 * Math.min(sb, 1.6)}
        rx={1.25}
        className={cn(lp.err > 0 ? "cx-f-alert" : "cx-f-accent", loopActive && "cm-stream-bar")}
        style={{ transition: "width 220ms ease" }}
      />
    </g>
  )

  const chipEl = (
    <g
      role="button"
      tabIndex={0}
      aria-label={tip}
      data-node-id={node.id}
      data-role={role}
      style={{ opacity: dimmed ? 0.28 : 1, transition: "opacity 140ms ease" }}
      onMouseEnter={(e) => onHover(true, e.currentTarget)}
      onMouseLeave={() => onHover(false)}
      onClick={
        onSelect
          ? (e) => {
              e.stopPropagation()
              onSelect(node)
            }
          : undefined
      }
      onKeyDown={
        onSelect
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                onSelect(node)
              }
            }
          : undefined
      }
      className="group cursor-pointer outline-none"
    >
      {!suppressTitle && <title>{tip}</title>}
      {standaloneDepth >= 2 && (
        <CircuitDepthPlates
          x={x}
          y={y}
          w={w}
          h={h}
          rx={5}
          count={standaloneDepth}
          variant="loop"
          mode="sequential"
          doneCount={lp?.done}
          running={loopActive}
          highlighted={highlighted}
          onSelectIteration={onSelect ? (k) => onSelect(node, k) : undefined}
        />
      )}
      {standaloneDepth >= 2 && <rect x={x + 0.75} y={y + 0.75} width={w - 1.5} height={h - 1.5} rx={5} className="cx-f-surface" />}
      {shape ? (
        <path
          d={trapezoidPath(shape, bx + 0.75, y + 0.75, bw - 1.5, h - 1.5, inset)}
          data-shape={shape === "widen" ? "scatter" : "gather"}
          strokeLinejoin="round"
          className={cn("cx-trap", highlighted ? "cx-s-accent" : "cx-s-role", "transition-colors cx-hover-soft")}
          strokeOpacity={highlighted ? 1 : 0.7}
          strokeWidth={(highlighted ? 1.85 : 1.3) * sb}
        />
      ) : (
        <rect
          x={x + 0.75}
          y={y + 0.75}
          width={w - 1.5}
          height={h - 1.5}
          rx={isGate ? 9 : isJoin ? 6 : 5}
          className={cn(
            role === "gate" ? "cx-f-alert-soft" : "cx-f-ink-soft",
            highlighted ? "cx-s-accent" : "cx-s-role",
            node.kind === "loop" && (live || highlighted) && "cm-loop-flow",
            "transition-colors cx-hover-soft",
          )}
          strokeOpacity={highlighted ? 1 : isJoin || isGate ? 0.65 : 0.32}
          strokeWidth={(highlighted ? 1.85 : isJoin || isGate ? 1.3 : 1.0) * sb}
          strokeDasharray={node.kind === "loop" ? `${4 * sb} ${2.5 * sb}` : undefined}
        />
      )}
      {/* Distinct top input port pins on multi-input join / diff / gate nodes */}
      {(isJoin || isGate) &&
        inPorts.length >= 2 &&
        inPorts.map((pt, i) => (
          <circle
            key={i}
            cx={pt.x}
            cy={y + 0.75}
            r={2.2 * Math.min(sb, 1.8)}
            className="cx-f-surface cx-s-role"
            strokeOpacity={0.8}
            strokeWidth={1.1 * sb}
          />
        ))}
      {schematic ? (
        <>
          {/* Full-height role bar + enlarged algebraic symbol */}
          <rect x={x + 1.5} y={y + 3} width={3.2} height={h - 6} rx={1.6} className="cx-f-role" fillOpacity={0.78} />
          <text
            x={x + 5 + symW / 2}
            y={y + h / 2 + symFont * 0.36}
            textAnchor="middle"
            fontSize={symFont}
            fontWeight={800}
            className="font-mono cx-f-role"
          >
            {node.sym}
          </text>
          {showSchematicLabel && (
            <text x={x + 5 + symW + 2} y={y + h / 2 + labelFont * 0.36} fontSize={labelFont} fontWeight={700} className="font-mono cx-f-ink">
              {cut(title, labelBudget)}
            </text>
          )}
        </>
      ) : (
        <>
          {/* Left algebraic symbol badge */}
          <rect x={x + 4.5} y={full ? y + 4.5 : y + h / 2 - 8.5} width={badgeW} height={full ? 14.5 : 17} rx={3.5} className="cx-f-role" fillOpacity={0.14} />
          <text
            x={x + 4.5 + badgeW / 2}
            y={full ? y + 14.5 : y + h / 2 + 4}
            textAnchor="middle"
            fontSize={node.sym.length > 2 ? 8.2 : full ? 9.8 : 11.5}
            fontWeight={700}
            className="font-mono cx-f-role"
          >
            {node.sym}
          </text>
          {/* Variable name */}
          <text x={x + 8.5 + badgeW} y={full ? y + 14.5 : y + h / 2 + 4} fontSize={titleFont} fontWeight={600} className="font-mono cx-f-ink">
            {cut(title, titleBudget)}
          </text>
        </>
      )}
      {/* Right op chain tag (or live loop iteration progress) */}
      {shortRight && (
        <text
          x={x + w - 6}
          y={y + 14}
          textAnchor="end"
          fillOpacity={loopTag ? 0.9 : 0.62}
          fontSize={8.2}
          fontWeight={loopTag ? 600 : 400}
          className={cn("font-mono tabular-nums", loopActive ? "cx-f-accent" : "cx-f-muted")}
        >
          {shortRight}
        </text>
      )}
      {/* Bottom detail line (regex pattern, set-diff expression, slice range, predicate) */}
      {full && (
        <text x={x + 6} y={y + h - (lp ? 8.5 : 6.5)} fillOpacity={0.78} fontSize={8.8} className="font-mono cx-f-muted">
          {cut(node.detail || "—", detBudget)}
        </text>
      )}
      {/* Living loop progress bar + animated loopback feedback arc */}
      {progressBar}
      {isLoop && !enclosedInDeck && (loopActive || highlighted || (lp && lp.total > 1)) && (
        <path
          d={`M${x + w - 1} ${y + h - 8} C${x + w + 10} ${y + h - 8} ${x + w + 10} ${y + 8} ${x + w - 1} ${y + 8}`}
          fill="none"
          strokeWidth={(loopActive || highlighted ? 1.55 : 1.15) * sb}
          strokeDasharray={`${3.5 * sb} ${3 * sb}`}
          strokeOpacity={loopActive || highlighted ? 0.9 : 0.55}
          className={cn(
            loopActive || highlighted ? "cx-s-accent cm-loop-flow" : "cx-s-ink",
          )}
        />
      )}
    </g>
  )

  return onSelect ? chipEl : <PureNodePopover node={node} inputs={inputs} outputs={outputs}>{chipEl}</PureNodePopover>
}
