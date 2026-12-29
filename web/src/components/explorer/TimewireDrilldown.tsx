// In-place analytical drill-down panel for a selected Timewire strand or DNA pair.
// Clicking strands or partners here deepens analysis inside Topos without transporting away.
import { ArrowLeftRight, ArrowUpRight, Dna, X } from "lucide-react"
import {
  formatIsoDay,
  groupHueRgb,
  type CableGeometry,
  type PlacedFiber,
  type StrandAnalysis,
} from "@/components/explorer/timewire-model"
import { cn } from "@/lib/utils"

function rgbCss(fiber: PlacedFiber, geom: CableGeometry, isDark: boolean): string {
  const g = geom.groups[fiber.groupIndex]
  const rgb = groupHueRgb(g ?? { id: 0, title: "", kind: "other", threadCount: 0 }, fiber.groupIndex, isDark)
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`
}

export function TimewireDrilldown({
  analysis,
  geom,
  days,
  activeDay,
  isDark,
  helixMode,
  onToggleHelix,
  onSelectPartner,
  onSelectStrand,
  onJumpDay,
  onClear,
  onOpenThread,
}: {
  analysis: StrandAnalysis
  geom: CableGeometry
  days: string[]
  activeDay: number
  isDark: boolean
  helixMode: boolean
  onToggleHelix: (next: boolean) => void
  onSelectPartner: (partner: PlacedFiber | null) => void
  onSelectStrand: (fiber: PlacedFiber) => void
  onJumpDay: (day: number) => void
  onClear: () => void
  onOpenThread: (id: number) => void
}) {
  const { fiber, partner, partners, daily, totalSent, totalReceived, activeInteractionDays, peakInteractionDay } = analysis
  const colorA = rgbCss(fiber, geom, isDark)
  const colorB = partner
    ? partner.groupIndex === fiber.groupIndex
      ? isDark
        ? "rgb(94,212,232)"
        : "rgb(26,128,168)"
      : rgbCss(partner, geom, isDark)
    : isDark
      ? "rgb(148,184,232)"
      : "rgb(56,108,184)"

  const groupA = geom.groups[fiber.groupIndex]?.title
  const groupB = partner ? geom.groups[partner.groupIndex]?.title : undefined
  const dayLabel = formatIsoDay(days[activeDay])
  const cutDayPartners = analysis.byDayPartners.get(activeDay) ?? []
  const visibleCutPartners = partner
    ? cutDayPartners.filter((p) => p.partner.thread.id === partner.thread.id)
    : cutDayPartners

  const D = Math.max(1, daily.length)
  const maxRung = Math.max(1, ...daily.map((d) => Math.max(d.sent, d.received)))
  const maxAct = Math.max(1, ...daily.map((d) => d.activity))

  const topPartner = partners[0]?.partner ?? null

  return (
    <section
      className="rounded-lg border border-border/80 bg-muted/20 px-3 py-2.5 text-xs"
      data-timewire-drilldown
      aria-label={`Strand analysis for ${fiber.thread.title}`}
    >
      {/* Header: Strand / Pair identity + Double-helix toggle + explicit Open thread escape hatch */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor: colorA }} />
            <span className="truncate">{fiber.thread.title}</span>
            {groupA && <span className="shrink-0 text-[11px] font-normal text-muted-foreground">{groupA}</span>}
          </span>

          {partner ? (
            <>
              <ArrowLeftRight className="size-3 shrink-0 text-muted-foreground" />
              <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor: colorB }} />
                <span className="truncate">{partner.thread.title}</span>
                {groupB && <span className="shrink-0 text-[11px] font-normal text-muted-foreground">{groupB}</span>}
              </span>
              <button
                type="button"
                onClick={() => onSelectPartner(null)}
                className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                title="Show all partners of this strand"
              >
                All partners
              </button>
            </>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              {partners.length} interacting {partners.length === 1 ? "strand" : "strands"}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {partner ? (
            <button
              type="button"
              onClick={() => onToggleHelix(!helixMode)}
              aria-pressed={helixMode}
              data-timewire-helix-toggle
              className={cn(
                "inline-flex h-6 cursor-pointer items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors",
                helixMode
                  ? "border-foreground/50 bg-foreground text-background"
                  : "border-border bg-background text-foreground hover:bg-muted",
              )}
            >
              <Dna className="size-3" />
              <span>{helixMode ? "Double helix" : "Open double helix"}</span>
            </button>
          ) : topPartner ? (
            <button
              type="button"
              onClick={() => {
                onSelectPartner(topPartner)
                onToggleHelix(true)
              }}
              data-timewire-quick-helix
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-border bg-background px-2 text-[11px] font-medium text-foreground hover:bg-muted"
            >
              <Dna className="size-3" />
              <span className="max-w-[140px] truncate">Helix with {topPartner.thread.title}</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => onOpenThread(fiber.thread.id)}
            data-timewire-open-thread
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded border border-border px-2 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
            title={`Leave Topos and open ${fiber.thread.title}`}
          >
            <span>Open thread</span>
            <ArrowUpRight className="size-3" />
          </button>

          <button
            type="button"
            onClick={onClear}
            aria-label="Close strand analysis"
            className="flex size-6 cursor-pointer items-center justify-center rounded border border-border text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Summary metrics + interactive DNA base-pair timeline */}
      <div className="mt-2 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
            <span>
              <strong className="font-medium text-foreground">{totalSent}</strong> sent
            </span>
            <span>
              <strong className="font-medium text-foreground">{totalReceived}</strong> received
            </span>
            <span>
              <strong className="font-medium text-foreground">{activeInteractionDays}</strong> bonded days
            </span>
            <span>
              <strong className="font-medium text-foreground">{fiber.thread.total}</strong> total entries
            </span>
          </div>
          {peakInteractionDay != null && (
            <button
              type="button"
              onClick={() => onJumpDay(peakInteractionDay)}
              className="cursor-pointer rounded border border-border/80 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Peak: {formatIsoDay(days[peakInteractionDay])}
            </button>
          )}
        </div>

        {/* Clickable SVG DNA interaction timeline: upward = sent, downward = received, click = scrub day */}
        <div className="relative w-full">
          <svg
            viewBox={`0 0 ${Math.max(D * 8, 120)} 56`}
            preserveAspectRatio="none"
            className="h-14 w-full cursor-pointer rounded border border-border/50 bg-background/60"
            data-timewire-dna-timeline
            role="img"
            aria-label="Daily base-pair interactions over time; click any day to scrub"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              const frac = Math.max(0, Math.min(0.999, (e.clientX - rect.left) / Math.max(1, rect.width)))
              onJumpDay(Math.floor(frac * D))
            }}
          >
            {/* Midline */}
            <line
              x1={0}
              y1={28}
              x2={Math.max(D * 8, 120)}
              y2={28}
              stroke="currentColor"
              strokeOpacity={0.18}
              strokeWidth={0.8}
            />
            {daily.map((d, i) => {
              const stepW = Math.max(D * 8, 120) / D
              const cx = (i + 0.5) * stepW
              const barW = Math.max(1.5, Math.min(5, stepW * 0.65))
              const sentH = d.sent > 0 ? Math.max(2.5, (Math.sqrt(d.sent) / Math.sqrt(maxRung)) * 22) : 0
              const recvH = d.received > 0 ? Math.max(2.5, (Math.sqrt(d.received) / Math.sqrt(maxRung)) * 22) : 0
              const actDot = d.activity > 0 ? Math.max(0.8, (Math.sqrt(d.activity) / Math.sqrt(maxAct)) * 2.2) : 0
              return (
                <g key={d.day}>
                  {actDot > 0 && sentH === 0 && recvH === 0 && (
                    <circle cx={cx} cy={28} r={actDot} fill="currentColor" fillOpacity={0.18} />
                  )}
                  {sentH > 0 && (
                    <rect
                      x={cx - barW / 2}
                      y={28 - sentH}
                      width={barW}
                      height={sentH}
                      rx={1}
                      fill={colorA}
                      fillOpacity={d.day === activeDay ? 1 : 0.82}
                    />
                  )}
                  {recvH > 0 && (
                    <rect
                      x={cx - barW / 2}
                      y={28}
                      width={barW}
                      height={recvH}
                      rx={1}
                      fill={colorB}
                      fillOpacity={d.day === activeDay ? 1 : 0.82}
                    />
                  )}
                </g>
              )
            })}
            {/* Current cut-day hairline */}
            {(() => {
              const stepW = Math.max(D * 8, 120) / D
              const x = (activeDay + 0.5) * stepW
              return (
                <line
                  x1={x}
                  y1={2}
                  x2={x}
                  y2={54}
                  stroke="currentColor"
                  strokeOpacity={0.75}
                  strokeWidth={1.2}
                />
              )
            })()}
          </svg>
          <div className="mt-0.5 flex items-center justify-between text-[10px] text-muted-foreground">
            <span>{formatIsoDay(days[0])}</span>
            <span>Up: sent · Down: received · Click chart to scrub</span>
            <span>{formatIsoDay(days[days.length - 1])}</span>
          </div>
        </div>
      </div>

      {/* Partner strands + Cut-day breakdown */}
      <div className="mt-2.5 grid grid-cols-1 gap-3 border-t border-border/60 pt-2.5 sm:grid-cols-2">
        {/* Ranked partners */}
        <div className="min-w-0">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span>Interacting strands</span>
            <span className="font-normal">Click to pair</span>
          </div>
          {partners.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">No recorded cross-talk links for this strand yet.</p>
          ) : (
            <div className="flex max-h-36 flex-col gap-0.5 overflow-y-auto pr-0.5" data-timewire-partners>
              {partners.slice(0, 12).map((p) => {
                const isPaired = partner?.thread.id === p.partner.thread.id
                const pColor = rgbCss(p.partner, geom, isDark)
                return (
                  <button
                    key={p.partner.thread.id}
                    type="button"
                    onClick={() => onSelectPartner(isPaired ? null : p.partner)}
                    aria-pressed={isPaired}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-left transition-colors",
                      isPaired
                        ? "bg-muted font-medium text-foreground ring-1 ring-foreground/25"
                        : "text-foreground/90 hover:bg-muted/60",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: pColor }} />
                      <span className="truncate">{p.partner.thread.title}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                      {p.sent}↑ {p.received}↓ · {p.activeDays}d
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {/* Cut-day interaction breakdown */}
        <div className="min-w-0">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
            <span>Bonds on {dayLabel}</span>
            <span className="font-normal">{visibleCutPartners.length} active</span>
          </div>
          {visibleCutPartners.length === 0 ? (
            <div className="flex flex-col gap-1.5 text-[11px] text-muted-foreground">
              <span>No cross-talk on {dayLabel}.</span>
              {peakInteractionDay != null && peakInteractionDay !== activeDay && (
                <button
                  type="button"
                  onClick={() => onJumpDay(peakInteractionDay)}
                  className="w-fit cursor-pointer rounded border border-border px-2 py-0.5 text-foreground hover:bg-muted"
                >
                  Jump to peak day ({formatIsoDay(days[peakInteractionDay])})
                </button>
              )}
            </div>
          ) : (
            <div className="flex max-h-36 flex-col gap-0.5 overflow-y-auto pr-0.5" data-timewire-day-bonds>
              {visibleCutPartners.map((entry) => {
                const pColor = rgbCss(entry.partner, geom, isDark)
                const isPaired = partner?.thread.id === entry.partner.thread.id
                return (
                  <div
                    key={entry.partner.thread.id}
                    className="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-muted/60"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectPartner(isPaired ? null : entry.partner)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left text-foreground/90"
                      title="Pair this strand for DNA comparison"
                    >
                      <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: pColor }} />
                      <span className="truncate">{entry.partner.thread.title}</span>
                    </button>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                      {entry.sent > 0 && `→${entry.sent}`}
                      {entry.sent > 0 && entry.received > 0 && " "}
                      {entry.received > 0 && `←${entry.received}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelectStrand(entry.partner)}
                      className="shrink-0 cursor-pointer rounded px-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground"
                      title={`Refocus analysis on ${entry.partner.thread.title}`}
                    >
                      Focus
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
