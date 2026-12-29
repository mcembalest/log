// Fractal Kanban Inner Boundary data contract, normalization, local fallback projection,
// and direct-manipulation mutation client for #todos (Slice 1: System Boundary, Slice 2: Room Zoom).
// Aligned 1:1 with todos/boundary.ts (GlobalBoundarySnapshot, RoomBoundarySnapshot, BoundaryAction).
import { compactDur } from "./holdup.ts"
import {
  inferScope,
  normalizeBoundaryGoal,
  normalizeBoundaryLinks,
  projectLocalGoals,
  sortGoals,
  type BoundaryGoal,
  type BoundaryGoalSummaryCounts,
  type BoundaryJumpLink,
  type BoundaryScope,
} from "./todos-goals.ts"
export * from "./todos-goals.ts"

export type CatalogArtifactLike = { id: number; title: string; room?: number | null; type?: string; updatedAt?: number }
export type CatalogRoomLike = { id: number; title: string; room?: number | null; updatedAt?: number }

export type SystemLaneId = "your_move" | "in_motion" | "ready_for_review" | "interior"
export type RoomLaneId = "shipped" | "your_review" | "queued" | "pruned"
export type BoundaryLaneId = SystemLaneId | RoomLaneId

export type BoundaryMetricTone = "neutral" | "accent" | "blue" | "red"

export type BoundaryMetric = {
  label: string
  value: string
  tone?: BoundaryMetricTone
}

export type BoundaryGatePendingStatus = "dispatched" | "delivered" | "saved" | "unconfirmed" | "failed"

export type BoundaryGatePending = {
  text: string
  at: number
  dispatched?: boolean
  status?: BoundaryGatePendingStatus
  receiptId?: string
  deliveredAt?: number
}

export type BoundaryGate = {
  question: string
  choices: string[]
  detail?: string
  gateAt?: number
  pending?: BoundaryGatePending
  retry?: { n: number; why: string }
  costGate?: boolean
  parked?: boolean
}

export type BoundaryAck = { ok: boolean; dispatched?: boolean; uncertain?: boolean; via?: "api" | "chat" }

export type GateChoiceLocalState =
  | { status: "submitting"; choice: string }
  | { status: "dispatched"; choice: string }
  | { status: "saved_unconfirmed"; choice: string }
  | { status: "uncertain"; choice: string }

export type GatePendingPresentation = {
  state: "submitting" | "dispatched" | "saved_unconfirmed" | "uncertain"
  choice: string
  label: string
  spinning: boolean
  tone: "accent" | "blue" | "red" | "neutral"
}

export function gateLocalStateFromAck(choice: string, ack: BoundaryAck): GateChoiceLocalState | null {
  if (ack.ok) {
    return ack.dispatched === true || ack.via === "chat"
      ? { status: "dispatched", choice }
      : { status: "saved_unconfirmed", choice }
  }
  return ack.uncertain ? { status: "uncertain", choice } : null
}

function isPersistedPendingConfirmed(p: BoundaryGatePending): boolean {
  return p.dispatched === true || p.status === "dispatched" || p.status === "delivered" || p.deliveredAt != null
}

export function resolveGatePendingView(
  local: GateChoiceLocalState | null,
  persisted?: BoundaryGatePending,
): GatePendingPresentation | null {
  if (local?.status === "submitting") {
    return {
      state: "submitting",
      choice: local.choice,
      label: `Saving: ${local.choice}`,
      spinning: true,
      tone: "blue",
    }
  }
  if (persisted?.text) {
    const confirmed =
      isPersistedPendingConfirmed(persisted) ||
      (local?.status === "dispatched" && local.choice === persisted.text)
    if (confirmed) {
      return {
        state: "dispatched",
        choice: persisted.text,
        label: `Sent: ${persisted.text}`,
        spinning: false,
        tone: "accent",
      }
    }
    return {
      state: "saved_unconfirmed",
      choice: persisted.text,
      label: `Saved: ${persisted.text} — delivery unconfirmed`,
      spinning: false,
      tone: "neutral",
    }
  }
  if (!local) return null
  if (local.status === "dispatched") {
    return {
      state: "dispatched",
      choice: local.choice,
      label: `Sent: ${local.choice}`,
      spinning: false,
      tone: "accent",
    }
  }
  if (local.status === "saved_unconfirmed") {
    return {
      state: "saved_unconfirmed",
      choice: local.choice,
      label: `Saved: ${local.choice} — delivery unconfirmed`,
      spinning: false,
      tone: "neutral",
    }
  }
  return {
    state: "uncertain",
    choice: local.choice,
    label: `Unconfirmed: ${local.choice} — check board before retrying`,
    spinning: false,
    tone: "red",
  }
}

