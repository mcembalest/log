// Lane definitions, optimistic local patch state, and tone helpers for TodosBoundaryBoard.
import type { BoundaryCard, BoundaryLaneId, RoomLaneId, SystemLaneId } from "@/lib/todos-boundary"

export type LaneSpec<L extends string> = {
  id: L
  label: string
  mobileLabel: string
  tone: "accent" | "blue" | "green" | "muted"
  empty: string
}

export const SYSTEM_LANES: readonly LaneSpec<SystemLaneId>[] = [
  {
    id: "your_move",
    label: "Your Move",
    mobileLabel: "Move",
    tone: "accent",
    empty: "No open decisions or personal tasks waiting on you.",
  },
  {
    id: "in_motion",
    label: "In Motion",
    mobileLabel: "Motion",
    tone: "blue",
    empty: "Nothing actively running right now.",
  },
  {
    id: "ready_for_review",
    label: "Ready for Review",
    mobileLabel: "Review",
    tone: "green",
    empty: "No fresh deliverables waiting for your review.",
  },
  {
    id: "interior",
    label: "Interior / Won't Do",
    mobileLabel: "Interior",
    tone: "muted",
    empty: "No internal epics or quiet items.",
  },
]

export const ROOM_LANES: readonly LaneSpec<RoomLaneId>[] = [
  {
    id: "shipped",
    label: "Shipped & Synced",
    mobileLabel: "Shipped",
    tone: "green",
    empty: "Nothing shipped yet in this folder.",
  },
  {
    id: "your_review",
    label: "Your Review",
    mobileLabel: "Review",
    tone: "accent",
    empty: "Nothing waiting on your review in this folder.",
  },
  {
    id: "queued",
    label: "Queued Options",
    mobileLabel: "Queued",
    tone: "blue",
    empty: "No queued options in this folder.",
  },
  {
    id: "pruned",
    label: "Pruned / Won't Do",
    mobileLabel: "Pruned",
    tone: "muted",
    empty: "Nothing pruned or won't-do.",
  },
]

export type OptimisticState = {
  hiddenIds: Set<string>
  laneMoves: Map<string, BoundaryLaneId>
  pinOverrides: Map<string, boolean>
}

export const emptyOptimistic = (): OptimisticState => ({
  hiddenIds: new Set(),
  laneMoves: new Map(),
  pinOverrides: new Map(),
})

export function applyOptimistic<L extends BoundaryLaneId>(
  lanes: Record<L, BoundaryCard[]>,
  laneIds: readonly L[],
  opt: OptimisticState,
  ownerFilter: number | null,
): Record<L, BoundaryCard[]> {
  const out = {} as Record<L, BoundaryCard[]>
  for (const id of laneIds) out[id] = []

  const laneSet = new Set<string>(laneIds)
  for (const laneId of laneIds) {
    for (const card of lanes[laneId]) {
      if (opt.hiddenIds.has(card.id)) continue
      if (ownerFilter != null && card.ownerId !== ownerFilter && card.roomId !== ownerFilter) continue
      const moved = opt.laneMoves.get(card.id)
      const dest: L = moved && laneSet.has(moved) ? (moved as L) : laneId
      const pinOverride = opt.pinOverrides.get(card.id)
      const nextCard: BoundaryCard = {
        ...card,
        lane: dest,
        ...(pinOverride !== undefined ? { priority: pinOverride } : {}),
      }
      out[dest].push(nextCard)
    }
  }
  return out
}

export function laneDotClass(tone: LaneSpec<string>["tone"]): string {
  switch (tone) {
    case "accent":
      return "kb-dot-accent"
    case "blue":
      return "kb-dot-blue"
    case "green":
      return "kb-dot-green"
    default:
      return "kb-dot-muted"
  }
}

