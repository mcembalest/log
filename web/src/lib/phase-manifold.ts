// 2D Coupled Phase-Space Manifold engine for Calculus of Interfaces (UI = f(config)).
// Samples exact loss contours L(θx, θy), negative gradient vector fields −∇L(θ) from evalObjectiveDual,
// discrete column-regime phase boundaries, interval-safety frontiers, and projected gradient-descent
// trajectories ("drop marble") across any coupled 2D parameter plane.
import { proveVisualGeometry } from "@/lib/geometry-proof"
import { evalLogLayout } from "@/lib/layout-calc"
import {
  applyParamsToIdentity,
  evalObjectiveDual,
  paramsFromIdentity,
  type ContinuousParamKey,
  type ContinuousParamState,
  type ObjectiveSpec,
  type WeightedDevice,
} from "@/lib/layout-objectives"
import type { VisualIdentity } from "@/lib/visual-tokens"

export type PhaseAxisSpec = {
  readonly key: ContinuousParamKey
  readonly label: string
  readonly shortLabel: string
  readonly min: number
  readonly max: number
  readonly step: number
  readonly unit: string
}

export type PhasePlaneId = "rail-lane" | "chat-scale" | "board-gap" | "scale-lane"

export type PhasePlane = {
  readonly id: PhasePlaneId
  readonly label: string
  readonly subtitle: string
  readonly x: PhaseAxisSpec
  readonly y: PhaseAxisSpec
}

export const PHASE_PLANES: readonly PhasePlane[] = [
  {
    id: "rail-lane",
    label: "Rail × Lane",
    subtitle: "Sidebar width vs Kanban lane width",
    x: { key: "railW", label: "Rail width", shortLabel: "railW", min: 48, max: 168, step: 4, unit: "px" },
    y: { key: "minLaneW", label: "Min lane", shortLabel: "minLaneW", min: 160, max: 400, step: 8, unit: "px" },
  },
  {
    id: "chat-scale",
    label: "Chat × Scale",
    subtitle: "Reading ceiling vs global scale",
    x: { key: "maxChatW", label: "Chat ceiling", shortLabel: "maxChatW", min: 640, max: 2240, step: 40, unit: "px" },
    y: { key: "scale", label: "Scale", shortLabel: "scale", min: 0.85, max: 1.25, step: 0.01, unit: "×" },
  },
  {
    id: "board-gap",
    label: "Board × Gap",
    subtitle: "Board ceiling vs lane breathing room",
    x: { key: "maxBoardW", label: "Board ceiling", shortLabel: "maxBoardW", min: 960, max: 2400, step: 40, unit: "px" },
    y: { key: "laneGap", label: "Lane gap", shortLabel: "laneGap", min: 0, max: 32, step: 2, unit: "px" },
  },
  {
    id: "scale-lane",
    label: "Scale × Lane",
    subtitle: "Global zoom vs column regime shifts",
    x: { key: "scale", label: "Scale", shortLabel: "scale", min: 0.85, max: 1.25, step: 0.01, unit: "×" },
    y: { key: "minLaneW", label: "Min lane", shortLabel: "minLaneW", min: 160, max: 400, step: 8, unit: "px" },
  },
]

export type ContourSegment = readonly [number, number, number, number]

export type ContourLevel = {
  readonly level: number
  readonly rank: number
  readonly segments: readonly ContourSegment[]
}

export type VectorSample = {
  readonly u: number
  readonly v: number
  /** Normalized direction in plane UV coordinates pointing along −∇L(θ). */
  readonly du: number
  readonly dv: number
  /** Normalized gradient magnitude in [0, 1]. */
  readonly mag: number
}

export type RegimeLabel = {
  readonly cols: number
  readonly u: number
  readonly v: number
}

