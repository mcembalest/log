// Apple-clean Card Inspector Modal (progressive discovery for any Kanban card).
// Keeps the board quiet at rest while giving 1-click access to details, actions, and jumps here.
import { useEffect, useMemo, useState } from "react"
import {
  AlertCircle,
  ArrowUpRight,
  Ban,
  Check,
  Clock,
  EyeOff,
  FileText,
  Folder,
  FolderTree,
  GitPullRequest,
  LoaderCircle,
  MessageSquare,
  Network,
  Play,
  RotateCcw,
  Star,
} from "lucide-react"
import { openArtifact } from "@/components/ArtifactCard"
import { openTodo } from "@/components/TodoModal"
import { buildFallbackLinks } from "@/components/todos/GoalDeck"
import { TodosModalFrame } from "@/components/todos/TodosModalFrame"
import { openFile } from "@/lib/files"
import { openModal } from "@/lib/modals"
import {
  gateLocalStateFromAck,
  resolveGatePendingView,
  type AdvanceAck,
  type BoundaryAck,
  type BoundaryCard,
  type BoundaryJumpLink,
  type GateChoiceLocalState,
  type ServerCardAction,
  type TriageAction,
} from "@/lib/todos-boundary"
import { cn } from "@/lib/utils"

const LANE_LABEL: Record<string, string> = {
  your_move: "Your Move",
  in_motion: "In Motion",
  ready_for_review: "Ready for Review",
  interior: "Interior",
  shipped: "Shipped",
  your_review: "Your Review",
  queued: "Queued",
  pruned: "Pruned",
}

function linkIcon(kind: BoundaryJumpLink["kind"]) {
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
    default:
      return ArrowUpRight
  }
}

function formatRelativeTime(at: number | null | undefined, now: number): string | undefined {
  if (!at || at <= 0) return undefined
  const mins = Math.max(0, Math.floor((now - at) / 60_000))
  if (mins < 2) return "Just now"
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 48) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  return `${days}d ago`
}

