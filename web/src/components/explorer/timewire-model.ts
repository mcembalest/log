// Pure 4D Timewire cable geometry, room grouping, projection, and color math (zero DOM/React deps).
// Matches GET /api/explorer/timewire (explorer/timewire.ts). Seats come from topos-ring.ts, the same ones Organigram uses:
// Main at the core, organs ringed around it, folders outside them, each thread a fiber in its seat's bundle, and devices
// and accounts as straight wires on the right. A cut across the cable is therefore the Organigram on that day.
// AI worker jobs as the gold braided shield, shell jobs as a faint grey braid outside it, and cross-talk arcs on the cut cross-section.
import { angleOf, seatThreads, shownSources } from "@/components/explorer/topos-ring"
import type { ToposEntities, ToposSource } from "@/components/explorer/topos-types"

export type TimewireRoom = {
  id: number
  title: string
  home: number | null
  topRoomId: number
  depth: number
  isOrganRoom: boolean
}

export type TimewireThread = {
  id: number
  title: string
  home: number | null
  topRoomId: number | null
  isRoom: boolean
  isOrgan: boolean
  organRole?: string
  deleted?: boolean
  firstDay: number
  lastDay: number
  total: number
  maxDaily: number
  /** Daily entry counts starting at `firstDay` (`counts[i]` = day `firstDay + i`). */
  counts: number[]
}

export type TimewireDaily = {
  user: number[]
  assistant: number[]
  third: number[]
  event: number[]
  total: number[]
  activeThreads: number[]
  newThreads: number[]
  runsAgent: number[]
  runsShell: number[]
  runsOther: number[]
}

export type TimewireLink = {
  /** A thread id, or the key of a device or account in the shared Topos list. */
  from: number | string
  fromKind: "thread" | "source"
  to: number
  day: number
  count: number
}

export type TimewireMoment = {
  id: "first_wire" | "peak_shield" | "peak_crosstalk" | "peak_user" | "peak_active"
  day: number
  date: string
  label: string
  value: number
}

export type TimewireData = {
  root: number
  tz: string
  generatedAt: number
  lastEntryId: number
  scope: { roomId: number | null; title: string }
  days: string[]
  maxThreadDaily: number
  rooms: TimewireRoom[]
  threads: TimewireThread[]
  daily: TimewireDaily
  links: TimewireLink[]
  moments: TimewireMoment[]
}

export type TimewireGroup = {
  id: number
  title: string
  kind: "core" | "organ" | "room" | "other"
  /** Place among the folders, which picks its colour. */
  hue: number
  threadCount: number
}

export type Rgb = [number, number, number]

export type CableBundle = {
  groupIndex: number
  group: TimewireGroup
  n: number
  /** Radial offset from cable center (0 for core). */
  p: number
  /** Base angular phase around core (radians). */
  a: number
  /** Bundle radius in cable-normalized units. */
  r: number
  /** Radius of each fiber in this bundle. */
  fiberR: number
  /** Earliest `firstDay` among fibers in this bundle. */
  firstBorn: number
}

export type PlacedFiber = {
  thread: TimewireThread
  /** Index into `bundles[]` (0 = Main core). */
  groupIndex: number
  /** Radial offset inside its bundle. */
  r: number
  /** Angular offset inside its bundle (phyllotaxis). */
  a: number
}

export type CableGeometry = {
  groups: TimewireGroup[]
  bundles: CableBundle[]
  fibers: PlacedFiber[]
  fiberById: Map<number, PlacedFiber>
  maxRenderedDaily: number
  /** Fraction of rendered fibers born on or before day `d`, length `D + 1`. */
  bornFrac: number[]
}

export type CameraFit = {
  cy: number
  sy: number
  cp: number
  sp: number
  scale: number
  ox: number
  oy: number
}

export const TAU = Math.PI * 2
const GOLDEN_ANGLE = 2.399963229728653
/** Bundles never reach past this, so the worker shield always wraps them. */
const OUTER_R = 0.6
const ORGAN_RING = 0.3
const CORE_R = 0.105
/** How far the cable turns per day at full twist. */
const LAY_TURN = 0.17

const OUTER_HUES_DARK: Rgb[] = [
  [230, 104, 62],  // warm vermilion
  [48, 212, 152],  // luminous mint-emerald
  [84, 166, 244],  // clear cobalt-sky
  [232, 106, 150], // rose
  [160, 144, 242], // iris violet
  [158, 204, 78],  // chartreuse
  [92, 200, 214],  // cyan
]

