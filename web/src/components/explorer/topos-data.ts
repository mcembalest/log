// The shared Topos list (GET /api/explorer/topos), loaded once and kept, so changing views never changes who is in them.
import { useEffect, useSyncExternalStore } from "react"
import type { ToposEntities, ToposSource } from "@/components/explorer/topos-types"
import { inferClientBrand } from "@/components/explorer/visual-grammar"

const POLL_MS = 60_000
let kept: ToposEntities | null = null
let loadedAt = 0
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

/** A grant nobody labelled arrives as its bare id; show the product it belongs to. */
const labelled = (s: ToposSource): ToposSource => (s.kind === "account" && s.key === `app:${s.label}` ? { ...s, label: inferClientBrand(s.label, s.label, "mcp").productName } : s)

const load = (): Promise<void> =>
  (loading ??= fetch("/api/explorer/topos")
    .then(async (res) => {
      if (!res.ok) return
      const next = (await res.json()) as ToposEntities
      kept = { ...next, sources: next.sources.map(labelled) }
      loadedAt = Date.now()
      for (const tell of listeners) tell()
    })
    // The last list stays on screen; the next tick asks again.
    .catch(() => {})
    .finally(() => {
      loading = null
    }))

const subscribe = (tell: () => void) => {
  listeners.add(tell)
  return () => listeners.delete(tell)
}

export function useTopos(): ToposEntities | null {
  const topos = useSyncExternalStore(subscribe, () => kept, () => null)
  useEffect(() => {
    if (Date.now() - loadedAt >= POLL_MS) void load()
    const tick = window.setInterval(() => {
      if (document.visibilityState === "visible" && Date.now() - loadedAt >= POLL_MS) void load()
    }, POLL_MS / 2)
    return () => window.clearInterval(tick)
  }, [])
  return topos
}
