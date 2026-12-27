// Pure layout + geometry for the Topos Topology lens (ToposDiagram.tsx): a tikz-cd / quiver-style picture of Log's
// real multithread mereotopology. No React, no DOM: deterministic functions of SheafData + viewport, unit-tested in
// topos-layout.test.ts.
//
//   Global canvas: Main is the hub; top-level rooms are open regions around it (parthood P: a region contains its
//   sub-rooms, drawn nested). Connection C: real non-tree overlaps (memory topics written by >=2 threads, cross-thread
//   todo links) drawn as undirected dotted contacts, and directed cross-room morphisms aggregated from SheafData.edges
//   (solid = all incorporated; dashed = unsettled or mixed: read/submitted/queued/unknown).
//   Local chart φ: the selected region U projected to a flat coordinate plane showing U's own thread, its direct
//   threads and sub-rooms, the internal arrows among them, and boundary contacts with regions outside U.
import type { MereoOverlap, OmegaTruth, SheafData, SheafNode } from "./sheaf-layout"

export type ToposScope = "active" | "all"
export type TruthCounts = Record<OmegaTruth, number>

export const TRUTH_ORDER: readonly OmegaTruth[] = ["incorporated", "read", "submitted", "queued", "unknown"]

export const emptyTruths = (): TruthCounts => ({ incorporated: 0, read: 0, submitted: 0, queued: 0, unknown: 0 })

const addTruth = (truths: TruthCounts, truth: OmegaTruth) => {
  if (truth in truths) truths[truth]++
  else truths.unknown++
}

/** Wholly settled only when non-empty and every edge is incorporated (`read` alone is not task completion). */
export const bundleSettled = (truths: TruthCounts, count: number): boolean => count > 0 && truths.incorporated === count

/** Compact per-state breakdown for inspector pills and accessible labels. */
export const formatTruths = (truths: TruthCounts, count: number): string => {
  const parts = TRUTH_ORDER.filter((k) => truths[k] > 0).map((k) => (count === 1 ? k : `${truths[k]} ${k}`))
  return parts.length ? parts.join(", ") : "unknown"
}

export interface Pt {
  x: number
  y: number
}
export interface Box {
  x: number
  y: number
  w: number
  h: number
}
/** Quadratic Bézier: p0 → p1 bent through control c. */
export interface Curve {
  p0: Pt
  c: Pt
  p1: Pt
}

export interface SubRegion {
  id: number
  title: string
  cx: number
  cy: number
  rx: number
  ry: number
}

export interface Region {
  id: number
  title: string
  isMain: boolean
  cx: number
  cy: number
  rx: number
  ry: number
  /** Threads in the subtree (the region's own thread included). */
  threads: number
  /** Sub-rooms (direct children that are rooms), at most 3 drawn nested. */
  subRooms: SubRegion[]
  subRoomCount: number
  active: boolean
  score: number
}

export interface Morphism {
  id: string
  from: number
  to: number
  count: number
  /** True only when every edge in the bundle is incorporated (read alone is not settled). */
  settled: boolean
  /** Exact per-truth counts across the bundle. */
  truths: TruthCounts
  /** Dominant edge kind (ask / tell / report / fyi …). */
  kind: string
  label: string
  curve: Curve
  labelAt: Pt
}

export interface Contact {
  id: string
  a: number
  b: number
  memory: number
  todo: number
  labels: string[]
  curve: Curve
}

export interface Crossing {
  at: Pt
  /** Curve drawn on top (gets the background halo). */
  over: string
  under: string
  /** The over-curve's local segment around the crossing, for the halo stroke. */
  halo: Pt[]
}

export interface PlacedLabel {
  id: string
  text: string
  x: number
  y: number
  w: number
  h: number
  anchor: "start" | "middle" | "end"
  /** Box-center reference: label text baseline sits at y + h * 0.75. */
}

export interface GlobalLayout {
  box: Box
  main: Region
  regions: Region[]
  morphisms: Morphism[]
  contacts: Contact[]
  crossings: Crossing[]
  labels: PlacedLabel[]
  hiddenRooms: number
}

export interface ChartPoint {
  id: number
  title: string
  room: boolean
  self: boolean
  x: number
  y: number
  state: SheafNode["state"]
}

export interface ChartArrow {
  id: string
  from: number
  to: number
  count: number
  settled: boolean
  truths: TruthCounts
  kind: string
  curve: Curve
  labelAt: Pt
}

export interface ChartPort {
  /** Region outside U this port faces (a top-level room id or the root). */
  id: string
  region: number
  title: string
  x: number
  y: number
  side: "top" | "right" | "bottom" | "left"
  /** Directed morphisms crossing the boundary through this port. */
  arrows: Array<{ id: string; inner: number; dir: "in" | "out"; count: number; settled: boolean; truths: TruthCounts; curve: Curve }>
  /** Shared memory topics / todo links with that region. */
  overlaps: number
}

export interface ChartLayout {
  box: Box
  /** Inner coordinate plane (grid area). */
  plane: Box
  grid: { xs: number[]; ys: number[] }
  u: number
  title: string
  points: ChartPoint[]
  arrows: ChartArrow[]
  ports: ChartPort[]
  crossings: Crossing[]
  labels: PlacedLabel[]
  hiddenPoints: number
}

export interface ToposLayout {
  w: number
  h: number
  stacked: boolean
  global: GlobalLayout
  chart: ChartLayout | null
  /** Curved projection arrow U → chart; `crossings` are the spots where φ bridges over global curves. */
  phi: { curve: Curve; labelAt: Pt; crossings: Crossing[] } | null
  selected: number | null
}

// ---------- small geometry ----------

export const ACTIVE_MAX = 8
export const ARROW_GAP = 4

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const r1 = (v: number) => Math.round(v * 10) / 10

export const bezierAt = (k: Curve, t: number): Pt => {
  const u = 1 - t
  return {
    x: u * u * k.p0.x + 2 * u * t * k.c.x + t * t * k.p1.x,
    y: u * u * k.p0.y + 2 * u * t * k.c.y + t * t * k.p1.y,
  }
}

