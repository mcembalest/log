// A codemode step: (1) unified Tufte header with out-of-context vs. returned byte compression hairline and
// persistent [code] / [diagram] toggles (both on by default), (2) side-by-side layout on wide
// containers (@container >= 640px: syntax-highlighted script on the left, enriched monoidal ASIC dataflow wiring
// diagram on the right; stacked on narrow viewports), sharing one globally consistent linear ms scale across
// mounted messages.
import { lazy, Suspense, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { Check, ChevronRight, Copy, Maximize2 } from "lucide-react"
import { cn } from "cn"
import { useFold } from "@/lib/fold"
import { useView } from "@/lib/view"
import { Skeleton } from "@/components/ui/skeleton"
import { SqlScrollBody, sqlCompoundHeight, sqlNeedsScroll, sqlPreferredWidth } from "@/components/SqlWiring"
import { collapseSys1Calls, sys1CompoundHeight, sys1PreferredWidth } from "@/components/Sys1Wiring"
import {
  BOX_H, CallPopover, MorphismBox, Terminal, computeStepSpend, cut, fmtBytes, fmtMs, fmtTokens, fmtUsd,
  inferEffect, parseShowHint, targetOf, toolCache, typeTag, wireWidth,
  type CodemodeCall, type CodemodeSummary, type EffectClass, type ToolPayload,
} from "@/components/CodemodeBox"
import { AstDataflowDiagram } from "@/components/AstDataflowDiagram"
import type { CodemodeInspectTarget } from "@/components/CodemodeNodeInspector"
import { buildJsDataflow, type DataflowNode, type JsDataflowGraph } from "@/lib/js-dataflow"
import { lodForScale, subgraphTargetOf, type CircuitRegion } from "@/lib/circuit-subgraph"
import { useMobile } from "@/lib/mobile"

const CodemodeModal = lazy(() => import("@/components/CodemodeModal").then((m) => ({ default: m.CodemodeModal })))

export type { CodemodeCall, CodemodeSummary, EffectClass }

let hljsPromise: Promise<typeof import("highlight.js/lib/common").default> | undefined

export function Script({ id, code, defaultOpen = false }: { id: string; code: string; defaultOpen?: boolean }) {
  const [stored, setStored] = useFold(id)
  const open = defaultOpen ? !stored : stored
  const toggle = () => setStored(!stored)
  const [html, setHtml] = useState<string>()
  const lines = code.replace(/\n$/, "").split("\n")

  useEffect(() => {
    if (!open) return
    let live = true
    setHtml(undefined)
    ;(hljsPromise ??= import("highlight.js/lib/common").then((m) => m.default)).then((hljs) => {
      if (live) setHtml(hljs.highlight(code, { language: "javascript", ignoreIllegals: true }).value)
    })
    return () => {
      live = false
    }
  }, [code, open])

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        data-fold={id}
        data-use="Toggle script"
        className="inline-flex w-fit items-center gap-1 py-0.5 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground max-sm:min-h-8"
      >
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
        <span>script · {lines.length} {lines.length === 1 ? "line" : "lines"}</span>
      </button>
      {open && (
        <div className="max-h-72 overflow-auto rounded-md bg-black/5 dark:bg-white/5">
          {html !== undefined ? (
            <pre className="hljs p-2.5 font-mono text-[11px] leading-relaxed" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <pre className="p-2.5 font-mono text-[11px] leading-relaxed">{code}</pre>
          )}
        </div>
      )}
    </div>
  )
}

function ScriptPane({ code, split }: { code: string; split: boolean }) {
  const [html, setHtml] = useState<string>()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let live = true
    setHtml(undefined)
    ;(hljsPromise ??= import("highlight.js/lib/common").then((m) => m.default)).then((hljs) => {
      if (live) setHtml(hljs.highlight(code, { language: "javascript", ignoreIllegals: true }).value)
    })
    return () => {
      live = false
    }
  }, [code])

  const onCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
  }

  return (
    <div className="min-w-0">
      <div className="group/code relative overflow-hidden rounded-md border border-border/45 bg-black/[0.035] dark:bg-white/[0.04]">
        <button
          type="button"
          onClick={onCopy}
          aria-label="Copy script"
          title="Copy script"
          className="absolute top-1.5 right-1.5 z-10 inline-flex size-6 items-center justify-center rounded border border-border/50 bg-background/85 text-muted-foreground opacity-0 backdrop-blur-xs transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/code:opacity-100 max-sm:opacity-70"
        >
          {copied ? <Check className="size-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="size-3" />}
        </button>
        <div className={cn("overflow-auto", split ? "max-h-[380px] max-sm:max-h-56" : "max-h-[460px] max-sm:max-h-72")}>
          {html !== undefined ? (
            <pre className="hljs p-2.5 pr-8 font-mono text-[11px] leading-[1.55]" dangerouslySetInnerHTML={{ __html: html }} />
          ) : (
            <pre className="p-2.5 pr-8 font-mono text-[11px] leading-[1.55]">{code}</pre>
          )}
        </div>
      </div>
    </div>
  )
}

// Globally consistent linear time scale shared across all mounted codemode strips:
// every latency bar in every message uses the same pixels-per-millisecond, snapped up to clean Tufte ticks.
const FLOOR_MS = 1000
const NICE_MS = [1000, 2000, 5000, 10000, 15000, 20000, 30000, 45000, 60000, 90000, 120000, 180000, 300000, 600000]
const niceCeil = (ms: number) => NICE_MS.find((t) => t >= ms) ?? Math.ceil(ms / 60_000) * 60_000

