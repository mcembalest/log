import { describe, expect, it } from "bun:test"
import { CANONICAL_DEVICES, DEFAULT_OBJECTIVE_SPEC } from "@/lib/layout-objectives"
import {
  PHASE_PLANES,
  evaluateManifoldPoint,
  extractMarchingContours,
  samplePhaseManifold,
  traceManifoldTrajectory,
} from "@/lib/phase-manifold"
import { DEFAULT_VISUAL_IDENTITY } from "@/lib/visual-tokens"

describe("phase-manifold", () => {
  it("extracts closed iso-contour segments around a radial bowl via marching squares", () => {
    const nx = 9
    const ny = 9
    const grid = new Float64Array(nx * ny)
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const u = i / (nx - 1) - 0.5
        const v = j / (ny - 1) - 0.5
        grid[j * nx + i] = u * u + v * v
      }
    }
    const segs = extractMarchingContours(grid, nx, ny, 0.08)
    expect(segs.length).toBeGreaterThanOrEqual(8)
    for (const [x1, y1, x2, y2] of segs) {
      expect(x1).toBeGreaterThanOrEqual(0)
      expect(x1).toBeLessThanOrEqual(1)
      expect(y1).toBeGreaterThanOrEqual(0)
      expect(y1).toBeLessThanOrEqual(1)
      expect(Number.isFinite(x2) && Number.isFinite(y2)).toBe(true)
    }
  })

  it("samples loss contours, negative gradient vector field, and column regimes across all 4 planes", () => {
    for (const plane of PHASE_PLANES) {
      const field = samplePhaseManifold(DEFAULT_VISUAL_IDENTITY, plane, DEFAULT_OBJECTIVE_SPEC, CANONICAL_DEVICES, {
        nx: 12,
        ny: 10,
        vecNx: 6,
        vecNy: 5,
      })
      expect(field.lossGrid.length).toBe(120)
      expect(field.vectors.length).toBe(30)
      expect(field.maxLoss).toBeGreaterThanOrEqual(field.minLoss)
      expect(field.contours.length).toBe(7)
      expect(Number.isFinite(field.minimum.loss)).toBe(true)
    }
  })

  it("traces a monotonically non-increasing gradient-descent marble trajectory", () => {
    const plane = PHASE_PLANES[0] // Rail x Min Lane
    const traj = traceManifoldTrajectory(
      DEFAULT_VISUAL_IDENTITY,
      152,
      360,
      plane,
      DEFAULT_OBJECTIVE_SPEC,
      CANONICAL_DEVICES,
      20,
    )
    expect(traj.length).toBeGreaterThan(2)
    expect(traj[traj.length - 1].loss).toBeLessThanOrEqual(traj[0].loss + 1e-6)
    for (let i = 1; i < traj.length; i++) {
      expect(traj[i].loss).toBeLessThanOrEqual(traj[i - 1].loss + 1e-6)
    }
  })

  it("evaluates exact local tangent gradient and safety at the live config point", () => {
    const plane = PHASE_PLANES[1] // Chat x Scale
    const pt = evaluateManifoldPoint(
      DEFAULT_VISUAL_IDENTITY,
      plane,
      DEFAULT_VISUAL_IDENTITY.geometry.maxChatW,
      DEFAULT_VISUAL_IDENTITY.scale,
      DEFAULT_OBJECTIVE_SPEC,
      CANONICAL_DEVICES,
    )
    expect(pt.safe).toBe(true)
    expect(Number.isFinite(pt.loss)).toBe(true)
    expect(Number.isFinite(pt.negDu) && Number.isFinite(pt.negDv)).toBe(true)
  })
})