export const bezierTangent = (k: Curve, t: number): Pt => {
  const x = 2 * (1 - t) * (k.c.x - k.p0.x) + 2 * t * (k.p1.x - k.c.x)
  const y = 2 * (1 - t) * (k.c.y - k.p0.y) + 2 * t * (k.p1.y - k.c.y)
  const len = Math.hypot(x, y) || 1
  return { x: x / len, y: y / len }
}

export const sampleCurve = (k: Curve, n = 24): Pt[] => {
  const out: Pt[] = []
  for (let i = 0; i <= n; i++) out.push(bezierAt(k, i / n))
  return out
}

export const curvePath = (k: Curve): string =>
  `M${r1(k.p0.x)} ${r1(k.p0.y)} Q${r1(k.c.x)} ${r1(k.c.y)} ${r1(k.p1.x)} ${r1(k.p1.y)}`

export const polylinePath = (pts: Pt[]): string => pts.map((p, i) => `${i ? "L" : "M"}${r1(p.x)} ${r1(p.y)}`).join(" ")

/** Open TeX-style vee arrowhead at the curve end: path of two short barbs meeting at the tip. */
export const veeHead = (k: Curve, size = 7): string => {
  const tip = k.p1
  const d = bezierTangent(k, 1)
  const spread = 0.48 // ~27° each side, a TeX \to vee
  const back = (a: number) => {
    const cos = Math.cos(a)
    const sin = Math.sin(a)
    const bx = -(d.x * cos - d.y * sin)
    const by = -(d.x * sin + d.y * cos)
    return { x: tip.x + bx * size, y: tip.y + by * size }
  }
  const a = back(spread)
  const b = back(-spread)
  return `M${r1(a.x)} ${r1(a.y)} Q${r1(tip.x - d.x * size * 0.3)} ${r1(tip.y - d.y * size * 0.3)} ${r1(tip.x)} ${r1(tip.y)} Q${r1(tip.x - d.x * size * 0.3)} ${r1(tip.y - d.y * size * 0.3)} ${r1(b.x)} ${r1(b.y)}`
}

/** Point on an ellipse boundary in the direction of `toward` from its center, pushed out by `gap`. */
export const ellipseExit = (cx: number, cy: number, rx: number, ry: number, toward: Pt, gap = ARROW_GAP): Pt => {
  const dx = toward.x - cx
  const dy = toward.y - cy
  if (!dx && !dy) return { x: cx + rx + gap, y: cy }
  const t = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry))
  const len = Math.hypot(dx, dy)
  return { x: cx + dx * t + (dx / len) * gap, y: cy + dy * t + (dy / len) * gap }
}

const segIntersect = (a: Pt, b: Pt, c: Pt, d: Pt): { t: number; u: number; p: Pt } | null => {
  const rx = b.x - a.x
  const ry = b.y - a.y
  const sx = d.x - c.x
  const sy = d.y - c.y
  const den = rx * sy - ry * sx
  if (Math.abs(den) < 1e-9) return null
  const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den
  const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den
  if (t < 0 || t >= 1 || u < 0 || u >= 1) return null
  return { t, u, p: { x: a.x + rx * t, y: a.y + ry * t } }
}

/**
 * Bridge-crossing detection: every interior crossing between pairs of curves. Later curves in the list are drawn on top
 * (`over`), so they get a short background-colored halo segment around the crossing. Crossings near either curve's
 * endpoints (shared ports, arrow tips) are ignored.
 */
export const findCrossings = (curves: Array<{ id: string; curve: Curve }>, haloLen = 9): Crossing[] => {
  const N = 28
  const samples = curves.map((c) => sampleCurve(c.curve, N))
  const out: Crossing[] = []
  for (let i = 0; i < curves.length; i++) {
    for (let j = i + 1; j < curves.length; j++) {
      const A = samples[i]
      const B = samples[j]
      for (let a = 0; a < N; a++) {
        for (let b = 0; b < N; b++) {
          const hit = segIntersect(A[a], A[a + 1], B[b], B[b + 1])
          if (!hit) continue
          const ta = (a + hit.t) / N
          const tb = (b + hit.u) / N
          if (ta < 0.06 || ta > 0.94 || tb < 0.06 || tb > 0.94) continue
          if (out.some((o) => Math.hypot(o.at.x - hit.p.x, o.at.y - hit.p.y) < 2)) continue
          // Halo along the over curve (j) around tb.
          const k = curves[j].curve
          const len = Math.max(1, sampleLength(samples[j]))
          const dt = haloLen / len
          const halo: Pt[] = []
          for (let s = 0; s <= 6; s++) halo.push(bezierAt(k, clamp(tb - dt + (2 * dt * s) / 6, 0, 1)))
          out.push({ at: hit.p, over: curves[j].id, under: curves[i].id, halo })
        }
      }
    }
  }
  return out
}

const sampleLength = (pts: Pt[]) => {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return s
}

// ---------- labels ----------

/** Monospace-ish width estimate good enough for collision avoidance with 10–12px sans / serif labels. */
export const textWidth = (text: string, size: number) => text.length * size * 0.56

export const trunc = (s: string, max: number) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s)

export const boxesOverlap = (a: Box, b: Box, pad = 0) =>
  a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad

/**
 * Greedy non-overlapping label placement: each request lists candidate anchor points in preference order; the first
 * candidate whose box stays inside `bounds` and clear of already-placed boxes (and `avoid`) wins. If none fits, the
 * label is dropped (returned list omits it) unless `required`, in which case its first in-bounds candidate is used.
 */
