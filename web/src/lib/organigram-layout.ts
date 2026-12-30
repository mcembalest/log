// Organigram geometry as a compiled layout program: UI = f(config, W, H, scale), over the same Layout IR as the shell.
// One ring carries the organs, and folders sit on an outer ring in the gaps between them, so a line from Main to a
// folder passes midway between two organs instead of through one. The slacks below state that and are proved over every
// stage size in organigram-layout.test.ts. Coordinates are CSS pixels, so type keeps its size on every screen.
// Zero DOM, React, or Node imports: server/config.ts validates `visual.organigram` with the same code.
import { evalDual, evalExact, LayoutBuilder, type LayoutProgram, type NodeId } from "./layout-calc-core.ts"

export type OrganigramConfig = {
  /** Organ keys counterclockwise from the right, where the apps are. Unlisted organs keep the default order after these. */
  readonly order?: readonly string[]
  /** Organ ring radius as a share of the folder ring radius. */
  readonly spread?: number
  /** Largest organ radius in px. */
  readonly nodeR?: number
}

export const ORGANIGRAM_BOUNDS = { spread: [0.5, 0.74], nodeR: [20, 44] } as const
export const ORGANIGRAM_DEFAULTS = { spread: 0.64, nodeR: 34 } as const

/** Mesh faces the apps. Log and Workers are neighbours because both hand work to Rex, which sits between them. */
export const DEFAULT_ORGAN_ORDER = ["mesh", "log", "workers", "artifacts", "ref", "memory", "todos", "usage", "ui"] as const

const ORGAN_KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/

const readConfig = (v: unknown): { config?: OrganigramConfig; error?: string } => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { error: "must be a JSON object" }
  const o = v as Record<string, unknown>
  for (const k of Object.keys(o)) if (k !== "order" && k !== "spread" && k !== "nodeR") return { error: `unknown field ${k}` }
  for (const k of ["spread", "nodeR"] as const) {
    if (o[k] === undefined) continue
    const [lo, hi] = ORGANIGRAM_BOUNDS[k]
    if (typeof o[k] !== "number" || !(o[k] >= lo && o[k] <= hi)) return { error: `${k} must be ${lo} to ${hi}` }
  }
  if (o.order !== undefined) {
    const ok = Array.isArray(o.order) && o.order.length <= 32 && o.order.every((k) => typeof k === "string" && ORGAN_KEY_RE.test(k))
    if (!ok || new Set(o.order as string[]).size !== (o.order as string[]).length) return { error: "order must list each organ once" }
  }
  return { config: o as OrganigramConfig }
}

export function organigramConfigProblem(raw: string): string | undefined {
  if (!raw.trim()) return undefined
  try {
    return readConfig(JSON.parse(raw)).error
  } catch {
    return "must be valid JSON"
  }
}

export function parseOrganigramConfig(raw: unknown): OrganigramConfig {
  if (typeof raw !== "string" || !raw.trim()) return {}
  try {
    return readConfig(JSON.parse(raw)).config ?? {}
  } catch {
    return {}
  }
}

export const serializeOrganigramConfig = (c: OrganigramConfig): string => (Object.keys(c).length ? JSON.stringify(c) : "")

export function orderOrgans(present: readonly string[], order: readonly string[] = []): string[] {
  const have = new Set(present)
  const ranked = [...order, ...DEFAULT_ORGAN_ORDER, ...present]
  return [...new Set(ranked)].filter((k) => have.has(k))
}

/** What the program is compiled for. Counts are baked in; sizes and config stay continuous inputs. */
export type OrganigramShape = {
  readonly organs: number
  readonly apps: number
  readonly idleApps: number
  readonly devices: number
}

export type OrganigramOutput =
  | "hasRails" | "cx" | "cy" | "ringX" | "ringY" | "outerX" | "outerY" | "coreR" | "organR"
  | "roomHW" | "roomHH" | "portalX" | "portalR"
  | "appX" | "appHW" | "appHH" | "appTop" | "appStep" | "idleTop" | "idleStep" | "idleHH"
  | "devX" | "devHW" | "devHH" | "devTop" | "devStep"
  | "spokeSlack" | "organSlack" | "coreSlack" | "sideSlack" | "topSlack" | "railSlack" | "appSlack" | "idleSlack" | "devSlack" | "stackSlack"

export const RAILS_MIN_W = 680

