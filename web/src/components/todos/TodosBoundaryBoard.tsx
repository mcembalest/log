// Responsive Fractal Kanban Inner Boundary for #todos:
// - Slice 1 (System Boundary): 4 auto-derived lanes (Your Move | In Motion | Ready for Review | collapsed Interior / Won't Do)
// - Slice 2 (Fractal Room Zoom): clicking any room card/pill zooms into that room's 4-lane Kanban
//   (Shipped & Synced | Your Review | Queued Options | collapsed Pruned / Won't Do) with breadcrumb & #topos/room/<id> jump.
import { useCallback, useEffect, useMemo, useState } from "react"
import { ArrowLeft, ChevronRight, Eye, EyeOff, Folder, FolderTree, Network, RefreshCw, X } from "lucide-react"
import { toast } from "sonner"
import type { ResolvedPlace } from "@/components/ActivePlacesStrip"
import { useArtifactCatalog } from "@/components/ArtifactCard"
import { BoundaryCardView } from "@/components/todos/BoundaryCardView"
import { GoalDeck, RoomGoalBanner } from "@/components/todos/GoalDeck"
import { QuickAddBar } from "@/components/todos/QuickAddBar"
import type { Live, Todo } from "@/components/TodoModal"
import { useMobile, useViewportSize } from "@/lib/mobile"
import { evalLogLayout } from "@/lib/layout-calc"
import { useVisualIdentity } from "@/lib/visual"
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
  laneDotClass,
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
}: TodosBoundaryBoardProps) {
  const mobile = useMobile()
  const [vpW, vpH] = useViewportSize()
  const visual = useVisualIdentity()
  const { list: catalogList, rooms: catalogRooms } = useArtifactCatalog()

  const [now, setNow] = useState(() => Date.now())
  const [serverSystem, setServerSystem] = useState<SystemBoundaryData | null>(null)
  const [serverRoom, setServerRoom] = useState<RoomBoundaryData | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [showFourthLane, setShowFourthLane] = useState(false)
  const [scopeFilter, setScopeFilter] = useState<BoundaryScopeFilter>("goal")
  const [mobileSystemLane, setMobileSystemLane] = useState<SystemLaneId>("your_move")
  const [mobileRoomLane, setMobileRoomLane] = useState<RoomLaneId>("your_review")
  const [opt, setOpt] = useState<OptimisticState>(emptyOptimistic)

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

  // Fetch immediately on mount / room switch / todos update, plus calm 15s polling while visible.
  useEffect(() => {
    const ac = new AbortController()
    void loadBoundary(ac.signal)
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadBoundary(ac.signal)
    }, 15_000)
    return () => {
      ac.abort()
      clearInterval(timer)
    }
  }, [loadBoundary, todosRevisionKey])

  // Clear stale room data when switching rooms.
  useEffect(() => {
    setServerRoom((prev) => (prev && prev.room.id === roomId ? prev : null))
    setShowFourthLane(false)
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
      else if (res.dispatched === true) toast.success("Dispatched to room")
      else toast.warning("Task saved. Room dispatch unconfirmed.")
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

  // ---------- SLICE 2: ROOM KANBAN ----------
  const boardLayout = useMemo(
    () =>
      evalLogLayout({
        W: vpW,
        H: vpH,
        scale: visual.identity.scale,
        density: visual.identity.density,
        geometry: visual.identity.geometry,
        showFourthLane,
      }),
    [vpW, vpH, visual.identity.scale, visual.identity.density, visual.identity.geometry, showFourthLane],
  )
  const desktopGridStyle = useMemo(
    () => ({
      gridTemplateColumns: `repeat(${boardLayout.cols}, minmax(0, 1fr))`,
      gap: `${boardLayout.laneGap}px`,
    }),
    [boardLayout.cols, boardLayout.laneGap],
  )

  if (activeRoom) {
    const visibleDesktopLanes = showFourthLane ? ROOM_LANES : ROOM_LANES.slice(0, 3)
    const activeMobileSpec = ROOM_LANES.find((l) => l.id === mobileRoomLane) ?? ROOM_LANES[0]

    return (
      <div
        data-todos-boundary="room"
        data-todos-room-id={activeRoom.room.id}
        data-todos-source={activeRoom.source}
        className={cn("kb-shell flex w-full min-w-0 flex-col gap-3", mobile && "pb-16")}
      >
        {/* Breadcrumb & 1-tap jumps */}
        <div className="kb-room-header flex flex-wrap items-center justify-between gap-2 pb-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onExitRoom}
              data-kb-breadcrumb-back
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium"
            >
              <ArrowLeft className="size-3.5" />
              <span>Boundary</span>
            </button>
            {activeRoom.room.ancestors.map((anc) => (
              <span key={anc.id} className="inline-flex items-center gap-1">
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                <button
                  type="button"
                  onClick={() => onZoomRoom(anc.id)}
                  className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center rounded-md px-2 text-xs font-medium"
                >
                  {anc.title}
                </button>
              </span>
            ))}
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            <h2 className="truncate text-sm font-semibold tracking-tight text-foreground" data-kb-room-title>
              {activeRoom.room.title}
            </h2>
            {activeRoom.room.sha && (
              <span className="kb-chip kb-chip-accent font-mono text-[11px]">{activeRoom.room.sha}</span>
            )}
            {activeRoom.room.activeWorkers != null && activeRoom.room.activeWorkers > 0 && (
              <span className="kb-chip kb-chip-accent text-[11px] tabular-nums">
                {activeRoom.room.activeWorkers} live
              </span>
            )}
            {activeRoom.room.memberCount != null && activeRoom.room.memberCount > 0 && (
              <span className="kb-chip kb-chip-neutral text-[11px] tabular-nums">
                {activeRoom.room.memberCount} {activeRoom.room.memberCount === 1 ? "item" : "items"}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {!mobile && (
              <button
                type="button"
                onClick={() => setShowFourthLane((v) => !v)}
                aria-pressed={showFourthLane}
                data-kb-toggle-pruned
                className={cn(
                  "kb-btn inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium",
                  showFourthLane ? "kb-btn-blue" : "kb-btn-ghost",
                )}
              >
                {showFourthLane ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                <span>Pruned</span>
                <span className="kb-count tabular-nums">{activeRoom.counts.pruned}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onOpenToposRoom(activeRoom.room.id)}
              data-kb-jump-topos-room={activeRoom.room.id}
              title={`Open ${activeRoom.room.title} in Topos Organigram`}
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium"
            >
              <Network className="size-3.5" />
              <span>Topos</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenInFiles(activeRoom.room.id)}
              data-kb-jump-files-room={activeRoom.room.id}
              title={`Open ${activeRoom.room.title} in Files`}
              className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium"
            >
              <FolderTree className="size-3.5" />
              <span>Files</span>
            </button>
          </div>
        </div>

        {/* Room-scoped Goal Banner when this room backs a goal */}
        {activeRoom.goal && (
          <RoomGoalBanner
            goal={activeRoom.goal}
            now={now}
            onAdvance={handleAdvanceGoal}
            onGateChoice={handleGoalGateChoice}
            handlers={jumpHandlers}
            inRoomId={activeRoom.room.id}
          />
        )}

        {/* Room-scoped quick add */}
        <QuickAddBar
          rooms={activeSystem.rooms}
          fixedRoom={{ id: activeRoom.room.id, title: activeRoom.room.title }}
          onSubmit={handleQuickAdd}
        />

        {/* Mobile segmented lane tabs */}
        {mobile ? (
          <div className="flex flex-col gap-2.5">
            <div
              role="tablist"
              aria-label="Room Kanban lanes"
              data-kb-mobile-tabs="room"
              className="kb-mobile-tabs grid w-full grid-cols-4 gap-1 rounded-lg p-1"
            >
              {ROOM_LANES.map((lane) => {
                const selected = mobileRoomLane === lane.id
                const count = activeRoom.counts[lane.id]
                return (
                  <button
                    key={lane.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    data-kb-mobile-tab={lane.id}
                    onClick={() => setMobileRoomLane(lane.id)}
                    className={cn(
                      "kb-mobile-tab flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[11px] font-medium transition-colors",
                      selected && "kb-mobile-tab-on",
                    )}
                  >
                    <span className="truncate">{lane.mobileLabel}</span>
                    <span className="kb-count shrink-0 tabular-nums">{count}</span>
                  </button>
                )
              })}
            </div>

            <section
              aria-label={activeMobileSpec.label}
              data-kb-lane-col={activeMobileSpec.id}
              className="kb-lane flex min-w-0 flex-col gap-2 rounded-xl p-2.5"
            >
              <header className="flex items-center justify-between gap-2 px-0.5 pb-1">
                <div className="flex items-center gap-2">
                  <span className={cn("kb-dot size-2 rounded-full", laneDotClass(activeMobileSpec.tone))} />
                  <h3 className="text-xs font-semibold tracking-wide text-foreground uppercase">
                    {activeMobileSpec.label}
                  </h3>
                </div>
                <span className="kb-count tabular-nums">{activeRoom.counts[activeMobileSpec.id]}</span>
              </header>
              {activeRoom.lanes[activeMobileSpec.id].length === 0 ? (
                <div className="kb-empty rounded-lg px-3 py-6 text-center text-xs text-muted-foreground">
                  {activeMobileSpec.empty}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {activeRoom.lanes[activeMobileSpec.id].map((card) => (
                    <BoundaryCardView
                      key={card.id}
                      card={card}
                      mode="room"
                      onGateChoice={handleGateChoice}
                      onTriage={handleTriage}
                      onAdvance={handleAdvanceCard}
                      onOpenToposRoom={onOpenToposRoom}
                      onOpenInFiles={onOpenInFiles}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* Desktop algebraic-IR grid (UI = f(config, W, H, scale); proven laneWidth >= 240 * scale) */
          <div
            data-kb-grid="room"
            data-kb-cols={boardLayout.cols}
            style={desktopGridStyle}
            className="grid min-w-0 items-start"
          >
            {visibleDesktopLanes.map((lane) => {
              const cards = activeRoom.lanes[lane.id]
              return (
                <section
                  key={lane.id}
                  aria-label={lane.label}
                  data-kb-lane-col={lane.id}
                  className="kb-lane flex min-w-0 flex-col gap-2 rounded-xl p-2.5"
                >
                  <header className="kb-lane-head flex items-center justify-between gap-2 px-0.5 pb-1.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className={cn("kb-dot size-2 shrink-0 rounded-full", laneDotClass(lane.tone))} />
                      <h3 className="truncate text-xs font-semibold tracking-wide text-foreground uppercase">
                        {lane.label}
                      </h3>
                    </div>
                    <span className="kb-count shrink-0 tabular-nums">{cards.length}</span>
                  </header>
                  {cards.length === 0 ? (
                    <div className="kb-empty rounded-lg px-3 py-6 text-center text-xs text-muted-foreground">
                      {lane.empty}
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {cards.map((card) => (
                        <BoundaryCardView
                          key={card.id}
                          card={card}
                          mode="room"
                          onGateChoice={handleGateChoice}
                          onTriage={handleTriage}
                          onAdvance={handleAdvanceCard}
                          onOpenToposRoom={onOpenToposRoom}
                          onOpenInFiles={onOpenInFiles}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  // ---------- SLICE 1: SYSTEM BOUNDARY KANBAN ----------
  const visibleDesktopLanes = showFourthLane ? SYSTEM_LANES : SYSTEM_LANES.slice(0, 3)
  const activeMobileSpec = SYSTEM_LANES.find((l) => l.id === mobileSystemLane) ?? SYSTEM_LANES[0]

  return (
    <div
      data-todos-boundary="system"
      data-todos-source={activeSystem.source}
      className={cn("kb-shell flex w-full min-w-0 flex-col gap-3", mobile && "pb-16")}
    >
      {/* Top toolbar: quick-add + Interior toggle + refresh */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <QuickAddBar rooms={activeSystem.rooms} onSubmit={handleQuickAdd} />
          </div>

          {!mobile && (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowFourthLane((v) => !v)}
                aria-pressed={showFourthLane}
                data-kb-toggle-interior
                title={showFourthLane ? "Collapse Interior / Won't Do off boundary" : "Expand Interior / Won't Do lane"}
                className={cn(
                  "kb-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                  showFourthLane ? "kb-btn-blue" : "kb-btn-ghost",
                )}
              >
                {showFourthLane ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
                <span>Interior</span>
                <span className="kb-count tabular-nums">{activeSystem.counts.interior}</span>
              </button>

              <button
                type="button"
                onClick={() => void loadBoundary(undefined, true)}
                disabled={refreshing}
                aria-label="Refresh boundary"
                title="Refresh live boundary projection"
                className="kb-icon-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
              >
                <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
              </button>
            </div>
          )}
        </div>

        {/* 1-tap Goals | All | System scope switch (defaults to Goals; never hides open gates or starred items) */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="radiogroup"
            aria-label="Goal scope filter"
            data-kb-scope-switch
            className="inline-flex items-center rounded-lg border border-border/80 bg-muted/45 p-0.5"
          >
            {(
              [
                { id: "goal" as const, label: "Goals", count: activeSystem.goalCounts.goals },
                { id: "all" as const, label: "All", count: activeSystem.goalCounts.goals + activeSystem.goalCounts.system },
                { id: "system" as const, label: "System", count: activeSystem.goalCounts.system },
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
                    "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors",
                    on
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{optItem.label}</span>
                  <span className="kb-count tabular-nums">{optItem.count}</span>
                </button>
              )
            })}
          </div>
          {mobile && (
            <button
              type="button"
              onClick={() => void loadBoundary(undefined, true)}
              disabled={refreshing}
              aria-label="Refresh boundary"
              className="kb-icon-btn inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
            >
              <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
            </button>
          )}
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

        {/* Fractal room zoom ribbon */}
        {quickRooms.length > 0 && (
          <nav
            aria-label="Zoom into room board"
            data-kb-room-ribbon
            className="flex w-full min-w-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain px-0.5 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <span className="shrink-0 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
              Rooms
            </span>
            {quickRooms.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onZoomRoom(r.id)}
                data-kb-room-pill={r.id}
                title={`Zoom into ${r.title} Kanban board`}
                className="kb-room-pill inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors"
              >
                <Folder className="size-3 shrink-0 opacity-75" />
                <span className="max-w-32 truncate">{r.title}</span>
                {r.active > 0 && <span className="kb-count tabular-nums">{r.active}</span>}
              </button>
            ))}
          </nav>
        )}
      </div>

      {/* Goals-first centerpiece deck (Outcome, Last Movement, Next Move, Bottleneck, Advance now, 1-click jumps) */}
      {activeSystem.goals.length > 0 && (
        <GoalDeck
          goals={activeSystem.goals}
          now={now}
          onAdvance={handleAdvanceGoal}
          onGateChoice={handleGoalGateChoice}
          onDone={(g) => handleGoalTriage(g, "done")}
          onPark={(g) => handleGoalTriage(g, "quiet")}
          handlers={jumpHandlers}
        />
      )}

      {/* Responsive Board: Mobile segmented column tabs vs Desktop 3/4-column grid */}
      {mobile ? (
        <div className="flex flex-col gap-2.5">
          <div
            role="tablist"
            aria-label="Boundary Kanban lanes"
            data-kb-mobile-tabs="system"
            className="kb-mobile-tabs grid w-full grid-cols-4 gap-1 rounded-lg p-1"
          >
            {SYSTEM_LANES.map((lane) => {
              const selected = mobileSystemLane === lane.id
              const count = activeSystem.counts[lane.id]
              return (
                <button
                  key={lane.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-kb-mobile-tab={lane.id}
                  onClick={() => setMobileSystemLane(lane.id)}
                  className={cn(
                    "kb-mobile-tab flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[11px] font-medium transition-colors",
                    selected && "kb-mobile-tab-on",
                  )}
                >
                  <span className="truncate">{lane.mobileLabel}</span>
                  <span className="kb-count shrink-0 tabular-nums">{count}</span>
                </button>
              )
            })}
          </div>

          <section
            aria-label={activeMobileSpec.label}
            data-kb-lane-col={activeMobileSpec.id}
            className="kb-lane flex min-w-0 flex-col gap-2 rounded-xl p-2.5"
          >
            <header className="kb-lane-head flex items-center justify-between gap-2 px-0.5 pb-1.5">
              <div className="flex items-center gap-2">
                <span className={cn("kb-dot size-2 rounded-full", laneDotClass(activeMobileSpec.tone))} />
                <h3 className="text-xs font-semibold tracking-wide text-foreground uppercase">
                  {activeMobileSpec.label}
                </h3>
              </div>
              <span className="kb-count tabular-nums">{activeSystem.counts[activeMobileSpec.id]}</span>
            </header>
            {activeSystem.lanes[activeMobileSpec.id].length === 0 ? (
              <div className="kb-empty rounded-lg px-3 py-6 text-center text-xs text-muted-foreground">
                {activeMobileSpec.empty}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {activeSystem.lanes[activeMobileSpec.id].map((card) => (
                  <BoundaryCardView
                    key={card.id}
                    card={card}
                    mode="system"
                    onGateChoice={handleGateChoice}
                    onTriage={handleTriage}
                    onAdvance={handleAdvanceCard}
                    onZoomRoom={onZoomRoom}
                    onOpenToposRoom={onOpenToposRoom}
                    onOpenInFiles={onOpenInFiles}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      ) : (
        <div
          data-kb-grid="system"
          data-kb-cols={boardLayout.cols}
          style={desktopGridStyle}
          className="grid min-w-0 items-start"
        >
          {visibleDesktopLanes.map((lane) => {
            const cards = activeSystem.lanes[lane.id]
            return (
              <section
                key={lane.id}
                aria-label={lane.label}
                data-kb-lane-col={lane.id}
                className="kb-lane flex min-w-0 flex-col gap-2 rounded-xl p-2.5"
              >
                <header className="kb-lane-head flex items-center justify-between gap-2 px-0.5 pb-1.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={cn("kb-dot size-2 shrink-0 rounded-full", laneDotClass(lane.tone))} />
                    <h3 className="truncate text-xs font-semibold tracking-wide text-foreground uppercase">
                      {lane.label}
                    </h3>
                  </div>
                  <span className="kb-count shrink-0 tabular-nums">{cards.length}</span>
                </header>
                {cards.length === 0 ? (
                  <div className="kb-empty rounded-lg px-3 py-6 text-center text-xs text-muted-foreground">
                    {lane.empty}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {cards.map((card) => (
                      <BoundaryCardView
                        key={card.id}
                        card={card}
                        mode="system"
                        onGateChoice={handleGateChoice}
                        onTriage={handleTriage}
                        onAdvance={handleAdvanceCard}
                        onZoomRoom={onZoomRoom}
                        onOpenToposRoom={onOpenToposRoom}
                        onOpenInFiles={onOpenInFiles}
                      />
                    ))}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