export const placeLabels = (
  reqs: Array<{ id: string; text: string; size: number; candidates: Array<{ x: number; y: number; anchor: PlacedLabel["anchor"] }>; required?: boolean }>,
  bounds: Box,
  avoid: Box[] = [],
): PlacedLabel[] => {
  const placed: PlacedLabel[] = []
  const taken: Box[] = [...avoid]
  for (const r of reqs) {
    const w = textWidth(r.text, r.size)
    const h = r.size * 1.25
    const boxes = r.candidates.map((c) => {
      const x = c.anchor === "start" ? c.x : c.anchor === "end" ? c.x - w : c.x - w / 2
      return { c, b: { x, y: c.y - h / 2, w, h } }
    })
    const inside = (b: Box) => b.x >= bounds.x && b.y >= bounds.y && b.x + b.w <= bounds.x + bounds.w && b.y + b.h <= bounds.y + bounds.h
    let pick = boxes.find(({ b }) => inside(b) && !taken.some((t) => boxesOverlap(b, t, 1)))
    if (!pick && r.required) {
      pick = boxes.find(({ b }) => inside(b) && !placed.some((t) => boxesOverlap(b, t, 1)))
    }
    if (!pick) continue
    const lab: PlacedLabel = { id: r.id, text: r.text, x: pick.c.x, y: pick.b.y, w, h, anchor: pick.c.anchor }
    placed.push(lab)
    taken.push(pick.b)
  }
  return placed
}

export const labelBox = (l: PlacedLabel): Box => ({
  x: l.anchor === "start" ? l.x : l.anchor === "end" ? l.x - l.w : l.x - l.w / 2,
  y: l.y,
  w: l.w,
  h: l.h,
})

// ---------- structure ----------

export interface Structure {
  root: number
  byId: Map<number, SheafNode>
  children: Map<number, SheafNode[]>
  /** Top-level region of every node: a direct child room of root, or root itself for root and its direct threads. */
  topOf: Map<number, number>
  /** Region-level activity score (subtree turns, edges, overlaps, live states). */
  score: Map<number, number>
  subtreeSize: Map<number, number>
}

const LIVE_BONUS: Record<SheafNode["state"], number> = { running: 40, gated: 30, blocked: 20, idle: 2, muted: 0 }

export const buildStructure = (data: SheafData): Structure => {
  const root = data.root
  const byId = new Map(data.nodes.map((n) => [n.id, n]))
  const children = new Map<number, SheafNode[]>()
  for (const n of data.nodes) {
    if (n.id === root || n.home == null) continue
    const home = byId.has(n.home) ? n.home : root
    let list = children.get(home)
    if (!list) children.set(home, (list = []))
    list.push(n)
  }
  const topOf = new Map<number, number>()
  const top = (id: number): number => {
    const memo = topOf.get(id)
    if (memo !== undefined) return memo
    let cur = id
    for (let hops = 0; hops < 32; hops++) {
      if (cur === root) break
      const n = byId.get(cur)
      const h = n?.home == null || !byId.has(n.home) ? root : n.home
      if (h === root) {
        // A direct child of root is its own region only when it is a room; plain threads live in Main.
        const isRoom = Boolean(n?.room)
        const res = isRoom ? cur : root
        topOf.set(id, res)
        return res
      }
      cur = h
    }
    topOf.set(id, root)
    return root
  }
  for (const n of data.nodes) top(n.id)

  const score = new Map<number, number>()
  const subtreeSize = new Map<number, number>()
  const add = (m: Map<number, number>, k: number, v: number) => m.set(k, (m.get(k) ?? 0) + v)
  for (const n of data.nodes) {
    const t = topOf.get(n.id) ?? root
    add(subtreeSize, t, 1)
    add(score, t, Math.min(60, n.turnCount) + LIVE_BONUS[n.state] + (n.openTodos ? 3 : 0))
  }
  for (const e of data.edges) {
    const a = topOf.get(e.from)
    const b = topOf.get(e.to)
    if (a == null || b == null) continue
    add(score, a, 6)
    if (b !== a) add(score, b, 6)
  }
  for (const o of data.overlaps ?? []) for (const r of o.rooms) if (byId.has(r)) add(score, topOf.get(r) ?? root, 4)
  return { root, byId, children, topOf, score, subtreeSize }
}

/** Visible top-level room ids (Main excluded): ranked active rooms (≤ ACTIVE_MAX) or every top-level room. */
export const visibleRooms = (s: Structure, scope: ToposScope): { ids: number[]; hidden: number } => {
  const tops = (s.children.get(s.root) ?? []).filter((n) => n.room)
  const ranked = [...tops].sort(
    (a, b) => (s.score.get(b.id) ?? 0) - (s.score.get(a.id) ?? 0) || (b.lastAt ?? 0) - (a.lastAt ?? 0) || a.id - b.id,
  )
  if (scope === "all") return { ids: ranked.map((n) => n.id), hidden: 0 }
  const active = ranked.filter((n) => (s.score.get(n.id) ?? 0) > 0)
  const pool = active.length >= 3 ? active : ranked
  const ids = pool.slice(0, ACTIVE_MAX).map((n) => n.id)
  return { ids, hidden: tops.length - ids.length }
}

// ---------- global canvas ----------

const ellipsesOverlap = (a: { cx: number; cy: number; rx: number; ry: number }, b: { cx: number; cy: number; rx: number; ry: number }, pad: number) => {
  // Conservative: compare center distance with the sum of each ellipse's radius along the joining direction.
  const dx = b.cx - a.cx
  const dy = b.cy - a.cy
  const d = Math.hypot(dx, dy)
  if (d < 1e-6) return true
  const ux = dx / d
  const uy = dy / d
  const ra = 1 / Math.sqrt((ux * ux) / (a.rx * a.rx) + (uy * uy) / (a.ry * a.ry))
  const rb = 1 / Math.sqrt((ux * ux) / (b.rx * b.rx) + (uy * uy) / (b.ry * b.ry))
  return d < ra + rb + pad
}

export const regionsOverlap = ellipsesOverlap

const LABEL_SIZE = 11

