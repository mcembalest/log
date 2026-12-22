// A codemode step: (1) Tufte summary + out-of-context vs. returned byte compression hairline,
// (2) an enriched monoidal string diagram (Wiring: ∘ sequential, ⊗ parallel, typed effect-encoded morphism boxes,
// byte-weighted wires, and embedded globally-consistent latency bars) with a 1-tap toggle to a globally-scaled
// Waterfall timeline (both sharing one linear ms scale across all mounted messages), and
// (3) the script folded behind a one-line toggle.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { ChevronRight } from "lucide-react"
import { cn } from "cn"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useFold } from "@/lib/fold"
import { useView } from "@/lib/view"
import { Skeleton } from "@/components/ui/skeleton"
import { SqlCompoundBox, SqlScrollBody, sqlCompoundHeight, sqlNeedsScroll, sqlPreferredWidth, type SqlPlan } from "@/components/SqlWiring"
import {
  collapseSys1Calls,
  Sys1FanoutBox,
  sys1CompoundHeight,
  sys1PreferredWidth,
  type Sys1CallInfo,
  type Sys1Fanout,
} from "@/components/Sys1Wiring"

export type EffectClass = "read" | "write" | "model"

export type CodemodeCall = {
  id: number
  name: string
  args: string
  subject?: Record<string, unknown>
  status: "running" | "parked" | "ok" | "error" | "cancelled"
  durationMs?: number
  error?: string
  start?: number
  end?: number
  outputBytes?: number
  effect?: EffectClass
  sqlPlan?: SqlPlan
  sys1?: Sys1CallInfo
  sys1Fanout?: Sys1Fanout
}

export type CodemodeSummary = {
  outBytes: number
  inBytes: number
  ratio?: number
  wallMs?: number
  t0?: number
  t1?: number
  reads: number
  writes: number
  models: number
  errors: number
  live?: boolean
}

type ToolPayload = {
  arguments: Record<string, unknown>
  calls?: CodemodeCall[]
  summary?: CodemodeSummary
  result?: unknown
}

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

