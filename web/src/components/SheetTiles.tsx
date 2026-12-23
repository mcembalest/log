// Shared cell renderers for the Workers 2D Spreadsheet Canvas (2D cel tiles, structured 4-layer run tiles,
// compact ledger value cells, formula token highlighting, and spatial Rex panes).
import { useEffect, useState } from "react"
import { Star } from "lucide-react"
import { CostAlert } from "./CostAlert"
import { Answer, Glyph, stateOf, titleOf, type CelInfo, type State, type StructuredRun } from "./cel"
import { fit, mapHeight, type Rect } from "./mapFit"

export type SheetRow = {
  block: string
  info: CelInfo
  state: State
  stale: boolean
  lastAt: number
}

export const dur = (ms: number, m = Math.floor(Math.max(0, ms) / 60_000)) =>
  m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d`

export const ago = (at?: number) => (at ? `${dur(Date.now() - at)} ago` : "")
export const elapsed = (at?: number) => (at ? dur(Date.now() - at) : "")

export const fmtTok = (n?: number) => {
  if (!n || n <= 0) return ""
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M tok`
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}k tok`
  return `${n} tok`
}

export const stripPrefix = (result?: string) =>
  String(result ?? "")
    .replace(/^(?:DONE|FAILED|VERIFIED):\s*/i, "")
    .trim()

export const lastTouch = (i: CelInfo) => i.job?.end ?? i.job?.start ?? i.job?.set ?? i.since ?? 0

export const envLabel = (i: CelInfo) => {
  const j = i.job
  if (j) {
    const place = j.contained ? "container" : "mac"
    const m = j.model?.replace(/^[^/]+\//, "").replace(/^claude-/, "")
    if (m) return `${place} · ${m}`
    return i.formula && !i.formula.startsWith(">") ? `${place} · shell` : place
  }
  return i.program ? `mac · ${i.program}` : "shell"
}

export const timeLabel = (i: CelInfo, state: State) => {
  if (state === "working") return elapsed(i.job?.start ?? i.since) || "now"
  if (state === "waiting") {
    const t = i.job?.set ?? i.since
    return t ? dur(Date.now() - t) : "wait"
  }
  const t = lastTouch(i)
  return t ? ago(t) : ""
}

export const isCelAddr = (s: string) => /^[01]*\.[01]*$/.test(s)

export const isStaleCel = (i: CelInfo, state: State) => {
  const t = lastTouch(i)
  if (!t) return false
  const age = Date.now() - t
  if (state === "waiting") return age > 3_600_000
  if (state === "idle") return age > 24 * 3_600_000
  return false
}

export function FormulaTokens({ formula, onJump }: { formula: string; onJump?: (addr: string) => void }) {
  const parts = formula.split(/(-b\s+[01]*\.[01]*)/g)
  return (
    <span className="font-mono">
      {parts.map((p, idx) => {
        const m = p.match(/^-b\s+([01]*\.[01]*)$/)
        if (!m) {
          if (idx === 0 && p.startsWith(">")) {
            return (
              <span key={idx}>
                <span className="font-semibold text-brand-text">&gt;</span>
                {p.slice(1)}
              </span>
            )
          }
          return <span key={idx}>{p}</span>
        }
        return (
          <button
            key={idx}
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onJump?.(m[1])
            }}
            className="mx-0.5 inline-flex items-center rounded bg-brand/15 px-1 py-0 text-brand-text hover:bg-brand/25"
          >
            {p}
          </button>
        )
      })}
    </span>
  )
}

export function OutcomeBadge({ outcome }: { outcome: string }) {
  const cls =
    outcome === "DONE" || outcome === "VERIFIED"
      ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
      : outcome === "FAILED" || outcome === "lease expired"
        ? "bg-destructive/12 text-destructive"
        : outcome === "running"
          ? "bg-brand/12 text-brand-text"
          : outcome === "queued" || outcome === "waiting"
            ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
            : "bg-muted text-muted-foreground"
  const short = outcome === "ended (record not closed)" ? "ended" : outcome
  return <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${cls}`}>{short}</span>
}

