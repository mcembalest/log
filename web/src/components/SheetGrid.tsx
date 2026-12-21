// The Workers worksheet: Excel's formula bar + evaluated value grid over the live rexcel sheet.
// Agents keep driving `rexcel set` (one formula line in ~/.log/macros); every column here derives automatically from
// the formula, Rex's program status and the job record. Editing in `fx` or adding a row calls the exact same `rexcel`
// CLI (/api/sheet/set), so the user and agents share one seam.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Grid2x2, Plus, Rows3, Terminal, X } from "lucide-react"
import { Answer, Glyph, celName, postSheet, shownState, stateOf, stopped, titleOf, windowOf, type CelInfo, type Sheet } from "@/components/cel"
import { CostAlert } from "@/components/CostAlert"
import { fit, mapHeight, type Rect } from "@/components/mapFit"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

type Costs = { job: (j?: { id?: string; cost?: number }) => number | undefined; todo: (t: string) => number | undefined }
type Row = [string, CelInfo]

const STATE_ORDER = { needs: 0, working: 1, waiting: 2, idle: 3 } as const
const MODELS = ["sonnet", "opus", "haiku"] as const
const QUICK_CWDS = ["~/Code/log", "~/Code/aplang", "~/Artifacts/Log", "~/Workers"]

const tilde = (p?: string) => p?.replace(/^\/Users\/[^/]+/, "~") ?? ""
const dur = (ms: number, m = Math.max(0, Math.floor(ms / 60000))) => (m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d`)
const shortDur = (ms: number, m = Math.max(0, Math.floor(ms / 60000))) => (m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`)
const bgOf = (i: CelInfo) => (i as CelInfo & { background?: string }).background
const hasWork = (i: CelInfo) => !!(i.formula || i.job)
const touchedAt = (i: CelInfo) => i.job?.end ?? i.job?.start ?? i.job?.set ?? i.since ?? 0

// Strip redundant leading verdict token since the outcome badge carries it.
const cleanResult = (s?: string) => s?.replace(/^(?:DONE|FAILED|VERIFIED):\s*/i, "").trim()