const stripSpans = new Map<string, number>()
const spanListeners = new Set<() => void>()
let globalScaleMs = FLOOR_MS
const recomputeScale = () => {
  let max = FLOOR_MS
  for (const v of stripSpans.values()) if (v > max) max = v
  const next = niceCeil(max)
  if (next !== globalScaleMs) {
    globalScaleMs = next
    for (const l of spanListeners) l()
  }
}
const subscribeScale = (l: () => void) => {
  spanListeners.add(l)
  return () => spanListeners.delete(l)
}
function useGlobalSpan(key: string, localSpan?: number) {
  useEffect(() => {
    if (localSpan !== undefined && localSpan > 0) stripSpans.set(key, localSpan)
    else stripSpans.delete(key)
    recomputeScale()
    return () => {
      stripSpans.delete(key)
      recomputeScale()
    }
  }, [key, localSpan])
  return useSyncExternalStore(subscribeScale, () => globalScaleMs)
}

// Hairline context-compression strip: how much data stayed out of context vs. crossed into the model.
function CompressionStrip({
  summary,
  callCount,
  axisSpan,
  calls,
  dataflow,
  controls,
}: {
  summary?: CodemodeSummary
  callCount: number
  axisSpan?: number
  calls?: CodemodeCall[]
  dataflow?: JsDataflowGraph
  controls?: ReactNode
}) {
  if (!summary && !controls) return null
  const outBytes = summary?.outBytes ?? 0
  const inBytes = summary?.inBytes ?? 0
  const outTokens = summary?.outTokens ?? 0
  const inTokens = summary?.inTokens ?? 0
  const wallMs = summary?.wallMs
  const reads = summary?.reads
  const writes = summary?.writes
  const models = summary?.models
  const errors = summary?.errors
  const live = summary?.live
  const total = outBytes + inBytes
  const inFrac = total > 0 && inBytes > 0 ? Math.max(0.03, Math.min(0.95, inBytes / total)) : 0
  const spend = computeStepSpend(summary, calls)
  const sqlCalls = calls?.filter((c) => c.sqlPlan) ?? []
  const sqlScan = sqlCalls.reduce((s, c) => s + (c.sqlPlan?.bytesScanned ?? 0), 0)
  const sys1Count = calls?.reduce((s, c) => s + (c.sys1Fanout ? c.sys1Fanout.count : c.sys1 ? 1 : 0), 0) ?? 0
  const sys2Count = calls?.filter((c) => c.sys2 || /llm_query|complete/i.test(c.name)).length ?? 0
  const eff = [reads && `${reads}r`, writes && `${writes}w`, models && `${models}m`].filter(Boolean).join(" ")
  const bits = summary
    ? [`${callCount} ${callCount === 1 ? "call" : "calls"}`, wallMs !== undefined && fmtMs(wallMs), eff, errors && `${errors} err`].filter(Boolean)
    : []

  return (
    <div className="flex flex-col gap-1 pb-0.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] tabular-nums">
        <span className="font-mono text-muted-foreground">
          {bits.length ? bits.join(" · ") : <span className="animate-pulse">starting script…</span>}
          {dataflow?.rich && dataflow.pureNodeCount > 0 && (
            <span className="ml-1.5 text-foreground/75">· {dataflow.pureNodeCount} ops</span>
          )}
          {sqlCalls.length > 0 && <span className="ml-1.5 text-cyan-700 dark:text-cyan-400">· {sqlCalls.length} SQL{sqlScan > 0 ? ` (${fmtBytes(sqlScan)})` : ""}</span>}
          {sys1Count > 0 && <span className="ml-1.5 text-emerald-700 dark:text-emerald-400">· Sys1 ×{sys1Count}</span>}
          {sys2Count > 0 && <span className="ml-1.5 text-emerald-700 dark:text-emerald-400">· Sys2 ×{sys2Count}</span>}
          {live && <span className="ml-1.5 text-emerald-600 dark:text-emerald-400">live</span>}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {summary && (
            <span className="flex flex-wrap items-center gap-x-2 font-mono text-muted-foreground">
              {!live && (outTokens > 0 || outBytes > 0 || inBytes > 0) ? (
                <span title={outBytes > 0 ? `${fmtBytes(outBytes)} handled in code → ${fmtBytes(inBytes)} returned to root` : `${fmtBytes(inBytes)} returned to root`}>
                  {outTokens > 0 ? (
                    <><span>{fmtTokens(outTokens)} in code</span><span className="mx-1 opacity-50">→</span><span className="text-foreground">{fmtTokens(inTokens)} to root</span></>
                  ) : outBytes > 0 ? (
                    <><span>{fmtBytes(outBytes)} in code</span><span className="mx-1 opacity-50">→</span><span className="text-foreground">{fmtBytes(inBytes)} to root</span></>
                  ) : <span className="text-foreground">{fmtBytes(inBytes)} to root</span>}
                </span>
              ) : axisSpan ? <span className="opacity-65">scale {fmtMs(axisSpan)}</span> : null}
              <span
                className="text-[10.5px] opacity-85"
                title={`Model spend: ${fmtUsd(spend.modelCostUsd)} (Sys1 + Sys2 calls inside script) · Machine spend: ${fmtUsd(spend.machineCostUsd)} (${spend.machineLabel})`}
              >
                <span className={spend.modelCostUsd > 0 ? "text-emerald-700 dark:text-emerald-400" : undefined}>model {fmtUsd(spend.modelCostUsd)}</span>
                <span className="mx-1 opacity-45">·</span>
                <span className={spend.machineCostUsd > 0 ? "text-amber-700 dark:text-amber-300" : undefined}>machine {fmtUsd(spend.machineCostUsd)}</span>
              </span>
            </span>
          )}
          {controls}
        </span>
      </div>
      {summary && !live && outBytes > 0 && (
        <div className="flex h-[3px] w-full overflow-hidden rounded-full bg-foreground/12" title={`${fmtBytes(outBytes)} handled in code · ${fmtBytes(inBytes)} returned to root`}>
          <div className="h-full bg-foreground/30" style={{ width: `${(1 - inFrac) * 100}%` }} />
          <div className="h-full bg-emerald-500" style={{ width: `${inFrac * 100}%` }} />
        </div>
      )}
    </div>
  )
}

