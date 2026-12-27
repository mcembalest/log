// Pure, single-source obligations-by-owner projection shared by the `todos` face and the `topos` Live Organigram.
// Zero React, zero DOM, zero network: runs identically under Vite and Node (reusing briefing.ts + Live PR projections
// from GET /api/todos with raw Todo.prs fallback so WS-only renders never flicker or duplicate PR logic).
import { groupTodos, isMine, lastSeen, simpleGroups } from "./briefing.ts"
import type { Live, PrLive } from "./holdup.ts"

export type ObligationTodoPr = {
  repo: string
  number: number
  head: string
  state: "open" | "draft" | "merged" | "closed"
  mergeSha?: string
  checks?: "pending" | "pass" | "fail" | "unknown"
  review?: { status: string; reviewer?: string; reviewedHead?: string; requestedAt?: number }
  mergeCriterion?: string
  holdReason?: string
  deadlineAt?: number
  deployGate?: { status: "pending" | "satisfied"; summary: string; ref?: string; updatedAt?: number }
  ownershipUnknown?: boolean
  updatedAt?: number
}

export type ObligationTodo = {
  id: string
  text: string
  status: "pending" | "active" | "done"
  parent?: string
  next?: string
  worker?: string
  gate?: string
  who?: "max" | "log"
  due?: string
  priority?: boolean
  someday?: boolean
  created?: number
  done?: number
  touched?: number
  spans?: [number, number | null][]
  gateAt?: number
  parked?: boolean
  pending?: { text: string; at: number }
  error?: unknown
  owner?: number | "main"
  waits?: string
  prs?: ObligationTodoPr[]
}

export type ObligationTone = "destructive" | "amber" | "brand" | "muted"
export type ObligationBucket = "today" | "wait" | "parked" | "log" | "someday"

export type ObligationPrHold = {
  todoId: string
  repo: string
  number: number
  head: string
  mergeSha?: string
  phase: string
  whoseMove: string
  actor?: string
  nextAction: string
  overdue: boolean
  deployGatePending: boolean
  ownershipUnknown: boolean
  held: boolean
  checksFail: boolean
  needsAttention: boolean
}

export type ObligationRow = {
  id: string
  text: string
  status: ObligationTodo["status"]
  parent?: string
  ownerId: number
  ownerRaw: number | "main"
  roomId: number
  bucket: ObligationBucket
  yourMove: boolean
  gated: boolean
  parked: boolean
  pendingTap: boolean
  overdue: boolean
  due?: string
  priority: boolean
  running: boolean
  failed: boolean
  waits?: string
  next?: string
  gate?: string
  prs: ObligationPrHold[]
  prHoldCount: number
  deployGateCount: number
  unknownOwnerPrCount: number
  overduePrCount: number
  tone: ObligationTone
  touchedAt: number
}

export type ObligationCounts = {
  openCount: number
  somedayCount: number
  yourMoveCount: number
  gateCount: number
  overdueCount: number
  runningCount: number
  failedCount: number
  prCount: number
  prHoldCount: number
  deployGateCount: number
  unknownOwnerPrCount: number
  overduePrCount: number
  tone: ObligationTone
}

export type OwnerObligations = ObligationCounts & {
  ownerId: number
  rows: ObligationRow[]
}

export type ObligationsProjection = {
  rows: ObligationRow[]
  byOwner: Record<number, OwnerObligations>
  byRoom: Record<number, OwnerObligations>
  totals: ObligationCounts
}

export type ProjectObligationsOptions = {
  now?: number
  rootId?: number
  /** Maps a thread/owner id to its containing top-level room/organ id (for Organigram room rollup). */
  roomOf?: (threadId: number) => number | undefined
  /** Include quiet someday rows in `rows` arrays (default false; always counted in `somedayCount`). */
  includeSomeday?: boolean
}

const DEFAULT_PR_OVERDUE_MS = 6 * 3_600_000
const TONE_RANK: Record<ObligationTone, number> = { muted: 0, brand: 1, amber: 2, destructive: 3 }
const BUCKET_RANK: Record<ObligationBucket, number> = { today: 0, wait: 1, log: 2, parked: 3, someday: 4 }

const maxTone = (a: ObligationTone, b: ObligationTone): ObligationTone => (TONE_RANK[b] > TONE_RANK[a] ? b : a)

const localDay = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

const shortSha = (sha?: string): string => {
  const s = String(sha ?? "").trim()
  return /^[0-9a-f]{7,40}$/i.test(s) ? s.slice(0, 7) : s
}

