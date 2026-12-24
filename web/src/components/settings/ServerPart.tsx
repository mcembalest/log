// The server's own row in the contact card: what it is doing, a way to stop that, and Restart. Restart asks first while
// a run is going (it would cut off the running tool; the conversation and queue are kept), then waits for the server to
// come back; the page reconnects on its own. When the server is down this can't reach it: log.app's menu bar item
// (right-click → Restart log server) restarts it from outside.
import { useEffect, useRef, useState } from "react"
import { Square } from "lucide-react"
import { Button } from "@/components/ui/button"
import { type Step, StepLine } from "@/components/ChatChrome"
import { stop } from "@/components/Composer"

export function ServerRow({ busy, step }: { busy: boolean; step?: Step }) {
  if (!busy) return null
  return (
    <div className="flex flex-col gap-2">
      <StepLine busy={busy} step={step} />
      <Button size="sm" variant="outline" onClick={() => stop()}>
        <Square className="size-3.5" /> Stop run
      </Button>
    </div>
  )
}

export function Restart({ connected, step }: { connected: boolean; step?: Step }) {
  const [state, setState] = useState<"idle" | "confirm" | "restarting">("idle")
  // Back to idle once the server has gone and come back (or after 30s, whatever happened).
  const wentDown = useRef(false)
  useEffect(() => {
    if (state !== "restarting") return
    if (!connected) wentDown.current = true
    else if (wentDown.current) setState("idle")
    const t = setTimeout(() => setState("idle"), 30000)
    return () => clearTimeout(t)
  }, [state, connected])
  const restart = async (force: boolean) => {
    const r = await fetch("/api/restart", { method: "POST", body: JSON.stringify({ force }), headers: { "content-type": "application/json" } }).catch(() => undefined)
    if (r?.status === 409) return setState("confirm")
    wentDown.current = false
    setState("restarting")
  }
  if (state === "restarting") return <span className="text-note text-muted-foreground">Restarting…</span>
  if (state === "idle")
    return (
      <Button size="sm" variant="outline" className="self-start" disabled={!connected} onClick={() => restart(false)}>
        Restart Log
      </Button>
    )
  return (
    <div className="flex w-full flex-col gap-2 rounded-lg border border-amber-500/40 px-3 py-2 text-note">
      <div>Log is working. Restarting cuts off the running {step?.name ?? "step"}; the conversation and queued messages are kept.</div>
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" onClick={() => restart(true)}>
          Restart anyway
        </Button>
        <Button size="sm" variant="outline" onClick={() => setState("idle")}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