const modelShort = (m?: string) => m?.replace(/^[^/]+\//, "").replace(/^claude-/, "")

// Highlight -b .xx cell references inside a formula, clickable to jump to that cel.
function FormulaText({ text, onJump, className }: { text: string; onJump?: (addr: string) => void; className?: string }) {
  const parts = text.split(/(-b[\s=]*[01]*\.[01]*)/g)
  const isAgent = /^\s*>/.test(text)
  return (
    <span className={cn("font-mono text-xs break-words", className)}>
      {parts.map((part, idx) => {
        const m = part.match(/^-b[\s=]*([01]*\.[01]*)$/)
        if (m) {
          const addr = m[1]
          return onJump ? (
            <button
              key={idx}
              type="button"
              onClick={(e) => { e.stopPropagation(); onJump(addr) }}
              className="mx-0.5 inline-flex items-center rounded bg-brand/12 px-1 py-px text-brand-text hover:bg-brand/20"
            >
              {part}
            </button>
          ) : (
            <span key={idx} className="mx-0.5 rounded bg-brand/12 px-1 py-px text-brand-text">{part}</span>
          )
        }
        if (idx === 0 && isAgent) {
          const rest = part.replace(/^\s*>\s*/, "")
          return <span key={idx}><span className="font-semibold text-brand-text">&gt; </span>{rest}</span>
        }
        return <span key={idx}>{part}</span>
      })}
    </span>
  )
}

function OutcomeBadge({ outcome, stale }: { outcome: string; stale?: boolean }) {
  const up = outcome.toUpperCase()
  const label = stale ? "ENDED" : up === "DONE" || up === "VERIFIED" || up === "FAILED" || up === "QUEUED" || up === "STOPPED" ? up : outcome
  const tone = stale
    ? "bg-muted text-muted-foreground"
    : up === "DONE" || up === "VERIFIED"
      ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-400"
      : up === "FAILED"
        ? "bg-destructive/12 text-destructive"
        : up === "QUEUED" || up === "WAITING" || up === "STOPPED"
          ? "bg-amber-500/12 text-amber-700 dark:text-amber-400"
          : "bg-muted text-muted-foreground"
  return <span className={cn("inline-flex shrink-0 items-center rounded px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium tracking-wide", tone)}>{label}</span>
}

// What a cel evaluates to right now (the Excel "cell value").
function ValueCell({
  block,
  info: i,
  sent,
  onAnswer,
  onJump,
  showFx,
}: {
  block: string
  info: CelInfo
  sent?: string
  onAnswer: (b: string, what: string) => void
  onJump: (addr: string) => void
  showFx: boolean
}) {
  if (showFx) {
    return i.formula ? <FormulaText text={i.formula} onJump={onJump} className="line-clamp-2 text-foreground/90" /> : <span className="font-mono text-xs text-muted-foreground/60">— no formula</span>
  }
  if (i.status?.state === "blocked") {
    return (
      <div className="flex flex-col gap-1.5" onClick={(e) => e.stopPropagation()}>
        {i.choices?.question && <span className="text-xs font-medium text-foreground">{i.choices.question}</span>}
        <Answer info={i} sent={sent} onSend={(w) => onAnswer(block, w)} />
      </div>
    )
  }
  const s = stateOf(i)
  const j = i.job
  const stale = Boolean((j as { stale?: boolean } | undefined)?.stale)
  if (stopped(i)) {
    return (
      <div className="flex items-baseline gap-1.5 min-w-0">
        <OutcomeBadge outcome="stopped" />
        <span className="line-clamp-2 font-mono text-xs text-muted-foreground">{i.status?.msg ?? i.line ?? "stopped"}</span>
      </div>
    )
  }
  if (s === "working") {
    const live = i.stuck ? `stuck: ${i.stuck.why}` : bgOf(i) ? [bgOf(i), i.line].filter(Boolean).join(" · ") : (i.status?.msg ?? i.line)
    return (
      <div className="flex items-baseline gap-1.5 min-w-0">
        <span className="inline-flex shrink-0 items-center rounded bg-brand/12 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium tracking-wide text-brand-text">LIVE</span>
        <span className="line-clamp-2 font-mono text-xs text-foreground/90">{live || "running…"}</span>
      </div>
    )
  }
  if (s === "waiting") {
    const waitAge = j?.set ? Date.now() - j.set : 0
    const oldQueue = !j?.waitingOn && waitAge > 3_600_000
    return (
      <div className="flex flex-wrap items-baseline gap-1.5 min-w-0">
        {j?.waitingOn ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onJump(j.waitingOn!) }}
            className="inline-flex items-center rounded bg-amber-500/12 px-1.5 py-0.5 font-mono text-[10px] leading-none font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-400"
          >
            waits on {j.waitingOn}
          </button>
        ) : (
          <OutcomeBadge outcome="queued" />
        )}
        <span className={cn("line-clamp-1 font-mono text-xs", oldQueue ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
          {oldQueue ? `queued ${dur(waitAge)} without starting` : (i.line ?? "waiting for cel")}
        </span>
      </div>
    )
  }
  if (j?.outcome) {
    const text = cleanResult(j.result) || i.done || i.line
    return (
      <div className="flex flex-col gap-0.5 min-w-0">
        <div className="flex items-baseline gap-1.5 min-w-0">
          <OutcomeBadge outcome={j.outcome} stale={stale} />
          {text && <span className="line-clamp-2 text-xs leading-snug text-foreground/85">{text}</span>}
        </div>
        {(j.landed || j.canLand) && (
          <div className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
            {j.landed ? <span className="text-emerald-700 dark:text-emerald-400">✓ landed {j.landed}</span> : <span className="text-amber-700 dark:text-amber-400">● unlanded commit</span>}
          </div>
        )}
      </div>
    )
  }
  return <span className="font-mono text-xs text-muted-foreground/70">{i.line || "idle · shell"}</span>
}

// Time column: elapsed while running, wait age while waiting, relative age once ended.
function timeOf(i: CelInfo, now: number): { text: string; warn?: boolean } {
  const s = shownState(i)
  const j = i.job
  if (s === "working") {
    const t = j?.start ?? i.since
    return { text: t ? dur(now - t) : "now" }
  }
  if (s === "waiting") {
    const t = j?.set ?? i.since
    const ms = t ? now - t : 0
    return { text: t ? shortDur(ms) : "", warn: !j?.waitingOn && ms > 3_600_000 }
  }
  const t = j?.end ?? j?.start ?? i.since
  return { text: t ? `${shortDur(now - t)} ago` : "" }
}

