// Client store for Log's root visual identity (GET /api/visual/tokens.json) with transactional live-morph previewing.
// One live stylesheet in <head> (#log-visual-surface) carries [data-visual-surface] (Markdown artifacts & Design Kit
// previews), namespaced --circuit-* / --provider-* / --visual-* tokens on the host root, and every coexisting
// [data-scheme="<id>"] scope with its rank alias. Interactive sliders call setVisualPreview() for 60fps zero-reload
// morphing of the running Log UI before atomic Save to config.json or 1-tap Revert.
import { useEffect, useSyncExternalStore } from "react"
import { toast } from "sonner"
import { logLayoutFrameCss, logLayoutSnapshot, type LogLayout } from "@/lib/log-layout-ir"
import { parseOrganigramConfig, serializeOrganigramConfig, type OrganigramConfig } from "@/lib/organigram-layout"
import {
  BUILTIN_SCHEMES,
  DEFAULT_VISUAL_IDENTITY,
  VISUAL_GEOMETRY_BOUNDS,
  composerMetrics,
  densityDefaultComposerPad,
  densityDefaultLaneGap,
  renderVisualCss,
  type VisualDensity,
  type VisualGeometry,
  type VisualIdentity,
  type VisualLayout,
  type VisualScheme,
} from "@/lib/visual-tokens"

export type VisualLiveDraft = {
  layout?: VisualLayout
  density?: VisualDensity
  radius?: number
  hairline?: number
  scale?: number
  geometry?: Partial<VisualGeometry>
  /** True when laneGap should derive from density (-1 sentinel in config.json) rather than an explicit px override. */
  laneGapAuto?: boolean
  /** True when composerPad should derive from density (-1 sentinel in config.json) rather than an explicit px override. */
  composerPadAuto?: boolean
}

export type VisualSnapshot = {
  generation: number
  identity: VisualIdentity
  committedIdentity: VisualIdentity
  previewing: boolean
  /** The ordered scheme registry (custom first, then built-ins); index = rank. */
  schemes: VisualScheme[]
  activeSchemeId: string
  /** Saved ring order and proportions of Topos → Organigram (`visual.organigram`). */
  organigram: OrganigramConfig
  css: string
  surfaceCss: string
  hostCss: string
  ready: boolean
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n))

export function applyVisualDraft(base: VisualIdentity, draft: VisualLiveDraft): VisualIdentity {
  const density = draft.density ?? base.density
  const layout = draft.layout ?? base.layout
  const radius = draft.radius !== undefined ? clamp(draft.radius, 0, 10) : base.radius
  const hairline = draft.hairline !== undefined ? clamp(draft.hairline, 0.5, 2) : base.hairline
  const scale = draft.scale !== undefined ? clamp(draft.scale, 0.85, 1.2) : base.scale
  const g = draft.geometry ?? {}
  const laneGap = draft.laneGapAuto
    ? densityDefaultLaneGap(density)
    : g.laneGap !== undefined
      ? clamp(g.laneGap, VISUAL_GEOMETRY_BOUNDS.laneGap[0], VISUAL_GEOMETRY_BOUNDS.laneGap[1])
      : draft.density !== undefined && base.geometry.laneGap === densityDefaultLaneGap(base.density)
        ? densityDefaultLaneGap(density)
        : base.geometry.laneGap
  const baseComposerPad = base.geometry.composerPad ?? densityDefaultComposerPad(base.density)
  const composerPad = draft.composerPadAuto
    ? densityDefaultComposerPad(density)
    : g.composerPad !== undefined
      ? clamp(g.composerPad, VISUAL_GEOMETRY_BOUNDS.composerPad[0], VISUAL_GEOMETRY_BOUNDS.composerPad[1])
      : draft.density !== undefined && baseComposerPad === densityDefaultComposerPad(base.density)
        ? densityDefaultComposerPad(density)
        : baseComposerPad

  const geometry: VisualGeometry = {
    minLaneW: clamp(
      g.minLaneW ?? base.geometry.minLaneW,
      VISUAL_GEOMETRY_BOUNDS.minLaneW[0],
      VISUAL_GEOMETRY_BOUNDS.minLaneW[1],
    ),
    laneGap,
    maxBoardW: clamp(
      g.maxBoardW ?? base.geometry.maxBoardW,
      VISUAL_GEOMETRY_BOUNDS.maxBoardW[0],
      VISUAL_GEOMETRY_BOUNDS.maxBoardW[1],
    ),
    maxChatW: clamp(
      g.maxChatW ?? base.geometry.maxChatW,
      VISUAL_GEOMETRY_BOUNDS.maxChatW[0],
      VISUAL_GEOMETRY_BOUNDS.maxChatW[1],
    ),
    railW: clamp(g.railW ?? base.geometry.railW, VISUAL_GEOMETRY_BOUNDS.railW[0], VISUAL_GEOMETRY_BOUNDS.railW[1]),
    composerPad,
  }

  return {
    ...base,
    layout,
    density,
    radius,
    hairline,
    scale,
    geometry,
  }
}

const build = (identity: VisualIdentity, schemes: VisualScheme[]) => ({
  css: renderVisualCss(identity, { scope: "root", schemes }),
  surfaceCss: renderVisualCss(identity, { scope: "surface" }),
  hostCss: renderVisualCss(identity, { scope: "host", schemes }),
})

let committedSnapshot: VisualSnapshot = {
  generation: 0,
  identity: DEFAULT_VISUAL_IDENTITY,
  committedIdentity: DEFAULT_VISUAL_IDENTITY,
  previewing: false,
  schemes: [...BUILTIN_SCHEMES],
  activeSchemeId: DEFAULT_VISUAL_IDENTITY.preset,
  organigram: {},
  ...build(DEFAULT_VISUAL_IDENTITY, [...BUILTIN_SCHEMES]),
  ready: false,
}

