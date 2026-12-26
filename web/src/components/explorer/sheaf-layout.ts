// Types, data hook, visual styling metadata, and pure layout geometry for the Topos Sheaf view.
import { useEffect, useState } from "react"

export type SheafState = "running" | "gated" | "blocked" | "idle" | "muted"
export type OmegaTruth = "incorporated" | "read" | "submitted" | "queued" | "unknown"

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
export type SheafData = {
  since: number
  now: number
  days: number
  root: number
  nodes: SheafNode[]
  workers: SheafWorker[]
  edges: SheafEdge[]
  counts: {
    states: Record<SheafState, number>
    truths: Record<OmegaTruth, number>
    activeWorkers: number
  }
}

export type FlatRow = {
  node: SheafNode
  depth: number
  hasChildren: boolean
  hiddenChildren: number
  y: number
  workers: Array<SheafWorker & { lane: number }>
}

export type BundledEdge = { edge: SheafEdge; fromRow: FlatRow; toRow: FlatRow; count: number }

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

const sheafCache = new Map<number, SheafData>()

export function useSheaf(days: number, nonce = 0) {
  const [data, setData] = useState<SheafData | undefined>(() => sheafCache.get(days))
  const [loading, setLoading] = useState(!sheafCache.has(days))
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    const cached = sheafCache.get(days)
    if (cached) setData(cached)
    setLoading(!cached)
    setFailed(false)
    fetch(`/api/explorer/sheaf?days=${days}${nonce ? "&fresh=1" : ""}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: SheafData) => {
        if (!alive) return
        sheafCache.set(days, d)
        setData(d)
        setLoading(false)
      })
      .catch(() => {
        if (!alive) return
        setLoading(false)
        if (!sheafCache.has(days)) setFailed(true)
      })
    return () => {
      alive = false
    }
  }, [days, nonce])

  return { data, loading, failed }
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

export function buildSheafLayout(opts: {
  data: SheafData
  byId: Map<number, SheafNode>
  query: string
  stateFilter: SheafState | null
  truthFilter: OmegaTruth | null
  showAll: boolean
  collapsed: Set<number>
  days: number
}) {
  const { data, byId, query, stateFilter, truthFilter, showAll, collapsed, days } = opts
  const q = query.trim().toLowerCase()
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

  const matched = new Set<number>([data.root])
  const edgeMatchIds = new Set<number>()
  if (truthFilter) {
    for (const e of data.edges) {
      if (e.truth === truthFilter) {
        edgeMatchIds.add(e.from)
        edgeMatchIds.add(e.to)
      }
    }
  }
  for (const n of data.nodes) {
    const textOk = !q || n.title.toLowerCase().includes(q) || (n.path?.toLowerCase().includes(q) ?? false)
    const stateOk = !stateFilter || n.state === stateFilter
    const truthOk = !truthFilter || edgeMatchIds.has(n.id)
    const activeOk = showAll || Boolean(q) || Boolean(stateFilter) || Boolean(truthFilter) || n.state !== "muted"
    if (textOk && stateOk && truthOk && activeOk) {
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
  for (const w of data.workers) {
    let list = workersByThread.get(w.thread)
    if (!list) workersByThread.set(w.thread, (list = []))
    list.push(w)
  }

  const assignLanes = (list: SheafWorker[]): Array<SheafWorker & { lane: number }> => {
    if (!list.length) return []
    const recent = list.slice(-6)
    const laneEnd: number[] = []
    const placed: Array<SheafWorker & { lane: number }> = []
    const pad = Math.max(60_000, (data.now - data.since) * 0.045)
    for (const w of recent) {
      const end = w.ended ?? data.now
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
  walk(data.root, 0)

  const TOP_PAD = 34
  const BASE_ROW_H = 33
  const SPUR_STEP = 12
  let curY = TOP_PAD
  for (const r of rows) {
    const maxLane = r.workers.reduce((m, w) => Math.max(m, w.lane + 1), 0)
    curY += maxLane > 0 ? maxLane * SPUR_STEP + 6 : 0
    r.y = curY + BASE_ROW_H / 2
    curY += BASE_ROW_H
  }
  const totalH = Math.max(240, curY + 24)

  const STEP_X = 22
  const NODE_X0 = 26
  const spineEnd = NODE_X0 + Math.min(maxDepth, 5) * STEP_X + 150
  const TRACK_X0 = Math.max(220, Math.min(278, spineEnd))
  const SVG_W = 920
  const TRACK_X1 = SVG_W - 24

  const spanMs = Math.max(1, data.now - data.since)
  const timeToX = (ts: number) => {
    const clamped = Math.max(data.since, Math.min(data.now, ts))
    return TRACK_X0 + 12 + ((clamped - data.since) / spanMs) * (TRACK_X1 - TRACK_X0 - 20)
  }

  const bundled = new Map<string, BundledEdge>()
  for (const e of data.edges) {
    if (truthFilter && e.truth !== truthFilter) continue
    const fromV = visibleAncestor.get(e.from)
    const toV = visibleAncestor.get(e.to)
    if (fromV == null || toV == null || fromV === toV) continue
    const fromRow = rowById.get(fromV)
    const toRow = rowById.get(toV)
    if (!fromRow || !toRow) continue
    const xBucket = Math.round(timeToX(e.at) / 22)
    const bKey = `${fromV}>${toV}:${e.truth}:${xBucket}`
    const prev = bundled.get(bKey)
    if (!prev) bundled.set(bKey, { edge: e, fromRow, toRow, count: 1 })
    else {
      prev.count++
      if (e.at >= prev.edge.at) prev.edge = e
    }
  }
  const visEdges = [...bundled.values()].sort((a, b) => a.edge.at - b.edge.at)

  const tickCount = days <= 1 ? 6 : days <= 7 ? 7 : 6
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => {
    const ts = data.since + (spanMs * i) / tickCount
    return { ts, x: timeToX(ts), label: i === tickCount ? "now" : fmtAxisTick(ts, days) }
  })

  return { rows, rowById, visEdges, totalH, STEP_X, NODE_X0, TRACK_X0, TRACK_X1, SVG_W, timeToX, ticks, SPUR_STEP }
}
