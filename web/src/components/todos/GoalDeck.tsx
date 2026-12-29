// Goals-first actuator deck & reusable 1-click jump strip for #todos & Room Zoom (todo:todos-goal-engine).
// Zero middot chains, ink-first high-contrast CSS tokens, truthful dispatch receipts, responsive 1440px + 390px.
import { useMemo, useState } from "react"
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Check,
  Clock,
  EyeOff,
  FileOutput,
  FileText,
  Folder,
  FolderTree,
  GitPullRequest,
  ListTodo,
  LoaderCircle,
  MessageSquare,
  Network,
  Play,
  Star,
} from "lucide-react"
import { openArtifact } from "@/components/ArtifactCard"
import { openTodo } from "@/components/TodoModal"
import { openFile } from "@/lib/files"
import { evalLogLayout } from "@/lib/layout-calc"
import { useMobile, useViewportSize } from "@/lib/mobile"
import { closeAll, openModal } from "@/lib/modals"
import {
  formatLastMove,
  gateLocalStateFromAck,
  resolveGatePendingView,
  type AdvanceAck,
  type BoundaryAck,
  type BoundaryGoal,
  type BoundaryGoalStatus,
  type BoundaryJumpLink,
  type BoundaryJumpLinkKind,
  type GateChoiceLocalState,
} from "@/lib/todos-boundary"
import { cn } from "@/lib/utils"
import { useVisualIdentity } from "@/lib/visual"

