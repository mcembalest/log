// First-class Goal Engine types, normalization, local fallback synthesis, scope filtering,
// and truthful 1-tap `advance` mutation client for #todos & #topos (todo:todos-goal-engine).
// Aligned 1:1 with todos/boundary.ts (`BoundaryGoal`, `BoundaryJumpLink`, `action: "advance"`).
import type {
  BoundaryCard,
  BoundaryGate,
  BoundaryPrRef,
  BoundaryRoomOption,
} from "./todos-boundary.ts"
import { compactDur } from "./holdup.ts"

export type BoundaryScope = "goal" | "system"
export type BoundaryScopeFilter = "goal" | "all" | "system"

export type BoundaryJumpLinkKind =
  | "thread"
  | "artifact"
  | "room_todos"
  | "room_topos"
  | "todo"
  | "pr"
  | "deliverable"

export type BoundaryJumpLink = {
  kind: BoundaryJumpLinkKind
  label: string
  hash?: string
  url?: string
  targetId?: number
  todoId?: string
  path?: string
}

export type BoundaryGoalStatus =
  | "needs_you"
  | "in_motion"
  | "ready_for_review"
  | "stalled"
  | "queued"
  | "someday"

export type BoundaryGoalSource = "memory" | "room" | "todo"

export type BoundaryGoalNextMove = {
  text: string
  who: "max" | "log"
  actionable: boolean
}

export type BoundaryGoalAdvance = {
  target: "main" | number
  targetLabel: string
  prompt: string
  todoId?: string
  roomId?: number
  disabledReason?: string
}

export type BoundaryGoalCounts = {
  openTodos: number
  gates: number
  liveWorkers: number
  shipped: number
  artifacts: number
}

export type BoundaryGoal = {
  id: string
  title: string
  scope: BoundaryScope
  status: BoundaryGoalStatus
  source: BoundaryGoalSource[]
  outcome: string
  bottleneck?: string
  nextMove: BoundaryGoalNextMove
  lastRealMoveAt: number | null
  lastRealMoveLabel?: string
  stalledDays?: number
  roomId?: number
  roomTitle?: string
  ownerId?: number
  ownerLabel?: string
  primaryTodoId?: string
  todoIds: string[]
  primaryArtifactId?: number
  primaryArtifactTitle?: string
  gate?: BoundaryGate
  prs?: BoundaryPrRef[]
  counts: BoundaryGoalCounts
  links: BoundaryJumpLink[]
  advance: BoundaryGoalAdvance
  priority?: boolean
}

export type BoundaryGoalSummaryCounts = {
  goals: number
  goalsNeedsYou: number
  goalsInMotion: number
  goalsStalled: number
  system: number
}

export type AdvancePayload = {
  id?: string
  goalId?: string
  roomId?: number
  target?: "main" | number
  prompt?: string
  title?: string
}

export type AdvanceAck = {
  ok: boolean
  dispatched?: boolean
  dispatchTarget?: "main" | number | string
  uncertain?: boolean
  via?: "api" | "chat"
  error?: string
}

const SYSTEM_ID_RE =
  /^(fix-log|ui-coherence|num-records|how-log-works|explorer-universe|threads-design|tidy-places|audit-listeners|workers-event-sweep|scoped-mcp|providers|queue-steer-cleanup|codemode-reliability|todos-goal-engine)/i

const LINK_KINDS = new Set<BoundaryJumpLinkKind>([
  "thread",
  "artifact",
  "room_todos",
  "room_topos",
  "todo",
  "pr",
  "deliverable",
])

const GOAL_STATUSES = new Set<BoundaryGoalStatus>([
  "needs_you",
  "in_motion",
  "ready_for_review",
  "stalled",
  "queued",
  "someday",
])

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined

const cleanLine = (raw: string | undefined, maxLen = 140): string | undefined => {
  if (!raw) return undefined
  const s = raw
    .replace(/\s+/g, " ")
    .replace(/\s*·\s*/g, " — ")
    .trim()
  if (!s) return undefined
  if (s.length <= maxLen) return s
  const cut = s.slice(0, maxLen - 1)
  const sp = cut.lastIndexOf(" ")
  return `${(sp > maxLen * 0.5 ? cut.slice(0, sp) : cut).trimEnd()}…`
}

export function inferScope(rawScope: unknown, idHint?: string): BoundaryScope {
  if (rawScope === "goal" || rawScope === "system") return rawScope
  if (idHint && SYSTEM_ID_RE.test(idHint)) return "system"
  return "goal"
}

