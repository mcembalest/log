import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export type StatusState = "done" | "running" | "blocked" | "warn" | "idle"

export type StatusRowProps = {
  label: ReactNode
  state: StatusState
  meta?: ReactNode
  metric?: ReactNode
  /** Normalized progress in [0, 1]. Drawn as a thin inline hairline bar when provided. */
  frac?: number
  action?: ReactNode
  onClick?: () => void
  className?: string
}

const DOT: Record<StatusState, string> = {
  done: "bg-emerald-500",
  running: "bg-brand animate-pulse",
  blocked: "bg-destructive",
  warn: "bg-amber-500",
  idle: "bg-muted-foreground/45",
}

const BAR: Record<StatusState, string> = {
  done: "bg-emerald-500/80",
  running: "bg-brand",
  blocked: "bg-destructive/80",
  warn: "bg-amber-500/80",
  idle: "bg-muted-foreground/40",
}

export function StatusRow({ label, state, meta, metric, frac, action, onClick, className }: StatusRowProps) {
  const pct = frac !== undefined ? Math.max(0, Math.min(100, Math.round(frac * 100))) : undefined
  const body = (
    <>
      <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", DOT[state])} aria-label={state} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-xs font-medium text-foreground">{label}</span>
          {metric !== undefined && (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{metric}</span>
          )}
        </div>
        {(meta !== undefined || pct !== undefined) && (
          <div className="mt-1 flex items-center gap-2.5">
            {pct !== undefined && (
              <div className="h-1 w-20 shrink-0 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <div className={cn("h-full rounded-full transition-[width] duration-300", BAR[state])} style={{ width: `${pct}%` }} />
              </div>
            )}
            {meta !== undefined && <span className="min-w-0 truncate text-[11px] text-muted-foreground">{meta}</span>}
          </div>
        )}
      </div>
      {action && <div className="shrink-0 self-center">{action}</div>}
    </>
  )

  const base = cn(
    "flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors",
    onClick && "cursor-pointer hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    className,
  )

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={base}>
        {body}
      </button>
    )
  }
  return <div className={base}>{body}</div>
}

export function StatusList({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-card/40", className)}>
      {children}
    </div>
  )
}
