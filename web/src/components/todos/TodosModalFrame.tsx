// Shared Apple-clean modal sheet for progressive discovery inside #todos
// (Card Inspector, Quick Add, Goals Overview, Rooms Picker, Interior Backlog).
import { type ReactNode, useEffect } from "react"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"

export function TodosModalFrame({
  open,
  onClose,
  title,
  subtitle,
  headerActions,
  size = "md",
  testId,
  children,
}: {
  open: boolean
  onClose: () => void
  title: ReactNode
  subtitle?: ReactNode
  headerActions?: ReactNode
  size?: "sm" | "md" | "lg"
  testId?: string
  children: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      data-kb-modal={testId ?? "sheet"}
      className="kb-sheet-backdrop fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={cn(
          "kb-sheet flex max-h-[86vh] w-full flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl",
          size === "sm" && "sm:max-w-md",
          size === "md" && "sm:max-w-xl",
          size === "lg" && "sm:max-w-4xl",
        )}
      >
        <header className="flex items-start justify-between gap-3 border-b border-border/60 px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="text-[15px] leading-snug font-semibold tracking-tight text-foreground">
              {title}
            </div>
            {subtitle && (
              <div className="mt-0.5 text-xs text-muted-foreground">{subtitle}</div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {headerActions}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              data-kb-modal-close
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
          {children}
        </div>
      </div>
    </div>
  )
}
