// Top callout for the exact items driving the amber sidebar badge (badgeItemsOf: unparked open gates + overdue).
// Clicking the amber count in the sidebar always lands the eye directly on those exact items with 1-tap choices.
import { useState } from "react"
import { ArrowUpRight, CalendarClock } from "lucide-react"
import { openTodo, type Todo } from "@/components/TodoModal"
import type { BoundaryAck, BoundaryCard } from "@/lib/todos-boundary"
import { cn } from "@/lib/utils"

function syntheticCardFor(todo: Todo): BoundaryCard {
  return {
    id: `todo:${todo.id}`,
    todoId: todo.id,
    kind: "todo",
    lane: "your_move",
    title: todo.text,
    ownerId: typeof todo.owner === "number" ? todo.owner : undefined,
    due: todo.due,
    priority: todo.priority,
    gate: todo.gate
      ? {
          question: todo.gate,
          choices: todo.choices ?? [],
          pending: todo.pending,
          retry: todo.retry,
        }
      : undefined,
  }
}

export function BadgeDecisionStrip({
  items,
  onGateChoice,
}: {
  items: Todo[]
  onGateChoice: (card: BoundaryCard, choice: string) => Promise<BoundaryAck>
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [sentById, setSentById] = useState<Record<string, string>>({})

  if (items.length === 0) return null

  return (
    <section
      aria-label="Waiting on your decision"
      data-kb-badge-strip
      className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/8 p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className="grid h-4 min-w-4 place-items-center rounded-full bg-amber-500 px-1 text-[10px] leading-none font-semibold text-white tabular-nums"
            data-kb-badge-count
          >
            {items.length}
          </span>
          <h3 className="text-xs font-semibold tracking-wide text-foreground uppercase">
            {items.length === 1 ? "Waiting on your decision" : "Waiting on your decisions"}
          </h3>
        </div>
        <span className="text-[11px] text-muted-foreground">Matches sidebar badge</span>
      </div>

      <div className="flex flex-col gap-2">
        {items.map((todo) => {
          const sent = sentById[todo.id]
          const choices = todo.gate ? (todo.choices ?? []) : []
          return (
            <div
              key={todo.id}
              data-kb-badge-item={todo.id}
              className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background/85 px-3 py-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                      {todo.id}
                    </span>
                    {!todo.gate && todo.due && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                        <CalendarClock className="size-3" />
                        <span>Due {todo.due}</span>
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-sm leading-snug font-medium text-foreground">
                    {todo.gate ?? todo.text}
                  </p>
                  {todo.gate && todo.text && todo.text !== todo.gate && (
                    <p className="mt-0.5 text-xs text-muted-foreground">{todo.text}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => openTodo(todo.id)}
                  title={`Open ${todo.id} details`}
                  aria-label={`Open ${todo.id}`}
                  className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/80 px-2 text-[11px] text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
                >
                  <span>Details</span>
                  <ArrowUpRight className="size-3" />
                </button>
              </div>

              {sent ? (
                <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  Sent: {sent}
                </div>
              ) : choices.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {choices.map((choice, idx) => {
                    const key = `${todo.id}:${choice}`
                    const isBusy = busyKey === key
                    return (
                      <button
                        key={choice}
                        type="button"
                        disabled={busyKey !== null}
                        data-kb-badge-choice={choice}
                        onClick={async () => {
                          setBusyKey(key)
                          try {
                            const res = await onGateChoice(syntheticCardFor(todo), choice)
                            if (res.ok && (res.via === "chat" || res.dispatched === true)) {
                              setSentById((prev) => ({ ...prev, [todo.id]: choice }))
                            }
                          } finally {
                            setBusyKey(null)
                          }
                        }}
                        className={cn(
                          "kb-btn inline-flex h-7 cursor-pointer items-center rounded-md px-2.5 text-xs font-medium transition-colors disabled:opacity-50",
                          idx === 0 ? "kb-btn-primary" : "kb-btn-ghost",
                          isBusy && "opacity-70",
                        )}
                      >
                        {choice}
                      </button>
                    )
                  })}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </section>
  )
}
