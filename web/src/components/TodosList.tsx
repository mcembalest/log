// The Todos list (direct #todos modal): grouped by whose move it is (Your move, with Parked folded
// in it; Log's move with each item's live holdup line; Someday folded; done folded into Done today and a Logbook).
import { useEffect, useState } from "react"
import { ArrowUpRight, Folder, FolderTree, Info, Network, Star, User, X } from "lucide-react"
import type { ResolvedPlace } from "@/components/ActivePlacesStrip"
import { openArtifact } from "@/components/ArtifactCard"
import { CostAlert } from "@/components/CostAlert"
import { Fold } from "@/components/Fold"
import { HoldupLine, useTodosLive } from "@/components/HoldupLine"
import { Modal } from "@/components/Modal"
import { SystemIcon } from "@/components/systems"
import { clock, dayName, Mark, openTodo, Part, Tapped, TodoMark, type Live, type Todo } from "@/components/TodoModal"
import { Badge } from "@/components/ui/badge"
import { Item } from "@/components/ui/item"
import { groupTodos, simpleGroups } from "@/lib/briefing"
import { compactDur } from "@/lib/holdup"
import { useMobile } from "@/lib/mobile"
import { ownerIdOf } from "@/lib/obligations"
import { useTodoCosts } from "@/lib/todoCost"
import { cn } from "@/lib/utils"

