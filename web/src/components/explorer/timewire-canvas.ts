// Canvas 2D renderer for the 4D Timewire braided cable.
// Kept separate from TimewireView.tsx so animation/state plumbing stays small and legible.
import {
  activityAt,
  axisTickDays,
  buildGroupShades,
  cableRadiusScale,
  dayToX,
  fiberPosition,
  fitCamera,
  formatIsoDay,
  mixRgb,
  projectPoint,
  SHIELD_COLOR_DARK,
  SHIELD_COLOR_LIGHT,
  smoothActivityAt,
  TAU,
  type CableGeometry,
  type PlacedFiber,
  type Rgb,
  type TimewireData,
} from "@/components/explorer/timewire-model"

export type HitPoint = {
  x: number
  y: number
  z: number
  fiber: PlacedFiber
  radius: number
}

export type DayLinkEntry = { from: number; to: number; count: number }

export type TimewireDrawArgs = {
  canvas: HTMLCanvasElement
  data: TimewireData
  geom: CableGeometry
  linksByDay: Map<number, DayLinkEntry[]>
  cutT: number
  win: number
  yawDeg: number
  pitchDeg: number
  lay: number
  shield: boolean
  hovered: PlacedFiber | null
  isolatedGroup: number | null
}

let colorProbeCtx: CanvasRenderingContext2D | null | undefined

