// Pure general query parser, time-window zoom/slide/squeeze math, and activity histogram builder
// for the Topos Timeline (#topos/timeline). Zero DOM or React imports so every invariant is unit-tested.
import type { EdgeKind } from "@/components/explorer/visual-grammar"
import type { OmegaTruth, SheafData, SheafState } from "@/components/explorer/sheaf-layout"

export type SheafSpan = "1h" | "7h" | "1" | "7" | "30" | "90" | "all"

export interface TimeWindow {
  start: number
  end: number
}

export interface TimeBounds {
  minAt: number
  maxAt: number
}

export type TimeWindowLod = "fine" | "medium" | "coarse"

export function parseSheafSpan(raw: string | undefined): SheafSpan {
  if (raw === "1h" || raw === "7h" || raw === "1" || raw === "7" || raw === "30" || raw === "90" || raw === "all") return raw
  return "1"
}

/** Duration in ms for sub-day spans ("1h", "7h"), or null for day-based / full-history spans. */
export function sheafSpanDurationMs(span: SheafSpan): number | null {
  if (span === "1h") return 3_600_000
  if (span === "7h") return 7 * 3_600_000
  return null
}

export type QueryHasFlag = "workers" | "edges" | "todos" | "gates"

export interface QueryChip {
  key: string
  value: string
  raw: string
}

export interface ParsedTimelineQuery {
  /** Free-text search terms (matching thread/room titles, edge previews, worker names). */
  terms: string[]
  rooms: string[]
  apps: string[]
  kinds: EdgeKind[]
  states: SheafState[]
  truths: OmegaTruth[]
  has: QueryHasFlag[]
  /** Optional relative window duration in ms parsed from `last:2h`, `last:30m`, `last:3d`, etc. */
  lastMs: number | null
  /** Structured chips extracted from the query for 1-click removal in the UI. */
  chips: QueryChip[]
}

const VALID_STATES = new Set<SheafState>(["running", "gated", "blocked", "idle", "muted"])
const VALID_TRUTHS = new Set<OmegaTruth>(["incorporated", "read", "submitted", "queued", "unknown"])
const VALID_HAS = new Set<QueryHasFlag>(["workers", "edges", "todos", "gates"])

const KIND_ALIASES: Record<string, EdgeKind> = {
  request: "request",
  ask: "request",
  support: "support",
  report: "support",
  handoff: "handoff",
  context: "context",
  fyi: "context",
}

export function parseDurationMs(raw: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(m|min|mins|h|hr|hrs|d|day|days|w|wk|wks)$/i.exec(raw.trim())
  if (!m) return null
  const val = Number(m[1])
  if (!Number.isFinite(val) || val <= 0) return null
  const unit = m[2].toLowerCase()
  if (unit.startsWith("m")) return Math.round(val * 60_000)
  if (unit.startsWith("h")) return Math.round(val * 3_600_000)
  if (unit.startsWith("d")) return Math.round(val * 86_400_000)
  if (unit.startsWith("w")) return Math.round(val * 7 * 86_400_000)
  return null
}

/**
 * Parse a general timeline query string such as:
 *   `room:log kind:request app:claude has:workers last:6h sheaf`
 * Supports quoted values (`room:"Music Videos"`), unknown tokens fall back to plain text search.
 */
