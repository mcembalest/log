// Progressive-discovery modals refactored off the main #todos Kanban surface:
// - QuickAddModal: fast focused add/dispatch without permanent form chrome
// - GoalsOverviewModal: full GoalDeck on demand (status, stalled fronts, Advance now)
// - RoomsPickerModal: 1-click room Kanban zoom + Topos / Files jumps
// - ResumeModal: threads holding what the board does not show (reader notes, unpublished edits, background waits)
// - InteriorModal: quieted / someday / pruned backlog with 1-tap Restore & inspect
import { ChevronRight, Folder, FolderTree, Network, RotateCcw } from "lucide-react"
import { fmtRel, openThread, useExplorerThreads, useShares } from "@/components/explorer/types"
import { openLoops } from "@/lib/thread-ledger"
import { GoalDeck, type JumpHandlers } from "@/components/todos/GoalDeck"
import { QuickAddBar } from "@/components/todos/QuickAddBar"
import { TodosModalFrame } from "@/components/todos/TodosModalFrame"
import type {
  AdvanceAck,
  BoundaryAck,
  BoundaryCard,
  BoundaryGoal,
  BoundaryRoomOption,
  QuickAddPayload,
  TriageAction,
} from "@/lib/todos-boundary"

export function QuickAddModal({
  open,
  onClose,
  rooms,
  fixedRoom,
  onSubmit,
}: {
  open: boolean
  onClose: () => void
  rooms: BoundaryRoomOption[]
  fixedRoom?: { id: number; title: string }
  onSubmit: (payload: QuickAddPayload) => Promise<boolean>
}) {
  return (
    <TodosModalFrame
      open={open}
      onClose={onClose}
      title={fixedRoom ? `Add to ${fixedRoom.title}` : "New task or dispatch"}
      subtitle={
        fixedRoom
          ? "Add a task or nudge this room directly"
          : "Add to Your Move, or dispatch directly to a room"
      }
      size="md"
      testId="quick-add"
    >
      <QuickAddBar
        rooms={rooms}
        fixedRoom={fixedRoom}
        autoFocus
        onSubmit={async (payload) => {
          const ok = await onSubmit(payload)
          if (ok) onClose()
          return ok
        }}
      />
    </TodosModalFrame>
  )
}

export function GoalsOverviewModal({
  open,
  onClose,
  goals,
  now,
  onAdvance,
  onGateChoice,
  onDone,
  onPark,
  handlers,
}: {
  open: boolean
  onClose: () => void
  goals: readonly BoundaryGoal[]
  now: number
  onAdvance: (goal: BoundaryGoal) => Promise<AdvanceAck>
  onGateChoice: (goal: BoundaryGoal, choice: string) => Promise<BoundaryAck>
  onDone: (goal: BoundaryGoal) => Promise<boolean>
  onPark: (goal: BoundaryGoal) => Promise<boolean>
  handlers: JumpHandlers
}) {
  const wrappedHandlers: JumpHandlers = {
    onZoomRoom: handlers.onZoomRoom
      ? (id) => {
          onClose()
          handlers.onZoomRoom?.(id)
        }
      : undefined,
    onOpenToposRoom: handlers.onOpenToposRoom
      ? (id) => {
          onClose()
          handlers.onOpenToposRoom?.(id)
        }
      : undefined,
    onOpenInFiles: handlers.onOpenInFiles
      ? (id) => {
          onClose()
          handlers.onOpenInFiles?.(id)
        }
      : undefined,
  }

  return (
    <TodosModalFrame
      open={open}
      onClose={onClose}
      title="Goals"
      subtitle="All active, stalled, and parked fronts"
      size="lg"
      testId="goals-overview"
    >
      <GoalDeck
        goals={goals}
        now={now}
        onAdvance={onAdvance}
        onGateChoice={onGateChoice}
        onDone={onDone}
        onPark={onPark}
        handlers={wrappedHandlers}
      />
    </TodosModalFrame>
  )
}

