// Grant Sanderson–inspired 2D Coupled Phase-Space Manifold for Calculus of Interfaces (UI = f(config)).
// Displays exact iso-loss contours L(θx, θy), negative gradient vector field −∇L(θ) from evalObjectiveDual,
// discrete column-regime phase boundaries, interval-safety frontier, animated marble descent trajectories,
// and bidirectional live coupling with InverseRenderMiniature and the running Log UI.
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { Navigation } from "lucide-react"
import { resolveCssRgb } from "@/components/explorer/timewire-canvas"
import {
  applyParamsToIdentity,
  paramsFromIdentity,
  type FlowStepSnapshot,
  type ObjectiveSpec,
  type WeightedDevice,
} from "@/lib/layout-objectives"
import {
  PHASE_PLANES,
  evaluateManifoldPoint,
  formatAxisValue,
  normToValue,
  quantizeAxis,
  samplePhaseManifold,
  traceManifoldTrajectory,
  valueToNorm,
  type ManifoldTrajectoryPoint,
  type PhasePlane,
  type PhasePlaneId,
} from "@/lib/phase-manifold"
import type { VisualLiveDraft } from "@/lib/visual"
import type { VisualIdentity } from "@/lib/visual-tokens"
import { cn } from "@/lib/utils"

const PLOT_W = 540
const PLOT_H = 264
const PAD_L = 48
const PAD_R = 16
const PAD_T = 14
const PAD_B = 30
const INNER_W = PLOT_W - PAD_L - PAD_R
const INNER_H = PLOT_H - PAD_T - PAD_B

const uvToPlot = (u: number, v: number): [number, number] => [
  PAD_L + Math.max(0, Math.min(1, u)) * INNER_W,
  PAD_T + (1 - Math.max(0, Math.min(1, v))) * INNER_H,
]

const patchForPlanePoint = (
  identity: VisualIdentity,
  plane: PhasePlane,
  xVal: number,
  yVal: number,
): VisualLiveDraft => {
  const base = paramsFromIdentity(identity)
  const nextParams = {
    ...base,
    [plane.x.key]: quantizeAxis(plane.x, xVal),
    [plane.y.key]: quantizeAxis(plane.y, yVal),
  }
  const morphed = applyParamsToIdentity(identity, nextParams)
  const patch: VisualLiveDraft = {}
  if (plane.x.key === "scale" || plane.y.key === "scale") {
    patch.scale = morphed.scale
  }
  if (plane.x.key === "laneGap" || plane.y.key === "laneGap") {
    patch.laneGapAuto = false
  }
  const geomPatch: Partial<VisualIdentity["geometry"]> = {}
  for (const key of [plane.x.key, plane.y.key] as const) {
    if (key !== "scale") geomPatch[key] = morphed.geometry[key]
  }
  if (Object.keys(geomPatch).length > 0) patch.geometry = geomPatch
  return patch
}

