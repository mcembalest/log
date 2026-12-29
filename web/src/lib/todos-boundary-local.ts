// Local fallback projection for #todos boundary snapshots when the server endpoint is unavailable.
import { projectTodoLane } from "../../../todos/boundary-lane.ts"
import { isActivePrObligation } from "../../../todos/pr-phase.ts"
import type { ResolvedPlace } from "./active-places.ts"
import { compactDur, type Live } from "./holdup.ts"
import { ownerIdOf } from "./obligations.ts"
import type { Todo } from "../components/TodoModal.tsx"
import { projectLocalGoals } from "./todos-goals.ts"
import {
  formatDueBadge,
  sanitizeCardSummary,
  sanitizeCardTitle,
  summarizeGoalCounts,
  type BoundaryCard,
  type BoundaryCardKind,
  type BoundaryGate,
  type BoundaryLaneId,
  type BoundaryMetric,
  type BoundaryMetricTone,
  type BoundaryPrRef,
  type BoundaryRoomOption,
  type CatalogArtifactLike,
  type CatalogRoomLike,
  type RoomBoundaryData,
  type RoomLaneId,
  type SystemBoundaryData,
  type SystemLaneId,
} from "./todos-boundary.ts"

const INTERNAL_EPIC_RE = /^(fix-log|ui-coherence|num-records|how-log-works|explorer-universe|threads-design|tidy-places|audit-listeners|workers-event-sweep|scoped-mcp|providers)/i

type PlaceResolver = (ownerId: number) => ResolvedPlace | undefined

function findRoomForOwner(
  ownerId: number,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
): { roomId?: number; roomTitle?: string; ownerTitle?: string; artifactId?: number } {
  const roomById = new Map<number, CatalogRoomLike>()
  for (const r of catalogRooms) roomById.set(r.id, r)

  const directRoom = roomById.get(ownerId)
  if (directRoom) {
    return { roomId: directRoom.id, roomTitle: directRoom.title, ownerTitle: directRoom.title }
  }

  const art = catalogList.find((a) => a.id === ownerId)
  if (art) {
    const parentRoom = art.room != null ? roomById.get(art.room) : undefined
    return {
      roomId: parentRoom?.id ?? art.room ?? undefined,
      roomTitle: parentRoom?.title,
      ownerTitle: art.title,
      artifactId: art.id,
    }
  }
  return {}
}

// Older servers may only include PRs on the live line. Use the same source for lane and badge.
function prsOf(t: Todo, line?: Live) {
  return t.prs?.length ? t.prs : line?.prs ?? []
}

function firstPrOf(t: Todo, line?: Live): BoundaryPrRef | undefined {
  const pr = prsOf(t, line)[0]
  if (!pr) return
  const { repo, number, url, state, checks } = pr
  return { repo, number, url, state, checks }
}

function buildMetricsForTodo(
  t: Todo,
  liveEntry: Live | undefined,
  roomTitle: string | undefined,
  now: number,
): BoundaryMetric[] {
  const metrics: BoundaryMetric[] = []
  if (roomTitle) metrics.push({ label: "Room", value: roomTitle, tone: "neutral" })

  const dueBadge = formatDueBadge(t.due, now)
  if (dueBadge) metrics.push(dueBadge)

  const first = prsOf(t, liveEntry)[0]
  if (first) {
    const prTone: BoundaryMetricTone =
      first.checks === "fail" ? "red" : first.state === "merged" ? "accent" : "blue"
    metrics.push({
      label: "PR",
      value: `#${first.number}${first.checks === "fail" ? " CI fail" : first.state === "merged" ? " merged" : ""}`,
      tone: prTone,
    })
  }

  if (liveEntry?.live) {
    metrics.push({ label: "Worker", value: "Running", tone: "accent" })
  }

  if (t.error) {
    metrics.push({ label: "Status", value: "Needs retry", tone: "red" })
  }

  const ts = t.gateAt ?? t.done ?? t.touched
  if (ts && now - ts > 60_000) {
    metrics.push({ label: "Age", value: compactDur(now - ts), tone: "neutral" })
  }

  return metrics.slice(0, 4)
}

