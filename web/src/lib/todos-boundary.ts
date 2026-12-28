// Fractal Kanban Inner Boundary data contract, normalization, local fallback projection,
// and direct-manipulation mutation client for #todos (Slice 1: System Boundary, Slice 2: Room Zoom).
// Aligned 1:1 with todos/boundary.ts (GlobalBoundarySnapshot, RoomBoundarySnapshot, BoundaryAction).
import type { ResolvedPlace } from "./active-places.ts"
import { compactDur, type Live } from "./holdup.ts"
import { ownerIdOf } from "./obligations.ts"
import type { Todo } from "../components/TodoModal.tsx"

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

export type BoundaryCard = {
  id: string
  todoId?: string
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
  zoomable?: boolean
  roomSummary?: BoundaryRoomSummary
  allowedActions?: ServerCardAction[]
}

export type BoundaryRoomOption = {
  id: number
  title: string
  activeCount: number
  toposHash?: string
}

export type SystemBoundaryData = {
  source: "server" | "local"
  generatedAt: number
  lanes: Record<SystemLaneId, BoundaryCard[]>
  counts: Record<SystemLaneId, number>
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
const RECENT_REVIEW_WINDOW_MS = 48 * 3_600_000
const ACTIVE_MOTION_WINDOW_MS = 6 * 3_600_000

const INTERNAL_EPIC_RE = /^(fix-log|ui-coherence|num-records|how-log-works|explorer-universe|threads-design|tidy-places|audit-listeners|workers-event-sweep|scoped-mcp|providers)/i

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

  return {
    id,
    todoId: str(raw.todoId),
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
    zoomable:
      raw.zoomable !== undefined
        ? Boolean(raw.zoomable)
        : roomId != null && (allowedActions.length === 0 || allowedActions.includes("zoom_room") || kindRaw === "room_motion"),
    roomSummary: linkedRoomSummary ?? undefined,
    allowedActions: allowedActions.length > 0 ? allowedActions : undefined,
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
  const title = str(roomRaw.title) ?? `Room ${id}`
  const ancestors = asArray<unknown>(roomRaw.ancestors)
    .map((a) => (isRecord(a) && num(a.id) != null && str(a.title) ? { id: num(a.id)!, title: str(a.title)! } : null))
    .filter((a): a is { id: number; title: string } => a !== null)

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
    lanes,
    counts: {
      shipped: lanes.shipped.length,
      your_review: lanes.your_review.length,
      queued: lanes.queued.length,
      pruned: lanes.pruned.length,
    },
  }
}

type PlaceResolver = (ownerId: number) => ResolvedPlace | undefined

function findRoomForOwner(
  ownerId: number,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
): { roomId?: number; roomTitle?: string; ownerTitle?: string; artifactId?: number } {
  const roomById = new Map<number, CatalogRoomLike>()
  for (const r of catalogRooms) roomById.set(r.id, r)

  const directRoom = roomById.get(ownerId)
  if (directRoom) {
    return { roomId: directRoom.id, roomTitle: directRoom.title, ownerTitle: directRoom.title }
  }

  const art = catalogList.find((a) => a.id === ownerId)
  if (art) {
    const parentRoom = art.room != null ? roomById.get(art.room) : undefined
    return {
      roomId: parentRoom?.id ?? art.room ?? undefined,
      roomTitle: parentRoom?.title,
      ownerTitle: art.title,
      artifactId: art.id,
    }
  }
  return {}
}

function rawPrsOf(t: Todo, liveEntry: Live | undefined): BoundaryPrRef[] {
  const out: BoundaryPrRef[] = []
  if (t.prs && t.prs.length > 0) {
    for (const p of t.prs) {
      out.push({ repo: p.repo, number: p.number, url: p.url, state: p.state, checks: p.checks })
    }
    return out
  }
  if (liveEntry?.prs && liveEntry.prs.length > 0) {
    for (const p of liveEntry.prs) {
      out.push({
        repo: p.repo,
        number: p.number,
        url: p.url,
        state: p.state,
        checks: p.checks,
      })
    }
  }
  return out
}

