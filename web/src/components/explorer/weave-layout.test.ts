import { describe, expect, test } from "bun:test"
import { barRoom, barScales, barsPath, baseline, buildWeaveLayout, LENS_PX, namedRows, NEAR_ROWS, railY, rowAt } from "./weave-layout"

const rows = Array.from({ length: 40 }, (_, i) => ({ group: i < 10 ? "a" : "b" }))

describe("weave layout", () => {
  test("every row fits the view, the chosen one is open, and each can be hit", () => {
    for (const focus of [0, 7, 39]) {
      const L = buildWeaveLayout(rows, 1000, 420, focus)
      expect(L.scrolls).toBe(false)
      expect(L.rowH[focus]).toBe(LENS_PX)
      rows.forEach((_, i) => expect(rowAt(L, L.rowY[i] + L.rowH[i] / 2)).toBe(i))
    }
  })
  test("choosing another row never moves the plot or the scrubber", () => {
    const a = buildWeaveLayout(rows, 1000, 420, 3)
    const b = buildWeaveLayout(rows, 1000, 420, 30)
    expect([b.x0, b.plotW]).toEqual([a.x0, a.plotW])
    expect(railY(30, 40, 400)).toBe(305)
  })
  test("too many rows for the view scroll instead of vanishing", () => {
    const L = buildWeaveLayout(rows, 1000, 120, 0)
    expect(Math.min(...L.rowH)).toBe(3)
    expect(L.scrolls).toBe(true)
  })
  test("names never overlap, and the chosen row, its neighbours and the busiest come first", () => {
    const L = buildWeaveLayout(rows, 1000, 420, 20)
    const totals = rows.map((_, i) => (i === 2 ? 999 : 1))
    const named = namedRows(L, 20, totals)
    for (let i = 20 - NEAR_ROWS; i <= 20 + NEAR_ROWS; i++) expect(named.has(i)).toBe(true)
    expect(named.has(2)).toBe(true)
    const ys = [...named].map((i) => baseline(L, i)).sort((a, b) => a - b)
    ys.slice(1).forEach((y, i) => expect(y - ys[i]).toBeGreaterThanOrEqual(12))
  })
  test("busier threads get taller rows, on one shared bar scale", () => {
    const weights = rows.map((_, i) => (i === 30 ? 50 : 1))
    const L = buildWeaveLayout(rows, 1000, 420, 5, weights)
    expect(L.scrolls).toBe(false)
    expect(L.rowH[30]).toBeGreaterThan(L.rowH[31] * 3)
    const peaks = rows.map((_, i) => (i === 30 ? 100 : i === 5 ? 400 : 4))
    const k = barScales(L, 5, peaks)
    expect(k.shared * 10).toBeCloseTo(Math.max(barRoom(L.rowH[30]), barRoom(15)), 6)
    expect(k.chosen * 20).toBeCloseTo(barRoom(LENS_PX), 6)
  })
  test("every device and account can be named, and the silent ones shrink first", () => {
    const mixed = Array.from({ length: 100 }, (_, i) => ({ group: i < 13 ? "source" : "b", kind: i < 13 ? ("source" as const) : ("thread" as const) }))
    const weights = mixed.map((_, i) => (i < 13 && i >= 8 ? 0 : 1))
    const roomy = buildWeaveLayout(mixed, 1000, 620, 50, weights)
    expect(roomy.scrolls).toBe(false)
    expect(Math.min(...roomy.rowH.slice(0, 13))).toBeGreaterThanOrEqual(12)
    const named = namedRows(roomy, 50, mixed.map(() => 1))
    for (let i = 0; i < 13; i++) expect(named.has(i)).toBe(true)
    const tight = buildWeaveLayout(mixed, 1000, 460, 50, weights)
    expect(tight.scrolls).toBe(false)
    expect(Math.min(...tight.rowH.slice(0, 8))).toBeGreaterThanOrEqual(12)
    expect(Math.max(...tight.rowH.slice(8, 13))).toBe(2)
    const phone = buildWeaveLayout(mixed, 390, 290, 50, weights)
    expect(phone.scrolls).toBe(true)
    expect(Math.min(...phone.rowH.slice(0, 13))).toBeGreaterThanOrEqual(12)
  })
  test("bars clip to the plot, skip zeros and share one scale", () => {
    expect(barsPath([0, 4, 0], [0, 10, 20, 30], 50, 5, 0, 30)).toBe("M10.0 50V40.0H19.0V50Z")
    expect(barsPath([4], [-10, 10], 50, 10, 0, 30)).toStartWith("M0.0 50")
  })
})
