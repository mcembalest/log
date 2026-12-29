// Node-state and delivery filters of the event view, with their counts.
import { STATE_META, TRUTH_META, type OmegaTruth, type SheafData, type SheafState } from "@/components/explorer/sheaf-layout"
import { cn } from "@/lib/utils"

export function SheafLegendBar({
  data,
  showAll,
  open,
  stateFilter,
  setStateFilter,
  truthFilter,
  setTruthFilter,
}: {
  data: SheafData
  showAll: boolean
  open: boolean
  stateFilter: SheafState | null
  setStateFilter: (next: SheafState | null) => void
  truthFilter: OmegaTruth | null
  setTruthFilter: (next: OmegaTruth | null) => void
}) {
  return (
    <div
      className={cn(
        "flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b bg-muted/20 px-3 py-1.5 text-[11px] sm:px-5",
        open ? "flex" : "hidden sm:flex",
      )}
    >
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-1 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Nodes</span>
        {(["running", "gated", "blocked", "idle", "muted"] as SheafState[]).map((st) => {
          const n = data.counts.states[st]
          if (st === "muted" && !showAll && stateFilter !== "muted") return null
          const on = stateFilter === st
          return (
            <button
              key={st}
              type="button"
              onClick={() => setStateFilter(on ? null : st)}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors",
                on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <span className={cn("size-2 rounded-full", on ? "bg-background" : STATE_META[st].dot)} />
              <span>{STATE_META[st].label}</span>
              <span className="font-mono text-[10px] tabular-nums opacity-75">{n}</span>
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-1 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">delivery</span>
        {(["incorporated", "read", "submitted", "queued"] as OmegaTruth[]).map((tr) => {
          const n = data.counts.truths[tr]
          const on = truthFilter === tr
          const meta = TRUTH_META[tr]
          return (
            <button
              key={tr}
              type="button"
              title={`${meta.label}: ${meta.desc}`}
              onClick={() => setTruthFilter(on ? null : tr)}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 transition-colors",
                on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <svg width="16" height="8" viewBox="0 0 16 8" className="shrink-0">
                <line
                  x1="0"
                  y1="4"
                  x2="11"
                  y2="4"
                  stroke={on ? "currentColor" : meta.stroke}
                  strokeWidth="1.75"
                  strokeDasharray={meta.dash}
                />
                {meta.capDot ? (
                  <circle cx="13" cy="4" r="2" fill="var(--background)" stroke={on ? "currentColor" : meta.stroke} strokeWidth="1.5" />
                ) : meta.filledHead ? (
                  <path d="M15.5 4L10 1.2v5.6z" fill={on ? "currentColor" : meta.stroke} />
                ) : (
                  <path d="M10.5 1.5L14.5 4L10.5 6.5" fill="none" stroke={on ? "currentColor" : meta.stroke} strokeWidth="1.5" />
                )}
              </svg>
              <span>{meta.label}</span>
              <span className="font-mono text-[10px] tabular-nums opacity-75">{n}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