export function ValueCell({
  row,
  showFx,
  sent,
  onAnswer,
  onJumpAddr,
}: {
  row: SheetRow
  showFx: boolean
  sent?: string
  onAnswer: (what: string) => void
  onJumpAddr: (addr: string) => void
}) {
  const { info: i, state } = row

  if (showFx) {
    return i.formula ? (
      <div className="line-clamp-2 font-mono text-[11px] leading-snug text-foreground/90">
        <FormulaTokens formula={i.formula} onJump={onJumpAddr} />
      </div>
    ) : (
      <span className="font-mono text-[11px] text-muted-foreground/60">— no formula —</span>
    )
  }

  if (i.status?.state === "blocked") {
    return (
      <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
        <Answer info={i} sent={sent} onSend={onAnswer} />
      </div>
    )
  }

  if (state === "working") {
    const live = i.stuck?.why || i.line || i.status?.msg || "running…"
    return (
      <div className="flex items-center gap-2 text-xs">
        <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-brand" />
        <span className={`line-clamp-2 font-mono text-[11.5px] ${i.stuck ? "text-amber-600 dark:text-amber-400" : "text-foreground/90"}`}>{live}</span>
      </div>
    )
  }

  if (state === "waiting") {
    const dep = i.job?.waitingOn ?? i.reads?.[0]
    return (
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <OutcomeBadge outcome={dep ? "waiting" : "queued"} />
        {dep ? (
          isCelAddr(dep) ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onJumpAddr(dep)
              }}
              className="font-mono text-[11px] text-brand-text hover:underline"
            >
              ← cel({dep})
            </button>
          ) : (
            <span className="font-mono text-[11px] text-muted-foreground">← {dep}</span>
          )
        ) : (
          <span className="line-clamp-1 font-mono text-[11px] text-muted-foreground">{i.line || "waiting for cel"}</span>
        )}
      </div>
    )
  }

  const outcome = i.job?.outcome
  const cleanResult = stripPrefix(i.job?.result ?? i.done)
  if (outcome && outcome !== "running") {
    return (
      <div className="flex items-start gap-1.5 text-xs">
        <OutcomeBadge outcome={outcome} />
        <div className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[12px] leading-snug text-foreground/90">{cleanResult || i.line || "—"}</span>
          {i.job?.landed && <span className="ml-1.5 inline-flex items-center font-mono text-[10px] text-emerald-700 dark:text-emerald-400">✓ {i.job.landed}</span>}
          {i.job?.canLand && (
            <span className="ml-1.5 inline-flex items-center rounded bg-amber-500/12 px-1 font-mono text-[10px] text-amber-700 dark:text-amber-400">
              unlanded
            </span>
          )}
        </div>
      </div>
    )
  }

  return <span className="line-clamp-1 font-mono text-[11px] text-muted-foreground/75">{i.line || "idle · shell"}</span>
}