export type BoundaryPrRef = {
  repo: string
  number: number
  url?: string
  state: string
  checks?: string
}

export type BoundaryRoomSummary = {
  roomId: number
  title: string
  scope?: BoundaryScope
  toposHash?: string
  inMotion: number
  yourReview: number
  queued: number
  shipped: number
  pruned: number
  activeTurns: number
  activeWorkers: number
  lastAt?: number | null
}

export type BoundaryCardKind =
  | "todo"
  | "room_motion"
  | "deliverable"
  | "commit"
  | "job"
  | "gate"
  | "personal"
  | "worker"
  | "turn"
  | "pr"
  | "epic"
  | "wont_do"
  | "someday"
  | "shipped"
  | "queued"

export type ServerCardAction =
  | "gate_answer"
  | "done"
  | "reopen"
  | "wont_do"
  | "pin"
  | "quiet"
  | "unpin"
  | "dismiss_review"
  | "start"
  | "open"
  | "zoom_room"
  | "advance"

export type BoundaryCard = {
  id: string
  todoId?: string
  scope?: BoundaryScope
  roomId?: number
  roomTitle?: string
  ownerId?: number
  ownerTitle?: string
  kind: BoundaryCardKind
  lane: BoundaryLaneId
  title: string
  summary?: string
  details?: string
  metrics?: BoundaryMetric[]
  at?: number
  lastRealMoveAt?: number | null
  due?: string
  priority?: boolean
  quiet?: boolean
  wontDo?: boolean
  done?: boolean
  inMotion?: boolean
  gate?: BoundaryGate
  artifactId?: number
  reviewPath?: string
  commit?: { hash: string; repo?: string }
  pr?: BoundaryPrRef
  links?: BoundaryJumpLink[]
  zoomable?: boolean
  roomSummary?: BoundaryRoomSummary
  allowedActions?: ServerCardAction[]
}

export type BoundaryRoomOption = {
  id: number
  title: string
  activeCount: number
  scope?: BoundaryScope
  toposHash?: string
}

export type SystemBoundaryData = {
  source: "server" | "local"
  generatedAt: number
  lanes: Record<SystemLaneId, BoundaryCard[]>
  counts: Record<SystemLaneId, number>
  goals: BoundaryGoal[]
  goalCounts: BoundaryGoalSummaryCounts
  rooms: BoundaryRoomOption[]
  roomSummaries: Record<number, BoundaryRoomSummary>
}

export type RoomBoundaryData = {
  source: "server" | "local"
  generatedAt: number
  room: {
    id: number
    title: string
    ancestors: { id: number; title: string }[]
    subtitle?: string
    sha?: string
    memberCount?: number
    activeTurns?: number
    activeWorkers?: number
    toposHash?: string
  }
  goal?: BoundaryGoal
  lanes: Record<RoomLaneId, BoundaryCard[]>
  counts: Record<RoomLaneId, number>
}

export type TriageAction =
  | "done"
  | "reopen"
  | "pin"
  | "unpin"
  | "quiet"
  | "unquiet"
  | "wont_do"
  | "restore"
  | "dismiss_review"
  | "start"

export type QuickAddPayload = {
  text: string
  target: "personal" | { roomId: number } | { ownerId: number }
  priority?: boolean
  due?: string
}

const DAY_MS = 86_400_000


