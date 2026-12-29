// Desktop algebraic-IR Kanban lane grid with Declarative Dragging (D2: d.closest().withFloating().whenFar()).
// Shared by both System Boundary and Fractal Room Kanban views so lane rendering and drag semantics live once.
import { type CSSProperties, useCallback, useRef } from "react"
import { BoundaryCardView } from "@/components/todos/BoundaryCardView"
import { laneDotClass, type LaneSpec } from "@/components/todos/boundary-board-lanes"
import {
  buildKanbanDragSpec,
  type KanbanDropState,
  type KanbanLaneId,
  type LaneAnchorMap,
} from "@/components/todos/kanban-drag"
import type { Rect } from "@/lib/declarative-drag"
import { useDeclarativeDrag } from "@/lib/use-declarative-drag"
import type {
  AdvanceAck,
  BoundaryAck,
  BoundaryCard,
  TriageAction,
} from "@/lib/todos-boundary"
import { cn } from "@/lib/utils"

export type KanbanLaneColumn<Id extends KanbanLaneId = KanbanLaneId> = {
  readonly id: Id
  readonly label: string
  readonly empty: string
  readonly tone: LaneSpec<Id>["tone"]
  readonly cards: readonly BoundaryCard[]
}

type DragMeta = {
  readonly card: BoundaryCard
  readonly originRect: Rect
}

const INTERACTIVE_SELECTOR = "a, input, textarea, select, [data-no-drag], button:not([data-kb-card-toggle])"

