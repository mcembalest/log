// Client store for Log's root visual identity (GET /api/visual/tokens.json).
// One live stylesheet in <head> (#log-visual-surface) carries [data-visual-surface] (Markdown artifacts & Design Kit
// previews), namespaced --circuit-* tokens on the host root, and every coexisting [data-scheme="<id>"] scope with its
// rank alias (primary / secondary / tertiary / scheme-<n>), so host components (circuits, Topos, artifacts, modals)
// inherit config -> CSS directly. Plus a live postMessage helper for chat `live` blocks and sandboxed artifact iframes.
import { useEffect, useSyncExternalStore } from "react"
import {
  BUILTIN_SCHEMES,
  DEFAULT_VISUAL_IDENTITY,
  renderVisualCss,
  type VisualIdentity,
  type VisualScheme,
} from "@/lib/visual-tokens"

export type VisualSnapshot = {
  generation: number
  identity: VisualIdentity
  /** The ordered scheme registry (custom first, then built-ins); index = rank. */
  schemes: VisualScheme[]
  activeSchemeId: string
  css: string
  surfaceCss: string
  hostCss: string
  ready: boolean
}

const build = (identity: VisualIdentity, schemes: VisualScheme[]) => ({
  css: renderVisualCss(identity, { scope: "root", schemes }),
  surfaceCss: renderVisualCss(identity, { scope: "surface" }),
  hostCss: renderVisualCss(identity, { scope: "host", schemes }),
})

let snapshot: VisualSnapshot = {
  generation: 0,
  identity: DEFAULT_VISUAL_IDENTITY,
  schemes: [...BUILTIN_SCHEMES],
  activeSchemeId: DEFAULT_VISUAL_IDENTITY.preset,
  ...build(DEFAULT_VISUAL_IDENTITY, [...BUILTIN_SCHEMES]),
  ready: false,
}

const subs = new Set<() => void>()
let loading = false

const applySurfaceStyle = (s: VisualSnapshot) => {
  if (typeof document === "undefined") return
  const css = `${s.surfaceCss}\n${s.hostCss}`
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
  applySurfaceStyle(next)
  subs.forEach((fn) => fn())
}

type TokensPayload = {
  generation?: number
  identity?: VisualIdentity
  schemes?: VisualScheme[]
  activeSchemeId?: string
  css?: string
  surfaceCss?: string
  hostCss?: string
}

export const loadVisualIdentity = () => {
  if (typeof fetch === "undefined") return
  if (loading) return
  loading = true
  fetch("/api/visual/tokens.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : undefined))
    .then(
      (d: TokensPayload | undefined) => {
        if (!d?.identity) return
        const schemes = Array.isArray(d.schemes) && d.schemes.length ? d.schemes : [...BUILTIN_SCHEMES]
        const local = build(d.identity, schemes)
        commit({
          generation: typeof d.generation === "number" ? d.generation : snapshot.generation,
          identity: d.identity,
          schemes,
          activeSchemeId: typeof d.activeSchemeId === "string" ? d.activeSchemeId : d.identity.preset,
          css: typeof d.css === "string" ? d.css : local.css,
          surfaceCss: typeof d.surfaceCss === "string" ? d.surfaceCss : local.surfaceCss,
          hostCss: typeof d.hostCss === "string" ? d.hostCss : local.hostCss,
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
    applySurfaceStyle(snapshot)
    if (!snapshot.ready) loadVisualIdentity()
  }, [])
  return useSyncExternalStore(
    (fn) => (subs.add(fn), () => void subs.delete(fn)),
    () => snapshot,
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
        scheme: visual.activeSchemeId,
      },
      "*",
    )
    if (dark !== undefined) {
      win.postMessage({ type: "log:theme", dark }, "*")
    }
  } catch {}
}
