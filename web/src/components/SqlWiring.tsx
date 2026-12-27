// Nested relational-algebra wiring diagram for SQL inside Codemode's monoidal string diagram.
// Renders DuckDB EXPLAIN ANALYZE operator DAGs (or SQL AST fallbacks) flowing top-to-bottom:
// table/parquet scans (R) -> filter (σ) -> binary join (⋈) -> group/agg (γ) -> sort/limit (τ) -> project (π).
//
// Layout invariants (UI = f(props)):
// 1. Every child sits exactly one layer above its parent (Δlayer = 1), so edges never cross intermediate boxes or pills.
// 2. Exact bottom-up required width reqW guarantees every node has width >= MIN_LEAF_W (never crushed or overlapping).
// 3. When intrinsicW exceeds the available box width (e.g. a 9-leaf CTE query on a 390px phone), the outer frame stays
//    strictly inside the card while the inner DAG renders at full intrinsicW inside a native horizontal scroll strip.
// 4. Without a scroll strip (zoomable viewports, fitted mobile diagrams, any non-full LOD) the whole operator DAG is
//    scaled to fit inside the box, and below full LOD it keeps every operator and wire while dropping micro-text.
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { cn } from "cn"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { lodForScale, lodStrokeBoost, type CircuitLod } from "@/lib/circuit-subgraph"
import type { SqlOpKind, SqlPlan, SqlPlanNode } from "@/lib/sql-plan"

const LOD_RANK: Record<CircuitLod, number> = { schematic: 0, compact: 1, full: 2 }
const minLod = (a: CircuitLod, b: CircuitLod): CircuitLod => (LOD_RANK[a] <= LOD_RANK[b] ? a : b)

export type { SqlOpKind, SqlPlan, SqlPlanNode }

export const SQL_HEADER_H = 34
export const SQL_FOOTER_H = 12
const OP_H = 30
const LAYER_GAP = 18
const SIBLING_GAP = 8
const PAD_X = 10
const PAD_TOP = 6
const PAD_BOT = 8
const MIN_LEAF_W = 92
const MAX_NODE_W = 290

