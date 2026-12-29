// Quick filters and parsed query tokens for Timeweave. Over daily counts, filters that read single events are dimmed:
// they stay in the query and apply again once a window of 7 days or less is chosen.
import { X } from "lucide-react"
import {
  removeQueryChip,
  toggleQueryToken,
  type ParsedTimelineQuery,
} from "@/components/explorer/sheaf-query"
import { needsEventDetail } from "@/components/explorer/timeweave-days"
import { cn } from "@/lib/utils"

const QUICK_FILTERS: { label: string; key: string; value: string }[] = [
  { label: "Request", key: "kind", value: "request" },
  { label: "Support", key: "kind", value: "support" },
  { label: "Workers", key: "has", value: "workers" },
  { label: "ChatGPT", key: "app", value: "chatgpt" },
  { label: "Claude", key: "app", value: "claude" },
]

const DIM_TITLE = "Needs event detail: choose 7 days or less"

export function TimeweaveQueryBar({
  query,
  setQuery,
  parsed,
  daily,
  warp,
  open,
  roomScope,
  onClearRoom,
}: {
  query: string
  setQuery: (next: string) => void
  parsed: ParsedTimelineQuery
  daily: boolean
  warp: number
  open: boolean
  roomScope: string | null
  onClearRoom: () => void
}) {
  const chipClass =
    "inline-flex cursor-pointer items-center gap-1 rounded border border-foreground/40 bg-foreground/10 px-1.5 py-0.5 font-mono text-[10px] text-foreground"
  return (
    <div
      className={cn(
        "flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background/80 px-3 py-1 text-[11px] sm:px-5",
        open ? "flex" : "hidden sm:flex",
      )}
      data-timeline-query-bar
    >
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-1 font-mono text-[9.5px] uppercase tracking-wider text-muted-foreground">Query</span>
        {roomScope && (
          <button type="button" onClick={onClearRoom} className={chipClass} title="Show every room" data-room-scope>
            <span>room {roomScope}</span>
            <X className="size-2.5" />
          </button>
        )}
        {QUICK_FILTERS.map((qf) => {
          const on = parsed.chips.some((c) => c.key === qf.key && c.value.toLowerCase() === qf.value)
          const dim = daily && needsEventDetail(qf)
          return (
            <button
              key={`${qf.key}:${qf.value}`}
              type="button"
              data-query-preset={`${qf.key}:${qf.value}`}
              data-dimmed={dim || undefined}
              // A dimmed filter that is already on can still be taken off.
              disabled={dim && !on}
              title={dim ? DIM_TITLE : undefined}
              onClick={() => setQuery(toggleQueryToken(query, qf.key, qf.value))}
              className={cn(
                "cursor-pointer rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                on
                  ? "border-foreground/50 bg-foreground text-background"
                  : "border-border/70 bg-background text-muted-foreground hover:border-foreground/40 hover:text-foreground",
                dim && "opacity-40 disabled:pointer-events-none",
              )}
            >
              {qf.label}
            </button>
          )
        })}
        {parsed.chips
          .filter((ch) => !QUICK_FILTERS.some((qf) => qf.key === ch.key && qf.value === ch.value.toLowerCase()))
          .map((ch) => {
            const dim = daily && needsEventDetail(ch)
            return (
              <button
                key={ch.raw}
                type="button"
                onClick={() => setQuery(removeQueryChip(query, ch.raw))}
                className={cn(chipClass, dim && "opacity-40")}
                data-query-chip={`${ch.key}:${ch.value}`}
                data-dimmed={dim || undefined}
                title={dim ? DIM_TITLE : "Click to remove filter"}
              >
                <span>{ch.key}:{ch.value}</span>
                <X className="size-2.5" />
              </button>
            )
          })}
      </div>
      <span className="font-mono text-[10px] text-muted-foreground" data-flexible-time-note>
        {daily ? "daily counts, height is the square root" : warp <= 0.05 ? "time → linear clock" : "time → spacing not to scale"}
      </span>
    </div>
  )
}
