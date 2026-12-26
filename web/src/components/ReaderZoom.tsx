// Smooth pinch, double-tap, Ctrl/Cmd-wheel, and +/- zoom controls for Library PDFs, images, and reading docs.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Minus, Plus, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"

const scrollerOf = (el: Element | null) => el?.closest<HTMLElement>("[data-scroll]") ?? undefined
const clampZoom = (z: number, min = 0.75, max = 4) => Math.round(Math.max(min, Math.min(max, z)) * 100) / 100
const isInteractive = (t: EventTarget | null) =>
  t instanceof Element && !!t.closest('button, a, input, textarea, select, [role="button"], [data-radix-popper-content-wrapper]')

type Anchor = { relX: number; relY: number; rectLeft: number; rectTop: number }

export function useReaderZoom({ min = 0.75, max = 4, doubleTapTo = 2 }: { min?: number; max?: number; doubleTapTo?: number } = {}) {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const targetRef = useRef<HTMLElement | null>(null)
  const ref = useCallback((node: HTMLElement | null) => {
    targetRef.current = node
    setTarget(node)
  }, [])
  const [zoom, setZoom] = useState(1)
  const [settledZoom, setSettledZoom] = useState(1)
  const zoomRef = useRef(1)
  zoomRef.current = zoom
  const settleTimer = useRef(0)
  const anchorRef = useRef<Anchor | null>(null)

  const applyZoom = useCallback(
    (nextRaw: number, focal?: { clientX: number; clientY: number }, lockedRel?: { relX: number; relY: number }) => {
      const prev = zoomRef.current
      const next = clampZoom(nextRaw, min, max)
      if (Math.abs(next - prev) < 0.005) return
      const sc = scrollerOf(targetRef.current)
      if (sc) {
        const rect = sc.getBoundingClientRect()
        const rectLeft = focal ? focal.clientX - rect.left : sc.clientWidth / 2
        const rectTop = focal ? focal.clientY - rect.top : sc.clientHeight / 2
        const relX = lockedRel ? lockedRel.relX : (sc.scrollLeft + rectLeft) / Math.max(1, sc.scrollWidth)
        const relY = lockedRel ? lockedRel.relY : (sc.scrollTop + rectTop) / Math.max(1, sc.scrollHeight)
        anchorRef.current = { relX, relY, rectLeft, rectTop }
      }
      zoomRef.current = next
      setZoom(next)
      clearTimeout(settleTimer.current)
      settleTimer.current = window.setTimeout(() => setSettledZoom(next), 160)
    },
    [min, max],
  )

  useLayoutEffect(() => {
    const a = anchorRef.current
    const sc = scrollerOf(targetRef.current)
    if (!a || !sc) return
    anchorRef.current = null
    sc.scrollLeft = Math.max(0, a.relX * sc.scrollWidth - a.rectLeft)
    sc.scrollTop = Math.max(0, a.relY * sc.scrollHeight - a.rectTop)
  }, [zoom])

  useEffect(() => () => clearTimeout(settleTimer.current), [])

  useEffect(() => {
    if (!target) return
    const listenEl = scrollerOf(target) ?? target
    let pinchStartDist = 0
    let pinchStartZoom = 1
    let pinchRel: { relX: number; relY: number } | null = null
    let tapDownAt = 0
    let tapDownPos = { x: 0, y: 0 }
    let tapMoved = false
    let tapIgnored = false
    let lastTapAt = 0
    let lastTapPos = { x: 0, y: 0 }

    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
    const mid = (t: TouchList) => ({ clientX: (t[0].clientX + t[1].clientX) / 2, clientY: (t[0].clientY + t[1].clientY) / 2 })

    const startPinch = (touches: TouchList) => {
      pinchStartDist = dist(touches)
      pinchStartZoom = zoomRef.current
      const sc = scrollerOf(target)
      if (sc) {
        const m = mid(touches)
        const rect = sc.getBoundingClientRect()
        pinchRel = {
          relX: (sc.scrollLeft + (m.clientX - rect.left)) / Math.max(1, sc.scrollWidth),
          relY: (sc.scrollTop + (m.clientY - rect.top)) / Math.max(1, sc.scrollHeight),
        }
      } else {
        pinchRel = null
      }
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        tapMoved = true
        lastTapAt = 0
        startPinch(e.touches)
        if (e.cancelable) e.preventDefault()
      } else if (e.touches.length === 1) {
        const t = e.touches[0]
        tapDownAt = Date.now()
        tapDownPos = { x: t.clientX, y: t.clientY }
        tapMoved = false
        tapIgnored = isInteractive(e.target)
      }
    }
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        if (e.cancelable) e.preventDefault()
        if (pinchStartDist <= 10) startPinch(e.touches)
        if (pinchStartDist > 10) {
          applyZoom(pinchStartZoom * (dist(e.touches) / pinchStartDist), mid(e.touches), pinchRel ?? undefined)
        }
      } else if (e.touches.length === 1 && !tapMoved) {
        const t = e.touches[0]
        if (Math.hypot(t.clientX - tapDownPos.x, t.clientY - tapDownPos.y) > 12) tapMoved = true
      }
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchStartDist = 0
        pinchRel = null
      }
      if (e.touches.length === 0 && !tapMoved && !tapIgnored && Date.now() - tapDownAt < 250 && e.changedTouches.length === 1) {
        const now = Date.now()
        const t = e.changedTouches[0]
        if (now - lastTapAt < 300 && Math.hypot(t.clientX - lastTapPos.x, t.clientY - lastTapPos.y) < 36) {
          lastTapAt = 0
          const next = zoomRef.current > 1.15 ? 1 : doubleTapTo
          applyZoom(next, { clientX: t.clientX, clientY: t.clientY })
          if (e.cancelable) e.preventDefault()
        } else {
          lastTapAt = now
          lastTapPos = { x: t.clientX, y: t.clientY }
        }
      }
    }
    const onTouchCancel = () => {
      pinchStartDist = 0
      pinchRel = null
      tapMoved = true
    }
    // Keep WebKit's native viewport pinch from racing our custom crisp reader zoom on iOS.
    const onGesture = (e: Event) => {
      if (e.cancelable) e.preventDefault()
    }
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      applyZoom(zoomRef.current * Math.exp(-e.deltaY * 0.008), { clientX: e.clientX, clientY: e.clientY })
    }

    listenEl.addEventListener("touchstart", onTouchStart, { passive: false })
    listenEl.addEventListener("touchmove", onTouchMove, { passive: false })
    listenEl.addEventListener("touchend", onTouchEnd, { passive: false })
    listenEl.addEventListener("touchcancel", onTouchCancel, { passive: true })
    listenEl.addEventListener("gesturestart", onGesture, { passive: false })
    listenEl.addEventListener("gesturechange", onGesture, { passive: false })
    listenEl.addEventListener("wheel", onWheel, { passive: false })
    return () => {
      listenEl.removeEventListener("touchstart", onTouchStart)
      listenEl.removeEventListener("touchmove", onTouchMove)
      listenEl.removeEventListener("touchend", onTouchEnd)
      listenEl.removeEventListener("touchcancel", onTouchCancel)
      listenEl.removeEventListener("gesturestart", onGesture)
      listenEl.removeEventListener("gesturechange", onGesture)
      listenEl.removeEventListener("wheel", onWheel)
    }
  }, [applyZoom, doubleTapTo, target])

  return {
    ref,
    targetRef,
    zoom,
    settledZoom,
    zoomIn: () => applyZoom(zoomRef.current * 1.25),
    zoomOut: () => applyZoom(zoomRef.current / 1.25),
    resetZoom: () => applyZoom(1),
  }
}

export function ZoomControls({ zoom, onOut, onIn, onReset }: { zoom: number; onOut: () => void; onIn: () => void; onReset: () => void }) {
  return (
    <div className="flex items-center justify-between gap-1.5">
      <span className="text-xs text-muted-foreground">Zoom</span>
      <div className="flex items-center gap-1">
        <Button type="button" variant="outline" size="icon" className="size-7" onClick={onOut} aria-label="Zoom out" title="Zoom out">
          <Minus className="size-3.5" />
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-7 min-w-12 px-1.5 text-xs tabular-nums" onClick={onReset} title="Reset zoom">
          {Math.round(zoom * 100)}%
        </Button>
        <Button type="button" variant="outline" size="icon" className="size-7" onClick={onIn} aria-label="Zoom in" title="Zoom in">
          <Plus className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

export function ZoomResetButton({ onReset }: { onReset: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      onClick={onReset}
      title="Reset zoom"
      aria-label="Reset zoom"
      className="pointer-events-auto size-8 rounded-full bg-background/85 text-muted-foreground shadow-sm backdrop-blur"
    >
      <RotateCcw className="size-3.5" />
    </Button>
  )
}