const PAD = 14
const RAIL_HEAD = 34
/** Space right of the one column a phone has. */
const NARROW_EDGE = 4

export function buildOrganigramIR({ organs, apps, idleApps, devices }: OrganigramShape): LayoutProgram<OrganigramOutput> {
  const b = new LayoutBuilder()
  const W = b.input("W")
  const H = b.input("H")
  const scale = b.input("scale", 1)
  const spread = b.input("spread", ORGANIGRAM_DEFAULTS.spread)
  const nodeR = b.input("nodeR", ORGANIGRAM_DEFAULTS.nodeR)
  const half = Math.sin(Math.PI / Math.max(3, organs))

  const hasRails = b.step(b.lin([[1, W]], -RAILS_MIN_W), "rails")
  const stacked = b.lin([[-1, hasRails]], 1, "stacked")
  const either = (wide: NodeId, narrow: NodeId, label: string): NodeId => b.add(b.mul(wide, hasRails), b.mul(narrow, stacked), label)
  // Rails take a share of the stage, capped at the width their labels need. A phone keeps both on the right too, in one
  // column: devices, then accounts.
  const rail = (share: number, cap: number): NodeId => b.min(b.scale(share, W), b.scale(cap, scale))
  const column = rail(0.122, 48)
  const appHW = either(rail(0.085, 76), column, "appHW")
  const devHW = either(rail(0.065, 62), column, "devHW")
  const gutter = b.mul(b.min(b.scale(0.05, W), b.const(64)), hasRails, "gutter")
  const railsW = b.lin([[2, appHW], [2, b.mul(devHW, hasRails)], [2, gutter], [PAD - NARROW_EDGE, hasRails]], NARROW_EDGE, "railsW")
  const coreW = b.sub(W, railsW, "coreW")
  const cx = b.scale(0.5, coreW, 0, "cx")
  const cy = b.scale(0.5, H, 0, "cy")

  // On a phone folders show their name only.
  const roomHW = b.min(b.lin([[0.1, coreW]]), b.scale(56, scale), "roomHW")
  const roomHH = b.mul(scale, b.lin([[5, hasRails]], 13), "roomHH")
  const outerY = b.lin([[1, cy], [-1, roomHH]], -PAD, "outerY")
  // The ring may stretch sideways, but only so far that it still reads as one ring.
  const outerX = b.min(b.lin([[1, cx], [-1, roomHW]], -PAD), b.scale(1.55, outerY), "outerX")
  const ringX = b.mul(spread, outerX, "ringX")
  const ringY = b.mul(spread, outerY, "ringY")
  const ringMin = b.min(ringX, ringY, "ringMin")

  // For an ellipse scaled by k, a spoke at half a step misses the organ centre by at least ringMin * sin(half step).
  const clearance = b.scale(half, ringMin, 0, "clearance")
  // Capped twice: by the gap between neighbours, and, on a ring of few organs, by the room left around Main.
  const organR = b.min(b.mul(nodeR, scale), b.scale(Math.min(0.8 * half, 0.42), ringMin), "organR")
  const coreR = b.scale(1.15, organR, 0, "coreR")

  const appX = b.lin([[1, coreW], [1, gutter], [1, appHW]], 0, "appX")
  const devX = b.lin([[1, appX], [1, b.mul(b.lin([[1, appHW], [1, gutter], [1, devHW]]), hasRails)]], 0, "devX")
  const railH = b.lin([[1, H]], -2 * PAD - RAIL_HEAD, "railH")
  const idleGap = idleApps > 0 ? 30 : 0
  // What the devices above take from the accounts' column on a phone: their rows and a second heading.
  const appUnits = apps + 0.62 * idleApps
  const share = b.scale(1 / Math.max(1, appUnits), b.lin([[1, railH]], -idleGap))
  const sharedStep = b.scale(1 / Math.max(1, appUnits + devices), b.lin([[1, railH]], -idleGap - RAIL_HEAD))
  const appStep = b.min(b.scale(56, scale), either(share, sharedStep, "appShare"), "appStep")
  const idleStep = b.scale(0.62, appStep, 0, "idleStep")
  const appHH = b.min(b.scale(21, scale), b.scale(0.42, appStep), "appHH")
  const idleHH = b.scale(0.42, idleStep, 0, "idleHH")
  const devStep = either(b.min(b.scale(130, scale), b.scale(1 / Math.max(1, devices), railH)), appStep, "devStep")
  const devBlock = b.mul(b.lin([[devices, devStep]], RAIL_HEAD), stacked, "devBlock")
  const used = b.lin([[apps, appStep], [idleApps, idleStep], [1, devBlock]], idleGap)
  const blockTop = b.lin([[0.5, railH], [-0.5, used]], PAD + RAIL_HEAD, "blockTop")
  const appBlockTop = b.add(blockTop, devBlock, "appBlockTop")
  const appTop = b.lin([[1, appBlockTop], [0.5, appStep]], 0, "appTop")
  const idleTop = b.lin([[1, appBlockTop], [apps, appStep], [0.5, idleStep]], idleGap, "idleTop")
  const devTop = either(b.lin([[0.5, railH], [-0.5 * (devices - 1), devStep]], PAD + RAIL_HEAD), b.lin([[1, blockTop], [0.5, devStep]]), "devTop")
  const devHH = b.min(b.scale(22, scale), b.scale(0.42, devStep), "devHH")
  const portalR = b.scale(0.5, organR, 0, "portalR")

  return b.build({
    hasRails, cx, cy, ringX, ringY, outerX, outerY, coreR, organR, roomHW, roomHH,
    portalX: b.lin([[1, cx], [0.5, ringX], [0.5, organR], [0.5, coreW], [-0.5, cx]], 0, "portalX"),
    portalR,
    appX, appHW, appHH, appTop, appStep, idleTop, idleStep, idleHH, devX, devHW, devHH, devTop, devStep,
    spokeSlack: b.sub(clearance, organR, "spokeSlack"),
    organSlack: b.lin([[2, clearance], [-2, organR]], 0, "organSlack"),
    coreSlack: b.lin([[1, ringMin], [-1, organR], [-1, coreR]], 0, "coreSlack"),
    sideSlack: b.lin([[1, cx], [-1, outerX], [-1, roomHW]], 0, "sideSlack"),
    topSlack: b.lin([[1, cy], [-1, outerY], [-1, roomHH]], 0, "topSlack"),
    railSlack: b.lin([[1, W], [-1, devX], [-1, devHW]], 0, "railSlack"),
    appSlack: b.lin([[1, appStep], [-2, appHH]], 0, "appSlack"),
    idleSlack: b.lin([[1, idleStep], [-2, idleHH]], 0, "idleSlack"),
    devSlack: b.lin([[1, devStep], [-2, devHH]], 0, "devSlack"),
    stackSlack: idleApps
      ? b.lin([[1, H], [-1, idleTop], [1 - idleApps, idleStep], [-1, idleHH]], 0, "stackSlack")
      : b.lin([[1, H], [-1, appTop], [1 - apps, appStep], [-1, appHH]], 0, "stackSlack"),
  })
}