// ---- Tool-Only Monoidal String Diagram (compact default for 1-call / bare-return scripts) ----
function groupsOf(calls: CodemodeCall[]): CodemodeCall[][] {
  const collapsed = collapseSys1Calls(calls)
  const timed = collapsed.filter((c) => c.start !== undefined).sort((a, b) => a.start! - b.start! || a.id - b.id)
  if (timed.length < collapsed.length) return [...collapsed].sort((a, b) => a.id - b.id).map((c) => [c])
  const out: CodemodeCall[][] = []
  let end = -Infinity
  const now = Date.now()
  for (const c of timed) {
    const ce = c.end ?? (c.status === "running" || c.status === "parked" ? now : c.start! + (c.durationMs ?? 0))
    if (c.start! < end) out.at(-1)!.push(c)
    else out.push([c])
    end = Math.max(end, ce)
  }
  return out
}

const GAP = 16
const FAN = 16
const BUS = 9
const ROW_GAP = 6
const SEP = 8
const MIN_W = 120
const ONE_W = 284
const MAX_W = 1280
const RAIL = 10
const TERM = 20
/** Mobile inline tool diagrams fit inside this height: zero scroll, tap to open the pinchable circuit. */
const MOBILE_STRING_MAX_H = 340

type Placed = { call: CodemodeCall; x: number; y: number; w: number; h: number }
type Wire = { d: string; strokeW: number; emerald?: boolean; dashed?: boolean }
type Mark = { x: number; y: number; text: string; end?: boolean }