const DESTRUCTIVE_CHOICE_RE = /^(drop|reject|no|cancel|stop|delete|dismiss|won'?t do|skip)/i
const SECONDARY_BLUE_CHOICE_RE = /^(cap|defer|later|someday|wait|park|hold|after)/i

function choiceToneClass(label: string, index: number): string {
  if (DESTRUCTIVE_CHOICE_RE.test(label.trim())) return "kb-btn-red"
  if (index === 0) return "kb-btn-primary"
  if (SECONDARY_BLUE_CHOICE_RE.test(label.trim())) return "kb-btn-blue"
  return "kb-btn-ghost"
}

function statusMeta(status: BoundaryGoalStatus, stalledDays?: number): {
  label: string
  dot: string
  chip: string
} {
  switch (status) {
    case "needs_you":
      return { label: "Your move", dot: "kb-dot-accent", chip: "kb-chip-accent" }
    case "in_motion":
      return { label: "In motion", dot: "kb-dot-blue", chip: "kb-chip-blue" }
    case "ready_for_review":
      return { label: "Review", dot: "kb-dot-green", chip: "kb-chip-accent" }
    case "stalled":
      return {
        label: stalledDays != null && stalledDays > 0 ? `Stalled ${stalledDays}d` : "Stalled",
        dot: "kb-dot-muted",
        chip: "kb-chip-red",
      }
    case "someday":
      return { label: "Parked", dot: "kb-dot-muted", chip: "kb-chip-neutral" }
    default:
      return { label: "Queued", dot: "kb-dot-muted", chip: "kb-chip-neutral" }
  }
}

export type JumpHandlers = {
  onZoomRoom?: (roomId: number) => void
  onOpenToposRoom?: (roomId: number) => void
  onOpenInFiles?: (targetId?: number) => void
}

function linkIcon(kind: BoundaryJumpLinkKind) {
  switch (kind) {
    case "thread":
      return MessageSquare
    case "artifact":
      return FileText
    case "room_todos":
      return Folder
    case "room_topos":
      return Network
    case "pr":
      return GitPullRequest
    case "deliverable":
      return FileOutput
    default:
      return ListTodo
  }
}

function semanticLinkKey(link: BoundaryJumpLink): string {
  switch (link.kind) {
    case "thread":
    case "artifact":
    case "room_todos":
    case "room_topos":
      return `${link.kind}:${link.targetId ?? link.hash ?? link.label}`
    case "todo":
      return `todo:${link.todoId ?? link.hash ?? link.label}`
    case "pr":
      return `pr:${link.url ?? link.label}`
    case "deliverable":
      return `deliverable:${link.targetId ?? link.path ?? link.hash ?? link.label}`
  }
}

export function buildFallbackLinks(opts: {
  links?: readonly BoundaryJumpLink[]
  ownerId?: number
  ownerLabel?: string
  artifactId?: number
  artifactTitle?: string
  roomId?: number
  roomTitle?: string
  inRoomId?: number
  pr?: { number: number; url?: string }
  reviewPath?: string
  todoId?: string
}): BoundaryJumpLink[] {
  const out: BoundaryJumpLink[] = []
  const seen = new Set<string>()
  const add = (link: BoundaryJumpLink) => {
    if (opts.inRoomId != null && link.kind === "room_todos" && link.targetId === opts.inRoomId) return
    const key = semanticLinkKey(link)
    if (seen.has(key)) return
    seen.add(key)
    out.push(link)
  }
  for (const l of opts.links ?? []) add(l)
  if (opts.ownerId != null) {
    add({ kind: "thread", label: opts.ownerLabel ?? (opts.ownerId === 1 ? "Main" : "Thread"), targetId: opts.ownerId })
  }
  if (opts.artifactId != null && opts.artifactId !== opts.ownerId) {
    add({ kind: "artifact", label: opts.artifactTitle ?? "Artifact", targetId: opts.artifactId })
  }
  if (opts.roomId != null) {
    add({ kind: "room_todos", label: opts.roomTitle ?? "Room", targetId: opts.roomId })
    add({ kind: "room_topos", label: "Topos", targetId: opts.roomId, hash: `#topos/room/${opts.roomId}` })
  }
  if (opts.pr?.url) {
    add({ kind: "pr", label: `PR #${opts.pr.number}`, url: opts.pr.url })
  }
  if (opts.reviewPath) {
    add({ kind: "deliverable", label: "Deliverable", path: opts.reviewPath })
  }
  return out
}

function outcomeDuplicatesTitle(title: string, outcome: string | undefined): boolean {
  if (!outcome) return true
  const norm = (s: string) => s.trim().replace(/(?:\.{3}|…)+$/, "").trim().toLowerCase()
  const t = norm(title)
  const o = norm(outcome)
  if (!o) return true
  return o === t || (t.length >= 24 && o.startsWith(t)) || (o.length >= 24 && t.startsWith(o))
}

export function JumpLinkStrip({
  links,
  handlers,
  compact = false,
  className,
}: {
  links: readonly BoundaryJumpLink[]
  handlers: JumpHandlers
  compact?: boolean
  className?: string
}) {
  const mobile = useMobile()
  if (!links.length) return null

  const activate = (link: BoundaryJumpLink) => {
    if (link.kind === "thread" && link.targetId != null) {
      if (link.targetId === 1) closeAll()
      else openArtifact(link.targetId)
      return
    }
    if (link.kind === "artifact" && link.targetId != null) {
      openArtifact(link.targetId)
      return
    }
    if (link.kind === "room_todos" && link.targetId != null) {
      if (handlers.onZoomRoom) handlers.onZoomRoom(link.targetId)
      else openModal({ kind: "todos", roomId: link.targetId })
      return
    }
    if (link.kind === "room_topos" && link.targetId != null) {
      if (handlers.onOpenToposRoom) handlers.onOpenToposRoom(link.targetId)
      else openModal({ kind: "topos", tab: "organigram", roomId: link.targetId })
      return
    }
    if (link.kind === "todo" && link.todoId) {
      openTodo(link.todoId)
      return
    }
    if (link.kind === "deliverable") {
      if (link.path) {
        openFile(link.path)
        return
      }
      if (link.targetId != null) {
        openArtifact(link.targetId)
        return
      }
    }
    if (link.targetId != null) openArtifact(link.targetId)
    else if (link.path) openFile(link.path)
    else if (link.todoId) openTodo(link.todoId)
  }

  const chipClass = cn(
    "kb-chip kb-chip-room inline-flex max-w-full cursor-pointer items-center gap-1 font-medium transition-colors",
    mobile ? "min-h-7 px-2 text-[11px]" : compact ? "h-5.5 px-1.5 text-[10.5px]" : "h-6 px-2 text-[11px]",
  )

  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)} data-kb-jump-strip>
      {links.slice(0, 6).map((link, i) => {
        const Icon = linkIcon(link.kind)
        if (link.url && (link.kind === "pr" || link.kind === "deliverable" || !link.targetId)) {
          return (
            <a
              key={`${link.kind}-${i}`}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              data-kb-jump={link.kind}
              title={`Open ${link.label}`}
              className={chipClass}
            >
              <Icon className="size-3 shrink-0 opacity-80" />
              <span className="max-w-28 truncate">{link.label}</span>
              <ArrowUpRight className="size-2.5 shrink-0 opacity-70" />
            </a>
          )
        }
        return (
          <button
            key={`${link.kind}-${i}`}
            type="button"
            onClick={() => activate(link)}
            data-kb-jump={link.kind}
            title={`Open ${link.label}`}
            className={chipClass}
          >
            <Icon className="size-3 shrink-0 opacity-80" />
            <span className="max-w-28 truncate">{link.label}</span>
          </button>
        )
      })}
      {handlers.onOpenInFiles && links.some((l) => l.targetId != null && l.targetId !== 1) && (
        <button
          type="button"
          onClick={() => {
            const target = links.find((l) => l.kind === "artifact" && l.targetId)?.targetId
              ?? links.find((l) => l.kind === "room_todos" && l.targetId)?.targetId
              ?? links.find((l) => l.targetId != null && l.targetId !== 1)?.targetId
            handlers.onOpenInFiles?.(target)
          }}
          data-kb-jump="files"
          title="Open in Files"
          className={chipClass}
        >
          <FolderTree className="size-3 shrink-0 opacity-80" />
          <span>Files</span>
        </button>
      )}
    </div>
  )
}

