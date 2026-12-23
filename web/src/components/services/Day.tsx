// The background services' last day, live from /api/services (server/services.ts): one row per service, the requests
// log.server heard it make as a hairline histogram across the day, a tick at each restart or deploy, its ports, health
// latency, tailnet routes, and expandable PID/log/edge dossier.
import { useEffect, useState } from "react"
import { cn } from "@/lib/utils"

export type ServiceInfo = {
  name: string
  state: string
  pid?: number
  runs?: number
  lastExit?: string
  interval?: number
  ports: number[]
  upS?: number
  program?: string
  log?: { path: string; bytes?: number }
  health?: { url?: string; ok: boolean; ms: number }
}

export type ServicesData = {
  at: number
  services: ServiceInfo[]
  deploys: { at: number; line: string }[]
  history: { at: number; name: string; what: string }[]
  routes?: { from: string; to: string }[]
  edges?: { from: string; to: string; why?: string }[]
  requests?: Record<string, [number, number][]>
  requestsLastHour?: Record<string, number>
}

const KEPT = "services.day.v2"
export function useServices() {
  const [d, setD] = useState<ServicesData | undefined>(() => {
    try {
      return JSON.parse(localStorage.getItem(KEPT) ?? "null") ?? undefined
    } catch {
      return undefined
    }
  })
  useEffect(() => {
    let live = true
    const load = () =>
      fetch("/api/services")
        .then((r) => (r.ok ? r.json() : undefined))
        .then((v) => {
          if (!live || !v) return
          setD(v)
          try {
            localStorage.setItem(KEPT, JSON.stringify(v))
          } catch {}
        })
        .catch(() => {})
    load()
    const t = setInterval(load, 15_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  return d
}

export const serviceUp = (s: ServiceInfo) => (s.state === "running" || !!s.interval) && (!s.health || s.health.ok)
export const serviceOrder = (name: string) => (ORDER.indexOf(name) + 99) % 99

const ago = (s?: number) => (s === undefined ? "" : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`)
const fmtBytes = (b?: number) => (!b ? "" : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`)
const shortRoute = (r: { from: string; to: string }) => {
  const pub = r.from.match(/:(\d+)(?:\/|$)/)?.[1] ?? "443"
  const loc = r.to.match(/:(\d+)/)?.[1] ?? r.to
  return `:${pub}→${loc}`
}

const DAY = 86400_000
const BINS = 96 // 15 minutes each
const ORDER = ["log.server", "log.engine", "log.watchdog", "rune-www", "rune-motion-export", "lambda-desk-api", "comma-marimo", "aplang.playground"]
const CALLERS: Record<string, string> = { tailnet: "The user, over the tailnet", "this mac's browser": "this Mac's browser", "a local script": "local scripts" }
const time = (t: number) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })

type Row = {
  name: string
  label: string
  svc?: ServiceInfo
  state?: string
  down?: boolean
  interval?: boolean
  bins: number[]
  calls: number
  ticks: { at: number; what: string }[]
}

export function ServicesDay({ d }: { d: ServicesData }) {
  const [open, setOpen] = useState<string | null>(null)
  const end = d.at
  const start = end - DAY
  const bin = (at: number) => Math.floor(((at - start) / DAY) * BINS)
  const binsOf = (name: string) => {
    const b = new Array(BINS).fill(0)
    for (const [at, n] of d.requests?.[name] ?? []) if (bin(at) >= 0 && bin(at) < BINS) b[bin(at)] += n
    return b
  }
  const deploys = d.deploys.filter((p) => p.at >= start)
  const nearDeploy = (at: number) => deploys.some((p) => Math.abs(p.at - at) < 120_000)

  const sortedSvcs = [...d.services].sort((a, b) => serviceOrder(a.name) - serviceOrder(b.name))
  const upCount = sortedSvcs.filter(serviceUp).length
  const downCount = sortedSvcs.length - upCount

  const rows: Row[] = [
    ...sortedSvcs.map((s) => {
      const up = serviceUp(s)
      const bins = binsOf(s.name)
      return {
        name: s.name,
        label: s.name,
        svc: s,
        down: !up,
        interval: !!s.interval,
        state: `${s.interval ? `every ${s.interval} s` : s.state === "running" ? `up ${ago(s.upS)}` : "down"}${s.health && !s.health.ok ? " · no answer" : ""}`,
        bins,
        calls: bins.reduce((a, n) => a + n, 0),
        ticks: [
          ...d.history.filter((h) => h.name === s.name && h.at >= start && !["up", "healthy"].includes(h.what) && !(h.what === "restart" && nearDeploy(h.at))),
          ...(s.name === "log.server" ? deploys.map((p) => ({ at: p.at, what: "deploy" })) : []),
        ],
      }
    }),
    ...Object.entries(CALLERS)
      .filter(([k]) => d.requests?.[k]?.length)
      .map(([k, label]) => {
        const bins = binsOf(k)
        return { name: k, label, bins, calls: bins.reduce((a, n) => a + n, 0), ticks: [] }
      }),
  ]

  const totalCalls = rows.reduce((sum, r) => sum + r.calls, 0)
  const routes = d.routes ?? []

  return (
    <figure className="font-mono text-meta" data-services-day>
      {/* Top vital health & tailnet routes bar */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border/60 pb-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
            <span className={cn("size-2 rounded-full", downCount > 0 ? "bg-destructive" : "bg-emerald-500")} />
            <span>
              {upCount}/{sortedSvcs.length} daemons up
            </span>
          </span>
          {downCount > 0 && <span className="text-destructive">{downCount} down</span>}
          {totalCalls > 0 && <span className="text-muted-foreground tabular-nums">{totalCalls.toLocaleString()} calls / 24h</span>}
          {deploys.length > 0 && (
            <span className="text-brand-text tabular-nums">
              {deploys.length} {deploys.length === 1 ? "deploy" : "deploys"}
            </span>
          )}
        </div>
        {routes.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
            <span className="font-sans text-[10.5px]">tailnet</span>
            {routes.map((r) => (
              <span
                key={r.from}
                title={`${r.from} → ${r.to}`}
                className="rounded border border-border/70 bg-muted/30 px-1.5 py-px text-foreground/80 tabular-nums"
              >
                {shortRoute(r)}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2.5">
        {rows.map((r) => {
          const top = Math.max(1, ...r.bins)
          const s = r.svc
          const expanded = open === r.name && !!s
          const outEdges = expanded ? (d.edges ?? []).filter((e) => e.from === r.name) : []
          const inEdges = expanded ? (d.edges ?? []).filter((e) => e.to === r.name) : []
          return (
            <div key={r.name}>
              <div
                role={s ? "button" : undefined}
                tabIndex={s ? 0 : undefined}
                onClick={s ? () => setOpen(expanded ? null : r.name) : undefined}
                onKeyDown={s ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen(expanded ? null : r.name)) : undefined}
                className={cn("flex items-baseline justify-between gap-2 rounded-sm px-0.5 transition-colors", s && "cursor-pointer hover:bg-muted/40")}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {s && (
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        r.down ? "bg-destructive" : r.interval ? "bg-amber-500" : "bg-emerald-500",
                      )}
                    />
                  )}
                  <span className={r.down ? "truncate text-destructive line-through" : r.state ? "truncate text-foreground" : "truncate font-sans text-muted-foreground"}>
                    {r.label}
                  </span>
                  {s && s.ports.length > 0 && (
                    <span className="shrink-0 rounded bg-muted/70 px-1 py-px text-[10px] text-muted-foreground tabular-nums">
                      {s.ports.map((p) => `:${p}`).join(",")}
                    </span>
                  )}
                  {s?.health?.ok && (
                    <span className="hidden shrink-0 text-[10px] text-emerald-700/80 tabular-nums sm:inline dark:text-emerald-400/80">
                      {s.health.ms}ms
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {r.calls ? `${r.calls.toLocaleString()} calls` : ""}
                  {r.calls && r.state ? " · " : ""}
                  {r.state}
                  {s?.runs && s.runs > 1 ? <span className="hidden text-muted-foreground/70 sm:inline"> · {s.runs}×</span> : null}
                </span>
              </div>
              <svg viewBox={`0 0 ${BINS} 10`} preserveAspectRatio="none" className="mt-0.5 block h-2.5 w-full overflow-visible" aria-label={`${r.label}: calls to log.server over the last day`}>
                <line x1="0" x2={BINS} y1="10" y2="10" strokeWidth={0.5} vectorEffect="non-scaling-stroke" className="stroke-border" />
                {r.bins.map((n, i) => n > 0 && <rect key={i} x={i + 0.12} width={0.76} y={10 - Math.max(0.8, (n / top) * 10)} height={Math.max(0.8, (n / top) * 10)} className="fill-foreground/60" />)}
                {r.ticks.map((t, i) => {
                  const x = ((t.at - start) / DAY) * BINS
                  return (
                    <line key={i} x1={x} x2={x} y1="-1" y2="10" strokeWidth={1.25} vectorEffect="non-scaling-stroke" className={t.what === "deploy" ? "stroke-brand" : "stroke-destructive"}>
                      <title>{`${t.what} ${time(t.at)}`}</title>
                    </line>
                  )
                })}
              </svg>
              {expanded && s && (
                <div className="mt-1.5 flex flex-col gap-1 rounded border border-border/60 bg-muted/20 px-2.5 py-2 text-[10.5px] text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    {s.pid && <span>pid {s.pid}</span>}
                    {s.runs !== undefined && <span>{s.runs} starts</span>}
                    {s.lastExit && <span>last exit: {s.lastExit}</span>}
                    {s.health && <span>health {s.health.ok ? `ok (${s.health.ms} ms)` : "failed"}</span>}
                    {s.log?.path && <span>log {s.log.path.split("/").pop()}{s.log.bytes ? ` (${fmtBytes(s.log.bytes)})` : ""}</span>}
                  </div>
                  {s.program && <div className="truncate text-foreground/75">{s.program}</div>}
                  {(outEdges.length > 0 || inEdges.length > 0) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pt-0.5 text-foreground/80">
                      {outEdges.map((e, i) => (
                        <span key={`o${i}`}>→ {e.to}{e.why ? <span className="text-muted-foreground"> ({e.why})</span> : null}</span>
                      ))}
                      {inEdges.map((e, i) => (
                        <span key={`i${i}`}>← {e.from}{e.why ? <span className="text-muted-foreground"> ({e.why})</span> : null}</span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div className="mt-2 flex justify-between font-sans text-muted-foreground">
        <span>{time(start)}</span>
        <span>
          calls to log.server per 15 min · <span className="text-brand-text">deploys</span> · <span className="text-destructive">restarts</span>
        </span>
        <span>now</span>
      </div>
    </figure>
  )
}