// ---- Spatial Panes view (Rex's split tree, now showing real titles & values) ----
const EPS = 0.002
function edge(from: Rect, to: Rect) {
  const [fx, fy, fw, fh] = from
  const [tx, ty, tw, th] = to
  const ys = [Math.max(fy, ty), Math.min(fy + fh, ty + th)]
  const xs = [Math.max(fx, tx), Math.min(fx + fw, tx + tw)]
  const midY = (ys[0] + ys[1]) / 2
  const midX = (xs[0] + xs[1]) / 2
  if (ys[1] - ys[0] > EPS && Math.abs(fx + fw - tx) < EPS) return { x: tx, y: midY, Icon: ArrowRight }
  if (ys[1] - ys[0] > EPS && Math.abs(tx + tw - fx) < EPS) return { x: fx, y: midY, Icon: ArrowLeft }
  if (xs[1] - xs[0] > EPS && Math.abs(fy + fh - ty) < EPS) return { x: midX, y: ty, Icon: ArrowDown }
  if (xs[1] - xs[0] > EPS && Math.abs(ty + th - fy) < EPS) return { x: midX, y: fy, Icon: ArrowUp }
}

function SheetPanes({ sheet, sel, pick, costs, showFx }: { sheet: Sheet; sel?: string; pick: (b: string) => void; costs: Costs; showFx: boolean }) {
  const { cels: all, aspect } = windowOf(sheet)
  const bar = all.find((c) => sheet.blocks[c.block]?.label === "macro")
  const frames = useMemo(() => all.filter((c) => c !== bar), [all, bar])
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [room, setRoom] = useState<number>()
  const height = mapHeight(frames.map((c) => c.rect as Rect), width, aspect, room ?? innerHeight - 240, 56, 76)
  const cels = useMemo(() => {
    const fitted = fit(frames.map((c) => c.rect as Rect), height, 56)
    return frames.map((c, n) => ({ ...c, rect: fitted[n] }))
  }, [frames, height])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setWidth(r.width)
      setRoom(Math.max(300, Math.floor(innerHeight - r.top - 48)))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    addEventListener("resize", measure)
    return () => { ro.disconnect(); removeEventListener("resize", measure) }
  }, [])
  const at = new Map(cels.map((c) => [sheet.blocks[c.block]?.label, c]))
  const links = cels.flatMap((c) => (sheet.blocks[c.block]?.reads ?? []).map((from) => ({ reader: c.block, from, mark: at.get(from) && edge(at.get(from)!.rect, c.rect) })))
  return (
    <div ref={box} className="relative w-full p-1.5" style={{ height }}>
      {cels.map((c) => {
        const [x, y, w, h] = c.rect
        const i = sheet.blocks[c.block]
        if (!i) return null
        const val = showFx ? i.formula : cleanResult(i.job?.result) || i.line
        const lines = Math.min(2, Math.max(0, Math.floor((h * height - 42) / 16)))
        return (
          <button
            key={c.block}
            data-cel={i.label}
            data-use="Open cel"
            onClick={() => pick(c.block)}
            aria-label={`${celName(i)}: ${titleOf(i)}`}
            style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` }}
            className="absolute p-0.5"
          >
            <span
              className={cn(
                "flex h-full w-full flex-col gap-0.5 overflow-hidden rounded-md border px-2 py-1.5 text-left transition-colors hover:bg-muted/60",
                shownState(i) === "needs" ? "border-destructive/60 bg-destructive/[0.04]" : hasWork(i) ? "bg-background" : "bg-muted/30",
                c.block === sel && "ring-2 ring-brand",
              )}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Glyph i={i} className="size-3" />
                <span className="font-mono text-meta font-medium text-muted-foreground">{i.label}</span>
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{titleOf(i)}</span>
                {i.job?.outcome && <OutcomeBadge outcome={i.job.outcome} stale={Boolean((i.job as { stale?: boolean }).stale)} />}
                <CostAlert cost={costs.job(i.job)} item={{ kind: "job", id: i.job?.id ?? "" }} className="shrink-0" />
              </span>
              {lines > 0 && val && (
                <span className="font-mono text-[11px] leading-4 text-muted-foreground" style={{ display: "-webkit-box", WebkitBoxOrient: "vertical", WebkitLineClamp: lines, overflow: "hidden" }}>
                  {val}
                </span>
              )}
            </span>
          </button>
        )
      })}
      {links.map(({ reader, from, mark }) =>
        mark ? (
          <span
            key={`${from}>${reader}`}
            data-reads={`${from}>${sheet.blocks[reader]?.label}`}
            title={`${celName(sheet.blocks[reader])} reads cel(${from})`}
            style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%` }}
            className="pointer-events-none absolute z-10 grid size-5 -translate-1/2 place-items-center rounded-full border bg-background text-muted-foreground"
          >
            <mark.Icon className="size-3" />
          </span>
        ) : null,
      )}
    </div>
  )
}