function layoutDiagram(gs: CodemodeCall[][], width: number, live?: boolean, inBytes?: number) {
  const wd = Math.min(width, MAX_W)
  const cx = Math.round(wd / 2)
  const boxes: Placed[] = []
  const wires: Wire[] = []
  const dots: [number, number][] = []
  const marks: Mark[] = []
  let y = TERM
  let prevBytes = 0

  gs.forEach((g, i) => {
    wires.push({ d: `M${cx} ${y}v${GAP}`, strokeW: wireWidth(prevBytes) })
    const mid = y + GAP / 2 + 3.5
    if (i > 0) marks.push({ x: cx - 8, y: mid, text: "∘", end: true })
    if (g.length > 1) marks.push({ x: cx + 8, y: mid, text: `⊗ ×${g.length}` })
    y += GAP
    prevBytes = g.reduce((n, c) => n + (c.outputBytes ?? 0), 0)

    if (g.length === 1) {
      const c = g[0]
      const w = c.sqlPlan
        ? sqlPreferredWidth(c.sqlPlan, wd)
        : c.sys1Fanout
          ? sys1PreferredWidth(c.sys1Fanout, wd)
          : Math.min(wd, ONE_W)
      const h = c.sqlPlan ? sqlCompoundHeight(c.sqlPlan) : c.sys1Fanout ? sys1CompoundHeight(c.sys1Fanout, w) : BOX_H
      boxes.push({ call: c, x: cx - w / 2, y, w, h })
      y += h
      return
    }
    const prefOf = (c: CodemodeCall, maxRoom: number) =>
      c.sqlPlan
        ? sqlPreferredWidth(c.sqlPlan, maxRoom)
        : c.sys1Fanout
          ? sys1PreferredWidth(c.sys1Fanout, maxRoom)
          : Math.min(maxRoom, ONE_W)
    const minOf = (c: CodemodeCall) =>
      c.sqlPlan
        ? Math.min(300, Math.max(200, sqlPreferredWidth(c.sqlPlan, wd) * 0.62))
        : c.sys1Fanout
          ? Math.min(320, Math.max(210, sys1PreferredWidth(c.sys1Fanout, wd) * 0.62))
          : MIN_W
    const boxHeightOf = (c: CodemodeCall, cw: number) =>
      c.sqlPlan && cw >= 180
        ? sqlCompoundHeight(c.sqlPlan)
        : c.sys1Fanout && cw >= 180
          ? sys1CompoundHeight(c.sys1Fanout, cw)
          : BOX_H
    const prefs = g.map((c) => prefOf(c, wd))
    const mins = g.map((c) => minOf(c))
    const totalPref = prefs.reduce((a, b) => a + b, 0) + SEP * (g.length - 1)
    const totalMin = mins.reduce((a, b) => a + b, 0) + SEP * (g.length - 1)
    const oneRow = totalMin <= wd
    dots.push([cx, y])
    if (oneRow) {
      let widths: number[]
      if (totalPref <= wd) {
        widths = prefs
      } else {
        const avail = Math.max(80, wd - SEP * (g.length - 1))
        const sumP = prefs.reduce((a, b) => a + b, 0)
        widths = prefs.map((p, idx) => Math.max(mins[idx], (p / sumP) * avail))
        const over = widths.reduce((a, b) => a + b, 0) - avail
        if (over > 0.5) {
          const scale = avail / widths.reduce((a, b) => a + b, 0)
          widths = widths.map((w) => w * scale)
        }
      }
      const totalW = widths.reduce((a, b) => a + b, 0) + SEP * (g.length - 1)
      let curX = cx - totalW / 2
      const xs = widths.map((w) => {
        const x = curX
        curX += w + SEP
        return x
      })
      const top = y + FAN
      const hs = g.map((c, j) => boxHeightOf(c, widths[j]))
      const rowBoxH = Math.max(BOX_H, ...hs)
      const bottom = top + rowBoxH
      g.forEach((c, j) => {
        const cw = widths[j]
        const ch = hs[j]
        const mxj = xs[j] + cw / 2
        boxes.push({ call: c, x: xs[j], y: top, w: cw, h: ch })
        wires.push({ d: `M${cx} ${y}C${cx} ${y + FAN * 0.6} ${mxj} ${top - FAN * 0.6} ${mxj} ${top}`, strokeW: 1.3 })
        wires.push({
          d: `M${mxj} ${top + ch}C${mxj} ${bottom + FAN * 0.6} ${cx} ${bottom + FAN * 0.4} ${cx} ${bottom + FAN}`,
          strokeW: wireWidth(c.outputBytes),
          dashed: c.status === "running" || c.status === "parked",
        })
      })
      y = bottom + FAN
    } else {
      const room = wd - 2 * RAIL
      const packedRows: { items: CodemodeCall[]; widths: number[]; rowBoxH: number }[] = []
      let curItems: CodemodeCall[] = []
      let curMinSum = 0
      const flushRow = () => {
        if (!curItems.length) return
        const rowPrefs = curItems.map((c) => prefOf(c, room))
        const rowPrefSum = rowPrefs.reduce((a, b) => a + b, 0) + SEP * (curItems.length - 1)
        const avail = Math.max(80, room - SEP * (curItems.length - 1))
        const widths =
          rowPrefSum <= room
            ? rowPrefs
            : rowPrefs.map((p) => (p / rowPrefs.reduce((a, b) => a + b, 0)) * avail)
        const rowBoxH = Math.max(
          BOX_H,
          ...curItems.map((c, j) => boxHeightOf(c, widths[j])),
        )
        packedRows.push({ items: curItems, widths, rowBoxH })
        curItems = []
        curMinSum = 0
      }
      for (const c of g) {
        const m = Math.min(room, minOf(c))
        if (curItems.length > 0 && curMinSum + SEP + m > room) flushRow()
        curItems.push(c)
        curMinSum += (curItems.length > 1 ? SEP : 0) + m
      }
      flushRow()

      const maxRowW = Math.max(...packedRows.map((r) => r.widths.reduce((a, b) => a + b, 0) + SEP * (r.items.length - 1)))
      const xl = cx - maxRowW / 2 - RAIL / 2 - 2
      const xr = cx + maxRowW / 2 + RAIL / 2 + 2
      wires.push({ d: `M${cx} ${y}v${FAN}`, strokeW: 1.3 })
      const first = y + FAN
      let ry = first
      let lastTop = first
      let lastBottom = first
      packedRows.forEach((row, rIdx) => {
        const rowW = row.widths.reduce((a, b) => a + b, 0) + SEP * (row.items.length - 1)
        let curX = cx - rowW / 2
        const xs = row.widths.map((w) => {
          const x = curX
          curX += w + SEP
          return x
        })
        const mxs = row.widths.map((w, j) => xs[j] + w / 2)
        const yb = ry + BUS + row.rowBoxH + BUS
        wires.push({ d: `M${xl} ${ry}H${mxs[mxs.length - 1]}`, strokeW: 1.25 })
        wires.push({ d: `M${mxs[0]} ${yb}H${xr}`, strokeW: 1.4 })
        row.items.forEach((c, j) => {
          const cw = row.widths[j]
          const ch = boxHeightOf(c, cw)
          boxes.push({ call: c, x: xs[j], y: ry + BUS, w: cw, h: ch })
          wires.push({ d: `M${mxs[j]} ${ry}v${BUS}`, strokeW: 1.25 })
          wires.push({ d: `M${mxs[j]} ${ry + BUS + ch}v${yb - (ry + BUS + ch)}`, strokeW: wireWidth(c.outputBytes), dashed: c.status === "running" || c.status === "parked" })
        })
        lastTop = ry
        lastBottom = yb
        if (rIdx < packedRows.length - 1) ry = yb + ROW_GAP
      })
      wires.push({ d: `M${xl} ${first}V${lastTop}`, strokeW: 1.25 })
      wires.push({ d: `M${xr} ${first + BUS + packedRows[0].rowBoxH + BUS}V${lastBottom}`, strokeW: 1.4 })
      wires.push({ d: `M${cx} ${lastBottom}v${FAN}`, strokeW: wireWidth(prevBytes) })
      y = lastBottom + FAN
    }
    dots.push([cx, y])
  })

  wires.push({ d: `M${cx} ${y}v${GAP}`, strokeW: wireWidth(inBytes), emerald: !live && !!inBytes, dashed: !!live })
  y += GAP
  return { wd, cx, boxes, wires, dots, marks, height: y + TERM }
}

