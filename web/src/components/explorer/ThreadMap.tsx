// Explorer models Main as root, rooms as folders, artifacts as files with conversations, and short-lived workers reporting back.
import { useState } from "react"
import { ChevronDown, ChevronRight, FileText, Folder, MessagesSquare } from "lucide-react"
import { fmtCount, fmtUsd, openThread, shortPath, type ExplorerData, type ExplorerThread, type ShareInfo } from "./types"
import { cn } from "@/lib/utils"

declare const __FOCUS_ROOMS__: string[]

type Rollup = {
  usd: number
  modelUsd: number
  jobUsd: number
  jobs: number
  todos: number
  gates: number
  waits: number
  notes: number
}

function summarizeWaiting(t: ExplorerThread, share?: ShareInfo): string[] {
  const out: string[] = []
  for (const todo of t.todos) {
    if (todo.gate) out.push(typeof todo.gate === "string" ? `Decision: ${todo.gate}` : `Decision: ${todo.text}`)
  }
  if (share && ((share.open ?? 0) > 0 || (share.newest ?? 0) > (share.live ?? 0))) {
    const behind = Math.max(0, (share.newest ?? 0) - (share.live ?? 0))
    const parts = [
      (share.open ?? 0) > 0 ? `${share.open} reader ${share.open === 1 ? "note" : "notes"}` : "",
      behind > 0 ? `${behind} ${behind === 1 ? "version" : "versions"} behind live` : "",
    ].filter(Boolean)
    if (parts.length) out.push(`Share: ${parts.join(", ")}`)
  }
  const openCount = t.todos.filter((x) => !x.gate).length
  if (openCount > 0) out.push(`${openCount} open ${openCount === 1 ? "todo" : "todos"}`)
  if (t.waits?.length) out.push(`Waiting: ${t.waits.slice(0, 2).join(", ")}${t.waits.length > 2 ? ` +${t.waits.length - 2}` : ""}`)
  return out
}

