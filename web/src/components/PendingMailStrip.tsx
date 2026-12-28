import { useEffect, useRef, useState } from "react"
import { ChevronRight } from "lucide-react"
import { toast } from "sonner"
import type { PendingMail } from "@/components/ArtifactCard"
import { useMobile } from "@/lib/mobile"
import type { QueueActionResult } from "@/lib/send"
import { cn } from "@/lib/utils"

export function PendingMailStrip({
  mail,
  busy = false,
  onDeliver,
}: {
  mail: PendingMail[]
  busy?: boolean
  onDeliver?: () => Promise<QueueActionResult>
}) {
  const [open, setOpen] = useState(false)
  const [delivering, setDelivering] = useState(false)
  const mounted = useRef(true)
  const mobile = useMobile()

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  if (!mail.length) return null
  const plugged = mail.some((m) => m.plugged)
  const countLabel = `${mail.length} queued ${mail.length === 1 ? "mail" : "mails"}`

  const deliver = async () => {
    if (!onDeliver || delivering || busy) return
    setDelivering(true)
    try {
      const res = await onDeliver()
      if (!res.ok) {
        if (res.reason === "already_placed") {
          toast("Already delivered", { description: "Queued mail is already on its way." })
        } else {
          toast.error("Couldn't deliver mail", { description: res.message || "Try again in a moment." })
        }
      }
    } finally {
      if (mounted.current) setDelivering(false)
    }
  }

  return (
    <div className="mt-2 rounded-lg border border-border/80 bg-muted/35 text-xs" data-pending-mail>
      <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 text-left text-muted-foreground transition-colors hover:text-foreground",
            mobile && "min-h-9",
          )}
        >
          <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
          <span className="truncate font-medium text-foreground">{countLabel}</span>
          <span className="shrink-0 rounded-full border border-border/80 bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
            {plugged ? "Plugged" : "Next wake"}
          </span>
        </button>
        {onDeliver && !busy && (
          <button
            type="button"
            disabled={delivering}
            onClick={() => void deliver()}
            data-deliver-mail
            className={cn(
              "shrink-0 rounded-full border border-brand/30 bg-background px-2.5 font-medium text-brand-text transition-colors hover:bg-brand/10 disabled:opacity-50",
              mobile ? "min-h-9 px-3 text-xs" : "h-6 text-meta",
            )}
          >
            {delivering ? "Delivering…" : "Deliver now"}
          </button>
        )}
      </div>
      {open && (
        <div className="divide-y divide-border/50 border-t border-border/50">
          {mail.map((m, idx) => (
            <div key={m.id || idx} className="space-y-1 px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                <span className="font-medium text-foreground/90">{m.by}</span>
                {m.kind && <span className="rounded border border-border/70 bg-background px-1.5 py-0.5 font-mono text-[10px]">{m.kind}</span>}
                {m.at > 0 && (
                  <span className="font-mono text-[10px] tabular-nums">
                    {new Date(m.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                  </span>
                )}
              </div>
              <p className="whitespace-pre-wrap break-words text-foreground/90">{m.text}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