export const ORGANIGRAM_INVARIANTS = [
  "spokeSlack", "organSlack", "coreSlack", "sideSlack", "topSlack", "railSlack", "appSlack", "idleSlack", "devSlack", "stackSlack",
] as const satisfies readonly OrganigramOutput[]

/** Every stage and every setting the config accepts. */
export const ORGANIGRAM_PROOF_BOX = {
  W: [320, 2400],
  H: [300, 1600],
  scale: [0.85, 1.2],
  spread: ORGANIGRAM_BOUNDS.spread,
  nodeR: ORGANIGRAM_BOUNDS.nodeR,
} as const

const programs = new Map<string, LayoutProgram<OrganigramOutput>>()

export function organigramProgram(shape: OrganigramShape): LayoutProgram<OrganigramOutput> {
  const key = `${shape.organs}/${shape.apps}/${shape.idleApps}/${shape.devices}`
  let prog = programs.get(key)
  if (!prog) programs.set(key, (prog = buildOrganigramIR(shape)))
  return prog
}

export type OrganigramGeometry = Record<OrganigramOutput, number>

export type OrganigramStage = { readonly w: number; readonly h: number; readonly scale?: number; readonly config?: OrganigramConfig }

export const DEFAULT_ORGANIGRAM_STAGE: OrganigramStage = { w: 1180, h: 660 }