export function SheetGrid({
  sheet,
  sel,
  pick,
  costs,
  sent,
  answer,
  editTrigger,
}: {
  sheet: Sheet
  sel?: string
  pick: (b: string) => void
  costs: Costs
  sent: Record<string, string>
  answer: (b: string, what: string) => void
  editTrigger?: number
}) {
  const { cels: all } = windowOf(sheet)
  const macroBlock = all.find((c) => sheet.blocks[c.block]?.label === "macro")?.block
  const rows: Row[] = useMemo(() => {
    const list: Row[] = all
      .filter((c) => sheet.blocks[c.block] && sheet.blocks[c.block].label !== "macro")
      .map((c) => [c.block, sheet.blocks[c.block]] as Row)
    return list.sort(([, a], [, b]) => {
      const sa = STATE_ORDER[shownState(a)]
      const sb = STATE_ORDER[shownState(b)]
      if (sa !== sb) return sa - sb
      return touchedAt(b) - touchedAt(a)
    })
  }, [all, sheet])

  // Active row for Excel cursor + formula bar (follows `sel` when inspector is open, else defaults to first row).
  const [cursor, setCursor] = useState<string>()
  const activeBlock = (sel && sheet.blocks[sel] ? sel : undefined) ?? (cursor && sheet.blocks[cursor] ? cursor : rows[0]?.[0])
  const activeInfo = activeBlock ? sheet.blocks[activeBlock] : undefined

  const [showFx, setShowFx] = useState(false)
  const [panes, setPanes] = useState(false)
  const [editing, setEditing] = useState<null | "edit" | "new">(null)
  const [draft, setDraft] = useState("")
  const [cwd, setCwd] = useState("~/Code/log")
  const [model, setModel] = useState<(typeof MODELS)[number]>("sonnet")
  const [uncontained, setUncontained] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const [copied, setCopied] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const openEdit = (mode: "edit" | "new", info?: CelInfo) => {
    setErr(undefined)
    if (mode === "new") {
      setDraft("> ")
      setCwd(tilde(info?.cwd) || "~/Code/log")
      setModel("sonnet")
      setUncontained(false)
      setEditing("new")
    } else if (info && info.label !== "macro") {
      setDraft(info.formula ?? "")
      const rawCwd = tilde(info.cwd)
      setCwd(rawCwd && !rawCwd.includes("/worktrees/") ? rawCwd : info.repo ? (info.repo.startsWith("Artifacts/") ? `~/${info.repo}` : `~/Code/${info.repo}`) : "~/Code/log")
      const m = modelShort(info.job?.model)
      setModel(m === "opus" || m === "haiku" ? m : "sonnet")
      setUncontained(info.job ? !info.job.contained : false)
      setEditing("edit")
    }
    setTimeout(() => inputRef.current?.focus(), 0)
  }

  // Triggered from the Inspector's "Edit formula" button.
  useEffect(() => {
    if (editTrigger && activeInfo) openEdit("edit", activeInfo)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editTrigger])

  const submitFormula = async () => {
    const f = draft.trim()
    if (!f || busy) return
    setBusy(true)
    setErr(undefined)
    const isAgent = f.startsWith(">")
    const targetAddr = editing === "edit" && activeInfo && /^[01]*\.[01]*$/.test(activeInfo.label) ? activeInfo.label : undefined
    const isWorking = editing === "edit" && activeInfo && shownState(activeInfo) === "working"
    const res = await postSheet("set", {
      ...(targetAddr ? { addr: targetAddr } : {}),
      formula: f,
      ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
      ...(isAgent ? { model, uncontained } : {}),
      ...(isWorking ? { replace: true } : {}),
    })
    setBusy(false)
    if (res.error) setErr(res.error)
    else setEditing(null)
  }

  // Precedents & dependents of the active cel (Excel trace highlights).
  const activeLabel = activeInfo?.label
  const precedents = useMemo(() => new Set(activeInfo?.reads ?? []), [activeInfo])
  const dependents = useMemo(
    () => new Set(activeLabel ? rows.filter(([, i]) => i.reads?.includes(activeLabel)).map(([, i]) => i.label) : []),
    [activeLabel, rows],
  )

  const jumpToAddr = (addr: string) => {
    const hit = rows.find(([, i]) => i.label === addr)?.[0]
    if (hit) {
      setCursor(hit)
      pick(hit)
    }
  }

  const copyAddr = () => {
    if (!activeInfo) return
    navigator.clipboard?.writeText(`${location.origin}/#sheet/${encodeURIComponent(activeInfo.label)}`).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }

  // Keyboard navigation like Excel (when focus isn't inside an input/textarea).
  const onKeyDown = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
    if (e.key === "ArrowDown" || e.key === "j") {
      e.preventDefault()
      if (!rows.length) return
      const idx = rows.findIndex(([b]) => b === activeBlock)
      const next = rows[(idx + 1) % rows.length][0]
      setCursor(next)
      if (sel) pick(next)
    } else if (e.key === "ArrowUp" || e.key === "k") {
      e.preventDefault()
      if (!rows.length) return
      const idx = rows.findIndex(([b]) => b === activeBlock)
      const prev = rows[(idx <= 0 ? rows.length : idx) - 1][0]
      setCursor(prev)
      if (sel) pick(prev)
    } else if (e.key === "`") {
      e.preventDefault()
      setShowFx((v) => !v)
    } else if ((e.key === "F2" || e.key === "e") && activeInfo) {
      e.preventDefault()
      openEdit("edit", activeInfo)
    } else if (e.key === "n") {
      e.preventDefault()
      openEdit("new", activeInfo)
    } else if (e.key === "Enter" && activeBlock && !sel) {
      e.preventDefault()
      pick(activeBlock)
    }
  }

  const now = Date.now()
  const counts = useMemo(() => {
    const c = { needs: 0, working: 0, waiting: 0, idle: 0 }
    for (const [, i] of rows) c[shownState(i)]++
    return c
  }, [rows])
  const isAgentDraft = draft.trimStart().startsWith(">")

  return (
    <div
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="@container flex flex-col overflow-hidden rounded-lg border border-border/80 bg-background outline-none focus-visible:ring-1 focus-visible:ring-brand/50"
    >
      {/* ---- Excel Formula Bar ---- */}
      <div className="flex flex-col border-b border-border/80 bg-muted/25">
        <div className="flex min-h-9 flex-wrap items-stretch @[640px]:flex-nowrap">
          {/* Name Box */}
          <button
            type="button"
            onClick={copyAddr}
            title={activeInfo ? `Copy link to ${celName(activeInfo)}` : "Workers sheet"}
            className="flex w-[92px] shrink-0 items-center gap-1.5 border-r border-border/70 px-2.5 text-left font-mono text-xs hover:bg-muted/60"
          >
            {editing === "new" ? (
              <span className="font-medium text-brand-text">+ new</span>
            ) : activeInfo ? (
              <>
                <Glyph i={activeInfo} className="size-3" />
                <span className="truncate font-medium text-foreground">{copied ? "copied" : activeInfo.label}</span>
              </>
            ) : (
              <span className="text-muted-foreground">sheet</span>
            )}
          </button>

          {/* fx toggle */}
          <button
            type="button"
            onClick={() => setShowFx((v) => !v)}
            aria-pressed={showFx}
            title="Show formulas (`)"
            className={cn(
              "flex w-9 shrink-0 items-center justify-center border-r border-border/70 font-serif text-[13px] italic transition-colors",
              showFx ? "bg-brand/15 font-semibold text-brand-text" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            fx
          </button>

          {/* Right toolbar (sits on row 1 on narrow screens, far right on wide screens) */}
          <div className="order-2 ml-auto flex shrink-0 items-center gap-0.5 border-l border-border/70 px-1.5 @[640px]:order-3 @[640px]:ml-0">
            <button
              type="button"
              onClick={() => setPanes((v) => !v)}
              aria-pressed={panes}
              title={panes ? "Switch to worksheet grid" : "Show Rex split panes"}
              className={cn(
                "flex h-7 items-center gap-1 rounded px-2 text-xs transition-colors",
                panes ? "bg-brand/15 text-brand-text" : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {panes ? <Rows3 className="size-3.5" /> : <Grid2x2 className="size-3.5" />}
              <span className="hidden @[640px]:inline">{panes ? "Grid" : "Panes"}</span>
            </button>
            <button
              type="button"
              onClick={() => (editing === "new" ? setEditing(null) : openEdit("new", activeInfo))}
              title="Set a new cel (n)"
              className={cn(
                "flex h-7 items-center gap-1 rounded px-2 text-xs font-medium transition-colors",
                editing === "new" ? "bg-muted text-foreground" : "text-brand-text hover:bg-brand/12",
              )}
            >
              <Plus className="size-3.5" />
              <span>New</span>
            </button>
          </div>

          {/* Formula display / editor (wraps to full-width row 2 on narrow screens) */}
          {editing ? (
            <div className="order-3 flex w-full min-w-0 items-start border-t border-border/60 px-2.5 py-1.5 @[640px]:order-2 @[640px]:w-auto @[640px]:flex-1 @[640px]:border-t-0">
              <textarea
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); void submitFormula() }
                  if (e.key === "Escape") { e.preventDefault(); setEditing(null); setErr(undefined) }
                }}
                rows={Math.min(6, Math.max(2, draft.split("\n").length))}
                placeholder="> Ask an agent…   or run a shell command"
                className="w-full resize-none bg-transparent font-mono text-xs leading-5 text-foreground outline-none placeholder:text-muted-foreground/60"
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => activeInfo && openEdit("edit", activeInfo)}
              title="Click to edit formula (F2)"
              className="order-3 flex w-full min-w-0 items-center border-t border-border/60 px-2.5 py-1.5 text-left hover:bg-muted/40 @[640px]:order-2 @[640px]:w-auto @[640px]:flex-1 @[640px]:border-t-0"
            >
              {activeInfo?.formula ? (
                <FormulaText text={activeInfo.formula} onJump={jumpToAddr} className="truncate text-foreground/90" />
              ) : (
                <span className="truncate font-mono text-xs text-muted-foreground/60">
                  {activeInfo ? "No formula — click to set one…" : "Select a cel or click + New"}
                </span>
              )}
            </button>
          )}
        </div>

        {/* Expanded editor options strip */}
        {editing && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border/60 bg-muted/35 px-2.5 py-2 text-xs">
            <label className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
              <span>cwd</span>
              <input
                value={cwd}
                onChange={(e) => setCwd(e.target.value)}
                className="w-40 rounded border border-border/80 bg-background px-2 py-0.5 font-mono text-xs text-foreground outline-none focus:border-brand sm:w-52"
              />
            </label>
            <div className="hidden items-center gap-1 lg:flex">
              {QUICK_CWDS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setCwd(q)}
                  className={cn(
                    "rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors",
                    cwd === q ? "bg-brand/15 text-brand-text" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  {q.replace(/^~\/(?:Code\/)?/, "")}
                </button>
              ))}
            </div>
            {isAgentDraft && (
              <>
                <div className="flex items-center overflow-hidden rounded border border-border/80 bg-background">
                  {MODELS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setModel(m)}
                      className={cn(
                        "px-2 py-0.5 font-mono text-[11px] transition-colors",
                        model === m ? "bg-brand/15 font-medium text-brand-text" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setUncontained((v) => !v)}
                  className={cn(
                    "rounded border px-2 py-0.5 font-mono text-[11px] transition-colors",
                    uncontained ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400" : "border-border/80 bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  {uncontained ? "Mac (uncontained)" : "Container"}
                </button>
              </>
            )}
            <div className="ml-auto flex items-center gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => { setEditing(null); setErr(undefined) }} className="h-7 px-2 text-xs">
                <X className="mr-1 size-3" />Cancel
              </Button>
              <Button size="sm" disabled={busy || !draft.trim()} onClick={() => void submitFormula()} className="h-7 px-2.5 text-xs">
                <Check className="mr-1 size-3" />
                {busy ? "Running…" : editing === "edit" && activeInfo && shownState(activeInfo) === "working" ? "Replace & Run" : "Run ⌘↵"}
              </Button>
            </div>
            {err && <div className="w-full font-mono text-xs text-destructive">{err}</div>}
          </div>
        )}
      </div>

      {/* ---- Worksheet Body: Grid or Rex Panes ---- */}
      {panes ? (
        <SheetPanes sheet={sheet} sel={activeBlock} pick={(b) => { setCursor(b); pick(b) }} costs={costs} showFx={showFx} />
      ) : (
        <div className="flex flex-col divide-y divide-border/60">
          {/* Desktop column header row (container-responsive: 4 cols when panel is open, 5 cols when wide) */}
          <div className="hidden grid-cols-[92px_minmax(150px,1.1fr)_minmax(210px,2.2fr)_78px] items-center bg-muted/30 font-mono text-[10px] font-medium tracking-wider text-muted-foreground uppercase @[640px]:grid @[880px]:grid-cols-[92px_minmax(160px,1.1fr)_minmax(240px,2.2fr)_78px_138px]">
            <div className="border-r border-border/60 px-2.5 py-1.5">Cel</div>
            <div className="border-r border-border/60 px-3 py-1.5">Task</div>
            <div className="border-r border-border/60 px-3 py-1.5">{showFx ? "Formula" : "Value"}</div>
            <div className="px-2.5 py-1.5 text-right @[880px]:border-r @[880px]:border-border/60">Time</div>
            <div className="hidden px-2.5 py-1.5 text-right @[880px]:block">Env</div>
          </div>

          {rows.map(([block, i]) => {
            const st = shownState(i)
            const isSel = block === activeBlock
            const isPrec = precedents.has(i.label)
            const isDep = dependents.has(i.label)
            const t = timeOf(i, now)
            const staleRow = st === "idle" && touchedAt(i) > 0 && now - touchedAt(i) > 86_400_000
            const envParts = [
              i.job ? (i.job.contained ? "container" : "mac") : undefined,
              modelShort(i.job?.model) ?? (i.formula && !i.formula.startsWith(">") ? "shell" : undefined),
            ].filter(Boolean)
            const metaBits = [i.repo, i.job?.from?.title, i.job?.todo && i.job.todo !== titleOf(i) ? i.job.todo : undefined].filter(Boolean)

            return (
              <div
                key={block}
                role="button"
                tabIndex={-1}
                data-cel={i.label}
                data-use="Open cel"
                onClick={() => { setCursor(block); pick(block) }}
                onDoubleClick={() => openEdit("edit", i)}
                className={cn(
                  "group cursor-pointer transition-colors hover:bg-muted/35",
                  st === "needs" && "border-l-2 border-l-destructive bg-destructive/[0.03]",
                  st === "working" && "border-l-2 border-l-brand bg-brand/[0.02]",
                  isSel && "bg-brand/[0.06] ring-1 ring-inset ring-brand/60",
                  !isSel && isPrec && "bg-brand/[0.03] ring-1 ring-inset ring-brand/35",
                  !isSel && isDep && "bg-emerald-500/[0.03] ring-1 ring-inset ring-emerald-500/35",
                  staleRow && !isSel && "opacity-70 hover:opacity-100",
                )}
              >
                {/* Desktop spreadsheet row */}
                <div className="hidden grid-cols-[92px_minmax(150px,1.1fr)_minmax(210px,2.2fr)_78px] items-stretch @[640px]:grid @[880px]:grid-cols-[92px_minmax(160px,1.1fr)_minmax(240px,2.2fr)_78px_138px]">
                  {/* Col 1: Cel row header */}
                  <div
                    className={cn(
                      "flex flex-col justify-center gap-0.5 border-r border-border/60 px-2.5 py-2 font-mono text-xs",
                      isSel ? "bg-brand/12 text-brand-text font-semibold" : "bg-muted/15 text-muted-foreground",
                    )}
                  >
                    <span className="flex items-center gap-1.5 whitespace-nowrap">
                      <Glyph i={i} className="size-3" />
                      <span>{i.label}</span>
                    </span>
                    {!!i.reads?.length && <span className="truncate text-[10px] font-normal text-brand-text">← {i.reads.join(", ")}</span>}
                    {isPrec && <span className="text-[9px] font-normal text-brand-text uppercase">precedent</span>}
                    {isDep && <span className="text-[9px] font-normal text-emerald-700 uppercase dark:text-emerald-400">dependent</span>}
                  </div>

                  {/* Col 2: Task */}
                  <div className="flex min-w-0 flex-col justify-center gap-0.5 border-r border-border/60 px-3 py-2">
                    <span className="truncate text-[13px] font-medium text-foreground">{titleOf(i)}</span>
                    {metaBits.length > 0 && (
                      <span className="truncate font-mono text-[11px] text-muted-foreground">
                        {metaBits.join(" · ")}
                        {envParts.length > 0 && <span className="inline @[880px]:hidden"> · {envParts.join(" · ")}</span>}
                      </span>
                    )}
                  </div>

                  {/* Col 3: Value (or Formula) */}
                  <div className="flex min-w-0 flex-col justify-center border-r border-border/60 px-3 py-2">
                    <ValueCell block={block} info={i} sent={sent[block]} onAnswer={answer} onJump={jumpToAddr} showFx={showFx} />
                  </div>

                  {/* Col 4: Time */}
                  <div className={cn("flex items-center justify-end gap-1 whitespace-nowrap px-2.5 py-2 font-mono text-xs tabular-nums @[880px]:border-r @[880px]:border-border/60", t.warn ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
                    <span>{t.text || "—"}</span>
                    {i.job?.id && <CostAlert cost={costs.job(i.job)} item={{ kind: "job", id: i.job.id }} className="shrink-0 @[880px]:hidden" />}
                  </div>

                  {/* Col 5: Env + $100+ alert */}
                  <div className="hidden items-center justify-end gap-1.5 whitespace-nowrap px-2.5 py-2 font-mono text-[11px] text-muted-foreground @[880px]:flex">
                    <span>{envParts.join(" · ") || "—"}</span>
                    {i.job?.id && <CostAlert cost={costs.job(i.job)} item={{ kind: "job", id: i.job.id }} className="shrink-0" />}
                  </div>
                </div>

                {/* Mobile stacked spreadsheet row (< 640px container) */}
                <div className="flex flex-col gap-1 px-3 py-2.5 @[640px]:hidden">
                  <div className="flex items-center gap-1.5">
                    <Glyph i={i} className="size-3" />
                    <span className={cn("font-mono text-xs", isSel ? "font-semibold text-brand-text" : "text-muted-foreground")}>{i.label}</span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{titleOf(i)}</span>
                    {i.job?.id && <CostAlert cost={costs.job(i.job)} item={{ kind: "job", id: i.job.id }} className="shrink-0" />}
                    <span className={cn("shrink-0 font-mono text-[11px] tabular-nums", t.warn ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{t.text}</span>
                  </div>
                  <div className="pl-4">
                    <ValueCell block={block} info={i} sent={sent[block]} onAnswer={answer} onJump={jumpToAddr} showFx={showFx} />
                  </div>
                  {(metaBits.length > 0 || envParts.length > 0) && (
                    <div className="flex items-center gap-1.5 pl-4 font-mono text-[10px] text-muted-foreground">
                      <span className="truncate">{[...metaBits, ...envParts].join(" · ")}</span>
                      {!!i.reads?.length && <span className="shrink-0 text-brand-text">← {i.reads.join(", ")}</span>}
                    </div>
                  )}
                </div>
              </div>
            )
          })}

          {/* Bottom "+ Add cel" ghost row */}
          <button
            type="button"
            onClick={() => openEdit("new", activeInfo)}
            className="flex items-center gap-2 px-3 py-2 text-left font-mono text-xs text-muted-foreground/75 transition-colors hover:bg-muted/40 hover:text-foreground"
          >
            <Plus className="size-3.5 text-brand-text" />
            <span>Add a cel — type a &gt; prompt or shell command…</span>
          </button>
        </div>
      )}

      {/* ---- Sheet Footer Status Strip ---- */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/25 px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
        <div className="flex items-center gap-3">
          <span>
            {rows.length} {rows.length === 1 ? "cel" : "cels"}
            {counts.needs > 0 && ` · ${counts.needs} needs you`}
            {counts.working > 0 && ` · ${counts.working} live`}
            {counts.waiting > 0 && ` · ${counts.waiting} waiting`}
          </span>
          <span className="hidden text-muted-foreground/65 md:inline">↑↓ move · F2 edit · ` formulas · n new</span>
        </div>
        {macroBlock && (
          <button
            type="button"
            data-bar="macro"
            onClick={() => pick(macroBlock)}
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <Terminal className="size-3" />
            <span>macro bar</span>
          </button>
        )}
      </div>
    </div>
  )
}
