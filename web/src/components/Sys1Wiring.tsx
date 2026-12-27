// Nested System One (calibrated Markov kernel K : X -> Delta(Y)) fan-out & aggregation wiring diagram
// inside Codemode's monoidal string diagram. Collapses homogeneous parallel `models.classify` waves
// (even across concurrency slots) into a single ASIC compound box showing:
//   input fan-out (⊗ ×N) -> per-question calibrated distribution bars (choice / bool / score) + Chow
//   uncertainty counts -> aggregated fan-in output wire -> downstream SQL/write morphisms.
import { useId } from "react"
import { cn } from "cn"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { lodStrokeBoost, type CircuitLod } from "@/lib/circuit-subgraph"

export type Sys1QuestionMeta = {
  type: "choice" | "score" | "bool"
  instructions?: string
  labels?: string[]
}

export type Sys1AnswerItem = {
  type: "choice" | "score" | "bool"
  choice?: string
  probability?: number
  score?: number
  confidence?: number
  probabilities?: Record<string, number>
}

export type Sys1CallInfo = {
  model: string
  hasImages: boolean
  imageCount: number
  stateBytes: number
  statePreview?: string
  inputTokens?: number
  costUsd?: number
  questions: Record<string, Sys1QuestionMeta>
  answers?: Record<string, Sys1AnswerItem>
}

export type Sys1HeadAgg = {
  id: string
  type: "choice" | "score" | "bool"
  instructions?: string
  labels: string[]
  answered: number
  // choice: count & mean prob per label
  counts: Record<string, number>
  meanProbs: Record<string, number>
  // bool: true count & mean P(true)
  trueCount: number
  meanBool: number
  // score: level histogram & mean score
  scoreCounts: number[]
  meanScore: number
  meanConf?: number
  uncertainCount: number
  uncertainSamples: { preview: string; summary: string }[]
}

export type Sys1FanoutItem = {
  id: number
  status: "running" | "parked" | "ok" | "error" | "cancelled"
  durationMs?: number
  start?: number
  end?: number
  outputBytes?: number
  sys1: Sys1CallInfo
}

export type Sys1Fanout = {
  model: string
  count: number
  okCount: number
  errCount: number
  runningCount: number
  concurrency: number
  totalInputTokens: number
  totalCostUsd: number
  totalImages: number
  totalStateBytes: number
  avgMs?: number
  p50Ms?: number
  p95Ms?: number
  routedAuto: number
  routedSys2: number
  overallConf?: number
  heads: Sys1HeadAgg[]
  items?: Sys1FanoutItem[]
}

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

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(1, n - 1))}…`)

const fmtMs = (ms?: number) => {
  if (ms === undefined) return ""
  if (ms < 1) return "<1 ms"
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)} s`
}

