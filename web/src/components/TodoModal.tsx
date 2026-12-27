// One todo's modal (#todo/<id>) and thread pin (TodoPin); the list lives in TodosList.tsx inside TodosShell.tsx.
// Shows what was done (log's outcome line) first, then the gate (the question; the buttons from the gate's record; then, under a quiet "written by a thread" rule, the thread's why and options, folded, with no live blocks), its status and next step, its sub-todos (each a modal stacked on it), its
// worker's cel live, the user's [todo <id>] messages, and "Work done": a row per job (cel, brief, when, its result line), then
// the commits whose Todo: trailer names it (unlanded ones folded). Steering never edits the list: a gate's answer
// or the text box sends an ordinary chat message as the user, tagged "[todo <id>] …", and log updates the list with its todo
// tool. (No Do this next / Pause / Drop / Split / Edit row.)
// Safety (todos.ts, events.ts): a todo whose worker kept failing shows a quiet #ERR in its row and modal, with the why
// and the attempts in the modal. Gates parked after
// parkDays are listed under Parked, after the others, still answerable, and not counted.
// A tap shows at once: the server writes the user's word onto the todo as `pending` the moment
// it gets it, and the Todos thread's next write clears it. A pending gate no longer waits on them (not amber, not
// counted); its row shows a spinner in place of its mark and "✓ X · time · being handled", the same line the
// modal shows. Left 30 min, it turns into `unhandled` ("not handled") and the gate waits on him again.
import { lazy, Suspense, useContext, useEffect, useState } from "react"
import { Check, ChevronDown, ChevronRight, LoaderCircle, SendHorizontal, Star } from "lucide-react"
import Markdown from "react-markdown"
import type { MarkdownSetup } from "@/components/FileViewer"
import { Replies } from "@/components/Message"
import { Fold } from "@/components/Fold"
import { Modal } from "@/components/Modal"
import { Button } from "@/components/ui/button"
import { HoldupLine, useTodosLive } from "@/components/HoldupLine"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Input } from "@/components/ui/input"
import { fileTarget, openFile } from "@/lib/files"
import { REVIEW, reviewAnswer, type ReviewPick } from "@/lib/review"
import { useMobile } from "@/lib/mobile"
import { closeAll, openModal } from "@/lib/modals"
import { cn } from "@/lib/utils"
import { gateView, tapLabel } from "@/lib/tap"
import { groupTodos, isMine, lastSeen, parkedOf, simpleGroups } from "@/lib/briefing"
import { formatHoldup, type Live, type PrLive } from "@/lib/holdup"
export type { Live, PrLive }
export { groupTodos, isMine, parkedOf, simpleGroups }
import { Num } from "@/components/Num"
import { CostPill } from "@/components/CostPill"
import { ackCost, costKey, usd } from "@/lib/cost"
import { useTodoCostJobs, useTodoCosts } from "@/lib/todoCost"
import { Item } from "@/components/ui/item"
import { toast } from "sonner"

const WorkerCel = lazy(() => import("@/components/Sheet").then((m) => ({ default: m.WorkerCel })))

export type TodoPr = {
  repo: string
  number: number
  head: string
  branch?: string
  title?: string
  url?: string
  state: "open" | "draft" | "merged" | "closed"
  mergeSha?: string
  checks?: "pending" | "pass" | "fail" | "unknown"
  review?: { status: string; reviewer?: string; reviewedHead?: string; requestedAt?: number }
  mergeCriterion?: string
  holdReason?: string
  deadlineAt?: number
  deployGate?: { status: "pending" | "satisfied"; summary: string; ref?: string; updatedAt?: number }
  ownershipUnknown?: boolean
  notifiedKey?: string
  escalatedAt?: number
  updatedAt?: number
}