export function MobileKanbanView<Id extends KanbanLaneId>({
  mode,
  ariaLabel,
  lanes,
  selectedId,
  onSelect,
  onInspect,
  onGateChoice,
  onTriage,
  onAdvance,
  onZoomRoom,
  onOpenToposRoom,
  onOpenInFiles,
}: {
  mode: "system" | "room"
  ariaLabel: string
  lanes: readonly (KanbanLaneColumn<Id> & { readonly mobileLabel: string })[]
  selectedId: Id
  onSelect: (id: Id) => void
  onInspect?: (card: BoundaryCard) => void
  onGateChoice: (card: BoundaryCard, choice: string) => Promise<BoundaryAck>
  onTriage: (card: BoundaryCard, action: TriageAction) => Promise<boolean>
  onAdvance?: (card: BoundaryCard) => Promise<AdvanceAck>
  onZoomRoom?: (roomId: number) => void
  onOpenToposRoom?: (roomId: number) => void
  onOpenInFiles?: (targetId?: number) => void
}) {
  const active = lanes.find((l) => l.id === selectedId) ?? lanes[0]
  return (
    <div className="flex flex-col gap-2.5">
      <div
        role="tablist"
        aria-label={ariaLabel}
        data-kb-mobile-tabs={mode}
        className={cn(
          "kb-mobile-tabs grid w-full gap-1 rounded-xl p-1",
          lanes.length === 4 ? "grid-cols-4" : "grid-cols-3",
        )}
      >
        {lanes.map((lane) => {
          const selected = lane.id === active.id
          return (
            <button
              key={lane.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-kb-mobile-tab={lane.id}
              onClick={() => onSelect(lane.id)}
              className={cn(
                "kb-mobile-tab flex min-w-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-[11px] font-medium transition-colors",
                selected && "kb-mobile-tab-on",
              )}
            >
              <span className="truncate">{lane.mobileLabel}</span>
              <span className="kb-count shrink-0 tabular-nums">{lane.cards.length}</span>
            </button>
          )
        })}
      </div>

      <section
        aria-label={active.label}
        data-kb-lane-col={active.id}
        className="kb-lane flex min-w-0 flex-col gap-2.5 rounded-2xl p-3"
      >
        <header className="kb-lane-head flex items-center justify-between gap-2 px-1 pb-2">
          <div className="flex items-center gap-2">
            <span className={cn("kb-dot size-2 rounded-full", laneDotClass(active.tone))} />
            <h3 className="text-[12.5px] font-semibold tracking-tight text-foreground/90">
              {active.label}
            </h3>
          </div>
          <span className="kb-count tabular-nums">{active.cards.length}</span>
        </header>
        {active.cards.length === 0 ? (
          <div className="kb-empty rounded-xl px-3 py-8 text-center text-xs text-muted-foreground">
            {active.empty}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {active.cards.map((card) => (
              <BoundaryCardView
                key={card.id}
                card={card}
                mode={mode}
                onInspect={onInspect}
                onGateChoice={onGateChoice}
                onTriage={onTriage}
                onAdvance={onAdvance}
                onZoomRoom={onZoomRoom}
                onOpenToposRoom={onOpenToposRoom}
                onOpenInFiles={onOpenInFiles}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

export function KanbanLaneGrid<Id extends KanbanLaneId>({
  mode,
  cols,
  gridStyle,
  lanes,
  onInspect,
  onGateChoice,
  onTriage,
  onAdvance,
  onZoomRoom,
  onOpenToposRoom,
  onOpenInFiles,
}: {
  mode: "system" | "room"
  cols: number
  gridStyle: CSSProperties
  lanes: readonly KanbanLaneColumn<Id>[]
  onInspect?: (card: BoundaryCard) => void
  onGateChoice: (card: BoundaryCard, choice: string) => Promise<BoundaryAck>
  onTriage: (card: BoundaryCard, action: TriageAction) => Promise<boolean>
  onAdvance?: (card: BoundaryCard) => Promise<AdvanceAck>
  onZoomRoom?: (roomId: number) => void
  onOpenToposRoom?: (roomId: number) => void
  onOpenInFiles?: (targetId?: number) => void
}) {
  const laneRefs = useRef<Record<string, HTMLElement | null>>({})
  const suppressClickUntilRef = useRef<number>(0)
  const drag = useDeclarativeDrag<KanbanDropState, DragMeta>()

  const measureLaneRects = useCallback((): LaneAnchorMap => {
    const out: Record<string, Rect> = {}
    for (const lane of lanes) {
      const el = laneRefs.current[lane.id]
      if (!el) continue
      const r = el.getBoundingClientRect()
      out[lane.id] = { x: r.left, y: r.top, width: r.width, height: Math.max(r.height, 140) }
    }
    return out
  }, [lanes])

  const handleCardPointerDown = useCallback(
    (card: BoundaryCard, e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      const target = e.target as HTMLElement | null
      if (target?.closest(INTERACTIVE_SELECTOR)) return

      const laneRects = measureLaneRects()
      const spec = buildKanbanDragSpec({
        card,
        mode,
        visibleLanes: lanes.map((l) => ({ id: l.id, label: l.label })),
        laneRects,
        farGapPx: 120,
      })
      if (!spec) return

      const cardRect = e.currentTarget.getBoundingClientRect()
      const originRect: Rect = {
        x: cardRect.left,
        y: cardRect.top,
        width: cardRect.width,
        height: cardRect.height,
      }
      drag.startDrag({
        event: e,
        meta: { card, originRect },
        originAnchor: { x: originRect.x, y: originRect.y },
        spec,
        thresholdPx: 6,
        onCommit: (dropState) => {
          suppressClickUntilRef.current = Date.now() + 250
          if (dropState.action) {
            void onTriage(card, dropState.action)
          }
        },
        onCancel: () => {
          suppressClickUntilRef.current = Date.now() + 250
        },
      })
    },
    [lanes, measureLaneRects, mode, drag, onTriage],
  )

  const activeSession = drag.session
  const draggingCard = activeSession?.meta.card ?? null
  const previewDrop = activeSession?.frame.dropState ?? null
  const floatingOffset = activeSession?.frame.floatingOffset ?? null
  const isFar = activeSession?.frame.isFar ?? false

  return (
    <>
      <div
        data-kb-grid={mode}
        data-kb-cols={cols}
        data-d2-dragging={draggingCard ? draggingCard.id : undefined}
        style={gridStyle}
        className="grid min-w-0 items-start"
      >
        {lanes.map((lane) => {
          const isDropTarget =
            draggingCard !== null &&
            !isFar &&
            previewDrop?.targetLane === lane.id &&
            previewDrop.action !== null
          const isOriginLane = draggingCard?.lane === lane.id

          return (
            <section
              key={lane.id}
              ref={(el) => {
                laneRefs.current[lane.id] = el
              }}
              aria-label={lane.label}
              data-kb-lane-col={lane.id}
              data-d2-drop-active={isDropTarget || undefined}
              className={cn(
                "kb-lane flex min-w-0 flex-col gap-2.5 rounded-2xl p-3 transition-[box-shadow,border-color,background-color] duration-150",
                isDropTarget && "ring-2 ring-brand/70 bg-brand/[0.04]",
              )}
            >
              <header className="kb-lane-head flex items-center justify-between gap-2 px-1 pb-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className={cn("kb-dot size-2 shrink-0 rounded-full", laneDotClass(lane.tone))} />
                  <h3 className="truncate text-[12.5px] font-semibold tracking-tight text-foreground/90">
                    {lane.label}
                  </h3>
                </div>
                <span className="kb-count shrink-0 tabular-nums">{lane.cards.length}</span>
              </header>

              {/* Speculative preview ghost card rendered inside the nearest target lane while dragging */}
              {isDropTarget && draggingCard && previewDrop && (
                <div
                  data-d2-speculative-preview={lane.id}
                  className="flex flex-col gap-1 rounded-lg border border-dashed border-brand bg-brand/10 px-2.5 py-2 text-xs transition-all duration-150"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">{draggingCard.title}</span>
                    <span className="shrink-0 rounded bg-brand/20 px-1.5 py-0.5 font-mono text-[10px] font-medium text-foreground">
                      {previewDrop.actionLabel}
                    </span>
                  </div>
                </div>
              )}

              {lane.cards.length === 0 && !isDropTarget ? (
                <div className="kb-empty rounded-lg px-3 py-6 text-center text-xs text-muted-foreground">
                  {lane.empty}
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {lane.cards.map((card) => {
                    const isDragged = draggingCard?.id === card.id
                    return (
                      <div
                        key={card.id}
                        data-d2-draggable-card={card.id}
                        onPointerDown={(e) => handleCardPointerDown(card, e)}
                        onClickCapture={(e) => {
                          if (Date.now() < suppressClickUntilRef.current) {
                            e.preventDefault()
                            e.stopPropagation()
                          }
                        }}
                        className={cn(
                          "cursor-grab select-none active:cursor-grabbing",
                          isDragged && "opacity-35 ring-1 ring-dashed ring-border rounded-lg",
                          isOriginLane && isDragged && "transition-opacity duration-150",
                        )}
                      >
                        <BoundaryCardView
                          card={card}
                          mode={mode}
                          onInspect={onInspect}
                          onGateChoice={onGateChoice}
                          onTriage={onTriage}
                          onAdvance={onAdvance}
                          onZoomRoom={onZoomRoom}
                          onOpenToposRoom={onOpenToposRoom}
                          onOpenInFiles={onOpenInFiles}
                        />
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}
      </div>

      {/* Floating dragged card (.withFloating()) tracking pointer directly while lanes preview drop state */}
      {activeSession && floatingOffset && (
        <div
          data-d2-floating-card={activeSession.meta.card.id}
          style={{
            position: "fixed",
            left: activeSession.meta.originRect.x,
            top: activeSession.meta.originRect.y,
            width: activeSession.meta.originRect.width,
            transform: `translate3d(${floatingOffset.x.toFixed(1)}px, ${floatingOffset.y.toFixed(1)}px, 0) scale(1.015)`,
            zIndex: 60,
            pointerEvents: "none",
          }}
          className="rounded-xl border border-brand/70 bg-background/95 p-2.5 shadow-xl backdrop-blur-xs"
        >
          <div className="flex items-start justify-between gap-2">
            <span className="line-clamp-2 text-xs font-medium text-foreground">
              {activeSession.meta.card.title}
            </span>
            <span
              className={cn(
                "shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]",
                isFar
                  ? "bg-muted text-muted-foreground"
                  : activeSession.frame.dropState.action
                    ? "bg-brand text-background font-medium"
                    : "bg-muted text-foreground",
              )}
            >
              {isFar ? "Release to cancel" : activeSession.frame.dropState.actionLabel}
            </span>
          </div>
        </div>
      )}
    </>
  )
}
