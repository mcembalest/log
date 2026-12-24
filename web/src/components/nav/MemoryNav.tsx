// Unified Memory & Context organ: harmonizes live working memory (context window, rules, standing asks, keys,
// treemap, call history) with persistent long-term memory (pinned & on-demand topics, compaction correction, history).
// Opened both from the Memory rail icon (#memory) and from the Context button in any thread's RawBar.
import { useMemo, useState } from "react"
import Markdown from "react-markdown"
import { ArrowUpRight, Layers, LayoutGrid, ListTree, Pin, ScrollText } from "lucide-react"
import { toast } from "sonner"
import { viewerMarkdown } from "@/components/Prose"
import type { MarkdownSetup } from "@/components/FileViewer"
import {
  Changes,
  GROUPS,
  HistoryView,
  HOW,
  k,
  memoryFile,
  type MemoryData,
  type Part,
  PinButton,
  PromptView,
  sizeOf,
  SummaryView,
  useMemory,
} from "@/components/MemoryModal"
import {
  CONTEXT_GROUPS,
  ContextBreakdown,
  ContextSummaryStrip,
  ContextTreemap,
  fmtTok,
  useContextData,
  type ContextData,
  type ContextGroupId,
} from "@/components/ContextPanels"
import { MemoryIcon, memorySpec } from "@/components/FileIcon"
import { Skeleton } from "@/components/ui/skeleton"
import { openModal } from "@/lib/modals"
import { cn } from "@/lib/utils"
import { OWNER } from "@/components/nav/flag"
import { ago, Fade, PeekCard, PeekTrigger, useHead } from "@/components/nav/Peek"
import { matches, NavGroup, NavRow, NavShell, NoHits, useSort } from "@/components/nav/Shell"

export type MemoryTab = "overview" | "map" | "breakdown"

const SORTS = { recent: "Recent", name: "Name", size: "Largest" }
type Order = (a: Part, b: Part) => number
const ORDERS: Record<keyof typeof SORTS, Order> = {
  recent: (a, b) => (b.mtime ?? 0) - (a.mtime ?? 0),
  name: (a, b) => a.label.localeCompare(b.label),
  size: (a, b) => (b.tokens ?? 0) - (a.tokens ?? 0) || a.label.localeCompare(b.label),
}

const VIEWS = new Set(["summary", "history", "prompt"])
const metaOf = (p: Part) => [HOW[p.how], sizeOf(p), p.mtime && ago(p.mtime), p.desc].filter(Boolean).join(" · ")
const lastChange = (data: MemoryData, path: string) => data.commits.find((c) => c.files.includes(path))

const defaultSend = (text: string) =>
  fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) })