const fmtRows = (n?: number) => {
  if (n === undefined || n === null || Number.isNaN(n)) return ""
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

const fmtMs = (ms?: number) => {
  if (ms === undefined) return ""
  if (ms < 0.05) return "<0.1 ms"
  if (ms < 10) return `${ms.toFixed(1)} ms`
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

const fmtBytes = (b?: number) => {
  if (!b || b <= 0) return ""
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`
  return `${(b / (1024 * 1024)).toFixed(1)} MB`
}

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(1, n - 1))}…`)

const rowWireW = (rows?: number) => {
  if (rows === undefined || rows <= 0) return 1.15
  return Math.min(3.4, Math.max(1.15, 0.9 + Math.log10(rows + 1) * 0.48))
}

// Ink-first relational algebra: every operator kind is structural ink, differentiated by glyph (badge symbol),
// stroke weight, dash pattern and opacity rather than hue. Accent / alert are reserved for live state and hotspots.
type OpStyle = {
  fillOpacity: number
  strokeOpacity: number
  strokeW: number
  dash?: string
  badgeOpacity: number
}
const OP_STYLES: Record<SqlOpKind, OpStyle> = {
  scan: { fillOpacity: 0.035, strokeOpacity: 0.4, strokeW: 1, badgeOpacity: 0.1 },
  filter: { fillOpacity: 0.03, strokeOpacity: 0.5, strokeW: 1.05, dash: "3 2", badgeOpacity: 0.12 },
  join: { fillOpacity: 0.06, strokeOpacity: 0.62, strokeW: 1.35, badgeOpacity: 0.16 },
  agg: { fillOpacity: 0.05, strokeOpacity: 0.56, strokeW: 1.2, badgeOpacity: 0.14 },
  sort: { fillOpacity: 0.03, strokeOpacity: 0.45, strokeW: 1, dash: "1.5 2", badgeOpacity: 0.11 },
  limit: { fillOpacity: 0.03, strokeOpacity: 0.45, strokeW: 1, dash: "1.5 2", badgeOpacity: 0.11 },
  project: { fillOpacity: 0.025, strokeOpacity: 0.3, strokeW: 1, badgeOpacity: 0.09 },
  union: { fillOpacity: 0.04, strokeOpacity: 0.5, strokeW: 1.1, dash: "5 2", badgeOpacity: 0.13 },
  op: { fillOpacity: 0.025, strokeOpacity: 0.3, strokeW: 1, badgeOpacity: 0.09 },
}

// Greedy fit of separate annotation bits into an approximate monospace character budget (gap ~2 chars).
const fitBits = (bits: string[], budget: number): string[] => {
  const out: string[] = []
  let used = 0
  for (const b of bits) {
    const need = (out.length ? 2 : 0) + b.length
    if (used + need > budget) break
    out.push(b)
    used += need
  }
  if (!out.length && bits.length) return [cut(bits[0], Math.max(1, budget))]
  return out
}
const bitsLen = (bits: string[]) => bits.reduce((n, b, i) => n + b.length + (i ? 2 : 0), 0)

// Spatially separated SVG annotation bits (no inline separator glyphs): one <tspan> per bit, gap via dx.
function SpacedText({ bits, gap = 7, ...props }: { bits: string[]; gap?: number } & Omit<React.SVGAttributes<SVGTextElement>, "children">) {
  return (
    <text {...props}>
      {bits.map((b, i) => (
        <tspan key={i} dx={i ? gap : undefined}>
          {b}
        </tspan>
      ))}
    </text>
  )
}

type PlacedOp = {
  node: SqlPlanNode
  x: number
  y: number
  w: number
  h: number
  layer: number
}

type SqlEdge = {
  d: string
  strokeW: number
  label?: string
  lx: number
  ly: number
  centered?: boolean
}

function measurePlan(root: SqlPlanNode) {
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

// Selectivity / fanout ratio for filter or join operators relative to primary input rows.
function selectivityOf(n: SqlPlanNode): string {
  if (n.rows === undefined || !n.children.length) return ""
  if (n.op !== "filter" && n.op !== "join") return ""
  const inRows = Math.max(...n.children.map((c) => c.rows ?? 0))
  if (inRows <= 0) return ""
  const ratio = n.rows / inRows
  if (ratio >= 0.995 && ratio <= 1.005) return ""
  if (ratio < 0.001) return "<0.1%"
  if (ratio < 0.01) return `${(ratio * 100).toFixed(2)}%`
  if (ratio < 1) return `${Math.round(ratio * 100)}%`
  if (ratio >= 1.5) return `×${ratio.toFixed(1)}`
  return ""
}

export function sqlBodyHeight(plan: SqlPlan): number {
  const { maxDepth } = measurePlan(plan.root)
  const layers = maxDepth + 1
  return PAD_TOP + layers * OP_H + Math.max(0, layers - 1) * LAYER_GAP + PAD_BOT
}

export function sqlCompoundHeight(plan: SqlPlan): number {
  return SQL_HEADER_H + sqlBodyHeight(plan) + SQL_FOOTER_H
}

// Minimum non-overlapping width for the whole SQL compound box.
export function sqlIntrinsicWidth(plan: SqlPlan): number {
  const { minInnerW } = measurePlan(plan.root)
  return minInnerW + PAD_X * 2
}

export function sqlPreferredWidth(plan: SqlPlan, maxWidth: number): number {
  const intrinsic = sqlIntrinsicWidth(plan)
  const want = Math.max(320, Math.min(intrinsic, 960))
  return Math.min(maxWidth, want)
}

export function sqlNeedsScroll(plan: SqlPlan, boxW: number): boolean {
  return sqlIntrinsicWidth(plan) > boxW + 1
}

// Pure planar tree layout: every child sits at layer = parentLayer - 1 (Δlayer = 1) inside a disjoint
// horizontal sub-interval whose width is >= reqW(child). Guarantees zero box overlaps and zero wire-box crossings.
function layoutPlan(plan: SqlPlan, originX: number, originY: number, containerW: number) {
  const { maxDepth, maxMs, totalMs, minInnerW, reqW } = measurePlan(plan.root)
  const innerW = Math.max(minInnerW, containerW - PAD_X * 2)
  const startX = originX + PAD_X
  const startY = originY + PAD_TOP

  const placed: PlacedOp[] = []
  const byNode = new Map<SqlPlanNode, PlacedOp>()

  const place = (n: SqlPlanNode, slotL: number, slotR: number, layer: number) => {
    const slotW = slotR - slotL
    const y = startY + layer * (OP_H + LAYER_GAP)
    const desiredW =
      n.children.length > 1
        ? Math.min(MAX_NODE_W, Math.max(MIN_LEAF_W, slotW * 0.62))
        : Math.min(MAX_NODE_W, Math.max(MIN_LEAF_W, slotW))
    const w = Math.min(slotW, desiredW)
    const cx = (slotL + slotR) / 2
    const p: PlacedOp = { node: n, x: cx - w / 2, y, w, h: OP_H, layer }
    placed.push(p)
    byNode.set(n, p)

    if (n.children.length) {
      const totalGap = SIBLING_GAP * (n.children.length - 1)
      const avail = Math.max(0, slotW - totalGap)
      const sumReq = n.children.reduce((s, c) => s + (reqW.get(c) ?? MIN_LEAF_W), 0)
      const extra = Math.max(0, avail - sumReq)
      let curL = slotL
      n.children.forEach((c) => {
        const cr = reqW.get(c) ?? MIN_LEAF_W
        const cw = sumReq > 0 ? cr + extra * (cr / sumReq) : avail / n.children.length
        place(c, curL, curL + cw, Math.max(0, layer - 1))
        curL += cw + SIBLING_GAP
      })
    }
  }
  place(plan.root, startX, startX + innerW, maxDepth)

  const edges: SqlEdge[] = []
  for (const p of placed) {
    const kids = p.node.children
    kids.forEach((kid, idx) => {
      const kp = byNode.get(kid)
      if (!kp) return
      const x1 = kp.x + kp.w / 2
      const y1 = kp.y + kp.h
      const portFrac = kids.length === 1 ? 0.5 : (idx + 0.65) / (kids.length + 0.3)
      const x2 = p.x + p.w * portFrac
      const y2 = p.y
      const dy = Math.max(6, (y2 - y1) * 0.55)
      const d = `M${x1.toFixed(1)} ${y1.toFixed(1)}C${x1.toFixed(1)} ${(y1 + dy).toFixed(1)} ${x2.toFixed(1)} ${(y2 - dy).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`
      const rowLabel = fmtRows(kid.rows)
      edges.push({
        d,
        strokeW: rowWireW(kid.rows),
        label: rowLabel || undefined,
        lx: Math.abs(x1 - x2) < 1 ? x1 + 6 : (x1 + x2) / 2,
        ly: (y1 + y2) / 2,
        centered: Math.abs(x1 - x2) >= 1,
      })
    })
  }

  const rootPlaced = byNode.get(plan.root)
  return { placed, edges, maxMs, totalMs: totalMs || plan.totalMs || maxMs, rootPlaced, fullW: innerW + PAD_X * 2 }
}

function OpPopover({ node, plan, sharePct, sel, children }: { node: SqlPlanNode; plan: SqlPlan; sharePct?: number; sel?: string; children: React.ReactNode }) {
  const [copied, setCopied] = useState(false)
  const copySql = () => {
    navigator.clipboard?.writeText(plan.query).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }, () => {})
  }
  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="log-circuit w-80 max-w-[calc(100vw-2rem)] text-xs" align="start">
        <div className="flex items-center gap-1.5 pb-1">
          <span className="cx-bg-ink-soft cx-c-ink cx-radius-inner inline-flex size-5 items-center justify-center font-mono text-[11px] font-semibold">
            {node.sym}
          </span>
          <span className="font-mono font-semibold">{node.op}</span>
          <span className="rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">{plan.engine}</span>
          {sel && <span className="cx-bg-ink-soft cx-c-ink cx-radius-inner px-1 py-px font-mono text-[10px]">{sel}</span>}
          {sharePct !== undefined && sharePct >= 35 && (
            <span className="cx-bg-alert-soft cx-c-alert cx-radius-inner px-1 py-px font-mono text-[10px] font-medium">{sharePct}%</span>
          )}
          <span className="cx-metrics ml-auto text-[11px] text-muted-foreground">
            {node.rows !== undefined && <span>{fmtRows(node.rows)}r</span>}
            {fmtBytes(node.bytes) && <span>{fmtBytes(node.bytes)}</span>}
            {fmtMs(node.ms) && <span>{fmtMs(node.ms)}</span>}
          </span>
        </div>
        <div className="font-mono text-[11px] text-foreground break-words pb-1">{node.label}</div>
        {node.detail && (
          <pre className="max-h-36 overflow-auto rounded bg-muted/60 p-1.5 font-mono text-[10px] whitespace-pre-wrap break-all text-muted-foreground">
            {node.detail}
          </pre>
        )}
        <div className="mt-1.5 flex items-start justify-between gap-2">
          <pre className="max-h-28 flex-1 overflow-auto font-mono text-[10px] whitespace-pre-wrap break-all text-muted-foreground/80">
            {plan.query}
          </pre>
          <button
            type="button"
            onClick={copySql}
            className="shrink-0 rounded border border-border/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {copied ? "copied" : "copy"}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function SqlPlanNodes({
  plan,
  originX,
  originY,
  containerW,
  bodyH,
  lod = "full",
  strokeBoost = 1,
}: {
  plan: SqlPlan
  originX: number
  originY: number
  containerW: number
  bodyH: number
  lod?: CircuitLod
  strokeBoost?: number
}) {
  const sb = strokeBoost
  const full = lod === "full"
  const schematic = lod === "schematic"
  const clipPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "")
  const layout = useMemo(() => layoutPlan(plan, originX, originY, containerW), [plan, originX, originY, containerW])
  const outX = layout.rootPlaced ? layout.rootPlaced.x + layout.rootPlaced.w / 2 : originX + layout.fullW / 2
  const outY1 = layout.rootPlaced ? layout.rootPlaced.y + layout.rootPlaced.h : originY + bodyH

  return (
    <g>
      {/* Internal relational-algebra wires (Δlayer = 1, planar) */}
      <g fill="none" strokeLinecap="round">
        {layout.edges.map((e, i) => (
          <path key={i} d={e.d} className="cx-s-ink" strokeOpacity={full ? 0.45 : 0.6} strokeWidth={e.strokeW * sb} />
        ))}
      </g>
      {/* Inline row cardinality pills (guaranteed inside the box-free LAYER_GAP band) */}
      <g>
        {layout.edges.map((e, i) => {
          if (!full || !e.label) return null
          const pillW = Math.max(12, e.label.length * 5.1 + 6)
          if (e.centered) {
            return (
              <g key={i}>
                <rect
                  x={e.lx - pillW / 2}
                  y={e.ly - 5.5}
                  width={pillW}
                  height={11}
                  rx={3}
                  className="cx-f-surface cx-s-border cx-inner"
                  fillOpacity={0.95}
                  strokeWidth={0.75}
                />
                <text x={e.lx} y={e.ly + 2.8} textAnchor="middle" fill="currentColor" fillOpacity={0.78} fontSize={7.8} className="font-mono tabular-nums">
                  {e.label}
                </text>
              </g>
            )
          }
          return (
            <text key={i} x={e.lx} y={e.ly + 2.8} textAnchor="start" fill="currentColor" fillOpacity={0.65} fontSize={7.8} className="font-mono tabular-nums">
              {e.label}
            </text>
          )
        })}
      </g>

      {/* Output stub from root operator to bottom of body */}
      {layout.rootPlaced && (
        <line
          x1={outX}
          y1={outY1}
          x2={outX}
          y2={originY + bodyH}
          className="cx-s-ink"
          strokeOpacity={0.45}
          strokeWidth={rowWireW(layout.rootPlaced.node.rows) * sb}
        />
      )}

      <defs>
        {layout.placed.map((p) => (
          <clipPath key={p.node.id} id={`${clipPrefix}-${p.node.id}`}>
            <rect x={p.x + 1} y={p.y + 1} width={Math.max(1, p.w - 2)} height={Math.max(1, p.h - 2)} rx={4.5} />
          </clipPath>
        ))}
      </defs>
      {layout.placed.map((p) => {
        const st = OP_STYLES[p.node.op] ?? OP_STYLES.op
        const opFrac = p.node.ms !== undefined && layout.maxMs > 0 ? Math.min(1, p.node.ms / layout.maxMs) : 0
        const opBarW = opFrac > 0 ? Math.max(2.5, opFrac * Math.max(8, p.w - 10)) : 0
        const sharePct = p.node.ms !== undefined && layout.totalMs >= 1 ? Math.round((p.node.ms / layout.totalMs) * 100) : undefined
        const hot = sharePct !== undefined && sharePct >= 35
        const sel = selectivityOf(p.node)
        const maxChars = Math.max(4, Math.floor((p.w - 28) / 5.3))
        const subBits = [
          p.node.rows !== undefined ? `${fmtRows(p.node.rows)}r` : "",
          sel,
          p.node.op === "scan" && p.node.bytes ? fmtBytes(p.node.bytes) : "",
          p.node.ms !== undefined ? fmtMs(p.node.ms) : "",
        ].filter(Boolean)
        // Spatial annotation: cardinality / selectivity / bytes left, latency metric right-aligned at the edge.
        const msMetric = p.node.ms !== undefined ? fmtMs(p.node.ms) : ""
        const msFits = !!msMetric && msMetric.length + 6 <= maxChars
        const leftBits = fitBits(
          [
            p.node.rows !== undefined ? `${fmtRows(p.node.rows)}r` : "",
            sel,
            p.node.op === "scan" && p.node.bytes ? fmtBytes(p.node.bytes) : "",
            msFits ? "" : msMetric,
          ].filter(Boolean),
          msFits ? maxChars - msMetric.length - 2 : maxChars,
        )
        const tip = [
          `${p.node.sym} ${p.node.op}: ${p.node.label}`,
          ...subBits,
          hot ? `hotspot ${sharePct}%` : "",
        ].filter(Boolean).join("\n")
        return (
          <OpPopover key={p.node.id} node={p.node} plan={plan} sharePct={sharePct} sel={sel}>
            <g role="button" tabIndex={0} className="group cursor-pointer outline-none">
              <title>{tip}</title>
              <rect
                x={p.x}
                y={p.y}
                width={p.w}
                height={p.h}
                rx={5.5}
                className={cn("cx-chip transition-colors", hot ? "cx-s-alert" : "cx-s-ink", "cx-f-ink")}
                fillOpacity={st.fillOpacity}
                strokeOpacity={hot ? 0.8 : st.strokeOpacity}
                strokeDasharray={st.dash}
                strokeWidth={(hot ? Math.max(1.35, st.strokeW) : st.strokeW * 1.1) * sb}
              />
              <g clipPath={`url(#${clipPrefix}-${p.node.id})`}>
                {schematic ? (
                  <>
                    <rect x={p.x + 3} y={p.y + 3} width={p.h - 6} height={p.h - 6} rx={4} className="cx-f-ink cx-inner" fillOpacity={st.badgeOpacity} />
                    <text x={p.x + p.h / 2} y={p.y + p.h / 2 + 6} textAnchor="middle" fontSize={17} fontWeight={800} className="cx-f-ink font-mono">
                      {p.node.sym}
                    </text>
                  </>
                ) : (
                  <>
                    <rect x={p.x + 3.5} y={full ? p.y + 4.5 : p.y + 7} width={16} height={16} rx={3.5} className="cx-f-ink cx-inner" fillOpacity={st.badgeOpacity} />
                    <text x={p.x + 11.5} y={full ? p.y + 15.8 : p.y + 18.3} textAnchor="middle" fontSize={10.5} fontWeight={700} className="cx-f-ink font-mono">
                      {p.node.sym}
                    </text>
                    <text x={p.x + 23.5} y={full ? p.y + 13 : p.y + 18.5} fill="currentColor" fillOpacity={0.88} fontSize={full ? 8.8 : 10} fontWeight={full ? 500 : 600} className="font-mono">
                      {cut(p.node.label, full ? maxChars : Math.max(3, Math.floor((p.w - 28) / 6)))}
                    </text>
                  </>
                )}
                {full && leftBits.length > 0 && (
                  <SpacedText bits={leftBits} gap={6} x={p.x + 23.5} y={p.y + 23.2} fill="currentColor" fillOpacity={0.55} fontSize={7.8} className="font-mono tabular-nums" />
                )}
                {full && msFits && (
                  <text
                    x={p.x + p.w - 5}
                    y={p.y + 23.2}
                    textAnchor="end"
                    fill="currentColor"
                    fillOpacity={hot ? 0.9 : 0.55}
                    fontSize={7.8}
                    className={cn("font-mono tabular-nums", hot && "cx-f-alert")}
                  >
                    {msMetric}
                  </text>
                )}
                {opBarW > 0 && (
                  <rect
                    x={p.x + 5}
                    y={p.y + p.h - 3.5}
                    width={opBarW}
                    height={(hot ? 2.2 : 1.8) * Math.min(sb, 1.6)}
                    rx={0.9}
                    className={hot ? "cx-f-alert" : "cx-f-ink"}
                    fillOpacity={hot ? 0.85 : 0.45}
                  />
                )}
              </g>
            </g>
          </OpPopover>
        )
      })}
    </g>
  )
}

