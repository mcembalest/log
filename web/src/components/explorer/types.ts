// Shared data model, hooks, and formatting for the thread rollup (GET /api/explorer/threads).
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

const threadsCache = new Map<number, ExplorerData>()
let sharesCache: Map<number, ShareInfo> | undefined

export function useShares() {
  const [state, setState] = useState(() => ({ shares: sharesCache ?? new Map<number, ShareInfo>(), loading: !sharesCache, failed: false }))
  useEffect(() => {
    let alive = true
    fetch("/api/shares")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((list: ShareInfo[]) => {
        sharesCache = new Map(list.filter((s) => typeof s?.id === "number").map((s) => [s.id, s]))
        if (alive) setState({ shares: sharesCache, loading: false, failed: false })
      })
      .catch(() => {
        if (alive) setState((was) => ({ ...was, loading: false, failed: !sharesCache }))
      })
    return () => {
      alive = false
    }
  }, [])
  return state
}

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

export function openThread(id: number) {
  if (id === 1) {
    openModal({ kind: "explore", id: "1" })
    return
  }
  openModal({ kind: "artifact", id })
}