// Strip leading slug prefixes or long commit/deploy dumps so card faces stay Tufte-clean.
export function sanitizeCardTitle(raw: string, fallback = "Untitled item"): string {
  const s = (raw ?? "").replace(/\s+/g, " ").trim()
  if (!s) return fallback
  const withoutTag = s.replace(/^\[todo\s+[^\]]+\]\s*/i, "")
  if (withoutTag.length <= 96) return withoutTag
  const cut = withoutTag.slice(0, 93)
  const lastSpace = cut.lastIndexOf(" ")
  return `${(lastSpace > 48 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

export function sanitizeCardSummary(raw: string | undefined, maxLen = 132): string | undefined {
  if (!raw) return undefined
  const cleaned = raw
    .replace(/\s+/g, " ")
    .replace(/\s*·\s*/g, " — ")
    .trim()
  if (!cleaned) return undefined
  if (cleaned.length <= maxLen) return cleaned
  const cut = cleaned.slice(0, maxLen - 1)
  const lastSpace = cut.lastIndexOf(" ")
  return `${(lastSpace > maxLen * 0.55 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

export function formatDueBadge(due: string | undefined, now = Date.now()): BoundaryMetric | undefined {
  if (!due || !/^\d{4}-\d{2}-\d{2}/.test(due)) return undefined
  const [y, m, d] = due.split("-").map(Number)
  const dueMid = new Date(y, m - 1, d).getTime()
  const nowMid = new Date(new Date(now).setHours(0, 0, 0, 0)).getTime()
  const days = Math.round((dueMid - nowMid) / DAY_MS)
  if (days < 0) return { label: "Due", value: `${-days}d late`, tone: "red" }
  if (days === 0) return { label: "Due", value: "Today", tone: "red" }
  if (days === 1) return { label: "Due", value: "Tomorrow", tone: "blue" }
  return { label: "Due", value: `In ${days}d`, tone: "neutral" }
}

const asArray = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined)
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined)

function normalizeMetric(raw: unknown): BoundaryMetric | null {
  if (!isRecord(raw)) return null
  const label = str(raw.label) ?? ""
  const value = str(raw.value) ?? (typeof raw.value === "number" ? String(raw.value) : undefined)
  if (!value) return null
  const toneRaw = str(raw.tone)
  const tone: BoundaryMetricTone =
    toneRaw === "accent" || toneRaw === "blue" || toneRaw === "red" ? toneRaw : "neutral"
  return { label, value, tone }
}

function normalizeRoomSummary(raw: unknown): BoundaryRoomSummary | null {
  if (!isRecord(raw)) return null
  const roomId = num(raw.roomId) ?? num(raw.id)
  const title = str(raw.title)
  if (roomId == null || !title) return null
  return {
    roomId,
    title,
    ...(raw.scope === "goal" || raw.scope === "system" ? { scope: raw.scope } : {}),
    toposHash: str(raw.toposHash),
    inMotion: num(raw.inMotion) ?? 0,
    yourReview: num(raw.yourReview) ?? num(raw.review) ?? 0,
    queued: num(raw.queued) ?? 0,
    shipped: num(raw.shipped) ?? 0,
    pruned: num(raw.pruned) ?? 0,
    activeTurns: num(raw.activeTurns) ?? 0,
    activeWorkers: num(raw.activeWorkers) ?? 0,
    lastAt: num(raw.lastAt) ?? null,
  }
}

