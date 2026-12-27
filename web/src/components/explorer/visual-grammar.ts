// Shared pure visual grammar for native Topos / Mesh / Organigram / Timeline surfaces,
// aligned with web/src/components/teach/thread-map.svg (Opus 5.6 Unified Visual Grammar Spec).
// Zero DOM / React imports so every invariant is unit-tested directly.

export type BrandMarkName = "claude" | "chatgpt" | "log" | "rex" | "chrome" | "tailscale" | "user"

export interface InferredClientBrand {
  brand: BrandMarkName | null
  secondaryBrand?: BrandMarkName
  productName: string
  tightName: string
}

/**
 * Resolve clean product name & vector mark from a client/grant/node identifier.
 * Keeps stored grant IDs strictly separate from product labels and never outputs
 * personal grant names ("LogGPT", "LogClaude") or "PWA" as product labels.
 */
export function inferClientBrand(
  id: string,
  label?: string,
  kind?: string,
): InferredClientBrand {
  const hay = `${id} ${label ?? ""} ${kind ?? ""}`.toLowerCase()
  if (kind === "web" || kind === "pwa" || /\b(log-web|web|pwa|browser|chrome)\b/.test(hay)) {
    return { brand: "chrome", secondaryBrand: "log", productName: "Log web", tightName: "Web" }
  }
  if (/gpt|chatgpt|openai/.test(hay)) {
    return { brand: "chatgpt", productName: "ChatGPT", tightName: "ChatGPT" }
  }
  if (/claude|anthropic/.test(hay)) {
    return { brand: "claude", productName: "Claude", tightName: "Claude" }
  }
  if (/rexcel|\brex\b/.test(hay)) {
    return { brand: "rex", productName: "Rex", tightName: "Rex" }
  }
  if (id === "1" || hay.trim() === "log") {
    return { brand: "log", productName: "Log", tightName: "Log" }
  }
  const clean = (label || id).replace(/\s*\/\s*pwa/gi, "").replace(/\bpwa\b/gi, "web").trim()
  return { brand: null, productName: clean || id, tightName: clean || id }
}

export type EdgeKind =
  | "request"
  | "support"
  | "handoff"
  | "context"
  | "direct"
  | "scoped-read"
  | "scoped-send"
  | "unconnected"
  | "hierarchy"

export interface FlowEdge {
  /** Derived from the source event ID (never an array index). */
  id: string
  kind: EdgeKind
  from: string
  to: string
  startedAt?: number
  receivedAt?: number
  evidence: "observed" | "declared"
  sourceEventIds: string[]
}

export interface PrincipalStrand {
  targetId: string
  count: number
}

export interface PrincipalActivity {
  /** `null` represents unknown author -> rendered as a separate hatched "Unattributed" bar. */
  principalId: string | null
  roleLabel: string
  observedCount: number
  declaredOnly?: boolean
  strands: PrincipalStrand[]
}

export interface PrincipalBarLayout {
  principal: PrincipalActivity
  /** Linear zero-based bar extent along the axis perpendicular to time. */
  extent: number
  thickness: number
  hollow: boolean
  hatched: boolean
}

export type EdgeEndMark = "filled-tri" | "open-tri" | "small-tri" | "hollow-dot" | "none"

export interface EdgeGrammarSpec {
  label: string
  shortLabel: string
  strokeVar: string
  width: number
  dash?: string
  startDot: "filled" | "hollow" | "none"
  endMark: EdgeEndMark
  chevrons?: boolean
}

export const PRINCIPAL_BAR_THICKNESS = 12
export const PRINCIPAL_MIN_NONZERO = 3