function buildMetricsForTodo(
  t: Todo,
  liveEntry: Live | undefined,
  roomTitle: string | undefined,
  now: number,
): BoundaryMetric[] {
  const metrics: BoundaryMetric[] = []
  if (roomTitle) metrics.push({ label: "Room", value: roomTitle, tone: "neutral" })

  const dueBadge = formatDueBadge(t.due, now)
  if (dueBadge) metrics.push(dueBadge)

  const prs = rawPrsOf(t, liveEntry)
  if (prs.length > 0) {
    const first = prs[0]
    const prTone: BoundaryMetricTone =
      first.checks === "fail" ? "red" : first.state === "merged" ? "accent" : "blue"
    metrics.push({
      label: "PR",
      value: `#${first.number}${first.checks === "fail" ? " CI fail" : first.state === "merged" ? " merged" : ""}`,
      tone: prTone,
    })
  }

  if (liveEntry?.live) {
    metrics.push({ label: "Worker", value: "Running", tone: "accent" })
  }

  if (t.error) {
    metrics.push({ label: "Status", value: "Needs retry", tone: "red" })
  }

  const ts = t.gateAt ?? t.done ?? t.touched
  if (ts && now - ts > 60_000) {
    metrics.push({ label: "Age", value: compactDur(now - ts), tone: "neutral" })
  }

  return metrics.slice(0, 4)
}

function todoToCard(
  t: Todo,
  lane: BoundaryLaneId,
  kind: BoundaryCardKind,
  live: Record<string, Live>,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
  now: number,
  rootId: number,
  ownerPlace?: PlaceResolver,
): BoundaryCard {
  const oid = ownerIdOf(t.owner, rootId)
  const resolved = ownerPlace?.(oid)
  const meta = findRoomForOwner(oid, catalogList, catalogRooms)
  const roomId = oid !== rootId ? (meta.roomId ?? (resolved?.kind === "room" ? resolved.id : undefined)) : undefined
  const safeRoomId = roomId != null && roomId !== rootId ? roomId : undefined
  const roomTitle = safeRoomId != null ? (meta.roomTitle ?? resolved?.roomLabel ?? (resolved?.kind === "room" ? resolved.label : undefined)) : undefined
  const ownerTitle = resolved?.label ?? meta.ownerTitle ?? (oid === rootId ? "Main" : undefined)
  const liveEntry = live[t.id]

  const hasOpenGate = Boolean(t.gate && t.status !== "done")
  const gate: BoundaryGate | undefined = hasOpenGate
    ? {
        question: t.gate!,
        choices: t.choices && t.choices.length > 0 ? t.choices : ["Approve", "Not now"],
        detail: t.detail,
        gateAt: t.gateAt,
        pending: t.pending,
        retry: t.retry,
        costGate: t.costGate,
        parked: t.parked,
      }
    : undefined

  const prs = rawPrsOf(t, liveEntry)
  const firstPr = prs[0]
  const rawSummary =
    gate?.question ??
    (t.status === "done" ? t.outcome : undefined) ??
    liveEntry?.why ??
    t.next ??
    t.outcome

  const detailParts: string[] = []
  if (t.detail?.trim()) detailParts.push(t.detail.trim())
  if (t.next && rawSummary !== t.next) detailParts.push(t.next)
  if (t.outcome && rawSummary !== t.outcome) detailParts.push(`Outcome: ${t.outcome}`)
  if (t.error?.why) detailParts.push(`Last error: ${t.error.why}`)
  if (t.waits) detailParts.push("Waiting on prerequisite")

  const metrics = buildMetricsForTodo(t, liveEntry, roomTitle, now)
  if (t.parked) metrics.push({ label: "", value: "Parked", tone: "neutral" })

  return {
    id: t.id,
    todoId: t.id,
    roomId: safeRoomId,
    roomTitle,
    ownerId: oid !== rootId ? oid : undefined,
    ownerTitle,
    kind,
    lane,
    title: sanitizeCardTitle(t.text),
    summary: sanitizeCardSummary(rawSummary),
    details: detailParts.length > 0 ? detailParts.join("\n\n") : undefined,
    metrics: metrics.slice(0, 4),
    at: t.gateAt ?? t.done ?? t.touched ?? t.created,
    due: t.due,
    priority: t.priority,
    quiet: t.someday,
    done: t.status === "done",
    inMotion: Boolean(liveEntry?.live),
    gate,
    artifactId: meta.artifactId ?? (resolved?.kind === "artifact" ? resolved.id : undefined),
    pr: firstPr,
    zoomable: safeRoomId != null,
  }
}

