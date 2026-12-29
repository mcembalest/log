// One shared viewport store (a single window resize listener for every subscriber) plus the visual identity,
// folded into the compiled Log layout IR. Components read geometry from `useLogLayout()` and hand it to the DOM
// through `logLayoutCssVars(...)` as CSS custom properties.
import { useMemo, useSyncExternalStore } from "react"
import { evalLogLayout, logLayoutCssVars, type LogLayout } from "@/lib/log-layout-ir"
import { useVisualIdentity } from "@/lib/visual"

export type Viewport = readonly [number, number]

const SERVER_VIEWPORT: Viewport = [1280, 800]
const subscribers = new Set<() => void>()
let viewport: Viewport = typeof window === "undefined" ? SERVER_VIEWPORT : [window.innerWidth, window.innerHeight]

function onResize() {
  const w = window.innerWidth
  const h = window.innerHeight
  if (viewport[0] === w && viewport[1] === h) return
  viewport = [w, h]
  for (const fn of subscribers) fn()
}

function subscribe(fn: () => void): () => void {
  if (typeof window === "undefined") return () => {}
  if (subscribers.size === 0) {
    window.addEventListener("resize", onResize)
    onResize()
  }
  subscribers.add(fn)
  return () => {
    subscribers.delete(fn)
    if (subscribers.size === 0) window.removeEventListener("resize", onResize)
  }
}

const readViewport = (): Viewport => viewport
const readServerViewport = (): Viewport => SERVER_VIEWPORT

export function useViewportSize(): Viewport {
  return useSyncExternalStore(subscribe, readViewport, readServerViewport)
}

export function useLogLayout(opts?: { showFourthLane?: boolean; minLaneW?: number }): LogLayout {
  const [W, H] = useViewportSize()
  const { identity } = useVisualIdentity()
  const showFourthLane = opts?.showFourthLane ?? false
  const minLaneW = opts?.minLaneW
  return useMemo(
    () =>
      evalLogLayout({
        W,
        H,
        scale: identity.scale,
        density: identity.density,
        geometry: identity.geometry,
        showFourthLane,
        minLaneW,
      }),
    [W, H, identity.scale, identity.density, identity.geometry, showFourthLane, minLaneW],
  )
}

export { logLayoutCssVars }

export function useLogLayoutCssVars(): ReturnType<typeof logLayoutCssVars> {
  const layout = useLogLayout()
  return useMemo(() => logLayoutCssVars(layout), [layout])
}