function normalizeCard(
  raw: unknown,
  fallbackLane: BoundaryLaneId,
  now: number,
  roomSummaries?: Record<number, BoundaryRoomSummary>,
): BoundaryCard | null {
  if (!isRecord(raw)) return null
  const id = str(raw.id) ?? str(raw.todoId)
  if (!id) return null

  const titleRaw = str(raw.title) ?? str(raw.text) ?? id
  const motionRaw = isRecord(raw.motion) ? raw.motion : null
  const reviewRaw = isRecord(raw.review) ? raw.review : null
  const gateRaw = isRecord(raw.gate) ? raw.gate : null

  const summaryRaw =
    str(raw.summary) ??
    str(gateRaw?.text) ??
    str(gateRaw?.question) ??
    str(reviewRaw?.summary) ??
    str(motionRaw?.label) ??
    str(raw.subtitle) ??
    str(raw.next)

  const detailParts: string[] = []
  const rawDetail = str(raw.details) ?? str(raw.detail) ?? str(raw.body) ?? str(gateRaw?.detail)
  if (rawDetail) detailParts.push(rawDetail)
  const rawSubtitle = str(raw.subtitle)
  if (rawSubtitle && rawSubtitle !== summaryRaw && rawSubtitle !== titleRaw) detailParts.push(rawSubtitle)
  if (summaryRaw && summaryRaw.length > 132 && !detailParts.includes(summaryRaw)) detailParts.push(summaryRaw)
  if (titleRaw.length > 96 && !detailParts.includes(titleRaw)) detailParts.push(titleRaw)

  let gate: BoundaryGate | undefined
  if (gateRaw) {
    const question = str(gateRaw.question) ?? str(gateRaw.text) ?? summaryRaw ?? titleRaw
    const choices = asArray<unknown>(gateRaw.choices)
      .map((c) => (typeof c === "string" ? c.trim() : ""))
      .filter(Boolean)
    const pendingRaw = isRecord(gateRaw.pending) ? gateRaw.pending : null
    const retryRaw = isRecord(gateRaw.retry) ? gateRaw.retry : null
    gate = {
      question,
      choices: choices.length > 0 ? choices : ["Approve", "Not now"],
      detail: str(gateRaw.detail),
      gateAt: num(gateRaw.gateAt),
      pending:
        pendingRaw && str(pendingRaw.text)
          ? {
              text: str(pendingRaw.text)!,
              at: num(pendingRaw.at) ?? now,
              ...(typeof pendingRaw.dispatched === "boolean" ? { dispatched: pendingRaw.dispatched } : {}),
              ...(pendingRaw.status === "dispatched" ||
              pendingRaw.status === "delivered" ||
              pendingRaw.status === "saved" ||
              pendingRaw.status === "unconfirmed" ||
              pendingRaw.status === "failed"
                ? { status: pendingRaw.status }
                : {}),
              ...(str(pendingRaw.receiptId) ? { receiptId: str(pendingRaw.receiptId)! } : {}),
              ...(num(pendingRaw.deliveredAt) != null ? { deliveredAt: num(pendingRaw.deliveredAt)! } : {}),
            }
          : undefined,
      retry:
        retryRaw && num(retryRaw.n) != null && str(retryRaw.why)
          ? { n: num(retryRaw.n)!, why: str(retryRaw.why)! }
          : undefined,
      costGate: Boolean(gateRaw.costGate),
      parked: Boolean(gateRaw.parked),
    }
  }

  let pr: BoundaryPrRef | undefined
  const motionPrs = asArray<unknown>(motionRaw?.prs)
  const prCandidate = isRecord(raw.pr) ? raw.pr : isRecord(motionPrs[0]) ? motionPrs[0] : null
  if (prCandidate && str(prCandidate.repo) && num(prCandidate.number) != null) {
    pr = {
      repo: str(prCandidate.repo)!,
      number: num(prCandidate.number)!,
      url: str(prCandidate.url),
      state: str(prCandidate.state) ?? "open",
      checks: str(prCandidate.checks),
    }
  }

  let commit: { hash: string; repo?: string } | undefined
  if (isRecord(raw.commit) && str(raw.commit.hash)) {
    commit = { hash: str(raw.commit.hash)!, repo: str(raw.commit.repo) }
  } else if (str(reviewRaw?.commit)) {
    commit = { hash: str(reviewRaw?.commit)! }
  }

  const metrics: BoundaryMetric[] = asArray<unknown>(raw.metrics)
    .map(normalizeMetric)
    .filter((m): m is BoundaryMetric => m !== null)

  // Synthesize crisp structured chips from server's structured fields when explicit metrics weren't provided.
  if (metrics.length === 0) {
    const dueBadge = formatDueBadge(str(raw.due), now)
    if (dueBadge) metrics.push(dueBadge)
    if (motionRaw) {
      if (motionRaw.live) metrics.push({ label: "Live", value: "Running", tone: "accent" })
      const workers = num(motionRaw.activeWorkers) ?? 0
      const turns = num(motionRaw.activeTurns) ?? 0
      if (workers > 0) metrics.push({ label: "Workers", value: String(workers), tone: "accent" })
      if (turns > 0) metrics.push({ label: "Turns", value: String(turns), tone: "blue" })
    }
    if (pr) {
      metrics.push({
        label: "PR",
        value: `#${pr.number}${pr.checks === "fail" ? " CI fail" : pr.state === "merged" ? " merged" : ""}`,
        tone: pr.checks === "fail" ? "red" : pr.state === "merged" ? "accent" : "blue",
      })
    }
    if (commit) {
      metrics.push({ label: "Commit", value: commit.hash.slice(0, 7), tone: "accent" })
    }
    const reason = str(raw.interiorReason)
    if (reason === "wont_do") metrics.push({ label: "", value: "Won't do", tone: "red" })
    else if (reason === "quieted" || reason === "someday") metrics.push({ label: "", value: "Quiet", tone: "neutral" })
    const ts = num(raw.updatedAt) ?? num(raw.at) ?? num(gateRaw?.gateAt) ?? num(reviewRaw?.at)
    if (ts && now - ts > 60_000) {
      metrics.push({ label: "Age", value: compactDur(now - ts), tone: "neutral" })
    }
  }

  const roomId = num(raw.roomId)
  const ownerId = num(raw.ownerId)
  const artifactId = num(raw.artifactId) ?? num(reviewRaw?.artifactId)
  const allowedActions = asArray<unknown>(raw.actions).filter((a): a is ServerCardAction => typeof a === "string")
  const linkedRoomSummary =
    (isRecord(raw.roomSummary) ? normalizeRoomSummary(raw.roomSummary) : null) ??
    (roomId != null && roomSummaries ? roomSummaries[roomId] : undefined)

  const disposition = str(raw.disposition)
  const kindRaw = str(raw.kind) as BoundaryCardKind | undefined
  const laneRaw = (str(raw.lane) as BoundaryLaneId | undefined) ?? fallbackLane

  const links = normalizeBoundaryLinks(raw.links)
  const lastRealMoveAt = num(raw.lastRealMoveAt) ?? null

  return {
    id,
    todoId: str(raw.todoId),
    scope: inferScope(raw.scope, str(raw.todoId) ?? id),
    roomId,
    roomTitle: str(raw.roomTitle),
    ownerId,
    ownerTitle: str(raw.ownerLabel) ?? str(raw.ownerTitle),
    kind: kindRaw ?? (gate ? "gate" : "todo"),
    lane: laneRaw,
    title: sanitizeCardTitle(titleRaw),
    summary: sanitizeCardSummary(summaryRaw),
    details: detailParts.length > 0 ? detailParts.join("\n\n") : undefined,
    metrics: metrics.length > 0 ? metrics.slice(0, 4) : undefined,
    at: num(raw.updatedAt) ?? num(raw.at),
    ...(lastRealMoveAt != null ? { lastRealMoveAt } : {}),
    due: str(raw.due),
    priority: Boolean(raw.priority),
    quiet: Boolean(raw.someday) || Boolean(raw.quiet) || str(raw.boundary) === "interior",
    wontDo: Boolean(raw.wontDo) || disposition === "wont_do" || str(raw.interiorReason) === "wont_do",
    done: Boolean(raw.done) || str(raw.status) === "done",
    inMotion: Boolean(raw.inMotion) || Boolean(motionRaw?.live),
    gate,
    artifactId,
    reviewPath: str(reviewRaw?.path),
    commit,
    pr,
    ...(links.length > 0 ? { links } : {}),
    zoomable:
      raw.zoomable !== undefined
        ? Boolean(raw.zoomable)
        : roomId != null && (allowedActions.length === 0 || allowedActions.includes("zoom_room") || kindRaw === "room_motion"),
    roomSummary: linkedRoomSummary ?? undefined,
    allowedActions: allowedActions.length > 0 ? allowedActions : undefined,
  }
}

