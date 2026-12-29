// Single Fractal Kanban card with inline gate choices, 1-tap triage, room zoom,
// direct thread/artifact jump, and click-to-expand progressive disclosure.
// All interactive controls are clean siblings (zero nested buttons/links).
import { useState } from "react"
import {
  AlertCircle,
  ArrowUpRight,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  EyeOff,
  Folder,
  FolderTree,
  LoaderCircle,
  Play,
  RotateCcw,
  Star,
} from "lucide-react"
import { openArtifact } from "@/components/ArtifactCard"
import { openTodo } from "@/components/TodoModal"
import { openFile } from "@/lib/files"
import {
  gateLocalStateFromAck,
  resolveGatePendingView,
  type AdvanceAck,
  type BoundaryAck,
  type BoundaryCard,
  type BoundaryMetricTone,
  type GateChoiceLocalState,
  type ServerCardAction,
  type TriageAction,
} from "@/lib/todos-boundary"
import { buildFallbackLinks, JumpLinkStrip } from "@/components/todos/GoalDeck"
import { cn } from "@/lib/utils"

const DESTRUCTIVE_CHOICE_RE = /^(drop|reject|no|cancel|stop|delete|dismiss|won'?t do|skip)/i
const SECONDARY_BLUE_CHOICE_RE = /^(cap|defer|later|someday|wait|park|hold|after)/i

function choiceToneClass(label: string, index: number): string {
  if (DESTRUCTIVE_CHOICE_RE.test(label.trim())) return "kb-btn-red"
  if (index === 0) return "kb-btn-primary"
  if (SECONDARY_BLUE_CHOICE_RE.test(label.trim())) return "kb-btn-blue"
  return "kb-btn-ghost"
}

function chipToneClass(tone: BoundaryMetricTone | undefined): string {
  switch (tone) {
    case "accent":
      return "kb-chip-accent"
    case "blue":
      return "kb-chip-blue"
    case "red":
      return "kb-chip-red"
    default:
      return "kb-chip-neutral"
  }
}

export function BoundaryCardView({
  card,
  mode,
  onGateChoice,
  onTriage,
  onAdvance,
  onZoomRoom,
  onOpenToposRoom,
  onOpenInFiles,
}: {
  card: BoundaryCard
  mode: "system" | "room"
  onGateChoice: (card: BoundaryCard, choice: string) => Promise<BoundaryAck>
  onTriage: (card: BoundaryCard, action: TriageAction) => Promise<boolean>
  onAdvance?: (card: BoundaryCard) => Promise<AdvanceAck>
  onZoomRoom?: (roomId: number) => void
  onOpenToposRoom?: (roomId: number) => void
  onOpenInFiles?: (targetId?: number) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [localGate, setLocalGate] = useState<GateChoiceLocalState | null>(null)
  const [advancedState, setAdvancedState] = useState<"dispatched" | "unconfirmed" | null>(null)

  const gateView = resolveGatePendingView(localGate, card.gate?.pending)
  const hasDetails = Boolean(card.details || card.gate?.retry || card.pr || card.todoId || card.roomSummary || card.reviewPath || card.commit)
  const isInterior = card.lane === "interior" || card.lane === "pruned"
  const isReview = card.lane === "ready_for_review" || card.lane === "your_review"
  const isQueued = card.lane === "queued"
  const isShipped = card.lane === "shipped"
  const canDo = (a: ServerCardAction) => !card.allowedActions || card.allowedActions.includes(a)

  const runGate = async (choice: string) => {
    if (busyAction || gateView) return
    setBusyAction(`gate:${choice}`)
    setLocalGate({ status: "submitting", choice })
    const ack = await onGateChoice(card, choice)
    setBusyAction(null)
    setLocalGate(gateLocalStateFromAck(choice, ack))
  }

  const runTriage = async (action: TriageAction) => {
    if (busyAction) return
    setBusyAction(action)
    await onTriage(card, action)
    setBusyAction(null)
  }

  const runAdvance = async () => {
    if (!onAdvance || busyAction) return
    setBusyAction("advance")
    try {
      const ack = await onAdvance(card)
      if (ack.ok) setAdvancedState(ack.dispatched === true ? "dispatched" : "unconfirmed")
    } finally {
      setBusyAction(null)
    }
  }

  const jumpTargetId = card.artifactId ?? card.ownerId
  const canZoom = Boolean(mode === "system" && card.zoomable && card.roomId && onZoomRoom)
  const jumpLinks = buildFallbackLinks({
    links: card.links,
    ownerId: card.ownerId,
    ownerLabel: card.ownerTitle,
    artifactId: card.artifactId,
    roomId: canZoom ? card.roomId : undefined,
    roomTitle: card.roomTitle,
    inRoomId: mode === "room" ? card.roomId : undefined,
    pr: card.pr,
    reviewPath: card.reviewPath,
    todoId: card.todoId,
  })
  const canAdvance = Boolean(
    onAdvance &&
      !isShipped &&
      !isInterior &&
      !isReview &&
      !card.gate &&
      (card.todoId || card.ownerId || card.roomId) &&
      (!card.allowedActions || card.allowedActions.includes("advance") || card.allowedActions.includes("start")),
  )

  // Omit duplicate Room metric chip when we already render a dedicated zoomable Room chip.
  const visibleMetrics = (card.metrics ?? []).filter(
    (m) => !(canZoom && m.label.toLowerCase() === "room" && m.value === card.roomTitle),
  )

  return (
    <article
      data-kb-card={card.id}
      data-kb-kind={card.kind}
      data-kb-lane={card.lane}
      data-kb-priority={card.priority ? "true" : undefined}
      className={cn(
        "kb-card group flex flex-col gap-2 rounded-lg p-2.5 transition-colors",
        card.gate && !gateView && "kb-card-gate",
        card.priority && "kb-card-pinned",
      )}
    >
      {/* Header disclosure trigger (sibling to all action buttons below) */}
      <div className="flex items-start gap-1.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          data-kb-card-toggle={card.id}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-1.5 text-left focus:outline-none"
        >
          <span className="mt-0.5 shrink-0 text-muted-foreground">
            {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-[13px] leading-snug font-semibold text-foreground">
              {card.priority && (
                <Star
                  aria-label="Pinned"
                  className="kb-pin-icon mr-1 inline size-3 shrink-0 fill-current align-[-1.5px]"
                />
              )}
              {card.title}
            </span>
            {card.summary && (
              <span className="mt-0.5 line-clamp-2 block text-xs leading-snug text-muted-foreground">
                {card.summary}
              </span>
            )}
          </span>
        </button>

        {jumpTargetId && (
          <button
            type="button"
            onClick={() => openArtifact(jumpTargetId)}
            data-kb-jump-owner={jumpTargetId}
            title={card.ownerTitle ? `Open ${card.ownerTitle}` : "Open owning thread"}
            aria-label={card.ownerTitle ? `Open ${card.ownerTitle}` : "Open owning thread"}
            className="kb-icon-btn inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowUpRight className="size-3.5" />
          </button>
        )}
      </div>

      {/* Structured metric chips (zero middot chains) */}
      {(canZoom || visibleMetrics.length > 0 || card.ownerTitle) && (
        <div className="flex flex-wrap items-center gap-1 pl-5">
          {canZoom && card.roomId && (
            <button
              type="button"
              onClick={() => onZoomRoom?.(card.roomId!)}
              data-kb-zoom-room={card.roomId}
              title={`Zoom into ${card.roomTitle ?? "folder"} Kanban`}
              className="kb-chip kb-chip-room inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium transition-colors"
            >
              <Folder className="size-2.5 shrink-0" />
              <span className="max-w-28 truncate">{card.roomTitle ?? `Folder ${card.roomId}`}</span>
            </button>
          )}
          {!canZoom && card.ownerTitle && card.ownerTitle !== card.roomTitle && (
            <span className="kb-chip kb-chip-neutral inline-flex items-center text-[11px]">
              <span className="max-w-28 truncate">{card.ownerTitle}</span>
            </span>
          )}
          {visibleMetrics.map((m, i) => (
            <span
              key={`${m.label}-${m.value}-${i}`}
              className={cn("kb-chip inline-flex items-center gap-1 text-[11px]", chipToneClass(m.tone))}
            >
              {m.label && m.label.toLowerCase() !== "room" && m.label.toLowerCase() !== "age" && (
                <span className="opacity-70">{m.label}</span>
              )}
              <span className="font-medium tabular-nums">{m.value}</span>
            </span>
          ))}
        </div>
      )}

      {/* Inline gate choices directly on the card (no forced nested modal) */}
      {card.gate && (
        <div className="flex flex-col gap-1.5 pl-5" data-kb-gate-box={card.id}>
          {gateView ? (
            <div
              data-kb-gate-pending
              data-kb-gate-state={gateView.state}
              className={cn(
                "kb-chip inline-flex w-fit items-center gap-1.5 px-2 py-1 text-[11px] font-medium",
                chipToneClass(gateView.tone),
              )}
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
              {card.gate.choices.map((choice, idx) => (
                <button
                  key={choice}
                  type="button"
                  disabled={busyAction !== null}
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

      {/* Progressive disclosure panel (click card title/chevron to expand details & caveats) */}
      {expanded && hasDetails && (
        <div
          data-kb-card-details={card.id}
          className="kb-details ml-5 flex flex-col gap-2 rounded-md p-2 text-xs leading-relaxed text-muted-foreground"
        >
          {card.gate?.retry && (
            <div className="kb-chip kb-chip-red w-fit text-[11px]">
              Attempt {card.gate.retry.n}: {card.gate.retry.why}
            </div>
          )}
          {card.details && <div className="whitespace-pre-wrap text-foreground/90">{card.details}</div>}
          {card.roomSummary && (
            <div className="flex flex-wrap gap-1.5">
              <span className="kb-chip kb-chip-accent text-[11px]">Shipped {card.roomSummary.shipped}</span>
              <span className="kb-chip kb-chip-blue text-[11px]">Review {card.roomSummary.yourReview}</span>
              <span className="kb-chip kb-chip-neutral text-[11px]">Queued {card.roomSummary.queued}</span>
              <span className="kb-chip kb-chip-neutral text-[11px]">Pruned {card.roomSummary.pruned}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {card.reviewPath && (
              <button
                type="button"
                onClick={() => openFile(card.reviewPath!)}
                data-kb-open-file={card.reviewPath}
                className="kb-link inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium"
              >
                <span>Open file</span>
                <ArrowUpRight className="size-3" />
              </button>
            )}
            {card.todoId && (
              <button
                type="button"
                onClick={() => openTodo(card.todoId!)}
                data-kb-open-record={card.todoId}
                className="kb-link inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium"
              >
                <span>Open full record</span>
                <ArrowUpRight className="size-3" />
              </button>
            )}
            {card.roomId && onOpenInFiles && (
              <button
                type="button"
                onClick={() => onOpenInFiles(card.artifactId ?? card.roomId!)}
                data-kb-open-files={card.artifactId ?? card.roomId}
                className="kb-link inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium"
              >
                <FolderTree className="size-3" />
                <span>Show in Files</span>
              </button>
            )}
            {card.pr?.url && (
              <a
                href={card.pr.url}
                target="_blank"
                rel="noreferrer"
                className="kb-link inline-flex items-center gap-1 text-[11px] font-medium"
              >
                <span>PR #{card.pr.number}</span>
                <ArrowUpRight className="size-3" />
              </a>
            )}
          </div>
        </div>
      )}

      {/* Direct 1-click jump strip (Thread, Artifact, Room, Topos, Files, PR/Deliverable) */}
      {jumpLinks.length > 0 && (
        <JumpLinkStrip
          links={jumpLinks}
          handlers={{ onZoomRoom, onOpenToposRoom, onOpenInFiles }}
          compact
          className="pl-5"
        />
      )}

      {/* Direct-manipulation triage strip */}
      <div className="flex flex-wrap items-center justify-between gap-1 pl-5 pt-0.5">
        <div className="flex flex-wrap items-center gap-1">
          {canAdvance && (
            advancedState === "dispatched" ? (
              <span className="kb-chip kb-chip-accent inline-flex h-6 items-center gap-1 px-1.5 text-[10.5px] font-medium">
                <Check className="size-3" />
                <span>Advanced</span>
              </span>
            ) : advancedState === "unconfirmed" ? (
              <span className="kb-chip kb-chip-red inline-flex h-6 items-center gap-1 px-1.5 text-[10.5px] font-medium">
                <Clock className="size-3" />
                <span>Unconfirmed</span>
              </span>
            ) : (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void runAdvance()}
                data-kb-action="advance"
                title="Kick owning thread on next concrete move"
                className="kb-act kb-act-accent inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors"
              >
                {busyAction === "advance" ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : (
                  <Play className="size-2.5 fill-current" />
                )}
                <span>Advance</span>
              </button>
            )
          )}
          {!isInterior && !isShipped && !isReview && !isQueued && canDo("done") && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runTriage("done")}
              data-kb-action="done"
              title="Check off as done"
              className="kb-act inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors"
            >
              <Check className="size-3" />
              <span>Done</span>
            </button>
          )}

          {isReview && canDo("dismiss_review") && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runTriage("dismiss_review")}
              data-kb-action="dismiss_review"
              title="Mark reviewed and dismiss from boundary"
              className="kb-act kb-act-accent inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors"
            >
              <Check className="size-3" />
              <span>Dismiss</span>
            </button>
          )}

          {isQueued && canDo("start") && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runTriage("start")}
              data-kb-action="start"
              title="Kick off this queued option now"
              className="kb-act kb-act-accent inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors"
            >
              <Play className="size-2.5 fill-current" />
              <span>Start</span>
            </button>
          )}

          {isInterior && canDo("reopen") && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runTriage("restore")}
              data-kb-action="restore"
              title="Restore back to the active boundary"
              className="kb-act kb-act-accent inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors"
            >
              <RotateCcw className="size-3" />
              <span>Restore</span>
            </button>
          )}

          {!isShipped && !isInterior && (card.priority ? canDo("unpin") : canDo("pin")) && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runTriage(card.priority ? "unpin" : "pin")}
              data-kb-action={card.priority ? "unpin" : "pin"}
              title={card.priority ? "Unpin" : "Pin to top"}
              className={cn(
                "kb-act inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors",
                card.priority && "kb-act-on",
              )}
            >
              <Star className={cn("size-3", card.priority && "fill-current")} />
              <span>{card.priority ? "Pinned" : "Pin"}</span>
            </button>
          )}

          {!isShipped && !isInterior && !isReview && canDo("quiet") && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runTriage("quiet")}
              data-kb-action="quiet"
              title="Move off the boundary into Interior"
              className="kb-act inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors"
            >
              <EyeOff className="size-3" />
              <span>Quiet</span>
            </button>
          )}

          {!isShipped && !isInterior && canDo("wont_do") && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runTriage("wont_do")}
              data-kb-action="wont_do"
              title="Move to Won't Do"
              className="kb-act kb-act-red inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors"
            >
              <Ban className="size-3" />
              <span>Won&apos;t do</span>
            </button>
          )}
        </div>

        {canZoom && card.roomId && (
          <button
            type="button"
            onClick={() => onZoomRoom?.(card.roomId!)}
            data-kb-zoom-btn={card.roomId}
            className="kb-act inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1.5 text-[11px] font-medium transition-colors"
            title={`Zoom into ${card.roomTitle ?? "folder"} board`}
          >
            <span>Board</span>
            <ChevronRight className="size-3" />
          </button>
        )}
      </div>
    </article>
  )
}
