// The Workers window: the cels of the Rex sheet, and the jobs agents do in them for log. One sentence on whether
// anything needs the user, then Needs you (each blocked cel's answer one tap away), then three views of the same cels (the
// last one used is kept on this device): Sheet (Excel-style formula bar + live value grid, with a spatial Panes toggle),
// By state, By todo. A tap on a cel opens its panel (job, todo, thread, state, time, cost, direct actions; formula,
// earlier runs and live screen under it): beside the view when wide, replacing it (with Back) when narrow.
import { useCallback, useEffect, useMemo, useState } from "react"
import { ChevronLeft, ExternalLink, EyeOff, GitMerge, LayoutGrid, PanelTop, Square, X } from "lucide-react"
import { Answer, Cel, Glyph, celName, postCel, postRun, postSheet, runShownState, shownState, stateOf, stopped, titleOf, useFeeds, useSheet, useWide, windowOf, type CelInfo, type Sheet, type State, type StructuredRun } from "@/components/cel"
import { CostPill } from "@/components/CostPill"
import { CostAlert } from "@/components/CostAlert"
import { HoldupLine, useTodosLive } from "@/components/HoldupLine"
import { formatHoldup, type Live } from "@/lib/holdup"
import { Modal } from "@/components/Modal"
import { SheetGrid } from "@/components/SheetGrid"
import { fmtTok } from "@/components/SheetTiles"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { SheetTarget } from "@/lib/cels"
import { usd } from "@/lib/cost"
import { openModal } from "@/lib/modals"
import { cn } from "@/lib/utils"
import { adopt, useView } from "@/lib/view"

export { WorkerCel } from "@/components/cel"

type Row = [string, CelInfo]
// A job or run sheet.ts found stale (a "running" record on an idle cel), drawn grey. The rule is sheet.ts's.
type Stale = { stale?: boolean }
// A cel sheet.ts calls working though Rex says idle: its agent sits at its prompt with background shells or monitors.
const bgOf = (i: CelInfo) => (i as CelInfo & { background?: string }).background
const inBg = (i: CelInfo) => (bgOf(i) ? `${bgOf(i)} in background` : undefined)
// The server's state; from the program status alone while log still runs a sheet.ts older than this window.
const hasWork = (i: CelInfo) => !!i.job
// ---- Costs (UI.md §Rules 7 v16): pills only in the cel's panel; rows, tiles and todo headings show only the ! alert
// ($100+, acknowledged from its popover in components/CostAlert until the next $100 step).
const Alert = ({ cost, kind, id, className }: { cost?: number; kind: "job" | "todo"; id?: string; className?: string }) => (id ? <CostAlert cost={cost} item={{ kind, id }} className={className} /> : null)
const jobId = (j?: unknown) => (j as { id?: string } | undefined)?.id
// GET /api/cost/items ({ jobs, todos } by id, in dollars) is the one source once log serves it. While it answers 404
// (or anything not JSON), the sheet's own figures stand in: each job record's usage.cost, and sheet.ts's todoCosts.
type Items = { jobs?: Record<string, number>; todos?: Record<string, number> }
type Costs = { job: (j?: { cost?: number }) => number | undefined; todo: (t: string) => number | undefined }
function useCosts(sheet?: Sheet): Costs {
  const [items, setItems] = useState<Items>()
  useEffect(() => {
    let alive = true
    const load = () => fetch("/api/cost/items").then((r) => (r.ok && r.headers.get("content-type")?.includes("json") ? r.json() : undefined)).then((d) => alive && setItems(d && typeof d === "object" ? d : undefined)).catch(() => {})
    load()
    const t = setInterval(load, 15000)
    return () => { alive = false; clearInterval(t) }
  }, [])
  const local = (sheet as (Sheet & { todos?: Record<string, number> }) | undefined)?.todos
  return useMemo(
    () => (items ? { job: (j) => { const id = jobId(j); return id ? items.jobs?.[id] : undefined }, todo: (t) => items.todos?.[t] } : { job: (j) => j?.cost, todo: (t) => local?.[t] }),
    [items, local],
  )
}

