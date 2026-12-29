// Provider & Payer ledger, Tufte hairline Quota meters, and strictly shadow-only routing preview for Usage.
// Powered by GET /api/usage/overview (usage/overview.ts + usage/shadow-routing.ts) so every row separates
// plan-included allowance ($0 cash overage), credit-funded API valuation, actual net cash / billed overage,
// and unknown/unverified balances without ever mutating live routing or issuing paid probes.
import { useState } from "react"
import { ChevronDown } from "lucide-react"
import { Num } from "@/components/Num"
import { tokens, usd } from "@/lib/cost"
import { cn } from "@/lib/utils"
import type { BalanceState, FundingCategory, Overview, PayerRow, ShadowRoutingSnapshot } from "@/lib/usageOverview"

const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })
const stamp = (t: number) => {
  const d = new Date(t)
  return new Date().toDateString() === d.toDateString() ? clock(t) : `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} ${clock(t)}`
}
const pct = (n: number) => `${Math.round(n * 100)}%`

export const quotaBarTone = (clamped: number, baseTone = "bg-provider-anthropic"): string =>
  clamped >= 0.9 ? "bg-rose-500" : clamped >= 0.75 ? "bg-amber-500" : baseTone

function QuotaBar({ label, value, note, baseTone = "bg-provider-anthropic" }: { label: string; value: number; note?: string; baseTone?: string }) {
  const clamped = Math.max(0, Math.min(1, value))
  const tone = quotaBarTone(clamped, baseTone)
  return (
    <div className="flex min-w-[8.5rem] flex-col gap-1 tabular-nums">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium text-foreground">
          {pct(clamped)}
          {note ? <span className="ml-1.5 font-normal text-muted-foreground">{note}</span> : null}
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
          label={overview.quota.anthropic?.overageInUse ? "Claude 5h (overage)" : "Claude 5h"}
          value={five!.utilization!}
          note={five!.resetsAt ? clock(five!.resetsAt) : undefined}
        />
      )}
      {seven?.utilization !== undefined && <QuotaBar label="Claude 7d" value={seven.utilization} />}
      {proCapped && (
        <div className="text-xs text-amber-500 tabular-nums">
          Gemini AI Pro capped, resets {stamp(hit!.resetsAt!)}
        </div>
      )}
    </div>
  )
}

const categoryOf = (p: PayerRow): FundingCategory => p.fundingCategory ?? (p.metered ? "credit_funded" : "plan_included")

const FUNDING_META: Record<FundingCategory, { label: string; cls: string }> = {
  plan_included: { label: "Plan ($0 cash)", cls: "bg-muted text-muted-foreground" },
  credit_funded: { label: "Credits (val.)", cls: "bg-viz-tool/15 text-viz-tool" },
  net_cash: { label: "Cash overage", cls: "bg-rose-500/15 text-rose-600 dark:text-rose-400" },
  unknown: { label: "Unverified", cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
}

const formatBalance = (bal?: BalanceState): string => {
  if (!bal) return "balance unknown"
  if (bal.status === "verified") return `balance ${usd(bal.remainingUsd)} verified`
  if (bal.status === "not_applicable") return "$0 cash verified"
  return "balance unknown"
}

const formatReason = (reason?: string | null): string => (reason ? reason.replace(/_/g, " ") : "unverified")

const fundingDetail = (p: PayerRow, cat: FundingCategory): string => {
  const fresh = p.authFreshness ? `auth ${p.authFreshness}` : "auth unknown"
  if (cat === "plan_included") {
    if (p.zeroCashGuaranteed) return `verified $0 cash, paid continuation off, ${fresh}`
    const reason = formatReason(p.holdReason)
    const cont = `paid continuation ${p.paidContinuation ?? "unknown"}`
    const cash = reason === cont ? "cash unknown" : `cash unknown (${reason})`
    return `${cash}, ${cont}, ${fresh}`
  }
  if (cat === "credit_funded") {
    const bal = formatBalance(p.creditBalance)
    const reason = formatReason(p.holdReason)
    const balRedundant = bal === "balance unknown" && (reason === "credit balance unknown" || reason === "balance unknown")
    const cash = p.zeroCashGuaranteed && p.netCashUsd === 0 ? "net cash $0 verified" : balRedundant ? "net cash unknown" : `net cash unknown (${reason})`
    const reload = `auto-reload ${p.autoReload ?? "unknown"}`
    const cw = p.cacheWriteUsd === "unknown" ? ", cache write unknown" : ""
    return `${bal}, ${reload}, ${cash}${cw}`
  }
  if (cat === "net_cash") {
    if (p.netCashUsd === "unknown") return `${formatReason(p.holdReason)}, billed cash unknown`
    return `billed cash ${usd(p.netCashUsd ?? p.usd)}`
  }
  const reason = formatReason(p.holdReason)
  return reason === "balance unknown" ? `balance unknown, ${fresh}` : `${reason}, balance unknown, ${fresh}`
}

function WhoBadge({ who, category, overageActive, zeroCashGuaranteed }: { who: string; category: FundingCategory; overageActive?: boolean; zeroCashGuaranteed?: boolean }) {
  const meta = FUNDING_META[category]
  const label =
    category === "plan_included"
      ? zeroCashGuaranteed
        ? "Plan ($0 cash)"
        : "Plan (unverified)"
      : category === "net_cash" && overageActive
        ? "Overage"
        : meta.label
  const cls =
    category === "plan_included" && !zeroCashGuaranteed
      ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
      : meta.cls
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span
        className={cn(
          "rounded px-1.5 py-px text-[10px] font-medium tracking-wide uppercase",
          who === "Personal" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-viz-model/15 text-viz-model",
        )}
      >
        {who}
      </span>
      <span className={cn("rounded px-1.5 py-px text-[10px] font-medium tracking-wide uppercase", cls)} data-funding-category={category}>
        {label}
      </span>
    </span>
  )
}

