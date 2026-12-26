import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export type MetricTone = "neutral" | "up" | "down" | "warn"

export type MetricItem = {
  id?: string
  label: string
  value: ReactNode
  delta?: string
  tone?: MetricTone
  hint?: string
  /** Optional series of numbers drawn as a compact inline Tufte sparkbar. */
  spark?: number[]
  /** When set, the figure renders as a tappable dotted-underline drill-in button. */
  onClick?: () => void
  title?: string
}

export type MetricStripProps = {
  items: MetricItem[]
  className?: string
  density?: "default" | "compact"
}

const TONE: Record<MetricTone, string> = {
  neutral: "text-muted-foreground",
  up: "text-emerald-600 dark:text-emerald-400",
  down: "text-destructive",
  warn: "text-amber-600 dark:text-amber-400",
}

function MiniSpark({ values }: { values: number[] }) {
  if (!values.length) return null
  const max = Math.max(...values, 1e-9)
  const min = Math.min(...values, 0)
  const span = Math.max(max - min, 1e-9)
  return (
    <span className="inline-flex h-3.5 items-end gap-[1.5px]" aria-hidden="true">
      {values.map((v, i) => {
        const pct = Math.max(12, Math.round(((v - min) / span) * 100))
        return (
          <span
            key={i}
            className={cn(
              "w-[2.5px] rounded-[1px] transition-all",
              i === values.length - 1 ? "bg-brand" : "bg-foreground/25",
            )}
            style={{ height: `${pct}%` }}
          />
        )
      })}
    </span>
  )
}

export function MetricStrip({ items, className, density = "default" }: MetricStripProps) {
  if (!items.length) return null
  const compact = density === "compact"
  return (
    <div
      className={cn(
        "@container flex flex-wrap items-baseline divide-border/70 border-y border-border/70",
        compact ? "gap-x-4 gap-y-2 py-2" : "gap-x-6 gap-y-2.5 py-2.5",
        className,
      )}
    >
      {items.map((item, idx) => {
        const valueNode = item.onClick ? (
          <button
            type="button"
            onClick={item.onClick}
            title={item.title}
            className="cursor-pointer border-b border-dotted border-foreground/35 text-left transition-colors hover:border-brand hover:text-brand-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {item.value}
          </button>
        ) : (
          <span title={item.title}>{item.value}</span>
        )

        return (
          <div
            key={item.id ?? `${item.label}-${idx}`}
            className={cn("flex min-w-0 flex-col", idx > 0 && "@sm:border-l @sm:border-border/60 @sm:pl-5")}
          >
            <span className="text-[10px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
              {item.label}
            </span>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span
                className={cn(
                  "font-mono font-semibold tracking-tight text-foreground tabular-nums",
                  compact ? "text-sm" : "text-lg",
                )}
              >
                {valueNode}
              </span>
              {item.delta && (
                <span className={cn("font-mono text-[11px] tabular-nums", TONE[item.tone ?? "neutral"])}>
                  {item.delta}
                </span>
              )}
              {item.spark && item.spark.length > 0 && <MiniSpark values={item.spark} />}
            </div>
            {item.hint && <span className="mt-0.5 truncate text-[11px] text-muted-foreground">{item.hint}</span>}
          </div>
        )
      })}
    </div>
  )
}