// ---- Words ----
const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]
const num = (n: number) => WORDS[n] ?? String(n)
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const dur = (ms: number, m = Math.floor(ms / 60000)) => (m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d`)
const ago = (at?: number) => (at ? `${dur(Date.now() - at)} ago` : "")
// A working cel in a word or two: its todo, else its job's title up to the first comma (capped cleanly), else its bare address.
const short = (i: CelInfo) => {
  if (i.job?.todo) return i.job.todo
  const t = i.job?.title?.split(/[,:(]/)[0].trim()
  if (t) return t.length > 36 ? `${t.slice(0, 35)}…` : t
  return i.label
}
const runShort = (r: StructuredRun) => {
  if (r.todo) return r.todo
  const t = r.name?.split(/[,:(]/)[0].trim()
  if (t) return t.length > 36 ? `${t.slice(0, 35)}…` : t
  return r.id.slice(-10)
}

const isCelAddr = (s: string) => /^[01]*\.[01]*$/.test(s)
const waitTarget = (s: string) => (isCelAddr(s) ? `cel(${s})` : s)

// The status sentence, from the cels' and structured runs' states: "Nothing needs you. Two working (mark-final, e1-noise); one check
// waits on cel(00.00); four idle." Idle counts only cels with work of their own (finished runs are history, not idle cels).
function sentence(rows: Row[], runs: StructuredRun[] = []) {
  const [needs, working, waiting, idle] = STATES.map(([s]) => rows.filter(([, i]) => shownState(i) === s && (s !== "idle" || hasWork(i))).map(([, i]) => i))
  const askingRuns = runs.filter((r) => runShownState(r) === "needs")
  const workingRuns = runs.filter((r) => runShownState(r) === "working")
  const waitingRuns = runs.filter((r) => runShownState(r) === "waiting")
  const needsNames = [...needs.map(celName), ...askingRuns.map(runShort)]
  const first = needsNames.length ? `${needsNames.join(", ")} need${needsNames.length === 1 ? "s" : ""} you.` : "Nothing needs you."
  const parts: string[] = []
  const workingNames = [...working.map(short), ...workingRuns.map(runShort)]
  if (workingNames.length) parts.push(`${num(workingNames.length)} working (${workingNames.join(", ")})`)
  const waitingItems = [
    ...waiting.map((i) => ({ addr: i.job?.waitingOn ?? "", check: !!i.job?.check })),
    ...waitingRuns.map((r) => ({ addr: r.dependsOn?.[0] ?? "", check: false })),
  ]
  for (const addr of new Set(waitingItems.map((w) => w.addr))) {
    const cs = waitingItems.filter((w) => w.addr === addr)
    const what = cs.every((w) => w.check) ? "check" : "job"
    const n = `${num(cs.length)} ${what}${cs.length === 1 ? "" : "s"}`
    parts.push(addr ? `${n} wait${cs.length === 1 ? "s" : ""} on ${waitTarget(addr)}` : `${n} queued`)
  }
  const halted = rows.filter(([, i]) => stopped(i)).map(([, i]) => i)
  if (halted.length) parts.push(`${num(halted.length)} stopped (${halted.map(short).join(", ")})`)
  const rest = idle.filter((i) => !stopped(i))
  if (rest.length) parts.push(`${num(rest.length)} idle`)
  return parts.length ? `${first} ${cap(parts.join("; "))}.` : first
}

// What a cel's row says under its title: the question, its agent's words, what it waits on, or how its job ended.
const noteOf = (i: CelInfo) => {
  if (stopped(i)) return ["stopped", ago(i.since), i.status?.msg].filter(Boolean).join(" · ")
  const s = stateOf(i)
  if (s === "needs") return i.choices?.question ?? i.status?.msg ?? i.job?.result ?? i.job?.outcome
  if (s === "waiting") return i.job?.waitingOn ? `waiting on ${waitTarget(i.job.waitingOn)}` : "queued"
  if (s === "working") return i.stuck ? `stuck: ${i.stuck.why}` : bgOf(i) ? [inBg(i), i.line].filter(Boolean).join(" · ") : (i.status?.msg ?? i.line)
  return i.job ? [i.job.outcome, i.job.end && ago(i.job.end)].filter(Boolean).join(" · ") : undefined
}

// ---- Answers sent from the window, shown until the cel's status moves on ----
function useAnswers(sheet?: Sheet) {
  const [answers, setAnswers] = useState<Record<string, { at?: string; text: string }>>({})
  const sent = useMemo(() => {
    const out: Record<string, string> = {}
    for (const [b, a] of Object.entries(answers)) if (sheet?.blocks[b]?.status?.at === a.at) out[b] = a.text
    return out
  }, [answers, sheet])
  const answer = useCallback(
    async (b: string, what: string) => {
      const i = sheet?.blocks[b]
      if (!i || sent[b]) return
      const macro = i.label === "macro" && { allowMacro: true }
      const say = (text: string) => setAnswers((a) => ({ ...a, [b]: { at: i.status?.at, text } }))
      say(what === "enter" ? "Sent Enter" : what.startsWith("text:") ? "Sent" : `Sent ${what}`)
      const err = what === "enter" ? await postCel(b, "key", { key: "enter", ...macro }) : await postCel(b, "write", what.startsWith("text:") ? { text: what.slice(5), enter: true, ...macro } : { text: what, ...macro })
      if (err) say(`error: ${err}`)
    },
    [sheet, sent],
  )
  return { sent, answer }
}

// ---- A cel as a row (By state, By todo, Needs you): mark, address, job, note; a blocked one's answer under it ----
type Pick = { sel?: string; pick: (b: string) => void; sent: Record<string, string>; answer: (b: string, what: string) => void; costs: Costs }
function CelRow({ row: [b, i], sel, pick, sent, answer, costs }: { row: Row } & Pick) {
  const blocked = i.status?.state === "blocked"
  const note = !blocked && noteOf(i)
  return (
    <div className={cn("flex flex-col gap-1.5 rounded-lg", b === sel && "bg-muted")}>
      <Button variant="ghost" data-cel={i.label} data-use="Open cel" onClick={() => pick(b)} className="h-auto min-h-11 flex-col items-stretch gap-0.5 px-2 py-1.5 text-left font-normal whitespace-normal md:min-h-0">
        <span className="flex items-center gap-2">
          <Glyph i={i} /><span className="w-14 shrink-0 font-mono text-meta text-muted-foreground">{i.label}</span><span className="min-w-0 flex-1 truncate text-sm">{titleOf(i)}</span><Alert cost={costs.job(i.job)} kind="job" id={jobId(i.job)} className="shrink-0" />
        </span>
        {note && <span className={cn("line-clamp-2 pl-[5.5rem] font-mono text-xs break-words", shownState(i) === "needs" ? "text-foreground" : "text-muted-foreground")}>{note}</span>}
      </Button>
      {blocked && <div className="max-w-2xl pb-2 pl-[4.6rem]"><Answer info={i} sent={sent[b]} onSend={(w) => answer(b, w)} /></div>}
    </div>
  )
}

// A group of cel rows under a heading; a todo's heading shows ! when its cost is $100+.
function Group({ title, rows, cost, todo, holdup, ...p }: { title: string; rows: Row[]; cost?: number; todo?: string; holdup?: Live } & Pick) {
  if (!rows.length) return null
  const now = Date.now()
  return (
    <section className="flex flex-col" data-todo={todo}>
      <h3 className="flex items-center gap-2 px-2 pb-1 text-meta font-medium tracking-wide text-muted-foreground uppercase">
        <span className="min-w-0 flex-1 truncate">{title}</span><Alert cost={cost} kind="todo" id={todo} className="shrink-0 normal-case" />
      </h3>
      {holdup && formatHoldup(holdup, undefined, now, "sheet") && <HoldupLine live={holdup} now={now} variant="sheet" className="px-2 pb-1" />}
      {rows.map((r) => <CelRow key={r[0]} row={r} {...p} />)}
    </section>
  )
}

const STATES: [State, string][] = [["needs", "Needs you"], ["working", "Working"], ["waiting", "Waiting"], ["idle", "Idle"]]
// By todo: the cels under the todo they serve, in sheet order; the ones serving none last.
function byTodo(rows: Row[]) {
  const todos = [...new Set(rows.map(([, i]) => i.job?.todo ?? ""))].sort((a, b) => +!a - +!b)
  return todos.map((t) => [t, rows.filter(([, i]) => (i.job?.todo ?? "") === t)] as const)
}

// A job's model as the panel says it: the engine's word as is, a transcript's id without its provider/ or claude- prefix.
const modelName = (m: string) => m.replace(/^[^/]+\//, "").replace(/^claude-/, "")

// ---- A cel's panel: its job, direct actions, full result, live screen and earlier jobs ----
function More({ label, open, onOpenChange, children }: { label: string; open?: boolean; onOpenChange?: (o: boolean) => void; children: React.ReactNode }) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger data-use="Fold" className="group cursor-pointer text-note text-muted-foreground hover:text-foreground">
        <span className="inline-block transition-transform group-data-[state=open]:rotate-90">›</span> {label}
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2">{children}</CollapsibleContent>
    </Collapsible>
  )
}

function Panel({
  block,
  sheet,
  onClose,
  onExpand,
  sent,
  answer,
  costs,
}: {
  block: string
  sheet: Sheet
  pick: (b: string) => void
  onClose?: () => void
  onExpand: () => void
} & Pick) {
  const i = sheet.blocks[block]
  const liveState = i ? shownState(i) : "idle"
  // Auto-open the live terminal for active or blocked cels; fold for idle so browsing stays calm.
  const [screen, setScreen] = useState(() => liveState === "working" || liveState === "needs")
  const [actBusy, setActBusy] = useState<string>()
  const [actMsg, setActMsg] = useState<{ text: string; err?: boolean }>()
  const feed = useFeeds(screen ? [block] : [])
  if (!i) return <div className="p-4 text-note text-muted-foreground">This cel has closed.</div>
  const j = i.job
  const running = stateOf(i) === "working" && j?.start && !j.end
  const time = j?.start ? dur((j.end ?? Date.now()) - j.start) : j?.set ? `queued ${dur(Date.now() - j.set)}` : i.since ? dur(Date.now() - i.since) : ""
  const jc = costs.job(j)
  const cost = jc !== undefined ? `${usd(jc)}${running ? " so far" : ""}` : ""
  const note = i.status?.state !== "blocked" && noteOf(i)
  const isCelAddr = /^[01]*\.[01]*$/.test(i.label)

  const doStop = async () => {
    setActBusy("stop"); setActMsg(undefined)
    const err = await postCel(block, "key", { key: "ctrl_c" })
    setActBusy(undefined)
    setActMsg(err ? { text: err, err: true } : { text: "Sent Ctrl-C" })
  }
  const doLand = async () => {
    if (!j?.id) return
    setActBusy("land"); setActMsg(undefined)
    const res = await postSheet("land", { job: j.id })
    setActBusy(undefined)
    setActMsg(res.error ? { text: res.error, err: true } : { text: res.out || "Landed" })
  }
  const doPlacement = async (action: "detach" | "float" | "attach") => {
    setActBusy(action); setActMsg(undefined)
    const res = await postSheet(action, { block })
    setActBusy(undefined)
    setActMsg(
      res.error
        ? { text: res.error, err: true }
        : { text: action === "detach" ? "Detached to background" : action === "float" ? "Floated in Rex" : "Attached to grid" },
    )
  }
  const isDetached = i.placement === "detached"
  const isFloating = i.layer === "floating"

  return (
    <div data-panel className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-2">
        <Glyph i={i} className="mt-1" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 font-mono text-meta text-muted-foreground">
            <span>{celName(i)}</span>
            {i.repo && <span>· {i.repo}</span>}
            {j && <span>· {j.contained ? "container" : "mac"}</span>}
          </div>
          <div className="text-sm font-medium break-words">{titleOf(i)}</div>
        </div>
        {onClose && <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close panel" className="shrink-0 rounded-full text-muted-foreground"><X className="size-4" /></Button>}
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note">
        <span>{[STATES.find(([s]) => s === stateOf(i))?.[1], stateOf(i) === "working" && inBg(i), time, cost, j?.tokens ? fmtTok(j.tokens) : ""].filter(Boolean).join(" · ")}</span>
        <CostPill cost={jc} />
        {j?.landed && <span className="font-mono text-xs text-emerald-700 dark:text-emerald-400">✓ {j.landed}</span>}
        {i.lastExit && (
          <span
            className={cn("font-mono text-xs", i.lastExit.exitCode === 0 ? "text-muted-foreground" : "text-destructive")}
            title={i.lastExit.error ?? `exit ${i.lastExit.exitCode}`}
          >
            exit {i.lastExit.exitCode}
          </span>
        )}
      </div>

      {/* Direct tactile actions */}
      {(isCelAddr || isDetached) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {liveState === "working" ? (
            <Button variant="outline" size="sm" disabled={!!actBusy} onClick={() => void doStop()} className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive">
              <Square className="size-3" />{actBusy === "stop" ? "Stopping…" : "Stop"}
            </Button>
          ) : (
            <>
              {j?.canLand && (
                <Button variant="outline" size="sm" disabled={!!actBusy} onClick={() => void doLand()} className="h-7 gap-1 px-2 text-xs text-emerald-700 dark:text-emerald-400">
                  <GitMerge className="size-3" />{actBusy === "land" ? "Landing…" : "Land"}
                </Button>
              )}
            </>
          )}
          {!isDetached && !isFloating && (
            <Button variant="outline" size="sm" disabled={!!actBusy} onClick={() => void doPlacement("float")} className="h-7 gap-1 px-2 text-xs" title="Float as Rex inspector layer">
              <PanelTop className="size-3" />{actBusy === "float" ? "Floating…" : "Float"}
            </Button>
          )}
          {!isDetached && (
            <Button variant="outline" size="sm" disabled={!!actBusy} onClick={() => void doPlacement("detach")} className="h-7 gap-1 px-2 text-xs" title="Keep running in background (session.detach_block)">
              <EyeOff className="size-3" />{actBusy === "detach" ? "Detaching…" : "Detach"}
            </Button>
          )}
          {(isDetached || isFloating) && (
            <Button variant="outline" size="sm" disabled={!!actBusy} onClick={() => void doPlacement("attach")} className="h-7 gap-1 px-2 text-xs" title="Place back in tiled grid (session.move_block)">
              <ExternalLink className="size-3" />{actBusy === "attach" ? "Attaching…" : "Attach"}
            </Button>
          )}
        </div>
      )}
      {actMsg && <div className={cn("font-mono text-xs", actMsg.err ? "text-destructive" : "text-muted-foreground")}>{actMsg.text}</div>}

      {j?.result && (
        <div className="rounded-md border border-border/70 bg-muted/30 px-2.5 py-2 font-mono text-xs leading-relaxed break-words text-foreground/90">
          {j.result}
        </div>
      )}
      {!j?.result && note && <div className="font-mono text-xs break-words text-muted-foreground">{note}</div>}
      {i.status?.state === "blocked" && <Answer info={i} sent={sent[block]} onSend={(w) => answer(block, w)} />}

      {(j?.todo || j?.model || j?.from || i.ports?.length || i.resume || isFloating || isDetached) && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-note text-muted-foreground">
          {(isFloating || isDetached) && <span className="font-mono text-xs text-sky-700 dark:text-sky-400">{isDetached ? "detached" : "floating"}</span>}
          {!!i.ports?.length && (
            <span className="flex flex-wrap items-center gap-1">
              Ports{" "}
              {i.ports.map((port) => (
                <a
                  key={port}
                  href={`http://localhost:${port}`}
                  target="_blank"
                  rel="noreferrer"
                  title={`Open localhost:${port} (or tunnel with: rex forward -L ${port}:localhost:${port})`}
                  className="rounded bg-emerald-500/12 px-1 py-0.5 font-mono text-[11px] text-emerald-700 hover:underline dark:text-emerald-400"
                >
                  :{port}
                </a>
              ))}
            </span>
          )}
          {i.resume && (
            <span
              className="font-mono text-xs"
              title={i.resume.trusted ? `Trusted resume rule: ${i.resume.rule ?? i.resume.program}` : `Untrusted resume: ${i.resume.untrusted_reason ?? "no_rule"}`}
            >
              Resume{" "}
              <span className={i.resume.trusted ? "text-emerald-700 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}>
                {i.resume.program}
                {i.resume.trusted ? (i.resume.rule ? ` (${i.resume.rule})` : " ✓") : ` (${i.resume.untrusted_reason ?? "untrusted"})`}
              </span>
            </span>
          )}
          {j?.model && <span data-model>Model <span className="text-foreground">{modelName(j.model)}</span>{j.modelWanted && j.modelWanted !== j.model && ` (asked ${j.modelWanted})`}</span>}
          {j?.from && (
            <span className="flex gap-1">
              Thread{" "}
              {j.from.id === "1" ? (
                <span className="text-foreground">main</span>
              ) : (
                <Button variant="link" size="sm" onClick={() => openModal({ kind: "artifact", id: Number(j.from!.id) })} className="h-auto p-0 text-note">
                  {j.from.title ?? `#${j.from.id}`}
                </Button>
              )}
            </span>
          )}
          {j?.todo && <span className="flex gap-1">Todo <Button variant="link" size="sm" onClick={() => openModal({ kind: "todo", id: j.todo! })} className="h-auto p-0 text-note">{j.todo}</Button></span>}
        </div>
      )}
      <div className="flex flex-col gap-2">
        <More label="Screen" open={screen} onOpenChange={setScreen}>
          <div className="flex flex-col overflow-hidden rounded-xl border"><Cel block={block} info={i} feed={feed(block)} onExpand={onExpand} embedded /></div>
        </More>
        {!!i.runs?.length && (
          <More label={`Earlier runs (${i.runs.length})`}>
            <ul className="flex flex-col gap-2">
              {i.runs.map((r, n) => (
                <li key={n} className="text-note">
                  <div className="flex flex-wrap gap-x-2">
                    <span className={cn("font-medium", (r as Stale).stale && "text-muted-foreground")}>{r.outcome}</span>
                    <span className="text-muted-foreground">{[r.name, ago(r.end ?? r.start), costs.job(r) !== undefined && usd(costs.job(r))].filter(Boolean).join(" · ")}</span>
                  </div>
                  {r.result && <div className="line-clamp-2 font-mono text-xs break-words text-muted-foreground">{r.result}</div>}
                </li>
              ))}
            </ul>
          </More>
        )}
      </div>
    </div>
  )
}