export function ThreadMap({
  data,
  shares,
  query,
  clearQuery,
  onTape,
}: {
  data: ExplorerData
  shares?: Map<number, ShareInfo>
  query: string
  clearQuery: () => void
  onTape: (id: number) => void
}) {
  const [selected, select] = useState<number>()
  const [folds, setFolds] = useState<Record<number, boolean>>({})
  const [all, showAll] = useState(false)
  const [showLoops, setShowLoops] = useState(true)

  const byId = new Map(data.threads.map((t) => [t.id, t]))
  const allChildren = new Map<number, ExplorerThread[]>()
  for (const t of data.threads) {
    if (t.home == null) continue
    const list = allChildren.get(t.home) ?? []
    list.push(t)
    allChildren.set(t.home, list)
  }

  const root = data.threads.find((t) => t.home == null)
  if (!root) return <p>No rooms to show yet.</p>

  const path = (t: ExplorerThread) => {
    const lineage = [t]
    while (lineage[0].home != null) {
      const parent = byId.get(lineage[0].home)
      if (!parent || lineage.includes(parent)) break
      lineage.unshift(parent)
    }
    return lineage
  }

  // Subtree rollups so each room shows combined spend, waiting items, and worker runs across its branch.
  const rollupCache = new Map<number, Rollup>()
  const rollupOf = (id: number, seen = new Set<number>()): Rollup => {
    const cached = rollupCache.get(id)
    if (cached) return cached
    const t = byId.get(id)
    const zero: Rollup = { usd: 0, modelUsd: 0, jobUsd: 0, jobs: 0, todos: 0, gates: 0, waits: 0, notes: 0 }
    if (!t || seen.has(id)) return zero
    seen.add(id)
    const share = shares?.get(id)
    const sum: Rollup = {
      modelUsd: t.usd || 0,
      jobUsd: t.jobs.usd || 0,
      usd: (t.usd || 0) + (t.jobs.usd || 0),
      jobs: t.jobs.n || 0,
      todos: t.todos.length,
      gates: t.todos.filter((x) => Boolean(x.gate)).length,
      waits: t.waits?.length ?? 0,
      notes: share?.open ?? 0,
    }
    for (const c of allChildren.get(id) ?? []) {
      const sub = rollupOf(c.id, seen)
      sum.modelUsd += sub.modelUsd
      sum.jobUsd += sub.jobUsd
      sum.usd += sub.usd
      sum.jobs += sub.jobs
      sum.todos += sub.todos
      sum.gates += sub.gates
      sum.waits += sub.waits
      sum.notes += sub.notes
    }
    rollupCache.set(id, sum)
    return sum
  }

  const hasRuns = data.threads.some((t) => t.jobs.recent !== undefined)
  const q = query.trim().toLowerCase()
  const linked = new Set(data.edges.flatMap((e) => [e.from, e.to]))
  const matches = data.threads.filter((t) => {
    const share = shares?.get(t.id)
    if (q) {
      return [
        t.title,
        shortPath(t.path),
        ...t.knows,
        ...(t.waits ?? []),
        ...(t.jobs.recent ?? []).map((j) => j.name),
        ...t.todos.map((x) => `${x.id} ${x.text} ${typeof x.gate === "string" ? x.gate : ""}`),
      ].some((s) => s.toLowerCase().includes(q))
    }
    return all || t.turns || t.said || t.jobs.n || linked.has(t.id) || t.todos.length > 0 || (t.waits?.length ?? 0) > 0 || (share?.open ?? 0) > 0
  })

  const visible = new Set(matches.flatMap(path))
  visible.add(root)
  const chosen = selected == null ? undefined : byId.get(selected)
  const current =
    (chosen && (!q || matches.includes(chosen)) ? chosen : undefined) ??
    matches.filter((t) => t !== root).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))[0] ??
    matches[0] ??
    root
  const trail = path(current)
  if (!q) trail.forEach((t) => visible.add(t))

  const children = new Map<number, ExplorerThread[]>()
  for (const t of visible) {
    if (t.home == null) continue
    const list = children.get(t.home) ?? []
    list.push(t)
    children.set(t.home, list)
  }

  const choose = (t: ExplorerThread) => {
    select(t.id)
    setFolds((prev) => ({ ...prev, ...Object.fromEntries(path(t).map((p) => [p.id, false])) }))
  }

  // Open loops ledger: distinct threads with waiting decisions, reader notes, open todos, or live wait keys.
  const preferred = new Set((data.focusRooms ?? (typeof __FOCUS_ROOMS__ !== "undefined" ? __FOCUS_ROOMS__ : [])).map((name) => name.toLowerCase()))
  const openLoops = data.threads
    .filter((t) => {
      if (q && !matches.includes(t)) return false
      const share = shares?.get(t.id)
      return t.todos.length > 0 || (t.waits?.length ?? 0) > 0 || (share?.open ?? 0) > 0 || ((share?.newest ?? 0) > (share?.live ?? 0))
    })
    .map((t) => {
      const share = shares?.get(t.id)
      const roll = rollupOf(t.id)
      const lineage = path(t)
      const inFocus = lineage.some((p) => preferred.has(p.title.toLowerCase()))
      const gateCount = t.todos.filter((x) => Boolean(x.gate)).length
      const notes = share?.open ?? 0
      const score =
        gateCount * 1000 +
        (notes > 0 ? 500 + notes : 0) +
        (inFocus ? 120 : 0) +
        t.todos.length * 40 +
        (t.waits?.length ?? 0) * 20 +
        Math.min(100, roll.usd)
      return { t, share, roll, lineage, waiting: summarizeWaiting(t, share), score }
    })
    .sort((a, b) => b.score - a.score || (b.t.lastAt ?? 0) - (a.t.lastAt ?? 0))

  function branch(t: ExplorerThread, seen: number[]): React.ReactNode {
    if (seen.includes(t.id)) return null
    const rows = children.get(t.id) ?? []
    const folded = !q && (folds[t.id] ?? (all && !trail.includes(t) && seen.length > 0))
    const peak = Math.max(1, ...t.spark)
    const roll = rollupOf(t.id)
    const share = shares?.get(t.id)
    const Icon = t.home == null ? MessagesSquare : t.room ? Folder : FileText
    const Arrow = folded ? ChevronRight : ChevronDown
    const tip = t.path ? `${t.title} — ${shortPath(t.path)}` : t.title
    return (
      <li key={t.id}>
        <div className={cn("flex items-center rounded-md", current === t ? "bg-teal-600/10 text-teal-800 dark:text-teal-300" : "hover:bg-muted/60")}>
          {rows.length && !q ? (
            <button type="button" aria-expanded={!folded} aria-label={t.title} onClick={() => setFolds({ ...folds, [t.id]: !folded })} className="p-1.5">
              <Arrow className="size-4" />
            </button>
          ) : (
            <span className="w-7 shrink-0" />
          )}
          <button
            type="button"
            title={tip}
            aria-pressed={t === current}
            onClick={() => {
              if (q && !matches.includes(t)) clearQuery()
              choose(t)
            }}
            className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-2 text-left"
          >
            <Icon className="size-4 shrink-0 opacity-70" />
            <span className="truncate">{t.title}</span>
            <span className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums">
              {!!t.spark.length && (
                <span aria-hidden="true" className="hidden h-4 w-16 items-end gap-px md:flex">
                  {t.spark.map((n, i) => (
                    <span key={i} className="flex-1 bg-teal-600/65 dark:bg-teal-400/75" style={{ height: n ? Math.max(2, (16 * n) / peak) : 0 }} />
                  ))}
                </span>
              )}
              {t.todos.some((todo) => todo.gate) && <span className="text-amber-700 dark:text-amber-300">decision</span>}
              {(share?.open ?? 0) > 0 && <span className="text-sky-700 dark:text-sky-300">{share!.open} {share!.open === 1 ? "note" : "notes"}</span>}
              {roll.usd > 0 && <span className="text-muted-foreground">{fmtUsd(roll.usd)}</span>}
              {t.jobs.n > 0 && (
                <span className="text-muted-foreground">
                  {t.jobs.n} {hasRuns ? "" : "legacy "}
                  {t.jobs.n === 1 ? "job" : "jobs"}
                </span>
              )}
            </span>
          </button>
        </div>
        {!folded && rows.length > 0 && (
          <ul className="ml-3 border-l pl-1">
            {rows.sort((a, b) => Number(b.room) - Number(a.room) || a.title.localeCompare(b.title)).map((x) => branch(x, [...seen, t.id]))}
          </ul>
        )}
      </li>
    )
  }

  const currentRoll = rollupOf(current.id)
  const currentShare = shares?.get(current.id)
  const currentWaiting = summarizeWaiting(current, currentShare)
  const ownCost = (current.usd || 0) + (current.jobs.usd || 0)
  const hasSubtreeCost = current.room && currentRoll.usd > ownCost + 0.005
  const mail = data.edges.filter((e) => e.from === current.id || e.to === current.id).sort((a, b) => b.n - a.n)
  const label = "text-xs font-medium text-muted-foreground"

  return (
    <section aria-label="Your thread map" className="space-y-4 text-sm">
      {openLoops.length > 0 && (
        <div className="rounded-lg border bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Open loops & where to resume</h3>
              <p className="text-xs text-muted-foreground">Separate threads waiting on decisions, reader notes, todos or background runs.</p>
            </div>
            <button type="button" onClick={() => setShowLoops((v) => !v)} className="text-xs text-muted-foreground underline underline-offset-4">
              {showLoops ? "Hide" : `Show (${openLoops.length})`}
            </button>
          </div>
          {showLoops && (
            <div className="mt-2.5 divide-y border-t">
              {openLoops.slice(0, 8).map(({ t, roll, lineage, waiting }) => {
                const crumb = lineage.slice(0, -1).map((p) => p.title).join(" › ")
                const file = shortPath(t.path)
                return (
                  <div key={t.id} className="py-2 text-xs">
                    <div className="flex items-baseline justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => choose(t)}
                        className="min-w-0 flex-1 text-left break-words hover:underline"
                      >
                        <span className="font-medium text-foreground">{t.title}</span>
                        {crumb && <span className="ml-1.5 text-muted-foreground">{crumb}</span>}
                        {file && <span className="ml-1.5 inline-block max-w-full font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">{file}</span>}
                      </button>
                      <span className="flex shrink-0 items-baseline gap-2.5">
                        <span className="tabular-nums text-muted-foreground">{roll.usd > 0 ? fmtUsd(roll.usd) : "$0"}</span>
                        <button type="button" onClick={() => openThread(t.id)} className="font-medium text-teal-700 underline underline-offset-4 dark:text-teal-300">
                          Resume
                        </button>
                      </span>
                    </div>
                    {waiting.length > 0 && (
                      <div className="mt-0.5 break-words text-muted-foreground">{waiting.slice(0, 2).join(" · ")}</div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      <div>
        <div className="flex items-center justify-between gap-2 pb-2">
          <h3 className="font-medium">Your file tree & conversations</h3>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={all} onChange={(e) => showAll(e.target.checked)} />
            Include quiet threads
          </label>
        </div>
        <p className="border-b pb-2 text-xs text-muted-foreground">
          Main is the root. Folders are rooms, files are artifacts, each with its own conversation.{" "}
          <span className="hidden md:inline">Bars show model turns; costs roll up by branch. </span>
          Short-lived workers report back to the thread that started them.
        </p>
        {!hasRuns && <p className="pt-2 text-xs text-muted-foreground">This server does not list structured Worker runs here. Job counts cover legacy jobs only.</p>}
        {q && !matches.length ? (
          <p className="py-6">No matches. Try a room, file path, document, todo, wait key or memory topic.</p>
        ) : (
          <div className="grid gap-4 pt-3 md:grid-cols-[1fr_1fr]">
            <div className="max-h-[36vh] min-w-0 overflow-auto md:max-h-[62vh]">
              <ul>{branch(root, [])}</ul>
            </div>
            <div className="min-w-0 space-y-3 border-t pt-3 break-words md:border-t-0 md:border-l md:pt-1 md:pl-4">
              <div className={label}>{trail.slice(0, -1).map((t) => t.title).join(" › ") || "Root (Main)"}</div>
              <div>
                <h4 className="text-lg font-medium">{current.title}</h4>
                {current.path && <p className="mt-0.5 font-mono text-xs text-muted-foreground">{shortPath(current.path)}</p>}
              </div>
              <div className="flex flex-wrap gap-4">
                <button type="button" className="font-medium text-teal-700 underline underline-offset-4 dark:text-teal-300" onClick={() => openThread(current.id)}>
                  {current === root ? "Resume Main" : current.room ? "Open room conversation" : "Resume artifact conversation"}
                </button>
                <button type="button" className="underline underline-offset-4" onClick={() => onTape(current.id)}>
                  Follow in Tape
                </button>
              </div>
              <p className="text-xs text-muted-foreground">
                Last {data.days === 1 ? "24 hours" : `${data.days} days`} ·{" "}
                {current.lastAt
                  ? `Latest turn ${new Date(current.lastAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
                  : "No model turns"}
              </p>
              <dl className="grid grid-cols-2 gap-3 border-y py-3 sm:grid-cols-3">
                <div>
                  <dt className={label}>Spend</dt>
                  <dd className="text-lg tabular-nums">{fmtUsd(hasSubtreeCost ? currentRoll.usd : ownCost)}</dd>
                  <dd className="text-[11px] text-muted-foreground tabular-nums">
                    {hasSubtreeCost ? `branch (${fmtUsd(ownCost)} here)` : `${fmtUsd(current.usd)} model · ${fmtUsd(current.jobs.usd)} jobs`}
                  </dd>
                </div>
                <div>
                  <dt className={label}>Model turns</dt>
                  <dd className="text-lg tabular-nums">{fmtCount(current.turns)}</dd>
                  <dd className="text-[11px] text-muted-foreground tabular-nums">{fmtCount(current.said)} from you</dd>
                </div>
                <div>
                  <dt className={label}>{hasRuns ? "Workers" : "Legacy jobs"}</dt>
                  <dd className="text-lg tabular-nums">{fmtCount(current.jobs.n)}</dd>
                  <dd className="text-[11px] text-muted-foreground tabular-nums">{fmtCount(current.codemode ?? 0)} Code Mode</dd>
                </div>
              </dl>

              {currentWaiting.length > 0 && (
                <div>
                  <h5 className={label}>What is waiting</h5>
                  <ul className="mt-1 space-y-1 text-xs">
                    {currentWaiting.map((line, i) => (
                      <li key={i} className={line.startsWith("Decision:") ? "font-medium text-amber-700 dark:text-amber-300" : ""}>
                        {line}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {current.todos.length > 0 && (
                <div>
                  <h5 className={label}>Open work owned here</h5>
                  {current.todos.map((t) => (
                    <p key={t.id} className="mt-1 text-xs">
                      {t.gate && <strong className="text-amber-700 dark:text-amber-300">Needs you · </strong>}
                      <span className="font-mono text-muted-foreground">{t.id}</span> — {t.text}
                      {typeof t.gate === "string" && <span className="block text-muted-foreground">{t.gate}</span>}
                    </p>
                  ))}
                </div>
              )}

              {!!current.jobs.recent?.length && (
                <div>
                  <h5 className={label}>Short-lived workers reporting back</h5>
                  <ul className="mt-1 ml-1 border-l">
                    {current.jobs.recent.map((job, index) => (
                      <li key={index} className="flex items-baseline gap-2 py-0.5 text-xs">
                        <span className="w-3 shrink-0 border-t" />
                        <span className="min-w-0 break-all">{job.name}</span>
                        <span className="ml-auto text-muted-foreground">{job.status.toLowerCase()}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <h5 className={label}>Thread mail</h5>
                {!mail.length && <p className="mt-1 text-xs text-muted-foreground">No recorded exchanges in this period.</p>}
                {mail.map((e) => {
                  const incoming = e.to === current.id
                  const other = byId.get(incoming ? e.from : e.to)
                  return (
                    other && (
                      <button
                        type="button"
                        key={`${e.from}-${e.to}`}
                        className="flex w-full items-baseline gap-2 py-1 text-left text-xs hover:underline"
                        onClick={() => {
                          clearQuery()
                          choose(other)
                        }}
                      >
                        <span className="text-muted-foreground">{incoming ? "From" : "To"}</span>
                        {other.title}
                        <span className="ml-auto tabular-nums">{e.n}</span>
                      </button>
                    )
                  )
                })}
              </div>
              {!!current.knows.length && <p className={label}>Cited in memory · {current.knows.join(" · ")}</p>}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
