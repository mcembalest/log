// One select for what runs something and whose account pays, since one without the other says little. Each option is a
// finished phrase from the server (harness/drivers.ts) with the settings it stands for, which choosing it changes together. When a provider refused and threads moved,
// the setting still names the model they should be on; asking for it again moves them back.
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { change, type Pick, type PickOption } from "@/components/settings/config"
import { useMobile } from "@/lib/mobile"
import { cn } from "@/lib/utils"

// Each plan's state (Usage's GET /api/usage/quota `plans`), by the option's quota key.
type Plans = Record<string, string>
const planKey = (o: PickOption) => o.quota ?? (o.who === "Personal" ? "claude-personal" : "claude")
const detail = (o: PickOption, plans?: Plans) => [o.how, o.ready === false ? undefined : plans?.[planKey(o)]].filter(Boolean).join(" · ")
export function usePlans(): Plans | undefined {
  const [plans, setPlans] = useState<Plans>()
  useEffect(() => {
    fetch("/api/usage/quota")
      .then((r) => r.json())
      .then((q) => setPlans(q.plans))
      .catch(() => {})
  }, [])
  return plans
}

function Whose({ o }: { o: PickOption }) {
  if (!o.who) return null
  return (
    <span
      title={o.email}
      className={cn(
        "shrink-0 rounded-full border px-1.5 text-(length:--text-meta) leading-4 font-medium",
        o.who === "AP" ? "border-sky-500/50 text-sky-600 dark:text-sky-400" : "border-amber-500/50 text-amber-700 dark:text-amber-400",
      )}
    >
      {o.who}
    </span>
  )
}

export function ModelPick({ row, plans }: { row: Pick; plans?: Plans }) {
  const mobile = useMobile()
  const current = row.options.find((o) => o.id === row.current)
  const choose = (id: string) => {
    const o = row.options.find((x) => x.id === id)
    if (o && id !== row.current) void change(o.set)
  }
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-(length:--text-meta) text-muted-foreground">{row.label}</span>
      <Select value={row.current} onValueChange={choose}>
        <SelectTrigger aria-label={row.label} className={cn("w-full min-w-0", mobile && "min-h-10")}>
          <SelectValue placeholder={row.unlisted || "Not set"}>
            {current && (
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate">{current.label}</span>
                <Whose o={current} />
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {row.options.map((o) => (
            <SelectItem key={o.id} value={o.id} disabled={o.ready === false}>
              <span className="flex min-w-0 flex-col">
                <span className="flex items-center gap-2">
                  {o.label}
                  <Whose o={o} />
                </span>
                {detail(o, plans) && <span className="text-(length:--text-meta) text-muted-foreground">{detail(o, plans)}</span>}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {current && detail(current, plans) && (
        <span className={cn("text-(length:--text-meta)", current.warning ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")} title={current.email}>
          {current.warning ?? detail(current, plans)}
        </span>
      )}
      {row.instead && (
        <span className="flex flex-wrap items-center gap-x-2 text-(length:--text-meta) text-amber-700 dark:text-amber-400">
          Standing in for {row.instead.label}
          <Button variant="link" className="h-auto p-0 text-(length:--text-meta)" onClick={() => void change({ "threads.model": row.instead!.model })}>
            Go back to it
          </Button>
        </span>
      )}
    </div>
  )
}
