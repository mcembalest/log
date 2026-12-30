// Canvas 2D renderer for the 4D Timewire braided cable and the messages between its threads. The pair view lives in
// timewire-helix-canvas.ts and the devices and accounts beside the cable in timewire-source-canvas.ts.
import {
  activityAt,
  buildGroupShades,
  cableRadiusScale,
  cableRoll,
  dayToX,
  fiberPosition,
  fitCamera,
  mixRgb,
  projectPoint,
  SHELL_SHIELD_COLOR_DARK,
  SHELL_SHIELD_COLOR_LIGHT,
  SHIELD_COLOR_DARK,
  SHIELD_COLOR_LIGHT,
  shieldJobsAt,
  smoothActivityAt,
  sourceTopologyPositions,
  TAU,
  topologyFocus,
  type CableGeometry,
  type DayBond,
  type LabelBox,
  type PlacedFiber,
  type Rgb,
  type SourceNode,
  type SourceTopology,
  type TimewireData,
} from "@/components/explorer/timewire-model"
import { drawAxisLabels, drawBasePairRung, drawDoubleHelixPair } from "@/components/explorer/timewire-helix-canvas"
import { sourceLayer } from "@/components/explorer/timewire-source-canvas"

/** Below this width devices and accounts share one column. */
const NARROW_PX = 560

export type HitPoint = {
  x: number
  y: number
  z: number
  fiber: PlacedFiber
  radius: number
  /** How brightly the fiber was drawn there: a dimmed fiber never wins a click over a lit one. */
  alpha: number
}

export type BondHitPoint = {
  x: number
  y: number
  z: number
  bond: DayBond
  radius: number
}

/** A rectangle around a device's or account's dot, wire or name. */
export type SourceHitPoint = {
  x: number
  y: number
  halfW: number
  halfH: number
  z: number
  wire: SourceNode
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
  /** Devices, Log web and accounts, as Organigram lays them out. */
  topo: SourceTopology
  /** The device or account under the pointer, else the chosen one. */
  wire: SourceNode | null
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

/** Picks the fiber a pointer at (mx, my) means: lit before dimmed, the cut face before the body, then the nearest. */
export function pickFiber(hits: readonly HitPoint[], mx: number, my: number): PlacedFiber | null {
  let best: { pt: HitPoint; rank: number[] } | null = null
  for (const pt of hits) {
    const d = Math.hypot(pt.x - mx, pt.y - my)
    if (d >= pt.radius) continue
    const rank = [pt.alpha >= 0.4 ? 2 : pt.alpha >= 0.35 ? 1 : 0, pt.z >= 98 ? 1 : 0, -d / pt.radius]
    if (!best || rank[0] > best.rank[0] || (rank[0] === best.rank[0] && (rank[1] > best.rank[1] || (rank[1] === best.rank[1] && rank[2] > best.rank[2]))))
      best = { pt, rank }
  }
  return best?.pt.fiber ?? null
}

/** Picks the frontmost day of messages between two threads under (mx, my). */
export function pickBond(hits: readonly BondHitPoint[], mx: number, my: number): DayBond | null {
  let best: BondHitPoint | null = null
  for (const pt of hits) if ((!best || pt.z > best.z) && Math.hypot(pt.x - mx, pt.y - my) < pt.radius) best = pt
  return best?.bond ?? null
}

/** Picks the device or account under (mx, my): names and cut ends before wires, then the nearest. */
export function pickSource(hits: readonly SourceHitPoint[], mx: number, my: number): SourceNode | null {
  let best: { pt: SourceHitPoint; d: number } | null = null
  for (const pt of hits) {
    const dx = Math.abs(pt.x - mx)
    const dy = Math.abs(pt.y - my)
    if (dx > pt.halfW || dy > pt.halfH) continue
    const d = Math.hypot(dx / pt.halfW, dy / pt.halfH)
    const front = pt.z >= 98
    if (!best || (front && best.pt.z < 98) || (front === best.pt.z >= 98 && d < best.d)) best = { pt, d }
  }
  return best?.pt.wire ?? null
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

export function drawTimewireCanvas(args: TimewireDrawArgs): TimewireHitResult {
  const {
    canvas,
    data,
    geom,
    linksByDay,
    bondsByDay,
    topo,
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
  const wirePos = sourceTopologyPositions(topo.nodes, narrow)
  // Labels stand on the side the wires turn to, so the room kept for them follows the camera.
  const labelRoom = Math.min(W * 0.27, 10 + topo.nodes.reduce((m, w) => Math.max(m, ctx.measureText(w.label).width), 0))
  const cam = fitCamera(W, H, yawDeg, pitchDeg, win, totalDays, outerRadius, wirePos, labelRoom * Math.sin((yawDeg * TAU) / 360), {
    x: dayToX(e, cutT, win, totalDays),
    radius: outerRadius(e) + 0.1,
  })
  // Seen straight down the cable, the cut face is the Organigram and everything on it can be named.
  const above = cam.sy > 0.97 && cam.cp > 0.97
  const accent = resolveCssRgb(styles.getPropertyValue("--mesh-accent").trim(), inkRgb)
  const deviceRgb = resolveCssRgb(styles.getPropertyValue("--mesh-scope").trim(), subRgb)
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
  // A device or account lights its whole path; else a thread lights everyone upstream of it.
  const focus = topologyFocus(topo, { node: wire?.key, thread: focusFiber?.thread.id })

  const fiberAlpha = (f: PlacedFiber): number => {
    const id = f.thread.id
    if (wire) return focus?.threads?.has(id) ? 1 : 0.09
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
      fiberHits.push({ x: next[0], y: next[1], z: next[2], fiber, radius: Math.max(5, wd / 2 + 2), alpha: fAlpha })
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
  const sources = sourceLayer({
    ctx,
    topo,
    pos: wirePos,
    wire,
    focus,
    isolated: isoGroup !== null,
    P,
    X,
    fiberAt: (id, t) => {
      const fiber = geom.fiberById.get(id)
      if (!fiber || fiber.thread.firstDay > t) return null
      const o = fiberPosition(fiber, geom.bundles, t, K(t), lay, roll)
      return P(X(t), o[0], o[1])
    },
    s0,
    e,
    dIdx,
    step,
    maxTD,
    above,
    bgRgb,
    subRgb,
    ink,
    sub,
    accent,
    deviceRgb,
    hits: wireHits,
  })
  sources.queueBody(queue)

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
    fiberHits.push({ x: fp[0], y: fp[1], z: 99, fiber, radius: Math.max(6, r * 2 * fp[3]), alpha: fAlpha })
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

  // The cut end of each device and account: devices into Log web and accounts, those into that day's threads.
  const cutEnds = sources.drawFace(facePos)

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
    const logTop = above ? P(X(e), 0, 0) : null
    sources.label(cutEnds, write, half, logTop ? [logTop[0], logTop[1] - (outerRadius(e) + 0.08) * logTop[3]] : null)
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
