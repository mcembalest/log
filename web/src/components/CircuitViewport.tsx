// Zero-scroll interactive viewport for circuit diagrams (Codemode modal, mobile and desktop).
// At 1x the whole circuit fits inside the viewport. Pinch / Ctrl+wheel zooms around the gesture point, one finger or
// a mouse drag pans once zoomed, double-tap toggles between fit and a readable full-detail zoom. The effective scale
// drives semantic level of detail (schematic -> compact -> full) through the render prop, and a quiet frosted HUD
// offers zoom controls plus an "Unpack" list of the circuit's loops, compound sub-circuits and stages.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Minus, Plus } from "lucide-react"
import { cn } from "@/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { lodForScale, type CircuitLod, type CircuitRegion } from "@/lib/circuit-subgraph"

export type CircuitViewportRender = {
  lod: CircuitLod
  /** Scale the content is laid out / rendered at (crisp); live CSS transform covers the gap mid-gesture. */
  renderScale: number
  fitScale: number
}

type Camera = { z: number; tx: number; ty: number }

const PAD = 12
const HUD_H = 44
const EDGE = 28
const TAP_SLOP = 10
const DOUBLE_TAP_MS = 280
const COMMIT_MS = 140

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)
const clampNum = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

const KIND_LABEL: Record<CircuitRegion["kind"], string> = { loop: "loop", compound: "sub-circuit", stage: "stage" }