function todoToCard(
  t: Todo,
  lane: BoundaryLaneId,
  kind: BoundaryCardKind,
  live: Record<string, Live>,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
  now: number,
  rootId: number,
  ownerPlace?: PlaceResolver,
): BoundaryCard {
  const oid = ownerIdOf(t.owner, rootId)
  const resolved = ownerPlace?.(oid)
  const meta = findRoomForOwner(oid, catalogList, catalogRooms)
  const roomId = oid !== rootId ? (meta.roomId ?? (resolved?.kind === "room" ? resolved.id : undefined)) : undefined
  const safeRoomId = roomId != null && roomId !== rootId ? roomId : undefined
  const roomTitle = safeRoomId != null ? (meta.roomTitle ?? resolved?.roomLabel ?? (resolved?.kind === "room" ? resolved.label : undefined)) : undefined
  const ownerTitle = resolved?.label ?? meta.ownerTitle ?? (oid === rootId ? "Main" : undefined)
  const liveEntry = live[t.id]

  const hasOpenGate = Boolean(t.gate && t.status !== "done")
  const gate: BoundaryGate | undefined = hasOpenGate
    ? {
        question: t.gate!,
        choices: t.choices && t.choices.length > 0 ? t.choices : ["Approve", "Not now"],
        detail: t.detail,
        gateAt: t.gateAt,
        pending: t.pending,
        retry: t.retry,
        costGate: t.costGate,
        parked: t.parked,
      }
    : undefined

  const firstPr = firstPrOf(t, liveEntry)
  const rawSummary =
    gate?.question ??
    (t.status === "done" ? t.outcome : undefined) ??
    liveEntry?.why ??
    t.next ??
    t.outcome

  const detailParts: string[] = []
  if (t.detail?.trim()) detailParts.push(t.detail.trim())
  if (t.next && rawSummary !== t.next) detailParts.push(t.next)
  if (t.outcome && rawSummary !== t.outcome) detailParts.push(`Outcome: ${t.outcome}`)
  if (t.error?.why) detailParts.push(`Last error: ${t.error.why}`)
  if (t.waits) detailParts.push("Waiting on prerequisite")

  const metrics = buildMetricsForTodo(t, liveEntry, roomTitle, now)
  if (t.parked) metrics.push({ label: "", value: "Parked", tone: "neutral" })

  return {
    id: t.id,
    todoId: t.id,
    roomId: safeRoomId,
    roomTitle,
    ownerId: oid !== rootId ? oid : undefined,
    ownerTitle,
    kind,
    lane,
    title: sanitizeCardTitle(t.text),
    summary: sanitizeCardSummary(rawSummary),
    details: detailParts.length > 0 ? detailParts.join("\n\n") : undefined,
    metrics: metrics.slice(0, 4),
    at: t.gateAt ?? t.done ?? t.touched ?? t.created,
    due: t.due,
    priority: t.priority,
    quiet: t.someday,
    done: t.status === "done",
    inMotion: Boolean(liveEntry?.live),
    gate,
    artifactId: meta.artifactId ?? (resolved?.kind === "artifact" ? resolved.id : undefined),
    pr: firstPr,
    zoomable: safeRoomId != null,
  }
}

function sortCards(cards: BoundaryCard[]): BoundaryCard[] {
  return [...cards].sort((a, b) => {
    if (Boolean(a.priority) !== Boolean(b.priority)) return a.priority ? -1 : 1
    if (Boolean(a.gate && !a.gate.pending) !== Boolean(b.gate && !b.gate.pending)) {
      return a.gate && !a.gate.pending ? -1 : 1
    }
    return (b.at ?? 0) - (a.at ?? 0)
  })
}

function localCardKind(lane: SystemLaneId, t: Todo, line: Live | undefined, activePr: boolean): BoundaryCardKind {
  switch (lane) {
    case "your_move": return t.gate ? "gate" : "personal"
    case "ready_for_review": return "deliverable"
    case "in_motion": return line?.live ? "worker" : activePr ? "pr" : "turn"
    case "interior": return INTERNAL_EPIC_RE.test(t.id) ? "epic" : "someday"
  }
}