export function normalizeBoundaryLinks(raw: unknown): BoundaryJumpLink[] {
  if (!Array.isArray(raw)) return []
  const out: BoundaryJumpLink[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!isRecord(item)) continue
    const kind = str(item.kind) as BoundaryJumpLinkKind | undefined
    const label = cleanLine(str(item.label), 48)
    if (!kind || !LINK_KINDS.has(kind) || !label) continue
    const targetId = num(item.targetId)
    const todoId = str(item.todoId)
    const url = str(item.url)
    const path = str(item.path)
    const hash = str(item.hash)
    const key = `${kind}:${targetId ?? ""}:${todoId ?? ""}:${url ?? ""}:${path ?? ""}:${hash ?? ""}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      kind,
      label,
      ...(hash ? { hash } : {}),
      ...(url ? { url } : {}),
      ...(targetId != null ? { targetId } : {}),
      ...(todoId ? { todoId } : {}),
      ...(path ? { path } : {}),
    })
  }
  return out
}

export function normalizeBoundaryGoal(
  raw: unknown,
  now: number,
  parseGate?: (rawGate: unknown, fallbackTitle: string) => BoundaryGate | undefined,
): BoundaryGoal | null {
  if (!isRecord(raw)) return null
  const id = str(raw.id)
  const title = cleanLine(str(raw.title), 96)
  if (!id || !title) return null

  const scope = inferScope(raw.scope, id)
  const rawStatus = str(raw.status) as BoundaryGoalStatus | undefined
  const status: BoundaryGoalStatus = rawStatus && GOAL_STATUSES.has(rawStatus) ? rawStatus : "queued"

  const source: BoundaryGoalSource[] = Array.isArray(raw.source)
    ? raw.source.filter((s): s is BoundaryGoalSource => s === "memory" || s === "room" || s === "todo")
    : []

  const outcome = cleanLine(str(raw.outcome), 160) ?? title
  const bottleneck = cleanLine(str(raw.bottleneck), 140)

  const nmRaw = isRecord(raw.nextMove) ? raw.nextMove : null
  const nextMove: BoundaryGoalNextMove = {
    text: cleanLine(str(nmRaw?.text) ?? str(raw.next), 140) ?? "Pick the next concrete step",
    who: nmRaw?.who === "max" ? "max" : "log",
    actionable: nmRaw?.actionable !== false,
  }

  const lastRealMoveAt = num(raw.lastRealMoveAt) ?? null
  const lastRealMoveLabel = cleanLine(str(raw.lastRealMoveLabel), 72)
  const stalledDays = num(raw.stalledDays)

  const roomId = num(raw.roomId)
  const roomTitle = str(raw.roomTitle)
  const ownerId = num(raw.ownerId)
  const ownerLabel = str(raw.ownerLabel) ?? str(raw.ownerTitle)
  const primaryTodoId = str(raw.primaryTodoId)
  const todoIds = Array.isArray(raw.todoIds) ? raw.todoIds.filter((x): x is string => typeof x === "string") : []
  const primaryArtifactId = num(raw.primaryArtifactId)
  const primaryArtifactTitle = str(raw.primaryArtifactTitle)

  const gate = raw.gate && parseGate ? parseGate(raw.gate, title) : undefined

  const prs: BoundaryPrRef[] = Array.isArray(raw.prs)
    ? raw.prs
        .filter(isRecord)
        .map((p): BoundaryPrRef | null => {
          const repo = str(p.repo)
          const number = num(p.number)
          if (!repo || number == null) return null
          return {
            repo,
            number,
            url: str(p.url),
            state: str(p.state) ?? "open",
            checks: str(p.checks),
          }
        })
        .filter((p): p is BoundaryPrRef => p !== null)
    : []

  const cRaw = isRecord(raw.counts) ? raw.counts : {}
  const counts: BoundaryGoalCounts = {
    openTodos: num(cRaw.openTodos) ?? todoIds.length,
    gates: num(cRaw.gates) ?? (gate ? 1 : 0),
    liveWorkers: num(cRaw.liveWorkers) ?? 0,
    shipped: num(cRaw.shipped) ?? 0,
    artifacts: num(cRaw.artifacts) ?? (primaryArtifactId ? 1 : 0),
  }

  const advRaw = isRecord(raw.advance) ? raw.advance : {}
  const advTarget = advRaw.target === "main" || num(advRaw.target) != null ? (advRaw.target as "main" | number) : (ownerId ?? roomId ?? "main")
  const advance: BoundaryGoalAdvance = {
    target: advTarget,
    targetLabel: str(advRaw.targetLabel) ?? ownerLabel ?? roomTitle ?? (advTarget === "main" ? "Main" : `Thread ${advTarget}`),
    prompt: str(advRaw.prompt) ?? `Advance ${title}: ${nextMove.text}`,
    ...(str(advRaw.todoId) ? { todoId: str(advRaw.todoId)! } : primaryTodoId ? { todoId: primaryTodoId } : {}),
    ...(num(advRaw.roomId) != null ? { roomId: num(advRaw.roomId)! } : roomId != null ? { roomId } : {}),
    ...(str(advRaw.disabledReason) ? { disabledReason: str(advRaw.disabledReason)! } : {}),
  }

  const links = normalizeBoundaryLinks(raw.links)

  return {
    id,
    title,
    scope,
    status,
    source: source.length > 0 ? source : ["todo"],
    outcome,
    ...(bottleneck ? { bottleneck } : {}),
    nextMove,
    lastRealMoveAt,
    ...(lastRealMoveLabel ? { lastRealMoveLabel } : {}),
    ...(stalledDays != null
      ? { stalledDays }
      : lastRealMoveAt != null && now - lastRealMoveAt > 3 * 86_400_000
        ? { stalledDays: Math.floor((now - lastRealMoveAt) / 86_400_000) }
        : {}),
    ...(roomId != null ? { roomId } : {}),
    ...(roomTitle ? { roomTitle } : {}),
    ...(ownerId != null ? { ownerId } : {}),
    ...(ownerLabel ? { ownerLabel } : {}),
    ...(primaryTodoId ? { primaryTodoId } : {}),
    todoIds,
    ...(primaryArtifactId != null ? { primaryArtifactId } : {}),
    ...(primaryArtifactTitle ? { primaryArtifactTitle } : {}),
    ...(gate ? { gate } : {}),
    ...(prs.length > 0 ? { prs } : {}),
    counts,
    links,
    advance,
    ...(raw.priority ? { priority: true } : {}),
  }
}

// Synthesize local fallback goals when server snapshot isn't available yet.
export function projectLocalGoals(
  cards: readonly BoundaryCard[],
  _rooms: readonly BoundaryRoomOption[],
  now = Date.now(),
): BoundaryGoal[] {
  const out: BoundaryGoal[] = []
  for (const c of cards) {
    if (c.lane === "interior" && !c.priority && !c.gate) continue
    if (c.done || c.wontDo) continue
    const scope = inferScope(c.scope, c.todoId ?? c.id)
    const lastAt = c.lastRealMoveAt ?? c.at ?? null
    const ageDays = lastAt != null ? Math.floor((now - lastAt) / 86_400_000) : undefined
    const status: BoundaryGoalStatus = c.gate
      ? "needs_you"
      : c.inMotion
        ? "in_motion"
        : c.lane === "ready_for_review" || c.lane === "your_review"
          ? "ready_for_review"
          : c.quiet
            ? "someday"
            : ageDays != null && ageDays >= 4
              ? "stalled"
              : "queued"

    const target: "main" | number = c.ownerId ?? c.roomId ?? "main"
    const targetLabel = c.ownerTitle ?? c.roomTitle ?? "Main"
    const links: BoundaryJumpLink[] = []
    if (c.ownerId) links.push({ kind: "thread", label: c.ownerTitle ?? "Thread", targetId: c.ownerId })
    if (c.artifactId && c.artifactId !== c.ownerId) {
      links.push({ kind: "artifact", label: "Artifact", targetId: c.artifactId })
    }
    if (c.roomId) {
      links.push({ kind: "room_todos", label: c.roomTitle ?? "Room", targetId: c.roomId })
      links.push({ kind: "room_topos", label: "Topos", targetId: c.roomId, hash: `#topos/room/${c.roomId}` })
    }
    if (c.pr?.url) links.push({ kind: "pr", label: `PR #${c.pr.number}`, url: c.pr.url })
    if (c.reviewPath) links.push({ kind: "deliverable", label: "Deliverable", path: c.reviewPath })

    out.push({
      id: c.todoId ?? c.id,
      title: c.title,
      scope,
      status,
      source: ["todo"],
      outcome: c.summary ?? c.title,
      ...(c.gate?.question ? { bottleneck: c.gate.question } : {}),
      nextMove: {
        text: c.summary ?? "Advance concrete next step",
        who: c.gate || c.kind === "personal" ? "max" : "log",
        actionable: true,
      },
      lastRealMoveAt: lastAt,
      ...(ageDays != null && ageDays >= 4 ? { stalledDays: ageDays } : {}),
      ...(c.roomId != null ? { roomId: c.roomId } : {}),
      ...(c.roomTitle ? { roomTitle: c.roomTitle } : {}),
      ...(c.ownerId != null ? { ownerId: c.ownerId } : {}),
      ...(c.ownerTitle ? { ownerLabel: c.ownerTitle } : {}),
      ...(c.todoId ? { primaryTodoId: c.todoId } : {}),
      todoIds: c.todoId ? [c.todoId] : [],
      ...(c.artifactId != null ? { primaryArtifactId: c.artifactId } : {}),
      ...(c.gate ? { gate: c.gate } : {}),
      ...(c.pr ? { prs: [c.pr] } : {}),
      counts: {
        openTodos: 1,
        gates: c.gate ? 1 : 0,
        liveWorkers: c.inMotion ? 1 : 0,
        shipped: 0,
        artifacts: c.artifactId ? 1 : 0,
      },
      links,
      advance: {
        target,
        targetLabel,
        prompt: `Advance ${c.title}: ${c.summary ?? "take the next concrete move"}`,
        ...(c.todoId ? { todoId: c.todoId } : {}),
        ...(c.roomId != null ? { roomId: c.roomId } : {}),
      },
      ...(c.priority ? { priority: true } : {}),
    })
  }
  return sortGoals(out)
}