// Physical Rex tiling view (backed by 2D balanced splits)
export function SheetPanes({
  cels: rawCels,
  aspect,
  blocks,
  picked,
  onPick,
}: {
  cels: { block: string; rect: Rect; layer: string }[]
  aspect: number
  blocks: Record<string, CelInfo>
  picked?: string
  onPick: (b: string) => void
}) {
  const cels = rawCels.filter((c) => blocks[c.block]?.label !== "log" && blocks[c.block]?.label !== "macro")
  const [narrow, setNarrow] = useState(() => (typeof window !== "undefined" ? window.innerWidth < 640 : false))
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)")
    const on = () => setNarrow(mq.matches)
    mq.addEventListener("change", on)
    return () => mq.removeEventListener("change", on)
  }, [])
  const rects = cels.map((c) => c.rect)
  const height = mapHeight(rects, narrow ? 360 : 900, aspect, narrow ? 540 : 620, narrow ? 48 : 84)
  const fitted = fit(rects, height, narrow ? 48 : 84)
  return (
    <div className="relative w-full" style={{ height }}>
      {cels.map((c, idx) => {
        const i = blocks[c.block]
        const state = stateOf(i)
        const active = picked === c.block
        const [x, y, rw, rh] = fitted[idx]
        const result = stripPrefix(i.job?.result ?? i.done) || i.line
        return (
          <button
            key={c.block}
            type="button"
            onClick={() => onPick(c.block)}
            style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${rw * 100}%`, height: `${rh * 100}%` }}
            className={`absolute flex flex-col justify-between overflow-hidden border border-border/70 p-2.5 text-left transition-colors ${
              active ? "z-10 bg-brand/[0.06] ring-2 ring-inset ring-brand" : "bg-background hover:bg-muted/30"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-[11px] font-medium">
                <Glyph i={i} />
                <span className="truncate">{i.label}</span>
              </span>
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{timeLabel(i, state)}</span>
            </div>
            <div className="truncate text-xs font-medium text-foreground">{titleOf(i)}</div>
            {result && <div className="truncate font-mono text-[10.5px] text-muted-foreground">{result}</div>}
          </button>
        )
      })}
    </div>
  )
}

