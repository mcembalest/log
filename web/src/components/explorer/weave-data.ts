// Loads Timeweave's whole history once, then only the minutes a close window needs.
import { useCallback, useEffect, useRef, useState } from "react"
import { MinuteStore } from "@/components/explorer/weave"
import type { WeaveData, WeaveMinutes } from "@/components/explorer/weave-types"
import type { TimeWindow } from "@/components/explorer/sheaf-query"

const POLL_MS = 60_000
let kept: WeaveData | null = null
let keptMinutes = new MinuteStore()

const get = async <T,>(url: string, signal: AbortSignal): Promise<T> => {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error((await res.text().catch(() => "")) || `HTTP ${res.status}`)
  return (await res.json()) as T
}

export function useWeave() {
  const [data, setData] = useState<WeaveData | null>(kept)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const running = useRef<AbortController | null>(null)

  const load = useCallback((fresh: boolean) => {
    running.current?.abort()
    const ctrl = (running.current = new AbortController())
    setLoading(true)
    get<WeaveData>(`/api/explorer/weave${fresh ? "?fresh=1" : ""}`, ctrl.signal)
      .then((next) => {
        kept = next
        setData(next)
        setError(null)
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false)
      })
  }, [])

  useEffect(() => {
    load(false)
    const tick = window.setInterval(() => {
      if (document.visibilityState === "visible") load(false)
    }, POLL_MS)
    return () => {
      window.clearInterval(tick)
      running.current?.abort()
    }
  }, [load])

  return { data, loading, error, refresh: useCallback(() => load(true), [load]) }
}

/** Minute counts for `win`. Until they arrive the caller draws hours, so nothing blanks while zooming in. */
export function useWeaveMinutes(win: TimeWindow | null, now: number, wanted: boolean) {
  const [store, setStore] = useState(keptMinutes)
  const [failed, setFailed] = useState(false)
  const gap = wanted && win ? store.missing(win, now) : null
  const since = gap?.since
  const until = gap?.until

  useEffect(() => {
    if (since === undefined || until === undefined) return
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => {
      get<WeaveMinutes>(`/api/explorer/weave/minutes?since=${since}&until=${until}`, ctrl.signal)
        .then((tile) => {
          keptMinutes = keptMinutes.with(tile)
          setStore(keptMinutes)
          setFailed(false)
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setFailed(true)
        })
    }, 90)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [since, until])

  return { minutes: store, ready: !!win && store.covers(win), failed }
}

const previews = new Map<string, string>()

/** First words of the message under the pointer, fetched once it rests there. */
export function useWeavePreview(link: { id: string; preview?: string } | undefined): string {
  const [, redraw] = useState(0)
  const id = link && link.preview === undefined && !previews.has(link.id) ? link.id : null
  useEffect(() => {
    if (id === null) return
    const ctrl = new AbortController()
    const timer = window.setTimeout(() => {
      get<{ text: string }>(`/api/explorer/weave/preview?id=${encodeURIComponent(id)}`, ctrl.signal)
        .then(({ text }) => previews.set(id, text))
        .catch(() => {
          if (!ctrl.signal.aborted) previews.set(id, "")
        })
        .finally(() => redraw((n) => n + 1))
    }, 120)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [id])
  return link ? (link.preview ?? previews.get(link.id) ?? "") : ""
}