// Standalone native-scrollable body rendered as an HTML overlay inside wide SQL boxes so iOS Safari gets
// smooth touch pan with zero foreignObject quirks and every node keeps >= MIN_LEAF_W width.
export function SqlScrollBody({ plan, boxX, boxY, boxW }: { plan: SqlPlan; boxX: number; boxY: number; boxW: number }) {
  const fullW = sqlIntrinsicWidth(plan)
  const bodyH = sqlBodyHeight(plan)
  const viewW = Math.max(40, boxW - 4)
  const scroller = useRef<HTMLDivElement>(null)
  const [fade, setFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: true })

  // Compute the initial horizontal focus: center on the top-most operators so a narrow viewport
  // immediately opens onto dense operators (never empty void above lower CTE branches).
  const initialX = useMemo(() => {
    const l = layoutPlan(plan, 0, 0, fullW)
    const topNodes = l.placed.filter((p) => p.layer <= 1)
    if (!topNodes.length) return (fullW - viewW) / 2
    const minX = Math.min(...topNodes.map((p) => p.x))
    const maxX = Math.max(...topNodes.map((p) => p.x + p.w))
    const mid = (minX + maxX) / 2
    return Math.max(0, Math.min(fullW - viewW, Math.round(mid - viewW / 2)))
  }, [plan, fullW, viewW])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    el.scrollLeft = initialX
    const update = () => setFade({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 })
    update()
    el.addEventListener("scroll", update, { passive: true })
    return () => el.removeEventListener("scroll", update)
  }, [initialX])

  return (
    <div
      style={{
        position: "absolute",
        left: boxX + 2,
        top: boxY + SQL_HEADER_H + 1,
        width: viewW,
        height: bodyH + 2,
      }}
      className="log-circuit overflow-hidden"
    >
      <div
        ref={scroller}
        className="h-full w-full overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:thin]"
        data-sql-scroll
      >
        <svg width={fullW} height={bodyH} viewBox={`0 0 ${fullW} ${bodyH}`} className="block text-foreground" role="img" aria-label="Scrollable SQL operator DAG">
          <SqlPlanNodes plan={plan} originX={0} originY={0} containerW={fullW} bodyH={bodyH} />
        </svg>
      </div>
      {fade.left && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-0 w-5 bg-gradient-to-r from-background/85 to-transparent"
        />
      )}
      {fade.right && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 w-5 bg-gradient-to-l from-background/85 to-transparent"
        />
      )}
    </div>
  )
}