const OUTER_HUES_LIGHT: Rgb[] = [
  [208, 82, 42],   // vermilion
  [18, 148, 106],  // emerald
  [42, 122, 206],  // cobalt
  [198, 68, 114],  // rose
  [116, 102, 206], // violet
  [106, 148, 36],  // olive-green
  [20, 138, 156],  // teal
]

export const OTHER_HUE_DARK: Rgb = [156, 160, 152]
export const OTHER_HUE_LIGHT: Rgb = [124, 126, 120]
export const SHIELD_COLOR_DARK = "#F5AE3D"
export const SHIELD_COLOR_LIGHT = "#C97B12"
/** Shell jobs: a faint neutral braid that must never read as the gold AI-worker shield. */
export const SHELL_SHIELD_COLOR_DARK = "#B4BBB6"
export const SHELL_SHIELD_COLOR_LIGHT = "#747A76"

/** Shield counts for one day. AI worker jobs and shell jobs are never summed together. */
export function shieldJobsAt(daily: Pick<TimewireDaily, "runsAgent" | "runsShell">, day: number): { agent: number; shell: number } {
  return { agent: daily.runsAgent[day] ?? 0, shell: daily.runsShell[day] ?? 0 }
}

/** Plain-language job counts, e.g. "1 AI worker job and 3 shell tasks". */
export function shieldJobsSummary(jobs: { agent: number; shell: number }): string {
  const job = (n: number) => (n === 1 ? "job" : "jobs")
  const task = (n: number) => (n === 1 ? "task" : "tasks")
  return `${jobs.agent} AI worker ${job(jobs.agent)} and ${jobs.shell} shell ${task(jobs.shell)}`
}

/** Second strand when both strands share a room, and the partner color before one is chosen. */
export const sameRoomPartnerRgb = (dark: boolean): Rgb => (dark ? [94, 212, 232] : [26, 128, 168])
export const noPartnerRgb = (dark: boolean): Rgb => (dark ? [148, 184, 232] : [56, 108, 184])

export function groupHueRgb(group: TimewireGroup, dark: boolean): Rgb {
  if (group.kind === "core") return dark ? [238, 240, 234] : [32, 34, 33]
  if (group.kind === "organ") return dark ? [198, 206, 198] : [82, 88, 84]
  if (group.kind === "other") return dark ? OTHER_HUE_DARK : OTHER_HUE_LIGHT
  const table = dark ? OUTER_HUES_DARK : OUTER_HUES_LIGHT
  return table[group.hue % table.length]
}

