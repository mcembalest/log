// Compact graphical per-owner congestion queues shared by Usage and Explorer (GET /api/usage/congestion).
import { useEffect, useId, useMemo, useState } from "react"
import { AlertTriangle, ArrowRight, ArrowUpRight, CheckCircle2, ChevronDown, ChevronRight, Clock } from "lucide-react"
import { openThread } from "@/components/explorer/types"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"

type OutcomeClass = "success" | "failed" | "asking" | "active" | "unknown"
type DrillStage = "blocker" | "queued" | "running" | "awaiting" | "asking" | "asks"
interface QueueItem { id: string; stage: string; name: string; outcome: string; outcomeClass: OutcomeClass; ageMs: number; attempts: number; deliveryAttempts: number; heavy?: boolean; todo?: string; recordPath?: string; blockedReason?: string }
interface StageBucket { count: number; oldestWaitMs: number | null; items: QueueItem[] }
interface Blocker { id: string; stage: string; name: string; outcome: string; outcomeClass: OutcomeClass; ageMs: number; reason: string; action: string; attempts: number; deliveryAttempts: number; recordPath?: string }
interface OwnerRow {
  ownerKey: string; ownerId: number | null; ownerLabel: string; unowned: boolean; state: "blocked" | "active" | "quiet"; review: "unknown"
  queued: StageBucket; running: StageBucket; awaitingDelivery: StageBucket & { byOutcome: { success: number; failed: number; asking: number; unknown: number } }
  askingOpen: StageBucket; handoffAsks: StageBucket; blockers: Blocker[]; oldestBlocker: Blocker | null
}
export interface CongestionSnapshot {
  at: number
  summary: { owners: number; blockedOwners: number; activeOwners: number; unownedActive: number; queued: number; oldestQueuedMs: number | null; running: number; awaitingDelivery: number; oldestAwaitingDeliveryMs: number | null; handoffAsks: number; oldestHandoffAskMs: number | null; review: "unknown" }
  owners: OwnerRow[]
}

const fmtAge = (ms: number | null | undefined) => {
  if (ms == null || !Number.isFinite(ms)) return "—"
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return h < 48 ? (m % 60 ? `${h}h ${m % 60}m` : `${h}h`) : `${Math.floor(h / 24)}d ${h % 24}h`
}

const TONE: Record<OutcomeClass, string> = {
  failed: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  asking: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  success: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  active: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  unknown: "bg-muted text-muted-foreground",
}

function useCongestion(nonce = 0, enabled = true) {
  const [data, setData] = useState<CongestionSnapshot | null | undefined>(undefined)
  useEffect(() => {
    if (!enabled) return
    let gone = false
    const load = (fresh = false) =>
      fetch(`/api/usage/congestion${fresh ? "?fresh=1" : ""}`)
        .then((r) => (r.ok ? (r.json() as Promise<CongestionSnapshot>) : null))
        .then((v) => !gone && setData(v), () => !gone && setData(null))
    load(nonce > 0)
    const t = setInterval(() => load(false), 20_000)
    return () => { gone = true; clearInterval(t) }
  }, [nonce, enabled])
  return data
}

function PipelineBar({ owner, maxTotal }: { owner: OwnerRow; maxTotal: number }) {
  const w = 132, h = 8, scale = (n: number) => (n > 0 ? Math.max(6, (n / Math.max(1, maxTotal)) * w) : 0)
  const segs = [
    { k: "q", w: scale(owner.queued.count), cls: owner.blockers.some((b) => b.stage === "queued") ? "fill-amber-500" : "fill-slate-400 dark:fill-slate-500", t: `${owner.queued.count} queued` },
    { k: "r", w: scale(owner.running.count), cls: "fill-sky-500", t: `${owner.running.count} running` },
    { k: "df", w: scale(owner.awaitingDelivery.byOutcome.failed), cls: "fill-rose-500", t: `${owner.awaitingDelivery.byOutcome.failed} failed awaiting delivery` },
    { k: "da", w: scale(owner.awaitingDelivery.byOutcome.asking + owner.askingOpen.count), cls: "fill-amber-500", t: `${owner.awaitingDelivery.byOutcome.asking + owner.askingOpen.count} asking` },
    { k: "do", w: scale(owner.awaitingDelivery.byOutcome.success + owner.awaitingDelivery.byOutcome.unknown), cls: owner.state === "blocked" ? "fill-amber-600/80" : "fill-emerald-500/80", t: `${owner.awaitingDelivery.byOutcome.success + owner.awaitingDelivery.byOutcome.unknown} awaiting delivery` },
    { k: "ask", w: scale(owner.handoffAsks.count), cls: "fill-violet-500", t: `${owner.handoffAsks.count} queued handoff asks` },
  ].filter((s) => s.w > 0)
  const raw = segs.reduce((a, b) => a + b.w, 0), shrink = raw > w ? w / raw : 1
  let x = 0
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-2 w-24 shrink-0 overflow-hidden rounded-full bg-muted/80 sm:w-32" role="img" aria-label={`Pipeline: ${owner.queued.count} queued, ${owner.running.count} running, ${owner.awaitingDelivery.count} awaiting delivery, ${owner.handoffAsks.count} handoff asks`}>
      {segs.map((s) => { const sw = s.w * shrink, el = <rect key={s.k} x={x} y={0} width={Math.max(1, sw - 0.75)} height={h} rx={1.5} className={s.cls}><title>{s.t}</title></rect>; x += sw; return el })}
    </svg>
  )
}