function StringDiagram({
  calls,
  summary,
  width,
  axisSpan,
  onSelectCall,
  onSelectReturn,
  onExpandCircuit,
}: {
  calls: CodemodeCall[]
  summary?: CodemodeSummary
  width: number
  axisSpan: number
  onSelectCall?: (call: CodemodeCall) => void
  onSelectReturn?: () => void
  onExpandCircuit?: () => void
}) {
  const mobile = useMobile()
  const gs = useMemo(() => groupsOf(calls), [calls])
  const l = useMemo(() => (width ? layoutDiagram(gs, width, summary?.live, summary?.inBytes) : undefined), [gs, width, summary?.live, summary?.inBytes])
  if (!l) return null
  // Mobile: fit width and height with zero scroll; semantic LOD keeps every box and wire legible as structure
  const scale = mobile ? Math.min(1, width / l.wd, MOBILE_STRING_MAX_H / l.height) : 1
  const lod = mobile ? lodForScale(scale) : "full"
  const expandOnTap = mobile && scale < 0.6 && !!onExpandCircuit
  const retLabel = summary?.live ? "running…" : summary?.inBytes ? `return · ${fmtBytes(summary.inBytes)}` : "return"
  const scrollSql = scale === 1 ? l.boxes.filter((b) => b.call.sqlPlan && b.h > BOX_H + 10 && sqlNeedsScroll(b.call.sqlPlan, b.w)) : []
  const dispW = Math.round(l.wd * scale)
  const dispH = Math.round(l.height * scale)
  return (
    <div
      className={cn("flex w-full justify-center", expandOnTap && "cursor-zoom-in")}
      onClickCapture={
        expandOnTap
          ? (e) => {
              e.stopPropagation()
              e.preventDefault()
              onExpandCircuit?.()
            }
          : undefined
      }
    >
      <div className="relative" style={{ width: dispW, height: dispH }}>
        <svg width={dispW} height={dispH} viewBox={`0 0 ${l.wd} ${l.height}`} className="block overflow-visible" role="img" aria-label={`Wiring diagram of ${calls.length} calls`}>
          <g fill="none" strokeLinecap="round">
            {l.wires.map((w, i) => (
              <path
                key={i}
                d={w.d}
                stroke="currentColor"
                className={w.emerald ? "text-emerald-500" : undefined}
                strokeOpacity={w.emerald ? 0.75 : 0.42}
                strokeWidth={w.strokeW}
                strokeDasharray={w.dashed ? "3 3" : undefined}
              />
            ))}
          </g>
          <g fill="currentColor" fillOpacity={0.55}>
            {l.dots.map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r={2.3} />
            ))}
          </g>
          <g fill="currentColor" fillOpacity={0.55}>
            {l.marks.map((m, i) => (
              <text key={i} x={m.x} y={m.y} textAnchor={m.end ? "end" : "start"} fontSize={m.end ? 15 : 9.5} className="font-mono">
                {m.text}
              </text>
            ))}
          </g>
          <Terminal x={l.cx} y={TERM} label="script" top bare={lod === "schematic"} />
          {axisSpan > 1 && lod === "full" && (
            <text x={l.wd - 2} y={TERM - 8} textAnchor="end" fill="currentColor" fillOpacity={0.42} fontSize={8.5} className="font-mono tabular-nums">
              bar / {fmtMs(axisSpan)}
            </text>
          )}
          <Terminal x={l.cx} y={l.height - TERM} label={retLabel} emerald={!summary?.live && !!summary?.inBytes} bare={lod === "schematic"} onClick={onSelectReturn} />
          {l.boxes.map((b) => (
            <MorphismBox key={b.call.id} {...b} axisSpan={axisSpan} lod={lod} renderScale={scale} allowScrollOverlay={scale === 1} onSelect={onSelectCall} />
          ))}
        </svg>
        {scrollSql.map((b) => (
          <SqlScrollBody key={`scroll-${b.call.id}`} plan={b.call.sqlPlan!} boxX={b.x} boxY={b.y} boxW={b.w} />
        ))}
      </div>
    </div>
  )
}