export function projectLocalSystemBoundary(
  todos: readonly Todo[],
  live: Record<string, Live>,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
  now = Date.now(),
  rootId = 1,
  ownerPlace?: PlaceResolver,
): SystemBoundaryData {
  const lanes: Record<SystemLaneId, BoundaryCard[]> = {
    your_move: [],
    in_motion: [],
    ready_for_review: [],
    interior: [],
  }

  const completed = new Set<string>()
  for (const t of todos) if (t.status === "done") completed.add(t.id)
  for (const t of todos) {
    const line = live[t.id]
    const prs = prsOf(t, line)
    const lane = projectTodoLane(t, {
      now, line, prs,
      hasOpenParent: Boolean(t.parent && !completed.has(t.parent)),
    })
    if (!lane) continue
    const kind = localCardKind(lane, t, line, lane === "in_motion" && prs.some(isActivePrObligation))
    const card = todoToCard(t, lane, kind, live, catalogList, catalogRooms, now, rootId, ownerPlace)
    if (t.disposition === "wont_do") card.wontDo = true
    lanes[lane].push(card)
  }

  lanes.your_move = sortCards(lanes.your_move)
  lanes.in_motion = sortCards(lanes.in_motion)
  lanes.ready_for_review = sortCards(lanes.ready_for_review)
  lanes.interior = sortCards(lanes.interior)

  const rooms: BoundaryRoomOption[] = [...catalogRooms]
    .filter((r) => r.id !== rootId && r.title && r.title.trim())
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((r) => ({ id: r.id, title: r.title, activeCount: 0 }))

  const goals = projectLocalGoals(
    [...lanes.your_move, ...lanes.in_motion, ...lanes.ready_for_review, ...lanes.interior],
    rooms,
    now,
  )

  return {
    source: "local",
    generatedAt: now,
    lanes,
    counts: {
      your_move: lanes.your_move.length,
      in_motion: lanes.in_motion.length,
      ready_for_review: lanes.ready_for_review.length,
      interior: lanes.interior.length,
    },
    goals,
    goalCounts: summarizeGoalCounts(goals, lanes),
    rooms,
    roomSummaries: {},
  }
}

function roomMemberIds(
  roomId: number,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
): Set<number> {
  const roomIds = new Set<number>([roomId])
  let grew = true
  while (grew) {
    grew = false
    for (const r of catalogRooms) {
      if (r.room != null && roomIds.has(r.room) && !roomIds.has(r.id)) {
        roomIds.add(r.id)
        grew = true
      }
    }
  }
  const members = new Set<number>(roomIds)
  for (const a of catalogList) {
    if (a.room != null && roomIds.has(a.room)) members.add(a.id)
  }
  return members
}

export function projectLocalRoomBoundary(
  roomId: number,
  todos: readonly Todo[],
  live: Record<string, Live>,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
  now = Date.now(),
  rootId = 1,
  ownerPlace?: PlaceResolver,
): RoomBoundaryData {
  const room = catalogRooms.find((r) => r.id === roomId)
  const members = roomMemberIds(roomId, catalogList, catalogRooms)
  const roomTodos = todos.filter((t) => members.has(ownerIdOf(t.owner, rootId)))

  const lanes: Record<RoomLaneId, BoundaryCard[]> = {
    shipped: [],
    your_review: [],
    queued: [],
    pruned: [],
  }

  for (const t of roomTodos) {
    if (t.status === "done") {
      lanes.shipped.push(todoToCard(t, "shipped", "shipped", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }
    if ((t.gate && !t.parked) || t.outcome) {
      lanes.your_review.push(
        todoToCard(t, "your_review", t.gate ? "gate" : "deliverable", live, catalogList, catalogRooms, now, rootId, ownerPlace),
      )
      continue
    }
    if (t.someday) {
      lanes.pruned.push(todoToCard(t, "pruned", "someday", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }
    lanes.queued.push(todoToCard(t, "queued", "queued", live, catalogList, catalogRooms, now, rootId, ownerPlace))
  }

  if (lanes.shipped.length === 0) {
    const roomArts = catalogList.filter((a) => a.room === roomId && a.title).slice(0, 6)
    for (const art of roomArts) {
      lanes.shipped.push({
        id: `artifact:${art.id}`,
        roomId,
        roomTitle: room?.title,
        ownerId: art.id,
        ownerTitle: art.title,
        artifactId: art.id,
        kind: "shipped",
        lane: "shipped",
        title: sanitizeCardTitle(art.title),
        summary: art.type ? `File (${art.type})` : "Log file",
        metrics: art.type ? [{ label: "Type", value: art.type, tone: "neutral" }] : undefined,
        zoomable: false,
      })
    }
  }

  lanes.shipped = sortCards(lanes.shipped).slice(0, 20)
  lanes.your_review = sortCards(lanes.your_review)
  lanes.queued = sortCards(lanes.queued)
  lanes.pruned = sortCards(lanes.pruned)

  const memberCount = catalogList.filter((a) => a.room === roomId).length

  return {
    source: "local",
    generatedAt: now,
    room: {
      id: roomId,
      title: room?.title ?? `Folder ${roomId}`,
      ancestors: [],
      memberCount,
      toposHash: `#topos/room/${roomId}`,
    },
    lanes,
    counts: {
      shipped: lanes.shipped.length,
      your_review: lanes.your_review.length,
      queued: lanes.queued.length,
      pruned: lanes.pruned.length,
    },
  }
}