export type QuickRoomItem = {
  id: number
  title: string
  active: number
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function ResumeList({ onClose }: { onClose: () => void }) {
  const { data, failed } = useExplorerThreads(7)
  const { shares, loading, failed: sharesFailed } = useShares()
  if (failed) return <p className="py-8 text-center text-xs text-muted-foreground">Couldn't load your threads. Close this and try again.</p>
  if (!data || loading) return <p className="py-8 text-center text-xs text-muted-foreground">Loading threads…</p>
  const loops = openLoops(data, shares)
  return (
    <>
      {sharesFailed && <p className="pb-2 text-xs text-muted-foreground">Couldn't load your shared pages, so reader notes and unpublished edits are missing here.</p>}
      {loops.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">Nothing is waiting in any thread.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/50">
          {loops.map((l) => {
            const facts = [
              l.notes ? plural(l.notes, "reader note") : "",
              l.behind ? `${plural(l.behind, "version")} not published` : "",
              l.waits.length ? `waiting on ${l.waits.slice(0, 3).join(", ")}${l.waits.length > 3 ? ` and ${l.waits.length - 3} more` : ""}` : "",
            ].filter(Boolean)
            return (
              <li key={l.id}>
                <button
                  type="button"
                  data-resume-thread={l.id}
                  onClick={() => {
                    onClose()
                    openThread(l.id)
                  }}
                  className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-muted/60"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="truncate text-note font-medium text-foreground">{l.name}</span>
                      {l.crumb && <span className="truncate text-meta text-muted-foreground">{l.crumb}</span>}
                    </span>
                    <span className="block text-xs text-muted-foreground">{facts.join(" · ")}</span>
                  </span>
                  <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{fmtRel(l.lastAt || null, data.now)}</span>
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

export function ResumeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <TodosModalFrame
      open={open}
      onClose={onClose}
      title="Where to resume"
      subtitle="Threads holding reader notes, unpublished edits or background waits"
      size="md"
      testId="resume"
    >
      {open && <ResumeList onClose={onClose} />}
    </TodosModalFrame>
  )
}

export function RoomsPickerModal({
  open,
  onClose,
  rooms,
  onZoomRoom,
  onOpenToposRoom,
  onOpenInFiles,
}: {
  open: boolean
  onClose: () => void
  rooms: readonly QuickRoomItem[]
  onZoomRoom: (roomId: number) => void
  onOpenToposRoom: (roomId: number) => void
  onOpenInFiles: (targetId?: number) => void
}) {
  return (
    <TodosModalFrame
      open={open}
      onClose={onClose}
      title="Folders"
      subtitle="Open any folder's Kanban board, map, or files"
      size="sm"
      testId="rooms-picker"
    >
      {rooms.length === 0 ? (
        <div className="py-8 text-center text-xs text-muted-foreground">No active folders in this scope.</div>
      ) : (
        <div className="flex flex-col divide-y divide-border/50">
          {rooms.map((r) => (
            <div
              key={r.id}
              data-kb-room-pill={r.id}
              className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
            >
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onZoomRoom(r.id)
                }}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/60"
              >
                <Folder className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                  {r.title}
                </span>
                {r.active > 0 && (
                  <span className="kb-count shrink-0 tabular-nums">{r.active}</span>
                )}
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
              </button>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenToposRoom(r.id)
                  }}
                  title={`Open ${r.title} in Topos`}
                  aria-label={`Open ${r.title} in Topos`}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                >
                  <Network className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenInFiles(r.id)
                  }}
                  title={`Open ${r.title} in Files`}
                  aria-label={`Open ${r.title} in Files`}
                  className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
                >
                  <FolderTree className="size-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </TodosModalFrame>
  )
}

export function InteriorModal({
  open,
  onClose,
  title,
  subtitle,
  cards,
  onInspect,
  onTriage,
}: {
  open: boolean
  onClose: () => void
  title: string
  subtitle: string
  cards: readonly BoundaryCard[]
  onInspect: (card: BoundaryCard) => void
  onTriage: (card: BoundaryCard, action: TriageAction) => Promise<boolean>
}) {
  return (
    <TodosModalFrame
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      size="md"
      testId="interior-backlog"
    >
      {cards.length === 0 ? (
        <div className="py-8 text-center text-xs text-muted-foreground">Nothing tucked away here.</div>
      ) : (
        <div className="flex flex-col divide-y divide-border/50">
          {cards.map((card) => (
            <div
              key={card.id}
              data-kb-interior-item={card.id}
              className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
            >
              <button
                type="button"
                onClick={() => {
                  onClose()
                  onInspect(card)
                }}
                className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 rounded-lg px-2 py-1 text-left transition-colors hover:bg-muted/50"
              >
                <span className="line-clamp-2 text-[13px] leading-snug font-medium text-foreground">
                  {card.title}
                </span>
                <span className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  {card.roomTitle && <span>{card.roomTitle}</span>}
                  {card.todoId && <span className="font-mono">{card.todoId}</span>}
                  {card.wontDo && <span>Won&apos;t do</span>}
                  {!card.wontDo && card.quiet && <span>Quieted</span>}
                </span>
              </button>
              {(!card.allowedActions || card.allowedActions.includes("reopen")) && (
                <button
                  type="button"
                  onClick={() => void onTriage(card, "restore")}
                  data-kb-action="restore"
                  className="kb-btn kb-btn-ghost inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
                >
                  <RotateCcw className="size-3" />
                  <span>Restore</span>
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </TodosModalFrame>
  )
}