/** §1(c) Typed directed connection grammar — terminals & dashes keep types legible without color. */
export const EDGE_GRAMMAR: Record<EdgeKind, EdgeGrammarSpec> = {
  request: {
    label: "Request",
    shortLabel: "request",
    strokeVar: "var(--mesh-request, #c04a22)",
    width: 3,
    startDot: "filled",
    endMark: "filled-tri",
  },
  support: {
    label: "Support",
    shortLabel: "support",
    strokeVar: "var(--mesh-support, #0d6e66)",
    width: 3,
    startDot: "filled",
    endMark: "open-tri",
  },
  handoff: {
    label: "Handoff / context",
    shortLabel: "handoff",
    strokeVar: "var(--mesh-ink, #24303a)",
    width: 4,
    startDot: "none",
    endMark: "filled-tri",
    chevrons: true,
  },
  context: {
    label: "Context",
    shortLabel: "context",
    strokeVar: "var(--mesh-ink, #24303a)",
    width: 2.5,
    startDot: "none",
    endMark: "filled-tri",
  },
  direct: {
    label: "Direct web UI",
    shortLabel: "direct",
    strokeVar: "var(--mesh-ink, #24303a)",
    width: 2.25,
    startDot: "none",
    endMark: "filled-tri",
  },
  "scoped-read": {
    label: "Scoped read",
    shortLabel: "read",
    strokeVar: "var(--mesh-scope, #2b5c8f)",
    width: 1.75,
    dash: "4 3.5",
    startDot: "none",
    endMark: "small-tri",
  },
  "scoped-send": {
    label: "Scoped send",
    shortLabel: "send",
    strokeVar: "var(--mesh-scope, #2b5c8f)",
    width: 2.25,
    startDot: "none",
    endMark: "filled-tri",
  },
  unconnected: {
    label: "Unconnected",
    shortLabel: "unconnected",
    strokeVar: "var(--mesh-muted, #66707a)",
    width: 1.75,
    dash: "2 5",
    startDot: "none",
    endMark: "hollow-dot",
  },
  hierarchy: {
    label: "Hierarchy",
    shortLabel: "hierarchy",
    strokeVar: "var(--mesh-rule-strong, #8a949b)",
    width: 1.75,
    startDot: "none",
    endMark: "none",
  },
}

/**
 * Strictly truthful edge classification from explicit event/link kind.
 * Never infers type from message text.
 */
export function classifyFlowKind(kind: string): EdgeKind {
  const k = kind.toLowerCase().trim()
  if (k === "ask" || k === "request" || k === "worker" || k === "dispatch") return "request"
  if (k === "report" || k === "support" || k === "return" || k === "reply" || k === "answer") return "support"
  if (k === "handoff") return "handoff"
  if (k === "direct" || k === "web" || k === "pwa") return "direct"
  if (k === "scoped-read" || k === "read") return "scoped-read"
  if (k === "scoped-send" || k === "send" || k === "mcp") return "scoped-send"
  if (k === "unconnected" || k === "historical") return "unconnected"
  if (k === "hierarchy" || k === "host" || k === "device" || k === "overlap") return "hierarchy"
  // Any other observed cross-thread message (e.g. fyi, mail, tell) -> context (handoff without chevrons).
  return "context"
}

/**
 * Opus §4 flexible monotone time scale.
 * Later is never left of (X) or above (Y) earlier; equal distance does NOT mean equal duration.
 */
export function flexibleTimeScale(times: number[], start: number): Map<number, number> {
  const unique = [...new Set(times.filter((t) => Number.isFinite(t)))].sort((a, b) => a - b)
  const pos = new Map<number, number>()
  let p = start
  unique.forEach((t, i) => {
    if (i > 0) {
      const minutes = Math.max(0, (t - unique[i - 1]) / 60_000)
      p += Math.min(120, 24 + 14 * Math.log1p(minutes))
    }
    pos.set(t, p)
  })
  return pos
}

export interface FlexibleTimeTick {
  at: number
  pos: number
  label: string
  elapsed: string | null
}

export interface FlexibleTimeMapper {
  /** Monotone mapping from timestamp -> screen coordinate within `[rangeStart, rangeEnd]`. */
  toPos: (t: number) => number
  /** Inverse mapping from screen coordinate -> timestamp (for cursor-anchored zoom). */
  toTime: (pos: number) => number
  /** Ordered phase / boundary ticks with real timestamps and elapsed durations between ticks. */
  ticks: FlexibleTimeTick[]
  /** Unscaled flexible span from `flexibleTimeScale`. */
  rawSpan: number
  /** Distinct finite timestamps used to construct the scale. */
  sortedTimes: number[]
}

