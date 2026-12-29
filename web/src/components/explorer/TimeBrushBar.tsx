// Smooth 60fps interactive Time Brush Slider + Linear↔Flex Squeeze control for Topos Timeline.
// Supports mouse, trackpad pinch/scroll, touch dragging (left handle, right handle, center slide,
// outside-window range paint), double-click reset, and keyboard nudge/zoom.
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react"
import { RotateCcw } from "lucide-react"
import {
  MIN_WINDOW_SPAN_MS,
  presetSlicesForSpan,
  slideTimeWindow,
  zoomTimeWindow,
  type ActivityBin,
  type TimeWindow,
  type TimeWindowLod,
} from "@/components/explorer/sheaf-query"
import { fmtElapsed } from "@/components/explorer/visual-grammar"
import { cn } from "@/lib/utils"

type DragMode = "move" | "left" | "right" | "create"

interface DragState {
  mode: DragMode
  pointerId: number
  startX: number
  anchorMs: number
  orig: TimeWindow
  width: number
}

function fmtStamp(ms: number, totalSpanMs: number): string {
  const d = new Date(ms)
  if (totalSpanMs <= 36 * 3_600_000) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  }
  if (totalSpanMs > 14 * 86_400_000) {
    return d.toLocaleDateString([], { month: "short", day: "numeric" })
  }
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
}