function sortCards(cards: BoundaryCard[]): BoundaryCard[] {
  return [...cards].sort((a, b) => {
    if (Boolean(a.priority) !== Boolean(b.priority)) return a.priority ? -1 : 1
    if (Boolean(a.gate && !a.gate.pending) !== Boolean(b.gate && !b.gate.pending)) {
      return a.gate && !a.gate.pending ? -1 : 1
    }
    return (b.at ?? 0) - (a.at ?? 0)
  })
}

export function projectLocalSystemBoundary(
  todos: readonly Todo[],
  live: Record<string, Live>,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
  now = Date.now(),
  rootId = 1,
  ownerPlace?: PlaceResolver,
): SystemBoundaryData {
  const lanes: Record<SystemLaneId, BoundaryCard[]> = {
    your_move: [],
    in_motion: [],
    ready_for_review: [],
    interior: [],
  }

  for (const t of todos) {
    const liveEntry = live[t.id]
    const hasOpenPr =
      Boolean(t.prs?.some((p) => p.state === "open" || p.state === "draft" || p.deployGate?.status === "pending")) ||
      Boolean(liveEntry?.prs?.some((p) => p.active || p.deployGate?.status === "pending" || p.state === "open" || p.state === "draft"))

    if (t.status === "done") {
      const doneAt = t.done ?? t.touched ?? 0
      if (doneAt > 0 && now - doneAt <= RECENT_REVIEW_WINDOW_MS && (t.outcome || t.text)) {
        lanes.ready_for_review.push(
          todoToCard(t, "ready_for_review", "deliverable", live, catalogList, catalogRooms, now, rootId, ownerPlace),
        )
      }
      continue
    }

    if (t.gate && !t.pending) {
      lanes.your_move.push(todoToCard(t, "your_move", "gate", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }
    if (t.who === "max" && !t.someday) {
      lanes.your_move.push(todoToCard(t, "your_move", "personal", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }

    const isInternalEpic = INTERNAL_EPIC_RE.test(t.id)
    const isLiveNow = Boolean(liveEntry?.live || t.pending || hasOpenPr)
    if (t.someday && !t.priority && !isLiveNow) {
      lanes.interior.push(todoToCard(t, "interior", "someday", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }
    if (isInternalEpic && !isLiveNow && !t.priority) {
      lanes.interior.push(todoToCard(t, "interior", "epic", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }

    if (t.outcome && !isLiveNow && !isInternalEpic) {
      lanes.ready_for_review.push(
        todoToCard(t, "ready_for_review", "deliverable", live, catalogList, catalogRooms, now, rootId, ownerPlace),
      )
      continue
    }

    const recentTouch = (t.touched ?? 0) > 0 && now - (t.touched ?? 0) <= ACTIVE_MOTION_WINDOW_MS
    if (isLiveNow || t.priority || (t.status === "active" && recentTouch)) {
      const kind: BoundaryCardKind = liveEntry?.live ? "worker" : hasOpenPr ? "pr" : "turn"
      lanes.in_motion.push(todoToCard(t, "in_motion", kind, live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }

    lanes.interior.push(todoToCard(t, "interior", isInternalEpic ? "epic" : "someday", live, catalogList, catalogRooms, now, rootId, ownerPlace))
  }

  lanes.your_move = sortCards(lanes.your_move)
  lanes.in_motion = sortCards(lanes.in_motion)
  lanes.ready_for_review = sortCards(lanes.ready_for_review)
  lanes.interior = sortCards(lanes.interior)

  const rooms: BoundaryRoomOption[] = [...catalogRooms]
    .filter((r) => r.id !== rootId && r.title && r.title.trim())
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((r) => ({ id: r.id, title: r.title, activeCount: 0 }))

  return {
    source: "local",
    generatedAt: now,
    lanes,
    counts: {
      your_move: lanes.your_move.length,
      in_motion: lanes.in_motion.length,
      ready_for_review: lanes.ready_for_review.length,
      interior: lanes.interior.length,
    },
    rooms,
    roomSummaries: {},
  }
}

function roomMemberIds(
  roomId: number,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
): Set<number> {
  const roomIds = new Set<number>([roomId])
  let grew = true
  while (grew) {
    grew = false
    for (const r of catalogRooms) {
      if (r.room != null && roomIds.has(r.room) && !roomIds.has(r.id)) {
        roomIds.add(r.id)
        grew = true
      }
    }
  }
  const members = new Set<number>(roomIds)
  for (const a of catalogList) {
    if (a.room != null && roomIds.has(a.room)) members.add(a.id)
  }
  return members
}

export function projectLocalRoomBoundary(
  roomId: number,
  todos: readonly Todo[],
  live: Record<string, Live>,
  catalogList: readonly CatalogArtifactLike[],
  catalogRooms: readonly CatalogRoomLike[],
  now = Date.now(),
  rootId = 1,
  ownerPlace?: PlaceResolver,
): RoomBoundaryData {
  const room = catalogRooms.find((r) => r.id === roomId)
  const members = roomMemberIds(roomId, catalogList, catalogRooms)
  const roomTodos = todos.filter((t) => members.has(ownerIdOf(t.owner, rootId)))

  const lanes: Record<RoomLaneId, BoundaryCard[]> = {
    shipped: [],
    your_review: [],
    queued: [],
    pruned: [],
  }

  for (const t of roomTodos) {
    if (t.status === "done") {
      lanes.shipped.push(todoToCard(t, "shipped", "shipped", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }
    if ((t.gate && !t.parked) || t.outcome) {
      lanes.your_review.push(
        todoToCard(t, "your_review", t.gate ? "gate" : "deliverable", live, catalogList, catalogRooms, now, rootId, ownerPlace),
      )
      continue
    }
    if (t.someday) {
      lanes.pruned.push(todoToCard(t, "pruned", "someday", live, catalogList, catalogRooms, now, rootId, ownerPlace))
      continue
    }
    lanes.queued.push(todoToCard(t, "queued", "queued", live, catalogList, catalogRooms, now, rootId, ownerPlace))
  }

  if (lanes.shipped.length === 0) {
    const roomArts = catalogList.filter((a) => a.room === roomId && a.title).slice(0, 6)
    for (const art of roomArts) {
      lanes.shipped.push({
        id: `artifact:${art.id}`,
        roomId,
        roomTitle: room?.title,
        ownerId: art.id,
        ownerTitle: art.title,
        artifactId: art.id,
        kind: "shipped",
        lane: "shipped",
        title: sanitizeCardTitle(art.title),
        summary: art.type ? `Artifact (${art.type})` : "Room artifact",
        metrics: art.type ? [{ label: "Type", value: art.type, tone: "neutral" }] : undefined,
        zoomable: false,
      })
    }
  }

  lanes.shipped = sortCards(lanes.shipped).slice(0, 20)
  lanes.your_review = sortCards(lanes.your_review)
  lanes.queued = sortCards(lanes.queued)
  lanes.pruned = sortCards(lanes.pruned)

  const memberCount = catalogList.filter((a) => a.room === roomId).length

  return {
    source: "local",
    generatedAt: now,
    room: {
      id: roomId,
      title: room?.title ?? `Room ${roomId}`,
      ancestors: [],
      memberCount,
      toposHash: `#topos/room/${roomId}`,
    },
    lanes,
    counts: {
      shipped: lanes.shipped.length,
      your_review: lanes.your_review.length,
      queued: lanes.queued.length,
      pruned: lanes.pruned.length,
    },
  }
}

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