export function fmtElapsed(ms: number): string {
  const abs = Math.max(0, Math.round(ms))
  const sec = Math.round(abs / 1000)
  if (sec < 60) return `${sec}s`
  const min = Math.round(sec / 60)
  if (min < 60) return `${min} min`
  const hrs = min / 60
  if (hrs < 24) return hrs >= 10 ? `${Math.round(hrs)} h` : `${Number(hrs.toFixed(1))} h`
  const days = hrs / 24
  if (days < 7) return days >= 2 ? `${Math.round(days)} days` : `${Number(days.toFixed(1))} d`
  const weeks = days / 7
  return weeks >= 2 ? `${Math.round(weeks)} wk` : "1 week"
}

function fmtShortStamp(ts: number, spanMs: number): string {
  const d = new Date(ts)
  if (spanMs <= 36 * 3_600_000) {
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" })
}

/**
 * Build a monotone nonuniform coordinate mapper fitting `[rangeStart, rangeEnd]`
 * using `flexibleTimeScale`. Simultaneous timestamps share one coordinate; strictly
 * increasing timestamps always map to strictly increasing coordinates (when `rangeEnd > rangeStart`).
 */
export function buildFlexibleTimeMapper(
  times: number[],
  rangeStart: number,
  rangeEnd: number,
  maxTicks = 5,
  warp = 1,
): FlexibleTimeMapper {
  const w = Math.max(0, Math.min(1, Number.isFinite(warp) ? warp : 1))
  const unique = [...new Set(times.filter((t) => Number.isFinite(t)))].sort((a, b) => a - b)
  const span = Math.max(1, rangeEnd - rangeStart)

  if (unique.length === 0) {
    return {
      toPos: () => rangeStart + span * 0.5,
      toTime: () => Date.now(),
      ticks: [],
      rawSpan: 0,
      sortedTimes: [],
    }
  }
  if (unique.length === 1) {
    const only = unique[0]
    return {
      toPos: (t) => (t < only ? rangeStart : t > only ? rangeEnd : rangeStart + span * 0.5),
      toTime: () => only,
      ticks: [{ at: only, pos: rangeStart + span * 0.5, label: fmtShortStamp(only, 0), elapsed: null }],
      rawSpan: 0,
      sortedTimes: unique,
    }
  }

  const tMin = unique[0]
  const tMax = unique[unique.length - 1]
  const tSpan = Math.max(1, tMax - tMin)
  const rawMap = flexibleTimeScale(unique, 0)
  const rawMax = Math.max(1, rawMap.get(tMax) ?? 1)
  const scaled = unique.map((t) => {
    const lin = rangeStart + ((t - tMin) / tSpan) * span
    const flx = rangeStart + ((rawMap.get(t) ?? 0) / rawMax) * span
    return lin * (1 - w) + flx * w
  })

  const toPos = (t: number): number => {
    if (!Number.isFinite(t)) return rangeStart
    if (t <= tMin) return scaled[0]
    const last = unique.length - 1
    if (t >= tMax) return scaled[last]
    let lo = 0
    let hi = last
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (unique[mid] <= t) lo = mid
      else hi = mid
    }
    if (unique[lo] === t) return scaled[lo]
    const dt = unique[hi] - unique[lo]
    const frac = dt > 0 ? (t - unique[lo]) / dt : 0
    return scaled[lo] + frac * (scaled[hi] - scaled[lo])
  }

  const toTime = (pos: number): number => {
    if (!Number.isFinite(pos) || pos <= scaled[0]) return tMin
    const last = scaled.length - 1
    if (pos >= scaled[last]) return tMax
    let lo = 0
    let hi = last
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (scaled[mid] <= pos) lo = mid
      else hi = mid
    }
    const dp = scaled[hi] - scaled[lo]
    const frac = dp > 0 ? (pos - scaled[lo]) / dp : 0
    return unique[lo] + frac * (unique[hi] - unique[lo])
  }

  // Pick up to `maxTicks` visually well-spaced ticks including start and end.
  const count = Math.min(Math.max(2, maxTicks), unique.length)
  const chosenIndices: number[] = [0]
  if (count > 2) {
    for (let k = 1; k < count - 1; k++) {
      const targetPos = rangeStart + (span * k) / (count - 1)
      let bestIdx = 1
      let bestDist = Infinity
      for (let i = 1; i < unique.length - 1; i++) {
        const d = Math.abs(scaled[i] - targetPos)
        if (d < bestDist) {
          bestDist = d
          bestIdx = i
        }
      }
      if (!chosenIndices.includes(bestIdx)) chosenIndices.push(bestIdx)
    }
  }
  chosenIndices.push(unique.length - 1)
  chosenIndices.sort((a, b) => a - b)

  const totalMs = tMax - tMin
  const ticks: FlexibleTimeTick[] = chosenIndices.map((idx, i) => ({
    at: unique[idx],
    pos: scaled[idx],
    label: fmtShortStamp(unique[idx], totalMs),
    elapsed: i > 0 ? fmtElapsed(unique[idx] - unique[chosenIndices[i - 1]]) : null,
  }))

  return {
    toPos,
    toTime,
    ticks,
    rawSpan: rawMax,
    sortedTimes: unique,
  }
}

