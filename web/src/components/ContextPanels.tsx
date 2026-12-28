// Live context telemetry engine & Tufte visualizations shared across the unified Memory & Context organ.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowUpRight, Check, ChevronDown, ChevronRight, Copy, FileCode2, Maximize2, Minimize2, PinOff, ScrollText, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { openFile } from "@/lib/files"
import { cn } from "@/lib/utils"

export type ContextItem = {
  label: string
  tokens: number
  text?: string
  fullChars?: number
  truncated?: boolean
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

const isCodePart = (p: ContextPart) => p.group === "tools" || p.group === "results" || p.key === "calls"

export function formatReadableBlock(text: string): { formatted: string; isFormatted: boolean } {
  const trimmed = text.trim()
  if (!trimmed) return { formatted: text, isFormatted: false }
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return { formatted: JSON.stringify(JSON.parse(trimmed), null, 2), isFormatted: true }
    } catch {
      // keep raw
    }
  }
  const outIdx = text.indexOf("\nOutput:\n")
  if (outIdx !== -1) {
    const afterOut = outIdx + "\nOutput:\n".length
    const rest = text.slice(afterOut)
    const jsonMatch = /(?:^|\n)([\[{][\s\S]*)$/.exec(rest)
    if (jsonMatch) {
      const candidate = jsonMatch[1].trim()
      if ((candidate.startsWith("{") && candidate.endsWith("}")) || (candidate.startsWith("[") && candidate.endsWith("]"))) {
        try {
          const parsed = JSON.parse(candidate)
          const prefix = text.slice(0, afterOut + jsonMatch.index).trimEnd()
          return { formatted: `${prefix}\n\n${JSON.stringify(parsed, null, 2)}`, isFormatted: true }
        } catch {
          // keep raw
        }
      }
    }
  }
  return { formatted: text, isFormatted: false }
}

const fmtChars = (n: number) => `${n.toLocaleString("en-US")} chars`

const partItems = (p: ContextPart): ContextItem[] =>
  p.items?.length ? p.items : [{ label: p.label, tokens: p.tokens, text: p.text ?? p.sample }]

const sourceKey = (s?: ContextItem["source"]): string | null =>
  !s ? null : s.kind === "memory" ? `memory:${s.topic}` : s.kind === "standing" ? `standing:${s.key}` : `key:${s.name}`

// Deterministic FNV-1a fingerprint of a block's text (plus length), so identical labels with different text stay distinct.
function textFingerprint(text: string | undefined): string {
  const s = text ?? ""
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${s.length}:${(h >>> 0).toString(36)}`
}

// Stable identity for a selected tile: source identity when present, else label + text fingerprint + occurrence.
// itemIdx is only the index at selection time — it is never used to resolve the tile after a refresh.
export type TileRef = {
  partKey: string
  itemIdx: number
  label: string
  source: string | null
  sourceLabel: string | null
  fp: string
  occ: number
  rest: boolean
}

const tileKey = (r: TileRef) => `${r.partKey}\u0000${r.source ?? ""}\u0000${r.label}\u0000${r.fp}\u0000${r.occ}\u0000${r.rest ? 1 : 0}`

// Refs for every block of a part, fingerprinted once per snapshot (parts are fresh objects on each refresh).
const partRefCache = new WeakMap<ContextPart, TileRef[]>()
function partTileRefs(part: ContextPart): TileRef[] {
  const cached = partRefCache.get(part)
  if (cached) return cached
  const seen = new Map<string, number>()
  const refs = partItems(part).map((item, itemIdx) => {
    const ref: TileRef = {
      partKey: part.key,
      itemIdx,
      label: item.label,
      source: sourceKey(item.source),
      sourceLabel: sourceLabel(item.source),
      fp: textFingerprint(item.text),
      occ: 0,
      rest: !!item.rest,
    }
    const k = tileKey(ref)
    ref.occ = seen.get(k) ?? 0
    seen.set(k, ref.occ + 1)
    return ref
  })
  partRefCache.set(part, refs)
  return refs
}

export const makeTileRef = (part: ContextPart, itemIdx: number): TileRef => partTileRefs(part)[itemIdx]
const sameTile = (a: TileRef | null, b: TileRef) => !!a && tileKey(a) === tileKey(b)

export function resolveTile(d: ContextData, ref: TileRef | null): { part: ContextPart; item: ContextItem; itemIdx: number } | null {
  if (!ref) return null
  const part = d.parts.find((p) => p.key === ref.partKey)
  if (!part) return null
  const items = partItems(part)
  const refs = partTileRefs(part)
  // Candidates share the exact source identity (or are all source-less) and the rest-bucket flag; never cross it.
  const cands = refs.filter((r) => r.source === ref.source && r.rest === ref.rest).map((r) => r.itemIdx)
  const hit = (i: number | undefined) => (i === undefined ? null : { part, item: items[i], itemIdx: i })
  // 1. Exact block: same label, same text, same occurrence among identical blocks.
  const exact = cands.find((i) => refs[i].label === ref.label && refs[i].fp === ref.fp && refs[i].occ === ref.occ)
  if (exact !== undefined) return hit(exact)
  if (ref.source) {
    // 2. Same source, text changed in place: accept a unique label, or the source's only block.
    const sameLabel = cands.filter((i) => refs[i].label === ref.label)
    if (sameLabel.length === 1) return hit(sameLabel[0])
    if (cands.length === 1) return hit(cands[0])
    return null
  }
  // 3. Source-less blocks are labelled by their own content and re-sorted by weight each refresh, so only two
  // identities survive a text change: the part's single capped rest bucket, and a part shown as one whole block.
  if (ref.rest && cands.length === 1) return hit(cands[0])
  if (!part.items?.length && cands.length === 1 && refs[cands[0]].label === ref.label) return hit(cands[0])
  return null
}

// A Token Map jump request; the nonce makes each jump distinct, so jumping to the same part twice re-focuses it.
export type FocusRequest = { partKey: string; nonce: number }
export const nextFocusRequest = (prev: FocusRequest | null, partKey: string): FocusRequest => ({ partKey, nonce: (prev?.nonce ?? 0) + 1 })

// ---- Token Map (Treemap + Spacious Live Side Inspector prioritizing human readability) ----
export function ContextTreemap({
  d,
  pinnedSet,
  busy,
  onPin,
  onOpenTopic,
  onOpenSummary,
  focusPartKey,
  focusNonce,
  query,
}: {
  d: ContextData
  pinnedSet?: Set<string>
  busy?: boolean
  onPin?: (topic: string, pinned: boolean) => void
  onOpenTopic?: (topic: string) => void
  onOpenSummary?: () => void
  focusPartKey?: string | null
  /** Bump to re-apply the same focusPartKey (e.g. jumping to the same section twice). */
  focusNonce?: number
  query?: string
}) {
  const [selRef, setSelRef] = useState<TileRef | null>(null)
  const [hovRef, setHovRef] = useState<TileRef | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [showRaw, setShowRaw] = useState(false)
  const [copied, setCopied] = useState(false)
  const [W, setW] = useState(0)

  // If caller jumps to a specific section (e.g. clicking "standing" chip in Overview), pre-select its top tile —
  // once per focus request, so a live refresh of d.parts never overrides a tile the user locked afterwards.
  const appliedFocus = useRef<string | null>(null)
  useEffect(() => {
    if (!focusPartKey) return
    const token = `${focusPartKey}\u0000${focusNonce ?? 0}`
    if (appliedFocus.current === token) return
    const p = d.parts.find((x) => x.key === focusPartKey)
    if (!p) return
    appliedFocus.current = token
    setSelRef(makeTileRef(p, 0))
  }, [focusPartKey, focusNonce, d.parts])

  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)))
    ro.observe(el)
    setW(Math.round(el.clientWidth))
  }, [])

  const H = Math.max(420, Math.min(620, Math.round(W < 480 ? W * 0.98 : Math.max(480, W * 0.78))))
  const parts = useMemo(() => d.parts.filter((p) => p.tokens > 0), [d.parts])
  const blocks = useMemo(() => (W > 0 ? squarify(parts, (p) => p.tokens, { x: 0, y: 0, w: W, h: H }) : []), [parts, W, H])

  const sel = useMemo(() => resolveTile(d, selRef), [d, selRef])
  const hov = useMemo(() => resolveTile(d, hovRef), [d, hovRef])
  // Hover always previews immediately; clicking pins a tile so moving the pointer into the inspector keeps it open.
  const active = hov ?? sel
  const isHoverPreview = !!hov && (!sel || hov.part.key !== sel.part.key || hov.itemIdx !== sel.itemIdx)
  const isLocked = !!sel && !isHoverPreview
  // The locked block left live context: say so explicitly instead of retargeting a neighbor.
  const unavailable = !active && selRef ? selRef : null

  const activeTopic = active?.item.source?.kind === "memory" ? active.item.source.topic : undefined
  const activePinned = activeTopic ? pinnedSet?.has(activeTopic) : false
  const qNorm = query?.trim().toLowerCase() || ""
  const tileHit = (part: ContextPart, item: ContextItem) =>
    !qNorm || `${part.label} ${item.label} ${item.text ?? ""}`.toLowerCase().includes(qNorm)

  const readable = useMemo(() => formatReadableBlock(active?.item.text ?? ""), [active?.item.text])
  const bodyText = showRaw || !readable.isFormatted ? (active?.item.text ?? "") : readable.formatted
  const charCount = active?.item.fullChars ?? active?.item.text?.length ?? 0

  const copyActive = () => {
    if (!active?.item.text) return
    navigator.clipboard?.writeText(active.item.text).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      },
      () => {},
    )
  }

  return (
    <div className="flex flex-col gap-2.5" data-context-treemap>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="min-w-0">
          Area = share of {fmtTok(d.now)} live tokens. Hover to read; click to lock, double-click to expand.
        </span>
        {active && (
          <span className="min-w-0 flex-1 truncate text-right font-mono text-[11px] text-foreground tabular-nums">
            <span className="text-muted-foreground">{active.part.label} · </span>
            {active.item.label}
            <span className="text-muted-foreground">
              {" "}
              · {fmtTok(active.item.tokens)} ({((100 * active.item.tokens) / Math.max(1, d.now)).toFixed(1)}%)
            </span>
          </span>
        )}
      </div>

      <div
        className={cn(
          "grid gap-3",
          expanded ? "grid-cols-1" : "@3xl/nav:grid-cols-[minmax(0,1fr)_minmax(380px,48%)] @6xl/nav:grid-cols-[minmax(0,1fr)_minmax(500px,50%)]",
        )}
      >
        <div ref={ref} className={cn("min-w-0", expanded && "hidden")}>
          {W > 0 && (
            <div
              className="relative overflow-hidden rounded-lg border border-border/80 bg-background select-none"
              style={{ width: W, height: H }}
              data-context-map-canvas
            >
              {blocks.map((b) => {
                const g = CONTEXT_GROUPS.find((x) => x.id === b.item.group)!
                const items = partItems(b.item)
                const pad = b.w > 56 && b.h > 38 ? 20 : 0
                const tiles = squarify(
                  items.map((item, itemIdx) => ({ item, itemIdx })),
                  (x) => x.item.tokens,
                  { x: b.x + 1, y: b.y + pad + 1, w: b.w - 2, h: b.h - pad - 2 },
                )
                return (
                  <div key={b.item.key}>
                    <div
                      className="pointer-events-none absolute border border-border/75"
                      style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
                    />
                    {pad > 0 && (
                      <div
                        className="pointer-events-none absolute flex items-center justify-between gap-1.5 overflow-hidden px-1.5 text-[11px] leading-none"
                        style={{ left: b.x + 1, top: b.y + 1, width: Math.max(0, b.w - 2), height: pad - 1 }}
                      >
                        <span className="min-w-0 truncate font-semibold text-foreground/95">{b.item.label}</span>
                        <span className="shrink-0 font-mono text-[10px] font-medium text-muted-foreground tabular-nums">{fmtTok(b.item.tokens)}</span>
                      </div>
                    )}
                    {tiles.map((t) => {
                      const { item, itemIdx } = t.item
                      const isSel = sel?.part.key === b.item.key && sel.itemIdx === itemIdx
                      const isHov = hov?.part.key === b.item.key && hov.itemIdx === itemIdx
                      const hit = tileHit(b.item, item)
                      const alpha = !hit ? 5 : isSel ? 52 : isHov ? 40 : qNorm ? 36 : item.rest ? 11 : 22
                      const tw = Math.max(0, t.w - 1)
                      const th = Math.max(0, t.h - 1)
                      const showLabel = tw >= 44 && th >= 20
                      const showTok = tw >= 96 && th >= 20
                      const snippetLines = tw >= 104 && th >= 52 && item.text ? Math.min(8, Math.max(1, Math.floor((th - 26) / 14))) : 0
                      const labelLines = snippetLines > 0 ? 1 : th >= 36 && tw >= 52 ? Math.min(4, Math.max(1, Math.floor((th - 6) / 14))) : 1
                      const tileRef = makeTileRef(b.item, itemIdx)
                      return (
                        <button
                          key={tileKey(tileRef)}
                          type="button"
                          data-context-tile
                          aria-label={`${b.item.label}: ${item.label} (${fmtTok(item.tokens)} tokens)`}
                          onMouseEnter={() => setHovRef(tileRef)}
                          onMouseLeave={() => setHovRef((cur) => (sameTile(cur, tileRef) ? null : cur))}
                          onFocus={() => setHovRef(tileRef)}
                          onBlur={() => setHovRef((cur) => (sameTile(cur, tileRef) ? null : cur))}
                          onClick={() => setSelRef(tileRef)}
                          onDoubleClick={() => {
                            setSelRef(tileRef)
                            setExpanded(true)
                          }}
                          style={{
                            left: t.x,
                            top: t.y,
                            width: tw,
                            height: th,
                            backgroundColor: `color-mix(in srgb, ${g.stroke} ${alpha}%, var(--background))`,
                          }}
                          className={cn(
                            "absolute flex cursor-pointer flex-col justify-start overflow-hidden rounded-[2px] border text-left transition-[background-color,border-color] duration-75 focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-foreground",
                            isSel
                              ? "z-10 border-foreground/85 ring-1 ring-foreground/45"
                              : isHov
                                ? "z-10 border-foreground/55"
                                : "border-background/90",
                            !hit && "opacity-35",
                          )}
                        >
                          {showLabel && (
                            <div className="flex w-full items-start justify-between gap-1 px-1.5 pt-1 leading-[1.28]">
                              <span
                                className={cn("min-w-0 text-[11px] font-medium break-words text-foreground", labelLines === 1 && "truncate")}
                                style={
                                  labelLines > 1
                                    ? {
                                        display: "-webkit-box",
                                        WebkitLineClamp: labelLines,
                                        WebkitBoxOrient: "vertical",
                                        overflow: "hidden",
                                      }
                                    : undefined
                                }
                              >
                                {item.label}
                              </span>
                              {showTok && (
                                <span className="shrink-0 font-mono text-[10px] text-foreground/70 tabular-nums">{fmtTok(item.tokens)}</span>
                              )}
                            </div>
                          )}
                          {snippetLines > 0 && item.text && (
                            <div
                              className="px-1.5 pt-0.5 text-[10.5px] leading-[1.32] break-words text-foreground/72"
                              style={{
                                display: "-webkit-box",
                                WebkitLineClamp: snippetLines,
                                WebkitBoxOrient: "vertical",
                                overflow: "hidden",
                              }}
                            >
                              {item.text.slice(0, 600)}
                            </div>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Spacious Live Inspector panel — fills full height beside the treemap with zero dead margin */}
        <aside
          data-context-inspector
          style={!expanded && H > 0 ? ({ "--ctx-map-h": `${H}px` } as React.CSSProperties) : undefined}
          className={cn(
            "flex min-w-0 flex-col gap-2.5 rounded-lg border border-border/80 bg-muted/15 p-3.5 text-xs",
            expanded ? "min-h-[65dvh] max-h-[78dvh]" : "min-h-[380px] max-h-[75dvh] @3xl/nav:h-[var(--ctx-map-h)] @3xl/nav:max-h-none",
          )}
        >
          {active ? (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-medium tracking-wide text-muted-foreground uppercase">
                    <span>{active.part.label}</span>
                    {isLocked ? (
                      <span className="rounded bg-foreground/10 px-1.5 py-px text-[10px] font-medium tracking-normal text-foreground normal-case">
                        Locked
                      </span>
                    ) : (
                      <span className="rounded bg-muted px-1.5 py-px text-[10px] font-normal tracking-normal text-muted-foreground normal-case">
                        Hover preview · click tile to lock
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-[13.5px] leading-snug font-semibold break-words text-foreground">{active.item.label}</div>
                </div>
                <div className="flex shrink-0 items-start gap-2">
                  <div className="text-right tabular-nums">
                    <div className="text-sm font-semibold text-foreground">{fmtTok(active.item.tokens)} tok</div>
                    <div className="text-[10.5px] text-muted-foreground">
                      {((100 * active.item.tokens) / Math.max(1, d.now)).toFixed(1)}% · {fmtChars(charCount)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Metadata & quick reading controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {sourceLabel(active.item.source) && (
                    <span className="rounded border border-border/70 bg-background/70 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                      {sourceLabel(active.item.source)}
                    </span>
                  )}
                  {activeTopic && onOpenTopic && (
                    <Button size="xs" variant="secondary" onClick={() => onOpenTopic(activeTopic)} className="h-6.5 gap-1 text-[11px]">
                      Open topic
                      <ArrowUpRight className="size-3" />
                    </Button>
                  )}
                  {activeTopic && onPin && (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => onPin(activeTopic, !activePinned)}
                      className="h-6.5 gap-1 text-[11px]"
                    >
                      <PinOff className="size-3" />
                      {activePinned ? "Unpin" : "Pin"}
                    </Button>
                  )}
                  {active.part.key === "summary" && onOpenSummary && (
                    <Button size="xs" variant="secondary" onClick={onOpenSummary} className="h-6.5 gap-1 text-[11px]">
                      <ScrollText className="size-3" />
                      Inspect &amp; correct…
                    </Button>
                  )}
                  {active.part.group === "rules" && !activeTopic && (
                    <Button size="xs" variant="outline" onClick={() => openFile("~/Code/log/harness/prompt.ts")} className="h-6.5 gap-1 text-[11px]">
                      <FileCode2 className="size-3" />
                      prompt.ts
                    </Button>
                  )}
                </div>

                <div className="flex items-center gap-1">
                  {readable.isFormatted && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setShowRaw((v) => !v)}
                      className="h-6.5 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                      title={showRaw ? "Pretty-print JSON" : "Show raw text"}
                    >
                      {showRaw ? "Pretty" : "Raw"}
                    </Button>
                  )}
                  {active.item.text && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={copyActive}
                      className="h-6.5 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                      title="Copy block text"
                    >
                      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                      {copied ? "Copied" : "Copy"}
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      if (!sel && active) setSelRef(makeTileRef(active.part, active.itemIdx))
                      setExpanded((e) => !e)
                    }}
                    className="h-6.5 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    title={expanded ? "Return to split view" : "Expand reader to full width"}
                    data-context-expand
                  >
                    {expanded ? <Minimize2 className="size-3" /> : <Maximize2 className="size-3" />}
                    {expanded ? "Split" : "Expand"}
                  </Button>
                  {selRef && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setSelRef(null)
                        setExpanded(false)
                      }}
                      className="h-6.5 w-6.5 p-0 text-muted-foreground hover:text-foreground"
                      title="Clear locked selection"
                    >
                      <X className="size-3.5" />
                    </Button>
                  )}
                </div>
              </div>

              {bodyText ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border/80 bg-background">
                  <pre
                    className={cn(
                      "min-h-0 flex-1 overflow-auto p-3.5 whitespace-pre-wrap break-words text-foreground/95",
                      isCodePart(active.part)
                        ? "font-mono text-[12px] leading-[1.55]"
                        : "font-sans text-[13px] leading-[1.6]",
                    )}
                  >
                    {bodyText}
                  </pre>
                  {active.item.truncated && active.item.fullChars && (
                    <div className="border-t border-border/70 bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground tabular-nums">
                      Trimmed for live preview: showing head + tail (~16,000 of {fmtChars(active.item.fullChars)}).
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-muted-foreground">No text recorded for this tile.</p>
              )}
            </>
          ) : unavailable ? (
            <div className="my-auto flex flex-col items-center gap-2 py-6 text-center text-muted-foreground" data-context-unavailable>
              <div className="text-sm font-medium text-foreground/85">Locked block is no longer in live context</div>
              <p className="mx-auto max-w-sm text-xs leading-relaxed">
                <span className="font-medium text-foreground">{unavailable.label}</span>
                {unavailable.sourceLabel && <span> ({unavailable.sourceLabel})</span>} was dropped or changed on the last refresh.
              </p>
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  setSelRef(null)
                  setExpanded(false)
                }}
                className="h-6.5 gap-1 text-[11px]"
                data-context-clear
              >
                <X className="size-3" />
                Clear selection
              </Button>
            </div>
          ) : (
            <div className="my-auto flex flex-col gap-1.5 py-6 text-center text-muted-foreground">
              <div className="text-sm font-medium text-foreground/85">Inspect any context block</div>
              <p className="mx-auto max-w-sm text-xs leading-relaxed">
                Hover any tile to read its content here immediately. Click a tile to lock it for scrolling, copying, or expanding to full width.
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
  const [openItemKey, setOpenItemKey] = useState<string | null>(null)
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
                          {p.items && p.items.length > 1 ? (
                            <div className="flex flex-col gap-1">
                              {p.items.map((it, i) => {
                                const topic = it.source?.kind === "memory" ? it.source.topic : undefined
                                const isPinned = topic ? pinnedSet?.has(topic) : false
                                const ik = tileKey(makeTileRef(p, i))
                                const itemOpen = openItemKey === ik
                                const formatted = itemOpen && it.text ? formatReadableBlock(it.text).formatted : ""
                                return (
                                  <div key={ik} className="rounded-md border bg-muted/20">
                                    <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs">
                                      <button
                                        type="button"
                                        onClick={() => setOpenItemKey(itemOpen ? null : ik)}
                                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                                      >
                                        {itemOpen ? <ChevronDown className="size-3 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3 shrink-0 text-muted-foreground" />}
                                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{it.label}</span>
                                      </button>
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
                                    {itemOpen && formatted && (
                                      <pre
                                        className={cn(
                                          "max-h-[55vh] overflow-auto border-t bg-background p-3 whitespace-pre-wrap break-words text-foreground/95",
                                          isCodePart(p) ? "font-mono text-[12px] leading-[1.55]" : "font-sans text-[13px] leading-[1.6]",
                                        )}
                                      >
                                        {formatted}
                                      </pre>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          ) : (
                            <pre
                              className={cn(
                                "max-h-[55vh] overflow-auto rounded-md border bg-muted/40 p-3 whitespace-pre-wrap break-words text-foreground/95",
                                isCodePart(p) ? "font-mono text-[12px] leading-[1.55]" : "font-sans text-[13px] leading-[1.6]",
                              )}
                            >
                              {formatReadableBlock(
                                p.text ?? p.items?.[0]?.text ?? (p.sample ? `…newest item tail:\n\n${p.sample}` : ""),
                              ).formatted}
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