export function SqlCompoundBox({
  plan,
  x,
  y,
  w,
  h,
  title,
  meta,
  barFrac,
  bad,
  running,
  scrollOverlay,
  lod = "full",
  renderScale = 1,
  onHeaderPopover,
}: {
  plan: SqlPlan
  x: number
  y: number
  w: number
  h: number
  title: string
  meta: string
  barFrac: number
  bad?: boolean
  running?: boolean
  scrollOverlay?: boolean
  lod?: CircuitLod
  renderScale?: number
  onHeaderPopover: (node: React.ReactNode) => React.ReactNode
}) {
  // Below full LOD never hand off to a scroll strip: the whole real operator DAG is scaled to fit inside the box.
  const overlay = lod === "full" && !!scrollOverlay
  const sb = lodStrokeBoost(lod, renderScale)
  const full = lod === "full"
  const schematic = lod === "schematic"
  const innerW = Math.max(12, w - 16)
  const barW = barFrac > 0 ? Math.max(3, barFrac * innerW) : 0
  const bodyH = sqlBodyHeight(plan)
  const rootRows = plan.root.rows
  const outExt = plan.outPath?.split(".").pop()?.toLowerCase()
  const sig = plan.outPath
    ? `SQL → ${outExt || "file"}${rootRows !== undefined ? `[${fmtRows(rootRows)}]` : ""}`
    : rootRows !== undefined
      ? `SQL → Rows[${fmtRows(rootRows)}]`
      : "SQL → Rows"
  const scannedMeta = plan.bytesScanned ? `${fmtBytes(plan.bytesScanned)} scanned` : ""
  const outName = plan.outPath ? `→ ${plan.outPath.split("/").pop()}` : ""
  const scrollHint = overlay ? "↔ swipe" : ""
  // Spatial header annotation: caller meta left (primary), scanned / output / swipe metrics right-aligned.
  const metaBudget = Math.max(12, Math.floor((w - 20) / 5.2))
  const metaRight = fitBits([scannedMeta, outName, scrollHint].filter(Boolean), Math.floor(metaBudget * 0.6))
  const metaLeft = meta ? cut(meta, Math.max(4, metaBudget - bitsLen(metaRight) - 3)) : ""
  const engineBits = [plan.engine, plan.source === "profile" ? "live plan" : ""].filter(Boolean)
  const engineX = x + 20 + title.length * 6.8 + 6
  const sigW = sig.length * 5.6 + 14
  const engineBudget = Math.floor((x + w - sigW - engineX) / 5.2)
  const fullW = sqlIntrinsicWidth(plan)
  const fitK = !overlay && fullW > w - 4 ? (w - 4) / fullW : 1
  const bodyLod = fitK < 1 ? minLod(lod, lodForScale(renderScale * fitK)) : lod
  const bodyBoost = fitK < 1 ? Math.min(3, lodStrokeBoost(bodyLod, renderScale * fitK) / fitK) : sb
  const headTitleFont = schematic ? Math.min(SQL_HEADER_H * 0.56, 18) : full ? 11 : 12.5

  return (
    <g data-role="sql" data-lod={lod} className={cn(bad && "cx-c-alert", running && "animate-pulse")}>
      <rect
        x={x + 0.75}
        y={y + 0.75}
        width={w - 1.5}
        height={h - 1.5}
        rx={9}
        className={cn("cx-node", bad ? "cx-f-alert-soft" : "cx-f-ink-soft", running && !bad && "cx-s-accent")}
        stroke="currentColor"
        strokeOpacity={bad ? 0.8 : 0.42}
        strokeWidth={1.25 * sb}
        strokeDasharray={running ? `${4 * sb} ${3 * sb}` : undefined}
      />
      <rect
        x={x + 1.5}
        y={schematic ? y + 4 : y + 7}
        width={schematic ? 3.6 : 2.5}
        height={schematic ? SQL_HEADER_H - 6 : SQL_HEADER_H - 12}
        rx={1.25}
        className={bad ? "cx-f-alert" : running ? "cx-f-accent" : "cx-f-role"}
        fillOpacity={bad ? 1 : 0.8}
      />
      <line x1={x + 8} y1={y + SQL_HEADER_H} x2={x + w - 8} y2={y + SQL_HEADER_H} stroke="currentColor" strokeOpacity={0.12} strokeWidth={1} />

      {onHeaderPopover(
        <g role="button" tabIndex={0} className="cursor-pointer outline-none">
          <rect x={x + 4} y={y + 2} width={w - 8} height={SQL_HEADER_H - 3} rx={6} fill="transparent" />
          {full ? (
            <polygon
              points={`${x + 12},${y + 9} ${x + 15.5},${y + 12.5} ${x + 12},${y + 16} ${x + 8.5},${y + 12.5}`}
              className={cn("cx-f-none", bad ? "cx-s-alert" : running ? "cx-s-accent" : "cx-s-role")}
              strokeWidth={1.3}
            />
          ) : (
            <polygon
              points={`${x + 14},${y + SQL_HEADER_H / 2 - 6.5} ${x + 20.5},${y + SQL_HEADER_H / 2} ${x + 14},${y + SQL_HEADER_H / 2 + 6.5} ${x + 7.5},${y + SQL_HEADER_H / 2}`}
              className={cn("cx-f-none", bad ? "cx-s-alert" : running ? "cx-s-accent" : "cx-s-role")}
              strokeWidth={1.6 * sb}
            />
          )}
          <text
            x={full ? x + 20 : x + 26}
            y={full ? y + 15.5 : y + SQL_HEADER_H / 2 + headTitleFont * 0.36}
            fill="currentColor"
            fontSize={headTitleFont}
            fontWeight={schematic ? 800 : 600}
            className="font-mono"
          >
            {schematic ? "SQL" : full ? title : cut(title, Math.max(4, Math.floor((w - 40 - sig.length * 5.6) / (headTitleFont * 0.6))))}
          </text>
          {full && engineBudget >= 6 && (
            <SpacedText bits={fitBits(engineBits, engineBudget)} gap={6} x={engineX} y={y + 15} fill="currentColor" fillOpacity={0.48} fontSize={8.5} className="font-mono" />
          )}
          {!schematic && (
            <text x={x + w - 9} y={full ? y + 15 : y + SQL_HEADER_H / 2 + 3.2} textAnchor="end" fill="currentColor" fillOpacity={0.55} fontSize={9} className="font-mono">
              {sig}
            </text>
          )}
          {full && metaLeft && (
            <text x={x + 10} y={y + 28} fill="currentColor" fillOpacity={0.58} fontSize={8.6} className="font-mono tabular-nums">
              {metaLeft}
            </text>
          )}
          {full && metaRight.length > 0 && (
            <SpacedText bits={metaRight} gap={7} x={x + w - 9} y={y + 28} textAnchor="end" fill="currentColor" fillOpacity={0.5} fontSize={8.6} className="font-mono tabular-nums" />
          )}
        </g>,
      )}

      {/* Render inline inside SVG when it fits; otherwise Codemode overlays <SqlScrollBody> cleanly */}
      {!overlay &&
        (fitK < 1 ? (
          <g transform={`translate(${x + 2} ${y + SQL_HEADER_H + (bodyH * (1 - fitK)) / 2}) scale(${fitK})`}>
            <SqlPlanNodes plan={plan} originX={0} originY={0} containerW={fullW} bodyH={bodyH} lod={bodyLod} strokeBoost={bodyBoost} />
          </g>
        ) : (
          <SqlPlanNodes plan={plan} originX={x} originY={y + SQL_HEADER_H} containerW={w} bodyH={bodyH} lod={lod} strokeBoost={sb} />
        ))}

      {/* Outer globally-scaled latency bar flush along compound box bottom */}
      <rect x={x + 8} y={y + h - 6} width={innerW} height={2.8 * Math.min(sb, 1.6)} rx={1.4} fill="currentColor" fillOpacity={0.1} />
      {barW > 0 && (
        <rect
          x={x + 8}
          y={y + h - 6}
          width={barW}
          height={2.8 * Math.min(sb, 1.6)}
          rx={1.4}
          className={bad ? "cx-f-alert" : running ? "cx-f-accent" : "cx-f-ink"}
          fillOpacity={bad ? 1 : 0.7}
        />
      )}
    </g>
  )
}
