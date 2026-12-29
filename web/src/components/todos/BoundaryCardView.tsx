// Ultra-clean Kanban card for #todos (Apple elegance + progressive discovery):
// - At rest: crisp title, one quiet metadata line (context · slug · cue), and inline gate buttons only when a decision waits.
// - Clicking the card opens CardInspectorModal with full details, actions, and 1-click jumps.
import { useState } from "react"
import { AlertCircle, Check, ChevronRight, Clock, LoaderCircle, Star } from "lucide-react"
import {
  gateLocalStateFromAck,
  resolveGatePendingView,
  type AdvanceAck,
  type BoundaryAck,
  type BoundaryCard,
  type GateChoiceLocalState,
  type ServerCardAction,
  type TriageAction,
} from "@/lib/todos-boundary"
import { cn } from "@/lib/utils"

function choiceToneClass(choice: string, index: number): string {
  const lower = choice.toLowerCase()
  if (lower.includes("skip") || lower.includes("drop") || lower.includes("cancel") || lower.includes("no")) {
    return "kb-btn-ghost"
  }
  if (index === 0) return "kb-btn-primary"
  return "kb-btn-ghost"
}

function compactMetaCue(card: BoundaryCard): string | undefined {
  if (card.due) return `Due ${card.due}`
  if (card.pr) return `PR #${card.pr.number}`
  // Pick at most one meaningful concise metric (skip redundant room or boilerplate labels).
  const metrics = card.metrics ?? []
  for (const m of metrics) {
    const lbl = m.label.toLowerCase()
    if (lbl === "room" && m.value === card.roomTitle) continue
    if (m.value && m.value !== card.title) return m.value
  }
  if (card.summary && card.kind === "room_motion" && card.summary !== card.title && card.summary !== "Recently active") {
    return card.summary
  }
  return undefined
}

export function BoundaryCardView({
  card,
  mode,
  onInspect,
  onGateChoice,
  onTriage,
  onZoomRoom,
}: {
  card: BoundaryCard
  mode: "system" | "room"
  onInspect?: (card: BoundaryCard) => void
  onGateChoice: (card: BoundaryCard, choice: string) => Promise<BoundaryAck>
  onTriage: (card: BoundaryCard, action: TriageAction) => Promise<boolean>
  onAdvance?: (card: BoundaryCard) => Promise<AdvanceAck>
  onZoomRoom?: (roomId: number) => void
  onOpenToposRoom?: (roomId: number) => void
  onOpenInFiles?: (targetId?: number) => void
}) {
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [localGate, setLocalGate] = useState<GateChoiceLocalState | null>(null)

  const actions = card.allowedActions
  const canDo = (a: ServerCardAction) => !actions || actions.includes(a)
  const isReview = card.lane === "ready_for_review" || card.lane === "your_review"
  const canZoom = mode === "system" && Boolean(card.zoomable && card.roomId && onZoomRoom)
  const gateView = resolveGatePendingView(localGate, card.gate?.pending)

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

  const runDismiss = async () => {
    if (busyAction) return
    setBusyAction("dismiss_review")
    try {
      await onTriage(card, "dismiss_review")
    } finally {
      setBusyAction(null)
    }
  }

  const placeLabel =
    card.roomTitle && card.roomTitle !== card.title
      ? card.roomTitle
      : card.ownerTitle && card.ownerTitle !== card.title
        ? card.ownerTitle
        : undefined
  const cue = compactMetaCue(card)
  const isLiveRunning = (card.metrics ?? []).some(
    (m) => m.tone === "blue" && /running|active turn|live/i.test(`${m.label} ${m.value}`),
  )

  return (
    <article
      data-kb-card={card.id}
      data-kb-kind={card.kind}
      data-kb-lane={card.lane}
      data-kb-priority={card.priority ? "true" : undefined}
      className={cn(
        "kb-card group relative flex flex-col gap-2.5 rounded-xl px-3.5 py-3 transition-[border-color,background-color,box-shadow] duration-150",
        card.gate && !gateView && "kb-card-gate",
        card.priority && "kb-card-pinned",
      )}
    >
      {/* Main clickable card surface → progressive discovery into CardInspectorModal */}
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={() => onInspect?.(card)}
          data-kb-card-toggle={card.id}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left focus:outline-none"
        >
          <span className="line-clamp-2 text-[13.5px] leading-snug font-medium text-foreground">
            {isLiveRunning && (
              <span
                aria-label="Running"
                className="mr-1.5 inline-block size-1.5 rounded-full bg-sky-500 align-[1px]"
              />
            )}
            {card.priority && (
              <Star
                aria-label="Pinned"
                className="kb-pin-icon mr-1 inline size-3 shrink-0 fill-current align-[-1.5px]"
              />
            )}
            {card.title}
          </span>

          {(placeLabel || card.todoId || cue) && (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-muted-foreground">
              {placeLabel && <span className="max-w-36 truncate">{placeLabel}</span>}
              {card.todoId && (
                <span className="font-mono text-[10.5px] opacity-75">{card.todoId}</span>
              )}
              {cue && (
                <span className="max-w-44 truncate text-muted-foreground/85">{cue}</span>
              )}
            </span>
          )}
        </button>

        {/* Single quiet contextual affordance on hover */}
        {isReview && canDo("dismiss_review") ? (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={(e) => {
              e.stopPropagation()
              void runDismiss()
            }}
            data-kb-action="dismiss_review"
            title="Mark reviewed"
            aria-label="Mark reviewed"
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground/70 opacity-75 transition-all hover:bg-muted/80 hover:text-foreground sm:opacity-0 sm:group-hover:opacity-100"
          >
            {busyAction === "dismiss_review" ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Check className="size-3.5" />
            )}
          </button>
        ) : canZoom && card.roomId ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onZoomRoom?.(card.roomId!)
            }}
            data-kb-zoom-room={card.roomId}
            title={`Open ${card.roomTitle ?? "folder"} board`}
            aria-label={`Open ${card.roomTitle ?? "folder"} board`}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground/70 opacity-75 transition-all hover:bg-muted/80 hover:text-foreground sm:opacity-0 sm:group-hover:opacity-100"
          >
            <ChevronRight className="size-3.5" />
          </button>
        ) : null}
      </div>

      {/* Inline gate choices directly on the card (zero extra clicks when a decision waits) */}
      {card.gate && (
        <div className="flex flex-col gap-1.5" data-kb-gate-box={card.id}>
          {gateView ? (
            <div
              data-kb-gate-pending
              data-kb-gate-state={gateView.state}
              className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-border/70 bg-muted/40 px-2 py-1 text-[11px] font-medium text-foreground"
            >
              {gateView.spinning ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : gateView.state === "dispatched" ? (
                <Check className="size-3 text-emerald-500" />
              ) : gateView.state === "uncertain" ? (
                <AlertCircle className="size-3 text-destructive" />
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
                  onClick={(e) => {
                    e.stopPropagation()
                    void runGate(choice)
                  }}
                  data-kb-gate-choice={choice}
                  className={cn(
                    "kb-btn inline-flex h-7 cursor-pointer items-center rounded-lg px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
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
    </article>
  )
}
