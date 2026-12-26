// The UI Organ Studio (worn as stage in the UI thread "UI"): Log's living design studio and interface control center.
// Fast, read-mostly snapshot from GET /api/ui/studio (<5 ms) plus live client metrics, surface contact sheet,
// thread wardrobe controls, runtime feature switches, and the solid-core token specimen.
import { useCallback, useEffect, useState } from "react"
import { ArrowUpRight, Compass, ExternalLink, Folder, Layers, RefreshCw, RotateCcw, X } from "lucide-react"
import { openArtifact, useRootRoomId } from "@/components/ArtifactCard"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { closeAll, LIBRARY, openModal, type Modal } from "@/lib/modals"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"

type GarmentMeta = {
  id: string
  where: string
  title: string
  summary?: string
  kind: string
  state?: string
  expiresAt?: number
}

type DressedThread = {
  id: number
  title: string
  isRoom: boolean
  isMain: boolean
  theme: { accent?: string; background?: string; foreground?: string; font?: string; radius?: string } | null
  cssLen: number
  layout: { split?: number; side?: string; stack?: boolean } | null
  garments: GarmentMeta[]
}

type SweepShot = { name: string; label: string; hash: string; url: string }
type StudioData = {
  at: number
  wardrobe: DressedThread[]
  sweep: { date: string; at: number; shots: SweepShot[] } | null
  deploy: { at: string; hash: string } | null
  todos: { id: string; text: string; status: string; next?: string; outcome?: string }[]
}

const HASH_MODAL: Record<string, Modal | "main"> = {
  "": "main",
  "#topos": { kind: "topos" },
  "#topos/files": { kind: "topos", tab: "files" },
  "#topos/sheaf": { kind: "topos", tab: "sheaf" },
  "#topos/explorer": { kind: "topos", tab: "explorer" },
  "#todos": { kind: "todos" },
  "#cost": { kind: "cost" },
  "#sheet": { kind: "system", tab: "workers" },
  "#memory": { kind: "system", tab: "memory" },
  "#artifacts": { kind: "topos", tab: "files" },
  "#library": { kind: "file", path: LIBRARY },
  "#system": { kind: "system" },
  "#teach/log": { kind: "teach", topic: "log" },
  "#teach/explorer": { kind: "topos", tab: "explorer" },
}

const openHash = (hash: string) => {
  const target = HASH_MODAL[hash]
  if (target === "main") closeAll()
  else if (target) openModal(target)
}

const readFlag = (key: string) => {
  try {
    // eslint-disable-next-line no-restricted-properties -- developer switches (lib/preview.ts)
    return localStorage.getItem(key) !== "0"
  } catch {
    return true
  }
}

const writeFlag = (key: string, on: boolean) => {
  try {
    // eslint-disable-next-line no-restricted-properties -- developer switches (lib/preview.ts)
    if (on) localStorage.removeItem(key)
    else localStorage.setItem(key, "0")
  } catch {}
}

let cachedStudio: StudioData | undefined