// ---- Globally-Scaled Waterfall Timeline ----
function Waterfall({
  model,
  summary,
  width,
  axisSpan,
  onSelectCall,
}: {
  model: { sorted: CodemodeCall[]; hasTime: boolean; t0: number; t1: number; span: number }
  summary?: CodemodeSummary
  width: number
  axisSpan: number
  onSelectCall?: (call: CodemodeCall) => void
}) {
  const gutterW = Math.min(180, Math.max(116, Math.round(width * 0.44)))
  const metaW = 46
  const trackW = Math.max(48, width - gutterW - metaW - 12)
  const rowH = 22
  const padTop = 4
  const padBot = 14
  const totalH = padTop + model.sorted.length * rowH + padBot
  const endX = model.hasTime ? gutterW + Math.min(1, model.span / axisSpan) * trackW : gutterW + trackW

  return (
    <svg width={width} height={totalH} viewBox={`0 0 ${width} ${totalH}`} className="block overflow-visible" role="img" aria-label={`Execution timeline of ${model.sorted.length} calls`}>
      <defs>
        <pattern id="cm-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="5" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.4" />
        </pattern>
      </defs>
      <line x1={gutterW} y1={padTop} x2={gutterW} y2={totalH - padBot} stroke="currentColor" strokeOpacity={0.14} strokeWidth={1} />
      <line x1={gutterW + trackW} y1={padTop} x2={gutterW + trackW} y2={totalH - padBot} stroke="currentColor" strokeOpacity={0.1} strokeWidth={1} />
      {model.hasTime && (
        <line
          x1={endX}
          y1={padTop}
          x2={endX}
          y2={totalH - padBot}
          stroke="currentColor"
          strokeOpacity={summary?.live ? 0.35 : 0.24}
          strokeWidth={1}
          strokeDasharray={summary?.live ? "2 2" : undefined}
        />
      )}
      {model.sorted.map((c, i) => {
        const y = padTop + i * rowH
        const eff = inferEffect(c)
        const bad = c.status === "error"
        const running = c.status === "running" || c.status === "parked"
        const ms = c.durationMs ?? (c.start !== undefined && c.end !== undefined ? c.end - c.start : undefined)
        const fracStart = model.hasTime && c.start !== undefined ? Math.max(0, Math.min(1, (c.start - model.t0) / axisSpan)) : i / model.sorted.length
        const fracEnd =
          model.hasTime && c.start !== undefined
            ? running
              ? Math.min(1, model.span / axisSpan)
              : Math.min(1, ((c.end ?? c.start + (ms ?? 1)) - model.t0) / axisSpan)
            : (i + 1) / model.sorted.length
        const bx = gutterW + fracStart * trackW
        const bw = Math.max(3, Math.min(gutterW + trackW - bx, (fracEnd - fracStart) * trackW))
        const tgt = c.sys2?.promptPreview || targetOf(c.args, c.subject)
        const labelBudget = Math.max(8, Math.floor((gutterW - 22) / 6.3))
        const label = tgt ? cut(`${c.name} ${tgt}`, labelBudget) : cut(c.name, labelBudget)
        const tip = [c.name, typeTag(c), tgt, fmtMs(ms), c.outputBytes ? fmtBytes(c.outputBytes) : "", c.status !== "ok" ? c.status : ""].filter(Boolean).join(" · ")
        const barY = y + 6
        const barH = 10

        const rowEl = (
          <g
            key={onSelectCall ? c.id : undefined}
            role="button"
            tabIndex={0}
            aria-label={tip}
            onClick={
              onSelectCall
                ? (e) => {
                    e.stopPropagation()
                    onSelectCall(c)
                  }
                : undefined
            }
            onKeyDown={
              onSelectCall
                ? (e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault()
                      onSelectCall(c)
                    }
                  }
                : undefined
            }
            className={cn("group cursor-pointer outline-none", bad && "text-red-500", running && "animate-pulse")}
          >
            <title>{tip}</title>
            <rect x={0} y={y} width={width} height={rowH} rx={3} className="fill-transparent transition-colors group-hover:fill-foreground/[0.04]" />
            {bad ? (
              <text x={5} y={y + 14.5} fontSize={9.5} fontWeight={700} fill="currentColor" textAnchor="middle">
                ✕
              </text>
            ) : eff === "write" ? (
              <circle cx={5} cy={y + 11} r={2.6} fill="currentColor" fillOpacity={0.85} />
            ) : eff === "model" ? (
              <polygon points={`5,${y + 7.5} 8,${y + 11} 5,${y + 14.5} 2,${y + 11}`} className="fill-emerald-500" />
            ) : (
              <circle cx={5} cy={y + 11} r={2.4} fill="none" stroke="currentColor" strokeOpacity={0.5} strokeWidth={1.1} />
            )}
            <text
              x={13}
              y={y + 14.5}
              fontSize={10.5}
              fontWeight={eff === "write" ? 500 : 400}
              fill="currentColor"
              fillOpacity={bad ? 0.95 : eff === "write" ? 0.9 : 0.72}
              className="font-mono"
            >
              {label}
            </text>
            {bad ? (
              <rect x={bx} y={barY} width={bw} height={barH} rx={2} className="fill-red-500/85" />
            ) : eff === "write" ? (
              <rect x={bx} y={barY} width={bw} height={barH} rx={2} fill="currentColor" fillOpacity={running ? 0.45 : 0.78} />
            ) : eff === "model" ? (
              <g className="text-emerald-600 dark:text-emerald-400">
                <rect x={bx} y={barY} width={bw} height={barH} rx={2} fill="url(#cm-hatch)" stroke="currentColor" strokeWidth={1.2} />
              </g>
            ) : (
              <rect
                x={bx}
                y={barY}
                width={bw}
                height={barH}
                rx={2}
                className="fill-background"
                stroke="currentColor"
                strokeOpacity={0.55}
                strokeWidth={1.2}
                strokeDasharray={running ? "3 2" : undefined}
              />
            )}
            <text x={width - 2} y={y + 14.5} textAnchor="end" fontSize={9.5} fill="currentColor" fillOpacity={0.55} className="font-mono tabular-nums">
              {running ? "…" : fmtMs(ms)}
            </text>
          </g>
        )

        return onSelectCall ? rowEl : <CallPopover key={c.id} call={c} ms={ms} eff={eff}>{rowEl}</CallPopover>
      })}
      <text x={gutterW} y={totalH - 2} fontSize={9} fill="currentColor" fillOpacity={0.42} className="font-mono tabular-nums">
        0
      </text>
      <text x={gutterW + trackW} y={totalH - 2} textAnchor="end" fontSize={9} fill="currentColor" fillOpacity={0.42} className="font-mono tabular-nums">
        {model.hasTime ? fmtMs(axisSpan) : summary?.live ? "running" : ""}
      </text>
    </svg>
  )
}

