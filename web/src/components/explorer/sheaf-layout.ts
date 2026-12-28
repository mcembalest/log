// Types, data hook, visual styling metadata, and pure layout geometry for the Topos Sheaf view.
import { useEffect, useState } from "react"
import {
  parseTimelineQuery,
  type ActivityBin,
  type TimeBounds,
  type TimeWindow,
  type TimeWindowLod,
} from "@/components/explorer/sheaf-query"
import {
  buildFlexibleTimeMapper,
  classifyFlowKind,
  inferClientBrand,
  type BrandMarkName,
  type EdgeKind,
  type PrincipalBarLayout,
} from "@/components/explorer/visual-grammar"

export type SheafState = "running" | "gated" | "blocked" | "idle" | "muted"
export type OmegaTruth = "incorporated" | "read" | "submitted" | "queued" | "unknown"
export type SheafMode = "fit" | "scroll"

export type SheafTurn = { at: number; side: "in" | "out"; w: number }
export type SheafWorker = {
  id: string
  thread: number
  name: string
  cel?: string
  status: string
  started: number
  ended: number | null
  cost: number
}
export type SheafEdge = {
  id: string
  from: number
  to: number
  at: number
  kind: string
  truth: OmegaTruth
  applied?: string | null
  bbId?: number | null
  refsOk?: number
  refsBad?: number
  preview?: string
  /** Set only in room-scoped views when one endpoint lies outside the room subsite. */
  crossing?: "in" | "out"
}
export type SheafNode = {
  id: number
  title: string
  home: number | null
  room: boolean
  type?: string
  path?: string
  state: SheafState
  stateReason?: string
  turns: SheafTurn[]
  turnCount: number
  usd: number
  lastAt: number | null
  openTodos: number
  gates: number
  queuedMail: number
  runningWorkers: number
  waits: number
}
export type SheafClientKind = "web" | "mcp"
export type SheafClientStatus = "connected" | "scoped" | "historical"
export type SheafClientEdgeKind = "web" | "active" | "scoped" | "historical"
export type SheafClientEvidence = {
  thread: number
  count: number
  lastAt: number
  preview?: string
}
export type SheafClient = {
  id: string
  label: string
  kind: SheafClientKind
  status: SheafClientStatus
  readOnly: boolean
  threads: number[]
  send: number[]
  historicalThreads?: number[]
  evidence: SheafClientEvidence[]
  lastAt: number | null
  eventCount: number
}
/** Real mereotopological connection across rooms (explorer/sheaf.ts `overlaps`). */
export type MereoOverlap = {
  id: string
  kind: "memory" | "todo"
  label: string
  threads: number[]
  rooms: number[]
  weight: number
  lastAt: number | null
  rel?: "waits" | "parent"
  todo?: string
}
export type SheafAncestor = { id: number; title: string }
export type SheafScope =
  | { kind: "global" }
  | { kind: "room"; roomId: number; title: string; ancestors: SheafAncestor[]; nodeCount: number }
export type SheafTruncation = {
  edgesCut: boolean
  edgeLimit: number
  oldestEdgeAt: number | null
  workersCut: boolean
  workerLimit: number
  oldestWorkerAt: number | null
  overlapsCut: boolean
  overlapLimit: number
}
export type SheafBoundaryStub = {
  id: number
  title: string
  home: number | null
  room: boolean
  roomId: number
  roomTitle: string
  inCount: number
  outCount: number
  edgeIds: string[]
}
export type SheafData = {
  since: number
  now: number
  days: number
  root: number
  bounds?: TimeBounds
  lod?: TimeWindowLod
  histogram?: ActivityBin[]
  scope?: SheafScope
  truncation?: SheafTruncation
  nodes: SheafNode[]
  workers: SheafWorker[]
  edges: SheafEdge[]
  boundaryStubs?: SheafBoundaryStub[]
  clients?: SheafClient[]
  overlaps?: MereoOverlap[]
  counts: {
    states: Record<SheafState, number>
    truths: Record<OmegaTruth, number>
    activeWorkers: number
    clients?: number
  }
}

export type FlatRow = {
  node: SheafNode
  depth: number
  hasChildren: boolean
  hiddenChildren: number
  y: number
  rowH: number
  showLabel: boolean
  workers: Array<SheafWorker & { lane: number }>
}

export type SheafMetrics = {
  compact: boolean
  ultraDense: boolean
  rowH: number
  fontSize: number
  rootHalf: number
  roomHalf: number
  sheetW: number
  sheetH: number
  tickOffset: number
  tickStroke: number
  spurBaseOffset: number
  spurStep: number
  spurNodeR: number
  chevronSize: number
  arrowLen: number
  arrowHalfH: number
  haloPad: number
  topPad: number
  clientMaxChars: number
}

