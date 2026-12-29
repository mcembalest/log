// Responsive Fractal Kanban Inner Boundary for #todos:
// - Slice 1 (System Boundary): 4 auto-derived lanes (Your Move | In Motion | Ready for Review | collapsed Interior / Won't Do)
// - Slice 2 (Fractal Room Zoom): clicking any room card/pill zooms into that room's 4-lane Kanban
//   (Shipped & Synced | Your Review | Queued Options | collapsed Pruned / Won't Do) with breadcrumb & #topos/room/<id> jump.
import { useCallback, useEffect, useMemo, useState } from "react"
import { ArrowLeft, ChevronRight, Compass, Folder, FolderTree, History, Inbox, Network, Plus, RefreshCw, X } from "lucide-react"
import { toast } from "sonner"
import type { ResolvedPlace } from "@/components/ActivePlacesStrip"
import { useArtifactCatalog } from "@/components/ArtifactCard"
import { BadgeDecisionStrip } from "@/components/todos/BadgeDecisionStrip"
import { CardInspectorModal } from "@/components/todos/CardInspectorModal"
import { RoomGoalBanner } from "@/components/todos/GoalDeck"
import { KanbanLaneGrid, MobileKanbanView } from "@/components/todos/KanbanLaneGrid"
import { TodosModalFrame } from "@/components/todos/TodosModalFrame"
import {
  GoalsOverviewModal,
  InteriorModal,
  QuickAddModal,
  ResumeModal,
  RoomsPickerModal,
} from "@/components/todos/TodosModals"
import { badgeItemsOf } from "@/components/TodosList"
import type { Live, Todo } from "@/components/TodoModal"
import { useMobile } from "@/lib/mobile"
import { useLogLayout } from "@/lib/use-log-layout"
import { useView } from "@/lib/view"
import {
  advanceBoundaryTarget,
  answerBoundaryGate,
  fetchRoomBoundary,
  fetchSystemBoundary,
  filterCardsByScope,
  filterGoalsByScope,
  projectLocalRoomBoundary,
  projectLocalSystemBoundary,
  quickAddBoundaryItem,
  triageBoundaryCard,
  type AdvanceAck,
  type BoundaryAck,
  type BoundaryCard,
  type BoundaryGoal,
  type BoundaryScopeFilter,
  type QuickAddPayload,
  type RoomBoundaryData,
  type RoomLaneId,
  type SystemBoundaryData,
  type SystemLaneId,
  type TriageAction,
} from "@/lib/todos-boundary"
import { cn } from "@/lib/utils"

import {
  applyOptimistic,
  emptyOptimistic,
  ROOM_LANES,
  SYSTEM_LANES,
  type OptimisticState,
} from "@/components/todos/boundary-board-lanes"

export type TodosBoundaryBoardProps = {
  todos: Todo[]
  live: Record<string, Live>
  roomId: number | null
  ownerFilter?: number | null
  ownerFilterLabel?: string
  onClearOwnerFilter?: () => void
  ownerPlace?: (ownerId: number) => ResolvedPlace | undefined
  onZoomRoom: (roomId: number) => void
  onExitRoom: () => void
  onOpenToposRoom: (roomId: number) => void
  onOpenInFiles: (targetId?: number) => void
  send?: (text: string) => Promise<unknown>
  refreshTick?: number
}

