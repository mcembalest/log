// Types and data hook for GET /api/explorer/sheaf, which Organigram, the room chart and the Topos diagram read.
import { useEffect, useState } from "react"
import type { ActivityBin, TimeBounds, TimeWindow, TimeWindowLod } from "@/components/explorer/sheaf-query"

export type SheafState = "running" | "gated" | "blocked" | "idle" | "muted"
export type OmegaTruth = "incorporated" | "read" | "submitted" | "queued" | "unknown"

export type SheafTurn = { at: number; side: "in" | "out"; w: number }
export type SheafWorker = {
  id: string
  thread: number
  name: string
  cel?: string
  status: string
  started: number
  ended: number | null
  cost: number
}
export type SheafEdge = {
  id: string
  from: number
  to: number
  at: number
  kind: string
  truth: OmegaTruth
  applied?: string | null
  bbId?: number | null
  refsOk?: number
  refsBad?: number
  preview?: string
  /** Set only in room-scoped views when one endpoint lies outside the room subsite. */
  crossing?: "in" | "out"
}
export type SheafNode = {
  id: number
  title: string
  home: number | null
  room: boolean
  type?: string
  path?: string
  state: SheafState
  stateReason?: string
  turns: SheafTurn[]
  turnCount: number
  usd: number
  lastAt: number | null
  openTodos: number
  gates: number
  queuedMail: number
  runningWorkers: number
  waits: number
}
export type SheafClientKind = "web" | "mcp"
export type SheafClientStatus = "connected" | "scoped" | "historical"
export type SheafClientEdgeKind = "web" | "active" | "scoped" | "historical"
export type SheafClientEvidence = {
  thread: number
  count: number
  lastAt: number
  preview?: string
}
export type SheafClient = {
  id: string
  label: string
  kind: SheafClientKind
  status: SheafClientStatus
  readOnly: boolean
  threads: number[]
  send: number[]
  historicalThreads?: number[]
  evidence: SheafClientEvidence[]
  lastAt: number | null
  eventCount: number
}
/** Real mereotopological connection across rooms (explorer/sheaf.ts `overlaps`). */
export type MereoOverlap = {
  id: string
  kind: "memory" | "todo"
  label: string
  threads: number[]
  rooms: number[]
  weight: number
  lastAt: number | null
  rel?: "waits" | "parent"
  todo?: string
}
export type SheafAncestor = { id: number; title: string }
export type SheafScope =
  | { kind: "global" }
  | { kind: "room"; roomId: number; title: string; ancestors: SheafAncestor[]; nodeCount: number }
export type SheafTruncation = {
  edgesCut: boolean
  edgeLimit: number
  oldestEdgeAt: number | null
  workersCut: boolean
  workerLimit: number
  oldestWorkerAt: number | null
  overlapsCut: boolean
  overlapLimit: number
}
export type SheafBoundaryStub = {
  id: number
  title: string
  home: number | null
  room: boolean
  roomId: number
  roomTitle: string
  inCount: number
  outCount: number
  edgeIds: string[]
}
export type SheafData = {
  since: number
  now: number
  days: number
  root: number
  bounds?: TimeBounds
  lod?: TimeWindowLod
  histogram?: ActivityBin[]
  scope?: SheafScope
  truncation?: SheafTruncation
  nodes: SheafNode[]
  workers: SheafWorker[]
  edges: SheafEdge[]
  boundaryStubs?: SheafBoundaryStub[]
  clients?: SheafClient[]
  overlaps?: MereoOverlap[]
  counts: {
    states: Record<SheafState, number>
    truths: Record<OmegaTruth, number>
    activeWorkers: number
    clients?: number
  }
}

const sheafCache = new Map<string, SheafData>()

export function formatCutoffTime(ms: number | null | undefined, now = Date.now()): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null
  const d = new Date(ms)
  const sameDay = new Date(now).toDateString() === d.toDateString()
  if (sameDay) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
}

export function formatTruncationNotice(truncation: SheafTruncation | undefined, now = Date.now()): string | null {
  if (!truncation) return null
  if (truncation.edgesCut) {
    const t = formatCutoffTime(truncation.oldestEdgeAt, now)
    return t ? `Edges cut off at ${t}` : `Edges capped at ${truncation.edgeLimit}`
  }
  if (truncation.workersCut) {
    const t = formatCutoffTime(truncation.oldestWorkerAt, now)
    return t ? `Workers cut off at ${t}` : `Workers capped at ${truncation.workerLimit}`
  }
  return null
}

export function useSheaf(
  days: number,
  nonce = 0,
  roomId?: number | null,
  range?: TimeWindow | null,
  enabled = true,
  keepPrevious = false,
) {
  const rangePart =
    range && range.end > range.start
      ? `w${Math.round(range.start / 15_000)}-${Math.round(range.end / 15_000)}`
      : `d${days}`
  const roomKey = roomId != null ? String(roomId) : "global"
  const scopeKey = `${rangePart}:${roomKey}`
  const [data, setData] = useState<SheafData | undefined>(() => (enabled ? sheafCache.get(scopeKey) : undefined))
  const [loading, setLoading] = useState(() => enabled && !sheafCache.has(scopeKey))
  const [failed, setFailed] = useState(false)
  const [notFound, setNotFound] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      setFailed(false)
      setNotFound(false)
      return
    }
    let alive = true
    const cached = sheafCache.get(scopeKey)
    if (cached) setData(cached)
    else if (!keepPrevious) setData(undefined)
    setLoading(!cached)
    setFailed(false)
    setNotFound(false)
    const params = new URLSearchParams()
    if (roomId != null) params.set("room", String(roomId))
    if (range && range.end > range.start) {
      params.set("since", String(Math.round(range.start)))
      params.set("until", String(Math.round(range.end)))
    } else {
      params.set("days", String(days))
    }
    if (nonce) params.set("fresh", "1")
    fetch(`/api/explorer/sheaf?${params.toString()}`)
      .then(async (r) => {
        if (r.status === 404) {
          const err = new Error("unknown_room") as Error & { status?: number }
          err.status = 404
          throw err
        }
        if (!r.ok) throw new Error(String(r.status))
        return (await r.json()) as SheafData
      })
      .then((d: SheafData) => {
        if (!alive) return
        sheafCache.set(scopeKey, d)
        setData(d)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!alive) return
        setLoading(false)
        const status = (err as { status?: number } | null)?.status
        if (status === 404) {
          setNotFound(true)
          setData(undefined)
          return
        }
        if (!sheafCache.has(scopeKey)) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [days, enabled, nonce, roomId, roomKey, range?.start, range?.end, scopeKey])

  return { data, loading, failed, notFound }
}

export const trunc = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)
