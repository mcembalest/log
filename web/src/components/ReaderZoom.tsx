// Smooth pinch, double-tap, Ctrl/Cmd-wheel, and +/- zoom controls for Ref PDFs, images, and reading docs.
import { useCallback, useEffect, useRef, useState } from "react"
import { Minus, Plus, RotateCcw } from "lucide-react"
import { Button } from "@/components/ui/button"

const scrollerOf = (el: Element | null) => el?.closest<HTMLElement>("[data-scroll]") ?? undefined
const clampZoom = (z: number, min = 0.75, max = 4) => Math.round(Math.max(min, Math.min(max, z)) * 100) / 100

export function useReaderZoom(
  targetRef: React.RefObject<HTMLElement | null>,
  { min = 0.75, max = 4, doubleTapTo = 2 }: { min?: number; max?: number; doubleTapTo?: number } = {},
) {
  const [zoom, setZoom] = useState(1)
  const [settledZoom, setSettledZoom] = useState(1)
  const zoomRef = useRef(1)
  zoomRef.current = zoom
  const settleTimer = useRef(0)

  const applyZoom = useCallback(
    (nextRaw: number, focal?: { clientX: number; clientY: number }) => {
      const prev = zoomRef.current
      const next = clampZoom(nextRaw, min, max)
      if (Math.abs(next - prev) < 0.005) return
      const sc = scrollerOf(targetRef.current)
      let relX = 0.5
      let relY = 0.5
      let rectLeft = 0
      let rectTop = 0
      if (sc && focal) {
        const rect = sc.getBoundingClientRect()
        rectLeft = focal.clientX - rect.left
        rectTop = focal.clientY - rect.top
        relX = (sc.scrollLeft + rectLeft) / Math.max(1, sc.scrollWidth)
        relY = (sc.scrollTop + rectTop) / Math.max(1, sc.scrollHeight)
      } else if (sc) {
        rectLeft = sc.clientWidth / 2
        rectTop = sc.clientHeight / 2
        relX = (sc.scrollLeft + rectLeft) / Math.max(1, sc.scrollWidth)
        relY = (sc.scrollTop + rectTop) / Math.max(1, sc.scrollHeight)
      }
      zoomRef.current = next
      setZoom(next)
      clearTimeout(settleTimer.current)
      settleTimer.current = window.setTimeout(() => setSettledZoom(next), 160)
      if (sc) {
        requestAnimationFrame(() => {
          sc.scrollLeft = Math.max(0, relX * sc.scrollWidth - rectLeft)
          sc.scrollTop = Math.max(0, relY * sc.scrollHeight - rectTop)
        })
      }
    },
    [min, max, targetRef],
  )

  useEffect(() => () => clearTimeout(settleTimer.current), [])

  useEffect(() => {
    const el = targetRef.current
    if (!el) return
    let pinchStartDist = 0
    let pinchStartZoom = 1
    let lastTapAt = 0
    let lastTapPos = { x: 0, y: 0 }

    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
    const mid = (t: TouchList) => ({ clientX: (t[0].clientX + t[1].clientX) / 2, clientY: (t[0].clientY + t[1].clientY) / 2 })

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinchStartDist = dist(e.touches)
        pinchStartZoom = zoomRef.current
        e.preventDefault()
      } else if (e.touches.length === 1) {
        const now = Date.now()
        const t = e.touches[0]
        if (now - lastTapAt < 300 && Math.hypot(t.clientX - lastTapPos.x, t.clientY - lastTapPos.y) < 36) {
          lastTapAt = 0
          const target = zoomRef.current > 1.15 ? 1 : doubleTapTo
          applyZoom(target, { clientX: t.clientX, clientY: t.clientY })
          e.preventDefault()
        } else {
          lastTapAt = now
          lastTapPos = { x: t.clientX, y: t.clientY }
        }
      }
    }
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && pinchStartDist > 10) {
        e.preventDefault()
        applyZoom(pinchStartZoom * (dist(e.touches) / pinchStartDist), mid(e.touches))
      }
    }
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinchStartDist = 0
    }
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      applyZoom(zoomRef.current * Math.exp(-e.deltaY * 0.008), { clientX: e.clientX, clientY: e.clientY })
    }

    el.addEventListener("touchstart", onTouchStart, { passive: false })
    el.addEventListener("touchmove", onTouchMove, { passive: false })
    el.addEventListener("touchend", onTouchEnd, { passive: true })
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => {
      el.removeEventListener("touchstart", onTouchStart)
      el.removeEventListener("touchmove", onTouchMove)
      el.removeEventListener("touchend", onTouchEnd)
      el.removeEventListener("wheel", onWheel)
    }
  }, [applyZoom, doubleTapTo, targetRef])

  return {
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