/** Canonical numeric owner thread id: `"main"` or absent maps to `rootId` (default 1). */
export const ownerIdOf = (owner: ObligationTodo["owner"] | string | undefined, rootId = 1): number => {
  if (owner === "main" || owner == null || owner === "") return rootId
  const n = Number(owner)
  return Number.isInteger(n) && n > 0 ? n : rootId
}

const isAttentionPhase = (phase: string, overdue: boolean, deployGatePending: boolean, ownershipUnknown: boolean): boolean =>
  overdue ||
  deployGatePending ||
  ownershipUnknown ||
  phase === "checks-fail" ||
  phase === "changes-requested" ||
  phase === "review-stale" ||
  phase === "ready-review" ||
  phase === "ready-merge" ||
  phase === "green-open" ||
  phase === "held"

const fromLivePr = (todoId: string, p: PrLive): ObligationPrHold => {
  const deployGatePending = p.deployGate?.status === "pending"
  const ownershipUnknown = Boolean(p.ownershipUnknown)
  const held = p.phase === "held" || Boolean(p.holdReason)
  const checksFail = p.phase === "checks-fail" || p.checks === "fail"
  const overdue = Boolean(p.overdue)
  return {
    todoId,
    repo: p.repo,
    number: p.number,
    head: p.head,
    ...(p.mergeSha ? { mergeSha: p.mergeSha } : {}),
    phase: p.phase,
    whoseMove: p.whoseMove,
    ...(p.actor ? { actor: p.actor } : {}),
    nextAction: p.nextAction,
    overdue,
    deployGatePending,
    ownershipUnknown,
    held,
    checksFail,
    needsAttention: isAttentionPhase(p.phase, overdue, deployGatePending, ownershipUnknown),
  }
}

const fromRawPr = (todoId: string, pr: ObligationTodoPr, now: number): ObligationPrHold | undefined => {
  const deployGatePending = pr.deployGate?.status === "pending"
  const active = pr.state === "open" || pr.state === "draft" || deployGatePending
  if (!active) return undefined
  const ownershipUnknown = Boolean(pr.ownershipUnknown)
  const headShort = shortSha(pr.head)
  const mergeShort = pr.mergeSha ? shortSha(pr.mergeSha) : undefined
  let phase = "open-pending"
  let whoseMove = "owner"
  let actor: string | undefined
  let nextAction = `open PR (${headShort})`

  if (ownershipUnknown) {
    phase = "unknown-owner"
    whoseMove = "unknown"
    nextAction = `unknown ownership (no Todo: trailer) — assign owner for ${pr.repo}#${pr.number} (${headShort})`
  } else if (pr.state === "merged" && deployGatePending) {
    phase = "merged:deploy-gate-pending"
    whoseMove = "owner"
    nextAction = `source merged (${mergeShort ?? headShort}); deploy gate open: ${pr.deployGate!.summary}`
  } else if (pr.state === "closed" && deployGatePending) {
    phase = "closed:deploy-gate-pending"
    whoseMove = "owner"
    nextAction = `PR closed without merge; deploy gate open: ${pr.deployGate!.summary}`
  } else if (pr.holdReason) {
    phase = "held"
    whoseMove = "held"
    nextAction = `held: ${pr.holdReason}${pr.checks === "fail" ? " (CI failing)" : ""}`
  } else if (pr.state === "draft") {
    phase = "draft"
    whoseMove = "owner"
    nextAction = `draft PR (${headShort}) — finish before review`
  } else if (pr.checks === "fail") {
    phase = "checks-fail"
    whoseMove = "owner"
    nextAction = `CI failing on ${headShort} — fix checks`
  } else if (pr.review?.status === "changes_requested") {
    phase = "changes-requested"
    whoseMove = "owner"
    actor = pr.review.reviewer
    nextAction = `changes requested${actor ? ` by ${actor}` : ""} on ${headShort}`
  } else if (pr.review?.status === "stale") {
    phase = "review-stale"
    whoseMove = pr.review.reviewer ? "reviewer" : "owner"
    actor = pr.review.reviewer
    nextAction = `${actor ? `${actor} re-review` : "re-review"} needed on ${headShort}`
  } else if (pr.review?.status === "approved" && pr.checks === "pass") {
    phase = "ready-merge"
    whoseMove = "owner"
    nextAction = `approved + CI pass on ${headShort} — merge ${pr.repo}#${pr.number}`
  } else if (pr.checks === "pass" && (pr.review?.status === "pending" || pr.review?.reviewer || pr.mergeCriterion)) {
    phase = "ready-review"
    whoseMove = pr.review?.reviewer?.toLowerCase() === "max" ? "max" : "reviewer"
    actor = pr.review?.reviewer
    nextAction = `CI pass on ${headShort} — waiting on ${actor ?? pr.mergeCriterion ?? "review"}`
  } else if (pr.checks === "pass") {
    phase = "green-open"
    whoseMove = "owner"
    nextAction = `CI pass on ${headShort} — request review or merge`
  } else if (pr.checks === "pending") {
    whoseMove = "ci"
    nextAction = `CI pending on ${headShort}`
  }

  const autoOverdue =
    phase === "ready-review" ||
    phase === "review-stale" ||
    phase === "ready-merge" ||
    phase === "green-open" ||
    phase === "changes-requested" ||
    phase === "checks-fail"
  const since = phase === "ready-review" || phase === "review-stale" ? (pr.review?.requestedAt ?? pr.updatedAt) : pr.updatedAt
  const overdueAt = pr.deadlineAt ?? (autoOverdue && since != null ? since + DEFAULT_PR_OVERDUE_MS : undefined)
  const overdue = overdueAt != null && now >= overdueAt
  const held = phase === "held" || Boolean(pr.holdReason)
  const checksFail = phase === "checks-fail" || pr.checks === "fail"
  return {
    todoId,
    repo: pr.repo,
    number: pr.number,
    head: pr.head,
    ...(pr.mergeSha ? { mergeSha: pr.mergeSha } : {}),
    phase,
    whoseMove,
    ...(actor ? { actor } : {}),
    nextAction,
    overdue,
    deployGatePending,
    ownershipUnknown,
    held,
    checksFail,
    needsAttention: isAttentionPhase(phase, overdue, deployGatePending, ownershipUnknown),
  }
}