type AdvanceLocalState =
  | { status: "submitting" }
  | { status: "dispatched"; target: string }
  | { status: "saved_unconfirmed" }
  | { status: "uncertain" }

export function GoalCardView({
  goal,
  now,
  onAdvance,
  onGateChoice,
  onDone,
  onPark,
  handlers,
  compact = false,
  inRoomId,
}: {
  goal: BoundaryGoal
  now: number
  onAdvance: (goal: BoundaryGoal) => Promise<AdvanceAck>
  onGateChoice?: (goal: BoundaryGoal, choice: string) => Promise<BoundaryAck>
  onDone?: (goal: BoundaryGoal) => Promise<boolean>
  onPark?: (goal: BoundaryGoal) => Promise<boolean>
  handlers: JumpHandlers
  compact?: boolean
  inRoomId?: number
}) {
  const [advState, setAdvState] = useState<AdvanceLocalState | null>(null)
  const [busyTriage, setBusyTriage] = useState<string | null>(null)
  const [localGate, setLocalGate] = useState<GateChoiceLocalState | null>(null)

  const meta = statusMeta(goal.status, goal.stalledDays)
  const gateView = resolveGatePendingView(localGate, goal.gate?.pending)
  const links = useMemo(
    () =>
      buildFallbackLinks({
        links: goal.links,
        ownerId: goal.ownerId,
        ownerLabel: goal.ownerLabel,
        artifactId: goal.primaryArtifactId,
        artifactTitle: goal.primaryArtifactTitle,
        roomId: goal.roomId,
        roomTitle: goal.roomTitle,
        inRoomId,
        pr: goal.prs?.[0],
        todoId: goal.primaryTodoId,
      }),
    [goal, inRoomId],
  )

  const runAdvance = async () => {
    if (advState?.status === "submitting" || goal.advance.disabledReason) return
    setAdvState({ status: "submitting" })
    try {
      const ack = await onAdvance(goal)
      if (ack.ok) {
        setAdvState(
          ack.dispatched === true
            ? { status: "dispatched", target: goal.advance.targetLabel }
            : { status: "saved_unconfirmed" },
        )
      } else if (ack.uncertain) {
        setAdvState({ status: "uncertain" })
      } else {
        setAdvState(null)
      }
    } catch {
      setAdvState({ status: "uncertain" })
    }
  }

  const runGate = async (choice: string) => {
    if (!onGateChoice || busyTriage) return
    setBusyTriage(`gate:${choice}`)
    setLocalGate({ status: "submitting", choice })
    try {
      const ack = await onGateChoice(goal, choice)
      setLocalGate(gateLocalStateFromAck(choice, ack))
    } finally {
      setBusyTriage(null)
    }
  }

  const runTriage = async (kind: "done" | "park") => {
    const fn = kind === "done" ? onDone : onPark
    if (!fn || busyTriage) return
    setBusyTriage(kind)
    try {
      await fn(goal)
    } finally {
      setBusyTriage(null)
    }
  }

  const lastMoveStr = formatLastMove(goal.lastRealMoveAt, now, goal.lastRealMoveLabel)

  return (
    <article
      data-kb-goal-card={goal.id}
      data-kb-goal-scope={goal.scope}
      data-kb-goal-status={goal.status}
      className={cn(
        "kb-card flex min-w-0 flex-col gap-2 rounded-xl p-3 transition-colors",
        goal.gate && !goal.gate.pending && "kb-card-gate",
        goal.priority && "kb-card-pinned",
      )}
    >
      {/* Goal header: status + title */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={cn("size-2 shrink-0 rounded-full", meta.dot)} />
            <span className={cn("kb-chip text-[10.5px] font-semibold", meta.chip)}>{meta.label}</span>
            {goal.priority && <Star className="kb-pin-icon size-3 shrink-0 fill-current" />}
            {goal.counts.liveWorkers > 0 && (
              <span className="kb-chip kb-chip-blue text-[10.5px] tabular-nums">
                {goal.counts.liveWorkers} running
              </span>
            )}
          </div>
          <h3 className="mt-1 text-sm font-semibold leading-snug text-foreground break-words">
            {goal.title}
          </h3>
        </div>
        {goal.primaryTodoId && (
          <button
            type="button"
            onClick={() => openTodo(goal.primaryTodoId!)}
            title="Open goal record"
            aria-label={`Open ${goal.title}`}
            className="kb-icon-btn inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
          >
            <ArrowUpRight className="size-3.5" />
          </button>
        )}
      </div>

      {/* Outcome (suppressed when identical to title) */}
      {!compact && !outcomeDuplicatesTitle(goal.title, goal.outcome) && (
        <p className="line-clamp-2 text-xs leading-relaxed text-foreground/85">{goal.outcome}</p>
      )}

      {/* Honest last movement + next concrete move + bottleneck */}
      <div className="flex flex-col gap-1 rounded-lg border border-border/60 bg-background/50 px-2.5 py-2 text-xs">
        <div className="flex items-baseline justify-between gap-2">
          <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Last move
          </span>
          <span
            className={cn(
              "min-w-0 truncate text-right text-[11px]",
              goal.status === "stalled" ? "font-medium text-destructive" : "text-muted-foreground",
            )}
            title={lastMoveStr}
          >
            {lastMoveStr}
          </span>
        </div>
        <div className="flex items-start justify-between gap-2">
          <span className="shrink-0 pt-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            Next
          </span>
          <span className="min-w-0 flex-1 text-right leading-snug text-foreground/95 break-words">
            {goal.nextMove.text}
          </span>
        </div>
        {goal.bottleneck && (
          <div className="mt-0.5 flex items-start gap-1.5 rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
            <AlertTriangle className="mt-0.5 size-3 shrink-0" />
            <span className="min-w-0 break-words">{goal.bottleneck}</span>
          </div>
        )}
      </div>

      {/* Inline gate choices (zero modal hop) */}
      {goal.gate && (
        <div className="flex flex-col gap-1.5" data-kb-goal-gate={goal.id}>
          {gateView ? (
            <div
              data-kb-gate-pending
              data-kb-gate-state={gateView.state}
              className="kb-chip kb-chip-blue inline-flex w-fit items-center gap-1.5 px-2 py-1 text-[11px] font-medium"
            >
              {gateView.spinning ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : gateView.state === "dispatched" ? (
                <Check className="size-3" />
              ) : gateView.state === "uncertain" ? (
                <AlertCircle className="size-3" />
              ) : (
                <Clock className="size-3" />
              )}
              <span>{gateView.label}</span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              {goal.gate.choices.map((choice, idx) => (
                <button
                  key={choice}
                  type="button"
                  disabled={busyTriage !== null}
                  onClick={() => void runGate(choice)}
                  data-kb-gate-choice={choice}
                  className={cn(
                    "kb-btn inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs font-semibold transition-colors disabled:opacity-50",
                    choiceToneClass(choice, idx),
                  )}
                >
                  {choice}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Direct 1-tap actuators */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {advState?.status === "dispatched" ? (
            <span
              data-kb-advance-receipt="dispatched"
              className="kb-chip kb-chip-accent inline-flex h-7 items-center gap-1 px-2 text-[11px] font-medium"
            >
              <Check className="size-3" />
              <span>Dispatched to {advState.target}</span>
            </span>
          ) : advState?.status === "saved_unconfirmed" ? (
            <span
              data-kb-advance-receipt="unconfirmed"
              className="kb-chip kb-chip-red inline-flex h-7 items-center gap-1 px-2 text-[11px] font-medium"
            >
              <Clock className="size-3" />
              <span>Saved — dispatch unconfirmed</span>
            </span>
          ) : advState?.status === "uncertain" ? (
            <button
              type="button"
              onClick={() => void runAdvance()}
              data-kb-advance-receipt="uncertain"
              className="kb-btn kb-btn-red inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-semibold"
            >
              <AlertCircle className="size-3" />
              <span>Check board / retry</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={advState?.status === "submitting" || Boolean(goal.advance.disabledReason)}
              onClick={() => void runAdvance()}
              data-kb-advance-goal={goal.id}
              title={
                goal.advance.disabledReason ??
                `Kick ${goal.advance.targetLabel} on next concrete move`
              }
              className="kb-btn kb-btn-primary inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              {advState?.status === "submitting" ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : (
                <Play className="size-3 fill-current" />
              )}
              <span>Advance now</span>
            </button>
          )}
        </div>

        {goal.primaryTodoId && (
          <div className="flex items-center gap-1">
            {onDone && (
              <button
                type="button"
                disabled={busyTriage !== null}
                onClick={() => void runTriage("done")}
                data-kb-goal-done={goal.id}
                title="Mark goal complete"
                className="kb-act inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium"
              >
                <Check className="size-3" />
                <span>Done</span>
              </button>
            )}
            {onPark && goal.status !== "someday" && (
              <button
                type="button"
                disabled={busyTriage !== null}
                onClick={() => void runTriage("park")}
                data-kb-goal-park={goal.id}
                title="Park goal into Someday"
                className="kb-act inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium"
              >
                <EyeOff className="size-3" />
                <span>Park</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Redundant 1-click jump bar (Thread, Primary Artifact, Room Kanban, Topos, Files, PR/Deliverable) */}
      <JumpLinkStrip links={links} handlers={handlers} compact className="border-t border-border/50 pt-2" />
    </article>
  )
}

export function GoalDeck({
  goals,
  now,
  onAdvance,
  onGateChoice,
  onDone,
  onPark,
  handlers,
}: {
  goals: readonly BoundaryGoal[]
  now: number
  onAdvance: (goal: BoundaryGoal) => Promise<AdvanceAck>
  onGateChoice: (goal: BoundaryGoal, choice: string) => Promise<BoundaryAck>
  onDone: (goal: BoundaryGoal) => Promise<boolean>
  onPark: (goal: BoundaryGoal) => Promise<boolean>
  handlers: JumpHandlers
}) {
  const [showParked, setShowParked] = useState(false)
  const [vpW, vpH] = useViewportSize()
  const visual = useVisualIdentity()

  const active = useMemo(() => goals.filter((g) => g.status !== "someday"), [goals])
  const parked = useMemo(() => goals.filter((g) => g.status === "someday"), [goals])
  const visible = showParked ? goals : active

  const gridLayout = useMemo(
    () =>
      evalLogLayout({
        W: vpW,
        H: vpH,
        scale: visual.identity.scale,
        density: visual.identity.density,
        geometry: visual.identity.geometry,
        showFourthLane: false,
        minLaneW: Math.max(320, visual.identity.geometry.minLaneW),
      }),
    [vpW, vpH, visual.identity.scale, visual.identity.density, visual.identity.geometry],
  )

  if (!goals.length) return null

  const needsYou = active.filter((g) => g.status === "needs_you").length
  const inMotion = active.filter((g) => g.status === "in_motion").length
  const stalled = active.filter((g) => g.status === "stalled").length

  return (
    <section aria-label="Goals" data-kb-goal-deck className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xs font-semibold tracking-wider text-foreground uppercase">
            Goals
          </h2>
          <span className="kb-count tabular-nums">{active.length}</span>
          {needsYou > 0 && <span className="kb-chip kb-chip-accent text-[11px] tabular-nums">{needsYou} needs you</span>}
          {inMotion > 0 && <span className="kb-chip kb-chip-blue text-[11px] tabular-nums">{inMotion} moving</span>}
          {stalled > 0 && <span className="kb-chip kb-chip-red text-[11px] tabular-nums">{stalled} stalled</span>}
        </div>
        {parked.length > 0 && (
          <button
            type="button"
            onClick={() => setShowParked((v) => !v)}
            data-kb-toggle-parked-goals
            className="kb-btn kb-btn-ghost inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium"
          >
            <span>{showParked ? "Hide parked" : `Parked ${parked.length}`}</span>
          </button>
        )}
      </div>

      <div
        data-kb-goal-grid
        data-kb-goal-cols={gridLayout.cols}
        style={{
          gridTemplateColumns: `repeat(${gridLayout.cols}, minmax(0, 1fr))`,
          gap: `${gridLayout.laneGap}px`,
        }}
        className="grid min-w-0 items-stretch"
      >
        {visible.map((goal) => (
          <GoalCardView
            key={goal.id}
            goal={goal}
            now={now}
            onAdvance={onAdvance}
            onGateChoice={onGateChoice}
            onDone={onDone}
            onPark={onPark}
            handlers={handlers}
          />
        ))}
      </div>
    </section>
  )
}

export function RoomGoalBanner({
  goal,
  now,
  onAdvance,
  onGateChoice,
  handlers,
  inRoomId,
}: {
  goal: BoundaryGoal
  now: number
  onAdvance: (goal: BoundaryGoal) => Promise<AdvanceAck>
  onGateChoice: (goal: BoundaryGoal, choice: string) => Promise<BoundaryAck>
  handlers: JumpHandlers
  inRoomId?: number
}) {
  return (
    <div data-kb-room-goal={goal.id}>
      <GoalCardView
        goal={goal}
        now={now}
        onAdvance={onAdvance}
        onGateChoice={onGateChoice}
        handlers={handlers}
        compact
        inRoomId={inRoomId ?? goal.roomId}
      />
    </div>
  )
}