export function parseTimelineQuery(raw: string): ParsedTimelineQuery {
  const out: ParsedTimelineQuery = {
    terms: [],
    rooms: [],
    apps: [],
    kinds: [],
    states: [],
    truths: [],
    has: [],
    lastMs: null,
    chips: [],
  }
  const s = raw.trim()
  if (!s) return out

  const tokenRe = /(\w+:"[^"]+"|\w+:\S+|"[^"]+"|\S+)/g
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(s)) !== null) {
    const tok = m[0]
    const colon = tok.indexOf(":")
    if (colon > 0 && !tok.startsWith('"')) {
      const key = tok.slice(0, colon).toLowerCase()
      const val = tok.slice(colon + 1).replace(/^"|"$/g, "").trim()
      const low = val.toLowerCase()
      if (!val) continue

      if (key === "room" || key === "in") {
        out.rooms.push(low)
        out.chips.push({ key: "room", value: val, raw: tok })
        continue
      }
      if (key === "app" || key === "client") {
        out.apps.push(low)
        out.chips.push({ key: "app", value: val, raw: tok })
        continue
      }
      if (key === "kind" || key === "flow" || key === "edge") {
        const mapped = KIND_ALIASES[low]
        if (mapped) {
          if (!out.kinds.includes(mapped)) out.kinds.push(mapped)
          out.chips.push({ key: "kind", value: mapped, raw: tok })
          continue
        }
      }
      if (key === "state" || key === "is") {
        if (VALID_STATES.has(low as SheafState)) {
          if (!out.states.includes(low as SheafState)) out.states.push(low as SheafState)
          out.chips.push({ key: "state", value: low, raw: tok })
          continue
        }
      }
      if (key === "truth" || key === "delivery") {
        if (VALID_TRUTHS.has(low as OmegaTruth)) {
          if (!out.truths.includes(low as OmegaTruth)) out.truths.push(low as OmegaTruth)
          out.chips.push({ key: "truth", value: low, raw: tok })
          continue
        }
      }
      if (key === "has") {
        if (VALID_HAS.has(low as QueryHasFlag)) {
          if (!out.has.includes(low as QueryHasFlag)) out.has.push(low as QueryHasFlag)
          out.chips.push({ key: "has", value: low, raw: tok })
          continue
        }
      }
      if (key === "last" || key === "window") {
        const ms = parseDurationMs(low)
        if (ms !== null) {
          out.lastMs = ms
          out.chips.push({ key: "last", value: low, raw: tok })
          continue
        }
      }
    }
    const clean = tok.replace(/^"|"$/g, "").toLowerCase().trim()
    if (clean) out.terms.push(clean)
  }

  return out
}

/** Toggle a structured `key:value` token cleanly inside a query string. */
export function toggleQueryToken(raw: string, key: string, value: string): string {
  const token = /\s/.test(value) ? `${key}:"${value}"` : `${key}:${value}`
  const parsed = parseTimelineQuery(raw)
  const existing = parsed.chips.find((c) => c.key === key && c.value.toLowerCase() === value.toLowerCase())
  if (existing) {
    return removeQueryChip(raw, existing.raw)
  }
  const base = raw.trim()
  return base ? `${base} ${token}` : token
}

/** Remove one raw token from a query string without mangling surrounding tokens. */
export function removeQueryChip(raw: string, rawToken: string): string {
  const idx = raw.indexOf(rawToken)
  if (idx < 0) return raw
  const next = `${raw.slice(0, idx)} ${raw.slice(idx + rawToken.length)}`.replace(/\s+/g, " ").trim()
  return next
}

export const MIN_WINDOW_SPAN_MS = 60_000 // 1 minute minimum zoom depth

/**
 * Zoom a time window smoothly around an anchor timestamp `anchorTime` (or anchor fraction in [0,1]).
 * `factor < 1` zooms in (squeezes window narrower); `factor > 1` zooms out (widens window).
 * Always stays strictly inside `[bounds.start, bounds.end]` with `end - start >= minSpanMs`.
 */
export function zoomTimeWindow(
  win: TimeWindow,
  anchorTime: number,
  factor: number,
  bounds: TimeWindow,
  minSpanMs = MIN_WINDOW_SPAN_MS,
): TimeWindow {
  const maxSpan = Math.max(minSpanMs, bounds.end - bounds.start)
  const curSpan = Math.max(minSpanMs, win.end - win.start)
  const nextSpan = Math.max(minSpanMs, Math.min(maxSpan, curSpan * factor))
  const clampedAnchor = Math.max(win.start, Math.min(win.end, anchorTime))
  const frac = curSpan > 0 ? (clampedAnchor - win.start) / curSpan : 0.5

  let start = clampedAnchor - frac * nextSpan
  let end = start + nextSpan
  if (start < bounds.start) {
    start = bounds.start
    end = Math.min(bounds.end, start + nextSpan)
  }
  if (end > bounds.end) {
    end = bounds.end
    start = Math.max(bounds.start, end - nextSpan)
  }
  return { start: Math.round(start), end: Math.round(end) }
}

