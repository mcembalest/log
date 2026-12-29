// What the threads are doing, as plain functions over GET /api/explorer/threads: the Topos thread ledger, the node
// inspector's week and Todos' "Where to resume" all read these, so the three never count differently.
import type { ExplorerData, ExplorerEdge, ExplorerThread, ShareInfo } from "@/components/explorer/types"

export type LedgerSort = "turns" | "spend" | "said" | "todos" | "recent"

export const spendOf = (t: ExplorerThread): number => (t.usd || 0) + (t.jobs.usd || 0)
export const threadName = (t: ExplorerThread): string => (t.home == null ? "Main" : t.title)
const isActive = (t: ExplorerThread) => t.turns > 0 || t.said > 0 || t.jobs.n > 0 || spendOf(t) > 0 || t.todos.length > 0

/** The folders above a thread, outermost first, without Main or the thread itself. */
export function crumbOf(t: ExplorerThread, byId: ReadonlyMap<number, ExplorerThread>): string {
  const names: string[] = []
  const seen = new Set([t.id])
  let cur = t.home == null ? undefined : byId.get(t.home)
  while (cur && cur.home != null && !seen.has(cur.id)) {
    seen.add(cur.id)
    names.unshift(cur.title)
    cur = byId.get(cur.home)
  }
  return names.join(" › ")
}

const matches = (t: ExplorerThread, crumb: string, q: string) =>
  [threadName(t), crumb, t.path ?? "", ...t.knows, ...(t.waits ?? []), ...t.todos.map((x) => `${x.id} ${x.text}`)].some((s) =>
    s.toLowerCase().includes(q),
  )

export type LedgerRow = { thread: ExplorerThread; crumb: string }

/** Threads with any activity, sorted; a query searches every thread, quiet ones included. */
export function ledgerRows(data: ExplorerData, sort: LedgerSort, query = ""): LedgerRow[] {
  const byId = new Map(data.threads.map((t) => [t.id, t]))
  const q = query.trim().toLowerCase()
  const key: Record<LedgerSort, (t: ExplorerThread) => number> = {
    turns: (t) => t.turns,
    spend: spendOf,
    said: (t) => t.said,
    todos: (t) => t.todos.length,
    recent: (t) => t.lastAt ?? 0,
  }
  return data.threads
    .map((thread) => ({ thread, crumb: crumbOf(thread, byId) }))
    .filter(({ thread, crumb }) => (q ? matches(thread, crumb, q) : isActive(thread)))
    .sort((a, b) => key[sort](b.thread) - key[sort](a.thread) || b.thread.turns - a.thread.turns || a.thread.id - b.thread.id)
}

export type Partner = { id: number; sent: number; received: number }

/** Who a thread exchanged messages with, busiest first. */
export function partnersOf(edges: readonly ExplorerEdge[], id: number): Partner[] {
  const out = new Map<number, Partner>()
  for (const e of edges) {
    if (e.from === e.to || (e.from !== id && e.to !== id)) continue
    const other = e.from === id ? e.to : e.from
    const p = out.get(other) ?? { id: other, sent: 0, received: 0 }
    if (e.from === id) p.sent += e.n
    else p.received += e.n
    out.set(other, p)
  }
  return [...out.values()].sort((a, b) => b.sent + b.received - (a.sent + a.received) || a.id - b.id)
}

export type MessageGrid = { ids: number[]; count: (from: number, to: number) => number; max: number; shown: number; total: number }

/** The busiest threads as a sender × receiver grid, ordered so threads that talk to each other sit together. */
export function messageGrid(edges: readonly ExplorerEdge[], limit = 14): MessageGrid {
  const real = edges.filter((e) => e.from !== e.to && e.n > 0)
  const volume = new Map<number, number>()
  const cell = new Map<string, number>()
  for (const e of real) {
    volume.set(e.from, (volume.get(e.from) ?? 0) + e.n)
    volume.set(e.to, (volume.get(e.to) ?? 0) + e.n)
    cell.set(`${e.from}>${e.to}`, (cell.get(`${e.from}>${e.to}`) ?? 0) + e.n)
  }
  const count = (from: number, to: number) => cell.get(`${from}>${to}`) ?? 0
  let ids = [...volume].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, Math.max(0, limit)).map(([id]) => id)
  for (let pass = 0; pass < 3; pass++) {
    const pos = new Map(ids.map((id, i) => [id, i]))
    const center = new Map(
      ids.map((id) => {
        let sum = 0
        let weight = 0
        for (const other of ids) {
          const w = count(id, other) + count(other, id)
          sum += w * pos.get(other)!
          weight += w
        }
        return [id, weight ? sum / weight : pos.get(id)!]
      }),
    )
    ids = [...ids].sort((a, b) => center.get(a)! - center.get(b)! || pos.get(a)! - pos.get(b)!)
  }
  const kept = new Set(ids)
  const inGrid = real.filter((e) => kept.has(e.from) && kept.has(e.to))
  const sum = (list: typeof real) => list.reduce((s, e) => s + e.n, 0)
  return { ids, count, max: Math.max(1, ...ids.flatMap((a) => ids.map((b) => count(a, b)))), shown: sum(inGrid), total: sum(real) }
}

/** The grid's own order with a hand-made one laid over it: placed threads keep their order, new ones follow the neighbor they'd have had. */
export function withPlacedOrder(ids: readonly number[], placed: readonly number[]): number[] {
  const out = placed.filter((id, i) => ids.includes(id) && placed.indexOf(id) === i)
  ids.forEach((id, i) => {
    if (out.includes(id)) return
    out.splice(i === 0 ? 0 : out.indexOf(ids[i - 1]) + 1, 0, id)
  })
  return out
}

/** The same list with one item moved to a slot. */
export function movedTo(ids: readonly number[], id: number, slot: number): number[] {
  const rest = ids.filter((x) => x !== id)
  rest.splice(Math.max(0, Math.min(rest.length, slot)), 0, id)
  return rest
}

export type OpenLoop = { id: number; name: string; crumb: string; notes: number; behind: number; waits: string[]; lastAt: number }

/** Threads holding something the Todos board does not show: reader notes, edits not yet published, background waits. */
export function openLoops(data: ExplorerData, shares: ReadonlyMap<number, ShareInfo>): OpenLoop[] {
  const byId = new Map(data.threads.map((t) => [t.id, t]))
  return data.threads
    .map((t) => {
      const share = shares.get(t.id)
      return {
        id: t.id,
        name: threadName(t),
        crumb: crumbOf(t, byId),
        notes: share?.open ?? 0,
        behind: share ? Math.max(0, (share.newest ?? 0) - (share.live ?? 0)) : 0,
        waits: t.waits ?? [],
        lastAt: t.lastAt ?? 0,
      }
    })
    .filter((l) => l.notes || l.behind || l.waits.length)
    .sort((a, b) => b.notes - a.notes || Number(b.behind > 0) - Number(a.behind > 0) || b.lastAt - a.lastAt || a.id - b.id)
}