export function Wiring({
  calls,
  summary,
  code,
  scaleKey,
  dataflow: externalDataflow,
  showHeader = true,
  onSelectNode,
  onSelectCall,
  onSelectReturn,
  onUnpackRegion,
  onExpandCircuit,
}: {
  calls: CodemodeCall[]
  summary?: CodemodeSummary
  code?: string
  scaleKey?: string
  dataflow?: JsDataflowGraph
  showHeader?: boolean
  onSelectNode?: (node: DataflowNode, iterIndex?: number) => void
  onSelectCall?: (call: CodemodeCall) => void
  onSelectReturn?: () => void
  /** Unpack a loop / compound / stage of the circuit into its own stacked layer */
  onUnpackRegion?: (region: CircuitRegion) => void
  /** Open the full pinchable circuit (tapping a heavily fitted mobile diagram) */
  onExpandCircuit?: () => void
}) {
  const mobile = useMobile()
  const autoKey = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [mode, setMode] = useView<"wiring" | "tools" | "waterfall">("codemode.view", "wiring")

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

  const computedDataflow = useMemo(
    () => (externalDataflow === undefined && code && code.trim().length > 0 ? buildJsDataflow(code, calls) : undefined),
    [externalDataflow, code, calls],
  )
  const dataflow = externalDataflow ?? computedDataflow

  const model = useMemo(() => {
    if (!calls.length) return undefined
    const sorted = [...calls].sort((a, b) => (a.start ?? a.id) - (b.start ?? b.id) || a.id - b.id)
    const starts = sorted.map((c) => c.start).filter((x): x is number => x !== undefined)
    const ends = sorted.map((c) => c.end).filter((x): x is number => x !== undefined)
    const now = Date.now()
    const hasTime = starts.length > 0
    const t0 = summary?.t0 ?? (hasTime ? Math.min(...starts) : 0)
    const t1Raw = summary?.t1 ?? (ends.length ? Math.max(...ends) : now)
    const t1 = Math.max(t1Raw, summary?.live ? now : t1Raw, t0 + 1)
    const span = Math.max(1, t1 - t0)
    return { sorted, hasTime, t0, t1, span }
  }, [calls, summary])

  const globalSpan = useGlobalSpan(scaleKey ?? autoKey, model?.hasTime ? model.span : undefined)
  const axisSpan = model?.hasTime ? Math.max(globalSpan, model.span) : 1
  const hasRichAst = !!dataflow?.rich

  // Pure compute script (0 tool calls): render AST circuit when rich, otherwise compact label
  if (!calls.length) {
    return (
      <div ref={ref} className="flex w-full min-w-0 flex-col gap-1 text-foreground">
        {showHeader && <CompressionStrip summary={summary} callCount={0} dataflow={dataflow} />}
        {hasRichAst && width > 0 ? (
          <AstDataflowDiagram
            graph={dataflow!}
            summary={summary}
            width={width}
            axisSpan={1}
            onSelectNode={onSelectNode}
            onSelectReturn={onSelectReturn}
            onUnpackRegion={onUnpackRegion}
            onExpandCircuit={onExpandCircuit}
          />
        ) : (
          <div className="font-mono text-[11px] text-muted-foreground">pure compute · no tool calls</div>
        )}
      </div>
    )
  }

  const showingCircuit = hasRichAst && mode !== "waterfall" && mode !== "tools"

  return (
    <div ref={ref} className="flex w-full min-w-0 flex-col gap-1 text-foreground">
      {showHeader && (
        <CompressionStrip summary={summary} callCount={calls.length} axisSpan={model?.hasTime ? axisSpan : undefined} calls={calls} dataflow={dataflow} />
      )}
      {width > 0 && model && (
        mode === "waterfall" ? (
          <Waterfall model={model} summary={summary} width={width} axisSpan={axisSpan} onSelectCall={onSelectCall} />
        ) : showingCircuit ? (
          <AstDataflowDiagram
            graph={dataflow!}
            summary={summary}
            width={width}
            axisSpan={axisSpan}
            onSelectNode={onSelectNode}
            onSelectReturn={onSelectReturn}
            onUnpackRegion={onUnpackRegion}
            onExpandCircuit={onExpandCircuit}
          />
        ) : (
          <StringDiagram
            calls={calls}
            summary={summary}
            width={width}
            axisSpan={axisSpan}
            onSelectCall={onSelectCall}
            onSelectReturn={onSelectReturn}
            onExpandCircuit={onExpandCircuit}
          />
        )
      )}
      <div className="flex items-center justify-between gap-2 pt-0.5 font-mono text-[9.5px] whitespace-nowrap text-muted-foreground/75">
        <span className="min-w-0 truncate">
          {showingCircuit && !mobile
            ? `○ read · ● write · ◆ model · Δ copy · ∖/⋈ join${dataflow?.nodes.some((n) => (n.stackDepth ?? 0) >= 2 || n.kind === "loop") ? " · ⊗×N parallel · ↻ k→k+1 tiers" : ""}`
            : "○ read · ● write · ◆ model"}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-border/60 bg-background/60 p-px">
          {hasRichAst ? (
            <>
              <button
                type="button"
                onClick={() => setMode("wiring")}
                className={cn("rounded-[3px] px-1.5 py-px transition-colors", showingCircuit ? "bg-foreground/12 text-foreground" : "hover:text-foreground")}
              >
                circuit
              </button>
              <button
                type="button"
                onClick={() => setMode("tools")}
                className={cn("rounded-[3px] px-1.5 py-px transition-colors", mode === "tools" ? "bg-foreground/12 text-foreground" : "hover:text-foreground")}
              >
                tools
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setMode("wiring")}
              className={cn("rounded-[3px] px-1.5 py-px transition-colors", mode !== "waterfall" ? "bg-foreground/12 text-foreground" : "hover:text-foreground")}
            >
              wiring
            </button>
          )}
          <button
            type="button"
            onClick={() => setMode("waterfall")}
            className={cn("rounded-[3px] px-1.5 py-px transition-colors", mode === "waterfall" ? "bg-foreground/12 text-foreground" : "hover:text-foreground")}
          >
            timeline
          </button>
        </span>
      </div>
    </div>
  )
}

