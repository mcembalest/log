// Types and data hook for GET /api/explorer/sheaf, which Organigram, the room chart and the Topos diagram read.
import { useEffect, useState } from "react"
import type { TimeWindow } from "@/components/explorer/sheaf-query"

import type { SheafData, SheafTruncation } from "./sheaf-types.ts"
export type * from "./sheaf-types.ts"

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
