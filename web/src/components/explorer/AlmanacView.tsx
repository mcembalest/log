// Almanac: living editorial broadsheet of Log's operations, spend, moves, knowledge, and circadian rhythm.
import { useMemo, useState } from "react"
import { ArrowUpRight, Pin, Radio } from "lucide-react"
import { Num } from "@/components/Num"
import { openModal } from "@/lib/modals"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"
import {
  fmtChars,
  fmtClock,
  fmtCount,
  fmtDayShort,
  fmtRel,
  fmtUsd,
  matchesQuery,
  moveStyle,
  openThread,
  topRoomOf,
  type ExplorerData,
  type ExplorerThread,
  type MovesData,
} from "./types"

type SortKey = "turns" | "usd" | "said" | "todos" | "recent"

type Props = {
  data: ExplorerData
  moves?: MovesData
  query: string
  topicFilter?: string
  onTopicFilter: (topic?: string) => void
  onJumpTape: (threadId: number) => void
}

function InlineSpark({ values, max }: { values: number[]; max: number }) {
  if (!values.length) return <span className="inline-block h-3.5 w-20" />
  const w = 84
  const h = 16
  const m = Math.max(1, max)
  const step = values.length > 1 ? w / (values.length - 1) : w
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 1.5 - (v / m) * (h - 3)).toFixed(1)}`).join(" ")
  const peakIdx = values.reduce((best, v, i) => (v > values[best] ? i : best), 0)
  const px = peakIdx * step
  const py = h - 1.5 - (values[peakIdx] / m) * (h - 3)
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-4 w-[84px] shrink-0 overflow-visible" aria-hidden>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={1.15} strokeLinecap="round" strokeLinejoin="round" className="text-foreground/75" />
      {values[peakIdx] > 0 && <circle cx={px} cy={py} r={1.8} className="fill-brand" />}
    </svg>
  )
}

export function AlmanacView({ data, moves, query, topicFilter, onTopicFilter, onJumpTape }: Props) {
  const [sort, setSort] = useView<SortKey>("explorer.almanac.sort", "turns")
  const [sharedScale, setSharedScale] = useView<boolean>("explorer.almanac.shared", false)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [showQuiet, setShowQuiet] = useState(false)

  const now = data.now ?? Date.now()
  const byId = useMemo(() => new Map(data.threads.map((t) => [t.id, t])), [data.threads])

  // Headline statistics
  const stats = useMemo(() => {
    const active = data.threads.filter((t) => t.turns > 0 || t.usd > 0 || t.jobs.n > 0)
    const totalTurns = data.threads.reduce((s, t) => s + t.turns, 0)
    const totalUsd = data.threads.reduce((s, t) => s + t.usd, 0)
    const totalJobUsd = data.threads.reduce((s, t) => s + t.jobs.usd, 0)
    const totalSaid = data.threads.reduce((s, t) => s + t.said, 0)
    const openTodos = data.threads.flatMap((t) => t.todos.map((td) => ({ ...td, owner: t.id, ownerTitle: t.title })))
    const gatedTodos = openTodos.filter((td) => td.gate)
    const top = [...data.threads].sort((a, b) => b.turns - a.turns)[0]
    const topShare = top && totalTurns > 0 ? Math.round((top.turns / totalTurns) * 100) : 0
    return { activeCount: active.length, totalTurns, totalUsd, totalJobUsd, totalSaid, openTodos, gatedTodos, top, topShare }
  }, [data.threads])

  // Filtered & sorted rows
  const { rows, hiddenQuiet, globalSparkMax } = useMemo(() => {
    const q = query.trim()
    let quiet = 0
    const kept = data.threads.filter((t) => {
      if (topicFilter && !t.knows.includes(topicFilter)) return false
      const roomName = byId.get(topRoomOf(t, byId))?.title
      if (q && !matchesQuery(t, q, roomName)) return false
      const active = t.turns > 0 || t.usd > 0 || t.jobs.n > 0 || t.todos.length > 0 || t.said > 0
      if (!active && !showQuiet && !q && !topicFilter) {
        quiet++
        return false
      }
      return true
    })
    kept.sort((a, b) => {
      if (sort === "usd") return b.usd + b.jobs.usd - (a.usd + a.jobs.usd) || b.turns - a.turns
      if (sort === "said") return b.said - a.said || b.turns - a.turns
      if (sort === "todos") return b.todos.length - a.todos.length || b.turns - a.turns
      if (sort === "recent") return (b.lastAt ?? 0) - (a.lastAt ?? 0)
      return b.turns - a.turns || b.usd - a.usd
    })
    const gMax = Math.max(1, ...kept.flatMap((t) => t.spark))
    return { rows: kept, hiddenQuiet: quiet, globalSparkMax: gMax }
  }, [data.threads, byId, query, topicFilter, showQuiet, sort])

  const selectedThread: ExplorerThread | undefined = selectedId !== null ? byId.get(selectedId) : undefined

  // Ledger of moves (filtered by selected thread or spotlight query)
  const ledgerMoves = useMemo(() => {
    if (!moves?.moves?.length) return []
    const nodeNames = new Map(moves.nodes.map((n) => [String(n.id), n.name]))
    const q = query.trim().toLowerCase()
    const list = []
    for (let i = moves.moves.length - 1; i >= 0 && list.length < 36; i--) {
      const m = moves.moves[i]
      if (selectedId !== null && Number(m.from) !== selectedId && Number(m.to) !== selectedId) continue
      const fromName = nodeNames.get(String(m.from)) ?? (typeof m.from === "number" ? byId.get(m.from)?.title ?? `#${m.from}` : String(m.from))
      const toName = nodeNames.get(String(m.to)) ?? (typeof m.to === "number" ? byId.get(m.to)?.title ?? `#${m.to}` : String(m.to))
      if (q && !fromName.toLowerCase().includes(q) && !toName.toLowerCase().includes(q) && !m.kind.toLowerCase().includes(q)) continue
      list.push({ ...m, fromName, toName })
    }
    return list
  }, [moves, selectedId, query, byId])

  // Filtered knowledge topics
  const filteredKnowledge = useMemo(() => {
    const q = query.trim().toLowerCase()
    return data.knowledge.filter((k) => {
      if (selectedId !== null && !k.threads.includes(selectedId)) return false
      if (q && !k.topic.toLowerCase().includes(q)) return false
      return true
    })
  }, [data.knowledge, selectedId, query])

  // Circadian rhythm
  const hourly = data.hourly ?? []
  const hourUser = Math.max(1, ...hourly.map((h) => h.turns))
  const peakHour = hourly.reduce((best, h) => (h.turns > best.turns ? h : best), { hour: 0, turns: 0 })

  // Day book
  const daily = useMemo(() => [...(data.daily ?? [])].reverse().slice(0, 10), [data.daily])
  const dailyMaxTurns = Math.max(1, ...daily.map((d) => d.turns))

  // Todos (gated first)
  const visibleTodos = useMemo(() => {
    const q = query.trim().toLowerCase()
    return stats.openTodos
      .filter((td) => {
        if (selectedId !== null && td.owner !== selectedId) return false
        if (q && !td.text.toLowerCase().includes(q) && !td.ownerTitle.toLowerCase().includes(q)) return false
        return true
      })
      .sort((a, b) => Number(Boolean(b.gate)) - Number(Boolean(a.gate)))
  }, [stats.openTodos, selectedId, query])

  const windowLabel = data.days === 1 ? "24 hours" : `${data.days} days`

  return (
    <div className="flex flex-col gap-4" data-explorer-almanac>
      {/* Editorial masthead */}
      <header className="flex flex-col gap-2 border-y py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-base font-semibold tracking-tight sm:text-lg">
            {stats.top && stats.totalTurns > 0
              ? `${stats.top.title === "the main chat" ? "Main chat" : stats.top.title} drove ${stats.topShare}% of turns in the last ${windowLabel}`
              : `No turns recorded in the last ${windowLabel}`}
          </h2>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {stats.activeCount} active of {data.threads.length} threads · {data.topics} memory topics
          </span>
        </div>

        {/* KPI hairline strip */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs tabular-nums">
          <div>
            <span className="text-muted-foreground">Turns </span>
            <span className="font-semibold">{stats.totalTurns.toLocaleString()}</span>
          </div>
          <div>
            <span className="text-muted-foreground">the user </span>
            <span className="font-semibold">{stats.totalSaid.toLocaleString()}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Spend </span>
            <span className="font-semibold">{fmtUsd(stats.totalUsd + stats.totalJobUsd)}</span>
            {stats.totalJobUsd > 0 && <span className="text-muted-foreground"> (incl. {fmtUsd(stats.totalJobUsd)} jobs)</span>}
          </div>
          <div>
            <span className="text-muted-foreground">Mail </span>
            <span className="font-semibold">{data.edges.reduce((s, e) => s + e.n, 0)}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Open todos </span>
            <span className="font-semibold">{stats.openTodos.length}</span>
            {stats.gatedTodos.length > 0 && (
              <span className="ml-1 font-medium text-amber-600 dark:text-amber-400">· {stats.gatedTodos.length} waiting</span>
            )}
          </div>
          {(selectedThread || topicFilter) && (
            <div className="ml-auto flex items-center gap-1.5">
              {selectedThread && (
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="rounded border border-brand/40 bg-brand/10 px-1.5 py-0.5 text-[11px] font-medium text-brand hover:bg-brand/15"
                >
                  thread: {selectedThread.title} ×
                </button>
              )}
              {topicFilter && (
                <button
                  type="button"
                  onClick={() => onTopicFilter(undefined)}
                  className="rounded border border-brand/40 bg-brand/10 px-1.5 py-0.5 text-[11px] font-medium text-brand hover:bg-brand/15"
                >
                  topic: {topicFilter} ×
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Main 12-col editorial grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left 7 cols: Active Operations Ledger */}
        <section className="flex flex-col gap-2 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-1 font-medium tracking-wide text-muted-foreground uppercase">Operations</span>
              {(
                [
                  ["turns", "Activity"],
                  ["usd", "Spend"],
                  ["said", "User"],
                  ["todos", "Todos"],
                  ["recent", "Recent"],
                ] as [SortKey, string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setSort(k)}
                  className={cn(
                    "rounded px-1.5 py-0.5 transition-colors",
                    sort === k ? "bg-foreground font-medium text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 text-muted-foreground">
              <button
                type="button"
                onClick={() => setSharedScale((v) => !v)}
                className="underline decoration-muted-foreground/40 decoration-dotted underline-offset-4 hover:text-foreground"
                title="Toggle shared vs per-row sparkline y-axis"
              >
                {sharedScale ? "Shared scale" : "Own scale"}
              </button>
              {hiddenQuiet > 0 && (
                <button
                  type="button"
                  onClick={() => setShowQuiet((v) => !v)}
                  className="underline decoration-muted-foreground/40 decoration-dotted underline-offset-4 hover:text-foreground"
                >
                  {showQuiet ? "Hide quiet" : `+${hiddenQuiet} quiet`}
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border bg-card/40">
            <table className="w-full border-collapse text-xs tabular-nums">
              <thead>
                <tr className="border-b text-left text-[10.5px] text-muted-foreground">
                  <th className="py-1.5 pr-2 pl-3 font-medium">Thread</th>
                  <th className="px-2 py-1.5 text-right font-medium">Turns</th>
                  <th className="hidden px-2 py-1.5 text-right font-medium sm:table-cell">Code %</th>
                  <th className="hidden px-2 py-1.5 font-medium md:table-cell">Rhythm</th>
                  <th className="px-2 py-1.5 text-right font-medium">Spend</th>
                  <th className="hidden py-1.5 pr-3 pl-2 text-right font-medium sm:table-cell">Work</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {rows.map((t) => {
                  const isSel = selectedId === t.id
                  const parent = t.home ? byId.get(t.home)?.title : undefined
                  const cmPct = t.tools && t.tools > 0 ? Math.round(((t.codemode ?? 0) / t.tools) * 100) : 0
                  const gated = t.todos.filter((x) => x.gate).length
                  const sparkMax = sharedScale ? globalSparkMax : Math.max(1, ...t.spark)
                  return (
                    <tr
                      key={t.id}
                      onClick={() => setSelectedId(isSel ? null : t.id)}
                      className={cn(
                        "group cursor-pointer transition-colors",
                        isSel ? "bg-brand/[0.08]" : "hover:bg-muted/40",
                      )}
                    >
                      <td className="max-w-[200px] py-2 pr-2 pl-3">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">{t.title}</span>
                          {gated > 0 && (
                            <span className="shrink-0 rounded bg-amber-500/15 px-1 py-px text-[10px] font-medium text-amber-700 sm:hidden dark:text-amber-300">
                              {gated} gate
                            </span>
                          )}
                          {isSel && (
                            <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                              <button
                                type="button"
                                onClick={() => openThread(t.id)}
                                title="Open thread"
                                className="rounded bg-foreground px-1.5 py-px text-[10px] font-medium text-background hover:opacity-90"
                              >
                                Open ↗
                              </button>
                              <button
                                type="button"
                                onClick={() => onJumpTape(t.id)}
                                title="Show on Tape"
                                className="rounded border px-1 py-px text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                              >
                                <Radio className="inline size-2.5" />
                              </button>
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                          {parent && <span className="truncate">{parent}</span>}
                          {parent && <span>·</span>}
                          <span>{fmtRel(t.lastAt, now)}</span>
                          {t.said > 0 && <span>· {t.said} from you</span>}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right font-mono">{t.turns > 0 ? fmtCount(t.turns) : "—"}</td>
                      <td className="hidden px-2 py-2 sm:table-cell">
                        {t.tools && t.tools > 0 ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <div className="h-1 w-10 overflow-hidden rounded-full bg-muted">
                              <div className="h-full bg-sky-500/75" style={{ width: `${cmPct}%` }} />
                            </div>
                            <span className="w-7 text-right font-mono text-[10.5px] text-muted-foreground">{cmPct}%</span>
                          </div>
                        ) : (
                          <span className="block text-right text-muted-foreground/50">—</span>
                        )}
                      </td>
                      <td className="hidden px-2 py-2 md:table-cell">
                        <InlineSpark values={t.spark} max={sparkMax} />
                      </td>
                      <td className="px-2 py-2 text-right font-mono" onClick={(e) => e.stopPropagation()}>
                        {t.usd > 0 ? (
                          <Num q="thread-cost-window" args={{ thread: t.id, from: data.since, to: now }}>
                            {fmtUsd(t.usd)}
                          </Num>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                      <td className="hidden py-2 pr-3 pl-2 text-right sm:table-cell">
                        <div className="inline-flex items-center justify-end gap-1.5 text-[10.5px]">
                          {gated > 0 && <span className="rounded bg-amber-500/15 px-1 py-px font-medium text-amber-700 dark:text-amber-300">{gated} gate</span>}
                          {t.todos.length > 0 && <span className="text-muted-foreground">{t.todos.length}t</span>}
                          {t.knows.length > 0 && <span className="text-muted-foreground/75">{t.knows.length}k</span>}
                          {t.todos.length === 0 && t.knows.length === 0 && <span className="text-muted-foreground/40">—</span>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-muted-foreground">
                      No threads match this filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Circadian rhythm bar below table */}
          {hourly.length === 24 && (
            <div className="rounded-lg border bg-card/40 px-3 py-2.5">
              <div className="mb-1.5 flex items-baseline justify-between text-[11px]">
                <span className="font-medium tracking-wide text-muted-foreground uppercase">Hour of day (local)</span>
                <span className="font-mono text-muted-foreground tabular-nums">
                  {peakHour.turns > 0 ? `busiest ${peakHour.hour}:00 (${peakHour.turns} turns)` : "no turns"}
                </span>
              </div>
              <div className="flex h-12 items-end gap-[3px]">
                {hourly.map((h) => {
                  const pct = h.turns > 0 ? Math.max(8, Math.round((h.turns / hourUser) * 100)) : 3
                  const isPeak = h.turns > 0 && h.hour === peakHour.hour
                  return (
                    <div key={h.hour} className="group relative flex h-full flex-1 flex-col items-center justify-end" title={`${h.hour}:00 — ${h.turns} turns`}>
                      <div
                        style={{ height: `${pct}%` }}
                        className={cn(
                          "w-full rounded-t-[2px] transition-colors",
                          isPeak ? "bg-brand" : h.turns > 0 ? "bg-foreground/55 group-hover:bg-foreground" : "bg-muted",
                        )}
                      />
                    </div>
                  )
                })}
              </div>
              <div className="mt-1 flex justify-between font-mono text-[9.5px] text-muted-foreground tabular-nums">
                <span>12a</span>
                <span>6a</span>
                <span>12p</span>
                <span>6p</span>
                <span>11p</span>
              </div>
            </div>
          )}
        </section>

        {/* Right 5 cols: Day Book, Ledger of Moves, Knowledge Index, Open Todos */}
        <aside className="flex flex-col gap-4 lg:col-span-5">
          {/* Day Book */}
          {daily.length > 0 && (
            <section className="flex flex-col gap-1.5 border-b pb-3.5">
              <div className="flex items-baseline justify-between text-[11px]">
                <span className="font-medium tracking-wide text-muted-foreground uppercase">Day book</span>
                <span className="text-muted-foreground">turns · spend</span>
              </div>
              <div className="flex flex-col gap-1 text-xs tabular-nums">
                {daily.map((d) => {
                  const pct = d.turns > 0 ? Math.max(3, Math.round((d.turns / dailyMaxTurns) * 100)) : 0
                  return (
                    <div key={d.day} className="grid grid-cols-[92px_1fr_44px_56px] items-center gap-2">
                      <span className="truncate text-[11px] text-muted-foreground">{fmtDayShort(d.day)}</span>
                      <div className="h-1.5 overflow-hidden rounded-full bg-muted/60">
                        <div className="h-full rounded-full bg-foreground/65" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="text-right font-mono text-[11px] text-muted-foreground">{d.turns || "—"}</span>
                      <span className="text-right font-mono text-[11px]">
                        {d.usd > 0 ? (
                          <Num q="cost-today" day={d.day}>
                            {fmtUsd(d.usd)}
                          </Num>
                        ) : (
                          <span className="text-muted-foreground/40">—</span>
                        )}
                      </span>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          {/* Ledger of Moves */}
          <section className="flex flex-col gap-1.5 border-b pb-3.5">
            <div className="flex items-baseline justify-between text-[11px]">
              <span className="font-medium tracking-wide text-muted-foreground uppercase">
                Ledger of moves {selectedThread ? `· ${selectedThread.title}` : ""}
              </span>
              <span className="font-mono text-muted-foreground tabular-nums">{ledgerMoves.length} newest</span>
            </div>
            {ledgerMoves.length === 0 ? (
              <p className="text-xs text-muted-foreground">No moves in this filter.</p>
            ) : (
              <div className="flex max-h-52 flex-col gap-1 overflow-y-auto pr-1 text-[11.5px]">
                {ledgerMoves.slice(0, 18).map((m, i) => {
                  const st = moveStyle(m.kind)
                  return (
                    <div key={`${m.e}-${i}`} className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="w-12 shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{fmtClock(m.at)}</span>
                        <span className="truncate">
                          <button
                            type="button"
                            onClick={() => typeof m.from === "number" && setSelectedId(m.from)}
                            className="font-medium hover:underline"
                          >
                            {m.fromName}
                          </button>
                          <span className="mx-1 text-muted-foreground">→</span>
                          <button
                            type="button"
                            onClick={() => typeof m.to === "number" && setSelectedId(m.to)}
                            className="font-medium hover:underline"
                          >
                            {m.toName}
                          </button>
                        </span>
                      </div>
                      <span className={cn("shrink-0 rounded px-1.5 py-px text-[9.5px] font-medium", st.badge)}>{st.label}</span>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* Knowledge Index */}
          <section className="flex flex-col gap-1.5 border-b pb-3.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium tracking-wide text-muted-foreground uppercase">
                Knowledge index ({filteredKnowledge.length})
              </span>
              <button
                type="button"
                onClick={() => openModal({ kind: "memory" })}
                className="flex items-center gap-0.5 text-muted-foreground hover:text-foreground"
              >
                Memory <ArrowUpRight className="size-3" />
              </button>
            </div>
            <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto pr-1 text-xs">
              {filteredKnowledge.slice(0, 24).map((k) => {
                const active = topicFilter === k.topic
                return (
                  <button
                    key={k.topic}
                    type="button"
                    onClick={() => onTopicFilter(active ? undefined : k.topic)}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded px-1.5 py-1 text-left transition-colors",
                      active ? "bg-brand/12 text-brand" : "hover:bg-muted/50",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {k.pinned && <Pin className="size-3 shrink-0 text-amber-500" />}
                      <span className="truncate font-mono text-[11px]">{k.topic}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                      {k.threads.length > 0 ? `${k.threads.length}t` : ""}
                      {k.chars ? ` · ${fmtChars(k.chars)}` : ""}
                    </span>
                  </button>
                )
              })}
            </div>
          </section>

          {/* Waiting on You & Open Todos */}
          <section className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium tracking-wide text-muted-foreground uppercase">
                Open todos ({visibleTodos.length})
              </span>
              <button
                type="button"
                onClick={() => openModal({ kind: "todos" })}
                className="flex items-center gap-0.5 text-muted-foreground hover:text-foreground"
              >
                All <ArrowUpRight className="size-3" />
              </button>
            </div>
            {visibleTodos.length === 0 ? (
              <p className="text-xs text-muted-foreground">Nothing open in this filter.</p>
            ) : (
              <div className="flex max-h-48 flex-col gap-1 overflow-y-auto pr-1 text-xs">
                {visibleTodos.slice(0, 14).map((td) => (
                  <button
                    key={td.id}
                    type="button"
                    onClick={() => openModal({ kind: "todo", id: td.id })}
                    className="flex items-start justify-between gap-2 rounded px-1.5 py-1 text-left hover:bg-muted/50"
                  >
                    <span className="flex min-w-0 items-start gap-1.5">
                      <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", td.gate ? "bg-amber-500" : "bg-muted-foreground/50")} />
                      <span className="line-clamp-2 leading-snug">{td.text}</span>
                    </span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">{td.ownerTitle}</span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  )
}