export type Todo = {
  id: string
  text: string
  status: "pending" | "active" | "done"
  parent?: string
  next?: string
  worker?: string
  gate?: string
  choices?: string[]
  outcome?: string
  detail?: string // a gate's why and options, markdown, behind a tap
  spans?: [number, number | null][]
  gateAt?: number // when the gate opened (server-held)
  parked?: boolean // a gate left longer than parkDays: listed apart, out of the counts
  error?: { why: string; at: number; attempts: { at: number; cel: string; result: "ok" | "fail"; why: string }[] } // #ERR
  pending?: Tap // the user's word, sent and not yet acted on by the Todos thread
  unhandled?: Tap // a pending tap left 30 min with no change
  // all optional, so an older server's list still reads
  who?: "max" | "log" // whose move it is; an open gate is the user's anyway
  due?: string // YYYY-MM-DD
  someday?: boolean // kept, folded under Quiet
  priority?: boolean // the user's star (modal header): floats to Today / the top of Log's move; server clears it when done
  reviewed?: number // when the weekly review last covered it
  review?: string[] // on the weekly review gate: the ids it asks keep / someday / drop about
  created?: number
  done?: number
  touched?: number // when it last changed (server-held)
  // The "Still worth it?" gate the server opens at $100 (once) and at a cap
  costAlertAt?: number // when the $100 gate opened (server-held; never twice)
  costGate?: boolean // this gate is the cost gate
  cap?: number // dollars: after "Cap at $N", gates again when the cost reaches it
  owner?: number | "main" // The thread that answers for it (a thread id, or the main chat)
  waits?: string // the id of the todo this one waits on (todos.ts; may be absent)
  retry?: { why: string; n: number } // a gate that re-requests after a failed land or job (the server may add it; may be absent)
  prs?: TodoPr[] // canonical PR obligations keyed by repo#number
}
type Tap = { text: string; at: number }
type Message = { id: number; role: "user" | "assistant"; at?: number; text: string; thread?: number }
type Commit = { repo: string; hash: string; at: number; subject: string; files: string[]; copies?: number; landed?: boolean }
type Job = { id: string; cel?: string; brief?: string; start?: number; end?: number; outcome?: string; result?: string; verdict?: { outcome?: string; result?: string } }
type Detail = {
  prs?: PrLive[]
  messages: Message[]
  jobs?: Job[]
  commits: Commit[]
  worker?: { name: string; block?: string }
}

export function Mark({ status }: { status: Todo["status"] }) {
  if (status === "done")
    return (
      <span className="grid size-4 shrink-0 place-items-center rounded-full bg-brand text-white">
        <Check className="size-2.5" strokeWidth={3.5} />
      </span>
    )
  return (
    <span className={cn("grid size-4 shrink-0 place-items-center rounded-full border-[1.5px]", status === "active" ? "border-brand" : "border-muted-foreground/40")}>
      {status === "active" && <span className="size-1.5 animate-pulse rounded-full bg-brand" />}
    </span>
  )
}

// #ERR: its worker failed again and again (events.ts); the modal says why. Quiet, in the destructive tone.
export function Err({ error }: { error?: Todo["error"] }) {
  if (!error) return null
  return (
    <span title={error.why} className="ml-1.5 inline-block rounded-full border border-destructive/40 px-1.5 align-[1px] font-mono text-[11px] leading-4 font-normal text-destructive">
      #ERR
    </span>
  )
}

// The status mark, or while the user's tap is being handled a spinner in its place.
export function TodoMark({ t }: { t: Todo }) {
  if (t.pending) return <LoaderCircle aria-label="being handled" className="size-4 shrink-0 animate-spin text-brand" />
  return <Mark status={t.status} />
}

// The user's last tap on a todo, in one line: "✓ Keep · 9:02 · being handled" (or "not handled" after 30 min). The gate in the
// modal and the list row say it the same way.
export function Tapped({ t, className, tap = t.pending ?? t.unhandled, handled = !!t.pending }: { t: Todo; className?: string; tap?: Tap; handled?: boolean }) {
  if (!tap) return null
  return (
    <span data-tap={handled ? "pending" : "unhandled"} className={cn("text-note text-muted-foreground", className)}>
      ✓ <strong className="font-medium text-foreground">{tapLabel(tap.text)}</strong> · {clock(tap.at)} ·{" "}
      {handled ? "being handled" : <span className="text-destructive">not handled</span>}
    </span>
  )
}

export const openTodo = (id: string) => openModal({ kind: "todo", id })

export function clock(at?: number) {
  return at ? new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""
}

// What was done: one row per job (cel, brief, its result line), then the landed commits; unlanded ones fold away.
function Work({ todo, detail }: { todo: Todo; detail?: Detail }) {
  if (!detail) return null
  const jobs = detail.jobs ?? []
  const landed = detail.commits.filter((c) => c.landed !== false)
  const unlanded = detail.commits.filter((c) => c.landed === false)
  return (
    <Part label="Work done">
      {!jobs.length && !detail.commits.length && <div className="text-note text-muted-foreground">No recorded work yet.</div>}
      {jobs.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {jobs.map((j) => {
            const line = (j.result ?? j.verdict?.result ?? j.outcome ?? "")
            const failed = /^FAILED/.test(line) || j.outcome === "FAILED"
            return (
              <div key={j.id} className="text-note">
                <div className="flex flex-wrap gap-x-2">
                  {j.cel && <span className="font-mono text-xs leading-5">cel({j.cel})</span>}
                  {j.brief && <span className="font-mono text-xs leading-5 text-muted-foreground">{j.brief}</span>}
                  {j.start && (
                    <span className="text-xs leading-5 whitespace-nowrap text-muted-foreground tabular-nums">
                      {dayName(j.start)}, {clock(j.start)}
                    </span>
                  )}
                </div>
                {line && <div className={cn("min-w-0 break-words", failed && "text-destructive")}>{line}</div>}
              </div>
            )
          })}
        </div>
      )}
      {landed.length > 0 && <Commits commits={landed} />}
      {unlanded.length > 0 && (
        <Fold id={`todo:${todo.id}:unlanded`} label={`${unlanded.length} not landed`}>
          <div className="mt-1.5">
            <Commits commits={unlanded} />
          </div>
        </Fold>
      )}
    </Part>
  )
}