function Chip({ label, stage, count, ageMs, tone, active, onClick }: { label: string; stage: DrillStage; count: number; ageMs: number | null; tone: "neutral" | "running" | "warn" | "blocked" | "ask"; active?: boolean; onClick: () => void }) {
  const styles = { neutral: "border-border bg-muted/50 text-foreground hover:bg-muted", running: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300", warn: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300", blocked: "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300", ask: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300" }
  return (
    <button type="button" aria-pressed={!!active} data-congestion-stage={stage} onClick={onClick} className={cn("inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring", active && "ring-1 ring-foreground/40", count === 0 ? "border-border/50 text-muted-foreground/70 hover:text-foreground" : styles[tone])}>
      <span className="font-medium">{label}</span><span>{count}</span>{count > 0 && ageMs != null && <span className="text-[10px] opacity-80">· {fmtAge(ageMs)}</span>}
    </button>
  )
}

function Drilldown({ owner, stage, onStage }: { owner: OwnerRow; stage: DrillStage; onStage: (s: DrillStage) => void }) {
  const tabs: Array<{ id: DrillStage; label: string; n: number }> = [
    ...(owner.blockers.length ? [{ id: "blocker" as const, label: "Oldest blocker", n: owner.blockers.length }] : []),
    { id: "queued", label: "Queued", n: owner.queued.count },
    { id: "running", label: "Running", n: owner.running.count },
    { id: "awaiting", label: "Awaiting delivery", n: owner.awaitingDelivery.count },
    ...(owner.askingOpen.count ? [{ id: "asking" as const, label: "Asking", n: owner.askingOpen.count }] : []),
    ...(owner.handoffAsks.count ? [{ id: "asks" as const, label: "Handoff asks", n: owner.handoffAsks.count }] : []),
  ]
  const cur: DrillStage = stage === "blocker" && !owner.blockers.length ? (owner.awaitingDelivery.count ? "awaiting" : owner.handoffAsks.count ? "asks" : owner.queued.count ? "queued" : "running") : stage
  const items = cur === "queued" ? owner.queued.items : cur === "running" ? owner.running.items : cur === "awaiting" ? owner.awaitingDelivery.items : cur === "asking" ? owner.askingOpen.items : cur === "asks" ? owner.handoffAsks.items : []
  const b = owner.oldestBlocker
  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-border/60 pt-2 text-xs" data-congestion-drilldown={owner.ownerKey}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {tabs.map((t) => (
            <button key={t.id} type="button" onClick={() => onStage(t.id)} className={cn("rounded px-2 py-0.5 text-[11px] tabular-nums", cur === t.id ? "bg-foreground font-medium text-background" : "bg-muted/70 text-muted-foreground hover:text-foreground")}>
              {t.label}{t.n > 0 ? ` (${t.n})` : ""}
            </button>
          ))}
        </div>
        {owner.ownerId != null && (
          <button type="button" onClick={() => openThread(owner.ownerId!)} className="inline-flex items-center gap-1 rounded border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground">
            Open thread <ArrowUpRight className="size-3" />
          </button>
        )}
      </div>
      {cur === "blocker" && b ? (
        <div className="flex flex-col gap-1 rounded-md border border-rose-500/30 bg-rose-500/5 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className={cn("rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase", TONE[b.outcomeClass])}>{b.outcome}</span>
              <span className="break-all font-medium text-foreground">{b.name}</span>
              <span className="font-mono text-[11px] text-muted-foreground">{b.id}</span>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-rose-700 tabular-nums dark:text-rose-300"><Clock className="size-3" /> waiting {fmtAge(b.ageMs)}</span>
          </div>
          <div className="text-muted-foreground">
            <span className="font-medium text-foreground">{b.reason}</span>
            {b.attempts > 1 && <span> · {b.attempts} runs</span>}
            {b.deliveryAttempts > 1 && <span> · {b.deliveryAttempts} delivery tries</span>}
            {b.recordPath && <span className="ml-1 font-mono text-[11px]">· {b.recordPath}</span>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-foreground">
            <span><span className="text-muted-foreground">Next: </span><span className="font-mono">{b.action}</span></span>
            {b.outcomeClass === "asking" && (
              <a href="#todos" className="inline-flex shrink-0 items-center gap-0.5 font-medium text-amber-800 underline decoration-amber-500/50 underline-offset-2 hover:text-foreground dark:text-amber-300">
                Open in Todos <ArrowUpRight className="size-3" />
              </a>
            )}
          </div>
        </div>
      ) : !items.length ? (
        <div className="text-muted-foreground">No items in this stage.</div>
      ) : (
        <ul className="flex flex-col divide-y divide-border/50 rounded-md border border-border/60 bg-background/60">
          {items.slice(0, 8).map((it, idx) => (
            <li key={it.id} className={cn("flex flex-col gap-0.5 px-2.5 py-1.5", idx === 0 && "bg-muted/25")}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {idx === 0 && <span className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Oldest</span>}
                  <span className={cn("rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase", TONE[it.outcomeClass])}>{it.outcome}</span>
                  <span className="truncate font-medium text-foreground">{it.name}</span>
                  <span className="font-mono text-[10px] text-muted-foreground">{it.id}</span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{fmtAge(it.ageMs)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 text-[11px] text-muted-foreground">
                {it.attempts > 1 && <span>{it.attempts} runs</span>}
                {it.deliveryAttempts > 1 && <span>{it.deliveryAttempts} delivery tries</span>}
                {it.heavy && <span>CPU slot</span>}
                {it.todo && <a href="#todos" className="font-mono underline decoration-border underline-offset-2 hover:text-foreground">todo:{it.todo}</a>}
                {it.recordPath && <span className="font-mono">{it.recordPath}</span>}
                {it.blockedReason && <span className="text-rose-700 dark:text-rose-300">{it.blockedReason}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function OwnerQueueRow({
  owner: o,
  maxTotal,
  isOpen,
  expandedStage,
  drilldownId,
  onToggle,
  onStage,
}: {
  owner: OwnerRow
  maxTotal: number
  isOpen: boolean
  expandedStage: DrillStage | null
  drilldownId: string
  onToggle: (o: OwnerRow, stage?: DrillStage) => void
  onStage: (s: DrillStage) => void
}) {
  const ownerAsking = o.askingOpen.count + o.awaitingDelivery.byOutcome.asking
  const askingStage: DrillStage = o.askingOpen.count ? "asking" : "awaiting"
  const dTone = o.awaitingDelivery.byOutcome.failed > 0 ? "blocked" : o.awaitingDelivery.byOutcome.asking > 0 || o.blockers.some((b) => b.stage === "awaiting_delivery") ? "warn" : "neutral"
  return (
    <li className={cn("border-l-2 py-2 pl-2.5", o.state === "blocked" ? "border-l-rose-500" : "border-l-sky-500/70")} data-congestion-owner={o.ownerKey} data-congestion-state={o.state}>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={drilldownId}
              onClick={() => onToggle(o)}
              data-congestion-toggle={o.ownerKey}
              className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded text-left hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {isOpen ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
              <span className="truncate text-xs font-medium text-foreground">{o.ownerLabel}</span>
              {o.unowned && <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300">missing owner</span>}
              {ownerAsking === 0 && (
                <span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium", o.state === "blocked" ? "bg-rose-500/15 text-rose-700 dark:text-rose-300" : "bg-sky-500/12 text-sky-700 dark:text-sky-300")}>
                  {o.state === "blocked" ? "Internal backlog" : "Active"}
                </span>
              )}
            </button>
            {ownerAsking > 0 && (
              <a
                href="#todos"
                data-congestion-owner-asking-link={o.ownerKey}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 hover:bg-amber-500/25 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring dark:text-amber-300"
              >
                Asking · Todos <ArrowUpRight className="size-2.5" aria-hidden />
              </a>
            )}
          </div>
          <PipelineBar owner={o} maxTotal={maxTotal} />
        </div>
        <div className="flex flex-wrap items-center gap-1 pl-5">
          <Chip label="Q" stage="queued" count={o.queued.count} ageMs={o.queued.oldestWaitMs} tone={o.blockers.some((b) => b.stage === "queued") ? "blocked" : "neutral"} active={isOpen && expandedStage === "queued"} onClick={() => onToggle(o, "queued")} />
          <ArrowRight className="size-3 shrink-0 text-muted-foreground/50" aria-hidden />
          <Chip label="R" stage="running" count={o.running.count} ageMs={o.running.oldestWaitMs} tone="running" active={isOpen && expandedStage === "running"} onClick={() => onToggle(o, "running")} />
          <ArrowRight className="size-3 shrink-0 text-muted-foreground/50" aria-hidden />
          <Chip label="Awaiting" stage="awaiting" count={o.awaitingDelivery.count} ageMs={o.awaitingDelivery.oldestWaitMs} tone={dTone} active={isOpen && expandedStage === "awaiting"} onClick={() => onToggle(o, "awaiting")} />
          {o.awaitingDelivery.byOutcome.failed > 0 && <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 tabular-nums dark:text-rose-300">{o.awaitingDelivery.byOutcome.failed} failed</span>}
          {ownerAsking > 0 && (
            <button type="button" aria-pressed={isOpen && expandedStage === askingStage} data-congestion-stage="asking" onClick={() => onToggle(o, askingStage)} className="cursor-pointer rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 tabular-nums hover:bg-amber-500/25 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring dark:text-amber-300">
              {ownerAsking} asking{o.askingOpen.oldestWaitMs != null ? ` · ${fmtAge(o.askingOpen.oldestWaitMs)}` : ""}
            </button>
          )}
          {o.awaitingDelivery.byOutcome.success > 0 && <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] text-emerald-700 tabular-nums dark:text-emerald-300">{o.awaitingDelivery.byOutcome.success} ok</span>}
          {o.handoffAsks.count > 0 && <Chip label="Asks" stage="asks" count={o.handoffAsks.count} ageMs={o.handoffAsks.oldestWaitMs} tone="ask" active={isOpen && expandedStage === "asks"} onClick={() => onToggle(o, "asks")} />}
          <span className="ml-auto text-[10px] text-muted-foreground">Review: unknown</span>
        </div>
        {o.oldestBlocker && !isOpen && (
          <button
            type="button"
            onClick={() => onToggle(o, "blocker")}
            data-congestion-blocker-toggle={o.ownerKey}
            className="block w-full cursor-pointer truncate pl-5 text-left text-[11px] text-rose-700/90 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring dark:text-rose-300/90"
          >
            Oldest blocker: <span className="font-mono">{o.oldestBlocker.id}</span> ({o.oldestBlocker.reason}, {fmtAge(o.oldestBlocker.ageMs)}) — <span className="text-muted-foreground">{o.oldestBlocker.action}</span>
          </button>
        )}
      </div>
      {isOpen && expandedStage && <div id={drilldownId} className="pl-5"><Drilldown owner={o} stage={expandedStage} onStage={onStage} /></div>}
    </li>
  )
}

export function CongestionQueues({ surface, compact = false, nonce = 0, data: injected }: { surface: "usage" | "explorer" | "workers"; compact?: boolean; nonce?: number; data?: CongestionSnapshot | null }) {
  const uid = useId()
  const fetched = useCongestion(nonce, injected === undefined)
  const data = injected !== undefined ? injected : fetched
  const [filter, setFilter] = useState<"all" | "blocked">("all")
  const [expanded, setExpanded] = useState<{ key: string; stage: DrillStage } | null>(null)
  const owners = useMemo(() => (!data ? [] : filter === "blocked" ? data.owners.filter((o) => o.state === "blocked") : data.owners), [data, filter])
  const maxTotal = useMemo(() => Math.max(1, ...owners.map((o) => o.queued.count + o.running.count + o.awaitingDelivery.count + o.askingOpen.count + o.handoffAsks.count)), [owners])
  if (data === undefined) return null
  if (data === null) {
    return (
      <section className={cn("flex items-center justify-between text-xs text-muted-foreground", compact ? "rounded-lg border border-border/70 bg-muted/15 px-3 py-2" : "border-t pt-4")} data-congestion-queues={surface}>
        <span>Owner queues unavailable</span>
      </section>
    )
  }
  const s = data.summary
  const askingCount = data.owners.reduce((n, o) => n + o.askingOpen.count + o.awaitingDelivery.byOutcome.asking, 0)
  const toggle = (o: OwnerRow, stage?: DrillStage) => {
    const next: DrillStage = stage ?? (o.blockers.length ? "blocker" : o.awaitingDelivery.count ? "awaiting" : o.handoffAsks.count ? "asks" : o.queued.count ? "queued" : "running")
    setExpanded((cur) => (cur && cur.key === o.ownerKey && (!stage || cur.stage === next) ? null : { key: o.ownerKey, stage: next }))
  }
  return (
    <section className={cn("flex flex-col gap-2.5", compact ? "rounded-lg border border-border/70 bg-muted/15 px-3 py-2.5" : "border-t pt-4")} data-congestion-queues={surface}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h3 className="text-meta font-medium tracking-wide text-muted-foreground uppercase">Owner queues</h3>
          {s.owners === 0 ? (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><CheckCircle2 className="size-3.5 text-emerald-500" /> All clear</span>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
              {s.blockedOwners > 0 && (
                <span
                  className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-2 py-0.5 font-medium text-rose-700 dark:text-rose-300"
                  title="Internal owner delivery or queue backlog — user-actionable blockers route to Todos."
                  data-congestion-blocked-count
                >
                  <AlertTriangle className="size-3" /> {s.blockedOwners} internal backlog
                </span>
              )}
              {askingCount > 0 && (
                <a
                  href="#todos"
                  className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
                  data-congestion-asking-link
                >
                  {askingCount} asking · Todos <ArrowUpRight className="size-3" />
                </a>
              )}
              {s.activeOwners > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/12 px-2 py-0.5 font-medium text-sky-700 dark:text-sky-300" data-congestion-active-count><span className="size-1.5 animate-pulse rounded-full bg-sky-500" /> {s.activeOwners} active</span>}
              {s.unownedActive > 0 && <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-800 dark:text-amber-300">{s.unownedActive} unowned</span>}
            </div>
          )}
          <span className="text-[11px] text-muted-foreground" title="No explicit owner acknowledgement field exists; approval is never inferred from told or closed." data-congestion-review-label>Review: unknown</span>
          {s.blockedOwners > 0 && askingCount === 0 && (
            <a href="#todos" className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground">
              User blockers go to Todos <ArrowUpRight className="size-3" />
            </a>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="hidden text-[11px] text-muted-foreground tabular-nums sm:inline">
            Q {s.queued}{s.oldestQueuedMs != null ? ` (${fmtAge(s.oldestQueuedMs)})` : ""} → R {s.running} → D {s.awaitingDelivery}{s.oldestAwaitingDeliveryMs != null ? ` (${fmtAge(s.oldestAwaitingDeliveryMs)})` : ""}{s.handoffAsks > 0 ? ` · Asks ${s.handoffAsks} (${fmtAge(s.oldestHandoffAskMs)})` : ""}
          </span>
          {s.blockedOwners > 0 && s.activeOwners > 0 && (
            <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={filter} onValueChange={(v) => v && setFilter(v as "all" | "blocked")} className="[&_button]:h-6 [&_button]:px-2 [&_button]:text-[11px]" aria-label="Filter owner queues">
              <ToggleGroupItem value="all">All ({s.owners})</ToggleGroupItem>
              <ToggleGroupItem value="blocked">Blocked ({s.blockedOwners})</ToggleGroupItem>
            </ToggleGroup>
          )}
        </div>
      </div>
      {!owners.length ? (
        <div className="text-xs text-muted-foreground">No queued, running, undelivered jobs, or queued asks.</div>
      ) : (
        <ul className="flex flex-col divide-y divide-border/50">
          {owners.map((o) => {
            const isOpen = expanded?.key === o.ownerKey
            const drilldownId = `${uid}-${o.ownerKey.replace(/[^a-zA-Z0-9_-]/g, "-")}`
            return (
              <OwnerQueueRow
                key={o.ownerKey}
                owner={o}
                maxTotal={maxTotal}
                isOpen={isOpen}
                expandedStage={isOpen ? expanded.stage : null}
                drilldownId={drilldownId}
                onToggle={toggle}
                onStage={(s) => setExpanded({ key: o.ownerKey, stage: s })}
              />
            )
          })}
        </ul>
      )}
    </section>
  )
}