export function CircuitViewport({
  contentW,
  contentH,
  regions = [],
  onUnpackRegion,
  onTapContent,
  className,
  children,
}: {
  contentW: number
  contentH: number
  regions?: CircuitRegion[]
  onUnpackRegion?: (region: CircuitRegion) => void
  /** Smart tap at content coordinates; return true when handled so the underlying click is suppressed. */
  onTapContent?: (x: number, y: number, effScale: number) => boolean
  className?: string
  children: (view: CircuitViewportRender) => React.ReactNode
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const pctRef = useRef<HTMLSpanElement>(null)
  const [size, setSize] = useState({ vw: 0, vh: 0 })
  const [unpackOpen, setUnpackOpen] = useState(false)
  const hudInset = HUD_H
  const fitScale =
    size.vw > 0 && size.vh > 0 && contentW > 0 && contentH > 0
      ? Math.max(0.02, Math.min(1, (size.vw - PAD * 2) / contentW, (size.vh - PAD * 2 - hudInset) / contentH))
      : 1
  const maxZoom = Math.max(4, 2.4 / Math.max(0.12, fitScale))

  const cam = useRef<Camera>({ z: 1, tx: 0, ty: 0 })
  const [committedZ, setCommittedZ] = useState(1)
  const [lod, setLod] = useState<CircuitLod>(() => lodForScale(fitScale))
  const live = useRef({ fit: fitScale, renderScale: fitScale, maxZoom, vw: 0, vh: 0, contentW, contentH, lod })
  live.current.fit = fitScale
  live.current.maxZoom = maxZoom
  live.current.vw = size.vw
  live.current.vh = size.vh
  live.current.contentW = contentW
  live.current.contentH = contentH
  live.current.renderScale = fitScale * committedZ
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const anim = useRef<number | null>(null)

  const clampCam = useCallback((c: Camera): Camera => {
    const { fit, vw, vh, contentW: cw0, contentH: ch0, maxZoom: mz } = live.current
    const z = clampNum(c.z, 1, mz)
    const eff = fit * z
    const cw = cw0 * eff
    const ch = ch0 * eff
    const availH = vh - hudInset
    const tx = cw <= vw - PAD * 2 ? (vw - cw) / 2 : clampNum(c.tx, vw - cw - EDGE, EDGE)
    const ty = ch <= availH - PAD * 2 ? (availH - ch) / 2 : clampNum(c.ty, availH - ch - EDGE, EDGE)
    return { z, tx, ty }
  }, [hudInset])

  const apply = useCallback(() => {
    const el = innerRef.current
    const { fit, renderScale } = live.current
    const { z, tx, ty } = cam.current
    const eff = fit * z
    if (el) el.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${eff / Math.max(1e-4, renderScale)})`
    if (pctRef.current) pctRef.current.textContent = `${Math.round(eff * 100)}%`
    const next = lodForScale(eff)
    if (next !== live.current.lod) {
      live.current.lod = next
      setLod(next)
    }
  }, [])

  const scheduleCommit = useCallback(() => {
    if (commitTimer.current) clearTimeout(commitTimer.current)
    commitTimer.current = setTimeout(() => {
      commitTimer.current = null
      setCommittedZ(cam.current.z)
    }, COMMIT_MS)
  }, [])

  const setCam = useCallback(
    (c: Camera, commit = true) => {
      cam.current = clampCam(c)
      apply()
      if (commit) scheduleCommit()
    },
    [apply, clampCam, scheduleCommit],
  )

  const stopAnim = () => {
    if (anim.current !== null) cancelAnimationFrame(anim.current)
    anim.current = null
  }

  const animateTo = useCallback(
    (target: Camera, ms = 240) => {
      stopAnim()
      const from = { ...cam.current }
      const to = clampCam(target)
      const t0 = performance.now()
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / ms)
        const k = easeOut(t)
        cam.current = { z: from.z + (to.z - from.z) * k, tx: from.tx + (to.tx - from.tx) * k, ty: from.ty + (to.ty - from.ty) * k }
        apply()
        if (t < 1) anim.current = requestAnimationFrame(step)
        else {
          anim.current = null
          scheduleCommit()
        }
      }
      anim.current = requestAnimationFrame(step)
    },
    [apply, clampCam, scheduleCommit],
  )

  /** Camera that puts zoom `z` with the content point under viewport point (px, py) staying put. */
  const zoomAround = (z: number, px: number, py: number, base: Camera = cam.current): Camera => {
    const { fit, maxZoom: mz } = live.current
    const nz = clampNum(z, 1, mz)
    const eff = fit * base.z
    const cx = (px - base.tx) / eff
    const cy = (py - base.ty) / eff
    return { z: nz, tx: px - cx * fit * nz, ty: py - cy * fit * nz }
  }

  const fullZoom = () => Math.min(live.current.maxZoom, Math.max(2.2, 0.9 / Math.max(0.02, live.current.fit)))

  const toggleZoomAt = (px: number, py: number) => {
    if (cam.current.z > 1.02) animateTo({ z: 1, tx: 0, ty: 0 })
    else animateTo(zoomAround(fullZoom(), px, py))
  }

  const stepZoom = (factor: number) => {
    const { vw, vh } = live.current
    animateTo(zoomAround(cam.current.z * factor, vw / 2, (vh - hudInset) / 2), 200)
  }

  // Measure viewport
  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el) return
    const measure = () => setSize({ vw: Math.floor(el.clientWidth), vh: Math.floor(el.clientHeight) })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Re-clamp and re-apply after every layout-affecting render (resize, new content, committed render scale)
  useLayoutEffect(() => {
    cam.current = clampCam(cam.current)
    apply()
  }, [size.vw, size.vh, contentW, contentH, committedZ, fitScale, apply, clampCam])

  useEffect(
    () => () => {
      stopAnim()
      if (commitTimer.current) clearTimeout(commitTimer.current)
    },
    [],
  )

  // Gesture handling (native listeners so we can preventDefault on iOS touch / gesture events)
  const tapRef = useRef(onTapContent)
  tapRef.current = onTapContent
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const inHud = (t: EventTarget | null) => t instanceof Element && !!t.closest("[data-viewport-hud]")
    const local = (clientX: number, clientY: number) => {
      const r = host.getBoundingClientRect()
      return { x: clientX - r.left, y: clientY - r.top }
    }

    type Mode =
      | { kind: "idle" }
      | { kind: "maybe"; x0: number; y0: number; start: Camera }
      | { kind: "pan"; x0: number; y0: number; start: Camera }
      | { kind: "pinch"; d0: number; start: Camera; cx: number; cy: number }
      | { kind: "settle" }
    let mode: Mode = { kind: "idle" }
    let lastTap: { t: number; x: number; y: number } | null = null
    let lastTouchEnd = 0
    let suppressClickUntil = 0
    let pendingTap: ReturnType<typeof setTimeout> | null = null
    let replaying = false

    const pannable = () => {
      const { fit, vw, vh, contentW: cw, contentH: ch } = live.current
      const eff = fit * cam.current.z
      return cam.current.z > 1.02 || cw * eff > vw || ch * eff > vh - hudInset
    }

    const startPinch = (e: TouchEvent) => {
      const [a, b] = [e.touches[0], e.touches[1]]
      const m = local((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
      const eff = live.current.fit * cam.current.z
      mode = {
        kind: "pinch",
        d0: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
        start: { ...cam.current },
        cx: (m.x - cam.current.tx) / eff,
        cy: (m.y - cam.current.ty) / eff,
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      if (inHud(e.target)) return
      stopAnim()
      if (pendingTap && e.touches.length > 1) {
        clearTimeout(pendingTap)
        pendingTap = null
      }
      if (e.touches.length >= 2) {
        e.preventDefault()
        startPinch(e)
      } else if (e.touches.length === 1) {
        const p = local(e.touches[0].clientX, e.touches[0].clientY)
        mode = { kind: "maybe", x0: p.x, y0: p.y, start: { ...cam.current } }
      }
    }

    const onTouchMove = (e: TouchEvent) => {
      if (mode.kind === "pinch" && e.touches.length >= 2) {
        e.preventDefault()
        const [a, b] = [e.touches[0], e.touches[1]]
        const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
        const m = local((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
        const { fit, maxZoom: mz } = live.current
        const z = clampNum(mode.start.z * (d / mode.d0), 1, mz)
        setCam({ z, tx: m.x - mode.cx * fit * z, ty: m.y - mode.cy * fit * z })
        return
      }
      if ((mode.kind === "maybe" || mode.kind === "pan") && e.touches.length === 1) {
        const p = local(e.touches[0].clientX, e.touches[0].clientY)
        const dx = p.x - mode.x0
        const dy = p.y - mode.y0
        if (mode.kind === "maybe" && Math.hypot(dx, dy) > TAP_SLOP) mode = pannable() ? { ...mode, kind: "pan" } : { kind: "settle" }
        if (mode.kind === "pan") {
          e.preventDefault()
          setCam({ z: mode.start.z, tx: mode.start.tx + dx, ty: mode.start.ty + dy })
        }
      } else if (mode.kind === "settle") {
        e.preventDefault()
      }
    }

    const onTouchEnd = (e: TouchEvent) => {
      lastTouchEnd = performance.now()
      if (mode.kind === "pinch") {
        if (e.touches.length === 1) {
          const p = local(e.touches[0].clientX, e.touches[0].clientY)
          mode = { kind: "pan", x0: p.x, y0: p.y, start: { ...cam.current } }
        } else if (e.touches.length === 0) mode = { kind: "idle" }
        suppressClickUntil = lastTouchEnd + 400
        return
      }
      if (e.touches.length > 0) return
      if (mode.kind === "maybe" && e.changedTouches.length === 1) {
        const p = local(e.changedTouches[0].clientX, e.changedTouches[0].clientY)
        if (lastTap && lastTouchEnd - lastTap.t < DOUBLE_TAP_MS && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) {
          e.preventDefault()
          lastTap = null
          if (pendingTap) clearTimeout(pendingTap)
          pendingTap = null
          suppressClickUntil = lastTouchEnd + 450
          toggleZoomAt(p.x, p.y)
        } else {
          lastTap = { t: lastTouchEnd, x: p.x, y: p.y }
        }
      } else {
        suppressClickUntil = lastTouchEnd + 350
      }
      mode = { kind: "idle" }
    }

    const onTouchCancel = () => {
      mode = { kind: "idle" }
    }

    const handleTapAt = (clientX: number, clientY: number): boolean => {
      const cb = tapRef.current
      if (!cb) return false
      const p = local(clientX, clientY)
      const eff = live.current.fit * cam.current.z
      return cb((p.x - cam.current.tx) / eff, (p.y - cam.current.ty) / eff, eff)
    }

    // Capture-phase click: smart tap routing, drag suppression, and delayed single-tap so double-tap can zoom.
    const onClickCapture = (e: MouseEvent) => {
      if (replaying || inHud(e.target)) return
      const now = performance.now()
      if (now < suppressClickUntil) {
        e.stopPropagation()
        e.preventDefault()
        return
      }
      const fromTouch = now - lastTouchEnd < 700
      if (!fromTouch) {
        if (handleTapAt(e.clientX, e.clientY)) {
          e.stopPropagation()
          e.preventDefault()
        }
        return
      }
      e.stopPropagation()
      e.preventDefault()
      const target = e.target
      const { clientX, clientY } = e
      if (pendingTap) clearTimeout(pendingTap)
      pendingTap = setTimeout(() => {
        pendingTap = null
        if (handleTapAt(clientX, clientY)) return
        if (!(target instanceof Element) || !target.isConnected) return
        replaying = true
        try {
          target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX, clientY, view: window }))
        } finally {
          replaying = false
        }
      }, DOUBLE_TAP_MS)
    }

    const onGesture = (e: Event) => e.preventDefault()

    const onWheel = (e: WheelEvent) => {
      if (inHud(e.target)) return
      const p = local(e.clientX, e.clientY)
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        stopAnim()
        const unit = e.deltaMode === 1 ? 16 : 1
        setCam(zoomAround(cam.current.z * Math.exp(-e.deltaY * unit * 0.0045), p.x, p.y))
      } else if (pannable()) {
        e.preventDefault()
        stopAnim()
        setCam({ ...cam.current, tx: cam.current.tx - e.deltaX, ty: cam.current.ty - e.deltaY })
      }
    }

    let drag: { x0: number; y0: number; start: Camera; moved: boolean } | null = null
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0 || inHud(e.target) || !pannable()) return
      drag = { x0: e.clientX, y0: e.clientY, start: { ...cam.current }, moved: false }
      window.addEventListener("pointermove", onPointerMove)
      window.addEventListener("pointerup", onPointerUp)
    }
    const onPointerMove = (e: PointerEvent) => {
      if (!drag) return
      const dx = e.clientX - drag.x0
      const dy = e.clientY - drag.y0
      if (!drag.moved && Math.hypot(dx, dy) < 4) return
      drag.moved = true
      host.style.cursor = "grabbing"
      setCam({ z: drag.start.z, tx: drag.start.tx + dx, ty: drag.start.ty + dy })
    }
    const onPointerUp = () => {
      if (drag?.moved) suppressClickUntil = performance.now() + 60
      drag = null
      host.style.cursor = ""
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", onPointerUp)
    }

    const onDblClick = (e: MouseEvent) => {
      if (inHud(e.target) || performance.now() - lastTouchEnd < 700) return
      const t = e.target
      if (t instanceof Element && t.closest("[role='button']")) return
      const p = local(e.clientX, e.clientY)
      toggleZoomAt(p.x, p.y)
    }

    const opts = { passive: false } as const
    host.addEventListener("touchstart", onTouchStart, opts)
    host.addEventListener("touchmove", onTouchMove, opts)
    host.addEventListener("touchend", onTouchEnd, opts)
    host.addEventListener("touchcancel", onTouchCancel, opts)
    host.addEventListener("gesturestart", onGesture, opts)
    host.addEventListener("gesturechange", onGesture, opts)
    host.addEventListener("gestureend", onGesture, opts)
    host.addEventListener("wheel", onWheel, opts)
    host.addEventListener("click", onClickCapture, true)
    host.addEventListener("pointerdown", onPointerDown)
    host.addEventListener("dblclick", onDblClick)
    return () => {
      if (pendingTap) clearTimeout(pendingTap)
      host.removeEventListener("touchstart", onTouchStart)
      host.removeEventListener("touchmove", onTouchMove)
      host.removeEventListener("touchend", onTouchEnd)
      host.removeEventListener("touchcancel", onTouchCancel)
      host.removeEventListener("gesturestart", onGesture)
      host.removeEventListener("gesturechange", onGesture)
      host.removeEventListener("gestureend", onGesture)
      host.removeEventListener("wheel", onWheel)
      host.removeEventListener("click", onClickCapture, true)
      host.removeEventListener("pointerdown", onPointerDown)
      host.removeEventListener("dblclick", onDblClick)
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", onPointerUp)
    }
    // Handlers read live values through refs; rebinding per render would drop in-flight gestures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hudInset])

  const renderScale = fitScale * committedZ
  const zoomed = committedZ > 1.02
  const ready = size.vw > 0 && size.vh > 0

  return (
    <div
      ref={hostRef}
      className={cn("relative min-h-0 flex-1 overflow-hidden select-none", className)}
      style={{ touchAction: "none", WebkitUserSelect: "none" }}
      data-circuit-viewport
    >
      {ready && (
        <div
          ref={innerRef}
          className="absolute top-0 left-0 origin-top-left will-change-transform"
          style={{ width: Math.ceil(contentW * renderScale), height: Math.ceil(contentH * renderScale) }}
        >
          {children({ lod, renderScale, fitScale })}
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-0 bottom-2.5 flex justify-center" data-viewport-hud>
        <div className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-border/50 bg-background/70 p-0.5 font-mono text-[11px] text-muted-foreground shadow-sm backdrop-blur-md supports-[backdrop-filter]:bg-background/55">
          <button
            type="button"
            onClick={() => stepZoom(1 / 1.6)}
            disabled={!zoomed}
            className="inline-flex size-7 items-center justify-center rounded-full transition-colors hover:text-foreground disabled:opacity-35"
            title="Zoom out"
            aria-label="Zoom out"
          >
            <Minus className="size-3.5" />
          </button>
          {zoomed ? (
            <button
              type="button"
              onClick={() => animateTo({ z: 1, tx: 0, ty: 0 })}
              className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 transition-colors hover:text-foreground"
              title="Fit whole circuit"
            >
              <span className="text-foreground">Fit</span>
              <span ref={pctRef} className="tabular-nums text-muted-foreground/80" />
            </button>
          ) : (
            <span className="px-1.5 text-[10px] text-muted-foreground/70">{lod === "full" ? "fit" : lod}</span>
          )}
          <button
            type="button"
            onClick={() => stepZoom(1.6)}
            className="inline-flex size-7 items-center justify-center rounded-full transition-colors hover:text-foreground"
            title="Zoom in"
            aria-label="Zoom in"
          >
            <Plus className="size-3.5" />
          </button>
          {regions.length > 0 && onUnpackRegion && (
            <>
              <span aria-hidden className="mx-0.5 h-4 w-px bg-border/70" />
              <Popover open={unpackOpen} onOpenChange={setUnpackOpen}>
                <PopoverTrigger asChild>
                  <button type="button" className="inline-flex h-7 items-center rounded-full px-2.5 text-foreground/85 transition-colors hover:text-foreground">
                    Unpack ({regions.length})
                  </button>
                </PopoverTrigger>
                <PopoverContent side="top" align="center" className="w-80 max-w-[calc(100vw-1.5rem)] p-1">
                  <div className="max-h-[50dvh] overflow-y-auto overscroll-contain">
                    {regions.map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setUnpackOpen(false)
                          onUnpackRegion(r)
                        }}
                        className="flex w-full flex-col items-start gap-0.5 rounded-md px-2.5 py-2 text-left font-mono transition-colors hover:bg-muted/70"
                      >
                        <span className="flex w-full items-baseline gap-2">
                          <span className="truncate text-xs font-medium text-foreground">{r.title}</span>
                          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground/70">{KIND_LABEL[r.kind]}</span>
                        </span>
                        {r.signature && <span className="truncate text-[10.5px] text-muted-foreground">{r.signature}</span>}
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
