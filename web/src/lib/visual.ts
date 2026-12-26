// Client store for Log's root visual identity (GET /api/visual/tokens.json).
// Single live stylesheet in <head> for [data-visual-surface] (Markdown artifacts & Design Kit previews)
// plus live postMessage helper for chat `live` blocks and sandboxed HTML/React/SVG artifact iframes.
import { useEffect, useSyncExternalStore } from "react"
import {
  DEFAULT_VISUAL_IDENTITY,
  renderVisualCss,
  type VisualIdentity,
} from "@/lib/visual-tokens"

export type VisualSnapshot = {
  generation: number
  identity: VisualIdentity
  css: string
  surfaceCss: string
  ready: boolean
}

let snapshot: VisualSnapshot = {
  generation: 0,
  identity: DEFAULT_VISUAL_IDENTITY,
  css: renderVisualCss(DEFAULT_VISUAL_IDENTITY, { scope: "root" }),
  surfaceCss: renderVisualCss(DEFAULT_VISUAL_IDENTITY, { scope: "surface" }),
  ready: false,
}

const subs = new Set<() => void>()
let loading = false

const applySurfaceStyle = (css: string) => {
  if (typeof document === "undefined") return
  let el = document.getElementById("log-visual-surface") as HTMLStyleElement | null
  if (!el) {
    el = document.createElement("style")
    el.id = "log-visual-surface"
    document.head.appendChild(el)
  }
  if (el.textContent !== css) el.textContent = css
}

const commit = (next: VisualSnapshot) => {
  snapshot = next
  applySurfaceStyle(next.surfaceCss)
  subs.forEach((fn) => fn())
}

export const loadVisualIdentity = () => {
  if (typeof fetch === "undefined") return
  if (loading) return
  loading = true
  fetch("/api/visual/tokens.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : undefined))
    .then(
      (d: { generation?: number; identity?: VisualIdentity; css?: string; surfaceCss?: string } | undefined) => {
        if (!d?.identity) return
        commit({
          generation: typeof d.generation === "number" ? d.generation : snapshot.generation,
          identity: d.identity,
          css: typeof d.css === "string" ? d.css : renderVisualCss(d.identity, { scope: "root" }),
          surfaceCss:
            typeof d.surfaceCss === "string"
              ? d.surfaceCss
              : renderVisualCss(d.identity, { scope: "surface" }),
          ready: true,
        })
      },
      () => {},
    )
    .finally(() => {
      loading = false
    })
}

export const visualChanged = () => {
  loading = false
  loadVisualIdentity()
}

export function useVisualIdentity(): VisualSnapshot {
  useEffect(() => {
    applySurfaceStyle(snapshot.surfaceCss)
    if (!snapshot.ready) loadVisualIdentity()
  }, [])
  return useSyncExternalStore(
    (fn) => (subs.add(fn), () => void subs.delete(fn)),
    () => snapshot,
  )
}

export function syncFrameVisual(
  iframe: HTMLIFrameElement | null,
  visual: VisualSnapshot,
  dark?: boolean,
) {
  const win = iframe?.contentWindow
  if (!win) return
  try {
    win.postMessage(
      {
        type: "log:visual",
        css: visual.css,
        layout: visual.identity.layout,
        density: visual.identity.density,
      },
      "*",
    )
    if (dark !== undefined) {
      win.postMessage({ type: "log:theme", dark }, "*")
    }
  } catch {}
}