/** Resolve any CSS color (hex, rgb, oklch, color-mix) into [r, g, b] via a reusable 1×1 canvas. */
export function resolveCssRgb(color: string, fallback: Rgb): Rgb {
  if (!color) return fallback
  const hex = color.trim().match(/^#([\da-f]{6})$/i)
  if (hex) {
    const n = parseInt(hex[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  if (colorProbeCtx === undefined && typeof document !== "undefined") {
    const c = document.createElement("canvas")
    c.width = 1
    c.height = 1
    colorProbeCtx = c.getContext("2d", { willReadFrequently: true })
  }
  if (!colorProbeCtx) return fallback
  try {
    colorProbeCtx.clearRect(0, 0, 1, 1)
    colorProbeCtx.fillStyle = "#000000"
    colorProbeCtx.fillStyle = color
    colorProbeCtx.fillRect(0, 0, 1, 1)
    const d = colorProbeCtx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2]]
  } catch {
    return fallback
  }
}

export function drawTimewireCanvas(args: TimewireDrawArgs): HitPoint[] {
  const { canvas, data, geom, linksByDay, cutT, yawDeg, pitchDeg, lay, shield, hovered: hov, isolatedGroup: isoGroup } = args
  const ctx = canvas.getContext("2d")
  if (!ctx) return []

  const W = canvas.clientWidth
  const H = canvas.clientHeight
  if (W < 8 || H < 8) return []

  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const pw = Math.round(W * dpr)
  const ph = Math.round(H * dpr)
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw
    canvas.height = ph
  }

  const styles = getComputedStyle(canvas)
  const rootStyles = getComputedStyle(document.documentElement)
  const bgCss =
    styles.backgroundColor && styles.backgroundColor !== "rgba(0, 0, 0, 0)"
      ? styles.backgroundColor
      : rootStyles.getPropertyValue("--background").trim() || rootStyles.getPropertyValue("--surface").trim()
  const inkCss = rootStyles.getPropertyValue("--foreground").trim() || "#222222"
  const subCss = rootStyles.getPropertyValue("--muted-foreground").trim() || "#777777"
  const fontSans = rootStyles.getPropertyValue("--font-sans").trim() || "system-ui, sans-serif"

  const dark =
    document.documentElement.classList.contains("dark") ||
    resolveCssRgb(bgCss, [255, 255, 255]).reduce((a, b) => a + b, 0) / 3 < 128
  const bgRgb = resolveCssRgb(bgCss, dark ? [16, 50, 40] : [247, 247, 245])
  const inkRgb = resolveCssRgb(inkCss, dark ? [245, 245, 245] : [18, 18, 18])
  const subRgb = resolveCssRgb(subCss, dark ? [175, 182, 172] : [102, 102, 102])
  const ink = `rgb(${inkRgb[0]},${inkRgb[1]},${inkRgb[2]})`
  const sub = `rgb(${subRgb[0]},${subRgb[1]},${subRgb[2]})`
  const shieldHex = dark ? SHIELD_COLOR_DARK : SHIELD_COLOR_LIGHT
  const shades = buildGroupShades(geom.groups, bgRgb, dark)

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  ctx.font = `12px ${fontSans}`
  ctx.lineJoin = "round"

  const totalDays = Math.max(1, data.days.length)
  const win = Math.min(totalDays, Math.max(1, args.win))
  const e = Math.max(0.02, Math.min(cutT, totalDays - 0.02))
  const dIdx = Math.max(0, Math.min(totalDays - 1, Math.floor(e)))
  const roll = 0

  const cam = fitCamera(W, H, yawDeg, pitchDeg, win, totalDays)
  const X = (day: number) => dayToX(day, cutT, win, totalDays)
  const P = (xPos: number, y: number, z: number) => projectPoint(xPos, y, z, cam)
  const K = (day: number) => cableRadiusScale(geom.bornFrac, day, totalDays)

  const circ = (day: number, y: number, z: number, r: number) => {
    ctx.beginPath()
    for (let i = 0; i <= 28; i++) {
      const a = (i * TAU) / 28
      const p = P(X(day), y + r * Math.cos(a), z + r * Math.sin(a))
      if (i) ctx.lineTo(p[0], p[1])
      else ctx.moveTo(p[0], p[1])
    }
    ctx.closePath()
  }

  const queue: Array<[number, () => void]> = []
  const hits: HitPoint[] = []
  const step = win < 8 ? 0.125 : win < 30 ? 0.25 : 0.5
  const s0 = win >= totalDays - 0.5 ? 0 : Math.max(0, Math.ceil((e - win) / step) * step)

  if (win >= totalDays - 0.5 && e < totalDays - 0.2) {
    ctx.strokeStyle = sub
    ctx.globalAlpha = 0.35
    ctx.lineWidth = 1
    ctx.setLineDash([2, 5])
    ctx.beginPath()
    const a = P(X(e), 0, 0)
    const b = P(X(totalDays), 0, 0)
    ctx.moveTo(a[0], a[1])
    ctx.lineTo(b[0], b[1])
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 1
  }

  const Ks: number[] = []
  const kCount = Math.ceil(totalDays / step) + 2
  for (let i = 0; i <= kCount; i++) Ks[i] = K(i * step)

  const isFiberDimmed = (f: PlacedFiber): boolean => {
    if (hov) return hov.thread.id !== f.thread.id
    if (isoGroup !== null) return f.groupIndex !== isoGroup
    return false
  }

  const fRad = geom.fiberRadius
  const maxTD = geom.maxRenderedDaily

  for (const fiber of geom.fibers) {
    const s = fiber.thread
    if (s.firstDay > e) continue
    const c0 = shades[Math.max(0, Math.min(shades.length - 1, fiber.groupIndex))]
    let prev: [number, number, number, number] | null = null
    const startStep = Math.round(Math.max(s.firstDay, s0) / step)
    for (let i = startStep; i * step < e; i++) {
      const d0 = i * step
      const d1 = Math.min(e, d0 + step)
      if (!prev) {
        const o = fiberPosition(fiber, geom.bundles, d0, Ks[i] ?? K(d0), lay, roll)
        prev = P(X(d0), o[0], o[1])
      }
      const k1 = d1 === d0 + step ? (Ks[i + 1] ?? K(d1)) : K(d1)
      const o1 = fiberPosition(fiber, geom.bundles, d1, k1, lay, roll)
      const next = P(X(d1), o1[0], o1[1])
      const v = smoothActivityAt(s, d0 + step / 2, maxTD)
      const u = prev
      const k0 = Ks[i] ?? K(d0)
      const wd = Math.max(
        0.7,
        (fiber.groupIndex ? fRad * 1.85 : 0.19) *
          (0.32 + 0.68 * Math.sqrt(v)) *
          (fiber.groupIndex ? k0 : 0.6 + 0.4 * k0) *
          ((u[3] + next[3]) / 2),
      )
      const dim = isFiberDimmed(fiber)
      queue.push([
        (u[2] + next[2]) / 2,
        () => {
          ctx.globalAlpha = dim ? 0.14 : 1
          const len = Math.hypot(next[0] - u[0], next[1] - u[1]) || 1
          const ex = ((next[0] - u[0]) / len) * 0.8
          const ey = ((next[1] - u[1]) / len) * 0.8
          if (wd > 2) {
            ctx.beginPath()
            ctx.moveTo(u[0] + ex, u[1] + ey)
            ctx.lineTo(next[0], next[1])
            ctx.lineCap = "butt"
            ctx.strokeStyle = c0.e
            ctx.lineWidth = wd + 1.4
            ctx.stroke()
          }
          ctx.beginPath()
          ctx.moveTo(u[0] - ex * 1.5, u[1] - ey * 1.5)
          ctx.lineTo(next[0] + ex, next[1] + ey)
          ctx.lineCap = wd > 2 ? "butt" : "round"
          ctx.strokeStyle = c0.q[fiber.groupIndex ? (v > 0.01 ? Math.min(5, 1 + Math.floor(v * 7)) : 0) : 5]
          ctx.lineWidth = wd
          ctx.stroke()
          if (wd > 3 && !dim) {
            ctx.beginPath()
            ctx.moveTo(u[0] - ex, u[1] - ey - wd * 0.24)
            ctx.lineTo(next[0] + ex, next[1] + ey - wd * 0.24)
            ctx.strokeStyle = c0.h
            ctx.globalAlpha = 0.55
            ctx.lineWidth = wd * 0.2
            ctx.stroke()
          }
        },
      ])
      hits.push({ x: next[0], y: next[1], z: next[2], fiber, radius: Math.max(5, wd / 2 + 2) })
      prev = next
    }
  }

  for (const w of geom.bundles) {
    if (w.groupIndex === 0 || w.n === 0) continue
    const c0 = shades[w.groupIndex]
    let prev: [number, number, number, number] | null = null
    const startStep = Math.round(Math.max(w.firstBorn, s0) / step)
    const sleeveDim =
      (hov && hov.groupIndex !== w.groupIndex) || (isoGroup !== null && isoGroup !== w.groupIndex)
    for (let i = startStep; i * step < e; i++) {
      const at = (day: number) => {
        const an = w.a + roll + lay * day * 0.17
        const k = K(day)
        return P(X(day), w.p * k * Math.cos(an), w.p * k * Math.sin(an))
      }
      prev = prev || at(i * step)
      const u = prev
      const next = at(Math.min(e, i * step + step))
      const wd = 2 * (w.r + 0.012) * (Ks[i] ?? K(i * step)) * ((u[3] + next[3]) / 2)
      queue.push([
        (u[2] + next[2]) / 2 - w.r,
        () => {
          ctx.globalAlpha = sleeveDim ? 0.03 : 0.13
          ctx.lineCap = "butt"
          ctx.strokeStyle = c0.q[5]
          ctx.lineWidth = wd
          ctx.beginPath()
          ctx.moveTo(u[0], u[1])
          ctx.lineTo(next[0], next[1])
          ctx.stroke()
        },
      ])
      prev = next
    }
  }

  if (shield) {
    const jobs = data.daily.runsAgent
    for (let d = 0; d < totalDays; d++) {
      const n = jobs[d] ?? 0
      if (n <= 0 || d > e || d + 1 < s0) continue
      const cap = Math.min(n, 220)
      for (let i = 0; i < cap; i++) {
        const u = d + ((i * 0.7548) % 1) * 0.95
        if (u > e || u < s0) continue
        const dir = i % 2 ? 1 : -1
        const an = i * 2.39996 + d * 1.3 + roll
        const len = 0.42
        const R = 0.665
        const k = K(u)
        const p0 = P(X(u), R * k * Math.cos(an), R * k * Math.sin(an))
        const p1 = P(X(Math.min(e, u + len)), R * k * Math.cos(an + dir * 0.17), R * k * Math.sin(an + dir * 0.17))
        queue.push([
          (p0[2] + p1[2]) / 2,
          () => {
            ctx.globalAlpha = hov || isoGroup !== null ? 0.12 : 0.85
            ctx.strokeStyle = shieldHex
            ctx.lineCap = "round"
            ctx.lineWidth = Math.max(0.8, 0.0085 * p0[3])
            ctx.beginPath()
            ctx.moveTo(p0[0], p0[1])
            ctx.lineTo(p1[0], p1[1])
            ctx.stroke()
          },
        ])
      }
    }
  }

  const drawBody = () => {
    queue.sort((a, b) => a[0] - b[0])
    for (const item of queue) item[1]()
  }

  if (cam.sy >= 0) drawBody()

  // Cut cross-section disc at day `e`.
  const kCut = K(e)
  const Rcut = 0.665 * kCut
  ctx.globalAlpha = 1
  circ(e, 0, 0, Rcut + 0.03)
  ctx.fillStyle = mixRgb([136, 135, 128], bgRgb, dark ? 0.58 : 0.42)
  ctx.fill()
  circ(e, 0, 0, Rcut + 0.008)
  ctx.fillStyle = mixRgb(bgRgb, [136, 135, 128], 0.09)
  ctx.fill()

  if (shield) {
    const n = data.daily.runsAgent[dIdx] ?? 0
    if (n > 0) {
      const cap = Math.min(n, 240)
      ctx.fillStyle = shieldHex
      for (let i = 0; i < cap; i++) {
        const g = (i * TAU) / cap + roll
        const p = P(X(e), Rcut * 0.975 * Math.cos(g), Rcut * 0.975 * Math.sin(g))
        ctx.beginPath()
        ctx.arc(p[0], p[1], Math.max(1.1, 0.009 * p[3]), 0, TAU)
        ctx.fill()
      }
    }
  }

  const labels: Array<[string, [number, number, number, number]]> = []
  for (const w of geom.bundles) {
    if (w.n === 0 || w.firstBorn > e) continue
    const an = w.a + roll + lay * e * 0.17
    const y = w.p * Math.cos(an) * kCut
    const z = w.p * Math.sin(an) * kCut
    if (w.groupIndex > 0) {
      const c0 = shades[w.groupIndex]
      const dim =
        (hov && hov.groupIndex !== w.groupIndex) || (isoGroup !== null && isoGroup !== w.groupIndex)
      ctx.globalAlpha = dim ? 0.25 : 1
      circ(e, y, z, (w.r + 0.012) * kCut)
      ctx.fillStyle = mixRgb(c0.rgb, bgRgb, 0.84)
      ctx.fill()
      ctx.strokeStyle = c0.q[5]
      ctx.lineWidth = 1.4
      ctx.stroke()
      const m = (Rcut + 0.11) / Math.max(0.05, w.p * kCut)
      labels.push([w.group.title, P(X(e), y * m, z * m)])
    }
  }

  const facePos = new Map<number, [number, number, number, number]>()
  for (const fiber of geom.fibers) {
    const s = fiber.thread
    if (s.firstDay > e) continue
    const c0 = shades[Math.max(0, Math.min(shades.length - 1, fiber.groupIndex))]
    const o = fiberPosition(fiber, geom.bundles, e, kCut, lay, roll)
    const v = activityAt(s, e, maxTD)
    const r = fiber.groupIndex ? fRad * 0.92 * kCut : 0.1 * (0.6 + 0.4 * kCut)
    const dim = isFiberDimmed(fiber)
    const isActive = hov?.thread.id === s.id
    circ(e, o[0], o[1], r * (0.34 + 0.66 * Math.sqrt(v)))
    ctx.globalAlpha = dim ? 0.28 : 1
    ctx.fillStyle = c0.q[v > 0 ? Math.min(5, 2 + Math.floor(v * 6)) : 1]
    ctx.fill()
    if (v > 0 || isActive) {
      ctx.strokeStyle = isActive ? ink : c0.e
      ctx.lineWidth = isActive ? 2.1 : 0.8
      ctx.stroke()
    }
    const fp = P(X(e), o[0], o[1])
    facePos.set(s.id, fp)
    hits.push({ x: fp[0], y: fp[1], z: 99, fiber, radius: Math.max(6, r * 2 * fp[3]) })
  }

  const dayLinks = linksByDay.get(dIdx)
  if (dayLinks && dayLinks.length > 0) {
    const center = P(X(e), 0, 0)
    for (const l of dayLinks) {
      const pa = facePos.get(l.from)
      const pb = facePos.get(l.to)
      if (!pa || !pb) continue
      const fa = geom.fiberById.get(l.from)
      const fb = geom.fiberById.get(l.to)
      const linkDim =
        (hov && hov.thread.id !== l.from && hov.thread.id !== l.to) ||
        (isoGroup !== null && fa?.groupIndex !== isoGroup && fb?.groupIndex !== isoGroup)
      const mx = (pa[0] + pb[0]) / 2
      const my = (pa[1] + pb[1]) / 2
      ctx.globalAlpha = linkDim ? 0.08 : 0.78
      ctx.strokeStyle = ink
      ctx.lineWidth = 0.6 + Math.sqrt(l.count) * 0.4
      ctx.beginPath()
      ctx.moveTo(pa[0], pa[1])
      ctx.quadraticCurveTo(mx + (center[0] - mx) * 0.55, my + (center[1] - my) * 0.55, pb[0], pb[1])
      ctx.stroke()
    }
  }

  if (cam.sy < 0) {
    ctx.globalAlpha = 1
    drawBody()
  }

  ctx.globalAlpha = 1
  ctx.textBaseline = "middle"
  const origin = P(X(e), 0, 0)
  const usedBoxes: Array<[number, number, number, number]> = []
  if (cam.sy >= 0) {
    const pillBg = `rgba(${bgRgb[0]},${bgRgb[1]},${bgRgb[2]},0.84)`
    for (const [label, pt] of labels) {
      const tw = ctx.measureText(label).width
      const dx = pt[0] - origin[0]
      let lx = pt[0] + (dx > 8 ? tw / 2 : dx < -8 ? -tw / 2 : 0)
      lx = Math.max(tw / 2 + 4, Math.min(W - tw / 2 - 4, lx))
      const ly = Math.max(10, Math.min(H - 10, pt[1]))
      const box: [number, number, number, number] = [lx - tw / 2 - 3, ly - 8, lx + tw / 2 + 3, ly + 8]
      if (usedBoxes.some((u) => box[0] < u[2] && box[2] > u[0] && box[1] < u[3] && box[3] > u[1])) continue
      usedBoxes.push(box)
      ctx.fillStyle = pillBg
      ctx.fillRect(box[0], box[1], box[2] - box[0], 16)
      ctx.fillStyle = ink
      ctx.textAlign = "center"
      ctx.fillText(label, lx, ly)
    }
  }

  ctx.fillStyle = sub
  ctx.textAlign = "center"
  const ticks = axisTickDays(data.days, e, win)
  for (const m of ticks) {
    if (m > e - 1 && m > 0) continue
    const p = P(X(Math.max(m, s0)), -0.72 * K(m) - 0.12, 0)
    ctx.fillText(formatIsoDay(data.days[m]), Math.max(28, Math.min(W - 28, p[0])), Math.min(H - 10, p[1]))
  }

  return hits
}