const fmtTok = (n: number) => {
  if (n < 1000) return `${n}`
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

const fmtUsd = (u: number) => {
  if (u <= 0) return "$0"
  if (u < 0.001) return `$${u.toFixed(4)}`
  if (u < 0.1) return `$${u.toFixed(3)}`
  return `$${u.toFixed(2)}`
}

// Calibrated choice segments: one accent (model intelligence), ranked by opacity instead of a rainbow palette.
const CHOICE_OPACITY = [0.9, 0.64, 0.44, 0.3, 0.2, 0.12]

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

function headGrid(nHeads: number, boxW: number) {
  const innerW = Math.max(140, boxW - PAD_X * 2)
  const cols = Math.max(1, Math.min(nHeads, Math.floor((innerW + COL_GAP) / (MIN_HEAD_W + COL_GAP))))
  const rows = Math.max(1, Math.ceil(nHeads / cols))
  const cellW = Math.min(MAX_HEAD_W, (innerW - COL_GAP * (cols - 1)) / cols)
  return { cols, rows, cellW }
}

export function sys1CompoundHeight(fan: Sys1Fanout, boxW = 480): number {
  const { rows } = headGrid(Math.max(1, fan.heads.length), boxW)
  const hasRoute = fan.routedAuto + fan.routedSys2 > 0
  return HEADER_H + FAN_H + rows * HEAD_H + Math.max(0, rows - 1) * ROW_GAP + FAN_H + (hasRoute ? ROUTE_H : 0) + FOOTER_H + 8
}

function HeadPopover({ head, fan, children }: { head: Sys1HeadAgg; fan: Sys1Fanout; children: React.ReactNode }) {
  const sortedLabels =
    head.type === "choice"
      ? [...head.labels].sort((a, b) => (head.counts[b] ?? 0) - (head.counts[a] ?? 0))
      : head.labels

  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="log-circuit w-80 max-w-[calc(100vw-2rem)] text-xs" align="start">
        <div className="flex items-center gap-1.5 pb-1" data-role="sys1">
          <span className="cx-bg-accent-soft cx-c-accent cx-radius-inner inline-flex h-4 items-center px-1.5 font-mono text-[10px] font-semibold">
            {head.type}
          </span>
          <span className="font-mono font-semibold">{head.id}</span>
          <span className="ml-auto font-mono text-[10px] tabular-nums text-muted-foreground">
            {head.answered}/{fan.count} answered
          </span>
        </div>
        {head.instructions && <p className="pb-1.5 text-[11px] leading-snug text-muted-foreground">{head.instructions}</p>}

        {head.type === "choice" && (
          <div className="space-y-1 pb-1.5">
            {sortedLabels.map((lbl, idx) => {
              const cnt = head.counts[lbl] ?? 0
              const pct = head.answered > 0 ? Math.round((cnt / head.answered) * 100) : 0
              const mp = Math.round((head.meanProbs[lbl] ?? 0) * 100)
              return (
                <div key={lbl} className="flex items-center gap-1.5 font-mono text-[10.5px]">
                  <span className="cx-bg-accent size-2 shrink-0 rounded-full" style={{ opacity: CHOICE_OPACITY[idx % CHOICE_OPACITY.length] }} />
                  <span className="cx-primary truncate font-medium">{lbl}</span>
                  <span className="cx-metrics ml-auto text-muted-foreground">
                    <span>{cnt}</span>
                    <span>{pct}%</span>
                    <span>μp {mp}%</span>
                  </span>
                </div>
              )
            })}
          </div>
        )}

        {head.type === "bool" && (
          <div className="space-y-0.5 pb-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">
            <div className="cx-row">
              <span className="cx-primary">true</span>
              <span className="cx-metric cx-metrics">
                <span className="text-foreground font-medium">
                  {head.trueCount}/{head.answered}
                </span>
                <span>{head.answered > 0 ? Math.round((head.trueCount / head.answered) * 100) : 0}%</span>
              </span>
            </div>
            <div className="cx-row">
              <span className="cx-primary">mean P(true)</span>
              <span className="cx-metric text-foreground font-medium">{(head.meanBool * 100).toFixed(1)}%</span>
            </div>
          </div>
        )}

        {head.type === "score" && (
          <div className="space-y-0.5 pb-1.5 font-mono text-[10.5px] tabular-nums">
            <div className="text-muted-foreground">
              mean score: <span className="text-foreground font-medium">{head.meanScore.toFixed(2)}</span> / {Math.max(1, head.labels.length - 1)}
            </div>
            {head.labels.map((lbl, i) => (
              <div key={i} className="flex items-center gap-1.5 text-muted-foreground">
                <span className="w-4">{i}</span>
                <span className="truncate">{lbl}</span>
                <span className="ml-auto">{head.scoreCounts[i] ?? 0}</span>
              </div>
            ))}
          </div>
        )}

        {head.uncertainCount > 0 && (
          <div className="mt-1 border-t border-border/60 pt-1.5">
            <div className="cx-c-alert pb-1 font-mono text-[10px] font-medium">
              ⚠ {head.uncertainCount} uncertain (Chow Sys2 escalation candidates)
            </div>
            <div className="space-y-0.5 font-mono text-[10px] text-muted-foreground">
              {head.uncertainSamples.map((s, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <span className="truncate">{s.preview}</span>
                  <span className="ml-auto shrink-0 text-foreground">{s.summary}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function Sys1FanoutBox({
  fan,
  x,
  y,
  w,
  h,
  wallMs,
  barFrac,
  bad,
  running,
  lod = "full",
  renderScale = 1,
  onHeaderPopover,
}: {
  fan: Sys1Fanout
  x: number
  y: number
  w: number
  h: number
  wallMs?: number
  barFrac: number
  bad?: boolean
  running?: boolean
  /** Below full LOD every head card, distribution bar and Chow highlight stays; only micro-text is dropped */
  lod?: CircuitLod
  renderScale?: number
  onHeaderPopover: (node: React.ReactNode) => React.ReactNode
}) {
  const sb = lodStrokeBoost(lod, renderScale)
  const full = lod === "full"
  const schematic = lod === "schematic"
  const clipPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "")
  const innerW = Math.max(12, w - 16)
  const barW = barFrac > 0 ? Math.max(3, barFrac * innerW) : 0
  const cx = x + w / 2

  const nHeads = fan.heads.length
  const { cols, rows, cellW } = headGrid(Math.max(1, nHeads), w)
  const gridTop = y + HEADER_H + FAN_H

  const sig = `${fan.totalImages > 0 ? "Img+" : ""}State[${fan.count}] → Δ(Y)[${fan.count * Math.max(1, nHeads)}]`
  // Spatial header annotation: wall / latency primary bits left, token / cost / parallelism metrics right-aligned.
  const metaLeftBits = [
    running ? `${fan.okCount}/${fan.count} running…` : fmtMs(wallMs),
    fan.count > 1 && fan.p50Ms !== undefined ? `p50 ${fmtMs(fan.p50Ms)}` : "",
    fan.count > 1 && fan.p50Ms !== undefined && fan.p95Ms !== undefined && fan.p95Ms > fan.p50Ms * 1.15 ? `p95 ${fmtMs(fan.p95Ms)}` : "",
  ].filter(Boolean)
  const metaRightBits = [
    fan.totalInputTokens > 0 ? `${fmtTok(fan.totalInputTokens)} in` : "",
    "0 out",
    fan.totalCostUsd > 0 ? fmtUsd(fan.totalCostUsd) : "",
    fan.concurrency > 1 ? `${fan.concurrency}× par` : "",
    fan.totalImages > 0 ? `${fan.totalImages} imgs` : "",
  ].filter(Boolean)
  const metaBudget = Math.max(12, Math.floor((w - 20) / 5.2))
  const metaRight = fitBits(metaRightBits, Math.floor(metaBudget * 0.55))
  const metaLeft = fitBits(metaLeftBits, Math.max(4, metaBudget - bitsLen(metaRight) - 3))

  // Compute placed head boxes
  const placedHeads = fan.heads.map((head, idx) => {
    const r = Math.floor(idx / cols)
    const c = idx % cols
    const rowItems = Math.min(cols, nHeads - r * cols)
    const rowW = rowItems * cellW + (rowItems - 1) * COL_GAP
    const rowX0 = cx - rowW / 2
    const hx = rowX0 + c * (cellW + COL_GAP)
    const hy = gridTop + r * (HEAD_H + ROW_GAP)
    return { head, x: hx, y: hy, w: cellW, h: HEAD_H, r }
  })

  const routedTotal = fan.routedAuto + fan.routedSys2
  const busTopY = y + HEADER_H + 3
  const busBotY = h + y - (routedTotal > 0 ? ROUTE_H + 9 : 9)

  return (
    <g data-role="sys1" data-lod={lod} className={cn(bad && "cx-c-alert", running && "animate-pulse")}>
      {/* Opaque card base so stacked depth plates behind this card occlude cleanly */}
      <rect x={x + 0.75} y={y + 0.75} width={w - 1.5} height={h - 1.5} rx={9} className="cx-node fill-background" />
      {/* Compound outer System One ASIC morphism frame */}
      <rect
        x={x + 0.75}
        y={y + 0.75}
        width={w - 1.5}
        height={h - 1.5}
        rx={9}
        className={cn("cx-node", bad ? "cx-f-alert" : "cx-f-role", running && !bad && "cx-s-accent")}
        fillOpacity={bad ? 0.06 : 0.045}
        stroke="currentColor"
        strokeOpacity={bad ? 0.8 : 0.42}
        strokeWidth={1.25 * sb}
        strokeDasharray={running ? `${4 * sb} ${3 * sb}` : undefined}
      />
      {/* Left accent rail (model intelligence) */}
      <rect
        x={x + 1.5}
        y={schematic ? y + 4 : y + 7}
        width={schematic ? 3.6 : 2.5}
        height={schematic ? HEADER_H - 6 : HEADER_H - 12}
        rx={1.25}
        className={bad ? "cx-f-alert" : "cx-f-role"}
        fillOpacity={bad ? 1 : 0.85}
      />
      {/* Header divider + live churn progress hairline */}
      <line x1={x + 8} y1={y + HEADER_H} x2={x + w - 8} y2={y + HEADER_H} stroke="currentColor" strokeOpacity={0.12} strokeWidth={1} />
      {running && fan.count > 0 && (
        <rect
          x={x + 8}
          y={y + HEADER_H - 1.5}
          width={Math.max(10, ((w - 16) * Math.max(fan.okCount, 0.25)) / Math.max(1, fan.count))}
          height={2.5}
          rx={1.25}
          className="cx-f-accent cm-stream-bar"
          style={{ transition: "width 220ms ease" }}
        />
      )}

      {/* Clickable header opening the call Popover */}
      {onHeaderPopover(
        <g role="button" tabIndex={0} className="cursor-pointer outline-none">
          <rect x={x + 4} y={y + 2} width={w - 8} height={HEADER_H - 3} rx={6} fill="transparent" />
          {full ? (
            <polygon
              points={`${x + 12},${y + 9} ${x + 15.5},${y + 12.5} ${x + 12},${y + 16} ${x + 8.5},${y + 12.5}`}
              className="cx-f-role"
            />
          ) : (
            <polygon
              points={`${x + 14},${y + HEADER_H / 2 - 6.5} ${x + 20.5},${y + HEADER_H / 2} ${x + 14},${y + HEADER_H / 2 + 6.5} ${x + 7.5},${y + HEADER_H / 2}`}
              className="cx-f-role"
            />
          )}
          <text
            x={full ? x + 20 : x + 26}
            y={full ? y + 15.5 : y + HEADER_H / 2 + (schematic ? 6.5 : 4.5)}
            fill="currentColor"
            fontSize={full ? 11 : schematic ? 18 : 12.5}
            fontWeight={schematic ? 800 : 600}
            className="font-mono"
          >
            {schematic ? "S1" : "sys1"}
          </text>
          {full && w - 58 - sig.length * 5.4 - 16 >= 26 && (
            <SpacedText
              bits={fitBits([fan.model, `×${fan.count}`], Math.max(4, Math.floor((w - 58 - sig.length * 5.4 - 16) / 5.2)))}
              gap={6}
              x={x + 54}
              y={y + 15}
              fill="currentColor"
              fillOpacity={0.55}
              fontSize={8.5}
              className="font-mono"
            />
          )}
          {!schematic && (
            <text x={x + w - 9} y={full ? y + 15 : y + HEADER_H / 2 + 3.2} textAnchor="end" fill="currentColor" fillOpacity={0.6} fontSize={8.8} className="font-mono">
              {sig}
            </text>
          )}
          {full && metaLeft.length > 0 && (
            <SpacedText bits={metaLeft} gap={7} x={x + 10} y={y + 28} fill="currentColor" fillOpacity={0.58} fontSize={8.6} className="font-mono tabular-nums" />
          )}
          {full && metaRight.length > 0 && (
            <SpacedText bits={metaRight} gap={7} x={x + w - 9} y={y + 28} textAnchor="end" fill="currentColor" fillOpacity={0.5} fontSize={8.6} className="font-mono tabular-nums" />
          )}
        </g>,
      )}

      {/* Top fan-out wires (⊗ ×N) and bottom fan-in wires; live animated pulses when churning */}
      <g fill="none" strokeLinecap="round">
        {(() => {
          const sw = Math.min(2.8, 1.1 + Math.log10(fan.count + 1) * 0.8) * sb
          const els: React.ReactNode[] = []
          for (const p of placedHeads) {
            if (p.r === 0) {
              const tx = p.x + p.w / 2
              const d = `M${cx} ${busTopY} C${cx} ${busTopY + FAN_H * 0.65} ${tx} ${p.y - FAN_H * 0.55} ${tx} ${p.y}`
              els.push(
                <path key={`in-${p.head.id}`} d={d} className="cx-s-role" strokeOpacity={0.4} strokeWidth={sw} />,
              )
              if (running || fan.count >= 4) {
                els.push(
                  <path
                    key={`in-flow-${p.head.id}`}
                    d={d}
                    className={cn(
                      "cx-s-accent",
                      running ? "cm-wire-flow-fast opacity-90" : "cm-wire-flow opacity-25",
                    )}
                    strokeWidth={Math.max(1.3, sw * 0.85)}
                  />,
                )
              }
            }
            if (p.r === rows - 1) {
              const bx = p.x + p.w / 2
              const by = p.y + p.h
              const d = `M${bx} ${by} C${bx} ${by + FAN_H * 0.65} ${cx} ${busBotY - FAN_H * 0.55} ${cx} ${busBotY}`
              els.push(
                <path key={`out-${p.head.id}`} d={d} className="cx-s-role" strokeOpacity={0.45} strokeWidth={sw} />,
              )
              if (running) {
                els.push(
                  <path
                    key={`out-flow-${p.head.id}`}
                    d={d}
                    className="cx-s-accent cm-wire-flow-fast opacity-85"
                    strokeWidth={Math.max(1.3, sw * 0.85)}
                  />,
                )
              }
            }
          }
          if (rows > 1) {
            for (let r = 0; r < rows - 1; r++) {
              const yA = gridTop + r * (HEAD_H + ROW_GAP) + HEAD_H
              const yB = gridTop + (r + 1) * (HEAD_H + ROW_GAP)
              els.push(
                <line key={`row-${r}`} x1={cx} y1={yA} x2={cx} y2={yB} className="cx-s-role" strokeOpacity={0.45} strokeWidth={sw} />,
              )
            }
          }
          return els
        })()}
      </g>

      {/* Fan-out pill badge (⊗ ×N) */}
      {fan.count > 1 && !schematic && (
        <g>
          <rect
            x={cx - 24}
            y={busTopY + 1}
            width={48}
            height={11.5}
            rx={3.5}
            className="cx-f-surface cx-s-role cx-inner"
            fillOpacity={0.95}
            strokeOpacity={0.35}
            strokeWidth={0.8}
          />
          <text x={cx} y={busTopY + 9.2} textAnchor="middle" fontSize={7.8} fontWeight={600} className="cx-f-role font-mono tabular-nums">
            ⊗ ×{fan.count}
          </text>
        </g>
      )}

      {/* Clip paths for each question head card */}
      <defs>
        {placedHeads.map((p) => (
          <clipPath key={p.head.id} id={`${clipPrefix}-${p.head.id}`}>
            <rect x={p.x + 1} y={p.y + 1} width={Math.max(1, p.w - 2)} height={Math.max(1, p.h - 2)} rx={5} />
          </clipPath>
        ))}
      </defs>

      {/* Per-question head aggregation cards */}
      {placedHeads.map(({ head, x: hx, y: hy, w: hw, h: hh }) => {
        const barX = hx + 7
        const barMaxW = Math.max(20, hw - 14)
        const barY = schematic ? hy + 26 : full ? hy + 23 : hy + 25
        const barH = schematic ? 18 : full ? 9 : 14
        const maxChars = Math.max(8, Math.floor((hw - 16) / 5.2))

        // Choice segments sorted by frequency
        const sortedChoices =
          head.type === "choice"
            ? [...head.labels].sort((a, b) => (head.counts[b] ?? 0) - (head.counts[a] ?? 0))
            : []
        let segX = barX
        const choiceSegs = sortedChoices.map((lbl, idx) => {
          const frac = head.answered > 0 ? (head.counts[lbl] ?? 0) / head.answered : 0
          const sw = frac * barMaxW
          const sx = segX
          segX += sw
          return { lbl, frac, sx, sw, opacity: CHOICE_OPACITY[idx % CHOICE_OPACITY.length] }
        })

        // Bottom caption summary: primary bits left, tabular metric right-aligned at the card edge
        let bottomLeft: string[] = []
        let bottomRight = ""
        if (head.type === "choice") {
          const topBits = sortedChoices
            .filter((l) => (head.counts[l] ?? 0) > 0)
            .slice(0, 3)
            .map((l) => `${l} ${Math.round(((head.counts[l] ?? 0) / Math.max(1, head.answered)) * 100)}%`)
          bottomLeft = topBits.length ? topBits : ["pending…"]
        } else if (head.type === "bool") {
          const pct = head.answered > 0 ? Math.round((head.trueCount / head.answered) * 100) : 0
          bottomLeft = [`true ${pct}%`, `${head.trueCount}/${head.answered}`]
          bottomRight = `μ=${head.meanBool.toFixed(2)}`
        } else {
          bottomLeft = [`μ=${head.meanScore.toFixed(2)} / ${Math.max(1, head.labels.length - 1)}`]
          bottomRight = head.meanConf !== undefined ? `conf ${Math.round(head.meanConf * 100)}%` : ""
        }
        const rightFits = !!bottomRight && bottomRight.length + 6 <= maxChars
        const bottomLeftFit = fitBits(bottomLeft, rightFits ? maxChars - bottomRight.length - 2 : maxChars)
        const tip = [`${head.id} (${head.type})`, ...bottomLeft, bottomRight].filter(Boolean).join("\n")

        const badgeKind = head.type === "choice" ? "Δ" : head.type === "bool" ? "P" : "S"
        const maxScoreCount = Math.max(1, ...head.scoreCounts)

        return (
          <HeadPopover key={head.id} head={head} fan={fan}>
            <g role="button" tabIndex={0} className="group cursor-pointer outline-none">
              <title>{tip}</title>
              <rect
                x={hx}
                y={hy}
                width={hw}
                height={hh}
                rx={6}
                className={cn(
                  "cx-chip cx-f-surface transition-colors cx-hover-accent-soft",
                  !full && head.uncertainCount > 0 ? "cx-s-alert" : "cx-s-role",
                )}
                fillOpacity={0.85}
                strokeOpacity={!full && head.uncertainCount > 0 ? 0.8 : 0.42}
                strokeWidth={(!full && head.uncertainCount > 0 ? 1.5 : 1.1) * sb}
              />
              <g clipPath={`url(#${clipPrefix}-${head.id})`}>
                {/* Symbol badge */}
                <rect x={hx + 5} y={hy + 4.5} width={schematic ? 18 : 14} height={schematic ? 18 : 14} rx={3} className="cx-f-role cx-inner" fillOpacity={0.18} />
                <text
                  x={hx + (schematic ? 14 : 12)}
                  y={hy + (schematic ? 18 : 14.5)}
                  textAnchor="middle"
                  fontSize={schematic ? 13 : 9.5}
                  fontWeight={700}
                  className="cx-f-role font-mono"
                >
                  {badgeKind}
                </text>
                {/* Head name */}
                {!schematic && (
                  <text x={hx + 23} y={hy + (full ? 14.5 : 15.5)} fill="currentColor" fillOpacity={0.9} fontSize={full ? 9.2 : 11} fontWeight={600} className="font-mono">
                    {cut(head.id, full ? Math.max(5, maxChars - 8) : Math.max(4, Math.floor((hw - 34) / 6.4)))}
                  </text>
                )}
                {/* Chow uncertainty marker (vector, no micro-text) below full detail */}
                {!full && head.uncertainCount > 0 && (
                  <circle cx={hx + hw - 9} cy={hy + 11.5} r={schematic ? 4.5 : 3.5} className="cx-f-alert" />
                )}
                {/* Mean confidence & Chow uncertainty badge (top right) */}
                {!full ? null : head.uncertainCount > 0 ? (
                  <text x={hx + hw - 6} y={hy + 14.2} textAnchor="end" fontSize={7.8} fontWeight={600} className="font-mono tabular-nums">
                    {head.meanConf !== undefined && hw >= 170 && (
                      <tspan className="cx-f-muted" fontWeight={500}>
                        {Math.round(head.meanConf * 100)}%
                      </tspan>
                    )}
                    <tspan className="cx-f-alert" dx={head.meanConf !== undefined && hw >= 170 ? 6 : undefined}>
                      ⚠ {head.uncertainCount}
                    </tspan>
                  </text>
                ) : head.meanConf !== undefined ? (
                  <text x={hx + hw - 6} y={hy + 14.2} textAnchor="end" fill="currentColor" fillOpacity={0.52} fontSize={7.8} className="font-mono tabular-nums">
                    μ {Math.round(head.meanConf * 100)}%
                  </text>
                ) : null}

                {/* Distribution visualization bar */}
                {head.type === "choice" && (
                  <g>
                    <rect x={barX} y={barY} width={barMaxW} height={barH} rx={2.5} fill="currentColor" fillOpacity={0.08} />
                    {choiceSegs.map((seg) =>
                      seg.sw > 0.5 ? (
                        <rect key={seg.lbl} x={seg.sx} y={barY} width={Math.max(1.5, seg.sw - 0.6)} height={barH} rx={1.5} className="cx-f-role" fillOpacity={seg.opacity} />
                      ) : null,
                    )}
                  </g>
                )}

                {head.type === "bool" && (
                  <g>
                    <rect x={barX} y={barY} width={barMaxW} height={barH} rx={2.5} fill="currentColor" fillOpacity={0.08} />
                    <rect
                      x={barX}
                      y={barY}
                      width={Math.max(2, head.meanBool * barMaxW)}
                      height={barH}
                      rx={2.5}
                      className="cx-f-role"
                      fillOpacity={0.8}
                    />
                    {/* 0.5 threshold hairline */}
                    <line x1={barX + barMaxW / 2} y1={barY - 1} x2={barX + barMaxW / 2} y2={barY + barH + 1} stroke="currentColor" strokeOpacity={0.35} strokeWidth={0.8} strokeDasharray="1.5 1.5" />
                  </g>
                )}

                {head.type === "score" && (
                  <g>
                    {head.scoreCounts.map((cnt, i) => {
                      const nBins = head.scoreCounts.length
                      const gap = 2
                      const bw = Math.max(4, (barMaxW - gap * (nBins - 1)) / nBins)
                      const bh = Math.max(1.5, (cnt / maxScoreCount) * (barH + 2))
                      return (
                        <rect
                          key={i}
                          x={barX + i * (bw + gap)}
                          y={barY + barH + 1 - bh}
                          width={bw}
                          height={bh}
                          rx={1.5}
                          className={cnt > 0 ? "cx-f-role" : "fill-foreground/10"}
                          fillOpacity={cnt > 0 ? 0.8 : undefined}
                        />
                      )
                    })}
                  </g>
                )}

                {/* Aggregated summary micro-line */}
                {full && bottomLeftFit.length > 0 && (
                  <SpacedText bits={bottomLeftFit} gap={6} x={hx + 7} y={hy + 45.5} fill="currentColor" fillOpacity={0.62} fontSize={7.9} className="font-mono tabular-nums" />
                )}
                {full && rightFits && (
                  <text x={hx + hw - 7} y={hy + 45.5} textAnchor="end" fill="currentColor" fillOpacity={0.5} fontSize={7.9} className="font-mono tabular-nums">
                    {bottomRight}
                  </text>
                )}
              </g>
            </g>
          </HeadPopover>
        )
      })}

      {/* Inline Chow confidence & routing flow strip (Sys1 auto-resolved vs Sys2 escalation) */}
      {routedTotal > 0 && (() => {
        const ry = y + h - ROUTE_H - 9
        const autoFrac = fan.routedAuto / routedTotal
        const autoPct = Math.round(autoFrac * 100)
        const escPct = 100 - autoPct
        const routeBarH = full ? 3.5 : 7
        const rBarW = Math.max(20, innerW)
        const autoW = autoFrac * rBarW
        // Spatial routing annotation: auto (accent) and Sys2 escalation (alert) left, mean confidence right-aligned.
        const routeBudget = Math.max(14, Math.floor(innerW / 5))
        const confStr = fan.overallConf !== undefined ? `μconf ${Math.round(fan.overallConf * 100)}%` : ""
        const autoStr = fan.routedSys2 > 0 ? `✓ ${fan.routedAuto} auto (${autoPct}%)` : `✓ ${fan.routedAuto}/${routedTotal} auto-resolved (100%)`
        const escStr = fan.routedSys2 > 0 ? `⚠ ${fan.routedSys2} → Sys2 (${escPct}%)` : ""
        const confFits = !!confStr && autoStr.length + confStr.length + 2 <= routeBudget
        const leftBudget = confFits ? routeBudget - confStr.length - 2 : routeBudget
        const escBudget = leftBudget - Math.min(autoStr.length, leftBudget) - 2
        const escShown = escStr && escBudget >= 6 ? cut(escStr, escBudget) : ""
        return (
          <g>
            <rect x={x + 8} y={ry + 1} width={rBarW} height={routeBarH} rx={1.75} className="fill-foreground/10" />
            {autoW > 0.5 && (
              <rect x={x + 8} y={ry + 1} width={Math.max(2, autoW)} height={routeBarH} rx={1.75} className="cx-f-accent" fillOpacity={0.8} />
            )}
            {fan.routedSys2 > 0 && (
              <rect
                x={x + 8 + autoW + 0.8}
                y={ry + 1}
                width={Math.max(2, rBarW - autoW - 0.8)}
                height={routeBarH}
                rx={1.75}
                className="cx-f-alert"
                fillOpacity={0.85}
              />
            )}
            {full && (
              <text x={x + 8} y={ry + 14.5} fill="currentColor" fillOpacity={0.68} fontSize={8.1} className="font-mono tabular-nums">
                <tspan>{cut(autoStr, leftBudget)}</tspan>
                {escShown && (
                  <tspan dx={8} className="cx-f-alert">
                    {escShown}
                  </tspan>
                )}
              </text>
            )}
            {full && confFits && (
              <text x={x + 8 + rBarW} y={ry + 14.5} textAnchor="end" fill="currentColor" fillOpacity={0.55} fontSize={8.1} className="font-mono tabular-nums">
                {confStr}
              </text>
            )}
          </g>
        )
      })()}

      {/* Outer globally-scaled latency bar flush along compound box bottom */}
      <rect x={x + 8} y={y + h - 6} width={innerW} height={2.8} rx={1.4} fill="currentColor" fillOpacity={0.1} />
      {barW > 0 && (
        <rect
          x={x + 8}
          y={y + h - 6}
          width={barW}
          height={2.8}
          rx={1.4}
          className={bad ? "cx-f-alert" : "cx-f-role"}
          fillOpacity={bad ? 1 : 0.8}
        />
      )}
    </g>
  )
}