const envOf = (stage: OrganigramStage) => ({
  W: Math.max(ORGANIGRAM_PROOF_BOX.W[0], stage.w),
  H: Math.max(ORGANIGRAM_PROOF_BOX.H[0], stage.h),
  scale: stage.scale ?? 1,
  spread: stage.config?.spread ?? ORGANIGRAM_DEFAULTS.spread,
  nodeR: stage.config?.nodeR ?? ORGANIGRAM_DEFAULTS.nodeR,
})

/** Smallest gap between any organ and any folder box, over every gap a folder could take. */
export function folderClearance(g: OrganigramGeometry, organs: number): number {
  let min = Infinity
  for (const slot of folderGaps(organs, [])) {
    const f = ringPoint(g, organs, slot, "outer")
    for (const near of [slot - 1.5, slot - 0.5, slot + 0.5, slot + 1.5]) {
      const o = ringPoint(g, organs, near, "organ")
      const dx = Math.max(0, Math.abs(f.x - o.x) - g.roomHW)
      const dy = Math.max(0, Math.abs(f.y - o.y) - g.roomHH)
      min = Math.min(min, Math.hypot(dx, dy) - g.organR)
    }
  }
  return min
}

export const MIN_FOLDER_CLEARANCE = 4

/** The layout for exactly the given spread, whether or not folders clear it. */
export const ringGeometry = (shape: OrganigramShape, stage: OrganigramStage): OrganigramGeometry =>
  evalExact(organigramProgram(shape), envOf(stage))

/**
 * The saved spread is a wish: a ring sized on a desktop also has to work on a phone, so it tightens until every organ
 * clears the folders.
 */
export function evalOrganigram(shape: OrganigramShape, stage: OrganigramStage): OrganigramGeometry {
  const env = envOf(stage)
  let g = ringGeometry(shape, stage)
  for (let s = env.spread; folderClearance(g, shape.organs) < MIN_FOLDER_CLEARANCE && s > ORGANIGRAM_BOUNDS.spread[0]; ) {
    s = Math.max(ORGANIGRAM_BOUNDS.spread[0], s - 0.01)
    g = evalExact(organigramProgram(shape), { ...env, spread: s })
  }
  return g
}

/** A point on the organ ring at `angle`, and how it moves per unit of spread: what `d.vary` needs to follow a pointer. */
export function ringAt(shape: OrganigramShape, stage: OrganigramStage, angle: number) {
  const g = evalDual(organigramProgram(shape), envOf(stage), "spread")
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return {
    point: { x: g.cx[0] + g.ringX[0] * cos, y: g.cy[0] + g.ringY[0] * sin },
    perSpread: { x: g.ringX[1] * cos, y: g.ringY[1] * sin },
  }
}

export function swapOrgans(order: readonly string[], a: number, b: number): string[] {
  const next = [...order]
  ;[next[a], next[b]] = [next[b], next[a]]
  return next
}

/** Point at `slot` steps around a ring (0 faces the apps, counting counterclockwise). Half slots are the gaps. */
export function ringPoint(g: OrganigramGeometry, organs: number, slot: number, ring: "organ" | "outer"): { x: number; y: number } {
  const a = (-2 * Math.PI * slot) / Math.max(3, organs)
  const [rx, ry] = ring === "organ" ? [g.ringX, g.ringY] : [g.outerX, g.outerY]
  return { x: g.cx + rx * Math.cos(a), y: g.cy + ry * Math.sin(a) }
}

/** The gaps whose folder boxes do not touch each other, farthest from the apps first. On every real stage that is all of them. */
export function openFolderSlots(g: OrganigramGeometry, organs: number, taken: readonly number[]): number[] {
  const kept: number[] = []
  for (const slot of folderGaps(organs, taken)) {
    const p = ringPoint(g, organs, slot, "outer")
    const free = kept.every((k) => {
      const q = ringPoint(g, organs, k, "outer")
      return Math.abs(p.x - q.x) >= g.roomHW * 2 || Math.abs(p.y - q.y) >= g.roomHH * 2
    })
    if (free) kept.push(slot)
  }
  return kept
}

/** Free gaps for folders, farthest from the apps first. The two gaps beside slot 0 stay open for the apps' lines. */
export function folderGaps(organs: number, taken: readonly number[]): number[] {
  const n = Math.max(3, organs)
  return Array.from({ length: n }, (_, i) => i + 0.5)
    .filter((s) => s > 1 && s < n - 1 && !taken.includes(s))
    .sort((a, b) => Math.abs(a - n / 2) - Math.abs(b - n / 2) || a - b)
}
