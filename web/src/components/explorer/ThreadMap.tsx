// The atlas has two different relationships. Indentation shows home, arrows show recorded mail.
import { useState } from "react"
import { ChevronDown, ChevronRight, FileText, Folder, MessagesSquare } from "lucide-react"
import { fmtCount, openThread, type AtlasData, type AtlasThread } from "./types"
import { cn } from "@/lib/utils"

export function ThreadMap({ data, query, clearQuery, onTape }: { data: AtlasData; query: string; clearQuery: () => void; onTape: (id: number) => void }) {
  const [selected, select] = useState<number>()
  const [folds, setFolds] = useState<Record<number, boolean>>({})
  const [all, showAll] = useState(false)
  const byId = new Map(data.threads.map(t => [t.id, t]))
  const children = new Map<number, AtlasThread[]>()
  const root = data.threads.find(t => t.home == null)
  if (!root) return <p>No rooms to show yet.</p>
  const path = (t: AtlasThread) => {
    const lineage = [t]
    while (lineage[0].home != null) {
      const parent = byId.get(lineage[0].home)
      if (!parent || lineage.includes(parent)) break
      lineage.unshift(parent)
    }
    return lineage
  }
  const hasRuns = data.threads.some(t => t.jobs.recent !== undefined)
  const q = query.trim().toLowerCase()
  const linked = new Set(data.edges.flatMap(e => [e.from, e.to]))
  const matches = data.threads.filter(t => q
    ? [t.title, ...t.knows, ...(t.jobs.recent ?? []).map(j => j.name), ...t.todos.map(x => x.text)].some(s => s.toLowerCase().includes(q))
    : all || t.turns || t.said || t.jobs.n || linked.has(t.id) || t.todos.some(x => x.gate))
  const visible = new Set(matches.flatMap(path))
  visible.add(root)
  const chosen = selected == null ? undefined : byId.get(selected)
  const current = (chosen && (!q || matches.includes(chosen)) ? chosen : undefined) ??
    matches.filter(t => t !== root).sort((a,b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))[0] ?? matches[0] ?? root
  const trail = path(current)
  if (!q) trail.forEach(t => visible.add(t))
  for (const t of visible) {
    if (t.home == null) continue
    const list = children.get(t.home) ?? []
    list.push(t)
    children.set(t.home, list)
  }
  const choose = (t: AtlasThread) => {
    select(t.id)
    setFolds(prev => ({ ...prev, ...Object.fromEntries(path(t).map(p => [p.id, false])) }))
  }
  function branch(t: AtlasThread, seen: number[]): React.ReactNode {
    if (seen.includes(t.id)) return null
    const rows = children.get(t.id) ?? []
    const folded = !q && (folds[t.id] ?? (all && !trail.includes(t) && seen.length > 0))
    const peak = Math.max(1, ...t.spark)
    const Icon = t.home == null ? MessagesSquare : t.room ? Folder : FileText
    const Arrow = folded ? ChevronRight : ChevronDown
    return <li key={t.id}>
      <div className={cn("flex items-center rounded-md", current === t ? "bg-teal-600/10 text-teal-800 dark:text-teal-300" : "hover:bg-muted/60")}>
        {rows.length && !q ? <button type="button" aria-expanded={!folded} aria-label={t.title} onClick={() => setFolds({ ...folds, [t.id]: !folded })} className="p-1.5"><Arrow className="size-4" /></button> : <span className="w-7 shrink-0" />}
        <button type="button" title={t.title} aria-pressed={t === current} onClick={() => { if (q && !matches.includes(t)) clearQuery(); choose(t) }}
          className="flex min-w-0 flex-1 items-center gap-2 py-2 pr-2 text-left">
          <Icon className="size-4 shrink-0 opacity-70"/><span className="truncate">{t.title}</span>
          <span className="ml-auto flex shrink-0 items-center gap-2 text-xs tabular-nums">
            {!!t.spark.length && <span aria-hidden="true" className="hidden h-4 w-16 items-end gap-px md:flex">
              {t.spark.map((n, i) => <span key={i} className="flex-1 bg-teal-600/65 dark:bg-teal-400/75" style={{height: n ? Math.max(2, 16 * n / peak) : 0}} />)}
            </span>}
            {t.todos.some(todo => todo.gate) && <span className="text-amber-700 dark:text-amber-300">decision</span>}
            {t.jobs.n > 0 && <span>{t.jobs.n} {hasRuns ? "" : "legacy "}{t.jobs.n === 1 ? "job" : "jobs"}</span>}
          </span>
        </button>
      </div>
      {!folded && rows.length > 0 && <ul className="ml-3 border-l pl-1">{rows.sort((a,b) => Number(b.room)-Number(a.room) || a.title.localeCompare(b.title)).map(x => branch(x,[...seen,t.id]))}</ul>}
    </li>
  }
  const mail = data.edges.filter(e => e.from === current.id || e.to === current.id).sort((a,b) => b.n-a.n)
  const label = "text-xs font-medium text-muted-foreground"
  return <section aria-label="Your thread map" className="text-sm">
    <div className="flex items-center justify-between gap-2 pb-2">
      <h3 className="font-medium">Your threads</h3>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={all} onChange={e => showAll(e.target.checked)} />Include quiet threads</label>
    </div>
    <p className="border-b pb-2 text-xs text-muted-foreground">Nested by home room. <span className="hidden md:inline">Bars show model turns over time, scaled per thread. </span>Job counts belong to the thread that started them.</p>
    {!hasRuns && <p className="pt-2 text-xs text-muted-foreground">This server does not list structured Worker runs here. Job counts cover legacy jobs only.</p>}
    {q && !matches.length ? <p className="py-6">No matches. Try a room, document, todo or memory topic.</p> :
    <div className="grid gap-4 pt-3 md:grid-cols-[1fr_1fr]">
      <div className="max-h-[36vh] min-w-0 overflow-auto md:max-h-[62vh]">
        <ul>{branch(root, [])}</ul>
      </div>
      <div className="min-w-0 space-y-3 border-t pt-3 break-words md:border-t-0 md:border-l md:pt-1 md:pl-4">
        <div className={label}>{trail.slice(0,-1).map(t => t.title).join(" › ") || "Outermost room"}</div>
        <h4 className="text-lg font-medium">{current.title}</h4>
        <div className="flex flex-wrap gap-4">
          <button className="underline underline-offset-4" onClick={() => openThread(current.id)}>{current === root ? "Inspect Main" : current.room ? "Open room" : "Open artifact"}</button>
          <button className="underline underline-offset-4" onClick={() => onTape(current.id)}>Follow in Tape</button>
        </div>
        <p className="text-xs text-muted-foreground">Last {data.days === 1 ? "24 hours" : data.days+" days"} · {current.lastAt ? "Latest turn " + new Date(current.lastAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "No model turns"}</p>
        <dl className="grid grid-cols-2 gap-3 border-y py-3">{([["Your messages",current.said],["Model turns",current.turns],["Code Mode calls",current.codemode ?? 0],[hasRuns ? "Worker jobs" : "Legacy jobs",current.jobs.n]] as const).map(([name,n]) =>
          <div key={name}><dt className={label}>{name}</dt><dd className="text-lg tabular-nums">{fmtCount(n)}</dd></div>)}</dl>
        {!!current.jobs.recent?.length && <div>
          <h5 className={label}>Recent jobs from this thread</h5>
          <ul className="mt-1 ml-1 border-l">{current.jobs.recent.map((job, index) =>
            <li key={index} className="flex items-baseline gap-2 py-0.5">
              <span className="w-3 shrink-0 border-t" /><span className="min-w-0 break-all">{job.name}</span>
              <span className="ml-auto text-xs text-muted-foreground">{job.status.toLowerCase()}</span>
            </li>)}</ul>
        </div>}
        {current.todos.length > 0 && <div><h5 className={label}>Open work</h5>{current.todos.map(t => <p key={t.id} className="mt-1">{t.gate && <strong>Needs you · </strong>}{t.text}</p>)}</div>}
        <div><h5 className={label}>Thread mail</h5>
          {!mail.length && <p className="mt-1 text-xs">No recorded exchanges in this period.</p>}
          {mail.map(e => {
            const incoming = e.to === current.id
            const other = byId.get(incoming ? e.from : e.to)
            return other && <button key={e.from+"-"+e.to} className="flex w-full items-baseline gap-2 py-1 text-left hover:underline" onClick={() => { clearQuery(); choose(other) }}>
              <span className="text-muted-foreground">{incoming ? "From" : "To"}</span>{other.title}<span className="ml-auto tabular-nums">{e.n}</span>
            </button>
          })}
        </div>
        {!!current.knows.length && <p className={label}>Cited in memory · {current.knows.join(" · ")}</p>}
      </div>
    </div>}
  </section>
}
