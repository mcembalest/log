// Quick filters and parsed query tokens for Timeweave. Every filter works at every span.
import { X } from "lucide-react"
import {
  removeQueryChip,
  toggleQueryToken,
  type ParsedTimelineQuery,
} from "@/components/explorer/sheaf-query"
import type { ToposSource } from "@/components/explorer/topos-types"
import { cn } from "@/lib/utils"

const QUICK_FILTERS: { label: string; key: string; value: string }[] = [
  { label: "Request", key: "kind", value: "request" },
  { label: "Support", key: "kind", value: "support" },
  { label: "Workers", key: "has", value: "workers" },
]

export function TimeweaveQueryBar({
  query,
  setQuery,
  parsed,
  sources,
  note,
  roomScope,
  onClearRoom,
}: {
  query: string
  setQuery: (next: string) => void
  parsed: ParsedTimelineQuery
  /** The devices and accounts every Topos view shows. Accounts that wrote something become filters; devices are rows to choose. */
  sources: readonly ToposSource[]
  /** What one bar stands for right now. */
  note: string
  roomScope: string | null
  onClearRoom: () => void
}) {
  const filters = [...QUICK_FILTERS, ...sources.filter((x) => x.kind === "account" && x.total > 0).map((x) => ({ label: x.label, key: "app", value: x.key.replace(/^\w+:/, "").toLowerCase() }))]
  const chipClass =
    "inline-flex cursor-pointer items-center gap-1 rounded border border-foreground/40 bg-foreground/10 px-1.5 py-0.5 font-mono text-meta text-foreground"
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border/60 px-3 py-1 text-meta sm:px-5"
      data-timeline-query-bar
    >
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-1 font-mono text-meta uppercase tracking-wider text-muted-foreground">Query</span>
        {roomScope && (
          <button type="button" onClick={onClearRoom} className={chipClass} title="Show every room" data-room-scope>
            <span>room {roomScope}</span>
            <X className="size-2.5" />
          </button>
        )}
        {filters.map((qf) => {
          const on = parsed.chips.some((c) => c.key === qf.key && c.value.toLowerCase() === qf.value)
          return (
            <button
              key={`${qf.key}:${qf.value}`}
              type="button"
              data-query-preset={`${qf.key}:${qf.value}`}
              aria-pressed={on}
              onClick={() => setQuery(toggleQueryToken(query, qf.key, qf.value))}
              className={cn(
                "cursor-pointer rounded border px-1.5 py-0.5 font-mono text-meta transition-colors",
                on
                  ? "border-foreground/50 bg-foreground text-background"
                  : "border-border/70 bg-background text-muted-foreground hover:border-foreground/40 hover:text-foreground",
              )}
            >
              {qf.label}
            </button>
          )
        })}
        {parsed.chips
          .filter((ch) => !filters.some((qf) => qf.key === ch.key && qf.value === ch.value.toLowerCase()))
          .map((ch) => (
              <button
                key={ch.raw}
                type="button"
                onClick={() => setQuery(removeQueryChip(query, ch.raw))}
                className={chipClass}
                data-query-chip={`${ch.key}:${ch.value}`}
                title="Click to remove filter"
              >
                <span>{ch.key}:{ch.value}</span>
                <X className="size-2.5" />
              </button>
          ))}
      </div>
      <span className="font-mono text-meta text-muted-foreground" data-timeweave-note>
        {note}
      </span>
    </div>
  )
}
