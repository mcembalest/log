// Shared data model, hooks, formatting, and squarified layout for the redesigned Log Explorer.
import { useEffect, useState } from "react"
import { openModal } from "@/lib/modals"

export type ExplorerTodo = { id: string; text: string; status?: string; gate?: boolean | string }

export type ShareInfo = { id: number; title?: string; url?: string; live?: number; newest?: number; open?: number; notes?: number }

export type ExplorerThread = {
  id: number
  title: string
  home: number | null
  room: boolean
  type?: string
  path?: string
  updatedAt?: number
  todos: ExplorerTodo[]
  asks: number
  keys: number
  waits?: string[]
  jobs: { n: number; usd: number; recent?: { name: string; status: string }[] }
  usd: number
  turns: number
  tools?: number
  codemode?: number
  lastAt: number | null
  spark: number[]
  said: number
  knows: string[]
}

export type ExplorerEdge = { from: number; to: number; n: number }

export type KnowledgeItem = {
  topic: string
  pinned?: boolean
  chars?: number
  at?: number
  threads: number[]
}

export type DayRow = { day: string; turns: number; usd: number }
export type HourRow = { hour: number; turns: number }

export type ExplorerData = {
  since: number
  now?: number
  days: number
  threads: ExplorerThread[]
  edges: ExplorerEdge[]
  topics: number
  knowledge: KnowledgeItem[]
  hourly?: HourRow[]
  daily?: DayRow[]
  focusRooms?: string[]
}

export type MoveNode = { id: string | number; name: string; kind: "mind" | "thing"; home?: number; top?: number; room?: boolean; order?: number }
export type RawMove = { at: number; from: string | number; to: string | number; kind: string; e: number; cel?: string }
export type MovesData = { since: number; now: number; nodes: MoveNode[]; moves: RawMove[]; woke: Record<string, number> }

const DAY = 86_400_000
const threadsCache = new Map<number, ExplorerData>()
const movesCache = new Map<number, MovesData>()
let sharesCache: Map<number, ShareInfo> | undefined