const STATUS_RANK: Record<BoundaryGoalStatus, number> = {
  needs_you: 0,
  in_motion: 1,
  ready_for_review: 2,
  stalled: 3,
  queued: 4,
  someday: 5,
}

export function sortGoals(goals: readonly BoundaryGoal[]): BoundaryGoal[] {
  return [...goals].sort((a, b) => {
    if (Boolean(a.priority) !== Boolean(b.priority)) return a.priority ? -1 : 1
    const sr = STATUS_RANK[a.status] - STATUS_RANK[b.status]
    if (sr !== 0) return sr
    return (b.lastRealMoveAt ?? 0) - (a.lastRealMoveAt ?? 0)
  })
}

export function filterCardsByScope(
  cards: readonly BoundaryCard[],
  filter: BoundaryScopeFilter,
): BoundaryCard[] {
  if (filter === "all") return [...cards]
  if (filter === "system") return cards.filter((c) => inferScope(c.scope, c.todoId ?? c.id) === "system")
  // Default "goal" scope never hides open gates or starred items.
  return cards.filter(
    (c) => inferScope(c.scope, c.todoId ?? c.id) === "goal" || Boolean(c.gate) || Boolean(c.priority),
  )
}

export function filterGoalsByScope(
  goals: readonly BoundaryGoal[],
  filter: BoundaryScopeFilter,
): BoundaryGoal[] {
  if (filter === "all") return [...goals]
  if (filter === "system") return goals.filter((g) => g.scope === "system")
  return goals.filter((g) => g.scope === "goal" || Boolean(g.gate) || Boolean(g.priority))
}