function ShadowRoutingStrip({ shadow }: { shadow: ShadowRoutingSnapshot }) {
  const [open, setOpen] = useState(false)
  const overrides =
    shadow.config.workRooms.length +
    shadow.config.personalRooms.length +
    shadow.config.workThreads.length +
    shadow.config.personalThreads.length
  const gateSummary = shadow.evidenceGate.map((g) => `${g.domainId}: ${g.recommendedMode}`).join(", ")

  return (
    <div className="mt-3 border-t pt-2.5 text-xs tabular-nums" data-shadow-routing>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 text-left text-muted-foreground hover:text-foreground"
      >
        <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <span className="rounded bg-muted px-1.5 py-px text-[10px] font-medium tracking-wide text-foreground uppercase">
            Shadow only (no live switch)
          </span>
          <span className="inline-flex flex-wrap items-center gap-x-2.5">
            <span>
              mode <span className="text-foreground">{shadow.mode}</span>
            </span>
            <span>
              default <span className="text-foreground">{shadow.config.defaultDomain}</span>
            </span>
            <span>{overrides > 0 ? `${overrides} override${overrides === 1 ? "" : "s"}` : "0 overrides"}</span>
          </span>
          <span className="hidden sm:inline">
            backup chain {shadow.failoverGuard.allowedHops}/{shadow.failoverGuard.totalHops} allowed
          </span>
        </span>
        <ChevronDown className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="mt-2.5 flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3 text-meta">
          <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
            <span>
              Passive dry-run over <code className="text-foreground">Log = f(config)</code> — zero live switching, zero paid probes, unverified statuses are informational
            </span>
            <span>gate: {gateSummary}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b text-[10px] tracking-wide text-muted-foreground uppercase">
                  <th className="py-1 pr-3 font-medium">Domain / Surface</th>
                  <th className="py-1 pr-3 font-medium">Model</th>
                  <th className="py-1 pr-3 font-medium">Shadow Payer</th>
                  <th className="py-1 pr-3 font-medium">Funding</th>
                  <th className="py-1 pr-3 font-medium">Auth / Freshness</th>
                  <th className="py-1 font-medium">Decision / Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {shadow.plans.map((pl) => {
                  const meta = FUNDING_META[pl.fundingCategory]
                  const label = pl.fundingCategory === "plan_included" && !pl.zeroCashGuaranteed ? "Plan (unverified)" : meta.label
                  const cls =
                    pl.fundingCategory === "plan_included" && !pl.zeroCashGuaranteed
                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                      : meta.cls
                  const scope = pl.authProvenance ? `${pl.authProvenance.scope.serviceUser}@${pl.authProvenance.scope.hostId}` : "unscoped"
                  return (
                    <tr key={`${pl.domainId}:${pl.surface}`}>
                      <td className="py-1.5 pr-3 font-medium text-foreground">
                        {pl.domainId} / {pl.surface}
                      </td>
                      <td className="py-1.5 pr-3 text-muted-foreground">{pl.requestedModel}</td>
                      <td className="py-1.5 pr-3 text-foreground">{pl.effectivePayer ?? pl.requestedPayer ?? "—"}</td>
                      <td className="py-1.5 pr-3">
                        <span className={cn("rounded px-1.5 py-px text-[10px] font-medium uppercase", cls)}>{label}</span>
                      </td>
                      <td className="py-1.5 pr-3 text-muted-foreground">
                        {pl.authFreshness ?? "unknown"} ({scope})
                      </td>
                      <td className="py-1.5 text-muted-foreground">
                        {pl.decision === "allow_zero_cash"
                          ? `zero cash verified (${formatBalance(pl.creditBalance)})`
                          : `shadow unverified: ${formatReason(pl.holdReason ?? pl.blockReason)}`}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {shadow.launchReservation && (
            <div className="flex flex-col gap-0.5 border-t pt-2 text-muted-foreground" data-shadow-reservation>
              <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                <span className="font-medium text-foreground">Launch reservation (shadow, unenforced):</span>
                <span>{shadow.launchReservation.shadowDecision.replace(/_/g, " ")}</span>
                <span>
                  slots {shadow.launchReservation.availableConcurrencySlots}/{shadow.launchReservation.maxConcurrentLaunches}
                </span>
                <span>lag {Math.round(shadow.launchReservation.providerBillingLagMs / 60_000)}m</span>
                {shadow.launchReservation.holdReasons.length > 0 && (
                  <span>{shadow.launchReservation.holdReasons.map((r) => r.replace(/_/g, " ")).join(", ")}</span>
                )}
              </span>
              <span>{shadow.launchReservation.rationale}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
            <span className="font-medium text-foreground">Backup chain ({shadow.failoverGuard.switchAll ? "all domains" : shadow.config.defaultDomain}):</span>
            {shadow.failoverGuard.hops.map((h) => (
              <span
                key={`${h.index}:${h.modelId}`}
                className={cn(
                  "rounded px-1.5 py-px text-[10px]",
                  h.allowed ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-muted text-muted-foreground",
                )}
                title={h.codes.length ? h.codes.join(", ") : "allowed"}
              >
                {h.modelId}
                {!h.allowed && h.codes[0] ? ` (${h.codes[0].replace(/_/g, " ")})` : ""}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

const providerDotClass = (id: string): string => {
  if (id === "agy-pro") return "bg-provider-gemini-alt"
  if (id.startsWith("google-") || id.startsWith("agy-")) return "bg-provider-gemini"
  if (id.startsWith("anthropic-cc")) return "bg-provider-anthropic-alt"
  if (id.startsWith("anthropic-")) return "bg-provider-anthropic"
  if (id.startsWith("openai")) return "bg-provider-openai"
  if (id.startsWith("local")) return "bg-provider-local"
  return "bg-muted-foreground/50"
}

export const payerQueryName = (id: string): string | undefined => {
  if (id.startsWith("anthropic-threads") || id.startsWith("google-api")) return "thread-cost"
  if (id.startsWith("anthropic-cc")) return "cc"
  if (id.startsWith("google-helium")) return "pi-jobs"
  return undefined
}

export function UsageTable({ payers, dayName, shadow }: { payers: PayerRow[]; dayName: string; shadow?: ShadowRoutingSnapshot }) {
  if (!payers.length && !shadow) return null
  return (
    <section className="flex flex-col text-xs tabular-nums" data-usage-table aria-label="Usage by provider and payer">
      {payers.length > 0 && (
        <>
          <div className="hidden grid-cols-[minmax(0,1.65fr)_9.5rem_3.5rem_5.25rem_minmax(0,1.35fr)_6rem] gap-x-3 border-b pb-1.5 text-meta tracking-wide text-muted-foreground uppercase sm:grid">
            <span>Provider</span>
            <span>Funding</span>
            <span className="text-right">Turns</span>
            <span className="text-right">Cache hit</span>
            <span className="text-right">Tokens in / cache / out</span>
            <span className="text-right">Valuation</span>
          </div>
          <ul className="flex flex-col divide-y">
            {payers.map((p) => {
              const cat = categoryOf(p)
              const qn = payerQueryName(p.id)
              const inTok = p.tokens.input + p.tokens.cacheWrite
              const detail = fundingDetail(p, cat)
              const isValuationOnly = cat === "plan_included" || cat === "credit_funded"
              return (
                <li
                  key={p.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 sm:grid-cols-[minmax(0,1.65fr)_9.5rem_3.5rem_5.25rem_minmax(0,1.35fr)_6rem]"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                      <span className={cn("size-2 shrink-0 rounded-xs", providerDotClass(p.id))} aria-hidden="true" />
                      <span className="truncate">{p.label}</span>
                    </span>
                    <span className="flex flex-wrap items-baseline gap-x-2 text-meta text-muted-foreground">
                      <span className="font-mono">{p.model}</span>
                      <span>{p.harness}</span>
                    </span>
                    <span className="text-meta text-muted-foreground/85">{detail}</span>
                  </div>
                  <div className="hidden sm:block">
                    <WhoBadge who={p.who} category={cat} overageActive={p.overageActive} zeroCashGuaranteed={p.zeroCashGuaranteed} />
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
                  <span
                    className={cn("text-right font-medium", cat === "net_cash" || cat === "credit_funded" ? "text-foreground" : "text-muted-foreground")}
                    title={detail}
                  >
                    {isValuationOnly && p.usd > 0 ? <span className="mr-0.5 font-normal">≈</span> : null}
                    {qn ? (
                      <Num q={qn} day={dayName}>
                        {usd(p.usd)}
                      </Num>
                    ) : (
                      usd(p.usd)
                    )}
                  </span>
                  <div className="col-span-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-meta text-muted-foreground sm:hidden">
                    <WhoBadge who={p.who} category={cat} overageActive={p.overageActive} zeroCashGuaranteed={p.zeroCashGuaranteed} />
                    <span>
                      {p.turns.toLocaleString()} {p.turns === 1 ? "turn" : "turns"}
                    </span>
                    {p.tokens.cacheRead > 0 && <span>{pct(p.cacheHitRate)} hit</span>}
                    <span>
                      {tokens(inTok)} in / {tokens(p.tokens.cacheRead)} cache / {tokens(p.tokens.output)} out
                    </span>
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {shadow && <ShadowRoutingStrip shadow={shadow} />}
    </section>
  )
}