export function TodosBoundaryBoard({
  todos,
  live,
  roomId,
  ownerFilter = null,
  ownerFilterLabel,
  onClearOwnerFilter,
  ownerPlace,
  onZoomRoom,
  onExitRoom,
  onOpenToposRoom,
  onOpenInFiles,
  send,
  refreshTick = 0,
}: TodosBoundaryBoardProps) {
  const mobile = useMobile()
  const { list: catalogList, rooms: catalogRooms } = useArtifactCatalog()

  const [now, setNow] = useState(() => Date.now())
  const [serverSystem, setServerSystem] = useState<SystemBoundaryData | null>(null)
  const [serverRoom, setServerRoom] = useState<RoomBoundaryData | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [scopeFilter, setScopeFilter] = useView<BoundaryScopeFilter>("todos.scope.v1", "goal")
  const [mobileSystemLane, setMobileSystemLane] = useState<SystemLaneId>("your_move")
  const [mobileRoomLane, setMobileRoomLane] = useState<RoomLaneId>("your_review")
  const [opt, setOpt] = useState<OptimisticState>(emptyOptimistic)
  const [inspectedCardId, setInspectedCardId] = useState<string | null>(null)
  const [activeModal, setActiveModal] = useState<
    null | "quick_add" | "goals" | "rooms" | "interior" | "resume" | "room_goal"
  >(null)

  // Calm relative-time ticker.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  // Reset optimistic overrides whenever canonical todos or room scope changes.
  const todosRevisionKey = useMemo(
    () =>
      todos
        .map((t) => `${t.id}:${t.status}:${t.priority ? 1 : 0}:${t.someday ? 1 : 0}:${t.gate ?? ""}:${t.pending?.text ?? ""}:${t.touched ?? 0}`)
        .join("|"),
    [todos],
  )

  useEffect(() => {
    setOpt(emptyOptimistic())
  }, [todosRevisionKey, roomId])

  const loadBoundary = useCallback(
    async (signal?: AbortSignal, fresh = false) => {
      setRefreshing(true)
      try {
        if (roomId == null) {
          const data = await fetchSystemBoundary(signal, fresh)
          if (!signal?.aborted && data) setServerSystem(data)
        } else {
          const data = await fetchRoomBoundary(roomId, signal, fresh)
          if (!signal?.aborted && data) setServerRoom(data)
        }
      } finally {
        if (!signal?.aborted) setRefreshing(false)
      }
    },
    [roomId],
  )

  // Fetch immediately on mount / room switch / todos update / embedded thread turn settle, plus calm 15s polling while visible.
  useEffect(() => {
    const ac = new AbortController()
    void loadBoundary(ac.signal, refreshTick > 0)
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadBoundary(ac.signal)
    }, 15_000)
    return () => {
      ac.abort()
      clearInterval(timer)
    }
  }, [loadBoundary, todosRevisionKey, refreshTick])

  // Clear stale room data when switching rooms.
  useEffect(() => {
    setServerRoom((prev) => (prev && prev.room.id === roomId ? prev : null))
    setInspectedCardId(null)
    setActiveModal(null)
  }, [roomId])

  const localSystem = useMemo(
    () => projectLocalSystemBoundary(todos, live, catalogList, catalogRooms, now, 1, ownerPlace),
    [todos, live, catalogList, catalogRooms, now, ownerPlace],
  )

  const localRoom = useMemo(
    () =>
      roomId != null
        ? projectLocalRoomBoundary(roomId, todos, live, catalogList, catalogRooms, now, 1, ownerPlace)
        : null,
    [roomId, todos, live, catalogList, catalogRooms, now, ownerPlace],
  )

  const activeSystem: SystemBoundaryData = useMemo(() => {
    const base = serverSystem ?? localSystem
    // Merge catalog rooms if server didn't send a rooms list.
    const rooms = base.rooms.length > 0 ? base.rooms : localSystem.rooms
    const rawLanes = applyOptimistic(
      base.lanes,
      ["your_move", "in_motion", "ready_for_review", "interior"] as const,
      opt,
      ownerFilter,
    )
    const lanes: Record<SystemLaneId, BoundaryCard[]> = {
      your_move: filterCardsByScope(rawLanes.your_move, scopeFilter),
      in_motion: filterCardsByScope(rawLanes.in_motion, scopeFilter),
      ready_for_review: filterCardsByScope(rawLanes.ready_for_review, scopeFilter),
      interior: filterCardsByScope(rawLanes.interior, scopeFilter),
    }
    const goals = filterGoalsByScope(
      ownerFilter != null
        ? base.goals.filter((g) => g.ownerId === ownerFilter || g.roomId === ownerFilter)
        : base.goals,
      scopeFilter,
    )
    return {
      ...base,
      rooms,
      lanes,
      goals,
      counts: {
        your_move: lanes.your_move.length,
        in_motion: lanes.in_motion.length,
        ready_for_review: lanes.ready_for_review.length,
        interior: lanes.interior.length,
      },
    }
  }, [serverSystem, localSystem, opt, ownerFilter, scopeFilter])

  const activeRoom: RoomBoundaryData | null = useMemo(() => {
    if (roomId == null) return null
    const base = (serverRoom && serverRoom.room.id === roomId ? serverRoom : null) ?? localRoom
    if (!base) return null
    const lanes = applyOptimistic(
      base.lanes,
      ["shipped", "your_review", "queued", "pruned"] as const,
      opt,
      null,
    )
    return {
      ...base,
      lanes,
      counts: {
        shipped: lanes.shipped.length,
        your_review: lanes.your_review.length,
        queued: lanes.queued.length,
        pruned: lanes.pruned.length,
      },
    }
  }, [roomId, serverRoom, localRoom, opt])

  // Choose an informative initial mobile tab in Room mode (Review if non-empty, else Queued, else Shipped).
  useEffect(() => {
    if (!activeRoom) return
    if (activeRoom.counts.your_review > 0) setMobileRoomLane("your_review")
    else if (activeRoom.counts.queued > 0) setMobileRoomLane("queued")
    else setMobileRoomLane("shipped")
  }, [roomId])

  const handleQuickAdd = useCallback(
    async (payload: QuickAddPayload): Promise<boolean> => {
      const res = await quickAddBoundaryItem(payload, send)
      if (!res.ok) {
        if (res.uncertain) void loadBoundary(undefined, true)
        toast.error(res.uncertain ? "Save unconfirmed. Check the board before retrying." : "Could not add item")
        return false
      }
      if (res.via === "chat") toast.success("Sent to chat")
      else if (payload.target === "personal") toast.success("Added to Your Move")
      else if (res.dispatched === true) toast.success("Sent to folder thread")
      else toast.warning("Task saved. Delivery to the folder thread is unconfirmed.")
      void loadBoundary(undefined, true)
      return true
    },
    [send, loadBoundary],
  )

  const handleGateChoice = useCallback(
    async (card: BoundaryCard, choice: string): Promise<BoundaryAck> => {
      const res = await answerBoundaryGate(card, choice, send)
      if (!res.ok) {
        if (res.uncertain) void loadBoundary(undefined, true)
        toast.error(res.uncertain ? "Save unconfirmed. Check the board before retrying." : "Could not send choice")
        return res
      }
      if (res.via !== "chat" && res.dispatched !== true) toast.warning("Choice saved. Delivery unconfirmed.")
      void loadBoundary(undefined, true)
      return res
    },
    [send, loadBoundary],
  )

  const handleTriage = useCallback(
    async (card: BoundaryCard, action: TriageAction): Promise<boolean> => {
      // Optimistic local state update for snappy 0ms manipulation.
      setOpt((prev) => {
        const next: OptimisticState = {
          hiddenIds: new Set(prev.hiddenIds),
          laneMoves: new Map(prev.laneMoves),
          pinOverrides: new Map(prev.pinOverrides),
        }
        if (action === "dismiss_review") {
          next.hiddenIds.add(card.id)
        } else if (action === "done") {
          if (roomId != null) next.laneMoves.set(card.id, "shipped")
          else next.laneMoves.set(card.id, "ready_for_review")
        } else if (action === "quiet" || action === "wont_do") {
          next.laneMoves.set(card.id, roomId != null ? "pruned" : "interior")
        } else if (action === "restore" || action === "unquiet") {
          next.laneMoves.set(card.id, roomId != null ? "queued" : "your_move")
        } else if (action === "pin") {
          next.pinOverrides.set(card.id, true)
        } else if (action === "unpin") {
          next.pinOverrides.set(card.id, false)
        } else if (action === "start" && roomId == null) {
          next.laneMoves.set(card.id, "in_motion")
        }
        return next
      })

      const res = await triageBoundaryCard(card, action, send)
      if (!res.ok) {
        if (res.uncertain) void loadBoundary(undefined, true)
        toast.error(res.uncertain ? "Save unconfirmed. Check the board before retrying." : "Action failed")
        setOpt(emptyOptimistic())
        return false
      }
      if (action === "start" && res.via !== "chat" && res.dispatched !== true) toast.warning("Task saved. Start notification unconfirmed.")
      void loadBoundary(undefined, true)
      return true
    },
    [roomId, send, loadBoundary],
  )

  const handleAdvanceGoal = useCallback(
    async (goal: BoundaryGoal): Promise<AdvanceAck> => {
      const ack = await advanceBoundaryTarget(
        {
          id: goal.advance.todoId ?? goal.primaryTodoId,
          goalId: goal.id,
          roomId: goal.advance.roomId ?? goal.roomId,
          target: goal.advance.target,
          prompt: goal.advance.prompt,
          title: goal.title,
        },
        send,
      )
      if (!ack.ok) {
        if (ack.uncertain) void loadBoundary(undefined, true)
        toast.error(ack.uncertain ? "Dispatch unconfirmed. Check the board before retrying." : "Could not advance goal")
        return ack
      }
      if (ack.dispatched === true) toast.success(`Dispatched to ${goal.advance.targetLabel}`)
      else toast.warning("Saved. Thread dispatch unconfirmed.")
      void loadBoundary(undefined, true)
      return ack
    },
    [send, loadBoundary],
  )

  const handleAdvanceCard = useCallback(
    async (card: BoundaryCard): Promise<AdvanceAck> => {
      const target: "main" | number = card.ownerId ?? card.roomId ?? "main"
      const targetLabel = card.ownerTitle ?? card.roomTitle ?? "Main"
      const ack = await advanceBoundaryTarget(
        {
          id: card.todoId ?? card.id,
          roomId: card.roomId,
          target,
          prompt: `Advance ${card.title}: ${card.summary ?? "take the next concrete move"}`,
          title: card.title,
        },
        send,
      )
      if (!ack.ok) {
        if (ack.uncertain) void loadBoundary(undefined, true)
        toast.error(ack.uncertain ? "Dispatch unconfirmed. Check the board before retrying." : "Could not advance item")
        return ack
      }
      if (ack.dispatched === true) toast.success(`Dispatched to ${targetLabel}`)
      else toast.warning("Saved. Thread dispatch unconfirmed.")
      void loadBoundary(undefined, true)
      return ack
    },
    [send, loadBoundary],
  )

  const handleGoalGateChoice = useCallback(
    async (goal: BoundaryGoal, choice: string): Promise<BoundaryAck> => {
      const synthetic: BoundaryCard = {
        id: goal.primaryTodoId ?? goal.id,
        todoId: goal.primaryTodoId,
        roomId: goal.roomId,
        ownerId: goal.ownerId,
        kind: "gate",
        lane: "your_move",
        title: goal.title,
        gate: goal.gate,
      }
      return handleGateChoice(synthetic, choice)
    },
    [handleGateChoice],
  )

  const handleGoalTriage = useCallback(
    async (goal: BoundaryGoal, action: "done" | "quiet"): Promise<boolean> => {
      if (!goal.primaryTodoId) return false
      const synthetic: BoundaryCard = {
        id: goal.primaryTodoId,
        todoId: goal.primaryTodoId,
        roomId: goal.roomId,
        ownerId: goal.ownerId,
        kind: "todo",
        lane: "your_move",
        title: goal.title,
      }
      return handleTriage(synthetic, action)
    },
    [handleTriage],
  )

  const jumpHandlers = useMemo(
    () => ({
      onZoomRoom,
      onOpenToposRoom,
      onOpenInFiles,
    }),
    [onZoomRoom, onOpenToposRoom, onOpenInFiles],
  )

  // Quick-zoom room pills surfaced from server room summaries + active boundary cards, filtered by scope.
  const quickRooms = useMemo(() => {
    const matchesScope = (scope?: "goal" | "system") => {
      if (scopeFilter === "all") return true
      if (scopeFilter === "system") return scope === "system"
      return scope !== "system"
    }
    const counts = new Map<number, { id: number; title: string; active: number }>()
    for (const r of activeSystem.rooms) {
      if (!matchesScope(r.scope)) continue
      counts.set(r.id, { id: r.id, title: r.title, active: r.activeCount })
    }
    for (const lane of [activeSystem.lanes.your_move, activeSystem.lanes.in_motion, activeSystem.lanes.ready_for_review]) {
      for (const c of lane) {
        if (!matchesScope(c.scope)) continue
        if (c.roomId && c.roomTitle) {
          const cur = counts.get(c.roomId) ?? { id: c.roomId, title: c.roomTitle, active: 0 }
          if (activeSystem.source === "local") cur.active++
          counts.set(c.roomId, cur)
        }
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.active - a.active || a.title.localeCompare(b.title))
      .slice(0, 8)
  }, [activeSystem, scopeFilter])

  const inspectedCard = useMemo<BoundaryCard | null>(() => {
    if (!inspectedCardId) return null
    const pool: BoundaryCard[] = activeRoom
      ? [
          ...activeRoom.lanes.shipped,
          ...activeRoom.lanes.your_review,
          ...activeRoom.lanes.queued,
          ...activeRoom.lanes.pruned,
        ]
      : [
          ...activeSystem.lanes.your_move,
          ...activeSystem.lanes.in_motion,
          ...activeSystem.lanes.ready_for_review,
          ...activeSystem.lanes.interior,
        ]
    return pool.find((c) => c.id === inspectedCardId) ?? null
  }, [inspectedCardId, activeRoom, activeSystem])

  const openInspector = useCallback((card: BoundaryCard) => setInspectedCardId(card.id), [])

  // ---------- SLICE 2: ROOM KANBAN ----------
  const boardLayout = useLogLayout({ showFourthLane: false })
  const desktopGridStyle = useMemo(
    () => ({
      gridTemplateColumns: `repeat(${boardLayout.cols}, minmax(0, 1fr))`,
      gap: `${boardLayout.laneGap}px`,
    }),
    [boardLayout.cols, boardLayout.laneGap],
  )

  if (activeRoom) {
    const visibleDesktopLanes = ROOM_LANES.slice(0, 3)

    return (
      <div
        data-todos-boundary="room"
        data-todos-room-id={activeRoom.room.id}
        data-todos-source={activeRoom.source}
        className={cn("kb-shell flex w-full min-w-0 flex-col gap-3.5", mobile && "pb-16")}
      >
        {/* Single serene room header bar */}
        <div className="kb-room-header flex flex-wrap items-center justify-between gap-2 pb-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onExitRoom}
              data-kb-breadcrumb-back
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium"
            >
              <ArrowLeft className="size-3.5" />
              <span>All</span>
            </button>
            {activeRoom.room.ancestors.map((anc) => (
              <span key={anc.id} className="inline-flex items-center gap-1">
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                <button
                  type="button"
                  onClick={() => onZoomRoom(anc.id)}
                  className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center rounded-lg px-2 text-xs font-medium"
                >
                  {anc.title}
                </button>
              </span>
            ))}
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            <h2 className="truncate text-[14px] font-semibold tracking-tight text-foreground" data-kb-room-title>
              {activeRoom.room.title}
            </h2>
            {activeRoom.room.sha && (
              <span className="font-mono text-[11px] text-muted-foreground">{activeRoom.room.sha}</span>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveModal("quick_add")}
              data-kb-open-quick-add
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
            >
              <Plus className="size-3.5" />
              <span>New</span>
            </button>
            {activeRoom.counts.pruned > 0 && (
              <button
                type="button"
                onClick={() => setActiveModal("interior")}
                data-kb-toggle-pruned
                className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
              >
                <Inbox className="size-3.5 opacity-75" />
                <span>Pruned</span>
                <span className="kb-count tabular-nums">{activeRoom.counts.pruned}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenToposRoom(activeRoom.room.id)}
              data-kb-jump-topos-room={activeRoom.room.id}
              title={`Open ${activeRoom.room.title} in Topos`}
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
            >
              <Network className="size-3.5 opacity-75" />
              <span>Topos</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenInFiles(activeRoom.room.id)}
              data-kb-jump-files-room={activeRoom.room.id}
              title={`Open ${activeRoom.room.title} in Files`}
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
            >
              <FolderTree className="size-3.5 opacity-75" />
              <span>Files</span>
            </button>
          </div>
        </div>

        {/* Quiet 1-line Room Goal bar (click for full goal details & Advance modal) */}
        {activeRoom.goal && (
          <button
            type="button"
            onClick={() => setActiveModal("room_goal")}
            data-kb-room-goal={activeRoom.goal.id}
            className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/25 px-3.5 py-2 text-left text-xs transition-colors hover:border-border hover:bg-muted/45"
          >
            <span className="flex min-w-0 items-center gap-2">
              <Compass className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate font-medium text-foreground">{activeRoom.goal.nextMove.text}</span>
            </span>
            <span className="shrink-0 text-[11px] font-medium text-muted-foreground">Goal details</span>
          </button>
        )}

        {/* Mobile segmented lane tabs vs Desktop 3-lane board */}
        {mobile ? (
          <MobileKanbanView
            mode="room"
            ariaLabel="Folder board lanes"
            lanes={ROOM_LANES.map((lane) => ({ ...lane, cards: activeRoom.lanes[lane.id] }))}
            selectedId={mobileRoomLane}
            onSelect={setMobileRoomLane}
            onInspect={openInspector}
            onGateChoice={handleGateChoice}
            onTriage={handleTriage}
            onAdvance={handleAdvanceCard}
            onOpenToposRoom={onOpenToposRoom}
            onOpenInFiles={onOpenInFiles}
          />
        ) : (
          <KanbanLaneGrid
            mode="room"
            cols={boardLayout.cols}
            gridStyle={desktopGridStyle}
            lanes={visibleDesktopLanes.map((lane) => ({
              ...lane,
              cards: activeRoom.lanes[lane.id],
            }))}
            onInspect={openInspector}
            onGateChoice={handleGateChoice}
            onTriage={handleTriage}
            onAdvance={handleAdvanceCard}
            onOpenToposRoom={onOpenToposRoom}
            onOpenInFiles={onOpenInFiles}
          />
        )}

        {/* Progressive-discovery modals for Room Kanban */}
        <CardInspectorModal
          card={inspectedCard}
          mode="room"
          now={now}
          onClose={() => setInspectedCardId(null)}
          onGateChoice={handleGateChoice}
          onTriage={handleTriage}
          onAdvance={handleAdvanceCard}
          onOpenToposRoom={onOpenToposRoom}
          onOpenInFiles={onOpenInFiles}
        />
        <QuickAddModal
          open={activeModal === "quick_add"}
          onClose={() => setActiveModal(null)}
          rooms={activeSystem.rooms}
          fixedRoom={{ id: activeRoom.room.id, title: activeRoom.room.title }}
          onSubmit={handleQuickAdd}
        />
        <InteriorModal
          open={activeModal === "interior"}
          onClose={() => setActiveModal(null)}
          title={`Pruned · ${activeRoom.room.title}`}
          subtitle="Parked or won't-do items in this room"
          cards={activeRoom.lanes.pruned}
          onInspect={openInspector}
          onTriage={handleTriage}
        />
        {activeRoom.goal && (
          <TodosModalFrame
            open={activeModal === "room_goal"}
            onClose={() => setActiveModal(null)}
            title={activeRoom.goal.title}
            subtitle="Room goal & next move"
            size="md"
            testId="room-goal-detail"
          >
            <RoomGoalBanner
              goal={activeRoom.goal}
              now={now}
              onAdvance={handleAdvanceGoal}
              onGateChoice={handleGoalGateChoice}
              handlers={jumpHandlers}
              inRoomId={activeRoom.room.id}
            />
          </TodosModalFrame>
        )}
      </div>
    )
  }

  // ---------- SLICE 1: SYSTEM BOUNDARY KANBAN ----------
  const visibleDesktopLanes = SYSTEM_LANES.slice(0, 3)
  const badgeItems = useMemo(() => badgeItemsOf(todos, now), [todos, now])
  const activeGoalCount = useMemo(
    () => activeSystem.goals.filter((g) => g.status !== "someday").length,
    [activeSystem.goals],
  )
  const stalledGoalCount = useMemo(
    () => activeSystem.goals.filter((g) => g.status === "stalled").length,
    [activeSystem.goals],
  )

  return (
    <div
      data-todos-boundary="system"
      data-todos-source={activeSystem.source}
      className={cn("kb-shell flex w-full min-w-0 flex-col gap-3.5", mobile && "pb-16")}
    >
      {/* Top decision callout: exact 1:1 match with the amber sidebar badge (0px when clear) */}
      {badgeItems.length > 0 && <BadgeDecisionStrip items={badgeItems} onGateChoice={handleGateChoice} />}

      {/* Single serene toolbar: scope segmented control + progressive-discovery modal triggers */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="radiogroup"
          aria-label="Scope filter"
          data-kb-scope-switch
          className="inline-flex items-center rounded-xl border border-border/70 bg-muted/40 p-0.5"
        >
          {(
            [
              { id: "goal" as const, label: "Focus" },
              { id: "all" as const, label: "All" },
              { id: "system" as const, label: "System" },
            ] as const
          ).map((optItem) => {
            const on = scopeFilter === optItem.id
            return (
              <button
                key={optItem.id}
                type="button"
                role="radio"
                aria-checked={on}
                data-kb-scope={optItem.id}
                onClick={() => setScopeFilter(optItem.id)}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center rounded-lg px-3 text-xs font-medium transition-colors",
                  on
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {optItem.label}
              </button>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveModal("quick_add")}
            data-kb-open-quick-add
            title="Add task or dispatch to a room"
            className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium"
          >
            <Plus className="size-3.5" />
            <span>New</span>
          </button>

          {activeSystem.goals.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveModal("goals")}
              data-kb-open-goals
              title="Open Goals overview"
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            >
              <Compass className="size-3.5 opacity-75" />
              <span>Goals</span>
              <span className="kb-count tabular-nums">{activeGoalCount}</span>
              {stalledGoalCount > 0 && (
                <span className="size-1.5 rounded-full bg-amber-500" title={`${stalledGoalCount} stalled`} />
              )}
            </button>
          )}

          {quickRooms.length > 0 && (
            <button
              type="button"
              onClick={() => setActiveModal("rooms")}
              data-kb-open-rooms
              title="Open a folder Kanban board"
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
            >
              <Folder className="size-3.5 opacity-75" />
              <span>Folders</span>
              <span className="kb-count tabular-nums">{quickRooms.length}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setActiveModal("resume")}
            data-kb-open-resume
            title="Threads with reader notes, unpublished edits or background waits"
            className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
          >
            <History className="size-3.5 opacity-75" />
            <span>Resume</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveModal("interior")}
            data-kb-toggle-interior
            title="View tucked-away Interior & Someday items"
            className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
          >
            <Inbox className="size-3.5 opacity-75" />
            <span>Interior</span>
            <span className="kb-count tabular-nums">{activeSystem.counts.interior}</span>
          </button>

          <button
            type="button"
            onClick={() => void loadBoundary(undefined, true)}
            disabled={refreshing}
            aria-label="Refresh boundary"
            title="Refresh"
            className="kb-icon-btn inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground"
          >
            <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
          </button>
        </div>
      </div>

      {/* Optional owner filter chip (when flipped from Organigram) */}
      {ownerFilter != null && (
        <div
          data-kb-owner-filter
          className="kb-chip kb-chip-blue flex w-fit items-center gap-2 px-2.5 py-1 text-xs"
        >
          <span>Filtered to {ownerFilterLabel ?? `thread ${ownerFilter}`}</span>
          {onClearOwnerFilter && (
            <button
              type="button"
              onClick={onClearOwnerFilter}
              className="inline-flex cursor-pointer items-center gap-0.5 font-semibold hover:underline"
            >
              <X className="size-3" />
              <span>All</span>
            </button>
          )}
        </div>
      )}

      {/* Main Kanban Board: immediately above the fold, airy, minimum necessary cards */}
      {mobile ? (
        <MobileKanbanView
          mode="system"
          ariaLabel="Boundary Kanban lanes"
          lanes={SYSTEM_LANES.slice(0, 3).map((lane) => ({ ...lane, cards: activeSystem.lanes[lane.id] }))}
          selectedId={mobileSystemLane}
          onSelect={setMobileSystemLane}
          onInspect={openInspector}
          onGateChoice={handleGateChoice}
          onTriage={handleTriage}
          onAdvance={handleAdvanceCard}
          onZoomRoom={onZoomRoom}
          onOpenToposRoom={onOpenToposRoom}
          onOpenInFiles={onOpenInFiles}
        />
      ) : (
        <KanbanLaneGrid
          mode="system"
          cols={boardLayout.cols}
          gridStyle={desktopGridStyle}
          lanes={visibleDesktopLanes.map((lane) => ({
            ...lane,
            cards: activeSystem.lanes[lane.id],
          }))}
          onInspect={openInspector}
          onGateChoice={handleGateChoice}
          onTriage={handleTriage}
          onAdvance={handleAdvanceCard}
          onZoomRoom={onZoomRoom}
          onOpenToposRoom={onOpenToposRoom}
          onOpenInFiles={onOpenInFiles}
        />
      )}

      {/* Progressive-discovery modals */}
      <CardInspectorModal
        card={inspectedCard}
        mode="system"
        now={now}
        onClose={() => setInspectedCardId(null)}
        onGateChoice={handleGateChoice}
        onTriage={handleTriage}
        onAdvance={handleAdvanceCard}
        onZoomRoom={onZoomRoom}
        onOpenToposRoom={onOpenToposRoom}
        onOpenInFiles={onOpenInFiles}
      />
      <QuickAddModal
        open={activeModal === "quick_add"}
        onClose={() => setActiveModal(null)}
        rooms={activeSystem.rooms}
        onSubmit={handleQuickAdd}
      />
      <GoalsOverviewModal
        open={activeModal === "goals"}
        onClose={() => setActiveModal(null)}
        goals={activeSystem.goals}
        now={now}
        onAdvance={handleAdvanceGoal}
        onGateChoice={handleGoalGateChoice}
        onDone={(g) => handleGoalTriage(g, "done")}
        onPark={(g) => handleGoalTriage(g, "quiet")}
        handlers={jumpHandlers}
      />
      <ResumeModal open={activeModal === "resume"} onClose={() => setActiveModal(null)} />
      <RoomsPickerModal
        open={activeModal === "rooms"}
        onClose={() => setActiveModal(null)}
        rooms={quickRooms}
        onZoomRoom={onZoomRoom}
        onOpenToposRoom={onOpenToposRoom}
        onOpenInFiles={onOpenInFiles}
      />
      <InteriorModal
        open={activeModal === "interior"}
        onClose={() => setActiveModal(null)}
        title="Interior"
        subtitle="Quiet epics, someday items, and won't-do"
        cards={activeSystem.lanes.interior}
        onInspect={openInspector}
        onTriage={handleTriage}
      />
    </div>
  )
}