export function CardInspectorModal({
  card,
  mode,
  now,
  onClose,
  onGateChoice,
  onTriage,
  onAdvance,
  onZoomRoom,
  onOpenToposRoom,
  onOpenInFiles,
}: {
  card: BoundaryCard | null
  mode: "system" | "room"
  now: number
  onClose: () => void
  onGateChoice: (card: BoundaryCard, choice: string) => Promise<BoundaryAck>
  onTriage: (card: BoundaryCard, action: TriageAction) => Promise<boolean>
  onAdvance?: (card: BoundaryCard) => Promise<AdvanceAck>
  onZoomRoom?: (roomId: number) => void
  onOpenToposRoom?: (roomId: number) => void
  onOpenInFiles?: (targetId?: number) => void
}) {
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [localGate, setLocalGate] = useState<GateChoiceLocalState | null>(null)
  const [advState, setAdvState] = useState<"idle" | "dispatched" | "unconfirmed" | "uncertain">("idle")

  useEffect(() => {
    setBusyAction(null)
    setLocalGate(null)
    setAdvState("idle")
  }, [card?.id])

  const jumpLinks = useMemo(() => {
    if (!card) return []
    return buildFallbackLinks({
      links: card.links,
      ownerId: card.ownerId,
      ownerLabel: card.ownerTitle,
      artifactId: card.artifactId,
      roomId: card.roomId,
      roomTitle: card.roomTitle,
      inRoomId: mode === "room" ? card.roomId : undefined,
      pr: card.pr,
      todoId: card.todoId,
    })
  }, [card, mode])

  if (!card) return null

  const actions = card.allowedActions
  const canDo = (a: ServerCardAction) => !actions || actions.includes(a)
  const isInterior = card.lane === "interior" || card.lane === "pruned"
  const isShipped = card.lane === "shipped"
  const isReview = card.lane === "ready_for_review" || card.lane === "your_review"
  const isQueued = card.lane === "queued"
  const canZoom = mode === "system" && Boolean(card.zoomable && card.roomId && onZoomRoom)
  const canAdvance = Boolean(onAdvance && !isShipped && !isInterior && canDo("advance"))
  const gateView = resolveGatePendingView(localGate, card.gate?.pending)
  const lastMoveText = formatRelativeTime(card.lastRealMoveAt ?? card.at, now)
  const showSummary = Boolean(card.summary && card.summary !== card.title)

  const runTriage = async (action: TriageAction, closeAfter = false) => {
    if (busyAction) return
    setBusyAction(action)
    try {
      const ok = await onTriage(card, action)
      if (ok && closeAfter) onClose()
    } finally {
      setBusyAction(null)
    }
  }

  const runGate = async (choice: string) => {
    if (busyAction) return
    setBusyAction(`gate:${choice}`)
    setLocalGate({ status: "submitting", choice })
    try {
      const ack = await onGateChoice(card, choice)
      setLocalGate(gateLocalStateFromAck(choice, ack))
    } finally {
      setBusyAction(null)
    }
  }

  const runAdvance = async () => {
    if (!onAdvance || busyAction) return
    setBusyAction("advance")
    try {
      const ack = await onAdvance(card)
      if (ack.ok) {
        setAdvState(ack.dispatched === true ? "dispatched" : "unconfirmed")
      } else if (ack.uncertain) {
        setAdvState("uncertain")
      }
    } catch {
      setAdvState("uncertain")
    } finally {
      setBusyAction(null)
    }
  }

  const openJump = (link: BoundaryJumpLink) => {
    onClose()
    if (link.kind === "thread" && link.targetId != null) {
      openArtifact(link.targetId)
      return
    }
    if (link.kind === "artifact" && link.targetId != null) {
      openArtifact(link.targetId)
      return
    }
    if (link.kind === "room_todos" && link.targetId != null) {
      if (onZoomRoom) onZoomRoom(link.targetId)
      else openModal({ kind: "todos", roomId: link.targetId })
      return
    }
    if (link.kind === "room_topos" && link.targetId != null) {
      if (onOpenToposRoom) onOpenToposRoom(link.targetId)
      else openModal({ kind: "topos", tab: "organigram", roomId: link.targetId })
      return
    }
    if (link.kind === "todo" && link.todoId) {
      openTodo(link.todoId)
      return
    }
    if (link.path) {
      openFile(link.path)
      return
    }
    if (link.targetId != null) openArtifact(link.targetId)
    else if (link.todoId) openTodo(link.todoId)
  }

  const subtitleParts: string[] = []
  if (LANE_LABEL[card.lane]) subtitleParts.push(LANE_LABEL[card.lane])
  if (card.roomTitle) subtitleParts.push(card.roomTitle)
  else if (card.ownerTitle) subtitleParts.push(card.ownerTitle)
  if (card.todoId) subtitleParts.push(card.todoId)

  const pinButton =
    !isShipped && !isInterior && (card.priority ? canDo("unpin") : canDo("pin")) ? (
      <button
        type="button"
        disabled={busyAction !== null}
        onClick={() => void runTriage(card.priority ? "unpin" : "pin")}
        data-kb-action={card.priority ? "unpin" : "pin"}
        title={card.priority ? "Unpin" : "Pin to top"}
        aria-label={card.priority ? "Unpin" : "Pin to top"}
        className={cn(
          "inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-muted/70",
          card.priority ? "kb-pin-icon" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <Star className={cn("size-4", card.priority && "fill-current")} />
      </button>
    ) : null

  return (
    <TodosModalFrame
      open
      onClose={onClose}
      title={card.title}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {subtitleParts.map((part, i) => (
            <span
              key={`${part}-${i}`}
              className={cn(part === card.todoId && "font-mono text-[11px]")}
            >
              {part}
            </span>
          ))}
          {card.due && <span className="text-foreground/80">Due {card.due}</span>}
        </span>
      }
      headerActions={pinButton}
      size="md"
      testId={`card-inspector:${card.id}`}
    >
      <div className="flex flex-col gap-4">
        {/* Core context: calm key-value clarity, zero redundant chrome */}
        {(showSummary || lastMoveText || (card.metrics && card.metrics.length > 0)) && (
          <div className="flex flex-col gap-2.5 rounded-xl border border-border/60 bg-muted/25 p-3.5 text-[13px]">
            {showSummary && (
              <p className="leading-relaxed text-foreground/90">{card.summary}</p>
            )}
            {card.metrics && card.metrics.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {card.metrics.map((m, i) => (
                  <span
                    key={`${m.label}-${m.value}-${i}`}
                    className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/70 px-2 py-0.5 text-[11px] text-muted-foreground"
                  >
                    {m.label && m.label.toLowerCase() !== "room" && m.label.toLowerCase() !== "age" && (
                      <span className="opacity-70">{m.label}</span>
                    )}
                    <span className="font-medium text-foreground/85 tabular-nums">{m.value}</span>
                  </span>
                ))}
              </div>
            )}
            {lastMoveText && (
              <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-2 text-xs text-muted-foreground">
                <span>Last activity</span>
                <span className="tabular-nums">{lastMoveText}</span>
              </div>
            )}
          </div>
        )}

        {/* Decision gate (when present) */}
        {card.gate && (
          <div
            data-kb-inspector-gate={card.id}
            className="flex flex-col gap-2.5 rounded-xl border border-amber-500/35 bg-amber-500/8 p-3.5"
          >
            <div className="text-[13px] leading-snug font-medium text-foreground">
              {card.gate.question}
            </div>
            {card.gate.retry && (
              <div className="text-xs text-destructive">
                Attempt {card.gate.retry.n}: {card.gate.retry.why}
              </div>
            )}
            {gateView ? (
              <div
                data-kb-gate-pending
                data-kb-gate-state={gateView.state}
                className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-border/70 bg-background/80 px-2.5 py-1.5 text-xs font-medium text-foreground"
              >
                {gateView.spinning ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : gateView.state === "dispatched" ? (
                  <Check className="size-3.5 text-emerald-500" />
                ) : gateView.state === "uncertain" ? (
                  <AlertCircle className="size-3.5 text-destructive" />
                ) : (
                  <Clock className="size-3.5" />
                )}
                <span>{gateView.label}</span>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {card.gate.choices.map((choice, idx) => (
                  <button
                    key={choice}
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runGate(choice)}
                    data-kb-gate-choice={choice}
                    className={cn(
                      "kb-btn inline-flex h-8 cursor-pointer items-center rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50",
                      idx === 0 ? "kb-btn-primary" : "kb-btn-ghost",
                    )}
                  >
                    {choice}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Expanded details / caveats */}
        {card.details && (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">Details</span>
            <div className="max-h-52 overflow-y-auto rounded-xl border border-border/50 bg-muted/20 p-3 text-xs leading-relaxed whitespace-pre-wrap text-foreground/85">
              {card.details}
            </div>
          </div>
        )}

        {/* Room summary breakdown */}
        {card.roomSummary && (
          <div className="grid grid-cols-4 gap-2 text-center">
            {[
              { label: "Shipped", value: card.roomSummary.shipped },
              { label: "Review", value: card.roomSummary.yourReview },
              { label: "Queued", value: card.roomSummary.queued },
              { label: "Pruned", value: card.roomSummary.pruned },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-border/50 bg-muted/20 px-2 py-2"
              >
                <div className="text-sm font-semibold tabular-nums text-foreground">{stat.value}</div>
                <div className="text-[11px] text-muted-foreground">{stat.label}</div>
              </div>
            ))}
          </div>
        )}

        {/* Primary & secondary actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3.5">
          <div className="flex flex-wrap items-center gap-2">
            {canAdvance && (
              advState === "dispatched" ? (
                <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  <Check className="size-3.5" />
                  <span>Dispatched</span>
                </span>
              ) : advState === "unconfirmed" ? (
                <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 text-xs font-medium text-destructive">
                  <Clock className="size-3.5" />
                  <span>Saved, dispatch unconfirmed</span>
                </span>
              ) : advState === "uncertain" ? (
                <button
                  type="button"
                  onClick={() => void runAdvance()}
                  className="kb-btn kb-btn-red inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
                >
                  <AlertCircle className="size-3.5" />
                  <span>Retry dispatch</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void runAdvance()}
                  data-kb-action="advance"
                  className="kb-btn kb-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-xs font-semibold transition-opacity disabled:opacity-50"
                >
                  {busyAction === "advance" ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <Play className="size-3 fill-current" />
                  )}
                  <span>Advance now</span>
                </button>
              )
            )}

            {isReview && canDo("dismiss_review") && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runTriage("dismiss_review", true)}
                data-kb-action="dismiss_review"
                className={cn(
                  "kb-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors disabled:opacity-50",
                  canAdvance ? "kb-btn-ghost" : "kb-btn-primary",
                )}
              >
                <Check className="size-3.5" />
                <span>Mark reviewed</span>
              </button>
            )}

            {isQueued && canDo("start") && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runTriage("start", true)}
                data-kb-action="start"
                className="kb-btn kb-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
              >
                <Play className="size-3 fill-current" />
                <span>Start</span>
              </button>
            )}

            {isInterior && canDo("reopen") && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runTriage("restore", true)}
                data-kb-action="restore"
                className="kb-btn kb-btn-primary inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
              >
                <RotateCcw className="size-3.5" />
                <span>Restore to board</span>
              </button>
            )}

            {!isInterior && !isShipped && !isReview && !isQueued && canDo("done") && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runTriage("done", true)}
                data-kb-action="done"
                className="kb-btn kb-btn-ghost inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-medium"
              >
                <Check className="size-3.5" />
                <span>Done</span>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {!isShipped && !isInterior && !isReview && canDo("quiet") && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runTriage("quiet", true)}
                data-kb-action="quiet"
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
              >
                <EyeOff className="size-3.5" />
                <span>Quiet</span>
              </button>
            )}
            {!isShipped && !isInterior && canDo("wont_do") && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runTriage("wont_do", true)}
                data-kb-action="wont_do"
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
              >
                <Ban className="size-3.5" />
                <span>Won&apos;t do</span>
              </button>
            )}
          </div>
        </div>

        {/* Direct 1-click jumps (organized cleanly inside the modal, zero board clutter) */}
        {(jumpLinks.length > 0 || canZoom || card.reviewPath || card.pr?.url || card.roomId || card.todoId) && (
          <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
            <span className="text-[11px] font-medium text-muted-foreground">Open in</span>
            <div className="flex flex-wrap items-center gap-1.5" data-kb-inspector-links>
              {canZoom && card.roomId && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onZoomRoom?.(card.roomId!)
                  }}
                  data-kb-zoom-btn={card.roomId}
                  className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                >
                  <Folder className="size-3.5 opacity-75" />
                  <span>{card.roomTitle ? `${card.roomTitle} board` : "Folder board"}</span>
                </button>
              )}
              {jumpLinks
                .filter((l) => !(canZoom && l.kind === "room_todos" && l.targetId === card.roomId))
                .map((link, i) => {
                  const Icon = linkIcon(link.kind)
                  if (link.url && (link.kind === "pr" || link.kind === "deliverable" || !link.targetId)) {
                    return (
                      <a
                        key={`${link.kind}-${i}`}
                        href={link.url}
                        target="_blank"
                        rel="noreferrer"
                        className="kb-btn kb-btn-ghost inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                      >
                        <Icon className="size-3.5 opacity-75" />
                        <span>{link.label}</span>
                        <ArrowUpRight className="size-3 opacity-60" />
                      </a>
                    )
                  }
                  return (
                    <button
                      key={`${link.kind}-${i}`}
                      type="button"
                      onClick={() => openJump(link)}
                      className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                    >
                      <Icon className="size-3.5 opacity-75" />
                      <span>{link.label}</span>
                    </button>
                  )
                })}
              {card.reviewPath && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    openFile(card.reviewPath!)
                  }}
                  className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                >
                  <FileText className="size-3.5 opacity-75" />
                  <span>File</span>
                </button>
              )}
              {card.roomId && onOpenInFiles && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenInFiles(card.artifactId ?? card.roomId!)
                  }}
                  className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                >
                  <FolderTree className="size-3.5 opacity-75" />
                  <span>Files</span>
                </button>
              )}
              {card.todoId && !jumpLinks.some((l) => l.kind === "todo" && l.todoId === card.todoId) && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    openTodo(card.todoId!)
                  }}
                  className="kb-btn kb-btn-ghost inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium"
                >
                  <ArrowUpRight className="size-3.5 opacity-75" />
                  <span>Full record</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </TodosModalFrame>
  )
}