export function MemoryNav({
  md = viewerMarkdown,
  send = defaultSend,
  contextUrl = "/api/context",
  threadTitle,
  initialTab = "overview",
  onClose,
}: {
  md?: MarkdownSetup
  send?: (text: string) => Promise<unknown>
  contextUrl?: string
  threadTitle?: string
  initialTab?: MemoryTab
  onClose: () => void
}) {
  const [data, loadMemory] = useMemory()
  const [scope, setScope] = useState<"thread" | "main">(contextUrl !== "/api/context" ? "thread" : "main")
  const activeUrl = scope === "thread" ? contextUrl : "/api/context"
  const { data: ctx, error: ctxErr, refresh: refreshCtx } = useContextData(activeUrl)
  const [tab, setTab] = useState<MemoryTab>(initialTab)
  const [focusPartKey, setFocusPartKey] = useState<string | null>(null)
  const [highlightGroup, setHighlightGroup] = useState<ContextGroupId | null>(null)
  const [view, setView] = useState<Part>()
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState("")
  const [sort, setSort] = useSort<keyof typeof SORTS>("memory", SORTS, "recent")
  const order = ORDERS[sort]

  const pinnedSet = useMemo(
    () => new Set((data?.inMind ?? []).filter((p) => p.pinned && p.path).map((p) => p.path!.replace(/^memory:/, ""))),
    [data],
  )

  const onPin = async (path: string, pinned: boolean) => {
    const clean = path.replace(/^memory:/, "")
    setBusy(true)
    const r = await fetch("/api/memory/pin", {
      method: "POST",
      body: JSON.stringify({ path: clean, pinned }),
      headers: { "content-type": "application/json" },
    }).catch(() => undefined)
    if (!r?.ok) {
      toast.error(pinned ? "Not pinned" : "Not unpinned", {
        description: r ? await r.text() : "Can't reach log.",
      })
    }
    await loadMemory()
    refreshCtx()
    setBusy(false)
  }

  const openTopic = (topic: string) => {
    const path = topic.startsWith("memory:") ? topic : `memory:${topic}`
    openModal({ kind: "file", path, owner: OWNER.memory })
  }

  const openSummary = () => {
    const summaryPart = data?.inMind.find((p) => p.id === "summary") ?? { id: "summary", label: "The compaction text", how: "compaction" as const }
    setView(summaryPart)
  }

  const open = (p: Part) => (VIEWS.has(p.id) ? setView(p) : p.path && openTopic(p.path))

  const jumpToPart = (partKey: string) => {
    setFocusPartKey(partKey)
    setTab("map")
  }

  const jumpToGroup = (group: ContextGroupId) => {
    setHighlightGroup(group)
    if (tab === "overview") setTab("breakdown")
  }

  const row = (p: Part, opts: { note?: string; pinned?: boolean; path?: boolean } = {}) => {
    const spec = memorySpec({ id: p.id, group: p.group, pinned: opts.pinned ?? p.pinned })
    return (
      <NavRow
        key={p.id}
        icon={<MemoryIcon id={p.id} group={p.group} pinned={opts.pinned ?? p.pinned} />}
        tone={spec.tone}
        title={p.label}
        meta={
          opts.note ? (
            <span className="text-amber-700 dark:text-amber-400">{opts.note}</span>
          ) : opts.path ? (
            (p.path ?? metaOf(p))
          ) : (
            metaOf(p)
          )
        }
        onOpen={() => open(p)}
        wrap={
          memoryFile(p) && data
            ? (r) => (
                <PeekTrigger title={p.label} peek={() => <MemoryPeek part={p} data={data} />} onOpen={() => open(p)}>
                  {r}
                </PeekTrigger>
              )
            : undefined
        }
        action={
          memoryFile(p) && p.path ? (
            <PinButton path={p.path} pinned={!!opts.pinned} busy={busy} onPin={onPin} />
          ) : (
            <span className="size-8 shrink-0" />
          )
        }
        data-part={p.id}
      />
    )
  }

  const isThreadScoped = contextUrl !== "/api/context"
  const topicCount = data ? data.inMind.filter(memoryFile).length + data.onDisk.filter(memoryFile).length : undefined
  const sub = view
    ? undefined
    : [
        ctx ? `${fmtTok(ctx.now)} / ${fmtTok(ctx.limit)} live` : undefined,
        data ? `${data.inMind.filter((p) => p.pinned).length} pinned` : undefined,
        topicCount !== undefined ? `${topicCount} topics` : undefined,
      ]
        .filter(Boolean)
        .join(" · ") || "Working memory & long-term knowledge"

  const tabSwitcher = !view && (
    <div className="flex shrink-0 items-center gap-1">
      {isThreadScoped && (
        <div role="group" aria-label="Context scope" className="inline-flex h-9 items-center rounded-md border bg-muted/40 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setScope("thread")}
            className={cn(
              "h-7.5 max-w-28 cursor-pointer truncate rounded-sm px-2 transition-colors",
              scope === "thread" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {threadTitle ?? "This thread"}
          </button>
          <button
            type="button"
            onClick={() => setScope("main")}
            className={cn(
              "h-7.5 cursor-pointer rounded-sm px-2 transition-colors",
              scope === "main" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            Main
          </button>
        </div>
      )}
      <div role="group" aria-label="Memory & Context view" className="inline-flex h-9 items-center rounded-md border bg-muted/40 p-0.5" data-memory-tabs>
        {([
          ["overview", "Memory", "Memory", Layers],
          ["map", "Token Map", "Map", LayoutGrid],
          ["breakdown", "Breakdown", "Breakdown", ListTree],
        ] as const).map(([id, label, shortLabel, Icon]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            data-memory-tab={id}
            onClick={() => setTab(id)}
            className={cn(
              "inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-sm px-2.5 text-xs transition-colors",
              tab === id ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" />
            <span className="sm:hidden">{shortLabel}</span>
            <span className="hidden sm:inline">{label}</span>
          </button>
        ))}
      </div>
    </div>
  )

  const pageTitle = view ? view.label : isThreadScoped && scope === "thread" ? `${threadTitle ?? "Thread"} · Context & Memory` : "Memory & Context"

  const body =
    view?.id === "summary" ? (
      <SummaryView md={md} send={send} />
    ) : view?.id === "history" ? (
      <HistoryView part={view} />
    ) : view?.id === "prompt" ? (
      <PromptView part={view} />
    ) : (
      <div className="flex flex-col gap-3 p-2.5 @3xl/nav:px-5 @3xl/nav:py-4">
        {/* Always-visible live working memory meter */}
        {ctx ? (
          <ContextSummaryStrip d={ctx} pinBudget={data?.pinBudget} onSelectGroup={jumpToGroup} />
        ) : ctxErr ? (
          <div className="rounded-lg border px-3 py-2 text-xs text-muted-foreground">Live context snapshot unavailable right now.</div>
        ) : (
          <Skeleton className="h-20 rounded-xl bg-muted/60" />
        )}

        {tab === "map" ? (
          ctx ? (
            <ContextTreemap
              d={ctx}
              pinnedSet={pinnedSet}
              busy={busy}
              onPin={onPin}
              onOpenTopic={openTopic}
              onOpenSummary={openSummary}
              focusPartKey={focusPartKey}
              query={q}
            />
          ) : (
            <Skeleton className="h-96 rounded-xl bg-muted/60" />
          )
        ) : tab === "breakdown" ? (
          ctx ? (
            <ContextBreakdown
              d={ctx}
              pinnedSet={pinnedSet}
              busy={busy}
              onPin={onPin}
              onOpenTopic={openTopic}
              onOpenSummary={openSummary}
              highlightGroup={highlightGroup}
              query={q}
            />
          ) : (
            <Skeleton className="h-96 rounded-xl bg-muted/60" />
          )
        ) : data === undefined ? (
          <Skeleton className="h-64 rounded-2xl bg-muted/60" />
        ) : data === null ? (
          <div className="p-4 text-note text-muted-foreground">Memory isn't readable right now.</div>
        ) : q.trim() ? (
          <Hits q={q} data={data} row={row} order={order} />
        ) : (
          <OverviewBody data={data} ctx={ctx} row={row} order={order} onJumpPart={jumpToPart} onJumpTab={setTab} onOpenSummary={openSummary} />
        )}
      </div>
    )

  return (
    <NavShell
      organ="memory"
      title={pageTitle}
      back={view ? () => setView(undefined) : undefined}
      sub={sub}
      lesson="memory"
      q={q}
      setQ={setQ}
      placeholder={tab === "overview" ? "Search memory topics" : "Filter context blocks"}
      sorts={view || tab !== "overview" ? undefined : SORTS}
      sort={sort}
      setSort={setSort}
      tools={tabSwitcher}
      onClose={onClose}
    >
      {body}
    </NavShell>
  )
}

type RowFn = (p: Part, opts?: { note?: string; pinned?: boolean; path?: boolean }) => React.ReactNode

function OverviewBody({
  data,
  ctx,
  row,
  order,
  onJumpPart,
  onJumpTab,
  onOpenSummary,
}: {
  data: MemoryData
  ctx: ContextData | null
  row: RowFn
  order: Order
  onJumpPart: (key: string) => void
  onJumpTab: (tab: MemoryTab) => void
  onOpenSummary: () => void
}) {
  const skipped = new Map(data.pinBudget.skipped.map((s) => [`memory:${s.path}`, s.reason]))
  const files = data.onDisk.filter((p) => memoryFile(p) && !skipped.has(p.path!))
  const other = data.onDisk.filter((p) => !memoryFile(p))
  const pinnedNotLoaded = data.onDisk.filter((p) => memoryFile(p) && skipped.has(p.path!))
  const missing = data.pinBudget.skipped.filter((s) => s.reason === "missing")
  const { used, cap } = data.pinBudget
  const pinPct = Math.min(100, Math.round((100 * used) / Math.max(1, cap)))
  const inMindCount = data.inMind.length + pinnedNotLoaded.length + missing.length

  // Live system rule sections from /api/context (standing, keys, harness, rexcel, etc.)
  const liveRules = useMemo(() => (ctx ? ctx.parts.filter((p) => p.group === "rules" && p.tokens > 0) : []), [ctx])
  const liveNonRules = useMemo(() => {
    if (!ctx) return []
    return CONTEXT_GROUPS.filter((g) => g.id !== "rules").map((g) => ({
      ...g,
      tokens: ctx.parts.filter((p) => p.group === g.id).reduce((s, p) => s + p.tokens, 0),
    }))
  }, [ctx])

  return (
    <div className="flex flex-col gap-3">
      {/* Unified Working Memory ("In Mind Right Now") */}
      <div className="rounded-xl border border-brand/30 bg-brand/[0.035] p-1.5 dark:bg-brand/[0.06]" data-region="in-mind">
        <NavGroup
          id="memory:in-mind"
          title="In mind right now"
          count={inMindCount}
          right={
            <span className="inline-flex items-center gap-2">
              <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted sm:inline-block">
                <span className="block h-full rounded-full bg-brand" style={{ width: `${pinPct}%` }} />
              </span>
              <span>
                {k(used)} / {k(cap)} pinned
              </span>
            </span>
          }
        >
          <div className="grid gap-3 @4xl/nav:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
            {/* Left: Pinned memory topics, prompt, compaction */}
            <div className="flex flex-col">
              {data.inMind.map((p) => row(p, { pinned: p.pinned }))}
              {pinnedNotLoaded.map((p) => row({ ...p, how: "on demand" }, { note: "pinned, not loaded: over pin budget", pinned: true }))}
              {missing.map((s) => (
                <NavRow
                  key={s.path}
                  icon={<Pin />}
                  tone="amber"
                  title={s.path}
                  meta={<span className="text-amber-700 dark:text-amber-400">pinned, but missing</span>}
                  onOpen={() => {}}
                  action={<span className="size-8 shrink-0" />}
                />
              ))}
            </div>

            {/* Right: Live context breakdown chips (standing, keys, rules, conversation) */}
            {ctx && (
              <div className="flex flex-col justify-between gap-2.5 rounded-lg border border-border/60 bg-background/80 p-3">
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Live prompt sections</span>
                    <button
                      type="button"
                      onClick={() => onJumpTab("map")}
                      className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] text-brand-text hover:underline"
                    >
                      Token Map
                      <ArrowUpRight className="size-3" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {liveRules.map((r) => (
                      <button
                        key={r.key}
                        type="button"
                        onClick={() => onJumpPart(r.key)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-amber-500/25 bg-amber-500/8 px-2 py-1 text-xs transition-colors hover:border-amber-500/50 hover:bg-amber-500/15"
                      >
                        <span className="font-medium text-foreground">{r.label}</span>
                        <span className="font-mono text-[11px] text-amber-700 tabular-nums dark:text-amber-300">{fmtTok(r.tokens)}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5 border-t pt-2.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span>Active window</span>
                    <button type="button" onClick={onOpenSummary} className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground hover:underline">
                      <ScrollText className="size-3" />
                      Correct context…
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                    {liveNonRules.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => onJumpTab("breakdown")}
                        className="inline-flex cursor-pointer items-center gap-1.5 text-muted-foreground hover:text-foreground"
                      >
                        <span className={cn("size-2 rounded-xs", g.color)} />
                        <span>{g.name}</span>
                        <span className="font-mono font-medium text-foreground tabular-nums">{fmtTok(g.tokens)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </NavGroup>
      </div>

      {/* Known on disk */}
      <div className="flex flex-col gap-1" data-region="known">
        <div className="px-2 pt-1 text-meta font-medium tracking-wide text-muted-foreground uppercase">Known on disk · on demand</div>
        <div className="grid items-start gap-x-6 @3xl/nav:grid-cols-2 @6xl/nav:grid-cols-3" data-known-grid>
          {GROUPS.map(([key, label]) => {
            const g = files.filter((f) => f.group === key).sort(order)
            if (!g.length) return null
            return (
              <NavGroup key={key} id={`memory:${key}`} title={label} count={g.length}>
                {g.map((p) => row(p))}
              </NavGroup>
            )
          })}
          {other.length > 0 && (
            <NavGroup id="memory:work" title="history and work" count={other.length}>
              {other.map((p) => row(p))}
            </NavGroup>
          )}
        </div>
      </div>

      <div className="pt-2">
        <Changes commits={data.commits} onOpen={(path) => openModal({ kind: "file", path, owner: OWNER.memory })} />
      </div>
    </div>
  )
}

function Hits({ q, data, row, order }: { q: string; data: MemoryData; row: RowFn; order: Order }) {
  const all = [...data.inMind, ...data.onDisk]
  const pinned = new Set(data.inMind.filter((p) => p.pinned).map((p) => p.id))
  const hits = all
    .filter((p) => matches(q, `${p.label} ${p.path ?? ""} ${p.desc ?? ""} ${p.group ?? ""}`))
    .sort(order)
  if (!hits.length) return <NoHits q={q} />
  return (
    <div className="flex flex-col" data-nav-hits>
      {hits.map((p) => row(p, { path: true, pinned: pinned.has(p.id) }))}
    </div>
  )
}

function MemoryPeek({ part, data }: { part: Part; data: MemoryData }) {
  const head = useHead(
    part.path ? `/api/memory/topic?raw=1&topic=${encodeURIComponent(part.path.replace(/^memory:/, ""))}` : undefined,
    1500,
  )
  const c = part.path ? lastChange(data, part.path) : undefined
  const spec = memorySpec({ id: part.id, group: part.group, pinned: part.pinned })
  return (
    <PeekCard
      icon={<MemoryIcon id={part.id} group={part.group} pinned={part.pinned} />}
      tone={spec.tone}
      title={part.label}
      meta={[HOW[part.how], sizeOf(part), part.mtime && `changed ${ago(part.mtime)}`].filter(Boolean).join(" · ")}
      box={
        head === undefined ? (
          <div className="p-3 text-xs text-muted-foreground">Loading…</div>
        ) : head === null ? (
          <div className="p-3 text-xs text-muted-foreground">No preview.</div>
        ) : (
          <>
            <div
              className={cn(
                "pointer-events-none p-3 text-xs leading-snug select-none",
                viewerMarkdown.className,
                "[&_h1]:text-sm [&_h1]:font-semibold [&_h2]:text-xs [&_h2]:font-semibold [&_p]:my-1",
              )}
            >
              <Markdown components={viewerMarkdown.components} remarkPlugins={viewerMarkdown.plugins} rehypePlugins={viewerMarkdown.mathRehype}>
                {head.replace(/^---\n[\s\S]*?\n---\n/, "")}
              </Markdown>
            </div>
            <Fade />
          </>
        )
      }
      foot={
        <p className="line-clamp-2 text-xs text-muted-foreground" data-nav-preview-commit>
          {c ? (
            <>
              <span className="font-medium text-foreground/80">Last change {ago(c.at)}:</span> {c.subject}
            </>
          ) : part.mtime ? (
            `Updated ${ago(part.mtime)}.`
          ) : (
            "No recorded changes."
          )}
        </p>
      }
    />
  )
}