/** Deterministic placement of Main (hub) + rooms on one or two elliptical rings inside `box`, shrinking until disjoint. */
export const placeRegions = (
  box: Box,
  rooms: Array<{ id: number; title: string; threads: number; score: number; active: boolean; subRooms: Array<{ id: number; title: string }> }>,
  main: { id: number; title: string; threads: number; score: number },
): { main: Region; regions: Region[] } => {
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  const n = rooms.length
  const minSide = Math.min(box.w, box.h)
  const pad = 10
  const hubRx0 = clamp(minSide * 0.13, 26, 70)
  const hubRy0 = hubRx0 * 0.62

  const rings: number[][] = []
  if (n <= 10) rings.push(rooms.map((_, i) => i))
  else {
    const inner = Math.max(5, Math.floor(n * 0.38))
    rings.push(rooms.slice(0, inner).map((_, i) => i))
    rings.push(rooms.slice(inner).map((_, i) => i + inner))
  }

  let scale = 1
  for (let attempt = 0; attempt < 40; attempt++) {
    const hubRx = hubRx0 * scale
    const hubRy = hubRy0 * scale
    const placed: Region[] = []
    const outerRx = box.w / 2 - pad
    const outerRy = box.h / 2 - pad
    rings.forEach((ring, ri) => {
      const k = ring.length
      if (!k) return
      const frac = rings.length === 1 ? 1 : ri === 0 ? 0.56 : 1
      // Room size from available arc per room.
      const avgR = ((outerRx + outerRy) / 2) * frac
      const arc = (2 * Math.PI * avgR) / Math.max(k, 3)
      const rx = clamp(Math.min(arc * 0.4, box.w * 0.15) * scale, 18, 96)
      const ry = clamp(rx * 0.62, 14, 64)
      const Rx = Math.max(hubRx + rx + pad, (outerRx - rx) * frac)
      const Ry = Math.max(hubRy + ry + pad, (outerRy - ry) * frac)
      const phase = ri === 0 ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / k
      ring.forEach((idx, i) => {
        const a = phase + (2 * Math.PI * i) / k
        const r = rooms[idx]
        const rcx = cx + Rx * Math.cos(a)
        const rcy = cy + Ry * Math.sin(a)
        const subs = r.subRooms.slice(0, 3)
        const subRx = rx * 0.24
        const subRy = ry * 0.26
        const subRooms: SubRegion[] = subs.map((sr, j) => ({
          id: sr.id,
          title: sr.title,
          cx: rcx + (j - (subs.length - 1) / 2) * subRx * 2.3,
          cy: rcy + ry * 0.42,
          rx: subRx,
          ry: subRy,
        }))
        placed.push({
          id: r.id,
          title: r.title,
          isMain: false,
          cx: rcx,
          cy: rcy,
          rx,
          ry,
          threads: r.threads,
          subRooms,
          subRoomCount: r.subRooms.length,
          active: r.active,
          score: r.score,
        })
      })
    })
    const hub: Region = {
      id: main.id,
      title: main.title,
      isMain: true,
      cx,
      cy,
      rx: hubRx,
      ry: hubRy,
      threads: main.threads,
      subRooms: [],
      subRoomCount: 0,
      active: true,
      score: main.score,
    }
    const all = [hub, ...placed]
    let ok = true
    for (let i = 0; i < all.length && ok; i++) {
      const a = all[i]
      if (a.cx - a.rx < box.x || a.cx + a.rx > box.x + box.w || a.cy - a.ry < box.y || a.cy + a.ry > box.y + box.h) ok = false
      for (let j = i + 1; j < all.length && ok; j++) if (ellipsesOverlap(a, all[j], 6)) ok = false
    }
    if (ok || attempt === 39) return { main: hub, regions: placed }
    scale *= 0.92
  }
  throw new Error("unreachable")
}

