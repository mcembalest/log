// The Workers 2D Spreadsheet Canvas: Excel's formula bar + true 2D living terminal cel matrix,
// plus liquid view modes (⊞ 2D matrix, ≡ Excel ledger, ⬡ 4-Layer Message Bus, ◫ Rex Panes).
// Agents keep driving `rexcel set` or `workers/runner.ts`; zero visual-layout overhead for agents.
import { useEffect, useMemo, useRef, useState } from "react"
import { Check, Grid2x2, LayoutGrid, Network, Plus, Play, Rows3, Star, Terminal, X } from "lucide-react"
import { useView } from "@/lib/view"
import { CostAlert } from "./CostAlert"
import { Glyph, postSheet, stateOf, tilde, titleOf, windowOf, type Sheet, type State } from "./cel"
import { BusPanel } from "./BusPanel"
import {
  CelTile2D,
  FormulaTokens,
  RunTile2D,
  SheetPanes,
  ValueCell,
  envLabel,
  isStaleCel,
  lastTouch,
  timeLabel,
  type SheetRow,
} from "./SheetTiles"

const STATE_RANK: Record<State, number> = { needs: 0, working: 1, waiting: 2, idle: 3 }
const QUICK_CWDS = ["~/Code/log", "~/Code/aplang", "~/Code/codemode-theory", "~/Artifacts/Log", "~/Workers"]
const MODELS = ["sonnet", "opus", "haiku"] as const
const COL_LETTERS = ["A", "B", "C", "D"] as const

type SurfaceMode = "grid2d" | "sheet" | "bus" | "panes"

