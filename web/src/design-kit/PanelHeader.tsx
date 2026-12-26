import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

export type PanelTab = {
  id: string
  label: string
  count?: number
}

export type PanelHeaderProps = {
  icon?: ReactNode
  title: ReactNode
  meta?: ReactNode
  tabs?: PanelTab[]
  activeTab?: string
  onTabChange?: (id: string) => void
  actions?: ReactNode
  className?: string
}

export function PanelHeader({
  icon,
  title,
  meta,
  tabs,
  activeTab,
  onTabChange,
  actions,
  className,
}: PanelHeaderProps) {
  return (
    <div
      className={cn(
        "@container flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border/70 pb-2.5",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {icon && <span className="shrink-0 text-muted-foreground">{icon}</span>}
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <h3 className="truncate text-sm font-semibold tracking-tight text-foreground">{title}</h3>
            {meta && <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{meta}</span>}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {tabs && tabs.length > 0 && onTabChange && (
          <div
            role="tablist"
            className="inline-flex items-center rounded-lg border border-border/70 bg-muted/60 p-0.5 text-[11px]"
          >
            {tabs.map((tab) => {
              const selected = tab.id === activeTab
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onTabChange(tab.id)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "bg-background text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{tab.label}</span>
                  {tab.count !== undefined && (
                    <span className="font-mono text-[10px] text-muted-foreground tabular-nums">{tab.count}</span>
                  )}
                </button>
              )
            })}
          </div>
        )}
        {actions && <div className="flex items-center gap-1.5">{actions}</div>}
      </div>
    </div>
  )
}