export type PhaseManifoldField = {
  readonly plane: PhasePlane
  readonly nx: number
  readonly ny: number
  /** Row-major scalar loss L(u, v) of length nx * ny (row 0 = min y, row ny-1 = max y). */
  readonly lossGrid: Float64Array
  /** Row-major desktop (1440px) Kanban column count regime. */
  readonly colsGrid: Uint8Array
  /** Row-major interval-safety bit (1 = proven safe over [360,2560]×[480,1600], 0 = violation). */
  readonly safeGrid: Uint8Array
  readonly minLoss: number
  readonly maxLoss: number
  readonly contours: readonly ContourLevel[]
  readonly regimeSegments: readonly ContourSegment[]
  readonly regimeLabels: readonly RegimeLabel[]
  readonly unsafeBoundarySegments: readonly ContourSegment[]
  readonly vectors: readonly VectorSample[]
  readonly minimum: { readonly u: number; readonly v: number; readonly x: number; readonly y: number; readonly loss: number }
}

export type ManifoldPointEval = {
  readonly x: number
  readonly y: number
  readonly u: number
  readonly v: number
  readonly loss: number
  /** Raw ∂L/∂x and ∂L/∂y. */
  readonly gx: number
  readonly gy: number
  /** Negative gradient scaled into UV plane units so an arrow points visibly downhill. */
  readonly negDu: number
  readonly negDv: number
  readonly cols: number
  readonly safe: boolean
}

export type ManifoldTrajectoryPoint = {
  readonly x: number
  readonly y: number
  readonly u: number
  readonly v: number
  readonly loss: number
  readonly cols: number
}

export function clampAxis(axis: PhaseAxisSpec, value: number): number {
  return Math.max(axis.min, Math.min(axis.max, value))
}

export function quantizeAxis(axis: PhaseAxisSpec, value: number): number {
  const clamped = clampAxis(axis, value)
  const snapped = Math.round(clamped / axis.step) * axis.step
  return Number(clampAxis(axis, snapped).toFixed(axis.step < 1 ? 2 : 0))
}

export function valueToNorm(axis: PhaseAxisSpec, value: number): number {
  const span = Math.max(1e-9, axis.max - axis.min)
  return Math.max(0, Math.min(1, (value - axis.min) / span))
}

export function normToValue(axis: PhaseAxisSpec, u: number): number {
  const t = Math.max(0, Math.min(1, u))
  return axis.min + t * (axis.max - axis.min)
}

export function formatAxisValue(axis: PhaseAxisSpec, value: number): string {
  const rounded = axis.step < 1 ? value.toFixed(2) : String(Math.round(value))
  return `${rounded}${axis.unit}`
}

function setPlaneParams(
  base: ContinuousParamState,
  plane: PhasePlane,
  xVal: number,
  yVal: number,
): ContinuousParamState {
  return {
    ...base,
    [plane.x.key]: clampAxis(plane.x, xVal),
    [plane.y.key]: clampAxis(plane.y, yVal),
  }
}

/** Marching-squares iso-contour extraction over a regular nx×ny grid in normalized [0,1]² space. */
export function extractMarchingContours(
  grid: ArrayLike<number>,
  nx: number,
  ny: number,
  level: number,
): ContourSegment[] {
  const segs: ContourSegment[] = []
  const dx = 1 / Math.max(1, nx - 1)
  const dy = 1 / Math.max(1, ny - 1)

  const interp = (v0: number, v1: number): number => {
    const denom = v1 - v0
    if (Math.abs(denom) < 1e-12) return 0.5
    return Math.max(0, Math.min(1, (level - v0) / denom))
  }

  for (let j = 0; j < ny - 1; j++) {
    const y0 = j * dy
    const y1 = (j + 1) * dy
    for (let i = 0; i < nx - 1; i++) {
      const x0 = i * dx
      const x1 = (i + 1) * dx
      const v00 = grid[j * nx + i]
      const v10 = grid[j * nx + i + 1]
      const v11 = grid[(j + 1) * nx + i + 1]
      const v01 = grid[(j + 1) * nx + i]

      const code =
        (v00 >= level ? 1 : 0) |
        (v10 >= level ? 2 : 0) |
        (v11 >= level ? 4 : 0) |
        (v01 >= level ? 8 : 0)
      if (code === 0 || code === 15) continue

      const pts: Array<[number, number]> = []
      // bottom (v00 -> v10)
      if ((code & 1) !== ((code >> 1) & 1)) pts.push([x0 + interp(v00, v10) * dx, y0])
      // right (v10 -> v11)
      if (((code >> 1) & 1) !== ((code >> 2) & 1)) pts.push([x1, y0 + interp(v10, v11) * dy])
      // top (v01 -> v11)
      if (((code >> 3) & 1) !== ((code >> 2) & 1)) pts.push([x0 + interp(v01, v11) * dx, y1])
      // left (v00 -> v01)
      if ((code & 1) !== ((code >> 3) & 1)) pts.push([x0, y0 + interp(v00, v01) * dy])

      if (pts.length === 2) {
        segs.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]])
      } else if (pts.length === 4) {
        const avg = (v00 + v10 + v11 + v01) * 0.25
        if (avg >= level) {
          segs.push([pts[0][0], pts[0][1], pts[1][0], pts[1][1]])
          segs.push([pts[2][0], pts[2][1], pts[3][0], pts[3][1]])
        } else {
          segs.push([pts[0][0], pts[0][1], pts[3][0], pts[3][1]])
          segs.push([pts[1][0], pts[1][1], pts[2][0], pts[2][1]])
        }
      }
    }
  }
  return segs
}

