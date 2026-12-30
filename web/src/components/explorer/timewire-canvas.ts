// Canvas 2D renderer for the 4D Timewire braided cable + DNA base-pair interaction rungs.
// Kept separate from TimewireView.tsx so animation/state plumbing stays small and legible.
import {
  activityAt,
  axisTickDays,
  cableLowerEnvelope,
  buildGroupShades,
  cableRadiusScale,
  cableRoll,
  dayToX,
  doubleHelixPosition,
  fiberPosition,
  fitCamera,
  formatIsoDay,
  mixRgb,
  placeAxisLabels,
  projectPoint,
  projectRing,
  SHELL_SHIELD_COLOR_DARK,
  SHELL_SHIELD_COLOR_LIGHT,
  SHIELD_COLOR_DARK,
  SHIELD_COLOR_LIGHT,
  sameRoomPartnerRgb,
  shieldJobsAt,
  smoothActivityAt,
  sourcePositions,
  TAU,
  type CableGeometry,
  type CameraFit,
  type DayBond,
  type GroupShades,
  type LabelBox,
  type PlacedFiber,
  type Rgb,
  type SourceWire,
  type TimewireData,
} from "@/components/explorer/timewire-model"

/** Below this width devices and accounts share one column. */
const NARROW_PX = 560
/** Drawn thickness of a device or account, on the scale of `CableBundle.fiberR`. */
const WIRE_R = 0.036

export type HitPoint = {
  x: number
  y: number
  z: number
  fiber: PlacedFiber
  radius: number
}

export type BondHitPoint = {
  x: number
  y: number
  z: number
  bond: DayBond
  radius: number
}

export type SourceHitPoint = {
  x: number
  y: number
  z: number
  wire: SourceWire
  radius: number
}

export type TimewireHitResult = {
  fibers: HitPoint[]
  bonds: BondHitPoint[]
  sources: SourceHitPoint[]
}

export type DayLinkEntry = { from: number; to: number; count: number }