let liveDraft: VisualLiveDraft | null = null
let snapshot: VisualSnapshot = committedSnapshot

const subs = new Set<() => void>()
let loading = false

// The Composer's chrome tokens, set inline on the root while a draft is previewing so a dragged Density / Composer
// padding / Radius / Scale wins over any cached stylesheet at once; cleared again once committed or reverted.
const COMPOSER_VARS = ["pad", "gap", "radius", "inner-radius", "bar-h", "control"] as const
const morphComposer = (root: HTMLElement, id: VisualIdentity, previewing: boolean) => {
  if (!previewing) {
    for (const k of COMPOSER_VARS) root.style.removeProperty(`--visual-composer-${k}`)
    return
  }
  const c = composerMetrics({ ...id, composerPad: id.geometry.composerPad ?? densityDefaultComposerPad(id.density) })
  const v: Record<(typeof COMPOSER_VARS)[number], number> = {
    pad: c.pad,
    gap: c.gap,
    radius: c.radius,
    "inner-radius": c.innerRadius,
    "bar-h": c.barH,
    control: c.control,
  }
  for (const k of COMPOSER_VARS) root.style.setProperty(`--visual-composer-${k}`, `${v[k]}px`)
}

const applyRootMorph = (s: VisualSnapshot) => {
  if (typeof document === "undefined") return
  const root = document.documentElement
  const id = s.identity
  morphComposer(root, id, s.previewing)
  root.dataset.visualDensity = id.density
  root.dataset.visualLayout = id.layout
  if (s.previewing) {
    root.dataset.visualPreview = "1"
  } else {
    delete root.dataset.visualPreview
  }
  if (s.ready || s.previewing) {
    root.style.setProperty("--radius", `${id.radius}px`)
    root.style.setProperty("--hairline", `${id.hairline}px`)
    if (s.previewing && liveDraft?.scale !== undefined) {
      root.style.fontSize = Math.abs(id.scale - 1) < 1e-4 ? "" : `${(16 * id.scale).toFixed(2)}px`
    } else if (Math.abs(id.scale - 1) < 1e-4) {
      root.style.fontSize = ""
    } else if (s.previewing) {
      root.style.fontSize = `${(16 * id.scale).toFixed(2)}px`
    } else {
      root.style.fontSize = ""
    }
  }
}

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
  applyRootMorph(s)
}

const recomputeAndNotify = () => {
  if (!liveDraft) {
    snapshot = committedSnapshot
  } else {
    const morphed = applyVisualDraft(committedSnapshot.identity, liveDraft)
    const rendered = build(morphed, committedSnapshot.schemes)
    snapshot = {
      ...committedSnapshot,
      identity: morphed,
      committedIdentity: committedSnapshot.identity,
      previewing: true,
      ...rendered,
    }
  }
  applySurfaceStyle(snapshot)
  subs.forEach((fn) => fn())
}

export const setVisualPreview = (draft: VisualLiveDraft | null) => {
  liveDraft = draft
  recomputeAndNotify()
}

export const clearVisualPreview = () => {
  if (!liveDraft) return
  liveDraft = null
  recomputeAndNotify()
}

export const getVisualSnapshot = (): VisualSnapshot => snapshot

type TokensPayload = {
  generation?: number
  identity?: VisualIdentity
  schemes?: VisualScheme[]
  activeSchemeId?: string
  organigram?: string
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
        committedSnapshot = {
          generation: typeof d.generation === "number" ? d.generation : committedSnapshot.generation,
          identity: d.identity,
          committedIdentity: d.identity,
          previewing: false,
          schemes,
          activeSchemeId: typeof d.activeSchemeId === "string" ? d.activeSchemeId : d.identity.preset,
          organigram: parseOrganigramConfig(d.organigram),
          css: typeof d.css === "string" ? d.css : local.css,
          surfaceCss: typeof d.surfaceCss === "string" ? d.surfaceCss : local.surfaceCss,
          hostCss: typeof d.hostCss === "string" ? d.hostCss : local.hostCss,
          ready: true,
        }
        recomputeAndNotify()
      },
      () => {},
    )
    .finally(() => {
      loading = false
    })
}

/** Saves a dragged Organigram layout to config.json, showing it at once and putting the old one back if that fails. */
export async function saveOrganigram(next: OrganigramConfig, note = "Organigram layout saved"): Promise<void> {
  const prev = committedSnapshot.organigram
  const show = (organigram: OrganigramConfig) => {
    committedSnapshot = { ...committedSnapshot, organigram }
    recomputeAndNotify()
  }
  show(next)
  const r = await fetch("/api/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ set: { "visual.organigram": serializeOrganigramConfig(next) || null }, why: "organigram dragged" }),
  }).catch(() => undefined)
  if (!r?.ok) {
    show(prev)
    const d = await r?.json().catch(() => undefined)
    toast.error(d?.error ?? "Not saved: Log didn't answer")
    return
  }
  toast(note, { action: { label: "Undo", onClick: () => void saveOrganigram(prev, "Organigram layout restored") } })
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
  layout?: LogLayout,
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
        ...(layout ? { layoutCss: logLayoutFrameCss(layout), geometry: logLayoutSnapshot(layout) } : {}),
      },
      "*",
    )
    if (dark !== undefined) {
      win.postMessage({ type: "log:theme", dark }, "*")
    }
  } catch {}
}