/** Extracts active PR obligations for a todo, preferring server-projected `live.prs` with raw `todo.prs` fallback. */
export const extractPrHolds = (todo: ObligationTodo, live?: Live, now = Date.now()): ObligationPrHold[] => {
  if (live?.prs?.length) return live.prs.filter((p: PrLive) => p.active).map((p: PrLive) => fromLivePr(todo.id, p))
  if (!todo.prs?.length) return []
  return todo.prs.map((p: ObligationTodoPr) => fromRawPr(todo.id, p, now)).filter((x): x is ObligationPrHold => Boolean(x))
}

const rowTone = (row: {
  failed: boolean
  overdue: boolean
  yourMove: boolean
  running: boolean
  prs: ObligationPrHold[]
}): ObligationTone => {
  let tone: ObligationTone = "muted"
  if (row.running) tone = maxTone(tone, "brand")
  if (row.yourMove || row.overdue) tone = maxTone(tone, "amber")
  if (row.failed) tone = maxTone(tone, "destructive")
  for (const p of row.prs) {
    if (p.checksFail) tone = maxTone(tone, "destructive")
    else if (p.ownershipUnknown || p.overdue || p.deployGatePending || p.phase === "review-stale" || p.phase === "ready-review" || p.phase === "changes-requested") {
      tone = maxTone(tone, "amber")
    } else if (p.phase === "ready-merge") {
      tone = maxTone(tone, "brand")
    }
  }
  return tone
}

const compareRows = (a: ObligationRow, b: ObligationRow): number =>
  TONE_RANK[b.tone] - TONE_RANK[a.tone] ||
  Number(b.overdue) - Number(a.overdue) ||
  BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket] ||
  Number(b.priority) - Number(a.priority) ||
  Number(b.prHoldCount > 0) - Number(a.prHoldCount > 0) ||
  Number(b.running) - Number(a.running) ||
  b.touchedAt - a.touchedAt

const emptyCounts = (): ObligationCounts => ({
  openCount: 0,
  somedayCount: 0,
  yourMoveCount: 0,
  gateCount: 0,
  overdueCount: 0,
  runningCount: 0,
  failedCount: 0,
  prCount: 0,
  prHoldCount: 0,
  deployGateCount: 0,
  unknownOwnerPrCount: 0,
  overduePrCount: 0,
  tone: "muted",
})

const addToCounts = (acc: ObligationCounts, r: ObligationRow) => {
  if (r.bucket === "someday") {
    acc.somedayCount++
  } else {
    acc.openCount++
  }
  if (r.yourMove) acc.yourMoveCount++
  if (r.gated) acc.gateCount++
  if (r.overdue) acc.overdueCount++
  if (r.running) acc.runningCount++
  if (r.failed) acc.failedCount++
  acc.prCount += r.prs.length
  acc.prHoldCount += r.prHoldCount
  acc.deployGateCount += r.deployGateCount
  acc.unknownOwnerPrCount += r.unknownOwnerPrCount
  acc.overduePrCount += r.overduePrCount
  acc.tone = maxTone(acc.tone, r.tone)
}

/**
 * Pure obligation-by-owner projection for both the `todos` list and the `topos` Organigram overlay.
 * Reuses `briefing.ts` grouping rules and server-projected `Live.prs` (with raw `Todo.prs` fallback).
 */
