// Declarative Dragging (D2) semantic state generator for #todos Fractal Kanban cards.
// Instead of hand-coding drop hitboxes or drag state machines, each card declares its reachable
// future lane states + canonical triage actions. Lane DOM rects anchor speculative targets for
// `d.closest(candidates).withFloating().whenFar(origin, { gap })`.
import { d, type DragSpec, type Rect, type SpeculativeCandidate } from "../../lib/declarative-drag.ts"
import type {
  BoundaryCard,
  RoomLaneId,
  ServerCardAction,
  SystemLaneId,
  TriageAction,
} from "../../lib/todos-boundary.ts"

export type KanbanLaneId = SystemLaneId | RoomLaneId

export type KanbanDropState = {
  readonly cardId: string
  readonly targetLane: KanbanLaneId
  readonly action: TriageAction | null
  readonly actionLabel: string
}

export type LaneAnchorMap = Readonly<Record<string, Rect>>

const canDo = (card: BoundaryCard, action: ServerCardAction): boolean =>
  !card.allowedActions || card.allowedActions.includes(action)

/**
 * Pure semantic transition resolver: maps dragging `card` onto `targetLane` to the canonical
 * boundary `TriageAction` (or `null` when dropping back in origin or when disallowed).
 */
export function resolveLaneTransition(
  card: BoundaryCard,
  mode: "system" | "room",
  targetLane: KanbanLaneId,
): { action: TriageAction | null; label: string } | null {
  if (targetLane === card.lane) {
    return { action: null, label: "Keep here" }
  }

  if (mode === "system") {
    switch (targetLane) {
      case "your_move":
        if (card.lane === "interior" && canDo(card, "reopen")) {
          return { action: "restore", label: "Restore to Your Move" }
        }
        if (!card.priority && canDo(card, "pin")) {
          return { action: "pin", label: "Pin to Your Move" }
        }
        return null
      case "in_motion":
        if (canDo(card, "start")) {
          return { action: "start", label: "Start and dispatch" }
        }
        return null
      case "ready_for_review":
        if (canDo(card, "done")) {
          return { action: "done", label: "Mark done" }
        }
        return null
      case "interior":
        if (canDo(card, "quiet")) {
          return { action: "quiet", label: "Park in Interior" }
        }
        if (canDo(card, "wont_do")) {
          return { action: "wont_do", label: "Won't do" }
        }
        return null
      default:
        return null
    }
  }

  // Room fractal Kanban mode
  switch (targetLane) {
    case "shipped":
      if (canDo(card, "done")) {
        return { action: "done", label: "Mark shipped" }
      }
      return null
    case "your_review":
      if (!card.priority && canDo(card, "pin")) {
        return { action: "pin", label: "Flag for review" }
      }
      return null
    case "queued":
      if ((card.lane === "pruned" || card.lane === "shipped") && canDo(card, "reopen")) {
        return { action: "restore", label: "Return to Queued" }
      }
      return null
    case "pruned":
      if (canDo(card, "wont_do")) {
        return { action: "wont_do", label: "Prune item" }
      }
      if (canDo(card, "quiet")) {
        return { action: "quiet", label: "Park item" }
      }
      return null
    default:
      return null
  }
}

/**
 * Builds the D2 `DragSpec` for a Kanban card from measured lane bounding rects:
 * `d.closest(reachableLaneTargets, { stickyPx: 14 }).withFloating().whenFar(origin, { gap: 120 })`.
 */
export function buildKanbanDragSpec(opts: {
  card: BoundaryCard
  mode: "system" | "room"
  visibleLanes: readonly { id: KanbanLaneId; label: string }[]
  laneRects: LaneAnchorMap
  farGapPx?: number
}): DragSpec<KanbanDropState> | null {
  const { card, mode, visibleLanes, laneRects } = opts
  const candidates: SpeculativeCandidate<KanbanDropState>[] = []
  let originState: KanbanDropState = {
    cardId: card.id,
    targetLane: card.lane as KanbanLaneId,
    action: null,
    actionLabel: "Keep here",
  }

  for (const lane of visibleLanes) {
    const rect = laneRects[lane.id]
    if (!rect || rect.width <= 0 || rect.height <= 0) continue
    const transition = resolveLaneTransition(card, mode, lane.id)
    if (!transition) continue
    const state: KanbanDropState = {
      cardId: card.id,
      targetLane: lane.id,
      action: transition.action,
      actionLabel: transition.label,
    }
    if (lane.id === card.lane) originState = state
    candidates.push(
      d.dropTarget({
        id: lane.id,
        state,
        rect,
        label: lane.label,
        actionLabel: transition.label,
      }),
    )
  }

  // Only make the card draggable if at least one non-origin transition is reachable
  if (!candidates.some((c) => c.state.action !== null)) return null

  return d
    .closest(candidates, { stickyPx: 14, initialId: card.lane })
    .withFloating()
    .whenFar(
      d.fixed(originState, { id: "cancel", label: "Release to cancel" }),
      { gap: opts.farGapPx ?? 120 },
    )
    .withBranchTransition(140)
    .withDropTransition(180)
}
