// Local fallback projection for #todos boundary snapshots when the server endpoint is unavailable.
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

const RECENT_REVIEW_WINDOW_MS = 48 * 3_600_000
const ACTIVE_MOTION_WINDOW_MS = 6 * 3_600_000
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

function rawPrsOf(t: Todo, liveEntry: Live | undefined): BoundaryPrRef[] {
  const out: BoundaryPrRef[] = []
  if (t.prs && t.prs.length > 0) {
    for (const p of t.prs) {
      out.push({ repo: p.repo, number: p.number, url: p.url, state: p.state, checks: p.checks })
    }
    return out
  }
  if (liveEntry?.prs && liveEntry.prs.length > 0) {
    for (const p of liveEntry.prs) {
      out.push({
        repo: p.repo,
        number: p.number,
        url: p.url,
        state: p.state,
        checks: p.checks,
      })
    }
  }
  return out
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

  const prs = rawPrsOf(t, liveEntry)
  if (prs.length > 0) {
    const first = prs[0]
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

  const prs = rawPrsOf(t, liveEntry)
  const firstPr = prs[0]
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

  for (const t of todos) {
    const liveEntry = live[t.id]
    const hasOpenPr =
      Boolean(t.prs?.some((p) => p.state === "open" || p.state === "draft" || p.deployGate?.status === "pending")) ||
      Boolean(liveEntry?.prs?.some((p) => p.active || p.deployGate?.status === "pending" || p.state === "open" || p.state === "draft"))

    if (t.status === "done") {
      const doneAt = t.done ?? t.touched ?? 0
      if (doneAt > 0 && now - doneAt <= RECENT_REVIEW_WINDOW_MS && (t.outcome || t.text)) {
        lanes.ready_for_review.push(
          todoToCard(t, "ready_for_review", "deliverable", live, catalogList, catalogRooms, now, rootId, ownerPlace),
        )
      }
      continue
    }

    if (t.gate && !t.pending) {
      lanes.your_move.push(todoToCard(t, "your_move", "gate", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }
    if (t.who === "max" && !t.someday) {
      lanes.your_move.push(todoToCard(t, "your_move", "personal", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }

    const isInternalEpic = INTERNAL_EPIC_RE.test(t.id)
    const isLiveNow = Boolean(liveEntry?.live || t.pending || hasOpenPr)
    if (t.someday && !t.priority && !isLiveNow) {
      lanes.interior.push(todoToCard(t, "interior", "someday", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }
    if (isInternalEpic && !isLiveNow && !t.priority) {
      lanes.interior.push(todoToCard(t, "interior", "epic", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }

    if (t.outcome && !isLiveNow && !isInternalEpic) {
      lanes.ready_for_review.push(
        todoToCard(t, "ready_for_review", "deliverable", live, catalogList, catalogRooms, now, rootId, ownerPlace),
      )
      continue
    }

    const recentTouch = (t.touched ?? 0) > 0 && now - (t.touched ?? 0) <= ACTIVE_MOTION_WINDOW_MS
    if (isLiveNow || t.priority || (t.status === "active" && recentTouch)) {
      const kind: BoundaryCardKind = liveEntry?.live ? "worker" : hasOpenPr ? "pr" : "turn"
      lanes.in_motion.push(todoToCard(t, "in_motion", kind, live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }

    lanes.interior.push(todoToCard(t, "interior", isInternalEpic ? "epic" : "someday", live, catalogList, catalogRooms, now, rootId, ownerPlace))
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
        summary: art.type ? `Artifact (${art.type})` : "Room artifact",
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
      title: room?.title ?? `Room ${roomId}`,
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

