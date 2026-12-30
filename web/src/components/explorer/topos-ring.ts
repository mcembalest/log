// Where everything in Topos sits, decided once. Main is the core, organs ring it, folders fill the gaps outside them, and
// devices and accounts stand on the right. Organigram draws this from above; Timewire is the same picture pulled out
// through time, so a cut across its cable is an Organigram. Pure: no DOM, no React.
import { folderGaps, orderOrgans } from "@/lib/organigram-layout"
import type { ToposEntities, ToposSource, ToposThread } from "@/components/explorer/topos-types"

export interface ToposSeat {
  /** "main", "organ:<role>", "folder:<id>" or "other". */
  key: string
  ring: "core" | "organ" | "outer"
  title: string
  /** The thread this seat is, or the folder it stands for; null for "other". */
  id: number | null
  role?: string
  /** Steps around the ring, counterclockwise from the right; half steps are the gaps between organs. */
  slot: number
  /** Threads with messages that sit here, busiest first. An organ's own thread comes first. */
  threads: ToposThread[]
  total: number
  /** Folders gathered in "other" because every gap was taken. */
  folders: number
}

export interface ToposRing {
  /** Slots around the ring; `angleOf` turns one into an angle. */
  steps: number
  /** Organ roles in slot order. Mesh always has a seat, even before it has a thread. */
  organOrder: string[]
  /** Rex hangs off Workers, on the side of Log when the two are neighbours. */
  rexSlot: number
  seats: ToposSeat[]
  seatOf: Map<number, ToposSeat>
}

export const ringSteps = (organs: number): number => Math.max(3, organs)

/** Radians counterclockwise from the right, as seen from above. */
export const angleOf = (slot: number, steps: number): number => (2 * Math.PI * slot) / steps

export function rexSlotOf(organOrder: readonly string[]): number {
  const workers = Math.max(0, organOrder.indexOf("workers"))
  return workers + (organOrder[(workers + 1) % organOrder.length] === "log" ? 0.5 : -0.5)
}

export function seatThreads(topos: Pick<ToposEntities, "root" | "organs" | "organRoom" | "threads">, order: readonly string[] = []): ToposRing {
  const { root, organs, organRoom, threads } = topos
  const byId = new Map(threads.map((t) => [t.id, t]))
  const organOrder = orderOrgans([...organs.map((o) => o.role), "mesh"], order)
  const steps = ringSteps(organOrder.length)
  const rexSlot = rexSlotOf(organOrder)

  const seat = (key: string, ring: ToposSeat["ring"], title: string, id: number | null, slot: number): ToposSeat => ({ key, ring, title, id, slot, threads: [], total: 0, folders: 0 })
  const main = seat("main", "core", byId.get(root)?.title ?? "Main", root, 0)
  const organSeats = new Map<number, ToposSeat>()
  const seats = [main]
  organOrder.forEach((role, slot) => {
    const o = organs.find((x) => x.role === role)
    const s = { ...seat(`organ:${role}`, "organ", o?.label ?? "Mesh", o?.id ?? null, slot), role }
    seats.push(s)
    if (o) organSeats.set(o.id, s)
  })

  // A thread sits with the nearest organ above it, else in its top folder.
  const loose: ToposThread[] = []
  const folders = new Map<number, ToposSeat>()
  for (const t of threads) {
    if (!t.total) continue
    if (t.id === root) {
      main.threads.push(t)
      continue
    }
    let top: ToposThread = t
    let home: ToposSeat | undefined
    const seen = new Set<number>()
    for (let cur: ToposThread | undefined = t; cur && cur.id !== root && !seen.has(cur.id); cur = cur.home === null ? undefined : byId.get(cur.home)) {
      seen.add(cur.id)
      top = cur
      home = organSeats.get(cur.id)
      if (home) break
    }
    if (!home && !t.deleted && top.room && top.id !== organRoom) {
      home = folders.get(top.id)
      if (!home) folders.set(top.id, (home = seat(`folder:${top.id}`, "outer", top.title, top.id, 0)))
    }
    if (home) home.threads.push(t)
    else loose.push(t)
  }
  const sum = (s: ToposSeat) => s.threads.reduce((n, t) => n + t.total, 0)
  const ranked = [...folders.values()].map((s) => ({ ...s, total: sum(s) })).sort((a, b) => b.total - a.total || a.id! - b.id!)
  const open = folderGaps(organOrder.length, [rexSlot])
  const gaps = open.length ? open : [steps / 2]
  const crowded = ranked.length > gaps.length || loose.length > 0
  const own = ranked.slice(0, crowded ? gaps.length - 1 : gaps.length)
  own.forEach((s, i) => seats.push({ ...s, slot: gaps[i] }))
  if (crowded) {
    const rest = ranked.slice(own.length)
    seats.push({ ...seat("other", "outer", "Other", null, gaps[own.length]), threads: [...rest.flatMap((s) => s.threads), ...loose], folders: rest.length })
  }
  const seatOf = new Map<number, ToposSeat>()
  for (const s of seats) {
    s.total = sum(s)
    s.threads.sort((a, b) => Number(b.id === s.id) - Number(a.id === s.id) || b.total - a.total || a.id - b.id)
    for (const t of s.threads) seatOf.set(t.id, s)
  }
  return { steps, organOrder, rexSlot, seats, seatOf }
}

/** The devices and accounts every view shows, in one order. One that only wrote in the past keeps its messages, not a place. */
export const shownSources = (topos: Pick<ToposEntities, "sources">): ToposSource[] => topos.sources.filter((s) => s.status !== "past")

const HOUR = 3_600_000

/** Messages a source sent in each of the last `n` slices of `span` ms, oldest first. */
export function recentVolume(source: Pick<ToposSource, "hours">, now: number, span: number, n: number): number[] {
  const out = new Array<number>(n).fill(0)
  const start = now - span * n
  for (let i = 0; i < source.hours.length; i += 2) {
    const at = source.hours[i] * HOUR + HOUR / 2
    if (at < start) continue
    out[Math.min(n - 1, Math.floor((at - start) / span))] += source.hours[i + 1]
  }
  return out
}

/** "104 threads with messages, 15 of them deleted. 99 more have none." The same sentence in every view. */
export function threadTally(threads: readonly ToposThread[]): string {
  const used = threads.filter((t) => t.total > 0)
  const gone = used.filter((t) => t.deleted).length
  const quiet = threads.length - used.length
  return `${used.length} threads with messages${gone ? `, ${gone} of them deleted` : ""}.${quiet ? ` ${quiet} more have none.` : ""}`
}