/** Extract boundary segments where a discrete grid value changes between adjacent cells. */
function extractDiscreteBoundaries(grid: Uint8Array, nx: number, ny: number): ContourSegment[] {
  const segs: ContourSegment[] = []
  const dx = 1 / Math.max(1, nx - 1)
  const dy = 1 / Math.max(1, ny - 1)
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const v = grid[j * nx + i]
      if (i + 1 < nx && grid[j * nx + i + 1] !== v) {
        const xm = (i + 0.5) * dx
        const ya = Math.max(0, (j - 0.5) * dy)
        const yb = Math.min(1, (j + 0.5) * dy)
        segs.push([xm, ya, xm, yb])
      }
      if (j + 1 < ny && grid[(j + 1) * nx + i] !== v) {
        const ym = (j + 0.5) * dy
        const xa = Math.max(0, (i - 0.5) * dx)
        const xb = Math.min(1, (i + 0.5) * dx)
        segs.push([xa, ym, xb, ym])
      }
    }
  }
  return segs
}

/** Evaluate exact loss, autodiff gradient −∇L(θ), column regime, and interval safety at one point on a plane. */
export function evaluateManifoldPoint(
  identity: VisualIdentity,
  plane: PhasePlane,
  xVal: number,
  yVal: number,
  spec: ObjectiveSpec,
  devices: readonly WeightedDevice[],
  checkProof = true,
): ManifoldPointEval {
  const base = paramsFromIdentity(identity)
  const p = setPlaneParams(base, plane, xVal, yVal)
  const rx = evalObjectiveDual(p, spec, devices, plane.x.key)
  const ry = evalObjectiveDual(p, spec, devices, plane.y.key)
  const loss = rx.dual[0]
  const gx = rx.dual[1]
  const gy = ry.dual[1]

  const spanX = Math.max(1e-6, plane.x.max - plane.x.min)
  const spanY = Math.max(1e-6, plane.y.max - plane.y.min)
  // Convert ∂L/∂x into UV coordinates via chain rule: ∂L/∂u = (∂L/∂x) * (dx/du) = gx * spanX.
  const negDu = -gx * spanX
  const negDv = -gy * spanY

  const idAt = applyParamsToIdentity(identity, p)
  const desktopEv = evalLogLayout({ W: 1440, H: 900, scale: idAt.scale, geometry: idAt.geometry })
  const safe = checkProof ? proveVisualGeometry(idAt).safe : true

  return {
    x: p[plane.x.key],
    y: p[plane.y.key],
    u: valueToNorm(plane.x, p[plane.x.key]),
    v: valueToNorm(plane.y, p[plane.y.key]),
    loss,
    gx,
    gy,
    negDu,
    negDv,
    cols: Math.round(desktopEv.cols),
    safe,
  }
}