function parseGateObject(raw: unknown, fallbackTitle: string, now: number): BoundaryGate | undefined {
  if (!isRecord(raw)) return undefined
  const question = str(raw.question) ?? str(raw.text) ?? fallbackTitle
  const choices = asArray<unknown>(raw.choices)
    .map((c) => (typeof c === "string" ? c.trim() : ""))
    .filter(Boolean)
  const pendingRaw = isRecord(raw.pending) ? raw.pending : null
  const retryRaw = isRecord(raw.retry) ? raw.retry : null
  return {
    question,
    choices: choices.length > 0 ? choices : ["Approve", "Not now"],
    detail: str(raw.detail),
    gateAt: num(raw.gateAt),
    pending:
      pendingRaw && str(pendingRaw.text)
        ? {
            text: str(pendingRaw.text)!,
            at: num(pendingRaw.at) ?? now,
            ...(typeof pendingRaw.dispatched === "boolean" ? { dispatched: pendingRaw.dispatched } : {}),
            ...(pendingRaw.status === "dispatched" ||
            pendingRaw.status === "delivered" ||
            pendingRaw.status === "saved" ||
            pendingRaw.status === "unconfirmed" ||
            pendingRaw.status === "failed"
              ? { status: pendingRaw.status }
              : {}),
            ...(str(pendingRaw.receiptId) ? { receiptId: str(pendingRaw.receiptId)! } : {}),
            ...(num(pendingRaw.deliveredAt) != null ? { deliveredAt: num(pendingRaw.deliveredAt)! } : {}),
          }
        : undefined,
    retry:
      retryRaw && num(retryRaw.n) != null && str(retryRaw.why)
        ? { n: num(retryRaw.n)!, why: str(retryRaw.why)! }
        : undefined,
    costGate: Boolean(raw.costGate),
    parked: Boolean(raw.parked),
  }
}