export type PlacedClientEdge = {
  targetRow: FlatRow
  targetId: number
  edgeKind: SheafClientEdgeKind
  canSend: boolean
  evidence?: SheafClientEvidence
}

export type PlacedClient = {
  client: SheafClient
  displayLabel: string
  brand?: BrandMarkName
  secondaryBrand?: BrandMarkName
  y: number
  edges: PlacedClientEdge[]
  hiddenTargets: number
}

export type BundledEdge = { edge: SheafEdge; flowKind: EdgeKind; fromRow: FlatRow; toRow: FlatRow; count: number }

export const STATE_META: Record<SheafState, { label: string; dot: string; badge: string }> = {
  running: { label: "running", dot: "bg-teal-600 dark:bg-teal-400", badge: "bg-teal-500/12 text-teal-700 dark:text-teal-300" },
  gated: { label: "gated", dot: "bg-amber-500", badge: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  blocked: { label: "blocked", dot: "bg-sky-500", badge: "bg-sky-500/12 text-sky-700 dark:text-sky-300" },
  idle: { label: "idle", dot: "bg-foreground/60", badge: "bg-muted text-foreground/80" },
  muted: { label: "muted", dot: "border border-muted-foreground/50 bg-transparent", badge: "bg-muted/60 text-muted-foreground" },
}

export const TRUTH_META: Record<
  OmegaTruth,
  { label: string; desc: string; stroke: string; dash?: string; filledHead?: boolean; capDot?: boolean; badge: string }
> = {
  incorporated: {
    label: "incorporated",
    desc: "read + verified downstream write",
    stroke: "var(--sheaf-inc)",
    filledHead: true,
    badge: "bg-orange-500/15 text-orange-800 dark:text-orange-300",
  },
  read: {
    label: "read",
    desc: "answered, no verified write yet",
    stroke: "var(--sheaf-read)",
    filledHead: false,
    badge: "bg-slate-500/12 text-slate-700 dark:text-slate-300",
  },
  submitted: {
    label: "submitted",
    desc: "delivered to thread, awaiting reply",
    stroke: "var(--sheaf-sub)",
    dash: "5 3",
    filledHead: false,
    badge: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
  },
  queued: {
    label: "queued",
    desc: "waiting in mailbox / plugged",
    stroke: "var(--sheaf-que)",
    dash: "2 3",
    capDot: true,
    badge: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  },
  unknown: {
    label: "unknown",
    desc: "unverified transition",
    stroke: "var(--sheaf-unk)",
    dash: "1.5 3.5",
    capDot: true,
    badge: "bg-muted text-muted-foreground",
  },
}

const sheafCache = new Map<string, SheafData>()
const boundsCache = new Map<string, TimeBounds>()

export function useExplorerBounds(nonce = 0, roomId?: number | null, enabled = true) {
  const key = roomId != null ? String(roomId) : "global"
  const [bounds, setBounds] = useState<TimeBounds | undefined>(() => boundsCache.get(key))
  const [loading, setLoading] = useState(() => enabled && !boundsCache.has(key))
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const cached = boundsCache.get(key)
    if (cached) setBounds(cached)
    if (!enabled || (cached && !nonce)) {
      setLoading(false)
      setFailed(false)
      return
    }
    let alive = true
    setLoading(!cached)
    setFailed(false)
    const params = new URLSearchParams({ days: "7", buckets: "1" })
    if (roomId != null) params.set("room", String(roomId))
    if (nonce) params.set("fresh", "1")
    fetch(`/api/explorer/window?${params.toString()}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ bounds?: TimeBounds }>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        if (!alive) return
        if (d.bounds && d.bounds.maxAt > d.bounds.minAt) {
          boundsCache.set(key, d.bounds)
          setBounds(d.bounds)
        }
        setLoading(false)
      })
      .catch(() => {
        if (!alive) return
        setLoading(false)
        if (!boundsCache.has(key)) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [enabled, key, nonce, roomId])

  return { bounds, loading, failed }
}

export function formatCutoffTime(ms: number | null | undefined, now = Date.now()): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null
  const d = new Date(ms)
  const sameDay = new Date(now).toDateString() === d.toDateString()
  if (sameDay) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
}

export function formatTruncationNotice(truncation: SheafTruncation | undefined, now = Date.now()): string | null {
  if (!truncation) return null
  if (truncation.edgesCut) {
    const t = formatCutoffTime(truncation.oldestEdgeAt, now)
    return t ? `Edges cut off at ${t}` : `Edges capped at ${truncation.edgeLimit}`
  }
  if (truncation.workersCut) {
    const t = formatCutoffTime(truncation.oldestWorkerAt, now)
    return t ? `Workers cut off at ${t}` : `Workers capped at ${truncation.workerLimit}`
  }
  return null
}

export function useSheaf(
  days: number,
  nonce = 0,
  roomId?: number | null,
  range?: TimeWindow | null,
  enabled = true,
  keepPrevious = false,
) {
  const rangePart =
    range && range.end > range.start
      ? `w${Math.round(range.start / 15_000)}-${Math.round(range.end / 15_000)}`
      : `d${days}`
  const roomKey = roomId != null ? String(roomId) : "global"
  const scopeKey = `${rangePart}:${roomKey}`
  const [data, setData] = useState<SheafData | undefined>(() => (enabled ? sheafCache.get(scopeKey) : undefined))
  const [loading, setLoading] = useState(() => enabled && !sheafCache.has(scopeKey))
  const [failed, setFailed] = useState(false)
  const [notFound, setNotFound] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setLoading(false)
      setFailed(false)
      setNotFound(false)
      return
    }
    let alive = true
    const cached = sheafCache.get(scopeKey)
    if (cached) setData(cached)
    else if (!keepPrevious) setData(undefined)
    setLoading(!cached)
    setFailed(false)
    setNotFound(false)
    const params = new URLSearchParams()
    if (roomId != null) params.set("room", String(roomId))
    if (range && range.end > range.start) {
      params.set("since", String(Math.round(range.start)))
      params.set("until", String(Math.round(range.end)))
    } else {
      params.set("days", String(days))
    }
    if (nonce) params.set("fresh", "1")
    fetch(`/api/explorer/sheaf?${params.toString()}`)
      .then(async (r) => {
        if (r.status === 404) {
          const err = new Error("unknown_room") as Error & { status?: number }
          err.status = 404
          throw err
        }
        if (!r.ok) throw new Error(String(r.status))
        return (await r.json()) as SheafData
      })
      .then((d: SheafData) => {
        if (!alive) return
        sheafCache.set(scopeKey, d)
        if (d.bounds && d.bounds.maxAt > d.bounds.minAt) boundsCache.set(roomKey, d.bounds)
        setData(d)
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (!alive) return
        setLoading(false)
        const status = (err as { status?: number } | null)?.status
        if (status === 404) {
          setNotFound(true)
          setData(undefined)
          return
        }
        if (!sheafCache.has(scopeKey)) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [days, enabled, nonce, roomId, roomKey, range?.start, range?.end, scopeKey])

  return { data, loading, failed, notFound }
}

export const fmtDur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  return m < 60 ? `${m}m` : `${(m / 60).toFixed(1)}h`
}

const fmtAxisTick = (ts: number, days: number) => {
  const d = new Date(ts)
  if (days <= 1) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return d.toLocaleDateString([], { month: "short", day: "numeric" })
}

export const trunc = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

const clamp = (lo: number, v: number, hi: number) => Math.max(lo, Math.min(hi, v))

export function buildSheafLayout(opts: {
  data: SheafData
  byId: Map<number, SheafNode>
  query: string
  stateFilter: SheafState | null
  truthFilter: OmegaTruth | null
  showAll: boolean
  collapsed: Set<number>
  days: number
  mode?: SheafMode
  viewport?: { w: number; h: number }
  /** Active brushed/zoomed time slice inside `[data.since, data.now]`. */
  timeWindow?: TimeWindow | null
  /** Continuous squeeze factor: 0 = uniform linear clock time, 1 = full flexible density time. */
  warp?: number
  /** When false (default), hide historical no-grant clients (e.g. renamed aliases) from the Timeline rail. */
  includeHistorical?: boolean
}) {
  const { data, byId, query, stateFilter, truthFilter, showAll, collapsed, days } = opts
  const includeHistorical = opts.includeHistorical ?? false
  const warp = opts.warp ?? 1
  const winStart = opts.timeWindow ? Math.max(data.since, Math.min(data.now - 1000, opts.timeWindow.start)) : data.since
  const winEnd = opts.timeWindow ? Math.min(data.now, Math.max(winStart + 1000, opts.timeWindow.end)) : data.now
  const isSliced = winStart > data.since + 5_000 || winEnd < data.now - 5_000
  const mode: SheafMode = opts.mode ?? "fit"
  const fit = mode === "fit"
  const vpW = Math.max(320, Math.floor(opts.viewport?.w ?? 1120))
  const vpH = Math.max(220, Math.floor(opts.viewport?.h ?? 620))
  const parsedQuery = parseTimelineQuery(query)
  const hasStructuredOrText =
    parsedQuery.terms.length > 0 ||
    parsedQuery.rooms.length > 0 ||
    parsedQuery.apps.length > 0 ||
    parsedQuery.kinds.length > 0 ||
    parsedQuery.states.length > 0 ||
    parsedQuery.truths.length > 0 ||
    parsedQuery.has.length > 0
  const q = parsedQuery.terms.join(" ")
  const childrenOf = new Map<number, SheafNode[]>()
  for (const n of data.nodes) {
    if (n.home == null) continue
    let list = childrenOf.get(n.home)
    if (!list) childrenOf.set(n.home, (list = []))
    list.push(n)
  }

  const stateWeight: Record<SheafState, number> = { running: 5, gated: 4, blocked: 3, idle: 2, muted: 0 }
  for (const list of childrenOf.values()) {
    list.sort(
      (a, b) =>
        Number(b.room) - Number(a.room) ||
        stateWeight[b.state] - stateWeight[a.state] ||
        b.turnCount - a.turnCount ||
        (b.lastAt ?? 0) - (a.lastAt ?? 0) ||
        a.title.localeCompare(b.title),
    )
  }

  const layoutRoot = data.scope?.kind === "room" ? data.scope.roomId : data.root
  const matched = new Set<number>([layoutRoot])

  // Filter edges & workers to the active time slice + structured query filters
  const effectiveTruths = new Set<OmegaTruth>(parsedQuery.truths)
  if (truthFilter) effectiveTruths.add(truthFilter)
  const effectiveStates = new Set<SheafState>(parsedQuery.states)
  if (stateFilter) effectiveStates.add(stateFilter)
  const effectiveKinds = new Set<EdgeKind>(parsedQuery.kinds)

  const windowEdges = data.edges.filter((e) => {
    if (e.at < winStart || e.at > winEnd) return false
    if (effectiveTruths.size > 0 && !effectiveTruths.has(e.truth)) return false
    if (effectiveKinds.size > 0 && !effectiveKinds.has(classifyFlowKind(e.kind))) return false
    return true
  })

  const windowWorkers = data.workers.filter((w) => w.started <= winEnd && (w.ended == null || w.ended >= winStart))

  const edgeMatchIds = new Set<number>()
  const edgeTextMatchIds = new Set<number>()
  for (const e of windowEdges) {
    edgeMatchIds.add(e.from)
    edgeMatchIds.add(e.to)
    if (parsedQuery.terms.length > 0 && e.preview) {
      const low = e.preview.toLowerCase()
      if (parsedQuery.terms.every((t) => low.includes(t))) {
        edgeTextMatchIds.add(e.from)
        edgeTextMatchIds.add(e.to)
      }
    }
  }

  const workerThreadIds = new Set<number>()
  const workerTextMatchIds = new Set<number>()
  for (const w of windowWorkers) {
    workerThreadIds.add(w.thread)
    if (parsedQuery.terms.length > 0) {
      const low = w.name.toLowerCase()
      if (parsedQuery.terms.every((t) => low.includes(t))) workerTextMatchIds.add(w.thread)
    }
  }

  const clientMatchThreadIds = new Set<number>()
  const appFilterActive = parsedQuery.apps.length > 0
  const appMatchThreadIds = new Set<number>()
  if (data.clients?.length) {
    for (const c of data.clients) {
      if (!includeHistorical && c.status === "historical") continue
      const inf = inferClientBrand(c.id, c.label, c.kind)
      const hay = `${c.id} ${c.label} ${inf.productName} ${inf.brand ?? ""}`.toLowerCase()
      if (q && parsedQuery.terms.every((t) => hay.includes(t))) {
        for (const tid of c.threads) clientMatchThreadIds.add(tid)
      }
      if (appFilterActive && parsedQuery.apps.some((a) => hay.includes(a))) {
        for (const tid of c.threads) appMatchThreadIds.add(tid)
      }
    }
  }

  const ancestorTitlesOf = (n: SheafNode): string => {
    const parts: string[] = []
    let cur: SheafNode | undefined = n
    let hops = 0
    while (cur && hops < 10) {
      if (cur.room) parts.push(cur.title.toLowerCase())
      cur = cur.home != null ? byId.get(cur.home) : undefined
      hops++
    }
    return parts.join(" ")
  }

  const edgeFilterActive = effectiveTruths.size > 0 || effectiveKinds.size > 0 || parsedQuery.has.includes("edges")

  for (const n of data.nodes) {
    const textHay = `${n.title} ${n.path ?? ""}`.toLowerCase()
    const textOk =
      parsedQuery.terms.length === 0 ||
      parsedQuery.terms.every((t) => textHay.includes(t)) ||
      clientMatchThreadIds.has(n.id) ||
      edgeTextMatchIds.has(n.id) ||
      workerTextMatchIds.has(n.id)
    const roomOk =
      parsedQuery.rooms.length === 0 ||
      parsedQuery.rooms.some((r) => ancestorTitlesOf(n).includes(r))
    const appOk = !appFilterActive || appMatchThreadIds.has(n.id)
    const stateOk = effectiveStates.size === 0 || effectiveStates.has(n.state)
    const edgeOk = !edgeFilterActive || edgeMatchIds.has(n.id)
    const hasWorkersOk = !parsedQuery.has.includes("workers") || workerThreadIds.has(n.id)
    const hasTodosOk = !parsedQuery.has.includes("todos") || n.openTodos > 0
    const hasGatesOk = !parsedQuery.has.includes("gates") || n.gates > 0
    const hasWindowActivity =
      !isSliced ||
      n.turns.some((t) => t.at >= winStart && t.at <= winEnd) ||
      edgeMatchIds.has(n.id) ||
      workerThreadIds.has(n.id)
    const activeOk =
      showAll ||
      hasStructuredOrText ||
      effectiveStates.size > 0 ||
      edgeFilterActive ||
      (n.state !== "muted" && hasWindowActivity)
    if (textOk && roomOk && appOk && stateOk && edgeOk && hasWorkersOk && hasTodosOk && hasGatesOk && activeOk) {
      let cur: SheafNode | undefined = n
      let hops = 0
      while (cur && hops < 16) {
        matched.add(cur.id)
        cur = cur.home != null ? byId.get(cur.home) : undefined
        hops++
      }
    }
  }

  const workersByThread = new Map<number, SheafWorker[]>()
  for (const w of windowWorkers) {
    let list = workersByThread.get(w.thread)
    if (!list) workersByThread.set(w.thread, (list = []))
    list.push(w)
  }

  const assignLanes = (list: SheafWorker[]): Array<SheafWorker & { lane: number }> => {
    if (!list.length) return []
    const recent = list.slice(-6)
    const laneEnd: number[] = []
    const placed: Array<SheafWorker & { lane: number }> = []
    const pad = Math.max(60_000, (winEnd - winStart) * 0.045)
    for (const w of recent) {
      const end = Math.min(winEnd, w.ended ?? winEnd)
      let lane = laneEnd.findIndex((t) => t + pad <= w.started)
      if (lane === -1) lane = Math.min(2, laneEnd.length)
      laneEnd[lane] = Math.max(laneEnd[lane] ?? 0, end)
      placed.push({ ...w, lane })
    }
    return placed
  }

  const countDescendants = (id: number): number => {
    const kids = (childrenOf.get(id) ?? []).filter((c) => matched.has(c.id))
    let total = kids.length
    for (const k of kids) total += countDescendants(k.id)
    return total
  }

  const rows: FlatRow[] = []
  const rowById = new Map<number, FlatRow>()
  const visibleAncestor = new Map<number, number>()
  let maxDepth = 0

  const walk = (id: number, depth: number) => {
    const node = byId.get(id)
    if (!node || !matched.has(id)) return
    maxDepth = Math.max(maxDepth, depth)
    const kids = (childrenOf.get(id) ?? []).filter((c) => matched.has(c.id))
    const isCollapsed = collapsed.has(id) && kids.length > 0
    const row: FlatRow = {
      node,
      depth,
      hasChildren: kids.length > 0,
      hiddenChildren: isCollapsed ? countDescendants(id) : 0,
      y: 0,
      rowH: 30,
      showLabel: true,
      workers: assignLanes(workersByThread.get(id) ?? []),
    }
    rows.push(row)
    rowById.set(id, row)
    visibleAncestor.set(id, id)

    if (isCollapsed) {
      const mapHidden = (pid: number) => {
        for (const c of childrenOf.get(pid) ?? []) {
          visibleAncestor.set(c.id, id)
          mapHidden(c.id)
        }
      }
      mapHidden(id)
      return
    }
    for (const c of kids) walk(c.id, depth + 1)
  }
  walk(layoutRoot, 0)

  const isMobile = vpW < 640
  const TOP_PAD = fit ? 25 : isMobile ? 16 : 30
  const BOTTOM_PAD = fit ? 8 : isMobile ? 14 : 20
  let baseRowH = isMobile ? 25 : 30
  let SPUR_STEP = isMobile ? 9 : 11
  let curY = TOP_PAD

  if (fit) {
    const usableH = Math.max(120, vpH - TOP_PAD - BOTTOM_PAD)
    const n = rows.length
    const spurWeight = n <= 24 ? 0.26 : n <= 60 ? 0.14 : 0.05
    const rowLanes = rows.map((r) => Math.min(3, r.workers.reduce((m, w) => Math.max(m, w.lane + 1), 0)))
    const totalWeight = rowLanes.reduce((s, lanes) => s + 1 + lanes * spurWeight, 0)
    baseRowH = Math.min(30, usableH / Math.max(1, totalWeight))
    SPUR_STEP = clamp(2.1, baseRowH * 0.23, 10)
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      const lanes = rowLanes[i]
      const spurSpace = lanes > 0 ? lanes * spurWeight * baseRowH : 0
      r.rowH = baseRowH + spurSpace
      r.y = curY + spurSpace + baseRowH * 0.54
      curY += r.rowH
    }
  } else {
    for (const r of rows) {
      const maxLane = r.workers.reduce((m, w) => Math.max(m, w.lane + 1), 0)
      const spurSpace = maxLane > 0 ? maxLane * SPUR_STEP + 6 : 0
      r.rowH = baseRowH + spurSpace
      curY += spurSpace
      r.y = curY + baseRowH / 2
      curY += baseRowH
    }
  }

  const compact = fit && baseRowH < 20
  const ultraDense = fit && baseRowH < 10.5
  const fontSize = ultraDense ? 9.5 : clamp(9, baseRowH * 0.72, 11)

  // In ultra-dense fit mode (e.g. 80–180 rows in one frame), draw priority labels without vertical collision.
  // Any unlabeled row still surfaces a crisp floating label on hover or click.
  if (ultraDense && rows.length > 0) {
    for (const r of rows) r.showLabel = false
    const minGap = fontSize + 2
    const priority = (r: FlatRow) => {
      if (r.node.id === data.root) return 1000
      if (r.node.state === "running") return 800 + r.node.turnCount
      if (r.node.state === "gated") return 750
      if (r.node.room && r.depth === 1) return 600 + r.node.turnCount
      if (r.node.room && r.depth === 2) return 400 + r.node.turnCount
      if (r.node.turnCount > 0) return 200 + Math.min(150, r.node.turnCount)
      return Math.max(0, 60 - r.depth * 10)
    }
    const order = rows.map((_, i) => i).sort((a, b) => priority(rows[b]) - priority(rows[a]))
    const takenY: number[] = []
    for (const idx of order) {
      const y = rows[idx].y
      if (takenY.every((ty) => Math.abs(ty - y) >= minGap)) {
        rows[idx].showLabel = true
        takenY.push(y)
      }
    }
  }

  const metrics: SheafMetrics = {
    compact,
    ultraDense,
    rowH: baseRowH,
    fontSize,
    rootHalf: clamp(3.4, baseRowH * 0.28, 8.5),
    roomHalf: clamp(2.2, baseRowH * 0.22, 6.2),
    sheetW: clamp(4.2, baseRowH * 0.36, 10.5),
    sheetH: clamp(5.2, baseRowH * 0.44, 13.5),
    tickOffset: clamp(1.3, baseRowH * 0.19, 5.2),
    tickStroke: clamp(1.1, baseRowH * 0.16, 3.2),
    spurBaseOffset: clamp(3.0, baseRowH * 0.29, 11),
    spurStep: SPUR_STEP,
    spurNodeR: clamp(1.6, baseRowH * 0.15, 3.5),
    chevronSize: clamp(7.5, baseRowH * 0.64, 12),
    arrowLen: compact ? 3.5 : 4.5,
    arrowHalfH: compact ? 2.6 : 3.5,
    haloPad: compact ? 1.8 : 3.8,
    topPad: TOP_PAD,
    clientMaxChars: vpW < 640 ? 9 : 14,
  }

  // Place boundary clients on the outer left rail when present; hide retired/no-grant historical clients by default.
  const rawClients = (data.clients ?? []).filter((c) => {
    if (!includeHistorical && c.status === "historical") return false
    const inf = inferClientBrand(c.id, c.label, c.kind)
    const hay = `${c.id} ${c.label} ${inf.productName} ${inf.brand ?? ""}`.toLowerCase()
    if (appFilterActive && !parsedQuery.apps.some((a) => hay.includes(a))) return false
    if (!q) return true
    if (parsedQuery.terms.every((t) => hay.includes(t))) return true
    return [...c.threads, ...(c.historicalThreads ?? [])].some((tid) => {
      const anc = visibleAncestor.get(tid)
      return anc != null && rowById.has(anc)
    })
  })
  const hasClients = rawClients.length > 0
  const narrow = isMobile
  const SVG_W = narrow ? Math.max(360, Math.round(vpW)) : fit ? Math.max(360, vpW) : Math.max(hasClients ? 1040 : 920, vpW - 16)
  const CLIENT_X = narrow ? 16 : 104
  const BOUNDARY_X = narrow ? 30 : 122
  const STEP_X = narrow ? 8 : SVG_W >= 1000 ? 18 : 15
  const NODE_X0 = hasClients ? (narrow ? 42 : 144) : narrow ? 14 : 24
  const spineRoom = narrow
    ? hasClients
      ? 104
      : 124
    : clamp(190, Math.round(SVG_W * 0.21), 270)
  const spineEnd = NODE_X0 + Math.min(maxDepth, 5) * STEP_X + (narrow ? 68 : 142)
  const TRACK_X0 = narrow
    ? Math.min(Math.round(SVG_W * 0.46), Math.max(NODE_X0 + spineRoom, spineEnd))
    : Math.min(Math.round(SVG_W * 0.42), Math.max(NODE_X0 + spineRoom, spineEnd))
  const TRACK_X1 = SVG_W - (narrow ? 8 : 18)

  const rootRow = rowById.get(data.root)
  const statusRank: Record<SheafClientStatus, number> = { connected: 0, scoped: 1, historical: 2 }
  const edgeKindRank: Record<SheafClientEdgeKind, number> = { web: 3, active: 2, scoped: 1, historical: 0 }
  const preClients = rawClients.map((client) => {
    const evByThread = new Map(client.evidence.map((e) => [e.thread, e]))
    const readSet = new Set(client.threads)
    const sendSet = new Set(client.send.filter((tid) => readSet.has(tid)))
    const historicalIds = client.historicalThreads ?? client.evidence.map((e) => e.thread).filter((tid) => !readSet.has(tid))
    const edgeByRow = new Map<number, PlacedClientEdge>()
    let hiddenTargets = 0

    const addTarget = (tid: number, isCurrentGrant: boolean) => {
      const anc = visibleAncestor.get(tid)
      const row = anc != null ? rowById.get(anc) : undefined
      if (!row) {
        if (isCurrentGrant) hiddenTargets++
        return
      }
      const ev = evByThread.get(tid)
      const canSend = isCurrentGrant && (client.kind === "web" || sendSet.has(tid))
      const edgeKind: SheafClientEdgeKind =
        client.kind === "web"
          ? "web"
          : !isCurrentGrant
            ? "historical"
            : ev
              ? "active"
              : "scoped"
      const prev = edgeByRow.get(row.node.id)
      if (!prev) {
        edgeByRow.set(row.node.id, { targetRow: row, targetId: tid, edgeKind, canSend, ...(ev ? { evidence: ev } : {}) })
      } else {
        if (edgeKindRank[edgeKind] > edgeKindRank[prev.edgeKind]) prev.edgeKind = edgeKind
        if (canSend) prev.canSend = true
        if (ev && (!prev.evidence || ev.lastAt > prev.evidence.lastAt)) prev.evidence = ev
      }
    }

    for (const tid of client.threads) addTarget(tid, true)
    for (const tid of historicalIds) {
      if (!readSet.has(tid)) addTarget(tid, false)
    }

    const edges = [...edgeByRow.values()].sort((a, b) => a.targetRow.y - b.targetRow.y)
    // Anchor broad-scope clients (Log web, all-threads MCP) near the top of the spine instead of averaging 50+ rows off-screen.
    const observedEdges = edges.filter((e) => Boolean(e.evidence && e.evidence.count > 0))
    const idealY =
      edges.length > 8
        ? (rootRow?.y ?? TOP_PAD + 20)
        : observedEdges.length > 0
          ? observedEdges.reduce((s, e) => s + e.targetRow.y, 0) / observedEdges.length
          : edges.length
            ? edges.reduce((s, e) => s + e.targetRow.y, 0) / edges.length
            : (rootRow?.y ?? TOP_PAD + 20)
    return { client, edges, hiddenTargets, idealY }
  })
  preClients.sort(
    (a, b) =>
      (a.client.kind === "web" ? -1 : b.client.kind === "web" ? 1 : 0) ||
      statusRank[a.client.status] - statusRank[b.client.status] ||
      a.idealY - b.idealY ||
      a.client.label.localeCompare(b.client.label),
  )

  const targetTotalH = fit ? vpH : Math.max(240, curY + BOTTOM_PAD)
  const availClientH = Math.max(40, targetTotalH - TOP_PAD - BOTTOM_PAD - 16)
  const MIN_CLIENT_GAP = fit
    ? Math.min(34, Math.max(14, availClientH / Math.max(1, preClients.length)))
    : 36
  const clientYs: number[] = []
  let nextClientY = TOP_PAD + 10
  for (const pc of preClients) {
    const y = Math.max(nextClientY, pc.idealY)
    clientYs.push(y)
    nextClientY = y + MIN_CLIENT_GAP
  }
  if (fit && clientYs.length > 0) {
    const maxClientY = targetTotalH - BOTTOM_PAD - 8
    if (clientYs[clientYs.length - 1] > maxClientY) {
      clientYs[clientYs.length - 1] = maxClientY
      for (let i = clientYs.length - 2; i >= 0; i--) {
        clientYs[i] = Math.min(clientYs[i], clientYs[i + 1] - MIN_CLIENT_GAP)
      }
      if (clientYs[0] < TOP_PAD + 8) {
        const shift = TOP_PAD + 8 - clientYs[0]
        for (let i = 0; i < clientYs.length; i++) clientYs[i] += shift
      }
    }
  }
  const placedClients: PlacedClient[] = preClients.map((pc, i) => {
    const inferred = inferClientBrand(pc.client.id, pc.client.label, pc.client.kind)
    return {
      client: pc.client,
      displayLabel: narrow ? inferred.tightName : inferred.productName,
      brand: inferred.brand ?? undefined,
      secondaryBrand: inferred.secondaryBrand,
      y: clientYs[i],
      edges: pc.edges,
      hiddenTargets: pc.hiddenTargets,
    }
  })
  const clientBottom = placedClients.length ? placedClients[placedClients.length - 1].y + 24 : 0
  const totalH = fit ? targetTotalH : Math.max(targetTotalH, clientBottom)

  // Flexible monotone time axis with continuous Linear (warp=0) <-> Flex (warp=1) squeeze over [winStart, winEnd].
  const allTimes: number[] = [winStart, winEnd]
  let undatedCount = 0
  for (const r of rows) {
    if (r.node.lastAt == null && r.node.turns.length === 0) undatedCount++
    for (const t of r.node.turns) {
      if (t.at >= winStart && t.at <= winEnd) allTimes.push(t.at)
    }
    for (const w of r.workers) {
      if (w.started >= winStart && w.started <= winEnd) allTimes.push(w.started)
      if (w.ended != null && w.ended >= winStart && w.ended <= winEnd) allTimes.push(w.ended)
    }
  }
  for (const e of windowEdges) allTimes.push(e.at)

  const trackStart = TRACK_X0 + (narrow ? 8 : 12)
  const trackEnd = Math.max(trackStart + 40, TRACK_X1 - (narrow ? 4 : 8))
  const trackW = TRACK_X1 - TRACK_X0
  const maxTicks = trackW < 170 ? 2 : trackW < 340 ? 3 : 5
  const timeMapper = buildFlexibleTimeMapper(allTimes, trackStart, trackEnd, maxTicks, warp)
  const timeToX = (ts: number) => timeMapper.toPos(Math.max(winStart, Math.min(winEnd, ts)))
  const xToTime = (x: number) => timeMapper.toTime(Math.max(trackStart, Math.min(trackEnd, x)))

  const bundled = new Map<string, BundledEdge>()
  for (const e of windowEdges) {
    const fromV = visibleAncestor.get(e.from)
    const toV = visibleAncestor.get(e.to)
    if (fromV == null || toV == null || fromV === toV) continue
    const fromRow = rowById.get(fromV)
    const toRow = rowById.get(toV)
    if (!fromRow || !toRow) continue
    const flowKind = classifyFlowKind(e.kind)
    const xBucket = Math.round(timeToX(e.at) / 22)
    const bKey = `${fromV}>${toV}:${flowKind}:${e.truth}:${xBucket}`
    const prev = bundled.get(bKey)
    if (!prev) bundled.set(bKey, { edge: e, flowKind, fromRow, toRow, count: 1 })
    else {
      prev.count++
      if (e.at >= prev.edge.at) prev.edge = e
    }
  }
  const visEdges = [...bundled.values()].sort((a, b) => a.edge.at - b.edge.at)

  const winDays = (winEnd - winStart) / 86_400_000
  const ticks = timeMapper.ticks.map((tk, i) => ({
    ts: tk.at,
    x: tk.pos,
    label: i === timeMapper.ticks.length - 1 && Math.abs(tk.at - data.now) < 60_000 ? "now" : fmtAxisTick(tk.at, winDays <= 1.2 ? 1 : days),
    elapsed: tk.elapsed,
  }))

  // Single-human Log omits invented multi-principal rails (e389587); opt-in only when >1 human principals exist.
  const principals: PrincipalBarLayout[] = []

  return {
    rows,
    rowById,
    visEdges,
    placedClients,
    principals,
    undatedCount,
    hasClients,
    CLIENT_X,
    BOUNDARY_X,
    totalH,
    STEP_X,
    NODE_X0,
    TRACK_X0,
    TRACK_X1,
    SVG_W,
    winStart,
    winEnd,
    isSliced,
    parsedQuery,
    timeToX,
    xToTime,
    ticks,
    SPUR_STEP,
    metrics,
    mode,
  }
}