function useLiveMetrics() {
  const [m, setM] = useState(() => ({
    nodes: typeof document !== "undefined" ? document.querySelectorAll("*").length : 0,
    dark: typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches,
    fps: 60,
  }))
  useEffect(() => {
    let frames = 0
    let last = performance.now()
    let raf = 0
    const step = (now: number) => {
      frames++
      if (now - last >= 1000) {
        const fps = Math.min(120, Math.round((frames * 1000) / (now - last)))
        frames = 0
        last = now
        setM({
          nodes: document.querySelectorAll("*").length,
          dark: window.matchMedia("(prefers-color-scheme: dark)").matches,
          fps,
        })
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [])
  return m
}

const TOKENS = [
  { name: "background", css: "bg-background", label: "paper" },
  { name: "foreground", css: "bg-foreground", label: "ink" },
  { name: "muted", css: "bg-muted", label: "muted" },
  { name: "border", css: "bg-border", label: "rule" },
  { name: "brand", css: "bg-brand", label: "signal" },
  { name: "destructive", css: "bg-destructive", label: "alert" },
]

export default function UiStudio({ threadId, embedded }: { threadId?: number; embedded?: boolean } = {}) {
  const rootId = useRootRoomId()
  const targetThread = threadId ?? rootId
  const [data, setData] = useState<StudioData | undefined>(cachedStudio)
  const [loading, setLoading] = useState(!cachedStudio)
  const [zoom, setZoom] = useState<SweepShot | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const metrics = useLiveMetrics()

  const [pages, setPages] = useState(() => readFlag("pages"))
  const [latent, setLatent] = useState(() => readFlag("latent"))
  const [dirtyReload, setDirtyReload] = useState(false)
  const [thinking, setThinking] = useView<boolean>("thinking", true)
  const [sampleSwitch, setSampleSwitch] = useState(true)

  const refresh = useCallback(() => {
    setLoading(true)
    const url = threadId ? `/api/ui/studio?thread=${threadId}` : "/api/ui/studio"
    fetch(url)
      .then((r) => (r.ok ? r.json() : undefined))
      .then((d: StudioData | undefined) => {
        if (d) {
          cachedStudio = d
          setData(d)
        }
      })
      .finally(() => setLoading(false))
  }, [threadId])

  useEffect(() => {
    refresh()
  }, [refresh])

  const takeGarment = async (thread: number, id: string) => {
    setBusy(`${thread}:${id}`)
    try {
      await fetch("/api/clothes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thread, take: id }),
      })
      refresh()
    } finally {
      setBusy(null)
    }
  }

  const resetThread = async (thread: number) => {
    setBusy(`reset:${thread}`)
    try {
      await fetch("/api/clothes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thread, clear: true }),
      })
      refresh()
    } finally {
      setBusy(null)
    }
  }

  const demoFloatOn =
    targetThread !== undefined && data?.wardrobe.find((w) => w.id === targetThread)?.garments.some((g) => g.id === "studio-demo")
  const toggleDemoFloat = async () => {
    if (targetThread === undefined) return
    setBusy("demo")
    try {
      const body = demoFloatOn
        ? { thread: targetThread, take: "studio-demo" }
        : {
            thread: targetThread,
            put: {
              id: "studio-demo",
              where: "float",
              title: "Liquid Float",
              summary: "ephemeral · 45s",
              expiresAt: Date.now() + 45_000,
              live: {
                state: "running",
                headline: "Reusable Clothes float primitive (where: float)",
                progress: [3, 4],
                startedAt: Date.now(),
                rows: [
                  { label: "dom/budget", state: "done", frac: Math.max(0.05, Math.min(1, 3000 / Math.max(1, metrics.nodes))), metric: `${metrics.nodes.toLocaleString()} nodes` },
                  { label: "frame/rate", state: "done", frac: Math.min(1, metrics.fps / 60), metric: `${metrics.fps} fps` },
                  { label: "sse/tail", state: "done", frac: 1, metric: "24 turns" },
                  { label: "auto/expire", state: "running", metric: "45s ttl" },
                ],
                foot: "minimize or × anytime",
              },
            },
          }
      await fetch("/api/clothes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
      refresh()
    } finally {
      setBusy(null)
    }
  }

  const togglePages = (v: boolean) => {
    setPages(v)
    writeFlag("pages", v)
    setDirtyReload(true)
  }

  const toggleLatent = (v: boolean) => {
    setLatent(v)
    writeFlag("latent", v)
    setDirtyReload(true)
  }

  const dressedCount = data?.wardrobe.length ?? 0
  const garmentCount = data?.wardrobe.reduce((n, w) => n + w.garments.length, 0) ?? 0

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain bg-background text-foreground" data-ui-studio>
      {/* Top live telemetry hairline strip */}
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-b border-border/70 bg-background/90 px-4 py-2 font-mono text-[11px] tabular-nums backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 font-sans text-xs font-medium tracking-tight text-foreground">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            {embedded ? "Design Kit" : "UI Studio"}
          </span>
          <span className={cn(metrics.nodes < 4500 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-500")}>
            {metrics.nodes.toLocaleString()} DOM
          </span>
          <span>{metrics.fps} fps</span>
          <span>{metrics.dark ? "dark" : "light"}</span>
          {data?.deploy && <span>live {data.deploy.hash.slice(0, 7)}</span>}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => openModal({ kind: "teach", topic: "log" })}
            className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-0.5 font-sans text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Layers className="size-3" /> How Log works
          </button>
          <button
            type="button"
            onClick={() => openModal({ kind: "teach", topic: "explorer" })}
            className="inline-flex items-center gap-1 rounded-md border border-border/70 px-2 py-0.5 font-sans text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Compass className="size-3" /> Explorer
          </button>
          <button
            type="button"
            onClick={refresh}
            aria-label="Refresh studio"
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <RefreshCw className={cn("size-3", loading && "animate-spin")} />
          </button>
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-4xl flex-col gap-7 px-4 py-5 sm:px-6">
        {/* Section 1: Surface Contact Sheet (Visual First) */}
        {data?.sweep && data.sweep.shots.length > 0 && (
          <section className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="whitespace-nowrap text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
                Surface Contact Sheet
              </h2>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                {data.sweep.date} · {data.sweep.shots.length} views
              </span>
            </div>
            <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6">
              {data.sweep.shots.map((s) => (
                <div key={s.name} className="group flex w-[112px] shrink-0 flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={() => setZoom(s)}
                    className="relative aspect-[390/844] w-full overflow-hidden rounded-lg border border-border/70 bg-muted/40 transition-all hover:border-foreground/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <img
                      src={s.url}
                      alt={s.label}
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  </button>
                  <div className="flex items-center justify-between gap-1 px-0.5">
                    <span className="truncate text-[11px] font-medium text-foreground/90">{s.label}</span>
                    {s.name !== "contact" && (
                      <button
                        type="button"
                        onClick={() => openHash(s.hash)}
                        title={`Open ${s.label}`}
                        className="rounded p-0.5 text-muted-foreground opacity-70 transition-opacity hover:bg-muted hover:text-foreground group-hover:opacity-100"
                      >
                        <ArrowUpRight className="size-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Section 2: Thread Wardrobe (Live Liquid UI Control) */}
        <section className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <h2 className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
                Thread Wardrobe
              </h2>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {dressedCount} dressed · {garmentCount} garments
              </span>
            </div>
            <button
              type="button"
              disabled={busy === "demo" || targetThread === undefined}
              onClick={toggleDemoFloat}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                demoFloatOn
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "border-border/80 text-muted-foreground hover:border-foreground/30 hover:text-foreground",
              )}
            >
              {demoFloatOn ? "Dismiss test float" : "Test float"}
            </button>
          </div>

          <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-card/40">
            {data?.wardrobe.map((w) => (
              <div key={w.id} className="flex flex-col gap-2 px-3.5 py-2.5">
                <div className="flex items-center gap-2.5">
                  {/* Identity */}
                  <button
                    type="button"
                    onClick={() => (w.isMain ? closeAll() : openArtifact(w.id))}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-foreground transition-colors hover:text-brand"
                  >
                    {w.isRoom && <Folder className="size-3 shrink-0 text-muted-foreground" />}
                    <span className="truncate">{w.title}</span>
                    <ExternalLink className="size-2.5 shrink-0 text-muted-foreground/60" />
                  </button>

                  {/* Palette swatches + font/split */}
                  <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                    {w.theme && (w.theme.background || w.theme.foreground || w.theme.accent) ? (
                      <span className="inline-flex items-center gap-0.5 rounded border border-border/70 bg-background px-1 py-0.5" title={JSON.stringify(w.theme)}>
                        {w.theme.background && <span className="size-2.5 rounded-[2px] border border-black/15" style={{ background: w.theme.background }} />}
                        {w.theme.foreground && <span className="size-2.5 rounded-[2px] border border-black/15" style={{ background: w.theme.foreground }} />}
                        {w.theme.accent && <span className="size-2.5 rounded-[2px] border border-black/15" style={{ background: w.theme.accent }} />}
                      </span>
                    ) : (
                      <span className="text-muted-foreground/60">adaptive</span>
                    )}
                    {w.theme?.font && <span>{w.theme.font}</span>}
                    {w.layout?.split && <span>{Math.round(w.layout.split * 100)}/{Math.round((1 - w.layout.split) * 100)}</span>}
                  </div>

                  {/* Reset thread */}
                  {w.id !== threadId ? (
                    <button
                      type="button"
                      disabled={busy === `reset:${w.id}`}
                      onClick={() => resetThread(w.id)}
                      title={`Reset ${w.title} to plain`}
                      className="shrink-0 rounded p-1 text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <RotateCcw className="size-3" />
                    </button>
                  ) : (
                    <span className="w-5 shrink-0" aria-hidden />
                  )}
                </div>

                {/* Active garments */}
                {w.garments.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {w.garments.map((g) => (
                      <span
                        key={g.id}
                        className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/70 bg-background/80 py-0.5 pr-1 pl-2 font-mono text-[10px] text-foreground/90"
                      >
                        {g.state === "running" && <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />}
                        <span className="shrink-0 text-muted-foreground">{g.where}:</span>
                        <span className="truncate">{g.title}</span>
                        <button
                          type="button"
                          disabled={busy === `${w.id}:${g.id}`}
                          onClick={() => takeGarment(w.id, g.id)}
                          aria-label={`Remove ${g.title}`}
                          className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <X className="size-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {!data?.wardrobe.length && (
              <div className="px-3.5 py-4 text-xs text-muted-foreground">{loading ? "Loading wardrobe…" : "No dressed threads."}</div>
            )}
          </div>
        </section>

        {/* Section 3: Runtime Switches + Solid Core side by side on wide screens */}
        <div className="grid gap-6 md:grid-cols-2">
          {/* Runtime Switches */}
          <section className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
                Runtime Switches
              </h2>
              {dirtyReload && (
                <button
                  type="button"
                  onClick={() => location.reload()}
                  className="rounded-full bg-foreground px-2.5 py-0.5 text-[11px] font-medium text-background transition-opacity hover:opacity-90"
                >
                  Reload to apply
                </button>
              )}
            </div>
            <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-card/40">
              <label className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-foreground">Desktop pages</span>
                  <span className="block text-[11px] text-muted-foreground">Open organs beside the rail instead of dialogs</span>
                </span>
                <Switch checked={pages} onCheckedChange={togglePages} />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-foreground">Fold latent notes</span>
                  <span className="block text-[11px] text-muted-foreground">Collapse quiet rounds and mail into one hairline</span>
                </span>
                <Switch checked={latent} onCheckedChange={toggleLatent} />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5">
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-foreground">Thinking trace</span>
                  <span className="block text-[11px] text-muted-foreground">Show live thoughts and tool spine inline</span>
                </span>
                <Switch checked={thinking !== false} onCheckedChange={(v) => setThinking(v)} />
              </label>
            </div>
          </section>

          {/* Solid Core Specimen */}
          <section className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
                Solid Core · Tokens
              </h2>
              <span className="font-mono text-[11px] text-muted-foreground">liquid on solid</span>
            </div>
            <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card/40 p-3.5">
              <div className="grid grid-cols-6 gap-2">
                {TOKENS.map((t) => (
                  <div key={t.name} className="flex flex-col gap-1">
                    <div className={cn("h-7 w-full rounded-md border border-border/80", t.css)} />
                    <span className="truncate font-mono text-[10px] text-muted-foreground">{t.label}</span>
                  </div>
                ))}
              </div>
              <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
                <div className="flex items-baseline justify-between">
                  <span className="text-sm font-medium text-foreground">Interface type</span>
                  <span className="font-mono text-[10px] text-muted-foreground">14px · sans</span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-muted-foreground">Secondary meta &amp; annotations</span>
                  <span className="font-mono text-[10px] text-muted-foreground">12px · muted</span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="font-mono text-[11px] tabular-nums text-foreground">0123456789 · $4.20 · 60 fps</span>
                  <span className="font-mono text-[10px] text-muted-foreground">11px · tabular</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5">
                <Button size="xs" className="bg-brand text-white hover:bg-brand/90">Primary</Button>
                <Button size="xs" variant="outline">Outline</Button>
                <Button size="xs" variant="ghost">Ghost</Button>
                <Badge variant="outline" className="font-normal">Badge</Badge>
                <Badge variant="outline" className="border-amber-500/50 font-normal text-amber-700 dark:text-amber-400">Needs you</Badge>
                <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Switch checked={sampleSwitch} onCheckedChange={setSampleSwitch} aria-label="Sample switch" />
                </span>
              </div>
            </div>
          </section>
        </div>

        {/* Section 4: Active UI Fronts */}
        {data?.todos && data.todos.length > 0 && (
          <section className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
                Open UI Fronts
              </h2>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{data.todos.length} active</span>
            </div>
            <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-card/40">
              {data.todos.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => openModal({ kind: "todo", id: t.id })}
                  className="flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-brand">{t.id}</span>
                      <span className="truncate text-xs font-medium text-foreground">{t.text.split(":")[0]}</span>
                    </div>
                    {(t.next || t.outcome) && (
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">{t.next ?? t.outcome}</p>
                    )}
                  </div>
                  <ArrowUpRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" />
                </button>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Lightbox for inspecting any sweep screenshot */}
      {zoom && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setZoom(null)}
        >
          <div
            className="flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b px-3.5 py-2 text-xs">
              <span className="font-medium text-foreground">{zoom.label}</span>
              <div className="flex items-center gap-1.5">
                {zoom.name !== "contact" && (
                  <button
                    type="button"
                    onClick={() => {
                      const h = zoom.hash
                      setZoom(null)
                      openHash(h)
                    }}
                    className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    Open live <ArrowUpRight className="size-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setZoom(null)}
                  aria-label="Close preview"
                  className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto bg-muted/30 p-3">
              <img src={zoom.url} alt={zoom.label} className="mx-auto max-h-[76dvh] w-auto rounded-lg border border-border/60 shadow-sm" />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