export function summarizeGoalCounts(
  goals: readonly BoundaryGoal[],
  lanes: Record<SystemLaneId, BoundaryCard[]>,
  rawCounts?: Record<string, unknown>,
): BoundaryGoalSummaryCounts {
  const allCards = [...lanes.your_move, ...lanes.in_motion, ...lanes.ready_for_review, ...lanes.interior]
  const goalCards = allCards.filter((c) => inferScope(c.scope, c.todoId ?? c.id) === "goal")
  const sysCards = allCards.filter((c) => inferScope(c.scope, c.todoId ?? c.id) === "system")
  const activeGoals = goals.filter((g) => g.scope === "goal" && g.status !== "someday")
  return {
    goals: num(rawCounts?.goals) ?? (activeGoals.length || goalCards.length),
    goalsNeedsYou: num(rawCounts?.goalsNeedsYou) ?? activeGoals.filter((g) => g.status === "needs_you").length,
    goalsInMotion: num(rawCounts?.goalsInMotion) ?? activeGoals.filter((g) => g.status === "in_motion").length,
    goalsStalled: num(rawCounts?.goalsStalled) ?? activeGoals.filter((g) => g.status === "stalled").length,
    system: num(rawCounts?.system) ?? sysCards.length,
  }
}

export function normalizeSystemBoundary(raw: unknown): SystemBoundaryData | null {
  if (!isRecord(raw)) return null
  const now = num(raw.at) ?? num(raw.generatedAt) ?? Date.now()
  const lanesRaw = isRecord(raw.lanes) ? raw.lanes : raw

  const roomSummaries: Record<number, BoundaryRoomSummary> = {}
  const rooms: BoundaryRoomOption[] = []
  for (const r of asArray<unknown>(raw.rooms)) {
    const rs = normalizeRoomSummary(r)
    if (rs) {
      roomSummaries[rs.roomId] = rs
      rooms.push({
        id: rs.roomId,
        title: rs.title,
        activeCount: rs.inMotion + rs.yourReview + rs.activeWorkers + rs.activeTurns,
        ...(rs.scope ? { scope: rs.scope } : {}),
        toposHash: rs.toposHash,
      })
    }
  }

  const mapLane = (keys: string[], laneId: SystemLaneId): BoundaryCard[] => {
    for (const k of keys) {
      if (Array.isArray(lanesRaw[k])) {
        return (lanesRaw[k] as unknown[])
          .map((c) => normalizeCard(c, laneId, now, roomSummaries))
          .filter((c): c is BoundaryCard => c !== null)
      }
    }
    return []
  }

  const lanes: Record<SystemLaneId, BoundaryCard[]> = {
    your_move: mapLane(["your_move", "yourMove"], "your_move"),
    in_motion: mapLane(["in_motion", "inMotion"], "in_motion"),
    ready_for_review: mapLane(["ready_for_review", "readyForReview", "review"], "ready_for_review"),
    interior: mapLane(["interior", "wont_do", "wontDo"], "interior"),
  }

  const serverGoals = Array.isArray(raw.goals)
    ? sortGoals(
        raw.goals
          .map((g) => normalizeBoundaryGoal(g, now, (rg, ft) => parseGateObject(rg, ft, now)))
          .filter((g): g is BoundaryGoal => g !== null),
      )
    : projectLocalGoals([...lanes.your_move, ...lanes.in_motion, ...lanes.ready_for_review], rooms, now)

  const rawCounts = isRecord(raw.counts) ? raw.counts : undefined

  return {
    source: "server",
    generatedAt: now,
    lanes,
    counts: {
      your_move: lanes.your_move.length,
      in_motion: lanes.in_motion.length,
      ready_for_review: lanes.ready_for_review.length,
      interior: lanes.interior.length,
    },
    goals: serverGoals,
    goalCounts: summarizeGoalCounts(serverGoals, lanes, rawCounts),
    rooms,
    roomSummaries,
  }
}

