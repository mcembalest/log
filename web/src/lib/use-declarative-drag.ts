// React pointer lifecycle hook for Declarative Dragging (`d.closest`, `d.between`, `d.vary`).
// Handles drag-distance threshold (preserving normal clicks/links), window pointer tracking,
// Escape-to-cancel, and optional coordinate conversion (e.g. client px -> SVG viewBox coordinates).
import { useCallback, useEffect, useRef, useState } from "react"
import type { CompiledDrag, DragFrame, DragSpec, Point } from "@/lib/declarative-drag"

export type ActiveDragSession<S, M = unknown> = {
  readonly meta: M
  readonly frame: DragFrame<S>
  readonly pointer: Point
}

export type StartDragOptions<S, M = unknown> = {
  readonly event: {
    readonly clientX: number
    readonly clientY: number
    readonly button?: number
    readonly pointerId?: number
  }
  readonly meta: M
  readonly originAnchor: Point
  readonly spec: DragSpec<S>
  /** Maps client coordinates into the spec's coordinate space (identity by default). */
  readonly toSpace?: (client: Point) => Point
  /** Minimum pointer movement (px in client space) before drag activates. Default 4px (0 for handles). */
  readonly thresholdPx?: number
  readonly onCommit?: (state: S, frame: DragFrame<S>, meta: M) => void
  readonly onCancel?: (meta: M) => void
}

export function useDeclarativeDrag<S, M = unknown>() {
  const [session, setSession] = useState<ActiveDragSession<S, M> | null>(null)
  const activeRef = useRef<{
    compiled: CompiledDrag<S>
    meta: M
    startClient: Point
    started: boolean
    thresholdPx: number
    toSpace: (client: Point) => Point
    lastFrame: DragFrame<S> | null
    onCommit?: (state: S, frame: DragFrame<S>, meta: M) => void
    onCancel?: (meta: M) => void
  } | null>(null)

  const cleanup = useCallback(() => {
    activeRef.current = null
    setSession(null)
  }, [])

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const cur = activeRef.current
      if (!cur) return
      if (!cur.started) {
        const moved = Math.hypot(e.clientX - cur.startClient.x, e.clientY - cur.startClient.y)
        if (moved < cur.thresholdPx) return
        cur.started = true
      }
      const pt = cur.toSpace({ x: e.clientX, y: e.clientY })
      const frame = cur.compiled.evaluate(pt)
      cur.lastFrame = frame
      cur.compiled.during?.(frame)
      setSession({ meta: cur.meta, frame, pointer: pt })
    }

    const onUp = (e: PointerEvent) => {
      const cur = activeRef.current
      if (!cur) return
      activeRef.current = null
      if (!cur.started) {
        setSession(null)
        return
      }
      const pt = cur.toSpace({ x: e.clientX, y: e.clientY })
      const finalFrame = cur.compiled.evaluate(pt)
      setSession(null)
      cur.compiled.onDrop?.(finalFrame.dropState, finalFrame)
      cur.onCommit?.(finalFrame.dropState, finalFrame, cur.meta)
    }

    const onCancel = () => {
      const cur = activeRef.current
      if (!cur) return
      activeRef.current = null
      setSession(null)
      if (cur.started) cur.onCancel?.(cur.meta)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && activeRef.current) {
        e.preventDefault()
        onCancel()
      }
    }

    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [])

  const startDrag = useCallback((opts: StartDragOptions<S, M>) => {
    if (opts.event.button !== undefined && opts.event.button !== 0) return
    const toSpace = opts.toSpace ?? ((p: Point) => p)
    const startClient: Point = { x: opts.event.clientX, y: opts.event.clientY }
    const startPt = toSpace(startClient)
    const grabOffset: Point = {
      x: startPt.x - opts.originAnchor.x,
      y: startPt.y - opts.originAnchor.y,
    }
    const compiled = opts.spec.compile({
      pointer: startPt,
      originAnchor: opts.originAnchor,
      grabOffset,
    })
    const thresholdPx = opts.thresholdPx ?? 4
    const started = thresholdPx <= 0
    activeRef.current = {
      compiled,
      meta: opts.meta,
      startClient,
      started,
      thresholdPx,
      toSpace,
      lastFrame: null,
      onCommit: opts.onCommit,
      onCancel: opts.onCancel,
    }
    if (started) {
      const frame = compiled.evaluate(startPt)
      activeRef.current.lastFrame = frame
      compiled.during?.(frame)
      setSession({ meta: opts.meta, frame, pointer: startPt })
    }
  }, [])

  return {
    session,
    dragging: session !== null,
    startDrag,
    cancelDrag: cleanup,
  }
}