const DAY = 86_400_000
const open = (t: Todo) => t.status !== "done"
const midnight = (ms: number) => new Date(new Date(ms).setHours(0, 0, 0, 0)).getTime()
const localDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number)
  return new Date(y, m - 1, d).getTime()
}
const today = (now: number) => {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

// Open gates: todos that wait on the user. The menu bar counts the same ones (/api/needs). Parked ones are apart.
// Ones they have just answered (pending) don't wait on them: they sit with Log's move.
export const gatesOf = (todos: Todo[]) => todos.filter((t) => t.gate && t.status !== "done" && !t.parked && !t.pending)

export const overdueOf = (todos: Todo[], now = Date.now()) => todos.filter((t) => open(t) && t.due && t.due < today(now))

// The exact items counted by the amber sidebar badge and /api/needs: unparked open gates + overdue open todos.
export const badgeItemsOf = (todos: Todo[], now = Date.now()): Todo[] => {
  const gs = gatesOf(todos)
  const ids = new Set(gs.map((t) => t.id))
  return [...gs, ...overdueOf(todos, now).filter((t) => !ids.has(t.id))]
}

// The due chip: "by Wed Jan 2 · 2 days", "· today", "· 1 day late" (red once passed).
export function Due({ due, now = Date.now() }: { due?: string; now?: number }) {
  if (!due || !/^\d{4}-\d{2}-\d{2}/.test(due)) return null
  const at = localDate(due)
  const days = Math.round((at - midnight(now)) / DAY)
  const left = days === 0 ? "today" : days === 1 ? "tomorrow" : days > 0 ? `${days} days` : `${-days} ${days === -1 ? "day" : "days"} late`
  return (
    <Badge variant="outline" data-due={days < 0 ? "overdue" : "due"} className={cn("ml-1.5 align-[1px] font-normal", days < 0 ? "border-destructive/50 text-destructive" : "border-amber-500/50 text-amber-700 dark:text-amber-400")}>
      by {dayName(at)} · {left}
    </Badge>
  )
}

// The user's move, in place of the status mark: a person in the gate's amber.
function You() {
  return (
    <span title="Your move" className="grid size-4 shrink-0 place-items-center rounded-full border-[1.5px] border-amber-500/70 text-amber-700 dark:text-amber-400">
      <User className="size-2.5" strokeWidth={2.5} />
    </span>
  )
}

type RowProps = {
  t: Todo
  todos: Todo[]
  mobile: boolean
  now: number
  live: Record<string, Live>
  costs: Record<string, number>
  rootId: number
  ownerLabel?: (ownerId: number) => string | undefined
  ownerPlace?: (ownerId: number) => ResolvedPlace | undefined
  onOpenOwner?: (ownerId: number) => void
  onOpenInFiles?: (targetId: number) => void
  waiting?: boolean
  faint?: boolean
}

// One row of the list: its mark, text and chips, and one line under it (a gate's question or its retry, the live line,
// what it waits on, or the next step). A todo with parts says "1 of 2 parts" in a chip; the parts live in its modal
// (done parts hide; the parent is never marked done).
// No cost pill on a row (UI.md §Rules 7 v16), except ! at $100+, an alert, at its right end.
function Row({ t, todos, mobile, now, live, costs, rootId, ownerLabel, ownerPlace, onOpenOwner, onOpenInFiles, waiting, faint }: RowProps) {
  const parts = todos.filter((c) => c.parent === t.id)
  const openParts = parts.filter(open)
  const mine = waiting && !t.gate && t.who === "max"
  const partOf = waiting && t.parent && todos.some((x) => x.id === t.parent) ? t.parent : undefined
  const choice = t.choices?.[0] ?? "Approve"
  const oid = ownerIdOf(t.owner, rootId)
  const place = ownerPlace?.(oid)
  const ownerName = place?.label ?? ownerLabel?.(oid)
  const line = waiting && t.gate && !t.pending && t.retry ? (
    <span data-retry className={cn("text-note", t.parked ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400")}>
      Asked {t.retry.n} {t.retry.n === 1 ? "time" : "times"} · last time: {t.retry.why} · this tap: {choice} tries again
    </span>
  ) : waiting && !(t.gate && !t.pending) ? (
    t.pending ? null : t.next ? <span className="line-clamp-2 text-note text-muted-foreground">{t.next}</span> : null
  ) : !waiting ? (
    t.pending || t.unhandled ? null : <HoldupLine live={live[t.id]} todo={t} now={now} variant="row" />
  ) : (
    <span className={cn("text-note", t.parked ? "text-muted-foreground" : "text-amber-700 dark:text-amber-400")}>
      {t.gate}
      {t.detail && <Info aria-label="has the why and options" className="ml-1 inline size-3.5 align-[-2px] opacity-70" />}
      {t.gateAt ? <span className="text-muted-foreground"> · {compactDur(now - t.gateAt)}</span> : null}
    </span>
  )
  return (
    <div className="flex items-start gap-1">
      <Item asChild className={cn("min-w-0 flex-1 flex-nowrap items-start gap-2.5 rounded-xl border-0 px-2 py-1.5 text-note! leading-snug transition-none hover:bg-muted", mobile && "py-2 text-chat!")}>
      <button onClick={() => openTodo(t.id)} data-todo={t.id} className="text-left">
        <span className={mobile ? "pt-0.5" : "pt-px"}>{mine ? <You /> : <TodoMark t={t} />}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span>
            {t.priority && <Star data-priority-star aria-label="Priority" className="mr-1 inline size-3 shrink-0 fill-amber-500 text-amber-500 align-[-1.5px] dark:fill-amber-400 dark:text-amber-400" />}
            <span className={cn(t.status === "active" && "font-medium", faint && "text-muted-foreground")}>{t.text}</span>
            <Due due={t.due} now={now} />
            {parts.length > 0 && (
              <Badge variant="outline" className="ml-1.5 align-[1px] font-normal text-muted-foreground">
                {parts.length - openParts.length} of {parts.length} {parts.length === 1 ? "part" : "parts"}
              </Badge>
            )}
            <span data-todo-id className="ml-1.5 font-mono text-meta text-muted-foreground whitespace-nowrap">{t.id}</span>
            {partOf && <span data-part-of className="ml-1.5 text-meta text-muted-foreground">part of {partOf}</span>}
          </span>
          <Tapped t={t} />
          {line}
        </span>
        <CostAlert cost={costs[t.id]} item={{ kind: "todo", id: t.id }} className="mt-0.5 shrink-0" />
      </button>
      </Item>
      {ownerName && (
        <div className={cn("mt-1.5 mr-1 flex shrink-0 items-center gap-1", mobile && "mt-2")}>
          {oid !== rootId ? (
            <button
              type="button"
              data-todo-open-place={oid}
              title={
                place?.kind === "room"
                  ? `Open ${ownerName} folder in Files`
                  : place?.roomLabel
                    ? `Open ${ownerName} thread (${place.roomLabel})`
                    : `Open ${ownerName} thread`
              }
              onClick={() => {
                if (place?.kind === "room" && onOpenInFiles) onOpenInFiles(oid)
                else openArtifact(oid)
              }}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/80 px-2 py-0.5 text-meta text-muted-foreground transition-colors hover:border-foreground/40 hover:bg-muted hover:text-foreground",
                mobile && "max-w-24",
              )}
            >
              {place?.kind === "room" ? (
                <Folder className="size-2.5 shrink-0 opacity-75" />
              ) : (
                <ArrowUpRight className="size-2.5 shrink-0 opacity-75" />
              )}
              <span className="truncate">{ownerName}</span>
            </button>
          ) : (
            onOpenOwner && (
              <button
                type="button"
                data-todo-owner={oid}
                title="Locate Main in Organigram"
                onClick={() => onOpenOwner(oid)}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-border/80 px-2 py-0.5 text-meta text-muted-foreground transition-colors hover:border-foreground/40 hover:bg-muted hover:text-foreground"
              >
                <span className="truncate">{ownerName}</span>
                <Network className="size-2.5 shrink-0 opacity-65" />
              </button>
            )
          )}
          {!mobile && oid !== rootId && place?.kind === "artifact" && onOpenInFiles && (
            <button
              type="button"
              data-todo-open-files={oid}
              title={place.roomLabel ? `Show ${ownerName} in Files (${place.roomLabel})` : `Show ${ownerName} in Files`}
              onClick={() => onOpenInFiles(oid)}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded-full border border-border/70 text-muted-foreground transition-colors hover:border-foreground/40 hover:bg-muted hover:text-foreground"
              aria-label={`Show ${ownerName} in Files`}
            >
              <FolderTree className="size-2.5" />
            </button>
          )}
          {oid !== rootId && onOpenOwner && (
            <button
              type="button"
              data-todo-owner={oid}
              title={`Locate ${ownerName} in Organigram`}
              onClick={() => onOpenOwner(oid)}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded-full border border-border/70 text-muted-foreground transition-colors hover:border-foreground/40 hover:bg-muted hover:text-foreground"
              aria-label={`Locate ${ownerName} in Organigram`}
            >
              <Network className="size-2.5" />
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// A done item in Done today and the Logbook: what was done first (its outcome), its name and time under it.
function DoneRow({ t, todos }: { t: Todo; todos: Todo[] }) {
  const parts = todos.filter((c) => c.parent === t.id).length
  return (
    <Item asChild className="flex-nowrap items-start gap-2.5 rounded-xl border-0 px-2 py-1.5 text-note! leading-snug transition-none hover:bg-muted">
    <button onClick={() => openTodo(t.id)} data-todo={t.id} data-done className="text-left">
      <span className="pt-px">
        <Mark status="done" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span>
          {t.outcome ?? t.text}
          <span data-todo-id className="ml-1.5 font-mono text-meta text-muted-foreground whitespace-nowrap">{t.id}</span>
        </span>
        <span className="text-xs text-muted-foreground">
          {t.outcome ? `${t.text} · ` : ""}
          {clock(t.done)}
          {parts ? ` · ${parts} ${parts === 1 ? "part" : "parts"}` : ""}
        </span>
      </span>
    </button>
    </Item>
  )
}

function Group({ label, n, card, group, children }: { label: string; n: number; card?: "amber" | "border"; group?: string; children: React.ReactNode }) {
  if (!n) return null
  return (
    <Part group={group} label={n === 1 ? label : `${label} · ${n}`}>
      <div className={cn("flex flex-col", card === "amber" ? "-mx-0.5 rounded-xl border border-amber-500/40 bg-amber-500/5 p-0.5" : card === "border" ? "-mx-0.5 rounded-xl border border-border p-0.5" : "-mx-1.5")}>{children}</div>
    </Part>
  )
}

export type TodosBodyProps = {
  todos: Todo[]
  /** Optional shared live map from a parent shell (avoids double-polling GET /api/todos across faces). */
  live?: Record<string, Live>
  /** Optional single-owner filter (e.g. flipped from an organ/thread in Topos). */
  ownerFilter?: number | null
  /** Optional set of owner thread ids (e.g. filtering to a whole room's subtree). */
  ownerFilterIds?: ReadonlySet<number> | null
  ownerFilterLabel?: string
  onClearOwnerFilter?: () => void
  /** Root conversation id for `"main"` ownership mapping (default 1). */
  rootId?: number
  /** Resolves an owner thread id to a compact display label for row owner chips. */
  ownerLabel?: (ownerId: number) => string | undefined
  /** Resolves an owner thread id to its room/artifact catalog metadata for direct 1-click jumps. */
  ownerPlace?: (ownerId: number) => ResolvedPlace | undefined
  /** Jumps from a todo row's owner chip to that organ/room/thread on Topos Organigram. */
  onOpenOwner?: (ownerId: number) => void
  /** Jumps directly into Files focused on that room or artifact. */
  onOpenInFiles?: (targetId: number) => void
}

export const todosLiveKey = (todos: readonly Todo[]): string =>
  JSON.stringify(
    todos.map((t) => [
      t.id,
      t.status,
      t.worker,
      t.prs?.map((p) => `${p.repo}#${p.number}@${p.head}:${p.state}:${p.checks ?? ""}:${p.review?.status ?? ""}:${p.deployGate?.status ?? ""}`),
    ]),
  )

function TodosBodyInner(props: TodosBodyProps & { live: Record<string, Live> }) {
  const { todos, live, ownerFilter, ownerFilterIds, ownerFilterLabel, onClearOwnerFilter, rootId = 1, ownerLabel, ownerPlace, onOpenOwner, onOpenInFiles } = props
  const mobile = useMobile()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])
  const hasFilter = ownerFilter != null || (ownerFilterIds != null && ownerFilterIds.size > 0)
  const scopedTodos = hasFilter
    ? todos.filter((t) => {
        const oid = ownerIdOf(t.owner, rootId)
        return ownerFilterIds ? ownerFilterIds.has(oid) : oid === ownerFilter
      })
    : todos
  const g = groupTodos(scopedTodos, now, live)
  const costs = useTodoCosts()
  const p = { todos: scopedTodos, mobile, now, live, costs, rootId, ownerLabel, ownerPlace, onOpenOwner, onOpenInFiles }
  const s = simpleGroups(g, scopedTodos, now, live)
  const folded = (
    <>
      {(g.doneToday.length > 0 || g.logbook.length > 0) && (
        <div className="flex flex-col gap-2 border-t px-1 pt-3">
          {g.doneToday.length > 0 && (
            <Fold id="todos:done-today" trigger="text-meta font-medium tracking-wide uppercase" label={<>Done today · {g.doneToday.length}</>}>
              <div className="-mx-1 mt-1.5 flex flex-col">
                {g.doneToday.map((t) => (
                  <DoneRow key={t.id} t={t} todos={scopedTodos} />
                ))}
              </div>
            </Fold>
          )}
          {g.logbook.length > 0 && (
            <Fold id="todos:logbook" trigger="text-meta font-medium tracking-wide uppercase" label={<>Logbook · {g.logbook.reduce((n, [, ts]) => n + ts.length, 0)}</>}>
              <div className="mt-1.5 flex flex-col gap-1.5 pl-3">
                {g.logbook.map(([day, ts]) => (
                  <Fold key={day} id={`todos:logbook:${day}`} trigger="text-note" label={`${dayName(day)} · ${ts.length}`}>
                    <div className="-mx-1 mt-1 flex flex-col">
                      {ts.map((t) => (
                        <DoneRow key={t.id} t={t} todos={scopedTodos} />
                      ))}
                    </div>
                  </Fold>
                ))}
              </div>
            </Fold>
          )}
        </div>
      )}
    </>
  )
  return (
    <div className="flex flex-col gap-5 px-3 pt-3 pb-5">
      {hasFilter && (
        <div data-todos-owner-filter className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-2.5 py-1.5 text-xs">
          <span className="truncate text-muted-foreground">
            Showing obligations for <strong className="font-medium text-foreground">{ownerFilterLabel ?? (ownerFilter != null ? ownerLabel?.(ownerFilter) ?? `#${ownerFilter}` : "selection")}</strong>
          </span>
          {onClearOwnerFilter && (
            <button
              type="button"
              onClick={onClearOwnerFilter}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3" />
              <span>All</span>
            </button>
          )}
        </div>
      )}
      <Group label="Your move" n={s.today.length + s.wait.length + s.parked.length} card="amber" group="mine">
        {s.today.length > 0 && s.wait.length > 0 && <div data-half="today" className="px-2 pt-1 text-meta font-medium tracking-wide text-amber-700 uppercase dark:text-amber-400">Today</div>}
        {s.today.map((t) => (
          <Row key={t.id} t={t} {...p} waiting />
        ))}
        {s.wait.length > 0 && <div data-half="wait" className="px-2 pt-1.5 text-meta font-medium tracking-wide text-muted-foreground uppercase">Can wait</div>}
        {s.wait.map((t) => (
          <Row key={t.id} t={t} {...p} waiting />
        ))}
        {s.parked.length > 0 && (
          <Fold id="todos:parked" className="px-2 pt-1" trigger="text-note" label={`Parked · ${s.parked.length}`}>
            <div className="-mx-2 mt-1 flex flex-col">
              {s.parked.map((t) => (
                <Row key={t.id} t={t} {...p} waiting />
              ))}
            </div>
          </Fold>
        )}
      </Group>
      <Group label="Log's move" n={s.log.length} group="working">
        {s.log.map((t) => (
          <Row key={t.id} t={t} {...p} />
        ))}
      </Group>
      {s.someday.length > 0 && (
        <Fold id="todos:someday" className="px-0.5" trigger="text-note" label={`Someday · ${s.someday.length}`}>
          <div className="-mx-1.5 mt-1 flex flex-col">
            {s.someday.map((t) => (
              <Row key={t.id} t={t} {...p} faint />
            ))}
          </div>
        </Fold>
      )}
      {folded}
      {!scopedTodos.length && (
        <div className="py-8 text-center text-note text-muted-foreground">
          {hasFilter ? "No todos for this owner." : "No todos. log writes its plan here when a task has steps."}
        </div>
      )}
    </div>
  )
}

function TodosBodyPolled(props: TodosBodyProps) {
  const live = useTodosLive(todosLiveKey(props.todos))
  return <TodosBodyInner {...props} live={live} />
}

// The list body (rendered inside TodosModal or the unified Todos ⟲ Topos shell): whose move it is
// (Your move, with Parked folded in it; Log's move; Someday folded), then Done today and the Logbook, folded.
export function TodosBody(props: TodosBodyProps) {
  if (props.live) return <TodosBodyInner {...props} live={props.live} />
  return <TodosBodyPolled {...props} />
}

export function TodosModal({ todos, onClose }: { todos: Todo[]; onClose: () => void }) {
  return (
    <Modal title="Todos" icon={<SystemIcon name="Todos" />} lesson="todos" onClose={onClose} data-modal="todos">
      <TodosBody todos={todos} />
    </Modal>
  )
}