function useNow() {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])
  return now
}

// The single-todo modal's Now (the holdup: what it waits on) and Plan (its next step), open todos only.
function Now({ todo, live }: { todo: Todo; live?: Live }) {
  const now = useNow()
  const shown = formatHoldup(live, todo, now, "modal")
  if (!shown && !todo.next) return null
  return (
    <>
      {shown && (
        <Part label="Now">
          <HoldupLine live={live} todo={todo} now={now} variant="modal" />
        </Part>
      )}
      {todo.next && (
        <Part label="Plan">
          <div className="text-note text-muted-foreground">{todo.next}</div>
        </Part>
      )}
    </>
  )
}

export function Part({ label, group, children }: { label: string; group?: string; children: React.ReactNode }) {
  return (
    <section data-group={group} className="flex flex-col gap-1.5">
      <div className="text-meta font-medium tracking-wide text-muted-foreground uppercase">{label}</div>
      {children}
    </section>
  )
}

// A commit: repo, short hash and subject; its files open in the viewer.
function Commits({ commits }: { commits: Commit[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      {commits.map((c) => (
        <div key={c.repo + c.hash} className="text-note">
          <div className="flex gap-2">
            <span className="shrink-0 font-mono text-xs leading-5 text-muted-foreground">{c.hash}</span>
            <span className="line-clamp-2 min-w-0">
              {c.subject} <span className="text-xs text-muted-foreground">{c.repo.split("/").pop()}</span>
            </span>
          </div>
          <div className="flex flex-wrap gap-x-2 pl-[3.75rem] text-xs">
            {c.files.map((f) => (
              <button key={f} onClick={() => openFile(`${c.repo}/${f}`)} className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                {f.split("/").pop()}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

// Messages; tapping one jumps to it in its thread (main chat, current owner thread, or opens the thread it lives in).
function Messages({ messages, open }: { messages: Message[]; open: (m: Message) => void }) {
  return (
    <div className="-mx-1.5 flex flex-col">
      {messages.map((m) => (
        <Item asChild key={`${m.thread ?? "main"}:${m.id}`} className="flex-nowrap items-start gap-2 rounded-lg border-0 px-1.5 py-1 text-note! transition-none hover:bg-muted">
        <button onClick={() => open(m)} className="text-left">
          <span className={cn("w-7 shrink-0 font-medium", m.role === "user" ? "text-brand-text" : "text-muted-foreground")}>{m.role === "user" ? "me" : "log"}</span>
          <span className="line-clamp-2 min-w-0 flex-1">{m.text}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{clock(m.at)}</span>
        </button>
        </Item>
      ))}
    </div>
  )
}

// A gate's detail is markdown; a thread may also write <details><summary>…</summary>…</details> for a section hidden by default
// (shown raw, they read as tags). react-markdown shows raw HTML as text and we add no rehype-raw, so each block becomes
// a Fold, the same collapsed section as the detail itself. Anything else HTML-shaped stays text.
const DETAILS = /<details>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)<\/details>/g
// Pictures in a detail are drawn for a 390px phone, so on a laptop they would fill the panel: there, at most half the screen high;
// on a phone, full width as drawn. Centred; a tap opens the full image in the file viewer (Back returns).
function DetailImg({ src, alt }: { src?: string; alt?: string }) {
  const target = typeof src === "string" ? fileTarget(src) : undefined
  const img = <img src={src} alt={alt ?? ""} className="mx-auto block h-auto w-auto max-w-full rounded-lg sm:max-h-[50vh]" />
  if (!target) return img
  return (
    <button type="button" className="my-1 block w-full cursor-zoom-in" title="Open full size" aria-label={`Open ${alt || "the picture"} full size`} onClick={() => openFile(target)} data-detail-img>
      {img}
    </button>
  )
}

// No live blocks here: a ```live fence in a gate's or todo's detail is plain code, never a
// frame, so nothing a thread wrote can run, grow or lie over the gate. Qcards stay in chat replies and artifacts.
function Detail({ text, md, id }: { text: string; md: MarkdownSetup; id: string }) {
  const out: React.ReactNode[] = []
  const components = {
    ...md.components,
    pre: ({ node, ...props }: React.ComponentProps<"pre"> & { node?: unknown }) => <pre {...props} data-inert />,
    img: ({ src, alt }: React.ComponentProps<"img">) => <DetailImg src={typeof src === "string" ? src : undefined} alt={alt} />,
  }
  let at = 0
  let n = 0
  const prose = (s: string) => s.trim() && (
    <Markdown key={`m${n++}`} components={components} remarkPlugins={md.plugins} rehypePlugins={md.mathRehype}>
      {s}
    </Markdown>
  )
  for (const m of text.matchAll(DETAILS)) {
    out.push(prose(text.slice(at, m.index)))
    const k = n++
    out.push(
      <Fold key={`f${k}`} id={`${id}:${k}`} label={(m[1] ?? "More").replace(/<[^>]+>/g, "").trim()} className="my-1">
        <Detail text={m[2]} md={md} id={`${id}:${k}`} />
      </Fold>,
    )
    at = m.index + m[0].length
  }
  out.push(prose(text.slice(at)))
  return <>{out}</>
}

// The owning thread's name, for a todo's detail only (GET /api/rooms: the rooms and artifacts the thread ids name).
function useOwnerName(owner: Todo["owner"]) {
  const [name, setName] = useState<string>()
  useEffect(() => {
    if (owner === undefined) return setName(undefined)
    if (owner === "main") return setName("the main chat")
    let alive = true
    fetch("/api/rooms")
      .then((r) => (r.ok ? r.json() : undefined))
      .then((d: { rooms?: { id: number; title: string }[]; artifacts?: { id: number; title: string }[] } | undefined) => {
        const t = [...(d?.rooms ?? []), ...(d?.artifacts ?? [])].find((x) => x.id === owner)
        if (alive) setName(t?.title ?? `thread ${owner}`)
      })
      .catch(() => alive && setName(`thread ${owner}`))
    return () => {
      alive = false
    }
  }, [owner])
  return name
}

// inThread: pinned above its owner's thread (TodoPin), whose composer is how the user talks about it, so no field of its own.
function Body({ todo, todos, live, md, mobile, send, jump, close, inThread, onFold }: { todo: Todo; todos: Todo[]; live?: Live; md: MarkdownSetup; mobile: boolean; send: (text: string) => Promise<unknown>; jump: (id: number) => void; close: () => void; inThread?: boolean; onFold?: () => void }) {
  const replies = useContext(Replies)
  const [detail, setDetail] = useState<Detail>()
  const [text, setText] = useState("")
  // Refetched when the todo changes (log's tool rewrote it), and every 15s while open for the time and cost.
  const key = JSON.stringify(todo)
  useEffect(() => {
    let alive = true
    const load = () =>
      fetch(`/api/todos/${encodeURIComponent(todo.id)}`)
        .then((r) => (r.ok ? r.json() : undefined))
        .then((d) => alive && d && setDetail(d))
        .catch(() => {})
    load()
    const t = setInterval(load, 15000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [todo.id, key])
  const tag = `[todo ${todo.id}]`
  const costs = useTodoCosts()
  // The user's answer to the gate as this view knows it before the server's broadcast: set the instant they tap (optimistic),
  // dropped if the request fails. `changing`: "Change answer" was pressed, so the buttons are back. `busy`: a request is out.
  const [local, setLocal] = useState<Tap>()
  const [changing, setChanging] = useState(false)
  const [busy, setBusy] = useState(false)
  // A new gate, or the thread clearing the tap, starts the gate over.
  useEffect(() => {
    setLocal(undefined)
    setChanging(false)
  }, [todo.gate, !!todo.pending])
  // One tap: the ✓ shows at once, every button is dead until the request settles, and a failure puts it all back.
  const tap = async (word: string, go: () => Promise<unknown>) => {
    if (busy) return
    const was = changing
    setBusy(true)
    setLocal({ text: word, at: Date.now() })
    setChanging(false)
    const r = await go().catch(() => undefined)
    setBusy(false)
    if (!(r instanceof Response && r.ok)) {
      setLocal(undefined)
      setChanging(was)
    }
  }
  const say = async (s: string) => {
    // The server marks the todo pending at once, so the list itself shows the tap; a toast only when it failed.
    const r = await send(`${tag} ${s}`).catch(() => undefined)
    if (!(r instanceof Response && r.ok)) toast.error("Not sent")
    // Answering "Still worth it?" with Keep going or Cap acknowledges the todo's ! too.
    else if (todo.costGate && /^(Keep going|Cap at)/.test(s) && costs[todo.id]) void ackCost(costKey("todo", todo.id), costs[todo.id])
    return r
  }
  const children = todos.filter((t) => t.parent === todo.id)
  const big = mobile ? "h-9" : undefined
  const open = (m: Message) => {
    if (inThread && m.thread === todo.owner) {
      onFold?.()
      setTimeout(() => replies.jump(m.id), 150)
      return
    }
    if (m.thread != null) {
      openModal({ kind: "artifact", id: m.thread })
      return
    }
    close()
    setTimeout(() => jump(m.id), 300)
  }
  const owner = useOwnerName(todo.owner)
  const server = todo.pending ?? todo.unhandled
  const shown = local && (!server || local.at >= server.at) ? local : server
  const view = gateView(todo, shown, changing, busy)
  const buttons = (
    <div className="flex flex-wrap gap-1.5">
      {view.buttons?.map((c) => (
        <Choice key={c.label} {...c} big={big} onClick={() => void tap(c.word, () => say(c.word))} />
      ))}
    </div>
  )
  // What the thread wrote.
  const threadDetail = (todo.detail ?? "").trim()
  return (
    <div className="flex flex-col gap-5 px-4 pt-3 pb-5">
      {todo.outcome && <div className="text-chat leading-snug">{todo.outcome}</div>}
      {todo.outcome && <Work todo={todo} detail={detail} />}
      {owner && !inThread && <div className="-mt-3 text-note text-muted-foreground">Owner: {owner}</div>}
      {todo.status === "done" && todo.done && (
        <div className="-mt-3 text-note text-muted-foreground">
          {todo.text} · done {dayName(todo.done)}, {clock(todo.done)}
        </div>
      )}
      {todo.error && (
        <div className="flex flex-col gap-1.5 rounded-xl border border-destructive/30 px-3 py-2 text-note">
          <div>
            <span className="font-mono text-xs text-destructive">#ERR</span> {todo.error.why}
          </div>
          <div className="flex flex-col gap-0.5 text-xs text-muted-foreground tabular-nums">
            {todo.error.attempts.map((a) => (
              <div key={a.at} className="flex gap-2">
                <span className="shrink-0">{clock(a.at)}</span>
                <span className="shrink-0">cel({a.cel})</span>
                <span className="min-w-0 break-words">{a.why}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {!todo.gate && threadDetail && (
        <Part label="Detail">
          <div className={cn(md.className, "max-w-none text-note")}>
            <Detail text={threadDetail} md={md} id={`todo:${todo.id}:why`} />
          </div>
        </Part>
      )}
      {todo.gate && (
        <div data-gate={todo.pending ? "pending" : "open"} className={cn("flex flex-col gap-2 rounded-xl border px-3 py-2 text-note", todo.pending ? "border-border bg-muted/40" : "border-amber-500/50 bg-amber-500/5")}>
          <div>{todo.gate}</div>
          {view.answered && shown ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Tapped t={todo} tap={shown} handled={shown !== todo.unhandled} />
              <Button size="sm" variant="ghost" className={cn("h-7 px-2 text-muted-foreground", big)} onClick={() => setChanging(true)}>
                Change answer
              </Button>
            </div>
          ) : view.buttons ? (
            buttons
          ) : (
            <Review gate={todo} todos={todos} big={big} send={(s) => send(s)} />
          )}
          {threadDetail && (
            // The thread's words: after the buttons, under a quiet rule, folded, and drawn only inside their own box.
            <div data-thread-detail className="relative isolate flex flex-col gap-1 overflow-hidden [contain:paint]">
              <div className="flex items-center gap-2 text-meta text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                <span>written by a thread</span>
                <span className="h-px flex-1 bg-border" />
              </div>
              <Fold id={`todo:${todo.id}:why`} label="Why this, and the options">
                <div className={cn(md.className, "mt-1.5 max-w-none text-note")}>
                  <Detail text={threadDetail} md={md} id={`todo:${todo.id}:why`} />
                </div>
              </Fold>
            </div>
          )}
        </div>
      )}
      {todo.status !== "done" && <Now todo={todo} live={live} />}
      {((detail?.prs && detail.prs.length > 0) || (todo.prs && todo.prs.length > 0)) && (
        <Part label="Pull requests">
          <div data-todo-prs className="flex flex-col gap-2">
            {(detail?.prs ?? todo.prs ?? []).map((p) => {
              const proj = "phase" in p ? (p as PrLive) : undefined
              const sha = (p.state === "merged" && p.mergeSha ? p.mergeSha : p.head).slice(0, 7)
              const tone =
                proj?.phase === "checks-fail"
                  ? "border-destructive/40 text-destructive"
                  : p.ownershipUnknown || proj?.overdue || proj?.phase === "review-stale" || proj?.phase === "ready-review" || p.deployGate?.status === "pending"
                    ? "border-amber-500/40 text-amber-700 dark:text-amber-400"
                    : "border-border text-muted-foreground"
              return (
                <div key={`${p.repo}#${p.number}`} data-todo-pr={`${p.repo}#${p.number}`} className="flex flex-col gap-1 rounded-xl border px-3 py-2 text-note">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-mono text-xs font-medium">
                      {p.url ? (
                        <a href={p.url} target="_blank" rel="noreferrer" className="hover:underline">
                          {p.repo}#{p.number}
                        </a>
                      ) : (
                        `${p.repo}#${p.number}`
                      )}
                    </span>
                    <span className="font-mono text-meta text-muted-foreground">{sha}</span>
                    {p.branch && <span className="font-mono text-meta text-muted-foreground">{p.branch}</span>}
                    <span className={cn("rounded-full border px-1.5 font-mono text-[11px] leading-4", tone)}>{proj?.phase ?? p.state}</span>
                    {p.ownershipUnknown && (
                      <span className="rounded-full border border-amber-500/50 px-1.5 font-mono text-[11px] leading-4 text-amber-700 dark:text-amber-400">unknown owner</span>
                    )}
                    {proj?.overdue && (
                      <span className="rounded-full border border-amber-500/50 px-1.5 font-mono text-[11px] leading-4 text-amber-700 dark:text-amber-400">overdue</span>
                    )}
                  </div>
                  {proj?.nextAction && <div className="text-note leading-snug">{proj.nextAction}</div>}
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    {proj && (
                      <span>
                        move: {proj.actor ? `${proj.whoseMove} (${proj.actor})` : proj.whoseMove}
                      </span>
                    )}
                    {p.checks && <span>CI: {p.checks}</span>}
                    {p.holdReason && <span>hold: {p.holdReason}</span>}
                    {p.deployGate && (
                      <span>
                        deploy gate ({p.deployGate.status}): {p.deployGate.summary}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </Part>
      )}
      {!todo.outcome && <Work todo={todo} detail={detail} />}
      {!todo.gate && <Tapped t={todo} className="-mt-2" />}
      {!inThread && <form
        className="flex items-center gap-2"
        onSubmit={async (e) => {
          e.preventDefault()
          if (!text.trim()) return
          const r = await say(text.trim())
          if (r instanceof Response && r.ok) setText("")
        }}
      >
        <span className="shrink-0 font-mono text-xs text-muted-foreground">{tag}</span>
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Tell log about this todo" enterKeyHint="send" className="h-9 rounded-full text-base md:text-sm" />
        <Button type="submit" size="icon" aria-label="Send" className="shrink-0 rounded-full bg-brand text-white hover:bg-brand/90">
          <SendHorizontal />
        </Button>
      </form>}
      {children.length > 0 && (
        <Part label="Parts">
          <div className="-mx-1.5 flex flex-col">
            {children.map((c) => (
              <Item asChild key={c.id} className="flex-nowrap items-start gap-2.5 rounded-lg border-0 px-1.5 py-1.5 text-note! transition-none hover:bg-muted">
              <button onClick={() => openTodo(c.id)} className="text-left">
                <span className="pt-px">
                  <TodoMark t={c} />
                </span>
                <span>
                  <span className={cn(c.status === "done" && "text-muted-foreground line-through decoration-muted-foreground/40")}>{c.text}</span>
                  <Err error={c.error} />
                </span>
              </button>
              </Item>
            ))}
          </div>
        </Part>
      )}
      {(todo.worker || (todo.status === "active" && detail?.worker?.block)) && (
        <Part label="Worker">
          <Suspense fallback={null}>
            <WorkerCel worker={todo.worker ?? detail?.worker?.name ?? ""} block={detail?.worker?.block} />
          </Suspense>
        </Part>
      )}
      <Cost todo={todo} parts={children.length > 0} />
      {!!detail?.messages.length && (
        <Part label="Said about it">
          <Messages messages={detail.messages} open={open} />
        </Part>
      )}
    </div>
  )
}

// What the todo has cost (its jobs and its parts', each once; GET /api/cost/items): the pill beside the exact dollars,
// and one folded line per job (cel, brief, cost), biggest first. Nothing at all when it has no cost.
function Cost({ todo, parts }: { todo: Todo; parts: boolean }) {
  const cost = useTodoCosts()[todo.id]
  const jobs = useTodoCostJobs(todo.id, cost)
  if (!(cost > 0)) return null
  return (
    <Part label="Cost">
      <div data-cost className="flex flex-wrap items-center gap-x-2 gap-y-1 text-note">
        <CostPill cost={cost} />
        <Num q="todo-cost" args={{ todo: todo.id }} className="font-medium tabular-nums">{usd(cost)}</Num>
        <span className="text-muted-foreground">
          at API list price{parts ? ", parts included" : ""}
          {todo.cap ? ` · capped at ${usd(todo.cap)}` : ""}
        </span>
      </div>
      {!!jobs?.length && (
        <Fold id={`todo:${todo.id}:cost`} trigger="text-note" label={jobs.length === 1 ? "1 job" : `${jobs.length} jobs`}>
          <div className="mt-1 flex flex-col gap-0.5 text-note">
            {jobs.map((j) => (
              <div key={j.id} data-cost-job={j.id} className="flex gap-2">
                <span className="shrink-0 text-brand-text">{j.cel ? `cel(${j.cel})` : "job"}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground" title={j.brief}>
                  {j.name ?? j.id}
                </span>
                <span className="shrink-0 tabular-nums">{usd(j.usd)}</span>
              </div>
            ))}
          </div>
        </Fold>
      )}
    </Part>
  )
}

// A gate's answer button. A pressed one (a check, a ring) is inert, as is every one while a tap is in flight; only
// "Change answer" brings the others back. Not now is always an outline, never the brand fill.
function Choice({ label, pressed, quiet, disabled, big, className, onClick }: { label: string; pressed: boolean; quiet: boolean; disabled?: boolean; big?: string; className?: string; onClick: () => void }) {
  return (
    <Button
      size="sm"
      variant={quiet ? "outline" : "default"}
      aria-pressed={pressed}
      disabled={disabled}
      className={cn(!quiet && "bg-brand text-white hover:bg-brand/90", pressed && "shadow-inner ring-2 ring-brand/40 ring-offset-1 ring-offset-background", big, className)}
      onClick={disabled ? undefined : onClick}
    >
      {pressed && <Check />}
      {label}
    </Button>
  )
}

// The weekly review gate (pick 6): each item it asks about with its own keep / someday / drop (keep to start), and one
// Send that answers them all in one message (lib/review). An id no longer on the list is shown by its id.
function Review({ gate, todos, big, send }: { gate: Todo; todos: Todo[]; big?: string; send: (text: string) => Promise<unknown> }) {
  const ids = gate.review ?? []
  const [picks, setPicks] = useState<Record<string, ReviewPick>>({})
  const sent = async () => {
    const r = await send(reviewAnswer(gate.id, ids, picks)).catch(() => undefined)
    if (!(r instanceof Response && r.ok)) toast.error("Not sent")
  }
  return (
    <div data-review className="flex flex-col gap-2">
      {ids.map((id) => {
        const t = todos.find((x) => x.id === id)
        return (
          <div key={id} data-review-item={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <button onClick={() => t && openTodo(id)} className="min-w-0 flex-1 basis-40 text-left hover:underline">
              {t?.text ?? id}
              {t && <span className="ml-1.5 text-xs text-muted-foreground">quiet {ago(Date.now() - lastSeen(t))}</span>}
            </button>
            <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={picks[id] ?? "keep"} onValueChange={(v) => v && setPicks((p) => ({ ...p, [id]: v as ReviewPick }))} aria-label={`Keep, someday or drop: ${t?.text ?? id}`}>
              {REVIEW.map((c) => (
                <ToggleGroupItem key={c} value={c} className={cn("px-2.5 text-xs data-[state=on]:bg-brand data-[state=on]:text-white", big)}>
                  {c}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        )
      })}
      <Button size="sm" className={cn("self-start bg-brand text-white hover:bg-brand/90", big)} onClick={sent} data-review-send>
        <SendHorizontal />
        Send
      </Button>
    </div>
  )
}

// "4m", "9h", "3d": how long ago.
export function ago(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000))
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`
}
// "Wed Jan 2"
export const dayName = (ms: number) => {
  const d = new Date(ms)
  return `${d.toLocaleDateString([], { weekday: "short" })} ${d.toLocaleDateString([], { month: "short" })} ${d.getDate()}`
}

// One-tap priority star (shared by TodoModal and TodoPin); optimistic until SSE catches up.
function PriorityStar({ todo, mobile, compact }: { todo: Todo; mobile: boolean; compact?: boolean }) {
  const [local, setLocal] = useState<boolean | undefined>()
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    setLocal(undefined)
  }, [todo.id])
  useEffect(() => {
    if (local !== undefined && !!todo.priority === local) setLocal(undefined)
  }, [todo.priority, local])
  if (todo.status === "done") return null
  const starred = local ?? !!todo.priority
  const toggle = async () => {
    if (saving) return
    const next = !starred
    setLocal(next)
    setSaving(true)
    try {
      const res = await fetch(`/api/todos/${encodeURIComponent(todo.id)}/priority`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ priority: next }) })
      if (!res.ok) throw new Error(String(res.status))
    } catch {
      setLocal(undefined)
      toast.error("Couldn't save priority")
    } finally {
      setSaving(false)
    }
  }
  return (
    <Button
      variant="ghost"
      size="icon"
      data-todo-priority={starred ? "on" : "off"}
      aria-pressed={starred}
      title={starred ? "Remove priority" : "Mark as priority"}
      aria-label={starred ? "Remove priority" : "Mark as priority"}
      onClick={toggle}
      className={cn("shrink-0 rounded-full", compact ? "size-7" : mobile && "size-10", starred ? "text-amber-500 hover:text-amber-600 dark:text-amber-400" : "text-muted-foreground")}
    >
      <Star className={cn(compact ? "size-3.5" : mobile ? "size-5" : "size-4", starred && "fill-current")} />
    </Button>
  )
}

// One todo. Its sub-todos open on top of it; "Said about it" jumps to the message in its thread.
export function TodoModal({ id, todos, md, send, jump, onClose }: { id: string; todos: Todo[]; md: MarkdownSetup; send: (text: string) => Promise<unknown>; jump: (id: number) => void; onClose: () => void }) {
  const mobile = useMobile()
  const todo = todos.find((t) => t.id === id)
  const live = useTodosLive(id)
  if (!todo)
    return (
      <Modal compact title="Todo" lesson="todos" onClose={onClose} data-modal="todo">
        <div className="px-4 py-8 text-center text-note text-muted-foreground">This todo is no longer in log's list.</div>
      </Modal>
    )
  return (
    <Modal
      title={todo.text}
      sub={
        <>
          <span data-todo-id className="font-mono">{todo.id}</span> · {todo.status}
          {todo.parked ? " · parked" : ""}
          <Err error={todo.error} />
        </>
      }
      icon={<TodoMark t={todo} />}
      actions={<PriorityStar todo={todo} mobile={mobile} />}
      lesson="todos"
      onClose={onClose}
      data-modal="todo"
    >
      <Body key={todo.id} todo={todo} todos={todos} live={live[todo.id]} md={md} mobile={mobile} send={send} jump={jump} close={closeAll} />
    </Modal>
  )
}

// A todo held above its owner's thread (components/Modals): the same body as its modal, folded to
// its title line on demand and capped in height, so the conversation under it stays the main thing.
export function TodoPin({ id, todos, md, send, jump }: { id: string; todos: Todo[]; md: MarkdownSetup; send: (text: string) => Promise<unknown>; jump: (id: number) => void }) {
  const mobile = useMobile()
  const todo = todos.find((t) => t.id === id)
  const live = useTodosLive(id)
  // open while it waits on the user (a gate), folded to its title otherwise
  const [open, setOpen] = useState<boolean>()
  if (!todo) return null
  const shown = open ?? !!todo.gate
  return (
    <div className="mx-3 mb-2 shrink-0 overflow-hidden rounded-xl border bg-card" data-todo-pin={todo.id}>
      <div className="flex items-start gap-1 pr-1.5">
        <button className="flex min-w-0 flex-1 items-start gap-2 px-3 py-2 text-left" aria-expanded={shown} onClick={() => setOpen(!shown)}>
          <span className="pt-0.5"><TodoMark t={todo} /></span>
          <span className="min-w-0 flex-1 text-note font-medium">
            {todo.text} <span className="font-mono text-xs font-normal text-muted-foreground">{todo.id}</span>
          </span>
          {shown ? <ChevronDown className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
        </button>
        <div className="pt-1">
          <PriorityStar todo={todo} mobile={mobile} compact />
        </div>
      </div>
      {shown && (
        <div className="max-h-[45dvh] overflow-y-auto overscroll-contain border-t px-3 pb-3 [&>*:first-child]:pt-3">
          <Body todo={todo} todos={todos} live={live[todo.id]} md={md} mobile={mobile} send={send} jump={jump} close={closeAll} inThread onFold={() => setOpen(false)} />
        </div>
      )}
    </div>
  )
}