export function CelTile2D({
  row,
  coord,
  isCursor,
  isPicked,
  isPre,
  isDep,
  sent,
  onAnswer,
  onSelect,
  onJumpAddr,
  showFx,
}: {
  row: SheetRow
  coord: string
  isCursor: boolean
  isPicked: boolean
  isPre: boolean
  isDep: boolean
  sent?: string
  onAnswer: (what: string) => void
  onSelect: () => void
  onJumpAddr: (addr: string) => void
  showFx: boolean
}) {
  const { info: i, state, stale } = row
  const jc = i.job?.cost ?? 0
  const jid = i.job?.id
  const tail = i.tail ?? (i.line ? [i.line] : [])
  const cleanResult = stripPrefix(i.job?.result ?? i.done)
  const outcome = i.job?.outcome

  const topAccent =
    state === "needs"
      ? "border-t-2 border-t-destructive"
      : state === "working"
        ? "border-t-2 border-t-brand"
        : state === "waiting"
          ? "border-t-2 border-t-amber-500/70"
          : "border-t-2 border-t-transparent"

  const tileStateCls = isCursor
    ? "z-10 bg-brand/[0.04] ring-2 ring-inset ring-brand"
    : isPicked
      ? "bg-brand/[0.03] ring-1 ring-inset ring-brand/60"
      : isPre || isDep
        ? "bg-brand/[0.025] ring-1 ring-inset ring-brand/40"
        : state === "needs"
          ? "bg-destructive/[0.035] hover:bg-destructive/[0.06]"
          : "bg-background hover:bg-muted/20"

  return (
    <div
      role="button"
      tabIndex={-1}
      data-cel={i.label}
      data-reads={i.reads?.join(" ") || undefined}
      onClick={onSelect}
      className={`group flex min-h-[148px] min-w-0 cursor-pointer flex-col justify-between overflow-hidden transition-colors sm:min-h-[176px] ${topAccent} ${tileStateCls} ${
        stale && !isCursor ? "opacity-75 hover:opacity-100" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-1.5 px-2 pt-2 pb-1 sm:gap-2 sm:px-3 sm:pt-2.5">
        <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
          <span
            className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-semibold tracking-wide sm:text-[9.5px] ${
              isCursor ? "bg-brand/15 text-brand-text" : "bg-muted/70 text-muted-foreground"
            }`}
          >
            {coord}
          </span>
          <Glyph i={i} />
          <span className="truncate font-mono text-[11px] font-semibold text-foreground sm:text-[11.5px]">{i.label}</span>
          {state === "working" && <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-brand" />}
          {i.layer === "floating" && <span className="rounded bg-sky-500/12 px-1 font-mono text-[9px] text-sky-700 dark:text-sky-400">float</span>}
          {isPre && <span className="hidden rounded bg-brand/12 px-1 font-mono text-[9px] text-brand-text sm:inline">← ref</span>}
          {isDep && <span className="hidden rounded bg-emerald-500/12 px-1 font-mono text-[9px] text-emerald-700 dark:text-emerald-400 sm:inline">dep →</span>}
          {i.ports && i.ports.length > 0 && (
            <span
              title={`Listening TCP ports: ${i.ports.map((p) => `:${p}`).join(", ")}`}
              className="shrink-0 rounded bg-emerald-500/10 px-1 font-mono text-[9px] text-emerald-700 dark:text-emerald-400"
            >
              :{i.ports[0]}
              {i.ports.length > 1 ? `+${i.ports.length - 1}` : ""}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {jc >= 100 && jid && <CostAlert cost={jc} item={{ kind: "job", id: jid }} />}
          <span
            className={`font-mono text-[10px] tabular-nums sm:text-[10.5px] ${
              state === "working"
                ? "font-medium text-brand-text"
                : stale && state === "waiting"
                  ? "font-medium text-amber-600 dark:text-amber-400"
                  : "text-muted-foreground"
            }`}
          >
            {timeLabel(i, state)}
          </span>
        </div>
      </div>

      <div className="px-2 pb-1.5 sm:px-3 sm:pb-2">
        <div className="line-clamp-1 text-[12px] font-medium leading-snug text-foreground sm:text-[13px]">{titleOf(i)}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1 gap-y-0.5 font-mono text-[9.5px] text-muted-foreground sm:gap-x-1.5 sm:text-[10px]">
          {i.repo && <span className="truncate text-foreground/75">{i.repo}</span>}
          {i.job?.from?.title && <span className="truncate">· {i.job.from.title}</span>}
          {(i.goal || i.job?.todo) && (
            <span
              className={`inline-flex items-center gap-0.5 ${
                i.goal?.priority ? "font-semibold text-amber-600 dark:text-amber-400" : "text-muted-foreground/90"
              }`}
              title={i.goal?.text ?? i.job?.todo}
            >
              <span>·</span>
              <Star className={`h-2.5 w-2.5 ${i.goal?.priority ? "fill-amber-500 text-amber-500" : ""}`} />
              <span className="max-w-[84px] truncate sm:max-w-[110px]">{i.job?.todo ?? i.goal?.id}</span>
            </span>
          )}
        </div>
      </div>

      <div className="mx-2 mb-2 min-w-0 flex-1 sm:mx-3 sm:mb-2.5">
        {showFx ? (
          <div className="h-full rounded-md border border-border/60 bg-muted/25 px-2 py-1.5 text-[10px] leading-snug text-foreground/90 sm:px-2.5 sm:py-2 sm:text-[11px]">
            {i.formula ? (
              <div className="line-clamp-3 break-words sm:line-clamp-4">
                <FormulaTokens formula={i.formula} onJump={onJumpAddr} />
              </div>
            ) : (
              <span className="font-mono text-muted-foreground/60">— no formula —</span>
            )}
          </div>
        ) : i.status?.state === "blocked" ? (
          <div className="space-y-1.5 rounded-md border border-destructive/30 bg-destructive/[0.06] p-1.5 sm:p-2" onClick={(e) => e.stopPropagation()}>
            <Answer info={i} sent={sent} onSend={onAnswer} />
          </div>
        ) : state === "working" ? (
          <div className="rounded-md border border-zinc-800/80 bg-zinc-950/95 px-2 py-1.5 font-mono text-[9.5px] leading-[1.4] text-zinc-200 sm:px-2.5 sm:py-2 sm:text-[10.5px] sm:leading-[1.45]">
            {i.stuck && <div className="mb-1 truncate text-amber-400">stuck: {i.stuck.why}</div>}
            {(tail.length ? tail.slice(-4) : [i.status?.msg || "running…"]).map((ln, idx) => (
              <div key={idx} className="truncate text-zinc-300/95">
                {ln}
              </div>
            ))}
          </div>
        ) : state === "waiting" ? (
          <div className="space-y-1 rounded-md border border-amber-500/25 bg-amber-500/[0.05] px-2 py-1.5 sm:space-y-1.5 sm:px-2.5 sm:py-2">
            <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
              <OutcomeBadge outcome={i.job?.waitingOn || i.reads?.[0] ? "waiting" : "queued"} />
              {(() => {
                const dep = i.job?.waitingOn ?? i.reads?.[0]
                if (!dep) return null
                return isCelAddr(dep) ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onJumpAddr(dep)
                    }}
                    className="font-mono text-[10px] text-brand-text hover:underline sm:text-[10.5px]"
                  >
                    ← cel({dep})
                  </button>
                ) : (
                  <span className="truncate font-mono text-[10px] text-muted-foreground sm:text-[10.5px]">← {dep}</span>
                )
              })()}
            </div>
            {tail.length > 0 && <div className="line-clamp-2 font-mono text-[9.5px] leading-snug text-muted-foreground sm:text-[10px]">{tail.slice(-2).join("\n")}</div>}
          </div>
        ) : outcome && outcome !== "running" ? (
          <div className="space-y-1 sm:space-y-1.5">
            <div className="flex flex-col items-start gap-1 sm:flex-row sm:gap-1.5">
              <OutcomeBadge outcome={outcome} />
              <div className="min-w-0 w-full flex-1 text-[11px] leading-snug text-foreground/90 sm:text-[11.5px]">
                <span className="line-clamp-2 break-words">{cleanResult || i.line || "—"}</span>
              </div>
            </div>
            {(i.job?.landed || i.job?.canLand) && (
              <div className="flex flex-wrap items-center gap-1 font-mono text-[9.5px] sm:gap-1.5 sm:text-[10px]">
                {i.job?.landed && <span className="truncate text-emerald-700 dark:text-emerald-400">✓ {i.job.landed}</span>}
                {i.job?.canLand && <span className="rounded bg-amber-500/12 px-1 py-0.5 text-amber-700 dark:text-amber-400">unlanded</span>}
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-md border border-border/50 bg-muted/25 px-2 py-1.5 font-mono text-[9.5px] leading-[1.4] text-muted-foreground sm:px-2.5 sm:py-2 sm:text-[10.5px] sm:leading-[1.45]">
            {(tail.length ? tail.slice(-3) : ["idle · shell"]).map((ln, idx) => (
              <div key={idx} className="truncate">
                {ln}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-1.5 border-t border-border/40 bg-muted/15 px-2 py-1 font-mono text-[9.5px] text-muted-foreground sm:gap-2 sm:px-3 sm:py-1.5 sm:text-[10px]">
        <span className="truncate">{envLabel(i)}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          {i.lastExit && i.lastExit.exitCode !== 0 && (
            <span className="rounded bg-destructive/12 px-1 text-[9px] text-destructive" title={i.lastExit.error ?? `exit ${i.lastExit.exitCode}`}>
              exit {i.lastExit.exitCode}
            </span>
          )}
          {i.job?.tokens ? <span className="hidden tabular-nums text-muted-foreground/80 sm:inline">{fmtTok(i.job.tokens)}</span> : null}
          {i.reads && i.reads.length > 0 && (
            <span className="flex shrink-0 items-center gap-1">
              {i.reads.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onJumpAddr(r)
                  }}
                  className="text-brand-text hover:underline"
                >
                  ←{r}
                </button>
              ))}
            </span>
          )}
        </span>
      </div>
    </div>
  )
}

export function RunTile2D({
  run,
  coord,
  isPicked,
  onPick,
}: {
  run: StructuredRun
  coord: string
  isPicked: boolean
  onPick: () => void
}) {
  const running = run.status === "running"
  const waiting = run.status === "waiting" || run.status === "queued"
  const state: State = running ? "working" : waiting ? "waiting" : run.status === "FAILED" ? "needs" : "idle"
  const cleanResult = stripPrefix(run.result ?? undefined)
  const t = run.ended ?? run.started ?? 0
  const topAccent = running
    ? "border-t-2 border-t-brand"
    : run.status === "FAILED"
      ? "border-t-2 border-t-destructive"
      : "border-t-2 border-t-emerald-500/40"

  return (
    <div
      role="button"
      tabIndex={-1}
      onClick={onPick}
      className={`flex min-h-[148px] min-w-0 cursor-pointer flex-col justify-between overflow-hidden transition-colors sm:min-h-[176px] ${topAccent} ${
        isPicked ? "z-10 bg-brand/[0.04] ring-2 ring-inset ring-brand" : "bg-background hover:bg-muted/20"
      }`}
    >
      <div className="flex items-center justify-between gap-1.5 px-2 pt-2 pb-1 sm:gap-2 sm:px-3 sm:pt-2.5">
        <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
          <span className="shrink-0 rounded bg-brand/12 px-1 py-0.5 font-mono text-[9px] font-semibold text-brand-text sm:text-[9.5px]">{coord}</span>
          <Glyph i={{ label: run.id, state }} />
          <span className="truncate font-mono text-[11px] font-semibold text-foreground sm:text-[11.5px]">{run.name ?? run.id.slice(-10)}</span>
          <span className="hidden shrink-0 rounded bg-violet-500/12 px-1 py-0.5 font-mono text-[9px] font-medium text-violet-700 dark:text-violet-300 sm:inline">
            stream-json
          </span>
        </div>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground sm:text-[10.5px]">{t ? ago(t) : ""}</span>
      </div>

      <div className="px-2 pb-1.5 sm:px-3 sm:pb-2">
        <div className="truncate font-mono text-[9.5px] text-muted-foreground sm:text-[10px]">{run.id}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-1 font-mono text-[9.5px] text-muted-foreground sm:gap-x-1.5 sm:text-[10px]">
          {run.repo && <span className="truncate text-foreground/75">{run.repo}</span>}
          {run.from?.title && <span className="truncate">· {run.from.title}</span>}
          {run.todo && <span className="truncate">· ★ {run.todo}</span>}
        </div>
      </div>

      <div className="mx-2 mb-2 min-w-0 flex-1 sm:mx-3 sm:mb-2.5">
        {running ? (
          <div className="rounded-md border border-zinc-800/80 bg-zinc-950/95 px-2 py-1.5 font-mono text-[9.5px] leading-[1.4] text-zinc-200 sm:px-2.5 sm:py-2 sm:text-[10.5px] sm:leading-[1.45]">
            <div className="text-brand-text">
              turn {run.progress?.turns ?? 0}
              {run.progress?.lastTool ? ` · ${run.progress.lastTool}` : ""}
            </div>
            {run.progress?.lastText && <div className="mt-0.5 line-clamp-2 text-zinc-300">{run.progress.lastText}</div>}
          </div>
        ) : (
          <div className="space-y-1 sm:space-y-1.5">
            <div className="flex flex-col items-start gap-1 sm:flex-row sm:gap-1.5">
              <OutcomeBadge outcome={run.status} />
              <span className="line-clamp-2 break-words text-[11px] leading-snug text-foreground/90 sm:text-[11.5px]">{cleanResult || "—"}</span>
            </div>
            {run.landed && <div className="truncate font-mono text-[9.5px] text-emerald-700 dark:text-emerald-400 sm:text-[10px]">✓ {run.landed}</div>}
            {run.canLand && (
              <span className="inline-block rounded bg-amber-500/12 px-1 py-0.5 font-mono text-[9.5px] text-amber-700 dark:text-amber-400 sm:text-[10px]">
                unlanded
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-1.5 border-t border-border/40 bg-muted/15 px-2 py-1 font-mono text-[9.5px] text-muted-foreground sm:gap-2 sm:px-3 sm:py-1.5 sm:text-[10px]">
        <span className="truncate">
          {run.place ?? "container"}
          {run.model ? ` · ${run.model}` : ""} · 4-layer
        </span>
        {run.dependsOn && run.dependsOn.length > 0 && <span className="truncate text-brand-text">← {run.dependsOn.length} dep</span>}
      </div>
    </div>
  )
}