export function samplePhaseManifold(
  identity: VisualIdentity,
  plane: PhasePlane,
  spec: ObjectiveSpec,
  devices: readonly WeightedDevice[],
  opts?: { nx?: number; ny?: number; vecNx?: number; vecNy?: number },
): PhaseManifoldField {
  const nx = Math.max(8, opts?.nx ?? 20)
  const ny = Math.max(8, opts?.ny ?? 15)
  const vecNx = Math.max(4, opts?.vecNx ?? 10)
  const vecNy = Math.max(4, opts?.vecNy ?? 7)

  const base = paramsFromIdentity(identity)
  const lossGrid = new Float64Array(nx * ny)
  const colsGrid = new Uint8Array(nx * ny)
  const safeGrid = new Uint8Array(nx * ny)

  let minLoss = Infinity
  let maxLoss = -Infinity
  let minIdx = 0

  const regimeSumU = new Map<number, number>()
  const regimeSumV = new Map<number, number>()
  const regimeCount = new Map<number, number>()

  for (let j = 0; j < ny; j++) {
    const v = j / (ny - 1)
    const yVal = normToValue(plane.y, v)
    for (let i = 0; i < nx; i++) {
      const u = i / (nx - 1)
      const xVal = normToValue(plane.x, u)
      const p = setPlaneParams(base, plane, xVal, yVal)
      const loss = evalObjectiveDual(p, spec, devices, plane.x.key).dual[0]
      const idx = j * nx + i
      lossGrid[idx] = loss
      if (loss < minLoss) {
        minLoss = loss
        minIdx = idx
      }
      if (loss > maxLoss) maxLoss = loss

      const idAt = applyParamsToIdentity(identity, p)
      const ev = evalLogLayout({ W: 1440, H: 900, scale: idAt.scale, geometry: idAt.geometry })
      const cols = Math.max(1, Math.min(8, Math.round(ev.cols)))
      colsGrid[idx] = cols
      regimeSumU.set(cols, (regimeSumU.get(cols) ?? 0) + u)
      regimeSumV.set(cols, (regimeSumV.get(cols) ?? 0) + v)
      regimeCount.set(cols, (regimeCount.get(cols) ?? 0) + 1)

      // Exact critical-width safety check across [360, 2560] x [480, 1600] (piecewise-linear extrema + column wrap steps).
      const reqLane = idAt.geometry.minLaneW * idAt.scale
      const gap = idAt.geometry.laneGap
      const rail = idAt.geometry.railW
      const wrapW = (k: number) => Math.ceil(rail + 48 + k * reqLane + (k - 1) * gap)
      const critW = [360, 640, 640.01, 1024, 1280, wrapW(2), wrapW(3), wrapW(4), 2560]
      let cellSafe = true
      for (const cw of critW) {
        if (cw < 360 || cw > 2560) continue
        const sEv = evalLogLayout({ W: cw, H: 480, scale: idAt.scale, geometry: idAt.geometry })
        if (
          sEv.overflowSlack < -1e-6 ||
          sEv.verticalSlack < -1e-6 ||
          sEv.laneSlack < -1e-6 ||
          sEv.chatInnerW < 260 - 1e-6
        ) {
          cellSafe = false
          break
        }
      }
      safeGrid[idx] = cellSafe ? 1 : 0
    }
  }

  // Iso-loss contours (7 perceptually spaced levels concentrated near the valley floor).
  const span = Math.max(1e-6, maxLoss - minLoss)
  const levelFractions = [0.04, 0.1, 0.19, 0.31, 0.46, 0.64, 0.82]
  const contours: ContourLevel[] = levelFractions.map((frac, rank) => {
    const level = minLoss + span * frac
    return {
      level,
      rank,
      segments: extractMarchingContours(lossGrid, nx, ny, level),
    }
  })

  const regimeSegments = extractDiscreteBoundaries(colsGrid, nx, ny)
  const regimeLabels: RegimeLabel[] = [...regimeCount.entries()]
    .filter(([, count]) => count >= 6)
    .map(([cols, count]) => ({
      cols,
      u: (regimeSumU.get(cols) ?? 0) / count,
      v: (regimeSumV.get(cols) ?? 0) / count,
    }))
    .sort((a, b) => a.cols - b.cols)

  const unsafeBoundarySegments = extractDiscreteBoundaries(safeGrid, nx, ny)

  // Negative gradient vector field −∇L(θ) in plane UV space.
  const rawVecs: Array<{ u: number; v: number; du: number; dv: number; mag: number }> = []
  let maxMag = 1e-9
  const spanX = Math.max(1e-6, plane.x.max - plane.x.min)
  const spanY = Math.max(1e-6, plane.y.max - plane.y.min)

  for (let j = 0; j < vecNy; j++) {
    const v = (j + 0.5) / vecNy
    const yVal = normToValue(plane.y, v)
    for (let i = 0; i < vecNx; i++) {
      const u = (i + 0.5) / vecNx
      const xVal = normToValue(plane.x, u)
      const p = setPlaneParams(base, plane, xVal, yVal)
      const gx = evalObjectiveDual(p, spec, devices, plane.x.key).dual[1]
      const gy = evalObjectiveDual(p, spec, devices, plane.y.key).dual[1]
      const du = -gx * spanX
      const dv = -gy * spanY
      const mag = Math.hypot(du, dv)
      if (mag > maxMag) maxMag = mag
      rawVecs.push({ u, v, du, dv, mag })
    }
  }

  const vectors: VectorSample[] = rawVecs.map((w) => ({
    u: w.u,
    v: w.v,
    du: w.mag > 1e-9 ? w.du / w.mag : 0,
    dv: w.mag > 1e-9 ? w.dv / w.mag : 0,
    mag: Math.min(1, Math.sqrt(w.mag / maxMag)),
  }))

  const minI = minIdx % nx
  const minJ = Math.floor(minIdx / nx)
  const minU = minI / (nx - 1)
  const minV = minJ / (ny - 1)

  return {
    plane,
    nx,
    ny,
    lossGrid,
    colsGrid,
    safeGrid,
    minLoss,
    maxLoss,
    contours,
    regimeSegments,
    regimeLabels,
    unsafeBoundarySegments,
    vectors,
    minimum: {
      u: minU,
      v: minV,
      x: normToValue(plane.x, minU),
      y: normToValue(plane.y, minV),
      loss: minLoss,
    },
  }
}

