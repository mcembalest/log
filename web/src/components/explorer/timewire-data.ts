// Shared loader for GET /api/explorer/timewire: Timewire and the daily Timeweave read the same short-lived cache.
import { useEffect, useState } from "react"
import type { TimewireData } from "@/components/explorer/timewire-model"

const TIMEWIRE_CACHE_TTL_MS = 30_000
const cache = new Map<string, { data: TimewireData; at: number }>()

export const timewireUrl = (roomId: number | null, fresh: boolean): string => {
  const params = new URLSearchParams()
  if (roomId != null) params.set("room", String(roomId))
  if (fresh) params.set("fresh", "1")
  const qs = params.toString()
  return qs ? `/api/explorer/timewire?${qs}` : "/api/explorer/timewire"
}

export function useTimewireData(nonce: number, roomId: number | null = null, enabled = true) {
  const key = roomId != null ? String(roomId) : "all"
  const [loaded, setLoaded] = useState<{ key: string; data: TimewireData } | null>(() => {
    const hit = cache.get(key)
    return hit ? { key, data: hit.data } : null
  })
  const [loading, setLoading] = useState(enabled && !cache.has(key))
  const [error, setError] = useState<string | null>(null)
  const [missingRoom, setMissingRoom] = useState<number | null>(null)

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      return
    }
    const fresh = nonce > 0
    const hit = cache.get(key)
    if (hit) setLoaded({ key, data: hit.data })
    setError(null)
    if (!fresh && hit && Date.now() - hit.at < TIMEWIRE_CACHE_TTL_MS) {
      setLoading(false)
      return
    }
    const ctrl = new AbortController()
    setLoading(true)
    fetch(timewireUrl(roomId, fresh), { signal: ctrl.signal })
      .then(async (res) => {
        if (res.status === 404 && roomId != null && !ctrl.signal.aborted) setMissingRoom(roomId)
        if (!res.ok) {
          const msg = await res.text().catch(() => "")
          throw new Error(msg || `HTTP ${res.status}`)
        }
        return (await res.json()) as TimewireData
      })
      .then((json) => {
        if (ctrl.signal.aborted) return
        cache.set(key, { data: json, at: Date.now() })
        setLoaded({ key, data: json })
        setLoading(false)
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })
    return () => ctrl.abort()
  }, [nonce, key, roomId, enabled])

  const data = loaded?.key === key ? loaded.data : (cache.get(key)?.data ?? null)
  return { data, loading, error, missingRoom: missingRoom != null && missingRoom === roomId }
}