export type TimewireDrawArgs = {
  canvas: HTMLCanvasElement
  data: TimewireData
  geom: CableGeometry
  linksByDay: Map<number, DayLinkEntry[]>
  bondsByDay: Map<number, DayBond[]>
  /** Devices and accounts, in the shared order. */
  wires: SourceWire[]
  /** The device or account under the pointer, else the chosen one. */
  wire: SourceWire | null
  cutT: number
  win: number
  yawDeg: number
  pitchDeg: number
  lay: number
  shield: boolean
  bonds: boolean
  helixMode: boolean
  hovered: PlacedFiber | null
  selected: PlacedFiber | null
  partner: PlacedFiber | null
  partnerIds: Set<number> | null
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

/** Draw one two-tone complementary DNA base-pair rung between projected points `pa` and `pb`. */
function drawBasePairRung(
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
function drawAxisLabels(args: {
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

function drawDoubleHelixPair(args: {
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
      fiberHits.push({ x: next[0], y: next[1], z: next[2], fiber, radius: Math.max(8, wd / 2 + 4) })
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
    fiberHits.push({ x: pt[0], y: pt[1], z: 99, fiber, radius: 12 })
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

export function drawTimewireCanvas(args: TimewireDrawArgs): TimewireHitResult {
  const {
    canvas,
    data,
    geom,
    linksByDay,
    bondsByDay,
    wires,
    wire,
    cutT,
    yawDeg,
    pitchDeg,
    lay,
    shield,
    bonds,
    helixMode,
    hovered: hov,
    selected: sel,
    partner,
    partnerIds,
    isolatedGroup: isoGroup,
  } = args
  const ctx = canvas.getContext("2d")
  if (!ctx) return { fibers: [], bonds: [], sources: [] }

  const W = canvas.clientWidth
  const H = canvas.clientHeight
  if (W < 8 || H < 8) return { fibers: [], bonds: [], sources: [] }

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
  const shellHex = dark ? SHELL_SHIELD_COLOR_DARK : SHELL_SHIELD_COLOR_LIGHT
  const shades = buildGroupShades(geom.groups, bgRgb, dark)

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, W, H)
  ctx.font = `12px ${fontSans}`
  ctx.lineJoin = "round"

  // Pure antiparallel Double-Helix view when a DNA pair is focused in helix mode.
  if (helixMode && sel && partner) {
    return drawDoubleHelixPair({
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
      win: args.win,
      yawDeg,
      pitchDeg,
      lay,
      fiberA: sel,
      fiberB: partner,
    })
  }

  const totalDays = Math.max(1, data.days.length)
  const win = Math.min(totalDays, Math.max(1, args.win))
  const e = Math.max(0.02, Math.min(cutT, totalDays - 0.02))
  const dIdx = Math.max(0, Math.min(totalDays - 1, Math.floor(e)))
  const roll = cableRoll(lay, e)

  const K = (day: number) => cableRadiusScale(geom.bornFrac, day, totalDays)
  // Outermost thing drawn at a day: the shell-job dots just outside the cut disc.
  const outerRadius = (day: number) => 0.665 * K(day) + 0.055
  const narrow = W < NARROW_PX
  const wirePos = sourcePositions(wires, narrow)
  // Labels stand on the side the wires turn to, so the room kept for them follows the camera.
  const labelRoom = Math.min(W * 0.27, 10 + wires.reduce((m, w) => Math.max(m, ctx.measureText(w.source.label).width), 0))
  const cam = fitCamera(W, H, yawDeg, pitchDeg, win, totalDays, outerRadius, wirePos, labelRoom * Math.sin((yawDeg * TAU) / 360), {
    x: dayToX(e, cutT, win, totalDays),
    radius: outerRadius(e) + 0.1,
  })
  // Seen straight down the cable, the cut face is the Organigram and everything on it can be named.
  const above = cam.sy > 0.97 && cam.cp > 0.97
  const accent = resolveCssRgb(styles.getPropertyValue("--mesh-accent").trim(), inkRgb)
  const deviceRgb = resolveCssRgb(styles.getPropertyValue("--mesh-scope").trim(), subRgb)
  const wireRgb = (w: SourceWire): Rgb => (w.source.kind === "account" ? accent : deviceRgb)
  const X = (day: number) => dayToX(day, cutT, win, totalDays)
  const P = (xPos: number, y: number, z: number) => projectPoint(xPos, y, z, cam)

  const circ = (day: number, y: number, z: number, r: number) => {
    ctx.beginPath()
    for (let i = 0; i <= 64; i++) {
      const a = (i * TAU) / 64
      const p = P(X(day), y + r * Math.cos(a), z + r * Math.sin(a))
      if (i) ctx.lineTo(p[0], p[1])
      else ctx.moveTo(p[0], p[1])
    }
    ctx.closePath()
  }

  const queue: Array<[number, () => void]> = []
  const fiberHits: HitPoint[] = []
  const bondHits: BondHitPoint[] = []
  const wireHits: SourceHitPoint[] = []
  // About 126 steps across the whole cable however long the history grows.
  const step = win < 8 ? 0.125 : win < 30 ? 0.25 : Math.max(0.5, Math.round(win / 63) / 2)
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

  const bundleAngle = (a: number, day: number) => a + cableRoll(lay, e - day)

  const Ks: number[] = []
  const kCount = Math.ceil(totalDays / step) + 2
  for (let i = 0; i <= kCount; i++) Ks[i] = K(i * step)

  const focusFiber = sel ?? hov
  const pairActive = !!(sel && partner)

  const fiberAlpha = (f: PlacedFiber): number => {
    const id = f.thread.id
    if (wire) return wire.threads.has(id) ? 1 : 0.09
    if (pairActive) {
      if (id === sel!.thread.id || id === partner!.thread.id) return 1
      if (hov && id === hov.thread.id) return 0.65
      return 0.08
    }
    if (sel) {
      if (id === sel.thread.id) return 1
      if (hov && id === hov.thread.id) return 0.95
      if (partnerIds?.has(id)) return 0.72
      return 0.09
    }
    if (hov) {
      if (id === hov.thread.id) return 1
      if (partnerIds?.has(id)) return 0.62
      return 0.12
    }
    if (isoGroup !== null) return f.groupIndex === isoGroup ? 1 : 0.14
    return 1
  }

  const wireAlpha = (w: SourceWire): number => {
    if (wire) return w === wire ? 1 : 0.15
    if (focusFiber) return w.threads.has(focusFiber.thread.id) ? 1 : 0.15
    return isoGroup !== null ? 0.3 : 1
  }

  const maxTD = geom.maxRenderedDaily

  for (const fiber of geom.fibers) {
    const s = fiber.thread
    if (s.firstDay > e) continue
    const fRad = geom.bundles[fiber.groupIndex].fiberR
    const c0 = shades[Math.max(0, Math.min(shades.length - 1, fiber.groupIndex))]
    const fAlpha = fiberAlpha(fiber)
    const isDim = fAlpha < 0.35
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
      // Over the whole cable a quiet stretch is one plain stroke: no edge or shine, so every thread stays cheap to draw.
      const plain = win >= 30 && v <= 0.01
      const wd = Math.max(
        0.7,
        (fiber.groupIndex ? fRad * 1.85 : 0.19) *
          (0.32 + 0.68 * Math.sqrt(v)) *
          (fiber.groupIndex ? k0 : 0.6 + 0.4 * k0) *
          ((u[3] + next[3]) / 2),
      )
      queue.push([
        (u[2] + next[2]) / 2,
        () => {
          ctx.globalAlpha = fAlpha
          const len = Math.hypot(next[0] - u[0], next[1] - u[1]) || 1
          const ex = ((next[0] - u[0]) / len) * 0.8
          const ey = ((next[1] - u[1]) / len) * 0.8
          if (wd > 2 && !plain) {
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
          if (wd > 3 && !isDim && !plain) {
            ctx.beginPath()
            ctx.moveTo(u[0] - ex, u[1] - ey - wd * 0.24)
            ctx.lineTo(next[0] + ex, next[1] + ey - wd * 0.24)
            ctx.strokeStyle = c0.h
            ctx.globalAlpha = 0.55 * fAlpha
            ctx.lineWidth = wd * 0.2
            ctx.stroke()
          }
        },
      ])
      fiberHits.push({ x: next[0], y: next[1], z: next[2], fiber, radius: Math.max(5, wd / 2 + 2) })
      prev = next
    }
  }

  // DNA-style 3D base-pair rungs connecting interacting strands over time across [s0, e].
  if (bonds && !wire) {
    const dStart = Math.max(0, Math.floor(s0))
    const overviewCap = win < 10 ? 22 : win < 24 ? 14 : 9
    for (let d = dStart; d <= dIdx; d++) {
      const dayBonds = bondsByDay.get(d)
      if (!dayBonds || dayBonds.length === 0) continue

      let drawn = 0
      for (const bond of dayBonds) {
        const fa = geom.fiberById.get(bond.a)
        const fb = geom.fiberById.get(bond.b)
        if (!fa || !fb) continue
        if (fa.thread.firstDay > d + 0.5 || fb.thread.firstDay > d + 0.5) continue

        let isFocused = false
        if (pairActive) {
          const matchesPair =
            (bond.a === sel!.thread.id && bond.b === partner!.thread.id) ||
            (bond.b === sel!.thread.id && bond.a === partner!.thread.id)
          if (!matchesPair) continue
          isFocused = true
        } else if (focusFiber) {
          const touches = bond.a === focusFiber.thread.id || bond.b === focusFiber.thread.id
          if (!touches) continue
          isFocused = true
        } else if (isoGroup !== null) {
          const touches = fa.groupIndex === isoGroup || fb.groupIndex === isoGroup
          if (!touches) continue
          isFocused = true
        } else {
          if (drawn >= overviewCap) break
        }
        drawn++

        const shA = shades[Math.max(0, Math.min(shades.length - 1, fa.groupIndex))]
        const shB = shades[Math.max(0, Math.min(shades.length - 1, fb.groupIndex))]
        const baseT = Math.min(e - 0.02, d + 0.5)
        const isCut = d === dIdx

        const pushCableRung = (tDay: number, count: number, dir: "ab" | "ba") => {
          if (tDay < s0 || tDay > e) return
          const k = K(tDay)
          const oA = fiberPosition(fa, geom.bundles, tDay, k, lay, roll)
          const oB = fiberPosition(fb, geom.bundles, tDay, k, lay, roll)
          const pA = P(X(tDay), oA[0], oA[1])
          const pB = P(X(tDay), oB[0], oB[1])
          const zMid = (pA[2] + pB[2]) / 2
          const rw = isFocused
            ? Math.max(1.3, Math.min(3.8, 1.05 + Math.sqrt(count) * 0.52))
            : Math.max(0.85, Math.min(2.4, 0.7 + Math.sqrt(count) * 0.34))
          const alpha = isFocused ? (isCut ? 0.96 : 0.82) : isCut ? 0.75 : 0.52
          queue.push([
            zMid,
            () => {
              drawBasePairRung(ctx, pA, pB, shA.q[5], shB.q[5], isFocused ? ink : shA.h, rw, alpha, dir)
            },
          ])
          bondHits.push({
            x: (pA[0] + pB[0]) / 2,
            y: (pA[1] + pB[1]) / 2,
            z: zMid,
            bond,
            radius: Math.max(7, rw + 4),
          })
        }

        if (bond.ab > 0 && bond.ba > 0) {
          pushCableRung(Math.max(s0, baseT - 0.14), bond.ab, "ab")
          pushCableRung(Math.min(e, baseT + 0.14), bond.ba, "ba")
        } else if (bond.ab > 0) {
          pushCableRung(baseT, bond.ab, "ab")
        } else if (bond.ba > 0) {
          pushCableRung(baseT, bond.ba, "ba")
        }
      }
    }
  }

  for (const w of geom.bundles) {
    // A lone organ is its own thick wire and needs no sleeve.
    if (w.groupIndex === 0 || w.n === 0 || (w.n === 1 && w.group.kind === "organ")) continue
    const c0 = shades[w.groupIndex]
    let prev: [number, number, number, number] | null = null
    const startStep = Math.round(Math.max(w.firstBorn, s0) / step)
    const sleeveDim =
      !!wire || !!focusFiber || (isoGroup !== null && isoGroup !== w.groupIndex)
    for (let i = startStep; i * step < e; i++) {
      const at = (day: number) => {
        const an = bundleAngle(w.a, day)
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
          ctx.globalAlpha = sleeveDim ? 0.03 : 0.12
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

  // Devices and accounts run straight beside the cable: they write into Log, they are not part of it.
  const alongWire = (i: number, day: number) => P(X(day), wirePos[i][0], wirePos[i][1])
  const strokeWire = (a: number[], b: number[], color: string, width: number, alpha: number) => {
    ctx.globalAlpha = alpha
    ctx.strokeStyle = color
    ctx.lineWidth = width
    // Round ends overlap, which shows as beads once a wire is faint.
    ctx.lineCap = alpha < 1 ? "butt" : "round"
    ctx.beginPath()
    ctx.moveTo(a[0], a[1])
    ctx.lineTo(b[0], b[1])
    ctx.stroke()
  }
  wires.forEach((w, i) => {
    const rgb = wireRgb(w)
    const color = mixRgb(rgb, bgRgb, 0)
    const faint = mixRgb(rgb, bgRgb, 0.55)
    // From above the past lies behind the names at the cut, so it steps back.
    const alpha = wireAlpha(w) * (above ? 0.2 : 1)
    const piece = Math.max(step, (e - s0) / 8)
    for (let d = s0; d < e - 1e-6; d += piece) {
      const a = alongWire(i, d)
      const b = alongWire(i, Math.min(e, d + piece))
      queue.push([(a[2] + b[2]) / 2, () => strokeWire(a, b, faint, 0.8, alpha * (w.total ? 0.8 : 0.45))])
    }
    if (!w.total) return
    for (let j = Math.round(s0 / step); j * step < e; j++) {
      const v = smoothActivityAt(w, j * step + step / 2, maxTD)
      if (v <= 0) continue
      const a = alongWire(i, j * step)
      const b = alongWire(i, Math.min(e, j * step + step))
      const wd = Math.max(1, WIRE_R * 1.85 * (0.32 + 0.68 * Math.sqrt(v)) * ((a[3] + b[3]) / 2))
      queue.push([(a[2] + b[2]) / 2 + 0.001, () => strokeWire(a, b, color, wd, alpha)])
      wireHits.push({ x: b[0], y: b[1], z: b[2], wire: w, radius: Math.max(6, wd / 2 + 3) })
    }
  })
  if (wire) {
    const i = wires.indexOf(wire)
    const color = mixRgb(wireRgb(wire), bgRgb, 0)
    for (const [day, list] of i < 0 ? [] : wire.byDay) {
      const t = day + 0.5
      if (t < s0 || t > e || day >= dIdx) continue
      const from = alongWire(i, t)
      for (const { to, count } of list) {
        const fiber = geom.fiberById.get(to)
        if (!fiber) continue
        const o = fiberPosition(fiber, geom.bundles, t, K(t), lay, roll)
        const at = P(X(t), o[0], o[1])
        queue.push([(from[2] + at[2]) / 2, () => strokeWire(from, at, color, 0.6 + Math.sqrt(count) * 0.2, 0.3)])
      }
    }
  }

  // Shell jobs first and slightly further back, so gold always paints over grey where the braids meet.
  const shieldDim = !!wire || !!focusFiber || isoGroup !== null
  const shieldLayers = [
    {
      kind: "shell" as const,
      color: shellHex,
      radius: 0.685,
      phase: 1.1,
      depth: -0.05,
      alpha: 0.36,
      dimAlpha: 0.05,
      width: 0.006,
      minWidth: 0.7,
      dot: 0.0075,
      minDot: 1,
      dotAlpha: 0.6,
    },
    {
      kind: "agent" as const,
      color: shieldHex,
      radius: 0.665,
      phase: 0,
      depth: 0,
      alpha: 0.82,
      dimAlpha: 0.1,
      width: 0.0085,
      minWidth: 0.8,
      dot: 0.009,
      minDot: 1.1,
      dotAlpha: 1,
    },
  ]
  if (shield) {
    for (const layer of shieldLayers) {
      for (let d = 0; d < totalDays; d++) {
        const n = shieldJobsAt(data.daily, d)[layer.kind]
        if (n <= 0 || d > e || d + 1 < s0) continue
        const cap = Math.min(n, 220)
        for (let i = 0; i < cap; i++) {
          const u = d + ((i * 0.7548) % 1) * 0.95
          if (u > e || u < s0) continue
          const dir = i % 2 ? 1 : -1
          const an = i * 2.39996 + d * 1.3 + layer.phase + roll
          const len = 0.42
          const R = layer.radius
          const k = K(u)
          const p0 = P(X(u), R * k * Math.cos(an), R * k * Math.sin(an))
          const p1 = P(X(Math.min(e, u + len)), R * k * Math.cos(an + dir * 0.17), R * k * Math.sin(an + dir * 0.17))
          queue.push([
            (p0[2] + p1[2]) / 2 + layer.depth,
            () => {
              ctx.globalAlpha = shieldDim ? layer.dimAlpha : layer.alpha
              ctx.strokeStyle = layer.color
              ctx.lineCap = "round"
              ctx.lineWidth = Math.max(layer.minWidth, layer.width * p0[3])
              ctx.beginPath()
              ctx.moveTo(p0[0], p0[1])
              ctx.lineTo(p1[0], p1[1])
              ctx.stroke()
            },
          ])
        }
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
  ctx.fillStyle = mixRgb(subRgb, bgRgb, dark ? 0.58 : 0.42)
  ctx.fill()
  circ(e, 0, 0, Rcut + 0.008)
  ctx.fillStyle = mixRgb(bgRgb, subRgb, 0.09)
  ctx.fill()

  if (shield) {
    for (const layer of shieldLayers) {
      const cap = Math.min(shieldJobsAt(data.daily, dIdx)[layer.kind], 240)
      // Gold sits on the disc's inner edge; grey sits just outside the grey rim, where it stays visible.
      const r = layer.kind === "agent" ? Rcut * 0.975 : Rcut + 0.044
      ctx.fillStyle = layer.color
      ctx.globalAlpha = shieldDim ? layer.dimAlpha * 2.5 : layer.dotAlpha
      for (let i = 0; i < cap; i++) {
        const g = (i * TAU) / cap + roll
        const p = P(X(e), r * Math.cos(g), r * Math.sin(g))
        ctx.beginPath()
        ctx.arc(p[0], p[1], Math.max(layer.minDot, layer.dot * p[3]), 0, TAU)
        ctx.fill()
      }
    }
    ctx.globalAlpha = 1
  }

  /** Name, the spot it belongs to, and where outward from it the text may go. */
  const labels: Array<{ text: string; at: [number, number, number, number]; gap: number; outward: boolean }> = []
  for (const w of geom.bundles) {
    if (w.n === 0 || w.firstBorn > e) continue
    const an = bundleAngle(w.a, e)
    const y = w.p * Math.cos(an) * kCut
    const z = w.p * Math.sin(an) * kCut
    if (w.groupIndex > 0) {
      const c0 = shades[w.groupIndex]
      const dim =
        !!wire ||
        (focusFiber && focusFiber.groupIndex !== w.groupIndex) ||
        (isoGroup !== null && isoGroup !== w.groupIndex)
      if (w.n > 1 || w.group.kind !== "organ") {
        ctx.globalAlpha = dim ? 0.25 : 1
        circ(e, y, z, (w.r + 0.012) * kCut)
        ctx.fillStyle = mixRgb(c0.rgb, bgRgb, 0.84)
        ctx.fill()
        ctx.strokeStyle = c0.q[5]
        ctx.lineWidth = 1.4
        ctx.stroke()
      }
      if (w.group.kind === "organ") {
        const at = P(X(e), y, z)
        if (above) labels.push({ text: w.group.title, at, gap: w.r * kCut * at[3] + 3, outward: false })
      } else {
        const m = (Rcut + 0.11) / Math.max(0.05, w.p * kCut)
        labels.push({ text: w.group.title, at: P(X(e), y * m, z * m), gap: 0, outward: true })
      }
    } else if (above) {
      const at = P(X(e), 0, 0)
      labels.push({ text: w.group.title, at, gap: 0.1 * kCut * at[3] + 3, outward: false })
    }
  }

  const facePos = new Map<number, [number, number, number, number]>()
  for (const fiber of geom.fibers) {
    const s = fiber.thread
    if (s.firstDay > e) continue
    const fRad = geom.bundles[fiber.groupIndex].fiberR
    const c0 = shades[Math.max(0, Math.min(shades.length - 1, fiber.groupIndex))]
    const o = fiberPosition(fiber, geom.bundles, e, kCut, lay, roll)
    const v = activityAt(s, e, maxTD)
    const r = fiber.groupIndex ? fRad * 0.92 * kCut : 0.1 * (0.6 + 0.4 * kCut)
    const fAlpha = fiberAlpha(fiber)
    const isSelected = sel?.thread.id === s.id || partner?.thread.id === s.id || hov?.thread.id === s.id
    circ(e, o[0], o[1], r * (0.34 + 0.66 * Math.sqrt(v)))
    ctx.globalAlpha = Math.max(0.22, fAlpha)
    ctx.fillStyle = c0.q[v > 0 ? Math.min(5, 2 + Math.floor(v * 6)) : 1]
    ctx.fill()
    if (v > 0 || isSelected) {
      ctx.strokeStyle = isSelected ? ink : c0.e
      ctx.lineWidth = isSelected ? 2.1 : 0.8
      ctx.stroke()
    }
    const fp = P(X(e), o[0], o[1])
    facePos.set(s.id, fp)
    fiberHits.push({ x: fp[0], y: fp[1], z: 99, fiber, radius: Math.max(6, r * 2 * fp[3]) })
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
      const linkDim = wire ? true : pairActive
        ? !((l.from === sel!.thread.id && l.to === partner!.thread.id) ||
            (l.to === sel!.thread.id && l.from === partner!.thread.id))
        : (focusFiber && focusFiber.thread.id !== l.from && focusFiber.thread.id !== l.to) ||
          (isoGroup !== null && fa?.groupIndex !== isoGroup && fb?.groupIndex !== isoGroup)
      const mx = (pa[0] + pb[0]) / 2
      const my = (pa[1] + pb[1]) / 2
      ctx.globalAlpha = linkDim ? 0.08 : 0.82
      ctx.strokeStyle = ink
      ctx.lineWidth = 0.7 + Math.sqrt(l.count) * 0.45
      ctx.beginPath()
      ctx.moveTo(pa[0], pa[1])
      ctx.quadraticCurveTo(mx + (center[0] - mx) * 0.55, my + (center[1] - my) * 0.55, pb[0], pb[1])
      ctx.stroke()
    }
  }

  // The cut end of each device and account, joined to the threads it wrote to that day.
  const cutEnds = wires.map((w, i) => ({ wire: w, at: alongWire(i, e), day: activityAt(w, e, maxTD) }))
  for (const { wire: w, at, day } of cutEnds) {
    const color = mixRgb(wireRgb(w), bgRgb, 0)
    const alpha = wireAlpha(w)
    ctx.lineCap = "round"
    for (const { to, count } of w.byDay.get(dIdx) ?? []) {
      const target = facePos.get(to)
      if (!target) continue
      ctx.globalAlpha = alpha * (w === wire ? 0.9 : 0.5)
      ctx.strokeStyle = color
      ctx.lineWidth = 0.7 + Math.sqrt(count) * 0.35
      ctx.beginPath()
      ctx.moveTo(at[0], at[1])
      ctx.quadraticCurveTo(at[0] + (target[0] - at[0]) * 0.5, at[1], target[0], target[1])
      ctx.stroke()
    }
    const dot = Math.max(3, WIRE_R * 0.92 * (0.34 + 0.66 * Math.sqrt(day)) * at[3])
    ctx.globalAlpha = alpha
    ctx.beginPath()
    ctx.arc(at[0], at[1], dot, 0, TAU)
    ctx.fillStyle = day > 0 ? color : mixRgb(bgRgb, subRgb, 0.09)
    ctx.fill()
    ctx.strokeStyle = w === wire ? ink : w.total ? color : mixRgb(subRgb, bgRgb, 0.4)
    ctx.lineWidth = w === wire ? 2.1 : 1.2
    ctx.stroke()
    wireHits.push({ x: at[0], y: at[1], z: 99, wire: w, radius: Math.max(9, dot + 4) })
  }

  if (cam.sy < 0) {
    ctx.globalAlpha = 1
    drawBody()
  }

  ctx.globalAlpha = 1
  ctx.textBaseline = "middle"
  const origin = P(X(e), 0, 0)
  const usedBoxes: LabelBox[] = []
  if (cam.sy >= 0) {
    const pillBg = `rgba(${bgRgb[0]},${bgRgb[1]},${bgRgb[2]},0.84)`
    /** Writes `text` at the first centre that is on the canvas and clear of other names; gives up when none is. */
    const write = (text: string, centres: Array<[number, number]>, color: string): LabelBox | null => {
      const tw = ctx.measureText(text).width
      for (const [cx, cy] of centres) {
        const lx = Math.max(tw / 2 + 4, Math.min(W - tw / 2 - 4, cx))
        const ly = Math.max(10, Math.min(H - 10, cy))
        const box: LabelBox = [lx - tw / 2 - 3, ly - 8, lx + tw / 2 + 3, ly + 8]
        if (usedBoxes.some((u) => box[0] < u[2] && box[2] > u[0] && box[1] < u[3] && box[3] > u[1])) continue
        usedBoxes.push(box)
        ctx.fillStyle = pillBg
        ctx.fillRect(box[0], box[1], box[2] - box[0], 16)
        ctx.fillStyle = color
        ctx.textAlign = "center"
        ctx.fillText(text, lx, ly)
        return box
      }
      return null
    }
    const half = (text: string) => ctx.measureText(text).width / 2
    // Outside the face first, so a name inside it never pushes one of these off.
    const named = cutEnds
      .filter(({ wire: w }) => above || w.total > 0)
      .sort((a, b) => Number(b.wire === wire) - Number(a.wire === wire) || Number(b.day > 0) - Number(a.day > 0) || b.wire.total - a.wire.total)
    for (const { wire: w, at } of named) {
      const text = w.source.label
      const box = write(text, [[at[0] + 9 + half(text), at[1]]], w.total ? ink : sub)
      if (box) wireHits.push({ x: (box[0] + box[2]) / 2, y: at[1], z: 98, wire: w, radius: half(text) })
    }
    for (const { text, at, gap, outward } of [...labels].sort((a, b) => Number(b.outward) - Number(a.outward))) {
      const [x, y] = at
      const dx = x - origin[0]
      const h = half(text)
      const side = dx > 8 ? 1 : dx < -8 ? -1 : 0
      write(
        text,
        outward
          ? [[x + side * h, y], [x + side * h, y - 14], [x + side * h, y + 14]]
          : [[x, y + gap + 8], [x, y - gap - 8], [x + (side || 1) * (gap + h + 3), y], [x - (side || 1) * (gap + h + 3), y]],
        ink,
      )
    }
  }

  // Straight down the cable every date falls on the same spot.
  if (Math.abs(cam.cy) > 0.15) drawAxisLabels({
    ctx,
    W,
    H,
    days: data.days,
    s0,
    e,
    win,
    cam,
    X,
    radiusAt: outerRadius,
    occupied: usedBoxes,
    gap: 6,
    bgRgb,
    inkRgb,
  })

  return { fibers: fiberHits, bonds: bondHits, sources: wireHits }
}
