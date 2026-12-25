// Modernized Provider & Payer ledger + Tufte hairline Quota meters for the Usage organ.
// Powered by GET /api/usage/overview (usage/overview.ts) so every row clearly distinguishes AP vs Personal and
// Plan-equivalent vs Metered API spend, with cache-hit micro-bars and SQL provenance (<Num>) on Anthropic rows.
import { Num } from "@/components/Num"
import { tokens, usd } from "@/lib/cost"
import { cn } from "@/lib/utils"
import type { Overview, PayerRow } from "@/lib/usageOverview"

const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })
const stamp = (t: number) => {
  const d = new Date(t)
  return new Date().toDateString() === d.toDateString() ? clock(t) : `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} ${clock(t)}`
}
const pct = (n: number) => `${Math.round(n * 100)}%`

function QuotaBar({ label, value, note }: { label: string; value: number; note?: string }) {
  const clamped = Math.max(0, Math.min(1, value))
  const tone = clamped >= 0.9 ? "bg-rose-500" : clamped >= 0.75 ? "bg-amber-500" : "bg-viz-model"
  return (
    <div className="flex min-w-[8.5rem] flex-col gap-1 tabular-nums">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium text-foreground">
          {pct(clamped)}
          {note ? <span className="ml-1 font-normal text-muted-foreground">· {note}</span> : null}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full transition-all", tone)} style={{ width: `${Math.max(2, clamped * 100)}%` }} />
      </div>
    </div>
  )
}

export function QuotaStrip({ overview }: { overview: Overview }) {
  const w = overview.quota.anthropic?.windows
  const now = overview.at
  const five = w?.["5h"]
  const seven = w?.["7d"]
  const live5 = five?.utilization !== undefined && (five.resetsAt ?? 0) > now
  const hit = overview.quota.agy?.lastExhaustion
  const proCapped = hit?.plan === "pro" && (hit.resetsAt ?? 0) > now

  if (!live5 && seven?.utilization === undefined && !proCapped) return null
  return (
    <div className="flex flex-wrap items-end gap-x-5 gap-y-2.5">
      {live5 && (
        <QuotaBar
          label={overview.quota.anthropic?.overageInUse ? "Claude 5h · overage" : "Claude 5h"}
          value={five!.utilization!}
          note={five!.resetsAt ? clock(five!.resetsAt) : undefined}
        />
      )}
      {seven?.utilization !== undefined && <QuotaBar label="Claude 7d" value={seven.utilization} />}
      {proCapped && (
        <div className="text-xs text-amber-500 tabular-nums">
          Gemini AI Pro capped · resets {stamp(hit!.resetsAt!)}
        </div>
      )}
    </div>
  )
}

function WhoBadge({ who, metered }: { who: string; metered: boolean }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span
        className={cn(
          "rounded px-1.5 py-px text-[10px] font-medium tracking-wide uppercase",
          who === "AP" ? "bg-viz-model/15 text-viz-model" : "bg-amber-500/15 text-amber-600 dark:text-amber-400",
        )}
      >
        {who}
      </span>
      <span
        className={cn(
          "rounded px-1.5 py-px text-[10px] font-medium tracking-wide uppercase",
          metered ? "bg-viz-tool/15 text-viz-tool" : "bg-muted text-muted-foreground",
        )}
      >
        {metered ? "Metered" : "Plan"}
      </span>
    </span>
  )
}

export function UsageTable({ payers, dayName }: { payers: PayerRow[]; dayName: string }) {
  if (!payers.length) return null
  return (
    <section className="flex flex-col text-xs tabular-nums" data-usage-table aria-label="Usage by provider and payer">
      <div className="hidden grid-cols-[minmax(0,1.65fr)_7.25rem_3.5rem_5.25rem_minmax(0,1.45fr)_5.5rem] gap-x-3 border-b pb-1.5 text-meta tracking-wide text-muted-foreground uppercase sm:grid">
        <span>Provider</span>
        <span>Account</span>
        <span className="text-right">Turns</span>
        <span className="text-right">Cache hit</span>
        <span className="text-right">Tokens in / cache / out</span>
        <span className="text-right">Dollars</span>
      </div>
      <ul className="flex flex-col divide-y">
        {payers.map((p) => {
          const qn =
            p.id.startsWith("anthropic-threads") || p.id === "google-api"
              ? "thread-cost"
              : p.id.startsWith("anthropic-cc")
                ? "cc"
                : undefined
          const inTok = p.tokens.input + p.tokens.cacheWrite
          return (
            <li
              key={p.id}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 sm:grid-cols-[minmax(0,1.65fr)_7.25rem_3.5rem_5.25rem_minmax(0,1.45fr)_5.5rem]"
            >
              <div className="flex min-w-0 flex-col">
                <span className="truncate font-medium text-foreground">{p.label}</span>
                <span className="text-meta text-muted-foreground">
                  {p.model} · {p.harness}
                </span>
              </div>
              <div className="hidden sm:block">
                <WhoBadge who={p.who} metered={p.metered} />
              </div>
              <span className="hidden text-right text-muted-foreground sm:inline">{p.turns.toLocaleString()}</span>
              <div className="hidden items-center justify-end gap-1.5 sm:flex">
                <span className="h-1 w-9 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-viz-other" style={{ width: `${Math.round(p.cacheHitRate * 100)}%` }} />
                </span>
                <span className="w-8 text-right text-muted-foreground">{p.tokens.cacheRead > 0 ? pct(p.cacheHitRate) : "—"}</span>
              </div>
              <span className="hidden text-right text-muted-foreground sm:inline">
                {tokens(inTok)} / {tokens(p.tokens.cacheRead)} / {tokens(p.tokens.output)}
              </span>
              <span className={cn("text-right font-medium", p.metered ? "text-foreground" : "text-muted-foreground")}>
                {!p.metered && p.usd > 0 ? <span className="mr-0.5 font-normal">≈</span> : null}
                {qn ? (
                  <Num q={qn} day={dayName}>
                    {usd(p.usd)}
                  </Num>
                ) : (
                  usd(p.usd)
                )}
              </span>
              <div className="col-span-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-meta text-muted-foreground sm:hidden">
                <WhoBadge who={p.who} metered={p.metered} />
                <span>{p.turns.toLocaleString()} {p.turns === 1 ? "turn" : "turns"}</span>
                {p.tokens.cacheRead > 0 && <span>{pct(p.cacheHitRate)} hit</span>}
                <span>
                  {tokens(inTok)} in / {tokens(p.tokens.cacheRead)} cache / {tokens(p.tokens.output)} out
                </span>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
