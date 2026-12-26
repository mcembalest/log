import type { CSSProperties, ReactNode } from "react"
import { cn } from "@/lib/utils"

export type SplitSurfaceProps = {
  primary: ReactNode
  secondary: ReactNode
  /** Share of width given to primary when side-by-side (0.25..0.75). Defaults to 0.55. */
  ratio?: number
  /** Container width breakpoint where panes switch from stacked to side-by-side. */
  stackBelow?: "sm" | "md" | "lg"
  divider?: boolean
  className?: string
  primaryClassName?: string
  secondaryClassName?: string
}

const GRID_AT: Record<NonNullable<SplitSurfaceProps["stackBelow"]>, string> = {
  sm: "@sm:grid-cols-[var(--split-a)_var(--split-b)]",
  md: "@md:grid-cols-[var(--split-a)_var(--split-b)]",
  lg: "@lg:grid-cols-[var(--split-a)_var(--split-b)]",
}

const DIVIDER_AT: Record<NonNullable<SplitSurfaceProps["stackBelow"]>, string> = {
  sm: "divide-y divide-border/70 @sm:divide-x @sm:divide-y-0",
  md: "divide-y divide-border/70 @md:divide-x @md:divide-y-0",
  lg: "divide-y divide-border/70 @lg:divide-x @lg:divide-y-0",
}

export function SplitSurface({
  primary,
  secondary,
  ratio = 0.55,
  stackBelow = "md",
  divider = true,
  className,
  primaryClassName,
  secondaryClassName,
}: SplitSurfaceProps) {
  const clamped = Math.max(0.25, Math.min(0.75, ratio))
  const style = {
    "--split-a": `${Math.round(clamped * 100)}fr`,
    "--split-b": `${Math.round((1 - clamped) * 100)}fr`,
  } as CSSProperties

  return (
    <div className={cn("@container w-full", className)}>
      <div
        style={style}
        className={cn(
          "grid grid-cols-1 overflow-hidden rounded-xl border border-border/70 bg-card/40",
          GRID_AT[stackBelow],
          divider && DIVIDER_AT[stackBelow],
        )}
      >
        <div className={cn("min-w-0 p-3.5", primaryClassName)}>{primary}</div>
        <div className={cn("min-w-0 p-3.5", secondaryClassName)}>{secondary}</div>
      </div>
    </div>
  )
}
