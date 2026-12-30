// Canvas 2D renderer for the Timewire pair view: two threads side by side as a double helix, with a rung for each day
// they wrote to each other. Also the shared rung and date-axis painters the cable view uses. Split from timewire-canvas.ts.
import {
  axisTickDays,
  cableLowerEnvelope,
  dayToX,
  doubleHelixPosition,
  fitCamera,
  formatIsoDay,
  mixRgb,
  placeAxisLabels,
  projectPoint,
  projectRing,
  sameRoomPartnerRgb,
  smoothActivityAt,
  TAU,
  type CableGeometry,
  type CameraFit,
  type DayBond,
  type GroupShades,
  type LabelBox,
  type PlacedFiber,
  type Rgb,
  type TimewireData,
} from "@/components/explorer/timewire-model"
import type { BondHitPoint, HitPoint, TimewireHitResult } from "@/components/explorer/timewire-canvas"

/** Draw one two-tone complementary DNA base-pair rung between projected points `pa` and `pb`. */
export function drawBasePairRung(
  ctx: CanvasRenderingContext2D,
  pa: [number, number, number, number],
  pb: [number, number, number, number],
  colA: string,
  colB: string,
  beadColor: string,
  width: number,
  alpha: number,
  direction: "ab" | "ba" | "both",
) {
  const mx = (pa[0] + pb[0]) / 2
  const my = (pa[1] + pb[1]) / 2
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.lineCap = "round"

  // Half 1: strand A -> midpoint
  ctx.strokeStyle = colA
  ctx.lineWidth = width
  ctx.beginPath()
  ctx.moveTo(pa[0], pa[1])
  ctx.lineTo(mx, my)
  ctx.stroke()

  // Half 2: midpoint -> strand B
  ctx.strokeStyle = colB
  ctx.beginPath()
  ctx.moveTo(mx, my)
  ctx.lineTo(pb[0], pb[1])
  ctx.stroke()

  // Hydrogen-bond joint bead at midpoint (slightly biased toward receiver when directional)
  const bias = direction === "ab" ? 0.14 : direction === "ba" ? -0.14 : 0
  const bx = mx + (pb[0] - pa[0]) * bias
  const by = my + (pb[1] - pa[1]) * bias
  ctx.fillStyle = beadColor
  ctx.beginPath()
  ctx.arc(bx, by, Math.max(1.35, width * 0.72), 0, TAU)
  ctx.fill()
  ctx.restore()
}

/** Draw the date axis under the cable's real bottom edge, over everything else, so no strand can hide it. */
export function drawAxisLabels(args: {
  ctx: CanvasRenderingContext2D
  W: number
  H: number
  days: string[]
  s0: number
  e: number
  win: number
  cam: CameraFit
  X: (day: number) => number
  /** Outer radius of everything drawn at `day`. */
  radiusAt: (day: number) => number
  occupied: LabelBox[]
  gap: number
  bgRgb: Rgb
  inkRgb: Rgb
}) {
  const { ctx, W, H, days, s0, e, win, cam, X, radiusAt, occupied, gap, bgRgb, inkRgb } = args
  const ringAt = (day: number) => projectRing(X(day), radiusAt(day), cam)
  const n = Math.max(1, Math.min(72, Math.ceil((e - s0) * 2)))
  const rings = Array.from({ length: n + 1 }, (_, i) => ringAt(s0 + ((e - s0) * i) / n))
  const inputs = axisTickDays(days, e, win)
    .filter((m) => m <= e - 1 || m === 0)
    .map((day) => {
      const text = formatIsoDay(days[day])
      return { day, text, width: ctx.measureText(text).width, ring: ringAt(Math.min(e, Math.max(day, s0))) }
    })
  const color = mixRgb(inkRgb, bgRgb, 0.18)
  ctx.save()
  ctx.globalAlpha = 1
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.lineWidth = 1
  ctx.lineCap = "butt"
  for (const { text, x, y, box, tick } of placeAxisLabels(inputs, cableLowerEnvelope(rings, W), W, H, occupied, gap)) {
    ctx.strokeStyle = mixRgb(inkRgb, bgRgb, 0.5)
    ctx.beginPath()
    ctx.moveTo(tick.x0, tick.y0)
    ctx.lineTo(tick.x1, tick.y1)
    ctx.stroke()
    ctx.fillStyle = `rgba(${bgRgb[0]},${bgRgb[1]},${bgRgb[2]},0.88)`
    ctx.beginPath()
    ctx.roundRect(box[0], box[1], box[2] - box[0], box[3] - box[1], 4)
    ctx.fill()
    ctx.fillStyle = color
    ctx.fillText(text, x, y)
  }
  ctx.restore()
}