// ---- A job (workers/runner.ts): how it is going, what it said, and what the user can do with it ----
function RunPanel({ run, onClose }: { run: StructuredRun; onClose?: () => void }) {
  const [trace, setTrace] = useState<string>("")
  const [actBusy, setActBusy] = useState(false)
  const [actMsg, setActMsg] = useState<string>()

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const r = await fetch(`/api/runs/${run.id}/log`)
        if (r.ok && alive) {
          const j = await r.json()
          setTrace(typeof j?.log === "string" ? j.log : "")
        }
      } catch {}
    }
    load()
    if (run.status === "running") {
      const id = setInterval(load, 2500)
      return () => {
        alive = false
        clearInterval(id)
      }
    }
    return () => {
      alive = false
    }
  }, [run.id, run.status])

  const [reply, setReply] = useState("")
  const act = async (go: () => Promise<{ error?: string }>, said: string) => {
    setActBusy(true)
    setActMsg(undefined)
    const r = await go()
    setActBusy(false)
    setActMsg(r.error ?? said)
    return !r.error
  }
  const send = async () => {
    // An answer to an ASK is a reply; more work for a job that ended is the explicit resume control.
    if (reply.trim() && (await act(() => postRun(run.status === "asking" ? "answer" : "resume", { id: run.id, text: reply, attempt: run.attempt }), "sent"))) setReply("")
  }
  const contained = !!run.contained
  const open = ["running", "queued", "waiting"].includes(run.status)
  const canReply = !!run.ended && !!run.progress?.sessionId && !run.landed

  const state: State = run.status === "FAILED" ? "needs" : runShownState(run)
  const c = run.cost ?? 0

  return (
    <div data-panel className="flex flex-col gap-3 p-4">
      <div className="flex items-start gap-2">
        <Glyph i={{ label: run.id, state }} className="mt-1" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-meta text-muted-foreground">
            <span>{run.id}</span>
            {run.repo && <span>· {run.repo}</span>}
          </div>
          <div className="text-sm font-medium break-words">{run.name ?? run.id}</div>
        </div>
        {onClose && (
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close panel" className="shrink-0 rounded-full text-muted-foreground">
            <X className="size-4" />
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note">
        <span>{[run.status, contained ? "container" : "mac", run.model, run.ended ? ago(run.ended) : run.started ? ago(run.started) : undefined, c > 0 ? usd(c) : undefined].filter(Boolean).join(" · ")}</span>
        <CostPill cost={c} />
        {run.landed && <span className="font-mono text-xs text-emerald-700 dark:text-emerald-400">✓ {run.landed}</span>}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {run.canLand && (
          <Button variant="outline" size="sm" disabled={actBusy} onClick={() => void act(() => postSheet("land", { job: run.id }), "landed")} className="h-7 gap-1 px-2 text-xs text-emerald-700 dark:text-emerald-400">
            <GitMerge className="size-3" />Land
          </Button>
        )}
        {open && (
          <Button variant="outline" size="sm" disabled={actBusy} onClick={() => void act(() => postRun("stop", { id: run.id }), "stopping")} className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive">
            <Square className="size-3" />Stop
          </Button>
        )}
        {canReply && !contained && (
          <Button variant="outline" size="sm" disabled={actBusy} onClick={() => void act(() => postRun("open", { id: run.id }), "opened in Rex")} className="h-7 gap-1 px-2 text-xs">
            <ExternalLink className="size-3" />Open in Rex
          </Button>
        )}
      </div>
      {actMsg && <div className="font-mono text-xs text-muted-foreground">{actMsg}</div>}

      {run.result && (
        <div className="rounded-md border border-border/70 bg-muted/30 px-2.5 py-2 font-mono text-xs leading-relaxed break-words text-foreground/90">
          {run.result}
        </div>
      )}

      {canReply && (
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); void send() }}>
          <input value={reply} onChange={(e) => setReply(e.target.value)} placeholder={run.status === "asking" ? "Answer it" : "Give it more to do"} className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-base outline-none focus:border-brand md:text-sm" />
          <Button type="submit" size="sm" disabled={actBusy || !reply.trim()} className="h-8">Send</Button>
        </form>
      )}

      {!!run.dependsOn?.length && (
        <div className="font-mono text-xs text-muted-foreground">
          Depends on: <span className="text-foreground">{run.dependsOn.join(", ")}</span>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <div className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">What it printed</div>
        <pre className="max-h-80 overflow-auto rounded-md border border-zinc-800/80 bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-200">
          {trace || "(nothing yet)"}
        </pre>
      </div>
    </div>
  )
}