/**
 * §1(a) Linear, zero-based principal activity bar layout.
 * - `len = count * k` (no log scale)
 * - Nonzero minimum = 3
 * - Declared with 0 observed activity = 12x12 hollow outline (never a filled bar)
 * - Unknown author (`principalId === null`) = separate hatched "Unattributed" bar
 */
export function layoutPrincipalBars(
  principals: PrincipalActivity[],
  maxBarExtent: number,
): PrincipalBarLayout[] {
  const maxCount = principals.reduce((m, p) => Math.max(m, Math.max(0, p.observedCount)), 0)
  const safeMax = Math.max(PRINCIPAL_BAR_THICKNESS, maxBarExtent)
  const k = maxCount > 0 ? safeMax / maxCount : 0

  return principals.map((principal) => {
    const count = Math.max(0, principal.observedCount)
    const hollow = count === 0
    const extent = hollow
      ? PRINCIPAL_BAR_THICKNESS
      : Math.max(PRINCIPAL_MIN_NONZERO, Math.round(count * k * 10) / 10)
    return {
      principal,
      extent,
      thickness: PRINCIPAL_BAR_THICKNESS,
      hollow,
      hatched: principal.principalId === null,
    }
  })
}

/**
 * Compute chevron positions + tangent angles every `step` units along a cubic Bezier curve
 * for `handoff` edges (Opus §1(c): ink 4 solid + surface-colored chevrons every 40).
 */
export function cubicChevrons(
  x1: number,
  y1: number,
  cx1: number,
  cy1: number,
  cx2: number,
  cy2: number,
  x2: number,
  y2: number,
  step = 40,
): { x: number; y: number; deg: number }[] {
  const samples = 24
  const pts: { x: number; y: number; dx: number; dy: number; dist: number }[] = []
  let dist = 0
  let prevX = x1
  let prevY = y1
  for (let i = 0; i <= samples; i++) {
    const t = i / samples
    const mt = 1 - t
    const x = mt * mt * mt * x1 + 3 * mt * mt * t * cx1 + 3 * mt * t * t * cx2 + t * t * t * x2
    const y = mt * mt * mt * y1 + 3 * mt * mt * t * cy1 + 3 * mt * t * t * cy2 + t * t * t * y2
    const dx =
      3 * mt * mt * (cx1 - x1) +
      6 * mt * t * (cx2 - cx1) +
      3 * t * t * (x2 - cx2)
    const dy =
      3 * mt * mt * (cy1 - y1) +
      6 * mt * t * (cy2 - cy1) +
      3 * t * t * (y2 - cy2)
    if (i > 0) dist += Math.hypot(x - prevX, y - prevY)
    pts.push({ x, y, dx, dy, dist })
    prevX = x
    prevY = y
  }
  const total = dist
  if (total < step * 1.1) return []
  const out: { x: number; y: number; deg: number }[] = []
  for (let d = step * 0.7; d < total - step * 0.45; d += step) {
    const hit = pts.find((p) => p.dist >= d)
    if (!hit) break
    out.push({
      x: hit.x,
      y: hit.y,
      deg: (Math.atan2(hit.dy, hit.dx) * 180) / Math.PI,
    })
  }
  return out
}
