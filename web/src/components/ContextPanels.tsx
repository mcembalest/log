// Live context telemetry engine & Tufte visualizations shared across the unified Memory & Context organ.
import { useCallback, useEffect, useMemo, useState } from "react"
import { ArrowUpRight, ChevronDown, ChevronRight, FileCode2, PinOff, ScrollText } from "lucide-react"
import { Button } from "@/components/ui/button"
import { openFile } from "@/lib/files"
import { cn } from "@/lib/utils"

export type ContextItem = {
  label: string
  tokens: number
  text?: string
  rest?: boolean
  source?: { kind: "memory"; topic: string } | { kind: "standing"; key: string } | { kind: "key"; name: string }
}

export type ContextPart = {
  key: string
  group: "rules" | "tools" | "conversation" | "results"
  label: string
  tokens: number
  n: number
  text?: string
  sample?: string
  items?: ContextItem[]
}

export type ContextData = {
  now: number
  estimated: number
  fullEstimated?: number
  compactAt: number
  limit: number
  model?: { provider?: string; modelId?: string }
  parts: ContextPart[]
  calls: { at: number; tokens: number }[]
  lean?: boolean
}

export const CONTEXT_GROUPS = [
  { id: "rules", name: "Rules", note: "system prompt, pinned memory, standing asks, keys", color: "bg-amber-500", text: "text-amber-600 dark:text-amber-400", stroke: "#f59e0b" },
  { id: "tools", name: "Tool defs", note: "tool schemas", color: "bg-slate-400", text: "text-slate-600 dark:text-slate-400", stroke: "#94a3b8" },
  { id: "conversation", name: "Conversation", note: "messages, replies, thinking, calls since compaction", color: "bg-sky-500", text: "text-sky-600 dark:text-sky-400", stroke: "#0ea5e9" },
  { id: "results", name: "Tool output", note: "returned by tools", color: "bg-violet-500", text: "text-violet-600 dark:text-violet-400", stroke: "#8b5cf6" },
] as const

export type ContextGroupId = (typeof CONTEXT_GROUPS)[number]["id"]

export const fmtTok = (n: number) =>
  n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(Math.round(n))