export function mixRgb(a: Rgb, b: Rgb, t: number): string {
  const m = Math.max(0, Math.min(1, t))
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * m)},${Math.round(a[1] + (b[1] - a[1]) * m)},${Math.round(a[2] + (b[2] - a[2]) * m)})`
}

export type GroupShades = {
  /** 6-step luminance ramp from dim (index 0) to full saturation (index 5). */
  q: string[]
  /** Edge outline color. */
  e: string
  /** Specular highlight color. */
  h: string
  /** Pure RGB base hue. */
  rgb: Rgb
}

export function buildGroupShades(groups: TimewireGroup[], bg: Rgb, dark: boolean): GroupShades[] {
  return groups.map((g) => {
    const rgb = groupHueRgb(g, dark)
    return {
      rgb,
      q: [0.66, 0.5, 0.34, 0.18, 0.06, 0].map((m) => mixRgb(rgb, bg, m)),
      e: mixRgb(rgb, [0, 0, 0], dark ? 0.72 : 0.42),
      h: mixRgb(rgb, [255, 255, 255], 0.5),
    }
  })
}

/** Parse YYYY-MM-DD in local calendar without UTC day-shift. */
export function formatIsoDay(iso: string | undefined | null): string {
  if (!iso) return "—"
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return iso
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

/** Anything counted by day: a thread, a device or an account. */
export type Counted = Pick<TimewireThread, "firstDay" | "counts">

export function rawCountAt(thread: Counted, dayIndex: number): number {
  const idx = Math.floor(dayIndex) - thread.firstDay
  if (idx < 0 || idx >= thread.counts.length) return 0
  return thread.counts[idx] ?? 0
}

/** Perceptually normalized [0, 1] activity on integer day `dayIndex`. */
export function activityAt(thread: Counted, dayIndex: number, maxThreadDay: number): number {
  const raw = rawCountAt(thread, dayIndex)
  if (raw <= 0) return 0
  return Math.min(1, Math.sqrt(raw / Math.max(1, maxThreadDay)))
}

/** Linearly smoothed [0, 1] activity at fractional day `d`. */
export function smoothActivityAt(thread: Counted, d: number, maxThreadDay: number): number {
  const i = Math.floor(d - 0.5)
  const u = d - 0.5 - i
  return activityAt(thread, i, maxThreadDay) * (1 - u) + activityAt(thread, i + 1, maxThreadDay) * u
}

/** A slot counted counterclockwise from the right becomes this angle on the cut face, seen from the cut end. */
export const cableAngle = (slot: number, steps: number): number => angleOf(slot, steps) - Math.PI / 2

/** Turns the whole cable so the cut face keeps Organigram's orientation on any day, and the past twists away behind it. */
export const cableRoll = (lay: number, cut: number): number => -lay * cut * LAY_TURN

export function buildCableGeometry(data: TimewireData, topos: ToposEntities, order: readonly string[] = []): CableGeometry {
  const D = Math.max(1, data.days.length)
  const drawn = new Map(data.threads.map((t) => [t.id, t]))
  // The two lists refresh apart: a thread the shared one has not met yet still gets a place.
  const known = new Set(topos.threads.map((t) => t.id))
  const ring = seatThreads(
    {
      ...topos,
      threads: [
        ...topos.threads,
        ...data.threads.filter((t) => !known.has(t.id)).map((t) => ({ id: t.id, title: t.title, home: t.home, room: t.isRoom, deleted: t.deleted, total: t.total })),
      ],
    },
    order,
  )

  const placed = ring.seats.map((seat) => ({
    seat,
    threads: seat.threads.flatMap((t) => {
      const own = drawn.get(t.id)
      return own ? [{ ...own, title: t.title }] : []
    }),
  }))
  let hue = 0
  const groups = placed.map(({ seat, threads }): TimewireGroup => {
    const kind = seat.ring === "core" ? "core" : seat.ring === "organ" ? "organ" : seat.key === "other" ? "other" : "room"
    return { id: seat.id ?? -1, title: seat.title, kind, hue: kind === "room" ? hue++ : 0, threadCount: threads.length }
  })

  let bundles: CableBundle[] = []
  // One fiber size for the outer ring, as large as lets every bundle clear its neighbours.
  for (let f = 0.06; ; f -= 0.001) {
    bundles = placed.map(({ seat, threads }, g) => {
      const kind = groups[g].kind
      const n = Math.max(1, threads.length)
      // Organs are few and busy, so a lone organ is drawn as one thick wire.
      const fiberR = kind === "core" ? CORE_R : kind === "organ" ? Math.min(0.042, Math.max(f, 0.085 / (1.17 * Math.sqrt(n) + 0.55))) : f
      const r = kind === "core" ? CORE_R : fiberR * (n === 1 ? 1.15 : 1.17 * Math.sqrt(n) + 0.55)
      return {
        groupIndex: g,
        group: groups[g],
        n: threads.length,
        p: kind === "core" ? 0 : kind === "organ" ? ORGAN_RING : OUTER_R - r,
        a: kind === "core" ? 0 : cableAngle(seat.slot, ring.steps),
        r,
        fiberR,
        firstBorn: threads.length ? Math.min(...threads.map((t) => t.firstDay)) : 0,
      }
    })
    const clear = bundles.every((a, i) =>
      bundles.every((b, j) => j <= i || Math.hypot(a.p * Math.cos(a.a) - b.p * Math.cos(b.a), a.p * Math.sin(a.a) - b.p * Math.sin(b.a)) >= a.r + b.r + 0.012),
    )
    if (clear || f <= 0.008) break
  }

  const fibers = placed.flatMap(({ threads }, g) =>
    threads.map((thread, i): PlacedFiber => ({
      thread,
      groupIndex: g,
      r: threads.length === 1 ? 0 : 1.17 * bundles[g].fiberR * Math.sqrt(i + 0.5),
      a: i * GOLDEN_ANGLE,
    })),
  )
  fibers.sort((a, b) => (a.groupIndex === 0 ? -1 : b.groupIndex === 0 ? 1 : b.thread.total - a.thread.total))

  const denom = Math.max(1, fibers.length)
  const bornFrac = Array.from({ length: D + 1 }, (_, d) => {
    let c = 0
    for (const fi of fibers) if (fi.thread.firstDay <= d) c++
    return Math.max(1 / denom, c / denom)
  })

  return {
    groups,
    bundles,
    fibers,
    fiberById: new Map(fibers.map((f) => [f.thread.id, f])),
    maxRenderedDaily: Math.max(1, fibers.reduce((m, f) => Math.max(m, f.thread.maxDaily), 0) || data.maxThreadDaily),
    bornFrac,
  }
}

// ---------- Devices and accounts ----------

export type SourceWire = Counted & {
  source: ToposSource
  /** Every thread it wrote to over the whole history. */
  threads: Set<number>
  /** What it sent each day, by thread. */
  byDay: Map<number, Array<{ to: number; count: number }>>
  total: number
}

/** Each device and account with its messages by day, in the shared order. */
export function buildSourceWires(data: TimewireData, topos: ToposEntities): SourceWire[] {
  const wires = new Map(
    shownSources(topos).map((source): [string, SourceWire] => [
      source.key,
      { source, firstDay: 0, counts: new Array<number>(data.days.length).fill(0), threads: new Set(), byDay: new Map(), total: 0 },
    ]),
  )
  for (const l of data.links) {
    const w = typeof l.from === "string" ? wires.get(l.from) : undefined
    if (!w) continue
    w.counts[l.day] += l.count
    w.total += l.count
    w.threads.add(l.to)
    const day = w.byDay.get(l.day)
    if (day) day.push({ to: l.to, count: l.count })
    else w.byDay.set(l.day, [{ to: l.to, count: l.count }])
  }
  return [...wires.values()]
}

/**
 * Cable coordinates of each wire. As in Organigram they stand to the right of the ring: accounts first, devices beyond.
 * A narrow canvas has room for one column, with devices above accounts.
 */
export function sourcePositions(wires: readonly SourceWire[], narrow: boolean): Array<[number, number]> {
  const column = (list: readonly SourceWire[], x: number, reach: number) =>
    new Map(list.map((w, i): [string, [number, number]] => [w.source.key, [list.length > 1 ? reach - (2 * reach * i) / (list.length - 1) : 0, -x]]))
  const devices = wires.filter((w) => w.source.kind === "device")
  const accounts = wires.filter((w) => w.source.kind === "account")
  const at = narrow
    ? column([...devices, ...accounts], 0.86, Math.min(0.7, 0.07 * wires.length))
    : new Map([...column(accounts, 0.86, Math.min(0.6, 0.1 * accounts.length)), ...column(devices, 1.42, Math.min(0.6, 0.12 * devices.length))])
  return wires.map((w) => at.get(w.source.key)!)
}

/** Whole-percent shares of the messages in `counts`. */
export function sharesOf(counts: readonly number[]): number[] {
  const sum = counts.reduce((a, b) => a + b, 0)
  return counts.map((c) => (sum ? Math.round((100 * c) / sum) : 0))
}

/** Smooth cable thickness scale K(d) in [0.36, 1.0]. */
export function cableRadiusScale(bornFrac: number[], d: number, totalDays: number): number {
  const maxIdx = Math.max(0, totalDays - 1)
  let m = 0
  let w = 0
  const center = Math.round(d)
  for (let i = -3; i <= 3; i++) {
    const j = Math.max(0, Math.min(maxIdx, center + i))
    const k = 1 / (1 + Math.abs(d - j))
    m += (bornFrac[j] ?? 1) * k
    w += k
  }
  return 0.36 + 0.64 * Math.sqrt(m / Math.max(1e-6, w))
}

export function cableHalfLength(win: number, totalDays: number): number {
  const D = Math.max(1, totalDays)
  return 0.3 + 1.45 * Math.sqrt(Math.min(win, D) / D)
}

export function dayToX(d: number, cutT: number, win: number, totalDays: number): number {
  const D = Math.max(1, totalDays)
  const len = cableHalfLength(win, D)
  if (win >= D - 0.5) return ((d / D) * 2 - 1) * len
  return (((d - cutT) / Math.max(1, win)) * 2 + 1) * len
}

export function fiberPosition(
  fiber: PlacedFiber,
  bundles: CableBundle[],
  d: number,
  k: number,
  lay: number,
  roll: number,
): [number, number] {
  const g = Math.max(0, Math.min(bundles.length - 1, fiber.groupIndex))
  const w = bundles[g]
  const an = w.a + roll + lay * d * LAY_TURN
  const b = fiber.a - lay * d * 0.42
  return [(w.p * Math.cos(an) + fiber.r * Math.cos(b)) * k, (w.p * Math.sin(an) + fiber.r * Math.sin(b)) * k]
}

export function rawProject(
  X: number,
  y: number,
  z: number,
  cy: number,
  sy: number,
  cp: number,
  sp: number,
): [number, number, number, number] {
  const a = X * cy - z * sy
  const b = X * sy + z * cy
  const h = y * cp - b * sp
  const e = y * sp + b * cp
  const q = 5 / Math.max(0.5, 5 - e)
  return [a * q, -h * q, e, q]
}

export function fitCamera(
  width: number,
  height: number,
  yawDeg: number,
  pitchDeg: number,
  win: number,
  totalDays: number,
  /** Outer cable radius per day; lets the whole-cable view fit a cable that is thick in the middle. */
  radiusAt?: (day: number) => number,
  /** Points beside the cable that must also stay in view, as [y, z], and the room their labels need on the right. */
  beside: ReadonlyArray<readonly [number, number]> = [],
  labelPx = 0,
  /** The cut face. Seen straight down the cable it alone fills the frame, wherever along the cable the day is. */
  cut?: { x: number; radius: number },
): CameraFit {
  const cy = Math.cos((yawDeg * TAU) / 360)
  const sy = Math.sin((yawDeg * TAU) / 360)
  const cp = Math.cos((pitchDeg * TAU) / 360)
  const sp = Math.sin((pitchDeg * TAU) / 360)
  const D = Math.max(1, totalDays)
  const len = cableHalfLength(win, D)
  const whole = win >= D - 0.5
  const r0 = whole ? 0.3 : 0.72

  const endOn = cut ? Math.min(1, Math.max(0, (sy * cp - 0.9) / 0.09)) : 0
  const toCut = endOn * endOn * (3 - 2 * endOn)
  const near = (v: number, target = 0) => v + (target - v) * toCut

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity

  const rings: Array<[number, number]> = [
    [-len, r0],
    [len, 0.72],
  ]
  if (whole && radiusAt) {
    for (let i = 0; i <= 24; i++) rings.push([((i / 24) * 2 - 1) * len, radiusAt((i / 24) * D)])
  }
  for (const [atX, atR] of rings) {
    const qx = near(atX, cut?.x)
    const r = near(atR, cut?.radius)
    for (let i = 0; i < 24; i++) {
      const a = (i * TAU) / 24
      const p = rawProject(qx, r * Math.cos(a), r * Math.sin(a), cy, sy, cp, sp)
      if (p[0] < minX) minX = p[0]
      if (p[0] > maxX) maxX = p[0]
      if (p[1] < minY) minY = p[1]
      if (p[1] > maxY) maxY = p[1]
    }
  }

  for (const [y, z] of beside) {
    for (const X of [near(-len, cut?.x), near(len, cut?.x)]) {
      const p = rawProject(X, y, z, cy, sy, cp, sp)
      minX = Math.min(minX, p[0])
      maxX = Math.max(maxX, p[0])
      minY = Math.min(minY, p[1])
      maxY = Math.max(maxY, p[1])
    }
  }

  const spanX = Math.max(0.2, maxX - minX)
  const spanY = Math.max(0.2, maxY - minY)
  const scale = Math.min(Math.max(10, width - 28 - labelPx) / spanX, Math.max(10, height - 48) / spanY)
  const ox = (width - labelPx) / 2 - ((minX + maxX) / 2) * scale
  const oy = height / 2 - ((minY + maxY) / 2) * scale
  return { cy, sy, cp, sp, scale, ox, oy }
}

export function projectPoint(X: number, y: number, z: number, cam: CameraFit): [number, number, number, number] {
  const p = rawProject(X, y, z, cam.cy, cam.sy, cam.cp, cam.sp)
  return [p[0] * cam.scale + cam.ox, p[1] * cam.scale + cam.oy, p[2], p[3] * cam.scale]
}

/** Screen points around the cable's circumference at axial position `X`. */
export function projectRing(X: number, radius: number, cam: CameraFit, segments = 32): Array<[number, number]> {
  return Array.from({ length: segments }, (_, i) => {
    const a = (i * TAU) / segments
    const p = projectPoint(X, radius * Math.cos(a), radius * Math.sin(a), cam)
    return [p[0], p[1]]
  })
}

/**
 * Lowest screen Y the cable covers in each pixel column (-Infinity where it covers none), from consecutive rings.
 * A label is wider than one day, so clearing only its own ring would still put it over neighbouring days.
 */
export function cableLowerEnvelope(rings: Array<Array<[number, number]>>, width: number): number[] {
  const env = new Array<number>(Math.max(1, Math.ceil(width))).fill(-Infinity)
  const cover = (p: [number, number], q: [number, number]) => {
    const [l, r] = p[0] <= q[0] ? [p, q] : [q, p]
    const from = Math.max(0, Math.floor(l[0]))
    const to = Math.min(env.length - 1, Math.floor(r[0]))
    for (let c = from; c <= to; c++) {
      const t0 = r[0] > l[0] ? Math.max(0, Math.min(1, (c - l[0]) / (r[0] - l[0]))) : 0
      const t1 = r[0] > l[0] ? Math.max(0, Math.min(1, (c + 1 - l[0]) / (r[0] - l[0]))) : 1
      const y = Math.max(l[1] + (r[1] - l[1]) * t0, l[1] + (r[1] - l[1]) * t1)
      if (y > env[c]) env[c] = y
    }
  }
  rings.forEach((ring, i) => {
    const prev = rings[i - 1]
    ring.forEach((p, j) => {
      cover(p, ring[(j + 1) % ring.length])
      if (prev) cover(prev[j], p)
    })
  })
  return env
}

function envelopeMax(env: number[], x0: number, x1: number): number {
  let y = -Infinity
  const to = Math.min(env.length - 1, Math.floor(x1))
  for (let c = Math.max(0, Math.floor(x0)); c <= to; c++) if (env[c] > y) y = env[c]
  return y
}

/** [left, top, right, bottom] in canvas pixels. */
export type LabelBox = [number, number, number, number]

export type AxisLabelInput = { day: number; text: string; width: number; ring: Array<[number, number]> }
export type AxisLabel = { day: number; text: string; x: number; y: number; box: LabelBox; tick: { x0: number; y0: number; x1: number; y1: number } }

const AXIS_LABEL_HEIGHT = 15

/** Whether a tick runs through a box (ticks are short, so sampling along them is enough). */
function tickHitsBox(tick: AxisLabel["tick"], box: LabelBox): boolean {
  for (let i = 0; i <= 24; i++) {
    const x = tick.x0 + ((tick.x1 - tick.x0) * i) / 24
    const y = tick.y0 + ((tick.y1 - tick.y0) * i) / 24
    if (x > box[0] - 1 && x < box[2] + 1 && y > box[1] - 1 && y < box[3] + 1) return true
  }
  return false
}

/**
 * Put each date below everything the cable draws under that label, joined to its day by a short tick.
 * Shifts sideways to dodge `occupied` boxes and earlier dates; drops a date that has no clean spot.
 */
export function placeAxisLabels(
  inputs: AxisLabelInput[],
  env: number[],
  width: number,
  height: number,
  occupied: LabelBox[] = [],
  gap = 6,
): AxisLabel[] {
  const used = [...occupied]
  const placed: AxisLabel[] = []
  for (const { day, text, width: tw, ring } of inputs) {
    const bottom = ring.reduce((a, b) => (b[1] > a[1] ? b : a))
    const half = tw / 2 + 4
    if (width < half * 2 + 4) continue
    const ax = Math.max(4, Math.min(width - 4, bottom[0]))
    const tickTop = Math.max(bottom[1], envelopeMax(env, ax, ax)) + 1
    const shift = half - 4
    const best = [0, -1, 1, -2, 2, -3, 3, -4, 4]
      .map((n) => {
        const dx = n * shift
        const x = Math.max(half + 2, Math.min(width - half - 2, ax + dx))
        // Never above the tick's start, so a slanted tick can't cut back up through the cable.
        const top = Math.max(tickTop - 1, envelopeMax(env, x - half - 2, x + half + 2)) + gap
        const box: LabelBox = [x - half, top, x + half, top + AXIS_LABEL_HEIGHT]
        const tick = { x0: ax, y0: tickTop, x1: Math.max(box[0] + 4, Math.min(box[2] - 4, ax)), y1: top }
        return { x, box, tick, cost: top - tickTop + Math.abs(dx) * 0.5 }
      })
      .filter(({ box }) => box[3] <= height - 1)
      .filter(({ box }) => !used.some((u) => box[0] < u[2] + 4 && box[2] + 4 > u[0] && box[1] < u[3] + 2 && box[3] + 2 > u[1]))
      .filter(({ box, tick }) => !used.some((u) => tickHitsBox(tick, u)) && !placed.some((p) => tickHitsBox(p.tick, box)))
      .sort((a, b) => a.cost - b.cost)[0]
    if (!best) continue
    used.push(best.box)
    placed.push({
      day,
      text,
      x: best.x,
      y: best.box[1] + AXIS_LABEL_HEIGHT / 2,
      box: best.box,
      tick: best.tick,
    })
  }
  return placed
}

/** Pick clean axis date ticks along the cable without hardcoded day numbers. */
export function axisTickDays(days: string[], cutE: number, win: number): number[] {
  const D = days.length
  if (D === 0) return []
  if (win < D - 0.5) {
    return [Math.max(0, Math.round(cutE - win))]
  }
  const ticks: number[] = [0]
  const minGap = Math.max(6, Math.round(D / 6))
  for (let i = 1; i < D; i++) {
    if (i > cutE - 2) break
    if (days[i].endsWith("-01") && i - ticks[ticks.length - 1] >= minGap) {
      ticks.push(i)
    }
  }
  return ticks
}

/** Format a server-derived moment cleanly as "Nov 14: most AI workers". */
export function formatMomentLabel(m: TimewireMoment): string {
  return `${formatIsoDay(m.date)}: ${m.label.charAt(0).toLowerCase()}${m.label.slice(1)}`
}

/** Undirected daily base-pair bond between two rendered fibers, preserving directional counts. */
export type DayBond = {
  /** Canonical lower thread id. */
  a: number
  /** Canonical higher thread id. */
  b: number
  day: number
  /** Messages sent from `a` to `b` on `day`. */
  ab: number
  /** Messages sent from `b` to `a` on `day`. */
  ba: number
  total: number
}

/** Aggregate directed thread-to-thread links per day into undirected base-pair bonds sorted strongest-first. */
export function buildBondsByDay(
  links: TimewireLink[],
  fiberById: Map<number, PlacedFiber>,
): Map<number, DayBond[]> {
  const byDay = new Map<number, Map<string, DayBond>>()
  for (const l of links) {
    if (l.fromKind !== "thread" || typeof l.from !== "number") continue
    if (l.from === l.to || l.count <= 0) continue
    if (!fiberById.has(l.from) || !fiberById.has(l.to)) continue
    const a = Math.min(l.from, l.to)
    const b = Math.max(l.from, l.to)
    const key = `${a}:${b}`
    let dayMap = byDay.get(l.day)
    if (!dayMap) {
      dayMap = new Map()
      byDay.set(l.day, dayMap)
    }
    let bond = dayMap.get(key)
    if (!bond) {
      bond = { a, b, day: l.day, ab: 0, ba: 0, total: 0 }
      dayMap.set(key, bond)
    }
    if (l.from === a) bond.ab += l.count
    else bond.ba += l.count
    bond.total += l.count
  }

  const result = new Map<number, DayBond[]>()
  for (const [day, map] of byDay) {
    const arr = [...map.values()].sort((x, y) => y.total - x.total || x.a - y.a || x.b - y.b)
    result.set(day, arr)
  }
  return result
}

export type StrandPartnerSummary = {
  partner: PlacedFiber
  total: number
  sent: number
  received: number
  activeDays: number
  firstDay: number
  lastDay: number
  peakDay: number
  peakCount: number
}

export type StrandDailyInteraction = {
  day: number
  activity: number
  sent: number
  received: number
  total: number
  partnerCount: number
}

export type StrandDayPartner = {
  partner: PlacedFiber
  sent: number
  received: number
  total: number
}

export type StrandAnalysis = {
  fiber: PlacedFiber
  partner: PlacedFiber | null
  partners: StrandPartnerSummary[]
  partnerIds: Set<number>
  daily: StrandDailyInteraction[]
  totalSent: number
  totalReceived: number
  activeInteractionDays: number
  peakInteractionDay: number | null
  peakInteractionCount: number
  byDayPartners: Map<number, StrandDayPartner[]>
}

/** Pure analytical summary of a strand's DNA interactions over time (optionally narrowed to one partner). */
export function computeStrandAnalysis(
  fiberId: number,
  geom: CableGeometry,
  links: TimewireLink[],
  totalDays: number,
  partnerId: number | null = null,
): StrandAnalysis | null {
  const fiber = geom.fiberById.get(fiberId)
  if (!fiber) return null
  const partner = partnerId != null && partnerId !== fiberId ? (geom.fiberById.get(partnerId) ?? null) : null
  const D = Math.max(1, totalDays)

  const partnerStats = new Map<
    number,
    {
      partner: PlacedFiber
      sent: number
      received: number
      total: number
      byDay: Map<number, { sent: number; received: number }>
    }
  >()
  const byDayPartners = new Map<number, Map<number, { partner: PlacedFiber; sent: number; received: number }>>()

  for (const l of links) {
    if (l.fromKind !== "thread" || typeof l.from !== "number") continue
    if (l.from === l.to || l.count <= 0) continue
    if (l.from !== fiberId && l.to !== fiberId) continue
    const otherId = l.from === fiberId ? l.to : l.from
    const other = geom.fiberById.get(otherId)
    if (!other) continue
    const isSent = l.from === fiberId

    let ps = partnerStats.get(otherId)
    if (!ps) {
      ps = { partner: other, sent: 0, received: 0, total: 0, byDay: new Map() }
      partnerStats.set(otherId, ps)
    }
    if (isSent) ps.sent += l.count
    else ps.received += l.count
    ps.total += l.count
    const pDay = ps.byDay.get(l.day) ?? { sent: 0, received: 0 }
    if (isSent) pDay.sent += l.count
    else pDay.received += l.count
    ps.byDay.set(l.day, pDay)

    let dm = byDayPartners.get(l.day)
    if (!dm) {
      dm = new Map()
      byDayPartners.set(l.day, dm)
    }
    const entry = dm.get(otherId) ?? { partner: other, sent: 0, received: 0 }
    if (isSent) entry.sent += l.count
    else entry.received += l.count
    dm.set(otherId, entry)
  }

  const partners: StrandPartnerSummary[] = [...partnerStats.values()]
    .map((ps) => {
      let firstDay = D
      let lastDay = 0
      let peakDay = 0
      let peakCount = 0
      for (const [day, v] of ps.byDay) {
        const t = v.sent + v.received
        if (day < firstDay) firstDay = day
        if (day > lastDay) lastDay = day
        if (t > peakCount || (t === peakCount && day > peakDay)) {
          peakCount = t
          peakDay = day
        }
      }
      return {
        partner: ps.partner,
        total: ps.total,
        sent: ps.sent,
        received: ps.received,
        activeDays: ps.byDay.size,
        firstDay: ps.byDay.size > 0 ? firstDay : fiber.thread.firstDay,
        lastDay: ps.byDay.size > 0 ? lastDay : fiber.thread.lastDay,
        peakDay,
        peakCount,
      }
    })
    .sort((a, b) => b.total - a.total || b.activeDays - a.activeDays || a.partner.thread.id - b.partner.thread.id)

  const partnerIds = new Set<number>(partners.map((p) => p.partner.thread.id))
  const byDaySorted = new Map<number, StrandDayPartner[]>()
  for (const [day, dm] of byDayPartners) {
    byDaySorted.set(
      day,
      [...dm.values()]
        .map((e) => ({ ...e, total: e.sent + e.received }))
        .sort((a, b) => b.total - a.total || a.partner.thread.id - b.partner.thread.id),
    )
  }

  const daily: StrandDailyInteraction[] = []
  let totalSent = 0
  let totalReceived = 0
  let activeInteractionDays = 0
  let peakInteractionDay: number | null = null
  let peakInteractionCount = 0

  for (let d = 0; d < D; d++) {
    const activity = rawCountAt(fiber.thread, d)
    const entries = byDaySorted.get(d) ?? []
    const scoped = partner ? entries.filter((e) => e.partner.thread.id === partner.thread.id) : entries
    let sent = 0
    let received = 0
    for (const e of scoped) {
      sent += e.sent
      received += e.received
    }
    const total = sent + received
    totalSent += sent
    totalReceived += received
    if (total > 0) {
      activeInteractionDays++
      if (total > peakInteractionCount || (total === peakInteractionCount && (peakInteractionDay == null || d > peakInteractionDay))) {
        peakInteractionCount = total
        peakInteractionDay = d
      }
    }
    daily.push({
      day: d,
      activity,
      sent,
      received,
      total,
      partnerCount: scoped.length,
    })
  }

  return {
    fiber,
    partner,
    partners,
    partnerIds,
    daily,
    totalSent,
    totalReceived,
    activeInteractionDays,
    peakInteractionDay,
    peakInteractionCount,
    byDayPartners: byDaySorted,
  }
}

/** Antiparallel 3D double-helix coordinates (y, z) for a focused DNA strand pair (slot 0 vs slot 1). */
export function doubleHelixPosition(
  slot: 0 | 1,
  d: number,
  lay: number,
  radius = 0.34,
  roll = 0,
): [number, number] {
  // Smooth helical twist along time; even at lay=0 keep a gentle ladder separation.
  const omega = 0.22 + lay * 0.55
  const angle = roll + d * omega + (slot === 1 ? Math.PI : 0)
  return [radius * Math.cos(angle), radius * Math.sin(angle)]
}