export function drawDoubleHelixPair(args: {
  ctx: CanvasRenderingContext2D
  W: number
  H: number
  data: TimewireData
  geom: CableGeometry
  bondsByDay: Map<number, DayBond[]>
  shades: GroupShades[]
  bgRgb: Rgb
  ink: string
  inkRgb: Rgb
  sub: string
  dark: boolean
  cutT: number
  win: number
  yawDeg: number
  pitchDeg: number
  lay: number
  fiberA: PlacedFiber
  fiberB: PlacedFiber
}): TimewireHitResult {
  const {
    ctx,
    W,
    H,
    data,
    geom,
    bondsByDay,
    shades,
    bgRgb,
    ink,
    inkRgb,
    sub,
    dark,
    cutT,
    yawDeg,
    pitchDeg,
    lay,
    fiberA,
    fiberB,
  } = args

  const totalDays = Math.max(1, data.days.length)
  const win = Math.min(totalDays, Math.max(1, args.win))
  const e = Math.max(0.02, Math.min(cutT, totalDays - 0.02))
  const dIdx = Math.max(0, Math.min(totalDays - 1, Math.floor(e)))
  const step = win < 8 ? 0.1 : win < 30 ? 0.18 : 0.3
  const s0 = win >= totalDays - 0.5 ? 0 : Math.max(0, Math.ceil((e - win) / step) * step)

  const pairRadius = 0.36
  // Slightly wider than the helix, so its end caps and the dates below them stay in frame when seen end-on.
  const cam = fitCamera(W, H, yawDeg, pitchDeg, win, totalDays, () => pairRadius + 0.08)
  const X = (day: number) => dayToX(day, cutT, win, totalDays)
  const P = (xPos: number, y: number, z: number) => projectPoint(xPos, y, z, cam)

  const shadeA = shades[Math.max(0, Math.min(shades.length - 1, fiberA.groupIndex))]
  let shadeB = shades[Math.max(0, Math.min(shades.length - 1, fiberB.groupIndex))]
  // If both strands are from the same room bundle, give strand B a contrasting luminous hue
  // so the two DNA backbones and complementary base pairs remain unmistakable.
  if (fiberA.groupIndex === fiberB.groupIndex) {
    const altRgb = sameRoomPartnerRgb(dark)
    shadeB = {
      rgb: altRgb,
      q: [0.66, 0.5, 0.34, 0.18, 0.06, 0].map((m) => mixRgb(altRgb, bgRgb, m)),
      e: mixRgb(altRgb, [0, 0, 0], dark ? 0.72 : 0.42),
      h: mixRgb(altRgb, [255, 255, 255], 0.5),
    }
  }

  const maxTD = geom.maxRenderedDaily
  const queue: Array<[number, () => void]> = []
  const fiberHits: HitPoint[] = []
  const bondHits: BondHitPoint[] = []
  const idLow = Math.min(fiberA.thread.id, fiberB.thread.id)
  const idHigh = Math.max(fiberA.thread.id, fiberB.thread.id)
  const aIsLow = fiberA.thread.id === idLow

  // Subtle central helical axis
  ctx.save()
  ctx.strokeStyle = sub
  ctx.globalAlpha = 0.22
  ctx.lineWidth = 1
  ctx.setLineDash([3, 5])
  ctx.beginPath()
  const ax0 = P(X(s0), 0, 0)
  const ax1 = P(X(e), 0, 0)
  ctx.moveTo(ax0[0], ax0[1])
  ctx.lineTo(ax1[0], ax1[1])
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()

  // Two antiparallel helical backbones
  const pairEntries: Array<{ fiber: PlacedFiber; slot: 0 | 1; shade: GroupShades }> = [
    { fiber: fiberA, slot: 0, shade: shadeA },
    { fiber: fiberB, slot: 1, shade: shadeB },
  ]

  for (const { fiber, slot, shade } of pairEntries) {
    const startDay = Math.max(fiber.thread.firstDay, s0)
    if (startDay > e) continue
    let prev: [number, number, number, number] | null = null
    const startStep = Math.round(startDay / step)
    for (let i = startStep; i * step < e; i++) {
      const d0 = i * step
      const d1 = Math.min(e, d0 + step)
      if (!prev) {
        const o0 = doubleHelixPosition(slot, d0, lay, pairRadius)
        prev = P(X(d0), o0[0], o0[1])
      }
      const o1 = doubleHelixPosition(slot, d1, lay, pairRadius)
      const next = P(X(d1), o1[0], o1[1])
      const v = smoothActivityAt(fiber.thread, d0 + step / 2, maxTD)
      const u = prev
      const wd = Math.max(2.4, 0.042 * (0.48 + 0.82 * Math.sqrt(v)) * ((u[3] + next[3]) / 2))
      queue.push([
        (u[2] + next[2]) / 2,
        () => {
          ctx.globalAlpha = 1
          ctx.beginPath()
          ctx.moveTo(u[0], u[1])
          ctx.lineTo(next[0], next[1])
          ctx.lineCap = "round"
          ctx.strokeStyle = shade.e
          ctx.lineWidth = wd + 1.8
          ctx.stroke()

          ctx.beginPath()
          ctx.moveTo(u[0], u[1])
          ctx.lineTo(next[0], next[1])
          ctx.strokeStyle = shade.q[v > 0.01 ? Math.min(5, 2 + Math.floor(v * 5)) : 2]
          ctx.lineWidth = wd
          ctx.stroke()

          if (wd > 3.2) {
            ctx.beginPath()
            ctx.moveTo(u[0], u[1] - wd * 0.22)
            ctx.lineTo(next[0], next[1] - wd * 0.22)
            ctx.strokeStyle = shade.h
            ctx.globalAlpha = 0.52
            ctx.lineWidth = wd * 0.22
            ctx.stroke()
          }
        },
      ])
      fiberHits.push({ x: next[0], y: next[1], z: next[2], fiber, radius: Math.max(8, wd / 2 + 4), alpha: 1 })
      prev = next
    }
  }

  // DNA base-pair rungs for every visible day where A & B interacted
  const dStart = Math.max(0, Math.floor(s0))
  for (let d = dStart; d <= dIdx; d++) {
    const bonds = bondsByDay.get(d)
    if (!bonds) continue
    const bond = bonds.find((b) => b.a === idLow && b.b === idHigh)
    if (!bond) continue

    const sentAB = aIsLow ? bond.ab : bond.ba
    const sentBA = aIsLow ? bond.ba : bond.ab
    const isCutDay = d === dIdx

    const pushRung = (tDay: number, count: number, dir: "ab" | "ba") => {
      if (tDay < s0 || tDay > e) return
      const oA = doubleHelixPosition(0, tDay, lay, pairRadius)
      const oB = doubleHelixPosition(1, tDay, lay, pairRadius)
      const pA = P(X(tDay), oA[0], oA[1])
      const pB = P(X(tDay), oB[0], oB[1])
      const zMid = (pA[2] + pB[2]) / 2
      const rw = Math.max(1.6, Math.min(5.2, 1.35 + Math.sqrt(count) * 0.72))
      const alpha = isCutDay ? 1 : 0.88
      queue.push([
        zMid,
        () => {
          drawBasePairRung(ctx, pA, pB, shadeA.q[5], shadeB.q[5], isCutDay ? ink : shadeA.h, rw, alpha, dir)
        },
      ])
      bondHits.push({
        x: (pA[0] + pB[0]) / 2,
        y: (pA[1] + pB[1]) / 2,
        z: zMid,
        bond,
        radius: Math.max(9, rw + 6),
      })
    }

    const baseT = Math.min(e - 0.02, d + 0.5)
    if (sentAB > 0 && sentBA > 0) {
      // Bidirectional day: twin complementary hydrogen-bond rungs!
      pushRung(Math.max(s0, baseT - 0.16), sentAB, "ab")
      pushRung(Math.min(e, baseT + 0.16), sentBA, "ba")
    } else if (sentAB > 0) {
      pushRung(baseT, sentAB, "ab")
    } else if (sentBA > 0) {
      pushRung(baseT, sentBA, "ba")
    }
  }

  queue.sort((a, b) => a[0] - b[0])
  for (const item of queue) item[1]()

  // End caps + crisp strand labels at the cut point `e`
  ctx.globalAlpha = 1
  const pillBg = `rgba(${bgRgb[0]},${bgRgb[1]},${bgRgb[2]},0.88)`
  const strandLabelBoxes: LabelBox[] = []
  for (const { fiber, slot, shade } of pairEntries) {
    if (fiber.thread.firstDay > e) continue
    const o = doubleHelixPosition(slot, e, lay, pairRadius)
    const pt = P(X(e), o[0], o[1])
    ctx.fillStyle = shade.q[5]
    ctx.strokeStyle = ink
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.arc(pt[0], pt[1], 5.5, 0, TAU)
    ctx.fill()
    ctx.stroke()

    const label = fiber.thread.title
    const tw = ctx.measureText(label).width
    const lx = Math.max(tw / 2 + 6, Math.min(W - tw / 2 - 6, pt[0] + (slot === 0 ? 12 + tw / 2 : -12 - tw / 2)))
    const ly = Math.max(12, Math.min(H - 22, pt[1]))
    ctx.fillStyle = pillBg
    ctx.fillRect(lx - tw / 2 - 4, ly - 9, tw + 8, 18)
    strandLabelBoxes.push([lx - tw / 2 - 4, ly - 9, lx + tw / 2 + 4, ly + 9])
    ctx.fillStyle = shade.q[5]
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(label, lx, ly)
    fiberHits.push({ x: pt[0], y: pt[1], z: 99, fiber, radius: 12, alpha: 1 })
  }

  // Gap clears the end caps and backbone stroke width, which extend past the helix radius.
  drawAxisLabels({
    ctx,
    W,
    H,
    days: data.days,
    s0,
    e,
    win,
    cam,
    X,
    radiusAt: () => pairRadius,
    occupied: strandLabelBoxes,
    gap: 11,
    bgRgb,
    inkRgb,
  })

  return { fibers: fiberHits, bonds: bondHits, sources: [] }
}