export function useContextData(url: string | undefined) {
  const [data, setData] = useState<ContextData | null>(null)
  const [error, setError] = useState(false)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick((n) => n + 1), [])

  useEffect(() => {
    if (!url) return
    let live = true
    const get = () =>
      fetch(url)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then(
          (x: ContextData) => {
            if (live) {
              setData(x)
              setError(false)
            }
          },
          () => {
            if (live) setError(true)
          },
        )
    get()
    const t = setInterval(get, 4000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [url, tick])

  return { data, error, refresh }
}

// ---- Always-visible live working memory strip ----
export function ContextSummaryStrip({
  d,
  pinBudget,
  onSelectGroup,
}: {
  d: ContextData
  pinBudget?: { used: number; cap: number }
  onSelectGroup?: (group: ContextGroupId) => void
}) {
  const [hovered, setHovered] = useState<ContextGroupId | null>(null)
  const byGroup = useMemo(
    () => CONTEXT_GROUPS.map((g) => ({ ...g, tokens: d.parts.filter((p) => p.group === g.id).reduce((s, p) => s + p.tokens, 0) })),
    [d.parts],
  )
  const pct = (n: number) => `${Math.min(100, (100 * n) / Math.max(1, d.limit))}%`
  const usedPct = Math.round((100 * d.now) / Math.max(1, d.limit))
  const compactPct = Math.min(100, (100 * d.compactAt) / Math.max(1, d.limit))

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border/80 bg-muted/20 px-3 py-2.5" data-context-strip>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-sm font-semibold tabular-nums text-foreground">{fmtTok(d.now)}</span>
          <span className="text-muted-foreground tabular-nums">
            / {fmtTok(d.limit)} tokens ({usedPct}%)
          </span>
          <span className="text-muted-foreground/60">·</span>
          <span className="text-muted-foreground tabular-nums">compact at {fmtTok(d.compactAt)}</span>
          {d.lean && (
            <span className="rounded bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground">
              lean wake{d.fullEstimated ? ` · full ~${fmtTok(d.fullEstimated)}` : ""}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
          {pinBudget && (
            <span>
              Pinned <span className="font-medium text-foreground">{fmtTok(pinBudget.used)}</span> / {fmtTok(pinBudget.cap)}
            </span>
          )}
          {d.model?.modelId && <span className="rounded border bg-background px-1.5 py-px font-mono text-[10px]">{d.model.modelId}</span>}
        </div>
      </div>

      {/* Stacked proportional bar + compaction threshold */}
      <div className="relative h-3 w-full overflow-hidden rounded-full bg-muted/80 ring-1 ring-border/60">
        <div className="flex h-full">
          {byGroup.map((g) => (
            <button
              key={g.id}
              type="button"
              onMouseEnter={() => setHovered(g.id)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => onSelectGroup?.(g.id)}
              style={{ width: pct(g.tokens) }}
              title={`${g.name}: ${fmtTok(g.tokens)} tokens (${Math.round((100 * g.tokens) / Math.max(1, d.now))}%)`}
              className={cn(
                "h-full cursor-pointer transition-opacity duration-100",
                g.color,
                hovered && hovered !== g.id ? "opacity-40" : "opacity-90 hover:opacity-100",
              )}
            />
          ))}
        </div>
        <div
          className="pointer-events-none absolute inset-y-0 border-l-[1.5px] border-dashed border-foreground/70"
          style={{ left: `${compactPct}%` }}
          title={`Compaction starts at ${fmtTok(d.compactAt)}`}
        />
      </div>

      {/* Compact legend + inline mini sawtooth */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          {byGroup.map((g) => (
            <button
              key={g.id}
              type="button"
              onMouseEnter={() => setHovered(g.id)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => onSelectGroup?.(g.id)}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:bg-muted",
                hovered === g.id ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span className={cn("size-2 rounded-xs", g.color)} />
              <span>{g.name}</span>
              <span className="font-medium text-foreground/85 tabular-nums">{fmtTok(g.tokens)}</span>
            </button>
          ))}
        </div>
        {d.calls.length >= 2 && <MiniSawtooth calls={d.calls} compactAt={d.compactAt} limit={d.limit} />}
      </div>
    </div>
  )
}

function MiniSawtooth({ calls, compactAt, limit }: { calls: { at: number; tokens: number }[]; compactAt: number; limit: number }) {
  const W = 132
  const H = 20
  const top = Math.max(limit, ...calls.map((c) => c.tokens))
  const x = (i: number) => (i * W) / Math.max(1, calls.length - 1)
  const y = (t: number) => H - (t * (H - 2)) / Math.max(1, top) - 1
  const line = calls.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.tokens).toFixed(1)}`).join("")
  return (
    <div className="hidden items-center gap-1.5 text-[10px] text-muted-foreground sm:flex" title={`Last ${calls.length} calls (each drop is a compaction)`}>
      <span>{calls.length} calls</span>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="overflow-visible">
        <line x1={0} x2={W} y1={y(compactAt)} y2={y(compactAt)} stroke="currentColor" strokeOpacity={0.3} strokeDasharray="2 2" />
        <path d={`${line}L${W},${H}L0,${H}Z`} fill="#0ea5e9" fillOpacity={0.14} />
        <path d={line} fill="none" stroke="#0ea5e9" strokeWidth={1.25} />
      </svg>
    </div>
  )
}

// ---- Squarified Treemap layout ----
type Rect = { x: number; y: number; w: number; h: number }
function squarify<T>(items: T[], size: (t: T) => number, r: Rect): (Rect & { item: T })[] {
  const total = items.reduce((s, t) => s + size(t), 0)
  if (!total || r.w <= 0 || r.h <= 0) return []
  const scale = (r.w * r.h) / total
  const list = items.map((item) => ({ item, a: size(item) * scale })).filter((x) => x.a > 0).sort((a, b) => b.a - a.a)
  const out: (Rect & { item: T })[] = []
  let { x, y, w, h } = r
  const worst = (row: number[], side: number) => {
    const s = row.reduce((a, b) => a + b, 0)
    return Math.max(...row.map((a) => Math.max((side * side * a) / (s * s), (s * s) / (side * side * a))))
  }
  let row: typeof list = []
  const lay = () => {
    const s = row.reduce((a, b) => a + b.a, 0)
    if (w >= h) {
      const cw = s / h
      let yy = y
      for (const c of row) out.push({ x, y: yy, w: cw, h: c.a / cw, item: c.item }), (yy += c.a / cw)
      x += cw
      w -= cw
    } else {
      const ch = s / w
      let xx = x
      for (const c of row) out.push({ x: xx, y, w: c.a / ch, h: ch, item: c.item }), (xx += c.a / ch)
      y += ch
      h -= ch
    }
    row = []
  }
  for (const c of list) {
    const side = Math.min(w, h)
    if (row.length && worst([...row.map((r) => r.a), c.a], side) > worst(row.map((r) => r.a), side)) lay()
    row.push(c)
  }
  if (row.length) lay()
  return out
}

const sourceLabel = (s?: ContextItem["source"]) =>
  !s ? null : s.kind === "memory" ? `Memory topic · ${s.topic}` : s.kind === "standing" ? `Standing ask · ${s.key}` : `Key · ${s.name}`

// ---- Token Map (Treemap + Live Side Inspector with direct Memory actions) ----
export function ContextTreemap({
  d,
  pinnedSet,
  busy,
  onPin,
  onOpenTopic,
  onOpenSummary,
  focusPartKey,
  query,
}: {
  d: ContextData
  pinnedSet?: Set<string>
  busy?: boolean
  onPin?: (topic: string, pinned: boolean) => void
  onOpenTopic?: (topic: string) => void
  onOpenSummary?: () => void
  focusPartKey?: string | null
  query?: string
}) {
  const [sel, setSel] = useState<{ part: ContextPart; item: ContextItem } | null>(null)
  const [hov, setHov] = useState<{ part: ContextPart; item: ContextItem } | null>(null)
  const [W, setW] = useState(0)

  // If caller jumps to a specific section (e.g. clicking "standing" chip in Overview), pre-select its top tile.
  useEffect(() => {
    if (!focusPartKey) return
    const p = d.parts.find((x) => x.key === focusPartKey)
    if (!p) return
    const first = p.items?.[0] ?? { label: p.label, tokens: p.tokens, text: p.text ?? p.sample }
    setSel({ part: p, item: first })
  }, [focusPartKey, d.parts])

  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)))
    ro.observe(el)
    setW(Math.round(el.clientWidth))
  }, [])

  const H = Math.max(320, Math.min(540, Math.round(W < 520 ? W * 1.05 : W * 0.62)))
  const parts = useMemo(() => d.parts.filter((p) => p.tokens > 0), [d.parts])
  const blocks = useMemo(() => (W > 0 ? squarify(parts, (p) => p.tokens, { x: 0, y: 0, w: W, h: H }) : []), [parts, W, H])
  const active = sel ?? hov

  const selTopic = sel?.item.source?.kind === "memory" ? sel.item.source.topic : undefined
  const selPinned = selTopic ? pinnedSet?.has(selTopic) : false
  const qNorm = query?.trim().toLowerCase() || ""
  const tileHit = (part: ContextPart, item: ContextItem) =>
    !qNorm || `${part.label} ${item.label} ${item.text ?? ""}`.toLowerCase().includes(qNorm)

  return (
    <div className="flex flex-col gap-3" data-context-treemap>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Every tile's area is its share of the {fmtTok(d.now)} live tokens. Click any tile to inspect or act.</span>
        {hov && (
          <span className="truncate font-mono text-[11px] text-foreground tabular-nums">
            {hov.part.label} · {hov.item.label.slice(0, 42)} · {fmtTok(hov.item.tokens)} ({((100 * hov.item.tokens) / Math.max(1, d.now)).toFixed(1)}%)
          </span>
        )}
      </div>

      <div className="grid gap-4 @5xl/nav:grid-cols-[minmax(0,1fr)_340px]">
        <div ref={ref} className="min-w-0">
          {W > 0 && (
            <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block rounded-lg border border-border/80 bg-background">
              {blocks.map((b) => {
                const g = CONTEXT_GROUPS.find((x) => x.id === b.item.group)!
                const items = b.item.items?.length ? b.item.items : [{ label: b.item.label, tokens: b.item.tokens, text: b.item.text ?? b.item.sample }]
                const pad = b.w > 54 && b.h > 36 ? 17 : 0
                const tiles = squarify(items, (t) => t.tokens, { x: b.x + 1, y: b.y + pad + 1, w: b.w - 2, h: b.h - pad - 2 })
                return (
                  <g key={b.item.key}>
                    {tiles.map((t, i) => {
                      const isSel = sel?.part.key === b.item.key && sel.item.label === t.item.label
                      const isHov = hov?.part.key === b.item.key && hov.item.label === t.item.label
                      const hit = tileHit(b.item, t.item)
                      return (
                        <g
                          key={i}
                          className="cursor-pointer"
                          onMouseEnter={() => setHov({ part: b.item, item: t.item })}
                          onMouseLeave={() => setHov((cur) => (cur?.part.key === b.item.key && cur.item.label === t.item.label ? null : cur))}
                          onClick={() => setSel({ part: b.item, item: t.item })}
                        >
                          <rect
                            x={t.x}
                            y={t.y}
                            width={Math.max(0, t.w - 0.8)}
                            height={Math.max(0, t.h - 0.8)}
                            rx={1.5}
                            fill={g.stroke}
                            fillOpacity={!hit ? 0.05 : isSel ? 0.62 : isHov ? 0.44 : qNorm ? 0.42 : t.item.rest ? 0.1 : 0.24}
                            stroke="var(--background)"
                            strokeWidth={isSel ? 1.5 : 0.9}
                          />
                          {t.w > 64 && t.h > 19 && (
                            <text x={t.x + 5} y={t.y + 13} fontSize={10.5} className="pointer-events-none fill-foreground" opacity={!hit ? 0.22 : isSel || isHov ? 0.98 : 0.82}>
                              {t.item.label.slice(0, Math.max(4, Math.floor((t.w - 8) / 6.3)))}
                            </text>
                          )}
                        </g>
                      )
                    })}
                    <rect
                      x={b.x}
                      y={b.y}
                      width={b.w}
                      height={b.h}
                      fill="none"
                      stroke="var(--border)"
                      strokeWidth={1.1}
                      className="pointer-events-none"
                    />
                    {pad > 0 && (
                      <text x={b.x + 5} y={b.y + 12.5} fontSize={11} fontWeight={600} className="pointer-events-none fill-foreground">
                        {`${b.item.label} ${fmtTok(b.item.tokens)}`.slice(0, Math.max(4, Math.floor((b.w - 8) / 6.5)))}
                      </text>
                    )}
                  </g>
                )
              })}
            </svg>
          )}
        </div>

        {/* Live Inspector panel */}
        <aside className="flex min-h-44 flex-col gap-2.5 rounded-lg border border-border/80 bg-muted/15 p-3.5 text-xs">
          {active ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[10.5px] font-medium tracking-wide text-muted-foreground uppercase">{active.part.label}</div>
                  <div className="mt-0.5 text-sm font-semibold leading-snug break-words text-foreground">{active.item.label}</div>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  <div className="text-sm font-semibold text-foreground">{fmtTok(active.item.tokens)}</div>
                  <div className="text-[10.5px] text-muted-foreground">{((100 * active.item.tokens) / Math.max(1, d.now)).toFixed(1)}%</div>
                </div>
              </div>

              {sourceLabel(active.item.source) && (
                <div className="text-[11px] text-muted-foreground">{sourceLabel(active.item.source)}</div>
              )}

              {/* Direct actions for selected tile */}
              {sel && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {selTopic && onOpenTopic && (
                    <Button size="xs" variant="secondary" onClick={() => onOpenTopic(selTopic)} className="h-7 gap-1 text-xs">
                      Open topic
                      <ArrowUpRight className="size-3" />
                    </Button>
                  )}
                  {selTopic && onPin && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => onPin(selTopic, !selPinned)}
                      className="h-7 gap-1 text-xs"
                    >
                      <PinOff className="size-3" />
                      {selPinned ? "Unpin" : "Pin"}
                    </Button>
                  )}
                  {sel.part.key === "summary" && onOpenSummary && (
                    <Button size="xs" variant="secondary" onClick={onOpenSummary} className="h-7 gap-1 text-xs">
                      <ScrollText className="size-3" />
                      Inspect &amp; correct…
                    </Button>
                  )}
                  {sel.part.group === "rules" && !selTopic && (
                    <Button size="xs" variant="outline" onClick={() => openFile("~/Code/log/harness/prompt.ts")} className="h-7 gap-1 text-xs">
                      <FileCode2 className="size-3" />
                      prompt.ts
                    </Button>
                  )}
                </div>
              )}

              {active.item.text ? (
                <pre className="mt-1 max-h-80 min-h-0 flex-1 overflow-auto rounded-md border bg-background p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-foreground/85">
                  {active.item.text}
                </pre>
              ) : (
                <p className="text-muted-foreground">Aggregate tile — click a larger tile to read its text.</p>
              )}
            </>
          ) : (
            <div className="my-auto flex flex-col gap-1.5 py-6 text-center text-muted-foreground">
              <div className="font-medium text-foreground/80">Inspect any token block</div>
              <p className="text-[11px] leading-relaxed">
                Hover to preview or click any tile to inspect its exact text, open its Memory topic, unpin heavy rules, or correct the compaction summary.
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}

// ---- Interactive Call History Sawtooth + Token Breakdown Table ----
export function ContextBreakdown({
  d,
  pinnedSet,
  busy,
  onPin,
  onOpenTopic,
  onOpenSummary,
  highlightGroup,
  query,
}: {
  d: ContextData
  pinnedSet?: Set<string>
  busy?: boolean
  onPin?: (topic: string, pinned: boolean) => void
  onOpenTopic?: (topic: string) => void
  onOpenSummary?: () => void
  highlightGroup?: ContextGroupId | null
  query?: string
}) {
  const [openKey, setOpenKey] = useState<string | null>(null)
  const maxPart = Math.max(1, ...d.parts.map((p) => p.tokens))
  const qNorm = query?.trim().toLowerCase() || ""

  return (
    <div className="flex flex-col gap-5" data-context-breakdown>
      <CallsChart d={d} />

      <div className="flex flex-col gap-4">
        {CONTEXT_GROUPS.map((g) => {
          const rows = d.parts.filter(
            (p) =>
              p.group === g.id &&
              (!qNorm || `${p.label} ${p.text ?? ""} ${p.sample ?? ""} ${(p.items ?? []).map((x) => x.label).join(" ")}`.toLowerCase().includes(qNorm)),
          )
          if (!rows.length) return null
          const groupTotal = rows.reduce((s, p) => s + p.tokens, 0)
          return (
            <section
              key={g.id}
              className={cn(
                "rounded-xl border border-border/70 bg-background/60 p-3",
                highlightGroup === g.id && "ring-1 ring-brand/60",
              )}
            >
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className={cn("size-2.5 rounded-xs", g.color)} />
                  <span className="text-xs font-semibold text-foreground">{g.name}</span>
                  <span className="text-[11px] text-muted-foreground">{g.note}</span>
                </div>
                <span className="text-xs font-semibold tabular-nums text-foreground">
                  {fmtTok(groupTotal)} <span className="font-normal text-muted-foreground">({Math.round((100 * groupTotal) / Math.max(1, d.now))}%)</span>
                </span>
              </div>

              <div className="divide-y divide-border/50">
                {rows.map((p) => {
                  const open = openKey === p.key
                  const w = Math.max(2, Math.round((100 * p.tokens) / maxPart))
                  return (
                    <div key={p.key} className="py-1">
                      <button
                        type="button"
                        onClick={() => setOpenKey(open ? null : p.key)}
                        className="flex w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-muted/70"
                      >
                        {open ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{p.label}</span>
                        {p.n > 1 && <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{p.n} items</span>}
                        <span className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block">
                          <span className={cn("block h-full rounded-full opacity-80", g.color)} style={{ width: `${w}%` }} />
                        </span>
                        <span className="w-14 shrink-0 text-right font-mono text-xs tabular-nums text-foreground">{fmtTok(p.tokens)}</span>
                      </button>

                      {open && (
                        <div className="mt-1.5 mb-2 ml-5 flex flex-col gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {p.key === "summary" && onOpenSummary && (
                              <Button size="xs" variant="secondary" onClick={onOpenSummary} className="h-6.5 gap-1 text-[11px]">
                                <ScrollText className="size-3" />
                                Open &amp; correct compaction…
                              </Button>
                            )}
                            {p.group === "rules" && (
                              <Button size="xs" variant="outline" onClick={() => openFile("~/Code/log/harness/prompt.ts")} className="h-6.5 gap-1 text-[11px]">
                                <FileCode2 className="size-3" />
                                prompt.ts
                              </Button>
                            )}
                          </div>
                          {p.items && p.items.length > 1 && p.key === "rule:pinned" ? (
                            <div className="flex flex-col gap-1">
                              {p.items.map((it, i) => {
                                const topic = it.source?.kind === "memory" ? it.source.topic : undefined
                                const isPinned = topic ? pinnedSet?.has(topic) : false
                                return (
                                  <div key={i} className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-1.5 text-xs">
                                    <span className="min-w-0 flex-1 truncate font-medium">{it.label}</span>
                                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">{fmtTok(it.tokens)}</span>
                                    {topic && onOpenTopic && (
                                      <button onClick={() => onOpenTopic(topic)} className="cursor-pointer text-[11px] text-brand-text hover:underline">
                                        Open
                                      </button>
                                    )}
                                    {topic && onPin && (
                                      <button
                                        disabled={busy}
                                        onClick={() => onPin(topic, !isPinned)}
                                        className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                                      >
                                        {isPinned ? "Unpin" : "Pin"}
                                      </button>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          ) : (
                            <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-foreground/85">
                              {p.text ?? (p.sample ? `…newest item tail:\n\n${p.sample}` : p.items?.map((x) => `${x.label} (${fmtTok(x.tokens)})`).join("\n") ?? "")}
                            </pre>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>

      <p className="text-[11px] text-muted-foreground">
        Total is the model's exact input + cache count on the last call; parts are scaled proportionally from their text size.
      </p>
    </div>
  )
}

function CallsChart({ d }: { d: ContextData }) {
  const c = d.calls
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  if (c.length < 2) return null
  const W = 680
  const H = 128
  const top = Math.max(d.limit, ...c.map((x) => x.tokens))
  const x = (i: number) => (i * W) / (c.length - 1)
  const y = (t: number) => H - (t * (H - 8)) / top - 4
  const line = c.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.tokens).toFixed(1)}`).join("")
  const span = (c.at(-1)!.at - c[0].at) / 3600000
  const pt = hoverIdx !== null ? c[hoverIdx] : null

  return (
    <div className="rounded-xl border border-border/70 bg-background/60 p-3">
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">
          Last <b className="text-foreground">{c.length}</b> calls over {span < 48 ? `${Math.max(1, Math.round(span))} h` : `${Math.round(span / 24)} days`} — rises fill, drops compact
        </span>
        {pt && (
          <span className="font-mono text-[11px] text-foreground tabular-nums">
            {fmtTok(pt.tokens)} tokens · {new Date(pt.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
          </span>
        )}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-28 w-full cursor-crosshair overflow-visible"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)))
          setHoverIdx(Math.round(frac * (c.length - 1)))
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <line x1={0} x2={W} y1={y(d.compactAt)} y2={y(d.compactAt)} stroke="currentColor" strokeOpacity={0.35} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <path d={`${line}L${W},${H}L0,${H}Z`} fill="#0ea5e9" fillOpacity={0.12} />
        <path d={line} fill="none" stroke="#0ea5e9" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
        {hoverIdx !== null && pt && (
          <>
            <line x1={x(hoverIdx)} x2={x(hoverIdx)} y1={0} y2={H} stroke="currentColor" strokeOpacity={0.3} vectorEffect="non-scaling-stroke" />
            <circle cx={x(hoverIdx)} cy={y(pt.tokens)} r={3.5} fill="#0ea5e9" stroke="var(--background)" strokeWidth={1.5} />
          </>
        )}
      </svg>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground tabular-nums">
        <span>{new Date(c[0].at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
        <span>compaction at {fmtTok(d.compactAt)}</span>
        <span>now · {fmtTok(d.now)}</span>
      </div>
    </div>
  )
}