export function SheetGrid({
  sheet,
  sel: picked,
  pick: onPick,
  pickedRunId,
  onPickRun,
  sent,
  answer,
  editTrigger,
}: {
  sheet: Sheet
  sel?: string
  pick: (b: string) => void
  pickedRunId?: string
  onPickRun: (id: string) => void
  sent: Record<string, string>
  answer: (block: string, what: string) => void
  editTrigger?: number
}) {
  const w = windowOf(sheet)
  const blocks = sheet.blocks
  const structuredRuns = sheet.structuredRuns ?? []
  const bus = sheet.bus

  const [showFx, setShowFx] = useView("sheet.showFx", false)
  const [mode, setMode] = useView<SurfaceMode>("sheet.surface", "grid2d")
  const [goalOnly, setGoalOnly] = useState(false)
  const [cursor, setCursor] = useState<string | undefined>(picked)
  const [editing, setEditing] = useState<null | "cel" | "new">(null)
  const [draft, setDraft] = useState("")
  const [cwd, setCwd] = useState("~/Code/log")
  const [model, setModel] = useState<(typeof MODELS)[number]>("sonnet")
  const [contained, setContained] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string>()
  const [copied, setCopied] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const [gridCols, setGridCols] = useState(3)
  const macroBlock = w.cels.find((c) => blocks[c.block]?.label === "macro")?.block

  useEffect(() => {
    const el = gridRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const update = (width: number) => setGridCols(width >= 880 ? 3 : width >= 640 ? 2 : 1)
    update(el.clientWidth)
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) update(e.contentRect.width)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const allRows = useMemo<SheetRow[]>(() => {
    const out: SheetRow[] = []
    for (const c of w.cels) {
      const info = blocks[c.block]
      if (!info || info.label === "log" || info.label === "macro") continue
      const state = stateOf(info)
      out.push({ block: c.block, info, state, stale: isStaleCel(info, state), lastAt: lastTouch(info) })
    }
    return out.sort((a, b) => {
      const sr = STATE_RANK[a.state] - STATE_RANK[b.state]
      if (sr !== 0) return sr
      if (a.stale !== b.stale) return a.stale ? 1 : -1
      return b.lastAt - a.lastAt || a.info.label.localeCompare(b.info.label)
    })
  }, [w.cels, blocks])

  const goalCount = useMemo(() => allRows.filter((r) => !!(r.info.goal || r.info.job?.todo)).length, [allRows])
  const rows = useMemo(() => (goalOnly ? allRows.filter((r) => !!(r.info.goal || r.info.job?.todo)) : allRows), [allRows, goalOnly])

  useEffect(() => {
    if (picked) setCursor(picked)
  }, [picked])

  useEffect(() => {
    if (!cursor || !rows.some((r) => r.block === cursor)) {
      setCursor(rows[0]?.block)
    }
  }, [rows, cursor])

  const activeRow = rows.find((r) => r.block === cursor) ?? rows[0]

  const startEditCel = (r?: SheetRow) => {
    const target = r ?? activeRow
    if (!target) return startNewCel()
    setDraft(target.info.formula ?? "")
    setCwd(tilde(target.info.cwd) || "~/Code/log")
    const m = target.info.job?.model?.replace(/^[^/]+\//, "").replace(/^claude-/, "")
    setModel(m === "opus" || m === "haiku" ? m : "sonnet")
    setContained(target.info.job?.contained ?? true)
    setErr(undefined)
    setEditing("cel")
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const startNewCel = () => {
    setDraft("> ")
    setCwd("~/Code/log")
    setModel("sonnet")
    setContained(true)
    setErr(undefined)
    setEditing("new")
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (el) {
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      }
    })
  }

  useEffect(() => {
    if (editTrigger && editTrigger > 0) startEditCel()
  }, [editTrigger])

  const byAddr = useMemo(() => new Map(rows.map((r) => [r.info.label, r.block])), [rows])
  const jumpToAddr = (addr: string) => {
    const b = byAddr.get(addr)
    if (!b) return
    setCursor(b)
    if (picked) onPick(b)
  }

  const precedents = useMemo(() => new Set(activeRow?.info.reads ?? []), [activeRow])
  const dependents = useMemo(() => {
    const lbl = activeRow?.info.label
    if (!lbl) return new Set<string>()
    return new Set(rows.filter((r) => r.info.reads?.includes(lbl)).map((r) => r.info.label))
  }, [rows, activeRow])

  const isAgentFormula = draft.trimStart().startsWith(">")

  const submitFormula = async () => {
    const formula = draft.trim()
    if (!formula) return setErr("Enter a formula (> prompt or shell command)")
    setBusy(true)
    setErr(undefined)
    const body: Record<string, unknown> = { formula, cwd: cwd.trim() || undefined }
    if (editing === "cel" && activeRow) {
      body.addr = activeRow.info.label
      if (activeRow.state === "working" || activeRow.state === "waiting") body.replace = true
    }
    if (isAgentFormula) {
      body.model = model
      if (!contained) body.uncontained = true
    } else {
      body.uncontained = true
    }
    const r = await postSheet("set", body)
    setBusy(false)
    if (r.error) return setErr(r.error)
    setEditing(null)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return
    if (!rows.length || mode === "bus") return
    const idx = rows.findIndex((r) => r.block === cursor)
    const cur = idx < 0 ? 0 : idx
    const cols = mode === "grid2d" ? (window.innerWidth >= 1200 ? 3 : window.innerWidth >= 640 ? 2 : 1) : 1
    if (e.key === "ArrowDown" || e.key === "j") {
      e.preventDefault()
      const next = rows[Math.min(rows.length - 1, cur + cols)]
      setCursor(next.block)
      if (picked) onPick(next.block)
    } else if (e.key === "ArrowUp" || e.key === "k") {
      e.preventDefault()
      const prev = rows[Math.max(0, cur - cols)]
      setCursor(prev.block)
      if (picked) onPick(prev.block)
    } else if (e.key === "ArrowRight" && mode === "grid2d") {
      e.preventDefault()
      const next = rows[Math.min(rows.length - 1, cur + 1)]
      setCursor(next.block)
      if (picked) onPick(next.block)
    } else if (e.key === "ArrowLeft" && mode === "grid2d") {
      e.preventDefault()
      const prev = rows[Math.max(0, cur - 1)]
      setCursor(prev.block)
      if (picked) onPick(prev.block)
    } else if (e.key === "Enter" || e.key === "F2" || e.key === "e") {
      e.preventDefault()
      startEditCel()
    } else if (e.key === "`") {
      e.preventDefault()
      setShowFx(!showFx)
    } else if (e.key === "n") {
      e.preventDefault()
      startNewCel()
    } else if (e.key === "Escape" && editing) {
      e.preventDefault()
      setEditing(null)
    }
  }

  const copyRef = () => {
    if (!activeRow) return
    navigator.clipboard?.writeText(`#sheet/${activeRow.info.label}`).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }

  const counts = useMemo(() => {
    const c = { needs: 0, working: 0, waiting: 0, idle: 0 }
    for (const r of allRows) c[r.state]++
    return c
  }, [allRows])

  const coordOf = (idx: number) => `${COL_LETTERS[idx % gridCols]}${Math.floor(idx / gridCols) + 1}`
  const totalTiles = rows.length + (goalOnly ? 0 : structuredRuns.length)
  const remInRow = gridCols > 1 ? gridCols - (totalTiles % gridCols) : 1

  return (
    <div
      ref={gridRef}
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="@container flex flex-col overflow-hidden rounded-lg border border-border/80 bg-background outline-none focus-visible:ring-1 focus-visible:ring-brand/50"
    >
      {/* ---- Pinned Excel Formula Bar ---- */}
      <div className="border-b border-border/80 bg-muted/25">
        <div className="flex flex-wrap items-stretch sm:flex-nowrap">
          <button
            type="button"
            onClick={copyRef}
            title={activeRow ? `Copy #sheet/${activeRow.info.label}` : "No cel selected"}
            className="flex min-w-[88px] shrink-0 items-center justify-between gap-1.5 border-r border-border/70 px-2.5 py-2 font-mono text-xs hover:bg-muted/60"
          >
            {editing === "new" ? (
              <span className="font-medium text-brand-text">+ new</span>
            ) : activeRow ? (
              <>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Glyph i={activeRow.info} />
                  <span className="truncate font-medium text-foreground">{activeRow.info.label}</span>
                </span>
                {copied && <Check className="h-3 w-3 shrink-0 text-emerald-500" />}
              </>
            ) : (
              <span className="text-muted-foreground">sheet</span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowFx(!showFx)}
            title="Show formulas (`)"
            className={`flex w-9 shrink-0 items-center justify-center border-r border-border/70 font-serif text-sm italic transition-colors ${
              showFx ? "bg-brand/15 font-semibold text-brand-text" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            }`}
          >
            fx
          </button>

          {!editing ? (
            <button
              type="button"
              onClick={() => startEditCel()}
              className="hidden min-w-0 flex-1 items-center truncate px-3 py-2 text-left text-xs hover:bg-background/60 sm:flex"
            >
              {activeRow?.info.formula ? (
                <span className="truncate font-mono text-[11.5px] text-foreground/90">
                  <FormulaTokens formula={activeRow.info.formula} onJump={jumpToAddr} />
                </span>
              ) : (
                <span className="truncate font-mono text-[11.5px] text-muted-foreground/60">Click to set a formula (&gt; prompt or command)…</span>
              )}
            </button>
          ) : (
            <div className="hidden min-w-0 flex-1 items-center px-3 py-2 font-mono text-[11px] text-muted-foreground sm:flex">
              {editing === "new" ? "New cel (auto 2D split)" : `Editing cel(${activeRow?.info.label})`}
            </div>
          )}

          {/* Mobile quick New button on row 1 so row 1 is balanced */}
          <button
            type="button"
            onClick={startNewCel}
            className="ml-auto mr-1.5 my-1 inline-flex items-center gap-1 rounded bg-brand/12 px-2.5 py-1 text-[11px] font-medium text-brand-text hover:bg-brand/20 sm:hidden"
          >
            <Plus className="h-3 w-3" />
            <span>New</span>
          </button>

          {/* Liquid 4-Mode Switcher + New */}
          <div className="flex w-full shrink-0 items-center justify-between gap-0.5 border-t border-border/60 px-1.5 py-1 sm:ml-auto sm:w-auto sm:justify-start sm:border-t-0 sm:border-l sm:border-border/70">
            {(
              [
                ["grid2d", "2D", Grid2x2],
                ["sheet", "Sheet", Rows3],
                ["bus", "Bus", Network],
                ["panes", "Panes", LayoutGrid],
              ] as const
            ).map(([k, label, Icon]) => (
              <button
                key={k}
                type="button"
                onClick={() => setMode(k)}
                className={`inline-flex flex-1 items-center justify-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors sm:flex-initial ${
                  mode === k ? "bg-brand/15 text-brand-text" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                }`}
              >
                <Icon className="h-3 w-3" />
                <span>{label}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={startNewCel}
              className="ml-1 hidden items-center gap-1 rounded bg-brand/12 px-2 py-1 text-[11px] font-medium text-brand-text hover:bg-brand/20 sm:inline-flex"
            >
              <Plus className="h-3 w-3" />
              <span>New</span>
            </button>
          </div>
        </div>

        {!editing && (
          <button
            type="button"
            onClick={() => startEditCel()}
            className="flex w-full items-center border-t border-border/60 bg-background/40 px-2.5 py-1.5 text-left text-xs hover:bg-background/70 sm:hidden"
          >
            {activeRow?.info.formula ? (
              <span className="truncate font-mono text-[11px] text-foreground/90">
                <FormulaTokens formula={activeRow.info.formula} onJump={jumpToAddr} />
              </span>
            ) : (
              <span className="truncate font-mono text-[11px] text-muted-foreground/60">Tap to set a formula (&gt; prompt or command)…</span>
            )}
          </button>
        )}

        {editing && (
          <div className="space-y-2 border-t border-border/70 bg-background px-3 py-2.5">
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault()
                  submitFormula()
                } else if (e.key === "Escape") {
                  e.preventDefault()
                  setEditing(null)
                }
              }}
              rows={3}
              placeholder="> Ask Claude Code to do something…  (or type a shell command)"
              className="w-full resize-y rounded border border-border/80 bg-muted/20 px-2.5 py-1.5 font-mono text-xs text-foreground outline-none focus:border-brand"
            />
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <label className="inline-flex items-center gap-1.5 text-muted-foreground">
                <span>cwd</span>
                <input
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  className="w-44 rounded border border-border/80 bg-background px-2 py-0.5 font-mono text-[11px] text-foreground outline-none focus:border-brand"
                />
              </label>
              <div className="hidden flex-wrap gap-1 md:flex">
                {QUICK_CWDS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setCwd(q)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      cwd === q ? "bg-brand/15 text-brand-text" : "text-muted-foreground hover:bg-muted/70"
                    }`}
                  >
                    {q.replace(/^~\/(?:Code\/)?/, "")}
                  </button>
                ))}
              </div>
              {isAgentFormula && (
                <>
                  <div className="flex items-center overflow-hidden rounded border border-border/70">
                    {MODELS.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setModel(m)}
                        className={`px-2 py-0.5 font-mono text-[10.5px] ${
                          model === m ? "bg-brand/15 font-medium text-brand-text" : "text-muted-foreground hover:bg-muted/50"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center overflow-hidden rounded border border-border/70">
                    <button
                      type="button"
                      onClick={() => setContained(true)}
                      className={`px-2 py-0.5 font-mono text-[10.5px] ${
                        contained ? "bg-brand/15 font-medium text-brand-text" : "text-muted-foreground hover:bg-muted/50"
                      }`}
                    >
                      container
                    </button>
                    <button
                      type="button"
                      onClick={() => setContained(false)}
                      className={`px-2 py-0.5 font-mono text-[10.5px] ${
                        !contained ? "bg-brand/15 font-medium text-brand-text" : "text-muted-foreground hover:bg-muted/50"
                      }`}
                    >
                      mac
                    </button>
                  </div>
                </>
              )}
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                >
                  <X className="h-3 w-3" /> Cancel
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={submitFormula}
                  className="inline-flex items-center gap-1 rounded bg-brand px-2.5 py-1 font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
                >
                  <Play className="h-3 w-3" />
                  {busy
                    ? "Setting…"
                    : editing === "cel" && (activeRow?.state === "working" || activeRow?.state === "waiting")
                      ? "Replace & Run"
                      : "Run"}
                </button>
              </div>
            </div>
            {err && <p className="font-mono text-[11px] text-destructive">{err}</p>}
          </div>
        )}
      </div>

      {/* ---- Architecture Telemetry Ribbon (Message Bus -> Workers -> ★ Goals) ---- */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/15 px-3 py-1.5 font-mono text-[10.5px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button
            type="button"
            onClick={() => setMode(mode === "bus" ? "grid2d" : "bus")}
            className="inline-flex items-center gap-1.5 hover:text-foreground"
          >
            <span className="text-emerald-600 dark:text-emerald-400">●</span>
            <span>Bus: {bus && bus.total > 0 ? `${bus.plugged} plugged ($0) · ${bus.woken} woken` : "4-layer blackboard live"}</span>
          </button>
          <span className="text-border">|</span>
          <span>
            {allRows.length} cels
            {structuredRuns.length > 0 ? ` + ${structuredRuns.length} structured run${structuredRuns.length === 1 ? "" : "s"}` : ""}
            {counts.working > 0 && <span className="text-brand-text"> · {counts.working} working</span>}
            {counts.needs > 0 && <span className="text-destructive"> · {counts.needs} needs you</span>}
          </span>
          {sheet.hosts && sheet.hosts.length > 0 && (
            <>
              <span className="text-border">|</span>
              <span title={sheet.hosts.map((h) => `${h.label}: ${h.endpoint ?? ""}`).join("\n")}>
                Rex: mini · {sheet.hosts.map((h) => h.label).join(" · ")}
              </span>
            </>
          )}
        </div>
        {goalCount > 0 && mode !== "bus" && (
          <button
            type="button"
            onClick={() => setGoalOnly((v) => !v)}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors ${
              goalOnly ? "bg-amber-500/15 font-medium text-amber-700 dark:text-amber-400" : "hover:bg-muted/60 hover:text-foreground"
            }`}
          >
            <Star className={`h-2.5 w-2.5 ${goalOnly ? "fill-amber-500 text-amber-500" : ""}`} />
            <span>
              {goalCount} goal{goalCount === 1 ? "" : "s"}
            </span>
          </button>
        )}
      </div>

      {/* ---- Main Surface ---- */}
      {mode === "bus" ? (
        <BusPanel initialSummary={bus} />
      ) : mode === "panes" ? (
        <SheetPanes cels={w.cels} aspect={w.aspect} blocks={blocks} picked={picked} onPick={onPick} />
      ) : mode === "grid2d" ? (
        <div>
          <div className="hidden grid-cols-2 border-b border-border/60 bg-muted/25 font-mono text-[10px] font-medium tracking-widest text-muted-foreground/75 sm:grid @[880px]:grid-cols-3">
            <div className="border-r border-border/50 px-3 py-1 text-center">A</div>
            <div className="px-3 py-1 text-center @[880px]:border-r @[880px]:border-border/50">B</div>
            <div className="hidden px-3 py-1 text-center @[880px]:block">C</div>
          </div>

          <div className="grid grid-cols-1 gap-px bg-border/65 sm:grid-cols-2 @[880px]:grid-cols-3">
            {rows.map((row, idx) => (
              <CelTile2D
                key={row.block}
                row={row}
                coord={coordOf(idx)}
                isCursor={cursor === row.block}
                isPicked={picked === row.block}
                isPre={precedents.has(row.info.label)}
                isDep={dependents.has(row.info.label)}
                sent={sent[row.block]}
                onAnswer={(what) => answer(row.block, what)}
                showFx={showFx}
                onJumpAddr={jumpToAddr}
                onSelect={() => {
                  setCursor(row.block)
                  onPick(row.block)
                }}
              />
            ))}

            {!goalOnly &&
              structuredRuns.map((run, ridx) => (
                <RunTile2D
                  key={run.id}
                  run={run}
                  coord={coordOf(rows.length + ridx)}
                  isPicked={pickedRunId === run.id}
                  onPick={() => onPickRun(run.id)}
                />
              ))}

            <button
              type="button"
              onClick={startNewCel}
              style={remInRow > 1 ? { gridColumn: `span ${remInRow} / span ${remInRow}` } : undefined}
              className={`flex items-center justify-center gap-2 bg-background px-4 text-center text-xs text-muted-foreground/75 transition-colors hover:bg-muted/25 hover:text-foreground ${
                remInRow === gridCols ? "min-h-[64px] flex-row py-3" : "min-h-[176px] flex-col py-6"
              }`}
            >
              <div className="flex h-7 w-7 items-center justify-center rounded-full border border-dashed border-border/90">
                <Plus className="h-3.5 w-3.5" />
              </div>
              <span className="font-mono text-[11px]">Set new cel</span>
              <span className="text-[10.5px] text-muted-foreground/60">&gt; prompt or shell command</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="divide-y divide-border/60">
          <div className="hidden grid-cols-[92px_minmax(150px,1.1fr)_minmax(210px,2.2fr)_78px] items-center bg-muted/30 font-mono text-[10px] font-medium tracking-wider text-muted-foreground uppercase @[640px]:grid @[880px]:grid-cols-[92px_minmax(150px,1.1fr)_minmax(220px,2.2fr)_78px_136px]">
            <div className="border-r border-border/60 px-2.5 py-1.5">Cel</div>
            <div className="border-r border-border/60 px-2.5 py-1.5">Task</div>
            <div className="border-r border-border/60 px-2.5 py-1.5">{showFx ? "Formula (fx)" : "Value"}</div>
            <div className="px-2.5 py-1.5 text-right @[880px]:border-r @[880px]:border-border/60">Time</div>
            <div className="hidden px-2.5 py-1.5 text-right @[880px]:block">Env</div>
          </div>

          {rows.map((row) => {
            const { block, info: i, state, stale } = row
            const isCursor = cursor === block
            const isPicked = picked === block
            const isPre = precedents.has(i.label)
            const isDep = dependents.has(i.label)
            const jc = i.job?.cost ?? 0
            const jid = i.job?.id
            const leftRail =
              state === "needs"
                ? "border-l-2 border-l-destructive"
                : state === "working"
                  ? "border-l-2 border-l-brand"
                  : state === "waiting"
                    ? "border-l-2 border-l-amber-500/70"
                    : "border-l-2 border-l-transparent"

            const rowBg = isCursor
              ? "bg-brand/[0.06] ring-1 ring-inset ring-brand/60"
              : isPicked
                ? "bg-brand/[0.04]"
                : isPre || isDep
                  ? "bg-brand/[0.03] ring-1 ring-inset ring-brand/35"
                  : state === "needs"
                    ? "bg-destructive/[0.04] hover:bg-destructive/[0.07]"
                    : "hover:bg-muted/25"

            return (
              <div
                key={block}
                role="button"
                tabIndex={-1}
                data-cel={i.label}
                data-reads={i.reads?.join(" ") || undefined}
                onClick={() => {
                  setCursor(block)
                  onPick(block)
                }}
                className={`cursor-pointer transition-colors ${leftRail} ${rowBg} ${stale && !isCursor ? "opacity-70 hover:opacity-100" : ""}`}
              >
                <div className="hidden grid-cols-[92px_minmax(150px,1.1fr)_minmax(210px,2.2fr)_78px] items-stretch @[640px]:grid @[880px]:grid-cols-[92px_minmax(150px,1.1fr)_minmax(220px,2.2fr)_78px_136px]">
                  <div
                    className={`flex flex-col justify-center gap-0.5 border-r border-border/50 px-2.5 py-2.5 font-mono text-[11.5px] ${
                      isCursor ? "bg-brand/12 font-semibold text-brand-text" : "bg-muted/15 text-foreground/90"
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      <Glyph i={i} />
                      <span>{i.label}</span>
                    </span>
                    {isPre && <span className="text-[9.5px] font-normal text-brand-text">precedent</span>}
                    {isDep && <span className="text-[9.5px] font-normal text-emerald-600 dark:text-emerald-400">dependent</span>}
                  </div>
                  <div className="flex min-w-0 flex-col justify-center border-r border-border/50 px-2.5 py-2">
                    <div className="truncate text-[12.5px] font-medium text-foreground">{titleOf(i)}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] text-muted-foreground">
                      {i.repo && <span>{i.repo}</span>}
                      {i.job?.from?.title && <span>· {i.job.from.title}</span>}
                      {i.job?.todo && <span>· ★ {i.job.todo}</span>}
                      <span className="@[880px]:hidden">· {envLabel(i)}</span>
                    </div>
                  </div>
                  <div className="flex min-w-0 flex-col justify-center border-r border-border/50 px-2.5 py-2">
                    <ValueCell row={row} showFx={showFx} sent={sent[block]} onAnswer={(what) => answer(block, what)} onJumpAddr={jumpToAddr} />
                  </div>
                  <div className="flex items-center justify-end whitespace-nowrap px-2.5 py-2 font-mono text-[11px] tabular-nums @[880px]:border-r @[880px]:border-border/50">
                    <span className={stale && state === "waiting" ? "font-medium text-amber-600 dark:text-amber-400" : "text-muted-foreground"}>
                      {timeLabel(i, state)}
                    </span>
                  </div>
                  <div className="hidden items-center justify-end gap-1.5 whitespace-nowrap px-2.5 py-2 font-mono text-[10.5px] text-muted-foreground @[880px]:flex">
                    {jc >= 100 && jid && <CostAlert cost={jc} item={{ kind: "job", id: jid }} />}
                    <span>{envLabel(i)}</span>
                  </div>
                </div>

                <div className="flex flex-col gap-1.5 px-3 py-2.5 @[640px]:hidden">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <Glyph i={i} />
                      <span className={`shrink-0 font-mono text-[11px] ${isCursor ? "font-semibold text-brand-text" : "text-muted-foreground"}`}>
                        {i.label}
                      </span>
                      <span className="truncate text-[13px] font-medium text-foreground">{titleOf(i)}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">{timeLabel(i, state)}</span>
                  </div>
                  <div className="pl-4">
                    <ValueCell row={row} showFx={showFx} sent={sent[block]} onAnswer={(what) => answer(block, what)} onJumpAddr={jumpToAddr} />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pl-4 font-mono text-[10px] text-muted-foreground/85">
                    {i.repo && <span>{i.repo}</span>}
                    <span>· {envLabel(i)}</span>
                    {i.job?.from?.title && <span>· {i.job.from.title}</span>}
                    {jc >= 100 && jid && <CostAlert cost={jc} item={{ kind: "job", id: jid }} />}
                  </div>
                </div>
              </div>
            )
          })}

          <button
            type="button"
            onClick={startNewCel}
            className="flex w-full items-center gap-2 px-3 py-2 text-left font-mono text-[11px] text-muted-foreground/75 transition-colors hover:bg-muted/30 hover:text-foreground"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add cel — set a &gt; prompt or shell command…</span>
          </button>
        </div>
      )}

      {/* ---- Footer Status Bar ---- */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-muted/20 px-3 py-1.5 font-mono text-[10.5px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            {allRows.length} cel{allRows.length === 1 ? "" : "s"}
          </span>
          {counts.needs > 0 && <span className="text-destructive">· {counts.needs} needs you</span>}
          {counts.working > 0 && <span className="text-brand-text">· {counts.working} working</span>}
          {counts.waiting > 0 && <span className="text-amber-600 dark:text-amber-400">· {counts.waiting} waiting</span>}
          {counts.idle > 0 && <span>· {counts.idle} idle</span>}
          <span className="hidden text-muted-foreground/60 lg:inline">· ←→↑↓ move · Enter edit · ` formulas</span>
        </div>
        {macroBlock && (
          <button
            type="button"
            data-bar="macro"
            onClick={() => onPick(macroBlock)}
            className="inline-flex items-center gap-1 text-muted-foreground/80 hover:text-foreground"
          >
            <Terminal className="h-3 w-3" /> macro
          </button>
        )}
      </div>
    </div>
  )
}
