// Live 4-Layer Message Bus & Bradley Plug (●) telemetry view over GET /api/blackboard.
// Shows typed Layer 1 SQLite blackboard rows alongside Layer 3 plug vs Layer 4 wake counts.
import { useEffect, useState } from "react"
import { openModal } from "@/lib/modals"
import { type BusSummary } from "./cel"

const ago = (at?: number) => {
  if (!at) return ""
  const m = Math.floor(Math.max(0, Date.now() - at) / 60_000)
  return m < 1 ? "<1m ago" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m ago` : `${Math.floor(m / 1440)}d ago`
}

type BlackboardRow = {
  id: number
  topic: string
  key: string | null
  fromThread: number
  fromTitle?: string
  toThread: number | null
  toTitle?: string
  kind: string
  text: string
  refs: string[]
  status: "open" | "plugged" | "woken" | "submitted" | "read"
  gateTier: string | null
  gateP: number | null
  gateCost: number
  createdAt: number
  readAt: number | null
}

const STATUS_FILTERS = ["all", "plugged", "woken", "open", "submitted", "read"] as const
type StatusFilter = (typeof STATUS_FILTERS)[number]

function StatusChip({ status, tier, p }: { status: BlackboardRow["status"]; tier: string | null; p: number | null }) {
  const cls =
    status === "plugged"
      ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
      : status === "woken"
        ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
        : status === "submitted"
          ? "bg-sky-500/15 text-sky-700 dark:text-sky-400"
          : status === "open"
            ? "bg-brand/12 text-brand-text"
            : "bg-muted text-muted-foreground"
  const label = status === "plugged" ? "● plugged" : status
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${cls}`}>{label}</span>
      {tier && (
        <span className="font-mono text-[10px] text-muted-foreground/75">
          {tier}
          {p !== null ? ` p=${p.toFixed(2)}` : ""}
        </span>
      )}
    </span>
  )
}

export function BusPanel({ initialSummary }: { initialSummary?: BusSummary }) {
  const [rows, setRows] = useState<BlackboardRow[]>([])
  const [summary, setSummary] = useState<BusSummary | undefined>(initialSummary)
  const [filter, setFilter] = useState<StatusFilter>("all")
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const qs = filter === "all" ? "?limit=60" : `?limit=60&status=${filter}`
        const r = await fetch(`/api/blackboard${qs}`)
        if (!r.ok) return
        const j = await r.json()
        if (!alive) return
        setRows(Array.isArray(j.rows) ? j.rows : [])
        if (j.summary) setSummary(j.summary)
      } finally {
        if (alive) setLoading(false)
      }
    }
    load()
    const id = setInterval(load, 8000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [filter])

  const s = summary
  return (
    <div className="flex flex-col divide-y divide-border/60">
      {/* Summary bar: Tufte inline telemetry, zero box-per-stat clutter */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-muted/20 px-3 py-2 font-mono text-[11px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-semibold text-foreground">Layer 1 Blackboard + Layer 3 Bradley Plug (●)</span>
          {s ? (
            <>
              <span className="text-emerald-700 dark:text-emerald-400">
                ● {s.plugged} plugged ({s.pluggedLocal} at $0 · {s.pluggedCloud} Sys1)
              </span>
              <span className="text-amber-700 dark:text-amber-400">{s.woken} woken (L4)</span>
              {s.open > 0 && <span className="text-brand-text">{s.open} queued</span>}
              {s.plugRatePct > 0 && <span className="text-muted-foreground">{s.plugRatePct}% plug rate</span>}
            </>
          ) : (
            <span className="text-muted-foreground">loading…</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              className={`rounded px-2 py-0.5 text-[10px] transition-colors ${
                filter === f ? "bg-brand/15 font-medium text-brand-text" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      {loading && rows.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-muted-foreground">Loading blackboard…</div>
      ) : rows.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-muted-foreground">
          <p className="font-medium text-foreground/80">No blackboard entries yet{filter !== "all" ? ` with status “${filter}”` : ""}.</p>
          <p className="mt-1 text-[11px] text-muted-foreground/80">
            Every inter-thread tell now writes here (Layer 1 SQLite). Pure FYIs and low-pWake reports plug (●) at $0 and ride the receiver&apos;s next natural wake instead of booting a cold Layer 4 context.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-border/50">
          {rows.map((r) => (
            <div key={r.id} className="flex flex-col gap-1 px-3 py-2 text-xs hover:bg-muted/20">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusChip status={r.status} tier={r.gateTier} p={r.gateP} />
                  <span className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{r.kind}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {r.fromThread ? (
                      <button
                        type="button"
                        onClick={() => openModal({ kind: "artifact", id: r.fromThread })}
                        className="hover:text-foreground hover:underline"
                      >
                        {r.fromTitle ?? `#${r.fromThread}`}
                      </button>
                    ) : (
                      "system"
                    )}
                    {" → "}
                    {r.toThread ? (
                      <button
                        type="button"
                        onClick={() => openModal({ kind: "artifact", id: r.toThread! })}
                        className="font-medium text-foreground hover:underline"
                      >
                        {r.toTitle ?? `#${r.toThread}`}
                      </button>
                    ) : (
                      r.topic
                    )}
                  </span>
                </div>
                <span className="font-mono text-[10px] tabular-nums text-muted-foreground/80">{ago(r.createdAt)}</span>
              </div>
              <p className="line-clamp-2 text-[12px] leading-snug text-foreground/90">{r.text}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