export function normalizeRoomBoundary(raw: unknown, fallbackRoomId: number): RoomBoundaryData | null {
  if (!isRecord(raw)) return null
  const now = num(raw.at) ?? num(raw.generatedAt) ?? Date.now()
  const lanesRaw = isRecord(raw.lanes) ? raw.lanes : raw
  const mapLane = (keys: string[], laneId: RoomLaneId): BoundaryCard[] => {
    for (const k of keys) {
      if (Array.isArray(lanesRaw[k])) {
        return (lanesRaw[k] as unknown[])
          .map((c) => normalizeCard(c, laneId, now))
          .filter((c): c is BoundaryCard => c !== null)
      }
    }
    return []
  }

  const lanes: Record<RoomLaneId, BoundaryCard[]> = {
    shipped: mapLane(["shipped", "shipped_synced", "shippedSynced"], "shipped"),
    your_review: mapLane(["your_review", "yourReview", "review"], "your_review"),
    queued: mapLane(["queued", "queued_options", "queuedOptions"], "queued"),
    pruned: mapLane(["pruned", "wont_do", "wontDo"], "pruned"),
  }

  const roomRaw = isRecord(raw.room) ? raw.room : {}
  const id = num(roomRaw.id) ?? fallbackRoomId
  const title = str(roomRaw.title) ?? `Folder ${id}`
  const ancestors = asArray<unknown>(roomRaw.ancestors)
    .map((a) => (isRecord(a) && num(a.id) != null && str(a.title) ? { id: num(a.id)!, title: str(a.title)! } : null))
    .filter((a): a is { id: number; title: string } => a !== null)

  const goal = raw.goal
    ? (normalizeBoundaryGoal(raw.goal, now, (rg, ft) => parseGateObject(rg, ft, now)) ?? undefined)
    : undefined

  return {
    source: "server",
    generatedAt: now,
    room: {
      id,
      title,
      ancestors,
      subtitle: str(roomRaw.subtitle),
      sha: str(roomRaw.sha),
      memberCount: num(roomRaw.memberCount) ?? num(roomRaw.openThreads),
      activeTurns: num(roomRaw.activeTurns),
      activeWorkers: num(roomRaw.activeWorkers),
      toposHash: str(roomRaw.toposHash),
    },
    ...(goal ? { goal } : {}),
    lanes,
    counts: {
      shipped: lanes.shipped.length,
      your_review: lanes.your_review.length,
      queued: lanes.queued.length,
      pruned: lanes.pruned.length,
    },
  }
}

export { projectLocalRoomBoundary, projectLocalSystemBoundary } from "./todos-boundary-local.ts"

export async function fetchSystemBoundary(signal?: AbortSignal, fresh = false): Promise<SystemBoundaryData | null> {
  try {
    const res = await fetch(fresh ? "/api/todos/boundary?fresh=1" : "/api/todos/boundary", { signal })
    if (!res.ok) return null
    const json: unknown = await res.json()
    return normalizeSystemBoundary(json)
  } catch {
    return null
  }
}

export async function fetchRoomBoundary(roomId: number, signal?: AbortSignal, fresh = false): Promise<RoomBoundaryData | null> {
  try {
    const base = `/api/todos/boundary/room/${encodeURIComponent(String(roomId))}`
    const res = await fetch(fresh ? `${base}?fresh=1` : base, { signal })
    if (!res.ok) return null
    const json: unknown = await res.json()
    return normalizeRoomBoundary(json, roomId)
  } catch {
    return null
  }
}

// Unified POST /api/todos/boundary/action helper (aligned with todos/boundary.ts BoundaryAction).