export function useShares(nonce = 0, active = true) {
  const [shares, setShares] = useState<Map<number, ShareInfo>>(() => sharesCache ?? new Map())
  useEffect(() => {
    if (!active) return
    let alive = true
    fetch("/api/shares")
      .then((r) => (r.ok ? r.json() : []))
      .then((list: ShareInfo[]) => {
        if (!alive || !Array.isArray(list)) return
        const map = new Map<number, ShareInfo>()
        for (const s of list) if (typeof s?.id === "number") map.set(s.id, s)
        sharesCache = map
        setShares(map)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [nonce, active])
  return shares
}

export const shortPath = (p?: string) => (p ? p.replace(/^\/(?:Users|home)\/[^/]+\//, "~/") : "")

export function useExplorerThreads(days: number, nonce = 0) {
  const [data, setData] = useState<ExplorerData | undefined>(() => threadsCache.get(days))
  const [loading, setLoading] = useState(!threadsCache.has(days))
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    const cached = threadsCache.get(days)
    setData(cached)
    setLoading(!cached)
    setFailed(false)
    fetch(`/api/explorer/threads?days=${days}${nonce ? "&fresh=1" : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: ExplorerData) => {
        if (!alive) return
        threadsCache.set(days, d)
        setData(d)
        setLoading(false)
      })
      .catch(() => {
        if (!alive) return
        setLoading(false)
        if (!threadsCache.has(days)) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [days, nonce])

  return { data, loading, failed }
}

export function useMoves(days: number, nonce = 0, active = true) {
  const spanDays = Math.min(days, 7)
  const [data, setData] = useState<MovesData | undefined>(() => movesCache.get(spanDays))
  const [loading, setLoading] = useState(!movesCache.has(spanDays))

  useEffect(() => {
    if (!active) return
    let alive = true
    const cached = movesCache.get(spanDays)
    setData(cached)
    setLoading(!cached)
    const since = Date.now() - spanDays * DAY
    fetch(`/api/explorer?since=${since}${nonce ? "&fresh=1" : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: MovesData) => {
        if (!alive) return
        movesCache.set(spanDays, d)
        setData(d)
        setLoading(false)
      })
      .catch(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [spanDays, nonce, active])

  return { data, loading: active && loading }
}

export const fmtUsd = (n: number) => (n >= 100 ? `$${Math.round(n)}` : n >= 1 ? `$${n.toFixed(2)}` : n > 0 ? `$${n.toFixed(2)}` : "$0")

export const fmtCount = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))

export function fmtRel(ts: number | null, now = Date.now()): string {
  if (!ts) return "quiet"
  const m = Math.max(0, Math.round((now - ts) / 60_000))
  if (m < 2) return "now"
  if (m < 60) return `${m}m`
  const h = Math.round(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.round(h / 24)}d`
}

export function fmtClock(ts: number): string {
  const d = new Date(ts)
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

export function fmtDayShort(day: string): string {
  const [y, m, d] = day.split("-").map(Number)
  if (!y || !m || !d) return day
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })
}

export function fmtChars(n?: number): string {
  if (!n) return ""
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`
}

export function openThread(id: number) {
  if (id === 1) {
    openModal({ kind: "explore", id: "1" })
    return
  }
  openModal({ kind: "artifact", id })
}

export function topRoomOf(t: ExplorerThread, byId: Map<number, ExplorerThread>): number {
  let cur: ExplorerThread | undefined = t
  let hops = 0
  while (cur && cur.home && cur.home !== 1 && hops < 12) {
    const parent = byId.get(cur.home)
    if (!parent) break
    cur = parent
    hops++
  }
  return cur ? cur.id : 1
}

export function matchesQuery(t: ExplorerThread, q: string, roomTitle?: string): boolean {
  if (!q) return true
  const s = q.toLowerCase()
  if (t.title.toLowerCase().includes(s)) return true
  if (t.path && t.path.toLowerCase().includes(s)) return true
  if (roomTitle && roomTitle.toLowerCase().includes(s)) return true
  if (t.todos.some((td) => td.text.toLowerCase().includes(s) || td.id.toLowerCase().includes(s))) return true
  if (t.waits?.some((w) => w.toLowerCase().includes(s))) return true
  if (t.knows.some((k) => k.toLowerCase().includes(s))) return true
  return false
}

export type MoveStyle = { label: string; color: string; stroke: string; badge: string }

export function moveStyle(kind: string): MoveStyle {
  switch (kind) {
    case "asks":
      return { label: "ask", color: "text-amber-600 dark:text-amber-400", stroke: "#d97706", badge: "bg-amber-500/12 text-amber-700 dark:text-amber-300" }
    case "tell":
      return { label: "mail", color: "text-sky-600 dark:text-sky-400", stroke: "#0284c7", badge: "bg-sky-500/12 text-sky-700 dark:text-sky-300" }
    case "job":
    case "job note":
      return { label: kind, color: "text-emerald-600 dark:text-emerald-400", stroke: "#059669", badge: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" }
    case "commit":
    case "writes":
    case "memory":
      return { label: kind, color: "text-violet-600 dark:text-violet-400", stroke: "#7c3aed", badge: "bg-violet-500/12 text-violet-700 dark:text-violet-300" }
    default:
      return { label: kind, color: "text-muted-foreground", stroke: "#71717a", badge: "bg-muted text-muted-foreground" }
  }
}

// Bruls-Huizing-van Wijk squarified treemap layout (returns normalized boxes in [0, w] x [0, h]).
export type Rect = { x: number; y: number; w: number; h: number }
export type LayoutItem<T> = { item: T; value: number; rect: Rect }

export function squarify<T>(items: { item: T; value: number }[], width: number, height: number): LayoutItem<T>[] {
  const clean = items.filter((i) => i.value > 0).sort((a, b) => b.value - a.value)
  if (!clean.length || width <= 0 || height <= 0) return []
  const total = clean.reduce((s, i) => s + i.value, 0)
  const scale = (width * height) / total
  const scaled = clean.map((i) => ({ item: i.item, value: i.value, area: i.value * scale }))

  const out: LayoutItem<T>[] = []
  let x = 0
  let y = 0
  let w = width
  let h = height

  const worst = (row: typeof scaled, side: number) => {
    if (!row.length || side <= 0) return Infinity
    let sum = 0
    let max = 0
    let min = Infinity
    for (const r of row) {
      sum += r.area
      if (r.area > max) max = r.area
      if (r.area < min) min = r.area
    }
    const s2 = sum * sum
    const side2 = side * side
    return Math.max((side2 * max) / s2, s2 / (side2 * min))
  }

  let idx = 0
  while (idx < scaled.length) {
    const shortSide = Math.min(w, h)
    const row: typeof scaled = [scaled[idx++]]
    while (idx < scaled.length) {
      const next = scaled[idx]
      if (worst([...row, next], shortSide) <= worst(row, shortSide)) {
        row.push(next)
        idx++
      } else {
        break
      }
    }
    const rowArea = row.reduce((s, r) => s + r.area, 0)
    if (w >= h) {
      const colW = h > 0 ? rowArea / h : 0
      let cy = y
      for (const r of row) {
        const rh = colW > 0 ? r.area / colW : 0
        out.push({ item: r.item, value: r.value, rect: { x, y: cy, w: colW, h: rh } })
        cy += rh
      }
      x += colW
      w = Math.max(0, w - colW)
    } else {
      const rowH = w > 0 ? rowArea / w : 0
      let cx = x
      for (const r of row) {
        const rw = rowH > 0 ? r.area / rowH : 0
        out.push({ item: r.item, value: r.value, rect: { x: cx, y, w: rw, h: rowH } })
        cx += rw
      }
      y += rowH
      h = Math.max(0, h - rowH)
    }
  }
  return out
}