export function PhaseManifold({
  identity,
  spec,
  devices,
  externalTrajectory,
  onPatchLive,
}: {
  identity: VisualIdentity
  spec: ObjectiveSpec
  devices: readonly WeightedDevice[]
  /** Optional trajectory from DesignCalculusStudio's full-6D Flow ∇L button, projected onto this 2D slice. */
  externalTrajectory?: readonly FlowStepSnapshot[] | null
  onPatchLive: (delta: VisualLiveDraft) => void
}) {
  const [planeId, setPlaneId] = useState<PhasePlaneId>("rail-lane")
  const [marblePath, setMarblePath] = useState<readonly ManifoldTrajectoryPoint[] | null>(null)
  const [marbleHead, setMarbleHead] = useState<number>(0)
  const [hoverPt, setHoverPt] = useState<{ u: number; v: number; x: number; y: number } | null>(null)
  const [themeTick, setThemeTick] = useState(0)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startClientX: number
    startClientY: number
    moved: boolean
    startedNearDot: boolean
  } | null>(null)

  const plane = useMemo(() => PHASE_PLANES.find((p) => p.id === planeId) ?? PHASE_PLANES[0], [planeId])

  // Freeze the non-plane 4 parameters for field caching so dragging inside the plane stays 60fps
  // without recomputing the entire contour field on every pixel move!
  const otherParamsKey = useMemo(() => {
    const p = paramsFromIdentity(identity)
    return (["railW", "minLaneW", "laneGap", "maxBoardW", "maxChatW", "scale"] as const)
      .filter((k) => k !== plane.x.key && k !== plane.y.key)
      .map((k) => `${k}:${p[k]}`)
      .join("|")
  }, [identity, plane])

  const fieldIdentityRef = useRef(identity)
  fieldIdentityRef.current = identity

  const field = useMemo(
    () => samplePhaseManifold(fieldIdentityRef.current, plane, spec, devices, { nx: 20, ny: 15, vecNx: 10, vecNy: 7 }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plane, spec, devices, otherParamsKey],
  )

  const currentParams = useMemo(() => paramsFromIdentity(identity), [identity])
  const curX = currentParams[plane.x.key]
  const curY = currentParams[plane.y.key]

  const currentEval = useMemo(
    () => evaluateManifoldPoint(identity, plane, curX, curY, spec, devices, false),
    [identity, plane, curX, curY, spec, devices],
  )

  // Track theme / visual scheme mutations so canvas colors update instantaneously.
  useEffect(() => {
    if (typeof document === "undefined") return
    const bump = () => setThemeTick((n) => n + 1)
    const obs = new MutationObserver(bump)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-scheme"] })
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  // Clear local marble path when switching planes.
  useEffect(() => {
    setMarblePath(null)
    setMarbleHead(0)
  }, [planeId])

  // Render static/semi-static contour + vector field + regime boundaries to Canvas 2D.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const pw = Math.round(PLOT_W * dpr)
    const ph = Math.round(PLOT_H * dpr)
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph
    }

    const rootStyles = getComputedStyle(document.documentElement)
    const dark = document.documentElement.classList.contains("dark")
    const bgRgb = resolveCssRgb(
      rootStyles.getPropertyValue("--background").trim() || rootStyles.getPropertyValue("--surface").trim(),
      dark ? [16, 50, 40] : [247, 247, 245],
    )
    const fgRgb = resolveCssRgb(
      rootStyles.getPropertyValue("--foreground").trim(),
      dark ? [242, 246, 244] : [18, 20, 19],
    )
    const accentRgb = resolveCssRgb(
      rootStyles.getPropertyValue("--accent").trim() || rootStyles.getPropertyValue("--brand").trim(),
      dark ? [37, 250, 161] : [17, 162, 113],
    )
    const alertRgb = resolveCssRgb(
      rootStyles.getPropertyValue("--destructive").trim(),
      dark ? [255, 107, 107] : [214, 39, 40],
    )
    const fontMono = rootStyles.getPropertyValue("--font-mono").trim() || "ui-monospace, monospace"

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, PLOT_W, PLOT_H)

    // 1. Subtle elevation heatmap inside the plot frame (valley = soft accent tint, hill = warm muted wash).
    const cellW = INNER_W / (field.nx - 1)
    const cellH = INNER_H / (field.ny - 1)
    const lossSpan = Math.max(1e-6, field.maxLoss - field.minLoss)
    for (let j = 0; j < field.ny - 1; j++) {
      for (let i = 0; i < field.nx - 1; i++) {
        const avgLoss =
          0.25 *
          (field.lossGrid[j * field.nx + i] +
            field.lossGrid[j * field.nx + i + 1] +
            field.lossGrid[(j + 1) * field.nx + i] +
            field.lossGrid[(j + 1) * field.nx + i + 1])
        const norm = Math.min(1, Math.max(0, Math.sqrt((avgLoss - field.minLoss) / lossSpan)))
        const px = PAD_L + i * cellW
        const py = PAD_T + INNER_H - (j + 1) * cellH
        const safe =
          field.safeGrid[j * field.nx + i] &&
          field.safeGrid[j * field.nx + i + 1] &&
          field.safeGrid[(j + 1) * field.nx + i] &&
          field.safeGrid[(j + 1) * field.nx + i + 1]

        if (!safe) {
          ctx.fillStyle = `rgba(${alertRgb[0]},${alertRgb[1]},${alertRgb[2]},${dark ? 0.16 : 0.12})`
        } else {
          // Near valley (norm ~ 0): calm accent glow; hills: gentle neutral shade.
          const valleyAlpha = (1 - norm) * (dark ? 0.16 : 0.13)
          ctx.fillStyle = `rgba(${accentRgb[0]},${accentRgb[1]},${accentRgb[2]},${valleyAlpha.toFixed(3)})`
        }
        ctx.fillRect(px, py, cellW + 0.6, cellH + 0.6)
      }
    }

    // 2. Discrete column-regime phase boundaries (e.g. 3 col | 4 col | 5 col).
    if (field.regimeSegments.length > 0) {
      ctx.save()
      ctx.strokeStyle = `rgba(${fgRgb[0]},${fgRgb[1]},${fgRgb[2]},${dark ? 0.24 : 0.2})`
      ctx.lineWidth = 1
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      for (const [u1, v1, u2, v2] of field.regimeSegments) {
        const [x1, y1] = uvToPlot(u1, v1)
        const [x2, y2] = uvToPlot(u2, v2)
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
      }
      ctx.stroke()
      ctx.restore()
    }

    // 3. Marching-squares iso-loss contour curves.
    for (const c of field.contours) {
      if (c.segments.length === 0) continue
      const nearValley = 1 - c.rank / Math.max(1, field.contours.length - 1)
      ctx.strokeStyle =
        c.rank <= 2
          ? `rgba(${accentRgb[0]},${accentRgb[1]},${accentRgb[2]},${(dark ? 0.26 + nearValley * 0.34 : 0.22 + nearValley * 0.32).toFixed(3)})`
          : `rgba(${fgRgb[0]},${fgRgb[1]},${fgRgb[2]},${(dark ? 0.12 + nearValley * 0.14 : 0.1 + nearValley * 0.14).toFixed(3)})`
      ctx.lineWidth = c.rank <= 1 ? 1.25 : 0.85
      ctx.beginPath()
      for (const [u1, v1, u2, v2] of c.segments) {
        const [x1, y1] = uvToPlot(u1, v1)
        const [x2, y2] = uvToPlot(u2, v2)
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
      }
      ctx.stroke()
    }

    // 4. Interval-safety violation frontier (coral line when unsafe cells exist).
    if (field.unsafeBoundarySegments.length > 0) {
      ctx.strokeStyle = `rgba(${alertRgb[0]},${alertRgb[1]},${alertRgb[2]},0.85)`
      ctx.lineWidth = 1.6
      ctx.beginPath()
      for (const [u1, v1, u2, v2] of field.unsafeBoundarySegments) {
        const [x1, y1] = uvToPlot(u1, v1)
        const [x2, y2] = uvToPlot(u2, v2)
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
      }
      ctx.stroke()
    }

    // 5. Exact negative gradient vector field −∇L(θ) with crisp arrowheads.
    for (const vec of field.vectors) {
      if (vec.mag < 0.04) continue
      const [cx, cy] = uvToPlot(vec.u, vec.v)
      const len = 6 + vec.mag * 14
      const vx = vec.du * len
      const vy = -vec.dv * len // SVG/canvas y grows downward
      const x0 = cx - vx * 0.4
      const y0 = cy - vy * 0.4
      const x1 = cx + vx * 0.6
      const y1 = cy + vy * 0.6
      const alpha = (dark ? 0.18 : 0.16) + vec.mag * (dark ? 0.46 : 0.42)
      ctx.strokeStyle = `rgba(${fgRgb[0]},${fgRgb[1]},${fgRgb[2]},${alpha.toFixed(3)})`
      ctx.fillStyle = ctx.strokeStyle
      ctx.lineWidth = 1.05
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.stroke()

      const ang = Math.atan2(y1 - y0, x1 - x0)
      const head = 3.6
      ctx.beginPath()
      ctx.moveTo(x1, y1)
      ctx.lineTo(x1 - head * Math.cos(ang - 0.52), y1 - head * Math.sin(ang - 0.52))
      ctx.lineTo(x1 - head * Math.cos(ang + 0.52), y1 - head * Math.sin(ang + 0.52))
      ctx.closePath()
      ctx.fill()
    }

    // 6. Direct Tufte labels for column regimes (only when >1 regime exists on the slice).
    if (field.regimeLabels.length > 1) {
      ctx.font = `10px ${fontMono}`
      ctx.textAlign = "center"
      ctx.textBaseline = "middle"
      for (const rl of field.regimeLabels) {
        const [lx, ly] = uvToPlot(rl.u, rl.v)
        const text = `${rl.cols} col`
        const tw = ctx.measureText(text).width
        ctx.fillStyle = `rgba(${bgRgb[0]},${bgRgb[1]},${bgRgb[2]},0.78)`
        ctx.fillRect(lx - tw / 2 - 3, ly - 6.5, tw + 6, 13)
        ctx.fillStyle = `rgba(${fgRgb[0]},${fgRgb[1]},${fgRgb[2]},0.65)`
        ctx.fillText(text, lx, ly)
      }
    }

    // 7. Crisp axes frame and end ticks.
    ctx.strokeStyle = `rgba(${fgRgb[0]},${fgRgb[1]},${fgRgb[2]},${dark ? 0.22 : 0.2})`
    ctx.lineWidth = 1
    ctx.strokeRect(PAD_L + 0.5, PAD_T + 0.5, INNER_W - 1, INNER_H - 1)

    ctx.font = `10px ${fontMono}`
    ctx.fillStyle = `rgba(${fgRgb[0]},${fgRgb[1]},${fgRgb[2]},0.62)`
    ctx.textAlign = "left"
    ctx.textBaseline = "top"
    ctx.fillText(formatAxisValue(plane.x, plane.x.min), PAD_L, PAD_T + INNER_H + 5)
    ctx.textAlign = "right"
    ctx.fillText(formatAxisValue(plane.x, plane.x.max), PAD_L + INNER_W, PAD_T + INNER_H + 5)
    ctx.textAlign = "center"
    ctx.fillText(plane.x.label, PAD_L + INNER_W / 2, PAD_T + INNER_H + 14)

    ctx.textAlign = "right"
    ctx.textBaseline = "top"
    ctx.fillText(formatAxisValue(plane.y, plane.y.max), PAD_L - 6, PAD_T)
    ctx.textBaseline = "bottom"
    ctx.fillText(formatAxisValue(plane.y, plane.y.min), PAD_L - 6, PAD_T + INNER_H)
  }, [field, plane, themeTick])

  const clientToUV = (clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    if (rect.width < 10 || rect.height < 10) return null
    const px = ((clientX - rect.left) / rect.width) * PLOT_W
    const py = ((clientY - rect.top) / rect.height) * PLOT_H
    const u = Math.max(0, Math.min(1, (px - PAD_L) / INNER_W))
    const v = Math.max(0, Math.min(1, 1 - (py - PAD_T) / INNER_H))
    return [u, v]
  }

  const dropMarbleAt = useCallback(
    (startX: number, startY: number) => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current)
      const traj = traceManifoldTrajectory(identity, startX, startY, plane, spec, devices, 28)
      setMarblePath(traj)
      setMarbleHead(0)

      if (traj.length === 0) return
      const reduced =
        typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
      if (reduced || traj.length === 1) {
        const end = traj[traj.length - 1]
        setMarbleHead(traj.length - 1)
        onPatchLive(patchForPlanePoint(identity, plane, end.x, end.y))
        return
      }

      const startTs = performance.now()
      const totalMs = 520
      const step = (now: number) => {
        const t = Math.max(0, Math.min(1, (now - startTs) / totalMs))
        // Smooth ease-out cubic so marble decelerates gently into the valley floor.
        const eased = 1 - Math.pow(1 - t, 3)
        const idx = Math.max(0, Math.min(traj.length - 1, Math.floor(eased * (traj.length - 1))))
        setMarbleHead(idx)
        const pt = traj[idx]
        onPatchLive(patchForPlanePoint(identity, plane, pt.x, pt.y))
        if (t < 1) {
          rafRef.current = requestAnimationFrame(step)
        } else {
          rafRef.current = null
          const last = traj[traj.length - 1]
          setMarbleHead(traj.length - 1)
          onPatchLive(patchForPlanePoint(identity, plane, last.x, last.y))
        }
      }
      rafRef.current = requestAnimationFrame(step)
    },
    [identity, plane, spec, devices, onPatchLive],
  )

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return
    const uv = clientToUV(e.clientX, e.clientY)
    if (!uv) return
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    const [dxPx, dyPx] = uvToPlot(currentEval.u, currentEval.v)
    const [px, py] = uvToPlot(uv[0], uv[1])
    const startedNearDot = Math.hypot(px - dxPx, py - dyPx) < 20
    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      moved: false,
      startedNearDot,
    }
    if (startedNearDot) {
      setMarblePath(null)
      onPatchLive(patchForPlanePoint(identity, plane, normToValue(plane.x, uv[0]), normToValue(plane.y, uv[1])))
    }
  }

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const uv = clientToUV(e.clientX, e.clientY)
    if (!uv) return
    const xVal = normToValue(plane.x, uv[0])
    const yVal = normToValue(plane.y, uv[1])
    setHoverPt({ u: uv[0], v: uv[1], x: xVal, y: yVal })

    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    if (Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) >= 4) {
      drag.moved = true
    }
    if (drag.moved || drag.startedNearDot) {
      setMarblePath(null)
      onPatchLive(patchForPlanePoint(identity, plane, xVal, yVal))
    }
  }

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }
    dragRef.current = null
    if (!drag.moved && !drag.startedNearDot) {
      const uv = clientToUV(e.clientX, e.clientY)
      if (uv) {
        dropMarbleAt(normToValue(plane.x, uv[0]), normToValue(plane.y, uv[1]))
      }
    }
  }

  const onPointerLeave = () => setHoverPt(null)

  // Current dot & tangent −∇L vector arrow in plot coordinates.
  const [dotX, dotY] = uvToPlot(currentEval.u, currentEval.v)
  const [minX, minY] = uvToPlot(field.minimum.u, field.minimum.v)
  const gradMag = Math.hypot(currentEval.negDu, currentEval.negDv)
  const arrowLen = gradMag > 1e-6 ? Math.min(44, Math.max(10, Math.sqrt(gradMag) * 28)) : 0
  const arrowDx = gradMag > 1e-6 ? (currentEval.negDu / gradMag) * arrowLen : 0
  const arrowDy = gradMag > 1e-6 ? (-currentEval.negDv / gradMag) * arrowLen : 0

  // Project either local marble descent OR external 6D Flow trajectory onto this 2D slice.
  const activeTrailPoints = useMemo(() => {
    if (marblePath && marblePath.length >= 2) {
      return marblePath.slice(0, Math.max(2, marbleHead + 1)).map((p) => uvToPlot(p.u, p.v))
    }
    if (externalTrajectory && externalTrajectory.length >= 2) {
      return externalTrajectory.map((step) =>
        uvToPlot(valueToNorm(plane.x, step.params[plane.x.key]), valueToNorm(plane.y, step.params[plane.y.key])),
      )
    }
    return null
  }, [marblePath, marbleHead, externalTrajectory, plane])

  return (
    <div className="space-y-2 rounded-lg border bg-card/60 p-3" data-phase-manifold>
      {/* Header: title + 4 plane slice tabs + drop-from-here flow */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <span>Phase space</span>
            <span className="font-mono text-[10px] font-normal text-muted-foreground">
              L(θ) &amp; −∇L
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Drag to sculpt live · click open space to drop a gradient marble
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {PHASE_PLANES.map((p) => (
            <button
              key={p.id}
              type="button"
              data-phase-plane={p.id}
              aria-pressed={planeId === p.id}
              onClick={() => setPlaneId(p.id)}
              className={cn(
                "cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                planeId === p.id
                  ? "border-foreground/50 bg-foreground text-background font-medium"
                  : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            data-phase-drop-here
            onClick={() => dropMarbleAt(curX, curY)}
            title="Release marble from current config along −∇L(θ)"
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-brand/50 bg-brand/10 px-2 py-0.5 text-[11px] font-medium text-brand transition-colors hover:bg-brand/20"
          >
            <Navigation className="size-3" />
            <span>Drop here</span>
          </button>
        </div>
      </div>

      {/* Layered Canvas (contours + vector field + regimes) + SVG (live dot + tangent + trajectory) */}
      <div className="relative w-full overflow-hidden rounded-md border border-border/60 bg-background/70">
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="block aspect-[540/264] w-full"
        />
        <svg
          ref={svgRef}
          viewBox={`0 0 ${PLOT_W} ${PLOT_H}`}
          role="img"
          aria-label={`Phase space ${plane.label}: ${plane.x.label} ${formatAxisValue(plane.x, curX)}, ${plane.y.label} ${formatAxisValue(plane.y, curY)}, loss ${currentEval.loss.toFixed(3)}`}
          data-phase-svg
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerLeave}
          className="absolute inset-0 h-full w-full cursor-crosshair touch-none select-none"
        >
          <defs>
            <marker
              id="pm-grad-arrow"
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 9 5 L 1 8.5 z" className="fill-brand" />
            </marker>
          </defs>

          {/* Slice local minimum crosshair */}
          <g className="pointer-events-none opacity-75">
            <circle cx={minX} cy={minY} r={4.5} fill="none" className="stroke-brand" strokeWidth={1.1} strokeDasharray="2 2" />
            <circle cx={minX} cy={minY} r={1.4} className="fill-brand" />
          </g>

          {/* Animated marble / Flow trajectory curve */}
          {activeTrailPoints && activeTrailPoints.length >= 2 && (
            <g className="pointer-events-none" data-phase-trajectory>
              <polyline
                fill="none"
                className="stroke-brand/85"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                points={activeTrailPoints.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")}
              />
              {activeTrailPoints.map(([x, y], i) =>
                i % 3 === 0 ? (
                  <circle key={i} cx={x} cy={y} r={1.8} className="fill-brand/70" />
                ) : null,
              )}
            </g>
          )}

          {/* Crosshair projections to axes */}
          <g className="pointer-events-none">
            <line
              x1={dotX}
              y1={dotY}
              x2={dotX}
              y2={PAD_T + INNER_H}
              className="stroke-foreground/30"
              strokeWidth={0.9}
              strokeDasharray="2 2"
            />
            <line
              x1={PAD_L}
              y1={dotY}
              x2={dotX}
              y2={dotY}
              className="stroke-foreground/30"
              strokeWidth={0.9}
              strokeDasharray="2 2"
            />
          </g>

          {/* Live negative gradient tangent arrow −∇L(θ) from current config */}
          {arrowLen >= 8 && (
            <line
              x1={dotX}
              y1={dotY}
              x2={dotX + arrowDx}
              y2={dotY + arrowDy}
              className="pointer-events-none stroke-brand"
              strokeWidth={2}
              strokeLinecap="round"
              markerEnd="url(#pm-grad-arrow)"
            />
          )}

          {/* Draggable current config bead θ */}
          <g data-phase-dot className="cursor-grab active:cursor-grabbing">
            <circle cx={dotX} cy={dotY} r={11} fill="transparent" />
            <circle cx={dotX} cy={dotY} r={6.5} className="fill-background stroke-brand" strokeWidth={2.2} />
            <circle cx={dotX} cy={dotY} r={2.5} className="fill-brand" />
          </g>
        </svg>
      </div>

      {/* Tufte hairline live calculus readout */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border/60 pt-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span>
            {plane.x.shortLabel}=<strong className="font-medium text-foreground">{formatAxisValue(plane.x, curX)}</strong>
          </span>
          <span>
            {plane.y.shortLabel}=<strong className="font-medium text-foreground">{formatAxisValue(plane.y, curY)}</strong>
          </span>
          <span>
            L=<strong className="font-medium text-foreground">{currentEval.loss.toFixed(3)}</strong>
          </span>
          <span>
            |∇L|=<strong className="font-medium text-foreground">{gradMag.toFixed(3)}</strong>
          </span>
          <span>
            1440px=<strong className="font-medium text-foreground">{currentEval.cols} col</strong>
          </span>
        </div>
        {hoverPt && (
          <span className="text-[10px] opacity-80">
            cursor {formatAxisValue(plane.x, hoverPt.x)} × {formatAxisValue(plane.y, hoverPt.y)}
          </span>
        )}
      </div>
    </div>
  )
}