export function CodemodeStep({ id }: { id: string }) {
  const cached = toolCache.get(id)
  const [call, setCall] = useState<ToolPayload | null | undefined>(cached)
  const [near, setNear] = useState(!!cached)
  const [globalScript, setGlobalScript] = useView<boolean>("codemode.script", true)
  const [globalDiagram, setGlobalDiagram] = useView<boolean>("codemode.diagram", true)
  const [localScript, setLocalScript] = useState<boolean | undefined>(undefined)
  const [localDiagram, setLocalDiagram] = useState<boolean | undefined>(undefined)
  const [inspect, setInspect] = useState<CodemodeInspectTarget | null>(null)
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (near || !host.current) return
    if (typeof IntersectionObserver === "undefined") return setNear(true)
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: "350px 0px" },
    )
    io.observe(host.current)
    return () => io.disconnect()
  }, [near])

  useEffect(() => {
    if (!near) return
    if (cached && cached.result) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const load = () =>
      fetch(`/api/tool/${encodeURIComponent(id)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (c: ToolPayload | null) => {
            if (!live) return
            if (c) toolCache.set(id, c)
            setCall(c)
            if (c && !c.result) timer = setTimeout(load, 320)
          },
          () => live && setCall(null),
        )
    load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, near, cached])

  const code = call && typeof call.arguments.code === "string" ? call.arguments.code : ""
  const showHint = useMemo(() => parseShowHint(code), [code])
  const showScript = localScript ?? showHint?.script ?? globalScript
  const showDiagram = localDiagram ?? showHint?.diagram ?? globalDiagram
  const toggleScript = () => {
    const next = !showScript
    if (showHint) setLocalScript(next)
    else setGlobalScript(next)
  }
  const toggleDiagram = () => {
    const next = !showDiagram
    if (showHint) setLocalDiagram(next)
    else setGlobalDiagram(next)
  }
  const calls = call?.calls
  const dataflow = useMemo(
    () => (code && code.trim().length > 0 && calls ? buildJsDataflow(code, calls) : undefined),
    [code, calls],
  )

  if (!near || call === undefined) return <div ref={host}><Skeleton className="h-12 rounded-lg bg-black/5 dark:bg-white/5" /></div>
  if (call === null) return null

  const lineCount = code ? code.replace(/\n$/, "").split("\n").length : 0
  const showCodePane = showScript && !!code
  const both = showCodePane && showDiagram
  const controls = (
    <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-border/60 bg-background/60 p-px font-mono text-[10px]">
      {code && (
        <button
          type="button"
          aria-pressed={showScript}
          onClick={toggleScript}
          title={`${showScript ? "Hide" : "Show"} code script (${lineCount} ${lineCount === 1 ? "line" : "lines"})`}
          data-use="Toggle codemode script"
          className={cn(
            "rounded-[3px] px-1.5 py-px transition-colors max-sm:min-h-6 max-sm:px-2",
            showScript ? "bg-foreground/12 font-medium text-foreground" : "text-muted-foreground/65 hover:text-foreground",
          )}
        >
          code
        </button>
      )}
      <button
        type="button"
        aria-pressed={showDiagram}
        onClick={toggleDiagram}
        title={`${showDiagram ? "Hide" : "Show"} diagram`}
        data-use="Toggle codemode diagram"
        className={cn(
          "rounded-[3px] px-1.5 py-px transition-colors max-sm:min-h-6 max-sm:px-2",
          showDiagram ? "bg-foreground/12 font-medium text-foreground" : "text-muted-foreground/65 hover:text-foreground",
        )}
      >
        diagram
      </button>
      <button
        type="button"
        onClick={() => setInspect({ kind: "overview" })}
        title="Open full codemode inspector"
        aria-label="Open full codemode inspector"
        data-use="Expand codemode modal"
        className="inline-flex items-center justify-center rounded-[3px] px-1.5 py-px text-muted-foreground/80 transition-colors hover:bg-foreground/10 hover:text-foreground max-sm:min-h-6 max-sm:px-2"
      >
        <Maximize2 className="size-2.5" />
      </button>
    </span>
  )

  return (
    <div ref={host} className="flex flex-col gap-1.5 pt-1 pb-1.5">
      <CompressionStrip
        summary={call.summary}
        callCount={calls?.length ?? 0}
        calls={calls}
        dataflow={dataflow}
        controls={controls}
      />
      {(showCodePane || showDiagram) && (
        <div className="@container w-full min-w-0">
          <div
            className={cn(
              "flex min-w-0 flex-col gap-2",
              both && "@[640px]:grid @[640px]:grid-cols-[minmax(0,44%)_minmax(0,56%)] @[640px]:items-stretch @[640px]:gap-3",
            )}
          >
            {showCodePane && <ScriptPane code={code} split={both} />}
            {showDiagram && (
              <div className={cn("min-w-0", both && "@[640px]:border-l @[640px]:border-border/40 @[640px]:pl-3")}>
                {calls ? (
                  <Wiring
                    calls={calls}
                    summary={call.summary}
                    code={code}
                    scaleKey={id}
                    dataflow={dataflow}
                    showHeader={false}
                    onSelectNode={(node, iterIndex) => setInspect({ kind: "node", nodeId: node.id, iterIndex })}
                    onSelectCall={(c) => setInspect({ kind: "call", callId: c.id })}
                    onSelectReturn={() => setInspect({ kind: "return" })}
                    onUnpackRegion={(r) => setInspect(subgraphTargetOf(r))}
                    onExpandCircuit={() => setInspect({ kind: "overview", initialTab: "circuit" })}
                  />
                ) : (
                  <div className="font-mono text-[11px] text-muted-foreground animate-pulse">starting script…</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {inspect && (
        <Suspense fallback={null}>
          <CodemodeModal id={id} initialCall={call} initialTarget={inspect} onClose={() => setInspect(null)} />
        </Suspense>
      )}
    </div>
  )
}
