// The Atlas: all of the user's work, spend, mail and accumulated knowledge in Log at once.
// One window of time (24h, 7d, 30d) from GET /api/explorer/atlas (explorer/atlas.ts).
// Pure layout adapts smoothly from phone (single column + bottom sheet) to desktop (split master-detail with
// live System Overview: waiting gates, mail flows and shared knowledge bridges, or the selected thread's dossier).
import { ArrowUpRight, Search, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Num } from "@/components/Num"
import { serviceOrder, serviceUp, useServices, type ServicesData } from "@/components/services/Day"
import { openModal } from "@/lib/modals"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"

type Todo = { id: string; text: string; gate?: true }
type Thread = {
  id: number
  title: string
  home: number | null
  room: boolean
  type?: string
  path?: string
  todos: Todo[]
  asks: number
  keys: number
  jobs: { n: number; usd: number }
  usd: number
  turns?: number
  lastAt?: number | null
  said: number
  knows: string[]
  spark: number[]
}
type Knowledge = { topic: string; threads: number[] }
type AtlasData = {
  since: number
  days: number
  threads: Thread[]
  edges: { from: number; to: number; n: number }[]
  topics: number
  knowledge?: Knowledge[]
}

const cache = new Map<number, AtlasData>()
const usd = (n: number) => (n >= 10 ? `$${Math.round(n)}` : n >= 0.05 ? `$${n.toFixed(2)}` : "")
const moved = (t: Thread) => t.usd >= 0.05 || t.said > 0 || t.todos.length > 0 || (t.turns ?? 0) > 0
const ago = (ts?: number | null) => {
  if (!ts) return ""
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 90) return "just now"
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}
const liveNow = (ts?: number | null) => !!ts && Date.now() - ts < 30 * 60_000

// Pure room grouping & filtering (UI = f(props): no side effects, testable independently).
function buildGroups(a: AtlasData, all: boolean, query: string, gatedOnly: boolean, topicFilter: string | undefined) {
  const q = query.trim().toLowerCase()
  const byId = new Map(a.threads.map((t) => [t.id, t]))
  const topicSet = topicFilter ? new Set(a.knowledge?.find((k) => k.topic === topicFilter)?.threads ?? []) : undefined
  const path = (id: number): string[] => {
    const out: string[] = []
    for (let r = byId.get(id); r && out.length < 4; r = r.home != null && r.home !== r.id ? byId.get(r.home) : undefined) out.unshift(r.title)
    return out
  }
  const matches = (t: Thread) => {
    if (gatedOnly && !t.todos.some((x) => x.gate)) return false
    if (topicSet && !topicSet.has(t.id)) return false
    if (!q) return true
    return (
      t.title.toLowerCase().includes(q) ||
      t.todos.some((x) => x.text.toLowerCase().includes(q)) ||
      t.knows.some((k) => k.toLowerCase().includes(q))
    )
  }
  const rooms = a.threads.filter((t) => t.room)
  return rooms
    .map((r) => {
      const own = a.threads
        .filter((t) => !t.room && t.home === r.id && (all || q || gatedOnly || topicSet || moved(t)) && matches(t))
        .sort((x, y) => y.usd - x.usd || (y.turns ?? 0) - (x.turns ?? 0))
      const roomMatch = matches(r) && (all || q || gatedOnly || topicSet || moved(r))
      const total = own.reduce((s, t) => s + t.usd, r.usd)
      return { room: r, path: path(r.id), own, total, roomMatch }
    })
    .filter((g) => g.own.length > 0 || g.roomMatch)
    .sort((x, y) => (x.room.home === null ? -1 : y.room.home === null ? 1 : y.total - x.total))
}