const fmtBytes = (b?: number) => {
  if (!b || b <= 0) return "0 B"
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KB`
  return `${(b / (1024 * 1024)).toFixed(1)} MB`
}

const fmtMs = (ms?: number) => {
  if (ms === undefined) return ""
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms >= 60_000) {
    const m = Math.floor(ms / 60_000)
    const s = Math.round((ms % 60_000) / 1000)
    return s ? `${m}m ${s}s` : `${m}m`
  }
  const s = ms / 1000
  return Number.isInteger(s) ? `${s} s` : `${s.toFixed(ms < 10000 ? 2 : 1)} s`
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

const unesc = (s: string) => s.replace(/\\([nrt"\\])/g, (_, c) => (c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c))

const parseArgs = (args: string): Record<string, unknown> => {
  try {
    const parsed = JSON.parse(args)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    const m = /^\{"(command|path|pattern|url|query|action)":"((?:[^"\\]|\\.)*)/.exec(args)
    if (m) return { [m[1]]: unesc(m[2]) }
  }
  return {}
}

const targetOf = (args: string, subject?: Record<string, unknown>): string => {
  const o = subject && Object.keys(subject).length > 0 ? subject : parseArgs(args)
  if (typeof o.path === "string") {
    const clean = o.path.replace(/^\/Users\/[^/]+\/(?:Code\/[^/]+\/)?/, "")
    const parts = clean.split("/").filter(Boolean)
    return parts.length > 2 ? parts.slice(-2).join("/") : clean
  }
  if (typeof o.command === "string") {
    const lines = o.command
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && !/^export\s+PATH=/.test(l) && !/^cd\s+\S+$/.test(l) && !/^sleep\s+\d+$/.test(l))
    return (lines[0] ?? o.command.trim()).replace(/^(?:(?:export PATH=\S+|cd \S+)\s*(?:&&|;)\s*)+/, "")
  }
  if (typeof o.query === "string") return o.query
  if (typeof o.pattern === "string") return o.pattern
  if (typeof o.url === "string") return o.url.replace(/^https?:\/\//, "")
  if (typeof o.topic === "string") return typeof o.action === "string" ? `${o.action} ${o.topic}` : o.topic
  if (typeof o.action === "string") {
    const extra = o.id ?? o.title ?? o.garment ?? (Array.isArray(o.ids) ? o.ids.join(",") : Array.isArray(o.names) ? o.names.join(",") : "")
    return [o.action, extra].filter(Boolean).join(" ")
  }
  return ""
}

const inferEffect = (c: CodemodeCall): EffectClass => {
  if (c.effect) return c.effect
  const low = c.name.toLowerCase()
  if (low.includes("classify") || low.includes("generateimage")) return "model"
  if (["read", "grep", "find", "ls", "history"].includes(low)) return "read"
  return "write"
}

// Concise morphism type signature for a call box (read/write/model semantics at a glance).
const typeTag = (c: CodemodeCall): string => {
  const n = c.name.toLowerCase()
  const o = parseArgs(c.args)
  if (n === "read") return typeof o.path === "string" && /\.(png|jpe?g|gif|webp)$/i.test(o.path) ? "path→img" : "path→str"
  if (n === "edit") return "Δ file"
  if (n === "write") return "→ file"
  if (n === "bash") return "sh→out"
  if (n === "grep" || n === "find" || n === "ls") return "fs→list"
  if (n === "sql") return "sql→rows"
  if (n === "history") return "log→hits"
  if (n === "todo") return o.set || o.items || o.drop ? "todo Δ" : "→ todos"
  if (n === "artifact") return typeof o.action === "string" ? `art·${o.action}` : "art"
  if (n === "memory") return o.write ? "mem Δ" : "mem→str"
  if (n === "standing") return o.list ? "→ asks" : "ask Δ"
  if (n === "keys") return o.set || o.drop ? "key Δ" : "→ keys"
  if (n.includes("classify")) return "cls ◆"
  if (n.includes("generateimage")) return "img ◆"
  return inferEffect(c)
}

const wireWidth = (bytes?: number) => {
  if (!bytes || bytes <= 0) return 1.35
  return Math.min(3.2, 1.35 + Math.log10(1 + bytes / 256) * 0.72)
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s)

// Hairline context-compression strip: how much data stayed out of context vs. crossed into the model.
function CompressionStrip({ summary, callCount, axisSpan }: { summary?: CodemodeSummary; callCount: number; axisSpan?: number }) {
  if (!summary) return null
  const { outBytes, inBytes, ratio, wallMs, reads, writes, models, errors, live } = summary
  const total = outBytes + inBytes
  const inFrac = total > 0 && inBytes > 0 ? Math.max(0.03, Math.min(0.95, inBytes / total)) : 0
  const bits: string[] = []
  bits.push(`${callCount} ${callCount === 1 ? "call" : "calls"}`)
  if (wallMs !== undefined) bits.push(fmtMs(wallMs))
  const eff: string[] = []
  if (reads) eff.push(`${reads}r`)
  if (writes) eff.push(`${writes}w`)
  if (models) eff.push(`${models}m`)
  if (eff.length) bits.push(eff.join(" "))
  if (errors) bits.push(`${errors} err`)

  return (
    <div className="flex flex-col gap-1 pb-0.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-[11px] tabular-nums">
        <span className="font-mono text-muted-foreground">
          {bits.join(" · ")}
          {live && <span className="ml-1.5 text-emerald-600 dark:text-emerald-400">live</span>}
        </span>
        <span className="font-mono text-muted-foreground">
          {!live && (outBytes > 0 || inBytes > 0) ? (
            outBytes > 0 ? (
              <>
                <span>{fmtBytes(outBytes)} out</span>
                <span className="mx-1 opacity-50">→</span>
                <span className="text-foreground">{fmtBytes(inBytes)} in</span>
                {ratio !== undefined && ratio >= 1.2 && (
                  <span className="ml-1 font-medium text-emerald-600 dark:text-emerald-400">({ratio >= 10 ? Math.round(ratio) : ratio}×)</span>
                )}
              </>
            ) : (
              <span className="text-foreground">{fmtBytes(inBytes)} returned</span>
            )
          ) : axisSpan ? (
            <span className="opacity-65">scale {fmtMs(axisSpan)}</span>
          ) : null}
        </span>
      </div>
      {!live && outBytes > 0 && (
        <div
          className="flex h-[3px] w-full overflow-hidden rounded-full bg-foreground/12"
          title={`${fmtBytes(outBytes)} processed out of context, ${fmtBytes(inBytes)} returned to model`}
        >
          <div className="h-full bg-foreground/30" style={{ width: `${(1 - inFrac) * 100}%` }} />
          <div className="h-full bg-emerald-500" style={{ width: `${inFrac * 100}%` }} />
        </div>
      )}
    </div>
  )
}

// ---- Enriched Monoidal String Diagram (Wiring) ----
// Calls grouped by temporal overlap (⊗ parallel) in sequential order (∘). Each morphism box encodes:
// effect class (○ read, ● write, ◆ model, ✕ error), type signature, target, latency + output bytes,
// and an embedded bottom latency bar on the global linear scale shared across messages.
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

const BOX_H = 50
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
    // Proportional width allocation: wide SQL / Sys1 compound DAGs get the room they need beside small calls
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
      // Pack calls into wrapped rows respecting each call's minimum readable width (so SQL DAGs get full width!)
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

function CallPopover({ call, ms, eff, children }: { call: CodemodeCall; ms?: number; eff: EffectClass; children: React.ReactNode }) {
  const bad = call.status === "error"
  const parked = call.status === "parked"
  const subjectEntries = call.subject ? Object.entries(call.subject).filter(([, v]) => v != null && v !== "") : []
  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-80 max-w-[calc(100vw-2rem)] text-xs" align="start">
        <div className="flex items-center gap-1.5 pb-1">
          <span className="font-mono font-semibold">{call.name}</span>
          <span className="rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">{typeTag(call)}</span>
          <span className="font-mono text-[10px] text-muted-foreground/75">{eff}</span>
          <span className={cn(bad ? "text-red-500" : parked ? "text-amber-600 dark:text-amber-400" : call.status === "ok" ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>
            {parked ? "parked" : call.status}
          </span>
          <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
            {[fmtMs(ms), call.outputBytes ? fmtBytes(call.outputBytes) : ""].filter(Boolean).join(" · ")}
          </span>
        </div>
        {subjectEntries.length > 0 && (
          <div className="mb-1.5 flex flex-wrap gap-1 border-b border-border/50 pb-1.5">
            {subjectEntries.map(([k, v]) => (
              <span key={k} className="inline-flex max-w-full items-center gap-1 rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px]">
                <span className="text-muted-foreground">{k}</span>
                <span className="truncate text-foreground">{Array.isArray(v) ? v.join(",") : String(v)}</span>
              </span>
            ))}
          </div>
        )}
        <pre className="max-h-48 overflow-auto font-mono text-meta whitespace-pre-wrap break-all text-muted-foreground">{call.args}</pre>
        {call.error && <pre className="mt-1 max-h-32 overflow-auto font-mono text-meta whitespace-pre-wrap text-red-500">{call.error}</pre>}
      </PopoverContent>
    </Popover>
  )
}

function MorphismBox({ call, x, y, w, h, axisSpan }: Placed & { axisSpan: number }) {
  const eff = inferEffect(call)
  const bad = call.status === "error"
  const parked = call.status === "parked"
  const running = call.status === "running"
  const ms = call.durationMs ?? (call.start !== undefined && call.end !== undefined ? call.end - call.start : undefined)
  const tgt = targetOf(call.args, call.subject)
  const sig = typeTag(call)
  const tip = [call.name, sig, tgt, fmtMs(ms), call.outputBytes ? fmtBytes(call.outputBytes) : "", call.status !== "ok" ? call.status : ""].filter(Boolean).join(" · ")

  // Globally consistent latency bar flush along the box's bottom edge: exact same ms-to-fraction ratio across all messages.
  const innerW = Math.max(8, w - 16)
  const barFrac = ms !== undefined && axisSpan > 0 ? Math.min(1, Math.max(0, ms / axisSpan)) : running || parked ? 0.5 : 0
  const barW = barFrac > 0 ? Math.max(3, barFrac * innerW) : 0
  const meta = [parked ? "parked…" : running ? "running…" : fmtMs(ms), call.outputBytes ? fmtBytes(call.outputBytes) : ""].filter(Boolean).join(" · ")
  const sigChars = sig.length
  const nameBudget = Math.max(5, Math.floor((w - 28 - sigChars * 5.6) / 6.6))

  if (call.sqlPlan && h > BOX_H + 10) {
    return (
      <SqlCompoundBox
        plan={call.sqlPlan}
        x={x}
        y={y}
        w={w}
        h={h}
        title={call.name}
        meta={meta}
        barFrac={barFrac}
        bad={bad}
        running={running}
        scrollOverlay={sqlNeedsScroll(call.sqlPlan, w)}
        onHeaderPopover={(node) => (
          <CallPopover call={call} ms={ms} eff={eff}>
            {node}
          </CallPopover>
        )}
      />
    )
  }

  if (call.sys1Fanout && h > BOX_H + 10) {
    return (
      <Sys1FanoutBox
        fan={call.sys1Fanout}
        x={x}
        y={y}
        w={w}
        h={h}
        wallMs={ms}
        barFrac={barFrac}
        bad={bad}
        running={running}
        onHeaderPopover={(node) => (
          <CallPopover call={call} ms={ms} eff={eff}>
            {node}
          </CallPopover>
        )}
      />
    )
  }

  return (
    <CallPopover call={call} ms={ms} eff={eff}>
      <g role="button" tabIndex={0} aria-label={tip} className={cn("group cursor-pointer outline-none", bad && "text-red-500", running && "animate-pulse")}>
        <title>{tip}</title>
        {/* Box frame: effect-coded */}
        <rect
          x={x + 0.75}
          y={y + 0.75}
          width={w - 1.5}
          height={BOX_H - 1.5}
          rx={7}
          className={cn(
            "transition-colors",
            bad ? "fill-red-500/[0.08]" : eff === "model" ? "fill-emerald-500/[0.06]" : "fill-background group-hover:fill-muted/70",
          )}
          stroke="currentColor"
          strokeOpacity={bad ? 0.85 : eff === "write" ? 0.55 : eff === "model" ? 0.65 : 0.35}
          strokeWidth={eff === "write" || bad ? 1.5 : 1.15}
          strokeDasharray={call.status === "cancelled" || running || parked ? "4 3" : undefined}
        />
        {/* Left effect accent bar for mutations & model calls */}
        {(eff === "write" || eff === "model" || bad) && (
          <rect
            x={x + 1.5}
            y={y + 6}
            width={2.5}
            height={BOX_H - 12}
            rx={1.25}
            className={cn(bad ? "fill-red-500" : eff === "model" ? "fill-emerald-500" : "fill-foreground/65")}
          />
        )}
        {/* Row 1: glyph + tool name (left), type signature (right) */}
        {bad ? (
          <text x={x + 11} y={y + 15} fontSize={9} fontWeight={700} fill="currentColor" textAnchor="middle">
            ✕
          </text>
        ) : eff === "write" ? (
          <circle cx={x + 11} cy={y + 11.5} r={2.3} fill="currentColor" fillOpacity={0.85} />
        ) : eff === "model" ? (
          <polygon points={`${x + 11},${y + 8.5} ${x + 14},${y + 11.5} ${x + 11},${y + 14.5} ${x + 8},${y + 11.5}`} className="fill-emerald-500" />
        ) : (
          <circle cx={x + 11} cy={y + 11.5} r={2.2} fill="none" stroke="currentColor" strokeOpacity={0.55} strokeWidth={1.1} />
        )}
        <text x={x + 18} y={y + 14.5} fill="currentColor" fontSize={11} fontWeight={600} className="font-mono">
          {cut(call.name, nameBudget)}
        </text>
        <text x={x + w - 8} y={y + 14} textAnchor="end" fill="currentColor" fillOpacity={0.5} fontSize={9} className="font-mono">
          {sig}
        </text>
        {/* Row 2: target */}
        <text x={x + 9} y={y + 27.5} fill="currentColor" fillOpacity={0.75} fontSize={9.8} className="font-mono">
          {cut(tgt || "—", Math.max(6, Math.floor((w - 18) / 5.9)))}
        </text>
        {/* Row 3: latency + bytes */}
        <text x={x + 9} y={y + 39} fill="currentColor" fillOpacity={0.58} fontSize={9} className="font-mono tabular-nums">
          {cut(meta, Math.max(6, Math.floor((w - 18) / 5.5)))}
        </text>
        {/* Bottom globally-scaled latency bar */}
        <rect x={x + 8} y={y + BOX_H - 6.5} width={innerW} height={2.8} rx={1.4} fill="currentColor" fillOpacity={0.1} />
        {barW > 0 && (
          <rect
            x={x + 8}
            y={y + BOX_H - 6.5}
            width={barW}
            height={2.8}
            rx={1.4}
            className={cn(bad ? "fill-red-500" : eff === "model" ? "fill-emerald-500" : "fill-foreground/75")}
          />
        )}
      </g>
    </CallPopover>
  )
}

function Terminal({ x, y, label, top, emerald }: { x: number; y: number; label: string; top?: boolean; emerald?: boolean }) {
  return (
    <g className={emerald ? "text-emerald-600 dark:text-emerald-400" : undefined}>
      <circle cx={x} cy={y} r={3.2} className="fill-background" stroke="currentColor" strokeOpacity={emerald ? 0.9 : 0.6} strokeWidth={1.5} />
      <text x={x} y={top ? y - 8 : y + 15} textAnchor="middle" fill="currentColor" fillOpacity={emerald ? 0.9 : 0.58} fontSize={9.5} fontWeight={500} className="font-mono tracking-wide">
        {label}
      </text>
    </g>
  )
}

function StringDiagram({ calls, summary, width, axisSpan }: { calls: CodemodeCall[]; summary?: CodemodeSummary; width: number; axisSpan: number }) {
  const gs = useMemo(() => groupsOf(calls), [calls])
  const l = useMemo(() => (width ? layoutDiagram(gs, width, summary?.live, summary?.inBytes) : undefined), [gs, width, summary?.live, summary?.inBytes])
  if (!l) return null
  const retLabel = summary?.live ? "running…" : summary?.inBytes ? `return · ${fmtBytes(summary.inBytes)}` : "return"
  const scrollSql = l.boxes.filter((b) => b.call.sqlPlan && b.h > BOX_H + 10 && sqlNeedsScroll(b.call.sqlPlan, b.w))
  return (
    <div className="flex w-full justify-center">
      <div className="relative" style={{ width: l.wd, height: l.height }}>
      <svg width={l.wd} height={l.height} viewBox={`0 0 ${l.wd} ${l.height}`} className="block overflow-visible" role="img" aria-label={`Wiring diagram of ${calls.length} calls`}>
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
        <Terminal x={l.cx} y={TERM} label="script" top />
        {axisSpan > 1 && (
          <text x={l.wd - 2} y={TERM - 8} textAnchor="end" fill="currentColor" fillOpacity={0.42} fontSize={8.5} className="font-mono tabular-nums">
            bar / {fmtMs(axisSpan)}
          </text>
        )}
        <Terminal x={l.cx} y={l.height - TERM} label={retLabel} emerald={!summary?.live && !!summary?.inBytes} />
        {l.boxes.map((b) => (
          <MorphismBox key={b.call.id} {...b} axisSpan={axisSpan} />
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
}: {
  model: { sorted: CodemodeCall[]; hasTime: boolean; t0: number; t1: number; span: number }
  summary?: CodemodeSummary
  width: number
  axisSpan: number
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
      {/* Shared global scale boundaries (0 .. axisSpan) */}
      <line x1={gutterW} y1={padTop} x2={gutterW} y2={totalH - padBot} stroke="currentColor" strokeOpacity={0.14} strokeWidth={1} />
      <line x1={gutterW + trackW} y1={padTop} x2={gutterW + trackW} y2={totalH - padBot} stroke="currentColor" strokeOpacity={0.1} strokeWidth={1} />
      {/* This script's own completion hairline within the global scale */}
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
        const tgt = targetOf(c.args, c.subject)
        const labelBudget = Math.max(8, Math.floor((gutterW - 22) / 6.3))
        const label = tgt ? cut(`${c.name} ${tgt}`, labelBudget) : cut(c.name, labelBudget)
        const tip = [c.name, typeTag(c), tgt, fmtMs(ms), c.outputBytes ? fmtBytes(c.outputBytes) : "", c.status !== "ok" ? c.status : ""].filter(Boolean).join(" · ")
        const barY = y + 6
        const barH = 10

        return (
          <CallPopover key={c.id} call={c} ms={ms} eff={eff}>
            <g role="button" tabIndex={0} aria-label={tip} className={cn("group cursor-pointer outline-none", bad && "text-red-500", running && "animate-pulse")}>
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
          </CallPopover>
        )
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

export function Wiring({ calls, summary, scaleKey }: { calls: CodemodeCall[]; summary?: CodemodeSummary; scaleKey?: string }) {
  const autoKey = useId()
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [mode, setMode] = useView<"wiring" | "waterfall">("codemode.view", "wiring")

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    setWidth(el.clientWidth)
    return () => ro.disconnect()
  }, [])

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

  if (!calls.length) {
    return (
      <div className="flex flex-col gap-1">
        <CompressionStrip summary={summary} callCount={0} />
        <div className="font-mono text-[11px] text-muted-foreground">pure compute · no tool calls</div>
      </div>
    )
  }

  return (
    <div ref={ref} className="flex w-full min-w-0 flex-col gap-1 text-foreground">
      <CompressionStrip summary={summary} callCount={calls.length} axisSpan={model?.hasTime ? axisSpan : undefined} />
      {width > 0 && model && (
        mode === "waterfall" ? (
          <Waterfall model={model} summary={summary} width={width} axisSpan={axisSpan} />
        ) : (
          <StringDiagram calls={calls} summary={summary} width={width} axisSpan={axisSpan} />
        )
      )}
      <div className="flex items-center justify-between gap-2 pt-0.5 font-mono text-[9.5px] text-muted-foreground/75">
        <span className="truncate">○ read · ● write · ◆ model</span>
        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-border/60 bg-background/60 p-px">
          <button
            type="button"
            onClick={() => setMode("wiring")}
            className={cn("rounded-[3px] px-1.5 py-px transition-colors", mode !== "waterfall" ? "bg-foreground/12 text-foreground" : "hover:text-foreground")}
          >
            wiring
          </button>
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

const toolCache = new Map<string, ToolPayload>()

export function CodemodeStep({ id }: { id: string }) {
  const cached = toolCache.get(id)
  const [call, setCall] = useState<ToolPayload | null | undefined>(cached)
  const [near, setNear] = useState(!!cached)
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
            if (c && !c.result) timer = setTimeout(load, 900)
          },
          () => live && setCall(null),
        )
    load()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, near, cached])

  if (!near || call === undefined) return <div ref={host}><Skeleton className="h-12 rounded-lg bg-black/5 dark:bg-white/5" /></div>
  if (call === null) return null
  const code = typeof call.arguments.code === "string" ? call.arguments.code : ""
  return (
    <div ref={host} className="flex flex-col gap-1.5 pt-1 pb-1.5">
      {call.calls ? <Wiring calls={call.calls} summary={call.summary} scaleKey={id} /> : <div className="font-mono text-[11px] text-muted-foreground animate-pulse">starting script…</div>}
      {code && <Script id={`tool:${id}:code`} code={code} />}
    </div>
  )
}
