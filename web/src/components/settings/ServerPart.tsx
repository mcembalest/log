// The server's own row in the contact card: what it is doing, a way to stop that, and Restart. Restart asks first while
// a run is going (it would cut off the running tool; the conversation and queue are kept), then waits for the server to
// come back; the page reconnects on its own. When the server is down this can't reach it: log.app's menu bar item
// (right-click → Restart log server) restarts it from outside. Above Restart, CustodianStrip shows the host's vitals from
// GET /api/custodian (server/custodian.ts): pressure zone, load per core, free disk, Log's own leftovers and recent reaps.
// It reads only; when the route can't be reached it shows nothing.
import { useEffect, useRef, useState } from "react"
import { Square } from "lucide-react"
import { Button } from "@/components/ui/button"
import { type Step, StepLine } from "@/components/ChatChrome"
import { stop } from "@/components/Composer"
import { cn } from "@/lib/utils"

type Pressure = "nominal" | "elevated" | "shedding" | "critical"
interface CustodianView {
  pressure: Pressure
  host: { loadPerCore: number; diskFreeBytes: number; diskTotalBytes: number }
  orphans: unknown[]
  scratchSpills: unknown[]
  receipts?: Array<{ at: string; dryRun: boolean; reapedPids?: number[]; removedSpills?: string[] }>
}

const PRESSURE_TONE: Record<Pressure, string> = {
  nominal: "text-foreground",
  elevated: "text-amber-700 dark:text-amber-400",
  shedding: "text-orange-700 dark:text-orange-400",
  critical: "text-red-700 dark:text-red-400",
}

/** Real reaps (not dry runs) in the last 24 hours. */
function recentReaps(receipts: CustodianView["receipts"] = [], now = Date.now()) {
  let pids = 0, spills = 0
  for (const r of receipts) {
    const at = Date.parse(r.at)
    if (r.dryRun || !Number.isFinite(at) || now - at > 86_400_000) continue
    pids += r.reapedPids?.length ?? 0
    spills += r.removedSpills?.length ?? 0
  }
  return { pids, spills }
}

function Vital({ label, value, className }: { label: string; value: string | number; className?: string }) {
  return (
    <span className="whitespace-nowrap">
      <span className="text-muted-foreground">{label}</span> <span className={cn("font-medium tabular-nums", className)}>{value}</span>
    </span>
  )
}

export function CustodianStrip({ connected = true }: { connected?: boolean }) {
  const [v, setV] = useState<CustodianView>()
  useEffect(() => {
    if (!connected) return
    const ac = new AbortController()
    fetch("/api/custodian", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : undefined))
      .then((j) => j && typeof j.pressure === "string" && j.host && setV(j as CustodianView))
      .catch(() => {})
    return () => ac.abort()
  }, [connected])
  if (!v) return null
  const reaps = recentReaps(v.receipts)
  const gib = v.host.diskTotalBytes > 0 ? `${Math.round(v.host.diskFreeBytes / 2 ** 30)} GiB` : "unknown"
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-note" aria-label="Host custodian vitals">
      <Vital label="host" value={v.pressure} className={PRESSURE_TONE[v.pressure] ?? ""} />
      <Vital label="load/core" value={v.host.loadPerCore.toFixed(2)} />
      <Vital label="free disk" value={gib} />
      <Vital label="orphans" value={v.orphans.length} className={v.orphans.length ? PRESSURE_TONE.elevated : undefined} />
      <Vital label="spills" value={v.scratchSpills.length} />
      {reaps.pids + reaps.spills > 0 && <Vital label="reaped 24h" value={`${reaps.pids} pids, ${reaps.spills} spills`} />}
    </div>
  )
}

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
  return (
    <>
      <CustodianStrip connected={connected} />
      {state === "restarting" ? (
        <span className="text-note text-muted-foreground">Restarting…</span>
      ) : state === "idle" ? (
        <Button size="sm" variant="outline" className="self-start" disabled={!connected} onClick={() => restart(false)}>
          Restart Log
        </Button>
      ) : (
        <RestartConfirm step={step} onForce={() => restart(true)} onCancel={() => setState("idle")} />
      )}
    </>
  )
}

function RestartConfirm({ step, onForce, onCancel }: { step?: Step; onForce: () => void; onCancel: () => void }) {
  return (
    <div className="flex w-full flex-col gap-2 rounded-lg border border-amber-500/40 px-3 py-2 text-note">
      <div>Log is working. Restarting cuts off the running {step?.name ?? "step"}; the conversation and queued messages are kept.</div>
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" onClick={onForce}>
          Restart anyway
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  )
}
