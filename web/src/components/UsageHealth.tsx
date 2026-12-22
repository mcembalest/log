// The Usage organ's Health & Reactions lens (7-day rolling window):
// Cache anatomy (cold wakes vs mid-turn busts vs normal writes vs reads/output), Decisions API ROI (recall precision +
// mail triage wakes saved), 7-day thread context/efficiency table, and automated Reactions ledger (usage/reactions.ts).
import { openArtifact } from "@/components/ArtifactCard"
import { cents, tokens, usd } from "@/lib/cost"
import { cn } from "@/lib/utils"
import { useOverview, type Overview } from "@/lib/usageOverview"
import { Skeleton } from "@/components/ui/skeleton"

const pct = (x: number) => `${Math.round(x * 100)}%`
const fmtDate = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" })

const ANATOMY_SERIES = [
  { key: "cacheWriteColdUsd", label: "Cache write · cold wake (>1h)", bg: "bg-amber-500", dot: "bg-amber-500" },
  { key: "cacheWriteBustUsd", label: "Cache write · mid-turn bust", bg: "bg-rose-500", dot: "bg-rose-500" },
  { key: "cacheWriteTurnUsd", label: "Cache write · incremental", bg: "bg-viz-tool", dot: "bg-viz-tool" },
  { key: "cacheReadUsd", label: "Cache read", bg: "bg-viz-model", dot: "bg-viz-model" },
  { key: "outputUsd", label: "Output", bg: "bg-viz-other", dot: "bg-viz-other" },
  { key: "inputUsd", label: "Uncached input", bg: "bg-muted-foreground/50", dot: "bg-muted-foreground/50" },
] as const