export function TimeBrushBar({
  bounds,
  window: win,
  bins,
  warp,
  daily = false,
  lod,
  hydrating = false,
  onChange,
  onCommit,
  onWarpChange,
  onWarpCommit,
  onReset,
}: {
  bounds: TimeWindow
  window: TimeWindow
  bins: ActivityBin[]
  warp: number
  /** Daily counts have one bar per day and no time squeeze. */
  daily?: boolean
  lod?: TimeWindowLod
  hydrating?: boolean
  onChange: (next: TimeWindow) => void
  onCommit?: (next: TimeWindow) => void
  onWarpChange: (nextWarp: number) => void
  onWarpCommit?: (nextWarp: number) => void
  onReset: () => void
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const latestWinRef = useRef<TimeWindow>(win)
  latestWinRef.current = win
  const [dragging, setDragging] = useState<DragMode | null>(null)

  const totalSpan = Math.max(MIN_WINDOW_SPAN_MS, bounds.end - bounds.start)
  const winSpan = Math.max(MIN_WINDOW_SPAN_MS, win.end - win.start)
  const isZoomed = winSpan < totalSpan * 0.992
  const leftPct = Math.max(0, Math.min(100, ((win.start - bounds.start) / totalSpan) * 100))
  const rightPct = Math.max(leftPct, Math.min(100, ((win.end - bounds.start) / totalSpan) * 100))
  const widthPct = Math.max(1.2, rightPct - leftPct)
  const maxBin = Math.max(1, ...bins.map((b) => b.total))

  const xToTime = useCallback(
    (clientX: number, rect: DOMRect) => {
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)))
      return bounds.start + frac * totalSpan
    },
    [bounds.start, totalSpan],
  )

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>, mode: DragMode) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width < 20) return
    e.preventDefault()
    e.stopPropagation()
    trackRef.current?.setPointerCapture(e.pointerId)
    const anchorMs = xToTime(e.clientX, rect)
    dragRef.current = {
      mode,
      pointerId: e.pointerId,
      startX: e.clientX,
      anchorMs,
      orig: { ...win },
      width: rect.width,
    }
    setDragging(mode)
    if (mode === "create") {
      const initSpan = Math.min(totalSpan * 0.12, Math.max(MIN_WINDOW_SPAN_MS, totalSpan * 0.04))
      const next = {
        start: Math.max(bounds.start, Math.round(anchorMs - initSpan / 2)),
        end: Math.min(bounds.end, Math.round(anchorMs + initSpan / 2)),
      }
      latestWinRef.current = next
      onChange(next)
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const ds = dragRef.current
    if (!ds || ds.pointerId !== e.pointerId) return
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width < 20) return

    const dxMs = ((e.clientX - ds.startX) / ds.width) * totalSpan
    let next: TimeWindow

    if (ds.mode === "move") {
      next = slideTimeWindow(ds.orig, dxMs, bounds)
    } else if (ds.mode === "left") {
      const start = Math.max(bounds.start, Math.min(ds.orig.end - MIN_WINDOW_SPAN_MS, Math.round(ds.orig.start + dxMs)))
      next = { start, end: ds.orig.end }
    } else if (ds.mode === "right") {
      const end = Math.min(bounds.end, Math.max(ds.orig.start + MIN_WINDOW_SPAN_MS, Math.round(ds.orig.end + dxMs)))
      next = { start: ds.orig.start, end }
    } else {
      const curMs = xToTime(e.clientX, rect)
      const lo = Math.min(ds.anchorMs, curMs)
      const hi = Math.max(ds.anchorMs, curMs)
      if (hi - lo < MIN_WINDOW_SPAN_MS) {
        next = {
          start: Math.max(bounds.start, Math.round(lo)),
          end: Math.min(bounds.end, Math.round(lo + MIN_WINDOW_SPAN_MS)),
        }
      } else {
        next = { start: Math.round(lo), end: Math.round(hi) }
      }
    }
    latestWinRef.current = next
    onChange(next)
  }

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const ds = dragRef.current
    if (!ds || ds.pointerId !== e.pointerId) return
    try {
      trackRef.current?.releasePointerCapture(e.pointerId)
    } catch {
      // ignore if already released
    }
    dragRef.current = null
    setDragging(null)
    onCommit?.(latestWinRef.current)
  }

  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width < 20) return
    e.preventDefault()
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
      const delta = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / rect.width
      const next = slideTimeWindow(win, delta * winSpan * 0.85, bounds)
      onChange(next)
      onCommit?.(next)
    } else {
      const anchor = xToTime(e.clientX, rect)
      const factor = Math.exp(e.deltaY * 0.0022)
      const next = zoomTimeWindow(win, anchor, factor, bounds)
      onChange(next)
      onCommit?.(next)
    }
  }

  const applyTrailingPreset = (ms: number) => {
    const span = Math.min(totalSpan, ms)
    const next = { start: Math.round(bounds.end - span), end: bounds.end }
    onChange(next)
    onCommit?.(next)
  }

  const warpPct = Math.round(Math.max(0, Math.min(1, warp)) * 100)

  return (
    <div
      className={cn(
        "flex flex-col gap-1 border-b border-border/70 bg-muted/20 px-2.5 py-1 sm:gap-1.5 sm:px-4 sm:py-1.5",
      )}
      data-time-brush-bar
    >
      {/* Top micro-row: active window readout + quick slice buttons + Linear↔Flex squeeze slider */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] sm:gap-x-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-1.5">
          <span className="font-mono text-[10px] font-medium tabular-nums text-foreground sm:text-[10.5px]" data-time-window-label>
            {fmtStamp(win.start, totalSpan)} → {Math.abs(win.end - bounds.end) < 60_000 ? "now" : fmtStamp(win.end, totalSpan)}
          </span>
          <span className="rounded bg-muted px-1 py-0.5 font-mono text-[9.5px] tabular-nums text-muted-foreground sm:px-1.5 sm:text-[10px]">
            {fmtElapsed(winSpan)}
          </span>
          {lod && (
            <span
              className="hidden rounded border border-border/70 px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-wider text-muted-foreground sm:inline-flex"
              data-time-lod={lod}
              title={`Server detail level: ${lod}`}
            >
              {lod}
            </span>
          )}
          {hydrating && (
            <span className="font-mono text-[10px] text-muted-foreground animate-pulse" data-time-hydrating>
              refining…
            </span>
          )}
          <div className="ml-1 hidden items-center gap-1 sm:flex">
            {presetSlicesForSpan(totalSpan).map((p) => {
              const active = Math.abs(winSpan - p.ms) < p.ms * 0.08 && Math.abs(win.end - bounds.end) < 90_000
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyTrailingPreset(p.ms)}
                  className={cn(
                    "cursor-pointer rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                    active
                      ? "border-foreground/45 bg-foreground/10 font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:border-border hover:bg-background hover:text-foreground",
                  )}
                >
                  {p.label}
                </button>
              )
            })}
          </div>
          {isZoomed && (
            <button
              type="button"
              onClick={onReset}
              data-time-reset
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground hover:bg-muted"
              title="Reset to full window (double-click brush)"
            >
              <RotateCcw className="size-2.5" />
              <span>Full</span>
            </button>
          )}
        </div>

        {/* Continuous Linear ↔ Flex squeeze slider (fixed-width labels so the range track never shifts under the pointer) */}
        <div className={cn("flex shrink-0 items-center gap-1 sm:gap-1.5", daily && "hidden")} data-time-warp-control>
          <button
            type="button"
            onClick={() => {
              onWarpChange(0)
              onWarpCommit?.(0)
            }}
            className={cn(
              "shrink-0 cursor-pointer font-mono text-[10px] transition-colors",
              warp <= 0.05 ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
            title="Uniform clock scale"
          >
            Linear
          </button>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={warpPct}
            onChange={(e) => onWarpChange(Number(e.target.value) / 100)}
            onPointerUp={(e) => onWarpCommit?.(Number(e.currentTarget.value) / 100)}
            onKeyUp={(e) => onWarpCommit?.(Number(e.currentTarget.value) / 100)}
            onBlur={(e) => onWarpCommit?.(Number(e.currentTarget.value) / 100)}
            aria-label="Time squeeze between Linear clock and Flexible density scale"
            data-time-warp-slider
            className="h-1.5 w-14 shrink-0 cursor-pointer accent-foreground sm:w-24"
          />
          <button
            type="button"
            onClick={() => {
              onWarpChange(1)
              onWarpCommit?.(1)
            }}
            className={cn(
              "shrink-0 cursor-pointer font-mono text-[10px] transition-colors",
              warp >= 0.95 ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
            title="Compress idle gaps, expand active bursts"
          >
            Flex
          </button>
          <span
            className="hidden w-8 shrink-0 text-right font-mono text-[10px] tabular-nums text-muted-foreground sm:inline"
            data-time-warp-pct
          >
            {warpPct}%
          </span>
        </div>
      </div>

      {/* Interactive activity-wave brush slider */}
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label="Time range brush — drag window to slide, drag handles to squeeze, scroll to zoom"
        aria-valuemin={bounds.start}
        aria-valuemax={bounds.end}
        aria-valuenow={win.start}
        data-time-brush-track
        onPointerDown={(e) => startDrag(e, "create")}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={onReset}
        onWheel={onWheel}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault()
            const next = slideTimeWindow(win, -winSpan * 0.15, bounds)
            onChange(next)
            onCommit?.(next)
          } else if (e.key === "ArrowRight") {
            e.preventDefault()
            const next = slideTimeWindow(win, winSpan * 0.15, bounds)
            onChange(next)
            onCommit?.(next)
          } else if (e.key === "+" || e.key === "=") {
            e.preventDefault()
            const next = zoomTimeWindow(win, (win.start + win.end) / 2, 0.72, bounds)
            onChange(next)
            onCommit?.(next)
          } else if (e.key === "-") {
            e.preventDefault()
            const next = zoomTimeWindow(win, (win.start + win.end) / 2, 1.38, bounds)
            onChange(next)
            onCommit?.(next)
          } else if (e.key === "0") {
            e.preventDefault()
            onReset()
          }
        }}
        className={cn(
          "relative h-6 w-full touch-none select-none overflow-hidden rounded-md border border-border/80 bg-background/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-foreground/50 sm:h-8",
          dragging === "move" ? "cursor-grabbing" : dragging ? "cursor-ew-resize" : "cursor-crosshair",
        )}
      >
        {/* Activity density sparkline bars */}
        <svg viewBox={`0 0 ${Math.max(1, bins.length)} 28`} preserveAspectRatio="none" className="pointer-events-none h-full w-full">
          {bins.map((b, i) => {
            if (b.total <= 0) return null
            const h = Math.max(2, (b.total / maxBin) * 23)
            const inWin = b.end >= win.start && b.start <= win.end
            return (
              <rect
                key={i}
                x={i + 0.12}
                y={27 - h}
                width={0.76}
                height={h}
                rx={0.2}
                fill={
                  inWin
                    ? b.edges > 0
                      ? "var(--mesh-request)"
                      : b.workers > 0
                        ? "var(--mesh-support)"
                        : "var(--mesh-ink)"
                    : "var(--mesh-muted)"
                }
                fillOpacity={inWin ? (b.edges > 0 || b.workers > 0 ? 0.8 : 0.48) : 0.22}
              />
            )
          })}
        </svg>

        {/* Dimmed masks outside active brush window */}
        {leftPct > 0.2 && (
          <div
            className="pointer-events-none absolute inset-y-0 left-0 bg-background/60"
            style={{ width: `${leftPct}%` }}
          />
        )}
        {rightPct < 99.8 && (
          <div
            className="pointer-events-none absolute inset-y-0 right-0 bg-background/60"
            style={{ width: `${100 - rightPct}%` }}
          />
        )}

        {/* Active draggable window + left/right squeeze handles */}
        <div
          data-time-brush-window
          onPointerDown={(e) => startDrag(e, "move")}
          className={cn(
            "absolute inset-y-0 border-x-2 border-foreground/75 bg-foreground/[0.06] transition-colors",
            dragging === "move" ? "cursor-grabbing bg-foreground/[0.11]" : "cursor-grab hover:bg-foreground/[0.09]",
          )}
          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
        >
          {/* Left squeeze handle */}
          <div
            data-time-brush-handle="left"
            onPointerDown={(e) => startDrag(e, "left")}
            className="absolute inset-y-0 -left-2 flex w-4 cursor-ew-resize items-center justify-center"
            title="Drag to squeeze or extend start time"
          >
            <span className="h-3.5 w-1 rounded-full bg-foreground/80" />
          </div>
          {/* Right squeeze handle */}
          <div
            data-time-brush-handle="right"
            onPointerDown={(e) => startDrag(e, "right")}
            className="absolute inset-y-0 -right-2 flex w-4 cursor-ew-resize items-center justify-center"
            title="Drag to squeeze or extend end time"
          >
            <span className="h-3.5 w-1 rounded-full bg-foreground/80" />
          </div>
        </div>
      </div>
    </div>
  )
}