export function projectObligations(
  todos: readonly ObligationTodo[],
  live: Record<string, Live> = {},
  opts: ProjectObligationsOptions = {},
): ObligationsProjection {
  const now = opts.now ?? Date.now()
  const rootId = opts.rootId ?? 1
  const includeSomeday = opts.includeSomeday ?? false
  const today = localDay(now)
  const list = [...todos]

  const g = groupTodos(list as never, now, live)
  const s = simpleGroups(g, list as never, now, live)
  const byId = new Map(list.map((t) => [t.id, t]))

  const bucketOf = new Map<string, ObligationBucket>()
  for (const t of s.today) bucketOf.set(t.id, "today")
  for (const t of s.wait) bucketOf.set(t.id, "wait")
  for (const t of s.parked) bucketOf.set(t.id, "parked")
  for (const t of s.log) bucketOf.set(t.id, "log")
  for (const t of s.someday) bucketOf.set(t.id, "someday")

  const allRows: ObligationRow[] = []
  for (const t of list) {
    if (t.status === "done") continue
    const l = live[t.id]
    const prs = extractPrHolds(t, l, now)
    const failed = Boolean(t.error) || l?.state === "failed"
    const running = Boolean(l?.live)
    const yourMove = isMine(t as never, live)
    const gated = Boolean(t.gate && !t.parked && !t.pending)
    const parked = Boolean(t.gate && t.parked && !t.pending)
    const pendingTap = Boolean(t.pending)
    const overdue = Boolean(t.due && t.due.slice(0, 10) < today)

    // Match simpleGroups child-folding: skip quiet children of open parents unless they carry an active
    // obligation of their own (yourMove, failed, running, overdue, or active PR).
    const foldedUnderOpenParent = Boolean(t.parent && byId.get(t.parent)?.status !== "done" && byId.has(t.parent))
    if (foldedUnderOpenParent && !yourMove && !failed && !running && !overdue && !prs.length) continue

    let bucket: ObligationBucket = bucketOf.get(t.id) ?? (yourMove ? "wait" : parked ? "parked" : t.someday && !t.priority ? "someday" : "log")
    // An active PR obligation or failure on a someday item surfaces it into Log's move rather than hiding it.
    if (bucket === "someday" && (prs.length > 0 || failed || running)) bucket = "log"

    const ownerId = ownerIdOf(t.owner, rootId)
    const ownerRaw: number | "main" = t.owner === "main" || t.owner == null ? "main" : ownerId
    const roomId = opts.roomOf?.(ownerId) ?? ownerId
    const prHoldCount = prs.filter((p) => p.needsAttention).length
    const deployGateCount = prs.filter((p) => p.deployGatePending).length
    const unknownOwnerPrCount = prs.filter((p) => p.ownershipUnknown).length
    const overduePrCount = prs.filter((p) => p.overdue).length
    const touchedAt = Math.max(lastSeen(t as never), l?.at ?? 0)
    const tone = rowTone({ failed, overdue, yourMove, running, prs })

    allRows.push({
      id: t.id,
      text: t.text,
      status: t.status,
      ...(t.parent ? { parent: t.parent } : {}),
      ownerId,
      ownerRaw,
      roomId,
      bucket,
      yourMove,
      gated,
      parked,
      pendingTap,
      overdue,
      ...(t.due ? { due: t.due } : {}),
      priority: Boolean(t.priority),
      running,
      failed,
      ...(t.waits ? { waits: t.waits } : {}),
      ...(t.next ? { next: t.next } : {}),
      ...(t.gate ? { gate: t.gate } : {}),
      prs,
      prHoldCount,
      deployGateCount,
      unknownOwnerPrCount,
      overduePrCount,
      tone,
      touchedAt,
    })
  }

  allRows.sort(compareRows)

  const byOwner: Record<number, OwnerObligations> = {}
  const byRoom: Record<number, OwnerObligations> = {}
  const totals = emptyCounts()

  const ensure = (map: Record<number, OwnerObligations>, id: number): OwnerObligations =>
    (map[id] ??= { ownerId: id, ...emptyCounts(), rows: [] })

  const visibleRows: ObligationRow[] = []
  for (const r of allRows) {
    addToCounts(totals, r)
    const o = ensure(byOwner, r.ownerId)
    addToCounts(o, r)
    const rm = ensure(byRoom, r.roomId)
    addToCounts(rm, r)
    if (includeSomeday || r.bucket !== "someday") {
      visibleRows.push(r)
      o.rows.push(r)
      rm.rows.push(r)
    }
  }

  return { rows: visibleRows, byOwner, byRoom, totals }
}