export function formatLastMove(lastAt: number | null | undefined, now = Date.now(), label?: string): string {
  if (label?.trim()) {
    if (lastAt && lastAt > 0 && now - lastAt >= 60_000) return `${compactDur(now - lastAt)} ago (${label.trim()})`
    return label.trim()
  }
  if (!lastAt || lastAt <= 0) return "No recent movement"
  const diff = now - lastAt
  if (diff < 60_000) return "Just now"
  return `${compactDur(diff)} ago`
}

// Truthful 1-tap `advance` mutation: never claims dispatched unless server confirms `dispatched === true`.
export async function advanceBoundaryTarget(
  payload: AdvancePayload,
  sendFallback?: (text: string) => Promise<unknown>,
): Promise<AdvanceAck> {
  const body: Record<string, unknown> = {
    action: "advance",
    ...(payload.id ? { id: payload.id } : {}),
    ...(payload.goalId ? { goalId: payload.goalId } : {}),
    ...(payload.roomId != null ? { roomId: payload.roomId } : {}),
    ...(payload.target !== undefined ? { target: payload.target } : {}),
    ...(payload.prompt ? { prompt: payload.prompt } : {}),
    ...(payload.title ? { title: payload.title } : {}),
  }

  try {
    const res = await fetch("/api/todos/boundary/action", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
    })
    if (res.status !== 404 && res.status !== 405) {
      if (!res.ok) return { ok: false, uncertain: res.status >= 500, via: "api", error: `HTTP ${res.status}` }
      const ack = (await res.json()) as Record<string, unknown>
      if (ack?.ok !== true) {
        return {
          ok: false,
          uncertain: ack?.ok !== false,
          via: "api",
          error: typeof ack?.error === "string" ? ack.error : undefined,
        }
      }
      return {
        ok: true,
        via: "api",
        dispatched: ack.dispatched === true,
        dispatchTarget:
          typeof ack.dispatchTarget === "number" || typeof ack.dispatchTarget === "string"
            ? ack.dispatchTarget
            : payload.target,
      }
    }
  } catch {
    return { ok: false, uncertain: true, via: "api" }
  }

  // Fallback ONLY when endpoint is missing (404/405), never after an ambiguous network/5xx write.
  if (!sendFallback) return { ok: false, via: "chat" }
  const text = payload.prompt ?? `Advance ${payload.title ?? payload.goalId ?? payload.id ?? "goal"}`
  const r = await sendFallback(text).catch(() => undefined)
  return r instanceof Response
    ? { ok: r.ok, dispatched: r.ok, via: "chat", uncertain: r.status >= 500 }
    : { ok: false, via: "chat", uncertain: true }
}