/**
 * Slide/pan a time window by `deltaMs` (positive = forward in time, negative = backward),
 * preserving window span and clamping cleanly to `[bounds.start, bounds.end]`.
 */
export function slideTimeWindow(win: TimeWindow, deltaMs: number, bounds: TimeWindow): TimeWindow {
  const span = Math.min(bounds.end - bounds.start, Math.max(MIN_WINDOW_SPAN_MS, win.end - win.start))
  let start = win.start + deltaMs
  let end = start + span
  if (start < bounds.start) {
    start = bounds.start
    end = start + span
  }
  if (end > bounds.end) {
    end = bounds.end
    start = Math.max(bounds.start, end - span)
  }
  return { start: Math.round(start), end: Math.round(end) }
}

export type TimelineWheelAction = "scroll" | "pan" | "zoom"

/**
 * Decide how a wheel gesture over the Timeline track behaves:
 * - In scroll mode, plain vertical wheel ALWAYS scrolls vertically (never hijacked).
 * - Pinch / Ctrl+wheel / Meta+wheel zooms time in both Fit and Scroll modes.
 * - Horizontal wheel / Shift+wheel pans time in both Fit and Scroll modes.
 * - In Fit mode (no vertical scrollbar), plain vertical wheel zooms time smoothly.
 */
export function classifyTimelineWheel(e: {
  fit: boolean
  deltaX: number
  deltaY: number
  shiftKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}): TimelineWheelAction {
  if (e.ctrlKey || e.metaKey) return "zoom"
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) return "pan"
  return e.fit ? "zoom" : "scroll"
}

export interface ActivityBin {
  start: number
  end: number
  turns: number
  edges: number
  workers: number
  total: number
}

const ALL_PRESET_SLICES: { label: string; ms: number }[] = [
  { label: "10m", ms: 10 * 60_000 },
  { label: "30m", ms: 30 * 60_000 },
  { label: "2h", ms: 2 * 3_600_000 },
  { label: "6h", ms: 6 * 3_600_000 },
  { label: "24h", ms: 24 * 3_600_000 },
  { label: "7d", ms: 7 * 86_400_000 },
]

/** Pick up to 3 useful trailing zoom presets that fit inside the current outer span. */
export function presetSlicesForSpan(totalSpanMs: number): { label: string; ms: number }[] {
  const fitting = ALL_PRESET_SLICES.filter((p) => p.ms < totalSpanMs * 0.9)
  return fitting.length <= 3 ? fitting : fitting.slice(-3)
}

/** Prefer the uncapped server SQLite histogram when present; fall back to client computation. */
export function selectActivityHistogram(data: SheafData | null | undefined, binCount = 72): ActivityBin[] {
  if (!data) return []
  if (Array.isArray(data.histogram) && data.histogram.length > 0) return data.histogram
  return computeActivityHistogram(data, binCount)
}

/**
 * Build a fixed-size activity histogram across `[data.since, data.now]` for the Time Brush minimap.
 * Fast single pass over turns, cross-branch edges, and worker starts.
 */
export function computeActivityHistogram(data: SheafData, binCount = 72): ActivityBin[] {
  const n = Math.max(12, Math.min(160, Math.floor(binCount)))
  const span = Math.max(1, data.now - data.since)
  const step = span / n
  const bins: ActivityBin[] = Array.from({ length: n }, (_, i) => ({
    start: data.since + i * step,
    end: data.since + (i + 1) * step,
    turns: 0,
    edges: 0,
    workers: 0,
    total: 0,
  }))
  const idxOf = (at: number) => Math.max(0, Math.min(n - 1, Math.floor(((at - data.since) / span) * n)))

  for (const node of data.nodes) {
    for (const t of node.turns) {
      if (t.at < data.since || t.at > data.now) continue
      const b = bins[idxOf(t.at)]
      b.turns += 1
      b.total += 1
    }
  }
  for (const e of data.edges) {
    if (e.at < data.since || e.at > data.now) continue
    const b = bins[idxOf(e.at)]
    b.edges += 1
    b.total += 2
  }
  for (const w of data.workers) {
    const at = Math.max(data.since, Math.min(data.now, w.started))
    const b = bins[idxOf(at)]
    b.workers += 1
    b.total += 2
  }
  return bins
}