const dominantKind = (kinds: Map<string, number>) => [...kinds.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "tell"

/** Curve between two ellipses with symmetric bend (bidirectional pairs bend apart; `bend` in px, signed). */
const curveBetween = (
  a: { cx: number; cy: number; rx: number; ry: number },
  b: { cx: number; cy: number; rx: number; ry: number },
  bend: number,
  gapA = ARROW_GAP,
  gapB = ARROW_GAP,
): Curve => {
  const mx = (a.cx + b.cx) / 2
  const my = (a.cy + b.cy) / 2
  const dx = b.cx - a.cx
  const dy = b.cy - a.cy
  const len = Math.hypot(dx, dy) || 1
  const nx = -dy / len
  const ny = dx / len
  const c = { x: mx + nx * bend, y: my + ny * bend }
  return { p0: ellipseExit(a.cx, a.cy, a.rx, a.ry, c, gapA), c, p1: ellipseExit(b.cx, b.cy, b.rx, b.ry, c, gapB) }
}

const labelCandidates = (k: Curve, offset: number) => {
  const m = bezierAt(k, 0.5)
  const t = bezierTangent(k, 0.5)
  const n = { x: -t.y, y: t.x }
  // Prefer the convex side (away from the chord midpoint).
  const chordMid = { x: (k.p0.x + k.p1.x) / 2, y: (k.p0.y + k.p1.y) / 2 }
  const side = (m.x - chordMid.x) * n.x + (m.y - chordMid.y) * n.y >= 0 ? 1 : -1
  const at = (s: number, d: number) => ({ x: m.x + n.x * d * s, y: m.y + n.y * d * s })
  const pick = (p: Pt) => ({ ...p, anchor: (Math.abs(n.x) < 0.35 ? "middle" : (n.x * side > 0 ? "start" : "end")) as PlacedLabel["anchor"] })
  const pickOpp = (p: Pt) => ({ ...p, anchor: (Math.abs(n.x) < 0.35 ? "middle" : (n.x * -side > 0 ? "start" : "end")) as PlacedLabel["anchor"] })
  const m2 = bezierAt(k, 0.38)
  const m3 = bezierAt(k, 0.62)
  return [
    pick(at(side, offset)),
    pickOpp(at(-side, offset)),
    pick({ x: m2.x + n.x * offset * side, y: m2.y + n.y * offset * side }),
    pick({ x: m3.x + n.x * offset * side, y: m3.y + n.y * offset * side }),
    pick(at(side, offset * 2)),
  ]
}

export const morphismLabel = (kind: string, count: number) => (count > 1 ? `${kind} ×${count}` : kind)

export const layoutGlobal = (data: SheafData, s: Structure, scope: ToposScope, box: Box): GlobalLayout => {
  const { ids, hidden } = visibleRooms(s, scope)
  const rootNode = s.byId.get(s.root)
  const roomInputs = ids.map((id) => {
    const n = s.byId.get(id)!
    const subRooms = (s.children.get(id) ?? []).filter((c) => c.room).map((c) => ({ id: c.id, title: c.title }))
    return {
      id,
      title: n.title,
      threads: s.subtreeSize.get(id) ?? 1,
      score: s.score.get(id) ?? 0,
      active: (s.score.get(id) ?? 0) > 0,
      subRooms,
    }
  })
  const { main, regions } = placeRegions(box, roomInputs, {
    id: s.root,
    title: rootNode?.title ?? "Main",
    threads: s.subtreeSize.get(s.root) ?? 1,
    score: s.score.get(s.root) ?? 0,
  })
  const regionById = new Map<number, Region>([[main.id, main], ...regions.map((r) => [r.id, r] as [number, Region])])

  // Directed morphisms between visible regions, bundled per ordered pair.
  const bundles = new Map<string, { from: number; to: number; count: number; truths: TruthCounts; kinds: Map<string, number> }>()
  for (const e of data.edges) {
    const a = s.topOf.get(e.from)
    const b = s.topOf.get(e.to)
    if (a == null || b == null || a === b) continue
    if (!regionById.has(a) || !regionById.has(b)) continue
    const key = `${a}>${b}`
    let bu = bundles.get(key)
    if (!bu) bundles.set(key, (bu = { from: a, to: b, count: 0, truths: emptyTruths(), kinds: new Map() }))
    bu.count++
    addTruth(bu.truths, e.truth)
    bu.kinds.set(e.kind, (bu.kinds.get(e.kind) ?? 0) + 1)
  }
  const morphisms: Morphism[] = [...bundles.values()]
    .sort((x, y) => x.from - y.from || x.to - y.to)
    .map((bu) => {
      const A = regionById.get(bu.from)!
      const B = regionById.get(bu.to)!
      const reverse = bundles.has(`${bu.to}>${bu.from}`)
      const dist = Math.hypot(B.cx - A.cx, B.cy - A.cy)
      const bend = reverse ? clamp(dist * 0.16, 12, 40) : clamp(dist * 0.08, 6, 22)
      const curve = curveBetween(A, B, bend, ARROW_GAP, ARROW_GAP + 1.5)
      const kind = dominantKind(bu.kinds)
      return {
        id: `m:${bu.from}>${bu.to}`,
        from: bu.from,
        to: bu.to,
        count: bu.count,
        settled: bundleSettled(bu.truths, bu.count),
        truths: bu.truths,
        kind,
        label: morphismLabel(kind, bu.count),
        curve,
        labelAt: bezierAt(curve, 0.5),
      }
    })

  // Undirected contacts (real overlaps) between visible regions, bundled per unordered pair.
  const contactMap = new Map<string, { a: number; b: number; memory: number; todo: number; labels: string[] }>()
  for (const o of data.overlaps ?? []) {
    const rs = [...new Set(o.threads.map((t) => s.topOf.get(t)).filter((r): r is number => r != null && regionById.has(r)))].sort((x, y) => x - y)
    for (let i = 0; i < rs.length; i++) {
      for (let j = i + 1; j < rs.length; j++) {
        const key = `${rs[i]}~${rs[j]}`
        let c = contactMap.get(key)
        if (!c) contactMap.set(key, (c = { a: rs[i], b: rs[j], memory: 0, todo: 0, labels: [] }))
        if (o.kind === "memory") c.memory++
        else c.todo++
        if (c.labels.length < 6) c.labels.push(o.label)
      }
    }
  }
  const contacts: Contact[] = [...contactMap.values()]
    .sort((x, y) => x.a - y.a || x.b - y.b)
    .map((c) => {
      const A = regionById.get(c.a)!
      const B = regionById.get(c.b)!
      const hasMorph = bundles.has(`${c.a}>${c.b}`) || bundles.has(`${c.b}>${c.a}`)
      const dist = Math.hypot(B.cx - A.cx, B.cy - A.cy)
      // Bend contacts opposite to morphisms so the two never sit on top of each other.
      const bend = hasMorph ? -clamp(dist * 0.18, 14, 44) : -clamp(dist * 0.05, 0, 12)
      return { id: `c:${c.a}~${c.b}`, ...c, curve: curveBetween(A, B, bend, 1, 1) }
    })

  const crossings = findCrossings([
    ...contacts.map((c) => ({ id: c.id, curve: c.curve })),
    ...morphisms.map((m) => ({ id: m.id, curve: m.curve })),
  ])

  // Labels: regions first (required), then morphisms (highest-traffic first, never inside any region ellipse).
  const regionBoxes: Box[] = []
  const regionReqs = [main, ...regions].map((r) => {
    const size = r.isMain ? LABEL_SIZE + 1 : LABEL_SIZE
    const maxChars = Math.max(4, Math.floor((r.rx * 2 - 8) / (size * 0.56)))
    const text = trunc(r.title, Math.max(maxChars, 6))
    const inside = { x: r.cx, y: r.subRooms.length ? r.cy - r.ry * 0.18 : r.cy, anchor: "middle" as const }
    return {
      id: `r:${r.id}`,
      text,
      size,
      required: true,
      candidates: [inside, { x: r.cx, y: r.cy + r.ry + size, anchor: "middle" as const }, { x: r.cx, y: r.cy - r.ry - size * 0.8, anchor: "middle" as const }],
    }
  })
  const regionLabels = placeLabels(regionReqs, box)
  for (const l of regionLabels) regionBoxes.push(labelBox(l))
  const regionEllipses: Box[] = [main, ...regions].map((r) => ({
    x: r.cx - r.rx + 2,
    y: r.cy - r.ry + 2,
    w: Math.max(0, r.rx * 2 - 4),
    h: Math.max(0, r.ry * 2 - 4),
  }))
  const morphByPriority = [...morphisms].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
  const morphLabels = placeLabels(
    morphByPriority.map((m) => ({ id: m.id, text: m.label, size: box.w < 460 ? 9.5 : 10.5, candidates: labelCandidates(m.curve, 7) })),
    box,
    [...regionBoxes, ...regionEllipses],
  )
  for (const l of morphLabels) {
    const m = morphisms.find((x) => x.id === l.id)
    if (m) m.labelAt = { x: l.x, y: l.y + l.h / 2 }
  }
  return { box, main, regions, morphisms, contacts, crossings, labels: [...regionLabels, ...morphLabels], hiddenRooms: hidden }
}

// ---------- local chart ----------

export const CHART_MAX: Record<ToposScope, number> = { active: 12, all: 24 }

export const layoutChart = (data: SheafData, s: Structure, u: number, box: Box, scope: ToposScope, regionCenters: Map<number, Pt>): ChartLayout => {
  const uNode = s.byId.get(u)
  const title = uNode?.title ?? `#${u}`
  const portBand = 18
  const plane: Box = { x: box.x + portBand + 6, y: box.y + portBand + 14, w: Math.max(40, box.w - 2 * (portBand + 6)), h: Math.max(40, box.h - 2 * portBand - 22) }

  // Direct children of U; for the root only those that live in Main (threads), rooms are separate regions but are
  // also charted here as sub-parts of Main.
  const kids = [...(s.children.get(u) ?? [])]
  const childScore = (n: SheafNode) => {
    let sc = Math.min(60, n.turnCount) + LIVE_BONUS[n.state]
    if (n.room) sc += 1
    return sc
  }
  const ranked = kids.sort((a, b) => childScore(b) - childScore(a) || (b.lastAt ?? 0) - (a.lastAt ?? 0) || a.id - b.id)
  const live = ranked.filter((n) => childScore(n) > 0 || scope === "all")
  const pool = live.length ? live : ranked
  const cap = CHART_MAX[scope]
  const shown = pool.slice(0, cap)
  const hiddenPoints = kids.length - shown.length

  // Map any descendant of U to the shown child containing it (or U itself).
  const shownIds = new Set(shown.map((n) => n.id))
  const repOf = (id: number): number | null => {
    let cur = id
    for (let hops = 0; hops < 32; hops++) {
      if (cur === u) return u
      if (shownIds.has(cur)) return cur
      const n = s.byId.get(cur)
      if (!n || n.home == null || cur === s.root) return null
      cur = n.home
    }
    return null
  }
  const insideU = (id: number): boolean => {
    let cur: number | undefined = id
    for (let hops = 0; hops < 32 && cur != null; hops++) {
      if (cur === u) return true
      if (cur === s.root) return false
      const n = s.byId.get(cur)
      cur = n?.home ?? undefined
    }
    return false
  }

  // Lattice: U at the origin (upper-left of the plane), children on grid nodes.
  const total = shown.length + 1
  const aspect = plane.w / plane.h
  const cols = Math.max(1, Math.min(total, Math.round(Math.sqrt(total * aspect))))
  const rows = Math.max(1, Math.ceil(total / cols))
  const cellW = plane.w / cols
  const cellH = plane.h / rows
  const pos = (i: number): Pt => {
    const c = i % cols
    const r = Math.floor(i / cols)
    // Stagger odd rows slightly so arrows between grid neighbours don't overlap.
    const shift = r % 2 && cols > 1 ? cellW * 0.18 : 0
    return { x: plane.x + cellW * (c + 0.5) + shift - (r % 2 ? cellW * 0.09 : 0), y: plane.y + cellH * (r + 0.5) }
  }
  const points: ChartPoint[] = [
    { id: u, title, room: true, self: true, ...pos(0), state: uNode?.state ?? "idle" },
    ...shown.map((n, i) => ({ id: n.id, title: n.title, room: n.room, self: false, ...pos(i + 1), state: n.state })),
  ]
  const pointById = new Map(points.map((p) => [p.id, p]))
  const R = 4.5

  // Internal arrows among points; boundary arrows from points to ports.
  const inner = new Map<string, { from: number; to: number; count: number; truths: TruthCounts; kinds: Map<string, number> }>()
  const portAgg = new Map<number, { arrows: Map<string, { inner: number; dir: "in" | "out"; count: number; truths: TruthCounts }>; overlaps: number }>()
  const portOf = (outsideId: number) => {
    const region = s.topOf.get(outsideId) ?? s.root
    let p = portAgg.get(region)
    if (!p) portAgg.set(region, (p = { arrows: new Map(), overlaps: 0 }))
    return p
  }
  for (const e of data.edges) {
    const fin = insideU(e.from)
    const tin = insideU(e.to)
    if (fin && tin) {
      const a = repOf(e.from)
      const b = repOf(e.to)
      if (a == null || b == null || a === b) continue
      const key = `${a}>${b}`
      let bu = inner.get(key)
      if (!bu) inner.set(key, (bu = { from: a, to: b, count: 0, truths: emptyTruths(), kinds: new Map() }))
      bu.count++
      addTruth(bu.truths, e.truth)
      bu.kinds.set(e.kind, (bu.kinds.get(e.kind) ?? 0) + 1)
    } else if (fin || tin) {
      const innerId = repOf(fin ? e.from : e.to)
      if (innerId == null) continue
      const p = portOf(fin ? e.to : e.from)
      const dir: "in" | "out" = fin ? "out" : "in"
      const key = `${innerId}:${dir}`
      const a = p.arrows.get(key) ?? { inner: innerId, dir, count: 0, truths: emptyTruths() }
      a.count++
      addTruth(a.truths, e.truth)
      p.arrows.set(key, a)
    }
  }
  for (const o of data.overlaps ?? []) {
    const ins = o.threads.filter(insideU)
    const outs = o.threads.filter((t) => !insideU(t) && s.byId.has(t))
    if (!ins.length || !outs.length) continue
    for (const r of new Set(outs.map((t) => s.topOf.get(t) ?? s.root))) {
      let p = portAgg.get(r)
      if (!p) portAgg.set(r, (p = { arrows: new Map(), overlaps: 0 }))
      p.overlaps++
    }
  }

  // Ports sit on the chart frame, on the side facing that region in the global canvas.
  const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 }
  const uCenter = regionCenters.get(s.topOf.get(u) ?? u) ?? regionCenters.get(u) ?? center
  const portList = [...portAgg.entries()].sort((a, b) => a[0] - b[0])
  const bySide: Record<ChartPort["side"], number[]> = { top: [], right: [], bottom: [], left: [] }
  for (const [region] of portList) {
    const rc = regionCenters.get(region)
    let dx = rc ? rc.x - uCenter.x : 1
    const dy = rc ? rc.y - uCenter.y : 0
    if (!dx && !dy) dx = 1
    const side: ChartPort["side"] = Math.abs(dx) * (box.h / box.w) >= Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "bottom" : "top"
    bySide[side].push(region)
  }
  // Keep at most 4 ports per side; rebalance overflow to the emptiest side.
  const sides: ChartPort["side"][] = ["right", "top", "bottom", "left"]
  for (const sd of sides) {
    while (bySide[sd].length > 4) {
      const target = sides.reduce((m, x) => (bySide[x].length < bySide[m].length ? x : m), sides[0])
      if (bySide[target].length >= 4) break
      bySide[target].push(bySide[sd].pop()!)
    }
  }
  const ports: ChartPort[] = []
  for (const sd of sides) {
    const list = bySide[sd].slice(0, 6)
    list.forEach((region, i) => {
      const f = (i + 1) / (list.length + 1)
      const x = sd === "left" ? box.x + 4 : sd === "right" ? box.x + box.w - 4 : box.x + box.w * f
      const y = sd === "top" ? box.y + 16 : sd === "bottom" ? box.y + box.h - 4 : box.y + 16 + (box.h - 20) * f
      const agg = portAgg.get(region)!
      const port: ChartPort = {
        id: `p:${region}`,
        region,
        title: s.byId.get(region)?.title ?? `#${region}`,
        x,
        y,
        side: sd,
        arrows: [],
        overlaps: agg.overlaps,
      }
      for (const [key, a] of [...agg.arrows.entries()].sort((p, q) => p[0].localeCompare(q[0]))) {
        const pt = pointById.get(a.inner)
        if (!pt) continue
        const P = { x, y }
        const mid = { x: (P.x + pt.x) / 2, y: (P.y + pt.y) / 2 }
        const dx = pt.x - P.x
        const dy = pt.y - P.y
        const len = Math.hypot(dx, dy) || 1
        const bend = a.dir === "in" ? 10 : -10
        const c = { x: mid.x + (-dy / len) * bend, y: mid.y + (dx / len) * bend }
        const towardPt = (from: Pt, to: Pt, r: number) => {
          const ddx = to.x - from.x
          const ddy = to.y - from.y
          const l = Math.hypot(ddx, ddy) || 1
          return { x: from.x + (ddx / l) * r, y: from.y + (ddy / l) * r }
        }
        const nearPt = towardPt(pt, c, R + ARROW_GAP)
        const nearPort = towardPt(P, c, 3)
        const curve = a.dir === "in" ? { p0: nearPort, c, p1: nearPt } : { p0: nearPt, c, p1: nearPort }
        port.arrows.push({
          id: `pa:${region}:${key}`,
          inner: a.inner,
          dir: a.dir,
          count: a.count,
          settled: bundleSettled(a.truths, a.count),
          truths: a.truths,
          curve,
        })
      }
      ports.push(port)
    })
  }

  const arrows: ChartArrow[] = [...inner.values()]
    .sort((x, y) => x.from - y.from || x.to - y.to)
    .map((bu) => {
      const A = pointById.get(bu.from)!
      const B = pointById.get(bu.to)!
      const reverse = inner.has(`${bu.to}>${bu.from}`)
      const dist = Math.hypot(B.x - A.x, B.y - A.y)
      const bend = reverse ? clamp(dist * 0.18, 8, 28) : clamp(dist * 0.1, 5, 18)
      const curve = curveBetween({ cx: A.x, cy: A.y, rx: R, ry: R }, { cx: B.x, cy: B.y, rx: R, ry: R }, bend, ARROW_GAP, ARROW_GAP + 1)
      const kind = dominantKind(bu.kinds)
      return {
        id: `ca:${bu.from}>${bu.to}`,
        from: bu.from,
        to: bu.to,
        count: bu.count,
        settled: bundleSettled(bu.truths, bu.count),
        truths: bu.truths,
        kind,
        curve,
        labelAt: bezierAt(curve, 0.5),
      }
    })

  // Internal commutative arrows bridge each other with crisp halos; boundary port rays stay whisper-light
  // in the background (highlighting on hover) so they never shred the internal diagram.
  const crossings = findCrossings(arrows.map((a) => ({ id: a.id, curve: a.curve })))

  // Labels: points (right of the dot, else left / below / above), then ports, then internal arrow labels.
  const maxChars = clamp(Math.floor((cellW - 14) / (10 * 0.56)), 6, 26)
  const pointReqs = points.map((p) => {
    const text = trunc(p.title, p.self ? maxChars + 4 : maxChars)
    return {
      id: `pt:${p.id}`,
      text,
      size: p.self ? 11 : 10,
      required: true,
      candidates: [
        { x: p.x + 8, y: p.y, anchor: "start" as const },
        { x: p.x, y: p.y + 13, anchor: "middle" as const },
        { x: p.x - 8, y: p.y, anchor: "end" as const },
        { x: p.x, y: p.y - 12, anchor: "middle" as const },
      ],
    }
  })
  const portReqs = ports.map((p) => {
    const text = trunc(p.title, 16)
    const cand =
      p.side === "top"
        ? [{ x: p.x, y: p.y - 9, anchor: "middle" as const }]
        : p.side === "bottom"
          ? [{ x: p.x, y: p.y - 10, anchor: "middle" as const }]
          : p.side === "left"
            ? [{ x: p.x + 6, y: p.y - 9, anchor: "start" as const }, { x: p.x + 6, y: p.y + 10, anchor: "start" as const }]
            : [{ x: p.x - 6, y: p.y - 9, anchor: "end" as const }, { x: p.x - 6, y: p.y + 10, anchor: "end" as const }]
    return { id: p.id, text, size: 9.5, candidates: cand }
  })
  const labelBounds: Box = { x: box.x, y: box.y, w: box.w, h: box.h }
  const pointLabels = placeLabels(pointReqs, labelBounds)
  const pointBoxes = pointLabels.map(labelBox)
  const portLabels = placeLabels(portReqs, labelBounds, [...pointBoxes, ...points.map((p) => ({ x: p.x - 5, y: p.y - 5, w: 10, h: 10 }))])
  const arrowLabels = placeLabels(
    arrows.map((a) => ({ id: a.id, text: morphismLabel(a.kind, a.count), size: 9.5, candidates: labelCandidates(a.curve, 6) })),
    labelBounds,
    [...pointBoxes, ...portLabels.map(labelBox)],
  )
  for (const l of arrowLabels) {
    const a = arrows.find((x) => x.id === l.id)
    if (a) a.labelAt = { x: l.x, y: l.y + l.h / 2 }
  }

  const step = 22
  const xs: number[] = []
  const ys: number[] = []
  for (let x = plane.x; x <= plane.x + plane.w + 0.5; x += step) xs.push(r1(x))
  for (let y = plane.y; y <= plane.y + plane.h + 0.5; y += step) ys.push(r1(y))

  return { box, plane, grid: { xs, ys }, u, title, points, arrows, ports, crossings, labels: [...pointLabels, ...portLabels, ...arrowLabels], hiddenPoints }
}