function Spark({ v, lit, sharedMax }: { v: number[]; lit?: boolean; sharedMax?: number }) {
  if (!v.length) return <svg className="h-4 w-full" aria-hidden />
  const top = Math.max(1, sharedMax ?? Math.max(...v))
  const w = 100
  const h = 14
  const d = v.map((n, i) => `${i ? "L" : "M"}${((i / Math.max(1, v.length - 1)) * w).toFixed(1)},${(h - (h * Math.sqrt(n)) / Math.sqrt(top)).toFixed(2)}`).join(" ")
  const total = v.reduce((a, b) => a + b, 0)
  const peak = Math.max(...v)
  return (
    <svg viewBox={`0 -1 ${w} ${h + 2}`} preserveAspectRatio="none" className="h-4 w-full overflow-visible" aria-hidden>
      <title>{`${total} turns (peak ${peak}/bin)`}</title>
      <path d={`${d} L${w},${h} L0,${h} Z`} className={lit ? "fill-brand/20" : "fill-foreground/[0.07]"} />
      <path d={d} fill="none" vectorEffect="non-scaling-stroke" strokeWidth={1.25} className={lit ? "stroke-brand" : "stroke-foreground/65"} />
    </svg>
  )
}

export function Atlas({
  onWorldline,
  onMeaning,
  onServices,
}: {
  onWorldline?: (id: number) => void
  onMeaning?: (id: number) => void
  onServices?: () => void
} = {}) {
  const [days, setDays] = useView<string>("explorer.atlas.days", "7")
  const [quiet, setQuiet] = useView<boolean>("explorer.atlas.quiet", false)
  const [scale, setScale] = useView<"own" | "shared">("explorer.atlas.scale", "own")
  const span = Number(days) || 7
  const [data, setData] = useState<AtlasData | undefined>(cache.get(span))
  const [pick, setPick] = useState<number>()
  const [query, setQuery] = useState("")
  const [gatedOnly, setGatedOnly] = useState(false)
  const [topicFilter, setTopicFilter] = useState<string>()
  const svc = useServices()

  useEffect(() => {
    let live = true
    setData(cache.get(span))
    fetch(`/api/explorer/atlas?days=${span}`)
      .then((r) => r.json())
      .then((a: AtlasData) => {
        if (live) {
          cache.set(span, a)
          setData(a)
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [span])

  const gs = useMemo(() => (data ? buildGroups(data, quiet, query, gatedOnly, topicFilter) : []), [data, quiet, query, gatedOnly, topicFilter])
  const byId = useMemo(() => new Map((data?.threads ?? []).map((t) => [t.id, t])), [data])
  const sharedPeak = useMemo(() => {
    if (!data || scale !== "shared") return undefined
    let m = 1
    for (const t of data.threads) for (const v of t.spark) if (v > m) m = v
    return m
  }, [data, scale])

  const mail = useMemo(() => {
    const m = new Map<number, { inN: number; outN: number; total: number }>()
    for (const e of data?.edges ?? []) {
      if (e.from === pick) {
        const r = m.get(e.to) ?? { inN: 0, outN: 0, total: 0 }
        r.outN += e.n
        r.total += e.n
        m.set(e.to, r)
      }
      if (e.to === pick) {
        const r = m.get(e.from) ?? { inN: 0, outN: 0, total: 0 }
        r.inN += e.n
        r.total += e.n
        m.set(e.from, r)
      }
    }
    return m
  }, [data, pick])

  const stats = useMemo(() => {
    if (!data) return undefined
    const totalUsd = data.threads.reduce((s, t) => s + t.usd, 0)
    const active = data.threads.filter(moved).length
    const gates = data.threads.flatMap((t) => t.todos.filter((x) => x.gate).map((x) => ({ ...x, thread: t })))
    const mailTotal = data.edges.reduce((s, e) => s + e.n, 0)
    const topEdges = [...data.edges].sort((a, b) => b.n - a.n).slice(0, 10)
    const bridges = (data.knowledge ?? []).filter((k) => k.threads.length >= 2).slice(0, 12)
    const ORGAN_NAMES = ["Log", "UI", "Workers", "Usage", "Memory", "Todos", "Artifacts", "Ref"]
    const organs = ORGAN_NAMES.map((name) =>
      data.threads.find((t) => !t.room && t.title.toLowerCase() === name.toLowerCase()) ??
      data.threads.find((t) => t.title.toLowerCase() === name.toLowerCase()),
    ).filter((t): t is Thread => !!t)
    return { totalUsd, active, gates, mailTotal, topEdges, bridges, organs }
  }, [data])

  const svcSummary = useMemo(() => {
    if (!svc?.services?.length) return undefined
    const total = svc.services.length
    const up = svc.services.filter(serviceUp).length
    return { up, total, down: total - up }
  }, [svc])

  const picked = pick === undefined ? undefined : byId.get(pick)
  const quietN = data ? data.threads.filter((t) => !t.room && !moved(t)).length : 0
  const label = span === 1 ? ["−24h", "now"] : [`−${span}d`, "today"]

  const row = (t: Thread, room?: boolean, parentTitle?: string) => {
    const lit = pick === t.id
    const m = mail.get(t.id)
    const dim = pick !== undefined && !lit && !m
    const sameAsRoom = !room && parentTitle && t.title.toLowerCase() === parentTitle.toLowerCase()
    const gateCount = t.todos.filter((x) => x.gate).length
    const hot = liveNow(t.lastAt)
    return (
      <button
        key={t.id}
        type="button"
        onClick={() => setPick(lit ? undefined : t.id)}
        className={cn(
          "grid w-full grid-cols-[minmax(0,9.5rem)_minmax(4.5rem,1fr)_3rem_2rem] items-center gap-x-2 rounded-sm px-1.5 py-1 text-left transition-colors duration-150 hover:bg-muted/60 sm:grid-cols-[minmax(0,13.5rem)_minmax(4.5rem,1fr)_3.5rem_minmax(0,5.5rem)] sm:gap-x-3",
          dim && "opacity-35",
          lit && "bg-muted ring-1 ring-brand/30",
        )}
        data-atlas-node={t.id}
      >
        <span className={cn("flex min-w-0 items-center gap-1.5", room ? "font-semibold" : "pl-3", lit && "text-brand-text")}>
          {hot && <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" title="Active in the last 30 min" />}
          <span className="truncate">{t.title}</span>
          {sameAsRoom && <span className="shrink-0 text-note font-normal text-muted-foreground">· {t.type ?? "doc"}</span>}
          {m ? <span className="shrink-0 text-note text-brand-text tabular-nums">↔ {m.total}</span> : null}
        </span>
        <Spark v={t.spark} lit={lit} sharedMax={sharedPeak} />
        <span className="text-right text-note tabular-nums text-muted-foreground">{usd(t.usd)}</span>
        <span className="flex items-center justify-end gap-[3px] sm:justify-start" aria-label={`${t.todos.length} open todos`}>
          {t.todos.length > 0 && (
            <>
              <span className="flex items-center gap-0.5 text-note tabular-nums text-muted-foreground sm:hidden">
                <span className={cn("size-[6px] rounded-full border", gateCount ? "border-brand bg-brand" : "border-muted-foreground/60")} />
                {t.todos.length}
              </span>
              <span className="hidden gap-[3px] sm:flex">
                {t.todos.slice(0, 10).map((x) => (
                  <span key={x.id} className={cn("size-[7px] rounded-full border", x.gate ? "border-brand bg-brand" : "border-muted-foreground/60")} />
                ))}
                {t.todos.length > 10 && <span className="text-[10px] leading-none text-muted-foreground">+{t.todos.length - 10}</span>}
              </span>
            </>
          )}
        </span>
      </button>
    )
  }

  return (
    <div className="flex flex-col gap-3" data-atlas>
      {/* Top vital summary + controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/60 pb-2.5 text-note">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground tabular-nums">
          {stats ? (
            <>
              <span className="font-medium text-foreground">{usd(stats.totalUsd) || "$0"}</span>
              <span>{stats.active} active</span>
              <button
                type="button"
                onClick={() => setGatedOnly((g) => !g)}
                className={cn(
                  "rounded-sm px-1 py-0.5 transition-colors",
                  gatedOnly ? "bg-brand/15 text-brand-text font-medium" : stats.gates.length ? "text-brand-text hover:bg-muted" : "hover:bg-muted",
                )}
              >
                {stats.gates.length} {stats.gates.length === 1 ? "gate" : "gates"}
              </button>
              <span>{stats.mailTotal} mail</span>
              <button type="button" onClick={() => openModal({ kind: "memory" })} className="underline decoration-dotted underline-offset-4 hover:text-foreground">
                {data?.topics ?? 0} memory topics
              </button>
              {svcSummary && (
                <button
                  type="button"
                  onClick={() => (onServices ? onServices() : openModal({ kind: "teach", topic: "services" }))}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-sm px-1 py-0.5 transition-colors hover:bg-muted",
                    svcSummary.down > 0 ? "font-medium text-destructive" : "text-foreground/85",
                  )}
                  title="Background daemons health — tap for 24h heartbeat"
                >
                  <span className={cn("size-1.5 rounded-full", svcSummary.down > 0 ? "bg-destructive" : "bg-emerald-500")} />
                  <span>
                    {svcSummary.up}/{svcSummary.total} services
                  </span>
                </button>
              )}
            </>
          ) : (
            <span className="text-muted-foreground">Loading operations…</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup type="single" variant="outline" size="sm" value={String(span)} onValueChange={(v) => v && (setDays(v), setPick(undefined))} data-atlas-days>
            <ToggleGroupItem value="1">24h</ToggleGroupItem>
            <ToggleGroupItem value="7">7d</ToggleGroupItem>
            <ToggleGroupItem value="30">30d</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup type="single" variant="outline" size="sm" value={scale} onValueChange={(v) => v && setScale(v as "own" | "shared")} aria-label="Sparkline scale" data-atlas-scale>
            <ToggleGroupItem value="own" title="Each row on its own scale (when it worked)">Own scale</ToggleGroupItem>
            <ToggleGroupItem value="shared" title="All rows on one shared scale (true relative volume)">Shared</ToggleGroupItem>
          </ToggleGroup>
          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter…"
              aria-label="Filter threads, todos, or memory topics"
              className="h-7 w-32 rounded-md border bg-transparent pl-7 pr-2 text-note text-foreground placeholder:text-muted-foreground/70 focus:w-44 focus:outline-none focus:ring-1 focus:ring-brand/50 transition-all sm:w-40"
            />
          </label>
        </div>
      </div>

      {topicFilter && (
        <div className="flex items-center gap-2 text-note text-muted-foreground">
          <span>
            Threads citing memory <strong className="font-medium text-foreground">{topicFilter}</strong>
          </span>
          <button type="button" onClick={() => setTopicFilter(undefined)} className="inline-flex items-center gap-0.5 rounded-sm border px-1.5 py-0.5 hover:bg-muted">
            <X className="size-3" /> clear
          </button>
        </div>
      )}

      {/* Split master-detail on desktop, single column + bottom sheet on phone */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(300px,0.95fr)] lg:items-start">
        <div className="flex flex-col gap-3 text-chat" data-atlas-table>
          {data ? (
            <>
              <div className="grid grid-cols-[minmax(0,9.5rem)_minmax(4.5rem,1fr)_3rem_2rem] gap-x-2 px-1.5 text-note text-muted-foreground sm:grid-cols-[minmax(0,13.5rem)_minmax(4.5rem,1fr)_3.5rem_minmax(0,5.5rem)] sm:gap-x-3">
                <span>thread</span>
                <span className="flex items-baseline justify-between gap-1 whitespace-nowrap">
                  <span>{label[0]}</span>
                  <span className="hidden text-[10px] opacity-70 sm:inline">{scale === "shared" ? "shared peak" : "own scale"}</span>
                  <span>{label[1]}</span>
                </span>
                <span className="text-right">spent</span>
                <span className="text-right sm:text-left">todos</span>
              </div>
              {gs.length === 0 ? (
                <p className="px-1.5 py-6 text-note text-muted-foreground">No threads match that filter.</p>
              ) : (
                gs.map((g) => (
                  <section key={g.room.id} className="flex flex-col">
                    {g.path.length > 2 && <span className="px-1.5 pt-1 text-note text-muted-foreground">{g.path.slice(1, -1).join(" › ")}</span>}
                    {row(g.room, true)}
                    {g.own.map((t) => row(t, false, g.room.title))}
                  </section>
                ))
              )}
              {quietN > 0 && !query && !gatedOnly && !topicFilter && (
                <button type="button" onClick={() => setQuiet(!quiet)} className="self-start px-1.5 text-note text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground">
                  {quiet ? "Hide quiet threads" : `Show ${quietN} quiet threads`}
                </button>
              )}
            </>
          ) : (
            <div className="flex flex-col gap-2">
              {Array.from({ length: 12 }, (_, i) => (
                <div key={i} className="h-5 animate-pulse rounded-sm bg-muted/60" style={{ width: `${92 - (i % 4) * 10}%` }} />
              ))}
            </div>
          )}
        </div>

        {/* Desktop persistent right inspector: thread dossier when picked, System Overview otherwise */}
        <aside className="hidden lg:sticky lg:top-2 lg:flex lg:flex-col lg:gap-4 lg:border-l lg:border-border/60 lg:pl-5" data-atlas-inspector>
          {picked ? (
            <Inspector
              t={picked}
              days={span}
              byId={byId}
              mail={mail}
              onPick={setPick}
              onTopic={(k) => setTopicFilter((cur) => (cur === k ? undefined : k))}
              activeTopic={topicFilter}
              onClose={() => setPick(undefined)}
              onWorldline={onWorldline}
              onMeaning={onMeaning}
            />
          ) : stats ? (
            <Overview
              stats={stats}
              svc={svc}
              byId={byId}
              onPick={setPick}
              onTopic={(k) => setTopicFilter((cur) => (cur === k ? undefined : k))}
              onServices={onServices}
              activeTopic={topicFilter}
            />
          ) : null}
        </aside>
      </div>

      {/* Mobile bottom sheet when a thread is tapped */}
      {picked && (
        <div className="lg:hidden">
          <section
            className="sticky bottom-0 flex flex-col gap-2.5 border-t bg-background pt-3 pb-2 text-chat leading-relaxed dark:bg-card"
            data-atlas-sheet
          >
            <Inspector
              t={picked}
              days={span}
              byId={byId}
              mail={mail}
              onPick={setPick}
              onTopic={(k) => setTopicFilter((cur) => (cur === k ? undefined : k))}
              activeTopic={topicFilter}
              onClose={() => setPick(undefined)}
              onWorldline={onWorldline}
              onMeaning={onMeaning}
            />
          </section>
        </div>
      )}
    </div>
  )
}

function Overview({
  stats,
  svc,
  byId,
  onPick,
  onTopic,
  onServices,
  activeTopic,
}: {
  stats: {
    gates: (Todo & { thread: Thread })[]
    topEdges: { from: number; to: number; n: number }[]
    bridges: Knowledge[]
    organs: Thread[]
  }
  svc?: ServicesData
  byId: Map<number, Thread>
  onPick: (id: number) => void
  onTopic: (topic: string) => void
  onServices?: () => void
  activeTopic?: string
}) {
  const maxEdge = Math.max(1, ...stats.topEdges.map((e) => e.n))
  const daemons = useMemo(() => (svc?.services ? [...svc.services].sort((a, b) => serviceOrder(a.name) - serviceOrder(b.name)) : []), [svc])
  return (
    <div className="flex flex-col gap-5 text-note">
      {stats.organs.length > 0 && (
        <section className="flex flex-col gap-1.5" data-atlas-organs>
          <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Active organs</h3>
          <div className="flex flex-wrap gap-1.5">
            {stats.organs.map((o) => {
              const hot = liveNow(o.lastAt)
              return (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => onPick(o.id)}
                  className="inline-flex items-center gap-1.5 rounded-sm border border-border/70 px-2 py-0.5 text-note transition-colors hover:bg-muted"
                >
                  <span className={cn("size-1.5 rounded-full", hot ? "bg-emerald-500" : "bg-muted-foreground/35")} />
                  <span className="font-medium text-foreground">{o.title}</span>
                  {o.usd > 0 && <span className="text-[10.5px] text-muted-foreground tabular-nums">{usd(o.usd)}</span>}
                </button>
              )
            })}
          </div>
        </section>
      )}

      {daemons.length > 0 && (
        <section className="flex flex-col gap-1.5" data-atlas-services>
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Background services</h3>
            {onServices && (
              <button type="button" onClick={onServices} className="text-[11px] text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground">
                24h heartbeat →
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-1.5 font-mono text-[10.5px]">
            {daemons.map((s) => {
              const up = serviceUp(s)
              const hr = svc?.requestsLastHour?.[s.name] ?? 0
              return (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => (onServices ? onServices() : openModal({ kind: "teach", topic: "services" }))}
                  className="flex items-center justify-between gap-1.5 rounded-sm border border-border/60 px-2 py-1 text-left transition-colors hover:bg-muted/50"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className={cn("size-1.5 shrink-0 rounded-full", !up ? "bg-destructive" : s.interval ? "bg-amber-500" : "bg-emerald-500")} />
                    <span className={cn("truncate", !up ? "text-destructive line-through" : "text-foreground")}>{s.name}</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                    {s.ports[0] ? `:${s.ports[0]}` : hr > 0 ? `${hr}/h` : s.interval ? `${s.interval}s` : ""}
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}
      {stats.gates.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Waiting on you</h3>
          <ul className="flex flex-col gap-1.5">
            {stats.gates.map((g) => (
              <li key={g.id} className="flex items-start gap-2">
                <span className="mt-1.5 size-[7px] shrink-0 rounded-full border border-brand bg-brand" />
                <div className="min-w-0">
                  <button type="button" onClick={() => openModal({ kind: "todo", id: g.id })} className="text-left text-chat leading-snug hover:text-brand-text">
                    {g.text}
                  </button>
                  <div className="text-muted-foreground">
                    in{" "}
                    <button type="button" onClick={() => onPick(g.thread.id)} className="underline decoration-dotted underline-offset-2 hover:text-foreground">
                      {g.thread.title}
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {stats.topEdges.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Busiest mail flows</h3>
          <ul className="flex flex-col gap-1">
            {stats.topEdges.map((e) => {
              const a = byId.get(e.from)
              const b = byId.get(e.to)
              const same = a && b && a.title.toLowerCase() === b.title.toLowerCase()
              const tag = (t?: Thread) => (t ? (t.room ? " (room)" : ` (${t.type ?? "doc"})`) : "")
              const pct = Math.max(8, Math.round((100 * e.n) / maxEdge))
              return (
                <li key={`${e.from}>${e.to}`} className="flex flex-col gap-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      <button type="button" onClick={() => onPick(e.from)} className="hover:text-brand-text">
                        {(a?.title ?? `#${e.from}`) + (same ? tag(a) : "")}
                      </button>
                      <span className="mx-1 text-muted-foreground">→</span>
                      <button type="button" onClick={() => onPick(e.to)} className="hover:text-brand-text">
                        {(b?.title ?? `#${e.to}`) + (same ? tag(b) : "")}
                      </button>
                    </span>
                    <span className="shrink-0 tabular-nums text-muted-foreground">{e.n}</span>
                  </div>
                  <div className="h-[2px] w-full bg-muted/60">
                    <div className="h-full bg-foreground/45" style={{ width: `${pct}%` }} />
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {stats.bridges.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Shared knowledge bridges</h3>
          <p className="text-muted-foreground">Memory topics citing multiple threads — tap one to highlight them.</p>
          <div className="flex flex-wrap gap-1.5">
            {stats.bridges.map((k) => {
              const on = activeTopic === k.topic
              return (
                <button
                  key={k.topic}
                  type="button"
                  onClick={() => onTopic(k.topic)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-note transition-colors",
                    on ? "border-brand bg-brand/15 text-brand-text" : "border-border/70 text-foreground/85 hover:bg-muted",
                  )}
                >
                  <span className="font-mono text-[11px]">{k.topic}</span>
                  <span className="text-muted-foreground tabular-nums">{k.threads.length}</span>
                </button>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}

function Inspector({
  t,
  days,
  byId,
  mail,
  onPick,
  onTopic,
  activeTopic,
  onClose,
  onWorldline,
  onMeaning,
}: {
  t: Thread
  days: number
  byId: Map<number, Thread>
  mail: Map<number, { inN: number; outN: number; total: number }>
  onPick: (id: number) => void
  onTopic: (topic: string) => void
  activeTopic?: string
  onClose: () => void
  onWorldline?: (id: number) => void
  onMeaning?: (id: number) => void
}) {
  const link = "underline decoration-muted-foreground/40 decoration-dotted underline-offset-4 hover:decoration-foreground"
  const open = () => (t.id === 1 ? (location.hash = "") : openModal({ kind: "artifact", id: t.id }))
  const talks = [...mail].sort((a, b) => b[1].total - a[1].total)
  const from = useMemo(() => String(Date.now() - days * 864e5), [days])
  const last = ago(t.lastAt)

  return (
    <div className="flex flex-col gap-3 text-chat leading-relaxed" data-atlas-dossier={t.id}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold">
            <button type="button" className={cn("inline-flex items-center gap-1", link)} onClick={open}>
              <span>{t.title}</span>
              <ArrowUpRight className="size-3.5 text-muted-foreground" />
            </button>
          </h3>
          <div className="text-note text-muted-foreground">
            {t.room ? "room" : "thread"}
            {t.home != null && byId.get(t.home) && t.home !== t.id ? ` in ${byId.get(t.home)!.title}` : ""}
            {last ? ` · active ${last}` : ""}
          </div>
        </div>
        <button type="button" onClick={onClose} aria-label="Close inspector" className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
          <X className="size-4" />
        </button>
      </div>

      {/* Quick cross-lens zoom actions */}
      <div className="flex flex-wrap items-center gap-1.5 text-note">
        <button type="button" onClick={open} className="rounded-sm border px-2 py-0.5 hover:bg-muted">
          Open thread
        </button>
        {onWorldline && (
          <button type="button" onClick={() => onWorldline(t.id)} className="rounded-sm border px-2 py-0.5 hover:bg-muted">
            Worldline →
          </button>
        )}
        {onMeaning && (
          <button type="button" onClick={() => onMeaning(t.id)} className="rounded-sm border px-2 py-0.5 hover:bg-muted">
            Meaning →
          </button>
        )}
      </div>

      {/* Tappable Num metrics */}
      <p className="text-note text-pretty text-muted-foreground tabular-nums">
        Last {days === 1 ? "24h" : `${days}d`}:{" "}
        <Num q="thread-cost-window" args={{ thread: String(t.id), from, to: String(Date.now()) }} className="inline font-medium text-foreground">
          {usd(t.usd) || "$0"}
        </Num>{" "}
        spent
        {t.turns ? ` · ${t.turns} turns` : ""}
        {t.jobs.n ? ` · ${t.jobs.n} jobs (${usd(t.jobs.usd) || "$0"})` : ""} · {t.said} from you · {t.asks} standing asks · {t.keys} keys.
      </p>

      {t.todos.length > 0 && (
        <section className="flex flex-col gap-1">
          <h4 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Open todos ({t.todos.length})</h4>
          <ul className="flex flex-col gap-1 text-note">
            {t.todos.map((x) => (
              <li key={x.id} className="flex gap-2">
                <span className={cn("mt-[0.45em] size-[7px] shrink-0 rounded-full border", x.gate ? "border-brand bg-brand" : "border-muted-foreground/60")} />
                <button type="button" className={cn("text-left", link)} onClick={() => openModal({ kind: "todo", id: x.id })}>
                  {x.text}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {talks.length > 0 && (
        <section className="flex flex-col gap-1">
          <h4 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Mail connections ({talks.length})</h4>
          <ul className="flex flex-col gap-0.5 text-note tabular-nums">
            {talks.slice(0, 8).map(([id, r]) => (
              <li key={id} className="flex items-center justify-between gap-2">
                <button type="button" onClick={() => onPick(id)} className={cn("truncate text-left", link)}>
                  {byId.get(id)?.title ?? `#${id}`}
                </button>
                <span className="shrink-0 text-muted-foreground">
                  {r.inN ? `${r.inN} in` : ""}
                  {r.inN && r.outN ? " · " : ""}
                  {r.outN ? `${r.outN} out` : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {t.knows.length > 0 && (
        <section className="flex flex-col gap-1">
          <h4 className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Cited in memory ({t.knows.length})</h4>
          <div className="flex flex-wrap gap-1">
            {t.knows.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => onTopic(k)}
                className={cn(
                  "rounded-sm border px-1.5 py-0.5 font-mono text-[11px] transition-colors",
                  activeTopic === k ? "border-brand bg-brand/15 text-brand-text" : "border-border/70 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {k}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