export function UsageHealth({ overview }: { overview?: Overview | null }) {
  const fetched = useOverview(overview ? undefined : "")
  const data = overview ?? fetched.data
  if (!data) return <Skeleton className="h-72 rounded-xl bg-muted/60" />

  const h = data.health
  const a = h.anatomy
  const totalAnatomy = a.cacheWriteColdUsd + a.cacheWriteBustUsd + a.cacheWriteTurnUsd + a.cacheReadUsd + a.outputUsd + a.inputUsd
  const totalCw = a.cacheWriteColdUsd + a.cacheWriteBustUsd + a.cacheWriteTurnUsd
  const maxThreadUsd = Math.max(...h.threads.map((t) => t.usd), 0.01)
  const rec = h.decisions.recall
  const mail = h.decisions.mail

  return (
    <div className="flex flex-col gap-8">
      {/* Top hairline summary strip — Tufte typography, zero boxy stat cards */}
      <section className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-3 border-b pb-4 tabular-nums">
        <div className="flex items-baseline gap-6">
          <div>
            <div className="text-meta tracking-wide text-muted-foreground uppercase">7-day thread spend</div>
            <div className="text-3xl font-semibold tracking-tight">{cents(h.totalUsd)}</div>
          </div>
          <div className="text-xs text-muted-foreground">
            <div>
              <span className="font-medium text-foreground">{pct(h.cacheHitRate)}</span> cache hit · {h.calls.toLocaleString()} calls
            </div>
            <div>
              <span className="font-medium text-foreground">{pct(totalAnatomy > 0 ? totalCw / totalAnatomy : 0)}</span> spent on cache writes ({cents(totalCw)})
            </div>
          </div>
        </div>
        <div className="flex items-baseline gap-6 text-xs text-muted-foreground">
          <div>
            <div className="text-meta uppercase">Cold wakes</div>
            <div className="text-sm font-medium text-foreground">
              {cents(a.cacheWriteColdUsd)} <span className="font-normal text-muted-foreground">({a.coldCount})</span>
            </div>
          </div>
          <div>
            <div className="text-meta uppercase">Mid-turn busts</div>
            <div className={cn("text-sm font-medium", a.bustCount > 0 ? "text-rose-500" : "text-emerald-500")}>
              {cents(a.cacheWriteBustUsd)} <span className="font-normal text-muted-foreground">({a.bustCount})</span>
            </div>
          </div>
        </div>
      </section>

      {/* Cache & Cost Anatomy — proportional stacked Tufte bar + aligned ledger */}
      <section className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-meta font-medium tracking-wide text-muted-foreground uppercase">7-day cost anatomy</h3>
          <span className="text-xs text-muted-foreground tabular-nums">Prefix-stable view.ts targets 0 mid-turn busts</span>
        </div>
        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
          {ANATOMY_SERIES.map((s) => {
            const v = a[s.key]
            const w = totalAnatomy > 0 ? (v / totalAnatomy) * 100 : 0
            if (w <= 0.2) return null
            return <div key={s.key} className={cn("h-full transition-all", s.bg)} style={{ width: `${w}%` }} title={`${s.label}: ${cents(v)} (${pct(v / totalAnatomy)})`} />
          })}
        </div>
        <div className="grid grid-cols-1 gap-x-8 gap-y-1.5 text-xs tabular-nums sm:grid-cols-2">
          {ANATOMY_SERIES.map((s) => {
            const v = a[s.key]
            const share = totalAnatomy > 0 ? v / totalAnatomy : 0
            return (
              <div key={s.key} className="flex items-center justify-between gap-3 py-0.5">
                <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
                  <span className={cn("size-2 shrink-0 rounded-full", s.dot)} />
                  <span className="truncate">{s.label}</span>
                </span>
                <span className="shrink-0">
                  <span className="font-medium text-foreground">{cents(v)}</span>
                  <span className="ml-2 inline-block w-9 text-right text-muted-foreground">{pct(share)}</span>
                </span>
              </div>
            )
          })}
        </div>
      </section>

      {/* Decisions API (gemini-decision-2) telemetry */}
      <section className="flex flex-col gap-2.5 border-t pt-5">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-meta font-medium tracking-wide text-muted-foreground uppercase">Decisions API · gemini-decision-2</h3>
          <span className="text-xs text-muted-foreground tabular-nums">$0.10 / 1M input · 0 output tokens</span>
        </div>
        <div className="grid grid-cols-1 gap-4 text-xs tabular-nums sm:grid-cols-2">
          <div className="flex flex-col gap-1 border-l-2 border-viz-other/60 pl-3">
            <div className="font-medium text-foreground">Recall precision filter</div>
            <div className="text-muted-foreground">
              {rec.filtered > 0 ? (
                <>
                  <span className="font-medium text-foreground">{rec.filtered}</span> filtered turns ·{" "}
                  <span className="font-medium text-foreground">{rec.poolTotal} → {rec.keptTotal}</span> hits kept ({rec.poolTotal > 0 ? pct(rec.keptTotal / rec.poolTotal) : "—"}) · avg{" "}
                  {rec.avgClsMs} ms · {usd(rec.cost)}
                </>
              ) : (
                <>Live since tonight ({rec.runs} cosine recalls over 7d; filtered counts accumulate on new messages)</>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-1 border-l-2 border-viz-model/60 pl-3">
            <div className="font-medium text-foreground">6h mail sweep triage</div>
            <div className="text-muted-foreground">
              {mail.total > 0 ? (
                <>
                  <span className="font-medium text-foreground">{mail.deferred}</span> FYIs deferred (wakes saved) ·{" "}
                  <span className="font-medium text-foreground">{mail.delivered}</span> asks delivered · {usd(mail.cost)}
                </>
              ) : (
                <>Live since tonight (triages queued 6h mailboxes before waking idle frontier threads)</>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 7-day Thread Context & Efficiency Leaderboard */}
      <section className="flex flex-col gap-2 border-t pt-5">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-meta font-medium tracking-wide text-muted-foreground uppercase">Threads · 7-day context & cache health</h3>
          <span className="text-xs text-muted-foreground">Amber context &gt; 120k</span>
        </div>
        <div className="hidden grid-cols-[minmax(0,1.6fr)_3.5rem_4.5rem_4.5rem_4.5rem_minmax(5rem,1fr)_4.5rem] gap-x-3 border-b pb-1 text-meta tracking-wide text-muted-foreground uppercase sm:grid">
          <span>Thread</span>
          <span className="text-right">Calls</span>
          <span className="text-right">Avg ctx</span>
          <span className="text-right">Hit</span>
          <span className="text-right">Cold / Bust</span>
          <span />
          <span className="text-right">7d spend</span>
        </div>
        <ul className="flex flex-col divide-y text-xs tabular-nums">
          {h.threads.map((t) => (
            <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-2 sm:grid-cols-[minmax(0,1.6fr)_3.5rem_4.5rem_4.5rem_4.5rem_minmax(5rem,1fr)_4.5rem]">
              <button
                type="button"
                onClick={() => t.id !== 1 && openArtifact(t.id)}
                className={cn("truncate text-left font-medium", t.id !== 1 && "cursor-pointer hover:underline")}
              >
                {t.title}
              </button>
              <span className="hidden text-right text-muted-foreground sm:inline">{t.calls}</span>
              <span className={cn("hidden text-right sm:inline", t.avgContext > 120_000 ? "font-medium text-amber-500" : "text-muted-foreground")}>
                {tokens(t.avgContext)}
              </span>
              <span className="hidden text-right text-muted-foreground sm:inline">{pct(t.cacheHitRate)}</span>
              <span className="hidden text-right sm:inline">
                <span className="text-muted-foreground">{cents(t.coldUsd)}</span>
                {t.busts > 0 && <span className="ml-1 font-medium text-rose-500">· {t.busts}b</span>}
              </span>
              <span className="hidden h-1.5 overflow-hidden rounded-full bg-muted sm:block">
                <span className="block h-full rounded-full bg-viz-model" style={{ width: `${(t.usd / maxThreadUsd) * 100}%` }} />
              </span>
              <span className="text-right font-medium">{cents(t.usd)}</span>
              <span className="col-span-2 text-meta text-muted-foreground sm:hidden">
                {t.calls} call{t.calls === 1 ? "" : "s"} · {tokens(t.avgContext)} avg ctx · {pct(t.cacheHitRate)} hit · cold {cents(t.coldUsd)}
                {t.busts > 0 ? ` · ${t.busts} bust${t.busts === 1 ? "" : "s"}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {/* Automated Reactions ledger (usage/reactions.ts) */}
      <section className="flex flex-col gap-2 border-t pt-5">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-meta font-medium tracking-wide text-muted-foreground uppercase">Reactions · automated feedback loop</h3>
          <span className="text-xs text-muted-foreground">usage/reactions.ts · re-measured after 7 days</span>
        </div>
        {!h.reactions.length ? (
          <div className="text-xs text-muted-foreground">No reactions recorded yet.</div>
        ) : (
          <ul className="flex flex-col divide-y text-xs tabular-nums">
            {h.reactions.map((r) => {
              const improved = r.after !== undefined && r.after < r.value
              return (
                <li key={r.key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
                  <div className="flex min-w-0 items-baseline gap-2.5">
                    <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">{r.rule}</span>
                    <span className="truncate font-medium">{r.title}</span>
                    <span className="shrink-0 text-meta text-muted-foreground">{fmtDate(r.at)}</span>
                  </div>
                  <div className="shrink-0 text-muted-foreground">
                    <span>{typeof r.value === "number" ? r.value.toFixed(1) : r.value}</span>
                    {r.after !== undefined ? (
                      <span className={cn("ml-1 font-medium", improved ? "text-emerald-500" : "text-amber-500")}>
                        → {r.after.toFixed(1)}
                      </span>
                    ) : (
                      <span className="ml-1.5 text-meta">awaiting 7d check</span>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
