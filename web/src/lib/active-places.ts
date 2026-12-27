// Pure catalog path and active-place ranking helpers shared across Todos ⟲ Topos fast-jump surfaces.
import { ownerIdOf } from "./obligations"

export interface PlaceRoom {
  id: number
  title: string
  home?: number | null
  updatedAt?: number
}

export interface PlaceArtifact {
  id: number
  title: string
  home?: number | null
  updatedAt?: number
}

export interface PlaceTodo {
  status: string
  owner?: string | number | null
  someday?: boolean
}

export type PlaceKind = "room" | "artifact" | "main"

export interface ResolvedPlace {
  id: number
  label: string
  kind: PlaceKind
  roomId?: number
  roomLabel?: string
}

export interface RankedRoom {
  id: number
  title: string
  updatedAt: number
  openTodos: number
}

export interface RankedArtifact {
  id: number
  title: string
  roomTitle?: string
  updatedAt: number
  openTodos: number
}

const isArchiveTitle = (title: string): boolean => title.trim().toLowerCase() === "archive"

const findRoot = (rooms: readonly PlaceRoom[]): number | undefined =>
  rooms.find((r) => r.home == null)?.id

/** Compute the Miller-column selection trail from root down to `targetId` (room or artifact). */
export function trailToMember(
  targetId: number,
  list: readonly PlaceArtifact[],
  rooms: readonly PlaceRoom[],
  root?: number,
): number[] | null {
  const rootId = root ?? findRoot(rooms)
  if (!Number.isInteger(targetId) || targetId <= 0 || targetId === rootId) return []

  const roomById = new Map<number, PlaceRoom>()
  for (const r of rooms) roomById.set(r.id, r)
  const artById = new Map<number, PlaceArtifact>()
  for (const a of list) artById.set(a.id, a)

  if (!roomById.has(targetId) && !artById.has(targetId)) return null

  const trail: number[] = []
  const seen = new Set<number>()
  let cur: number | null | undefined = targetId
  while (cur != null && cur !== rootId) {
    if (seen.has(cur)) break
    seen.add(cur)
    trail.push(cur)
    const r = roomById.get(cur)
    if (r) {
      cur = r.home
      continue
    }
    const a = artById.get(cur)
    if (a) {
      cur = a.home
      continue
    }
    break
  }
  trail.reverse()
  return trail.length > 0 ? trail : null
}

/** Resolve any conversation id to its catalog kind, display label, and containing room. */
export function resolvePlace(
  id: number,
  list: readonly PlaceArtifact[],
  rooms: readonly PlaceRoom[],
  fallbackLabel?: string,
  rootId = 1,
): ResolvedPlace | undefined {
  if (id === rootId) return { id, label: "Main", kind: "main" }
  const roomById = new Map<number, PlaceRoom>()
  for (const r of rooms) roomById.set(r.id, r)

  const room = roomById.get(id)
  if (room) {
    return { id: room.id, label: room.title, kind: "room", roomId: room.id, roomLabel: room.title }
  }
  const art = list.find((a) => a.id === id)
  if (art) {
    const parent = art.home != null ? roomById.get(art.home) : undefined
    const nonRootParent = parent && parent.home != null ? parent : undefined
    return {
      id: art.id,
      label: art.title,
      kind: "artifact",
      roomId: nonRootParent?.id,
      roomLabel: nonRootParent?.title,
    }
  }
  if (fallbackLabel) return { id, label: fallbackLabel, kind: "artifact" }
  return undefined
}

/** Rank active non-Archive rooms and artifacts by open-todo ownership and recent activity. */
export function rankActivePlaces(
  todos: readonly PlaceTodo[],
  list: readonly PlaceArtifact[],
  rooms: readonly PlaceRoom[],
  opts?: { maxRooms?: number; maxArtifacts?: number; rootId?: number },
): { rooms: RankedRoom[]; artifacts: RankedArtifact[] } {
  const maxRooms = opts?.maxRooms ?? 4
  const maxArtifacts = opts?.maxArtifacts ?? 6
  const rootId = opts?.rootId ?? 1

  const roomById = new Map<number, PlaceRoom>()
  const archiveIds = new Set<number>()
  for (const r of rooms) {
    roomById.set(r.id, r)
    if (isArchiveTitle(r.title)) archiveIds.add(r.id)
  }

  const isArchived = (home: number | null | undefined): boolean => {
    const seen = new Set<number>()
    let cur: number | null | undefined = home
    while (cur != null) {
      if (archiveIds.has(cur)) return true
      if (seen.has(cur)) return false
      seen.add(cur)
      cur = roomById.get(cur)?.home
    }
    return false
  }

  const openTodosByOwner = new Map<number, number>()
  for (const t of todos) {
    if (t.status === "done" || t.someday) continue
    const oid = ownerIdOf(t.owner ?? undefined, rootId)
    openTodosByOwner.set(oid, (openTodosByOwner.get(oid) ?? 0) + 1)
  }

  // Roll up child artifact activity & open todos onto their parent room.
  const roomLatest = new Map<number, number>()
  const roomOpenTodos = new Map<number, number>()
  for (const r of rooms) {
    if (r.home == null || archiveIds.has(r.id) || isArchived(r.home)) continue
    roomLatest.set(r.id, r.updatedAt ?? 0)
    roomOpenTodos.set(r.id, openTodosByOwner.get(r.id) ?? 0)
  }

  const rankedArtifacts: RankedArtifact[] = []
  for (const a of list) {
    if (isArchived(a.home)) continue
    const open = openTodosByOwner.get(a.id) ?? 0
    const parent = a.home != null ? roomById.get(a.home) : undefined
    if (parent && parent.home != null && !archiveIds.has(parent.id) && !isArchived(parent.home)) {
      roomLatest.set(parent.id, Math.max(roomLatest.get(parent.id) ?? 0, a.updatedAt ?? 0))
      if (open > 0) roomOpenTodos.set(parent.id, (roomOpenTodos.get(parent.id) ?? 0) + open)
    }
    rankedArtifacts.push({
      id: a.id,
      title: a.title,
      roomTitle: parent && parent.home != null ? parent.title : undefined,
      updatedAt: a.updatedAt ?? 0,
      openTodos: open,
    })
  }

  const rankedRooms: RankedRoom[] = []
  for (const r of rooms) {
    if (r.home == null || archiveIds.has(r.id) || isArchived(r.home)) continue
    rankedRooms.push({
      id: r.id,
      title: r.title,
      updatedAt: roomLatest.get(r.id) ?? r.updatedAt ?? 0,
      openTodos: roomOpenTodos.get(r.id) ?? 0,
    })
  }

  rankedRooms.sort(
    (a, b) =>
      Number(b.openTodos > 0) - Number(a.openTodos > 0) ||
      b.updatedAt - a.updatedAt ||
      b.openTodos - a.openTodos ||
      a.title.localeCompare(b.title),
  )

  rankedArtifacts.sort(
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      b.openTodos - a.openTodos ||
      a.title.localeCompare(b.title),
  )

  return {
    rooms: rankedRooms.slice(0, maxRooms),
    artifacts: rankedArtifacts.slice(0, maxArtifacts),
  }
}