// A missing route permits the legacy flow. A lost response may follow a committed write.
async function postBoundaryAction(body: Record<string, unknown>): Promise<BoundaryAck | "missing"> {
  try {
    const res = await fetch("/api/todos/boundary/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
    })
    if (res.status === 404 || res.status === 405) return "missing"
    if (!res.ok) return { ok: false, uncertain: res.status >= 500 }
    const ack = await res.json()
    if (ack?.ok !== true) return { ok: false, uncertain: ack?.ok !== false }
    return { ok: true, ...(typeof ack.dispatched === "boolean" && { dispatched: ack.dispatched }) }
  } catch {
    return { ok: false, uncertain: true }
  }
}

async function chatAck(send: (text: string) => Promise<unknown>, text: string): Promise<BoundaryAck> {
  const result = await send(text).catch(() => undefined)
  return result instanceof Response
    ? { via: "chat", ok: result.ok, uncertain: result.status >= 500 }
    : { via: "chat", ok: false, uncertain: true }
}

export async function quickAddBoundaryItem(
  payload: QuickAddPayload,
  sendFallback?: (text: string) => Promise<unknown>,
): Promise<BoundaryAck & { via: "api" | "chat" }> {
  const actionBody: Record<string, unknown> = {
    action: "quick_add",
    text: payload.text,
    kind: payload.target === "personal" ? "personal" : "room",
    ...(payload.target !== "personal" && "roomId" in payload.target ? { roomId: payload.target.roomId } : {}),
    ...(payload.target !== "personal" && "ownerId" in payload.target ? { owner: payload.target.ownerId } : {}),
    ...(payload.priority ? { priority: true } : {}),
    ...(payload.due ? { due: payload.due } : {}),
  }

  const r1 = await postBoundaryAction(actionBody)
  if (r1 !== "missing") return { ...r1, via: "api" }

  if (!sendFallback) return { ok: false, via: "chat" }
  const targetNote =
    payload.target === "personal"
      ? "personal todo"
      : "roomId" in payload.target
        ? `room ${payload.target.roomId}`
        : `thread ${payload.target.ownerId}`
  return { ...await chatAck(sendFallback, `[todo quick-add (${targetNote})] ${payload.text}`), via: "chat" }
}

export async function triageBoundaryCard(
  card: BoundaryCard,
  action: TriageAction,
  sendFallback?: (text: string) => Promise<unknown>,
): Promise<BoundaryAck> {
  const id = card.todoId ?? card.id
  const mappedAction = action === "restore" || action === "unquiet" ? "reopen" : action

  const body: Record<string, unknown> =
    mappedAction === "dismiss_review"
      ? { action: "dismiss_review", ...(card.todoId ? { id: card.todoId } : {}), cardId: card.id }
      : { action: mappedAction, id }

  const r1 = await postBoundaryAction(body)
  if (r1 !== "missing") return r1

  // Fallback for Pin/Unpin: existing POST /api/todos/:id/priority route.
  if (card.todoId && (action === "pin" || action === "unpin")) {
    try {
      const res = await fetch(`/api/todos/${encodeURIComponent(card.todoId)}/priority`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ priority: action === "pin" }),
      })
      if (res.ok) return { ok: true }
      if (res.status !== 404 && res.status !== 405) return { ok: false, uncertain: res.status >= 500 }
    } catch {
      return { ok: false, uncertain: true }
    }
  }

  if (sendFallback && card.todoId) {
    const phrases: Record<TriageAction, string> = {
      done: "Mark done",
      reopen: "Reopen",
      pin: "Pin priority",
      unpin: "Unpin priority",
      quiet: "Move to quiet / interior",
      unquiet: "Restore to boundary",
      wont_do: "Won't do",
      restore: "Restore to boundary",
      dismiss_review: "Reviewed — dismiss from review",
      start: "Start this next",
    }
    return chatAck(sendFallback, `[todo ${card.todoId}] ${phrases[action]}`)
  }

  return { ok: false }
}

export async function answerBoundaryGate(
  card: BoundaryCard,
  choice: string,
  sendFallback?: (text: string) => Promise<unknown>,
): Promise<BoundaryAck> {
  const id = card.todoId ?? card.id

  const r1 = await postBoundaryAction({ action: "gate_answer", id, choice })
  if (r1 !== "missing") return r1

  if (sendFallback && card.todoId) {
    return chatAck(sendFallback, `[todo ${card.todoId}] ${choice}`)
  }

  return { ok: false }
}