// ---- The window ----
const VIEWS = { map: "Sheet", state: "By state", todo: "By todo" }
type View = keyof typeof VIEWS
const VIEW = "sheet.view" // view state (lib/view.ts)
adopt(VIEW, "log.workers.view", (s) => s)

export default function SheetViewer({ target, onClose, embedded }: { target: SheetTarget; onClose: () => void; embedded?: boolean }) {
  const wide = useWide()
  const { sheet, error } = useSheet()
  const [kept, setView] = useView<string>(VIEW, "map")
  const view: View = kept === "state" || kept === "todo" ? kept : "map"
  const [picked, setPicked] = useState<string>()
  const [pickedRunId, setPickedRunId] = useState<string>()
  const [alone, setAlone] = useState<string>() // a cel opened alone, full size (⤢ in its screen)
  const { sent, answer } = useAnswers(sheet)
  const costs = useCosts(sheet)
  const live = useTodosLive("sheet")
  const feedAlone = useFeeds(alone ? [alone] : [])
  // A cel asked for by link (#plex/<address or worker>; the legacy #sheet/<...> too) is picked once the sheet is in.
  const want = target.cel
  const wanted = useMemo(() => {
    if (!want || !sheet) return undefined
    if (want.block && sheet.blocks[want.block]) return want.block
    return Object.entries(sheet.blocks).find(([, i]) => (want.worker && i.worker === want.worker) || (want.label && i.label === want.label))?.[0]
  }, [want, sheet])
  useEffect(() => setPicked(wanted), [wanted])
  const rows: Row[] = useMemo(() => (sheet ? windowOf(sheet).cels.filter((c) => sheet.blocks[c.block]).map((c) => [c.block, sheet.blocks[c.block]]) : []), [sheet])
  const sel = picked && sheet?.blocks[picked] ? picked : undefined
  const selRun = pickedRunId ? sheet?.structuredRuns?.find((r) => r.id === pickedRunId) : undefined
  const pick = (b: string) => {
    setPickedRunId(undefined)
    setPicked((p) => (p === b && wide ? undefined : b))
  }
  const pickRun = (id: string) => {
    setPicked(undefined)
    setPickedRunId((cur) => (cur === id && wide ? undefined : id))
  }
  const p: Pick = { sel, pick, sent, answer, costs }
  const choose = (v: string) => setView(v)
  const needs = rows.filter(([, i]) => shownState(i) === "needs")
  const missing = !!want && !!sheet && !wanted
  const overview = sheet ? (
    <div className="flex flex-col gap-4 px-3 pt-3 pb-[max(env(safe-area-inset-bottom),12px)]">
      <p data-sentence className="max-w-2xl text-sm text-pretty">{missing ? `No ${want?.worker ?? `cel(${want?.label})`} in the sheet now. ` : ""}{sentence(rows, sheet.structuredRuns)}</p>
      {view === "todo" && <Group title="Needs you" rows={needs} {...p} />}
      <Tabs value={view} onValueChange={choose}>
        <TabsList>{Object.entries(VIEWS).map(([v, name]) => <TabsTrigger key={v} value={v}>{name}</TabsTrigger>)}</TabsList>
        <TabsContent value="map" className="pt-2">
          <SheetGrid sheet={sheet} sel={sel} pick={pick} pickedRunId={pickedRunId} onPickRun={pickRun} sent={sent} answer={answer} />
        </TabsContent>
        <TabsContent value="state" className="flex flex-col gap-3 pt-2">
          {STATES.map(([s, title]) => <Group key={s} title={title} rows={rows.filter(([, i]) => shownState(i) === s)} {...p} />)}
        </TabsContent>
        <TabsContent value="todo" className="flex flex-col gap-3 pt-2">
          {byTodo(rows).map(([t, rs]) => <Group key={t} title={t ? `Todo ${t}` : "No todo"} rows={rs} todo={t || undefined} cost={t ? costs.todo(t) : undefined} holdup={t ? live[t] : undefined} {...p} />)}
        </TabsContent>
      </Tabs>
    </div>
  ) : (
    <div className="grid h-40 place-items-center text-note text-muted-foreground">{error ? "Can't reach Rex." : "Loading the sheet…"}</div>
  )
  const panel = sel && sheet ? (
    <Panel key={sel} block={sel} sheet={sheet} onClose={wide ? () => setPicked(undefined) : undefined} onExpand={() => setAlone(sel)} {...p} />
  ) : selRun ? (
    <RunPanel key={selRun.id} run={selRun} onClose={wide ? () => setPickedRunId(undefined) : undefined} />
  ) : undefined
  const back = alone ? () => setAlone(undefined) : !wide && (sel || selRun) ? () => { setPicked(undefined); setPickedRunId(undefined) } : undefined

  const body =
    alone && sheet ? (
      <Cel key={alone} block={alone} info={sheet.blocks[alone]} feed={feedAlone(alone)} onBack={() => setAlone(undefined)} />
    ) : wide ? (
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain">{overview}</div>
        {panel && <div className="w-[clamp(360px,36%,500px)] shrink-0 overflow-y-auto overscroll-contain border-l">{panel}</div>}
      </div>
    ) : (
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{panel || overview}</div>
    )

  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-sheet>
        {back && (
          <div className="flex shrink-0 items-center border-b px-2 py-1">
            <Button variant="ghost" size="sm" onClick={back} className="h-8 gap-1 px-2 text-xs text-muted-foreground">
              <ChevronLeft className="size-4" />
              Back to workers
            </Button>
          </div>
        )}
        {body}
      </div>
    )
  }

  return (
    <Modal wide title="Workers" icon={<LayoutGrid className="size-4" />} back={back} lesson="workers" onClose={onClose} data-modal="sheet" data-sheet>
      {body}
    </Modal>
  )
}