/** Drop a marble at (x0, y0) and integrate exact 2D projected gradient descent along −∇L(θ). */
export function traceManifoldTrajectory(
  identity: VisualIdentity,
  x0: number,
  y0: number,
  plane: PhasePlane,
  spec: ObjectiveSpec,
  devices: readonly WeightedDevice[],
  steps = 28,
): ManifoldTrajectoryPoint[] {
  const base = paramsFromIdentity(identity)
  const spanX = Math.max(1e-6, plane.x.max - plane.x.min)
  const spanY = Math.max(1e-6, plane.y.max - plane.y.min)

  let u = valueToNorm(plane.x, x0)
  let v = valueToNorm(plane.y, y0)
  const out: ManifoldTrajectoryPoint[] = []

  for (let s = 0; s <= steps; s++) {
    const x = normToValue(plane.x, u)
    const y = normToValue(plane.y, v)
    const p = setPlaneParams(base, plane, x, y)
    const rx = evalObjectiveDual(p, spec, devices, plane.x.key)
    const ry = evalObjectiveDual(p, spec, devices, plane.y.key)
    const loss = rx.dual[0]
    const idAt = applyParamsToIdentity(identity, p)
    const cols = Math.round(evalLogLayout({ W: 1440, H: 900, scale: idAt.scale, geometry: idAt.geometry }).cols)
    out.push({ x, y, u, v, loss, cols })

    if (s === steps) break
    const du = -rx.dual[1] * spanX
    const dv = -ry.dual[1] * spanY
    const mag = Math.hypot(du, dv)
    if (mag < 1e-6) break

    // Normalized backtracking line search so marble slides smoothly along the contour field.
    const dirU = du / mag
    const dirV = dv / mag
    let stepLen = Math.min(0.065, Math.max(0.008, mag * 0.035))
    let accepted = false
    for (let bt = 0; bt < 6; bt++) {
      const nu = Math.max(0, Math.min(1, u + dirU * stepLen))
      const nv = Math.max(0, Math.min(1, v + dirV * stepLen))
      const np = setPlaneParams(base, plane, normToValue(plane.x, nu), normToValue(plane.y, nv))
      const nextLoss = evalObjectiveDual(np, spec, devices, plane.x.key).dual[0]
      if (nextLoss <= loss + 1e-7) {
        if (Math.hypot(nu - u, nv - v) < 1e-4) break
        u = nu
        v = nv
        accepted = true
        break
      }
      stepLen *= 0.45
    }
    if (!accepted) break
  }

  return out
}
