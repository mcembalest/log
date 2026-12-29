import { describe, expect, test } from "bun:test"
import { proveInvariant } from "./layout-calc-core.ts"
import {
  buildOrganigramIR,
  DEFAULT_ORGAN_ORDER,
  evalOrganigram,
  folderClearance,
  MIN_FOLDER_CLEARANCE,
  openFolderSlots,
  folderGaps,
  ORGANIGRAM_BOUNDS,
  ORGANIGRAM_INVARIANTS,
  ORGANIGRAM_PROOF_BOX,
  organigramConfigProblem,
  orderOrgans,
  parseOrganigramConfig,
  RAILS_MIN_W,
  ringAt,
  ringPoint,
  swapOrgans,
} from "./organigram-layout.ts"

const shapes = [
  { organs: 9, apps: 4, idleApps: 4, devices: 3 },
  { organs: 5, apps: 1, idleApps: 0, devices: 3 },
  { organs: 12, apps: 7, idleApps: 5, devices: 5 },
]

describe("organigram layout", () => {
  for (const shape of shapes) {
    for (const out of ORGANIGRAM_INVARIANTS) {
      test(`${shape.organs} organs, ${shape.apps + shape.idleApps} apps: ${out} >= 0 on every stage and setting`, () => {
        const r = proveInvariant(buildOrganigramIR(shape), ORGANIGRAM_PROOF_BOX, out, { maxBoxes: 40_000, tol: 1e-6 })
        expect(r.status).toBe("proven")
      })
    }
  }

  test("lines to folders miss every organ, and nothing overlaps, on real stage sizes", () => {
    const stages = [[390, 340], [390, 420], [820, 500], [945, 583], [1370, 560], [1900, 1000]]
    for (const shape of shapes)
      for (const [w, h] of stages)
        for (const spread of ORGANIGRAM_BOUNDS.spread) {
          const g = evalOrganigram(shape, { w, h, config: { spread } })
          expect(folderClearance(g, shape.organs)).toBeGreaterThanOrEqual(MIN_FOLDER_CLEARANCE)
          expect(openFolderSlots(g, shape.organs, []).length).toBeGreaterThanOrEqual(Math.min(4, shape.organs - 2))
          const organs = Array.from({ length: shape.organs }, (_, i) => ringPoint(g, shape.organs, i, "organ"))
          for (const slot of folderGaps(shape.organs, [])) {
            const f = ringPoint(g, shape.organs, slot, "outer")
            const len = Math.hypot(f.x - g.cx, f.y - g.cy)
            for (const o of organs) {
              const along = ((o.x - g.cx) * (f.x - g.cx) + (o.y - g.cy) * (f.y - g.cy)) / len
              if (along <= 0) continue
              const off = Math.abs((o.x - g.cx) * (f.y - g.cy) - (o.y - g.cy) * (f.x - g.cx)) / len
              expect(off).toBeGreaterThan(g.organR)
            }
          }
          if (w >= RAILS_MIN_W) expect(g.portalX + g.portalR).toBeLessThan(g.appX - g.appHW)
        }
  })

  test("the ring's gradient matches a finite difference, so dragging tracks the pointer", () => {
    const at = (spread: number) => ringAt(shapes[0], { w: 945, h: 583, config: { spread } }, 0.7)
    const h = 1e-5
    const [a, b] = [at(0.6), at(0.6 + h)]
    expect(a.perSpread.x).toBeCloseTo((b.point.x - a.point.x) / h, 2)
    expect(a.perSpread.y).toBeCloseTo((b.point.y - a.point.y) / h, 2)
  })

  test("order: saved keys first, then the default, and organs that no longer exist drop out", () => {
    expect(orderOrgans(["ui", "mesh", "log", "extra"], ["log", "gone"])).toEqual(["log", "mesh", "ui", "extra"])
    expect(orderOrgans([...DEFAULT_ORGAN_ORDER])).toEqual([...DEFAULT_ORGAN_ORDER])
    expect(swapOrgans(["a", "b", "c"], 0, 2)).toEqual(["c", "b", "a"])
  })

  test("config accepts what dragging writes and refuses the rest", () => {
    expect(organigramConfigProblem("")).toBeUndefined()
    expect(organigramConfigProblem('{"order":["log","mesh"],"spread":0.6}')).toBeUndefined()
    for (const bad of ["[]", "{", '{"spread":2}', '{"order":["a","a"]}', '{"order":["<b>"]}', '{"x":1}'])
      expect(organigramConfigProblem(bad)).toBeString()
    expect(parseOrganigramConfig('{"spread":2}')).toEqual({})
  })
})