// ---------- whole diagram ----------

export const STACK_BELOW = 720

export const layoutTopos = ({
  data,
  scope,
  selected,
  width,
  height,
}: {
  data: SheafData
  scope: ToposScope
  selected: number | null
  width: number
  /** Available height (desktop); the stacked (mobile) layout grows to its natural height instead. */
  height?: number
}): ToposLayout => {
  const w = Math.max(280, Math.floor(width))
  const stacked = w < STACK_BELOW
  const s = buildStructure(data)
  let globalBox: Box
  let chartBox: Box
  let h: number
  if (stacked) {
    const gH = Math.round(clamp(w * 0.86, 260, 520))
    const cH = Math.round(clamp(w * 0.9, 280, 560))
    globalBox = { x: 6, y: 6, w: w - 12, h: gH }
    chartBox = { x: 10, y: gH + 54, w: w - 20, h: cH }
    h = gH + 54 + cH + 10
  } else {
    h = Math.round(clamp(height ?? w * 0.52, 380, 760))
    const gW = Math.round(w * 0.56)
    globalBox = { x: 8, y: 8, w: gW - 16, h: h - 16 }
    chartBox = { x: gW + 56, y: 30, w: w - gW - 56 - 10, h: h - 60 }
  }
  const global = layoutGlobal(data, s, scope, globalBox)
  const regionById = new Map<number, Region>([[global.main.id, global.main], ...global.regions.map((r) => [r.id, r] as [number, Region])])
  const sel = selected != null && regionById.has(selected) ? selected : null
  if (sel == null) return { w, h, stacked, global, chart: null, phi: null, selected: null }

  const centers = new Map<number, Pt>([...regionById.values()].map((r) => [r.id, { x: r.cx, y: r.cy }]))
  const chart = layoutChart(data, s, sel, chartBox, scope, centers)
  const U = regionById.get(sel)!
  let curve: Curve
  if (stacked) {
    // Exit horizontally toward the nearer outer margin so φ sweeps cleanly around the ring into the chart top.
    const gb = global.box
    const left = U.cx <= gb.x + gb.w / 2
    const edgeX = left ? 2 : w - 2
    const p1 = { x: chartBox.x + chartBox.w * (left ? 0.25 : 0.75), y: chartBox.y - 4 }
    const c = { x: edgeX, y: Math.max(U.cy + U.ry * 0.6, gb.y + gb.h - 24) }
    const p0 = ellipseExit(U.cx, U.cy, U.rx, U.ry, { x: edgeX, y: U.cy + U.ry * 0.35 }, 3)
    curve = { p0, c, p1 }
  } else {
    const p1 = { x: chartBox.x - 6, y: chartBox.y + chartBox.h * 0.5 }
    const p0 = ellipseExit(U.cx, U.cy, U.rx, U.ry, { x: U.cx + 1000, y: U.cy - 160 }, 3)
    const c = { x: (p0.x + p1.x) / 2, y: Math.min(p0.y, p1.y) - 40 }
    curve = { p0, c, p1 }
  }
  const labelT = stacked ? 0.78 : 0.5
  const m = bezierAt(curve, labelT)
  const t = bezierTangent(curve, labelT)
  const n = { x: t.y, y: -t.x }
  const flip = n.y > 0 ? -1 : 1
  const phiCrossings = findCrossings([
    ...global.contacts.map((c) => ({ id: c.id, curve: c.curve })),
    ...global.morphisms.map((mm) => ({ id: mm.id, curve: mm.curve })),
    { id: "phi", curve },
  ]).filter((x) => x.over === "phi")
  return {
    w,
    h,
    stacked,
    global,
    chart,
    phi: { curve, labelAt: { x: m.x + n.x * 11 * flip, y: m.y + n.y * 11 * flip }, crossings: phiCrossings },
    selected: sel,
  }
}

/** Default selection: the highest-scoring visible room, else Main. */
export const defaultSelection = (data: SheafData, scope: ToposScope): number => {
  const s = buildStructure(data)
  const { ids } = visibleRooms(s, scope)
  return ids[0] ?? data.root
}

export type { MereoOverlap }
