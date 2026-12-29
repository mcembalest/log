// The tailor: any thread can look different, threads decoupled from the UIs they wear. A thread's look is a document in its conversation (clothes.ts, log.clothes); this
// renders whatever it says, and today's look when it says nothing. A view asks useWear(thread) once, then places:
//   <Dress>      the thread's root: theme and css, scoped to it, and the full-screen garments
//   <Region>     the top or bottom garments, where the view puts them
//   <ChatArea>   wraps the chat's scroller: side column, behind layer, and instead (in place of the chat)
// The user can take any garment off (×), fold one, flip an "instead" back to the chat, or see the thread plain (Plain).
import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react"
import { Check, ChevronDown, ChevronRight, ChevronUp, LoaderCircle, Maximize2, MessageSquare, Minus, Shirt, X } from "lucide-react"
import Markdown from "react-markdown"
import { viewerMarkdown } from "@/components/Prose"
import { openArtifact, useArtifactCatalog, useRootRoomId } from "@/components/ArtifactCard"
import type { Todo } from "@/components/TodoModal"
import { embedFetch } from "@/lib/embed"
import { parseArtifactScheme, stripMarkdownFrontmatter } from "@/lib/artifact-scheme"
import { useLogLayout } from "@/lib/use-log-layout"
import { syncFrameVisual, useVisualIdentity } from "@/lib/visual"
import { useView } from "@/lib/view"
import { MEDIA_OBSERVER_SCRIPT } from "@/lib/media-use"
import { cn } from "@/lib/utils"

const WorkerCel = lazy(() => import("@/components/Sheet").then((m) => ({ default: m.WorkerCel })))
const UiStudio = lazy(() => import("@/components/UiStudio"))

export type Where = "top" | "bottom" | "side" | "behind" | "instead" | "full" | "room" | "stage" | "float"
export type LiveState = "running" | "done" | "pending" | "error"
export type LiveRow = { label: string; state?: LiveState; detail?: string; metric?: string; frac?: number }
export type LiveCard = { state: LiveState; headline?: string; progress?: [number, number]; startedAt?: number; rows?: LiveRow[]; foot?: string }
export type Garment = { id: string; where: Where; title?: string; summary?: string; expiresAt?: number; height?: number; folded?: boolean; bare?: boolean } & (
  | { artifact: number }
  | { cel: string }
  | { view: string }
  | { url: string }
  | { html: string }
  | { svg: string }
  | { markdown: string }
  | { live: LiveCard }
)
export type Outfit = {
  garments: Garment[]
  theme?: { accent?: string; background?: string; foreground?: string; font?: string; radius?: string }
  css?: string
  layout?: { split?: number; side?: "left" | "right"; stack?: boolean }
}

// ---- The store: per thread, fetched once, then kept by artifact:clothes events ----
const byThread = new Map<number, Outfit>()
const inflight = new Map<number, Promise<void>>()
const subs = new Set<() => void>()
export function clothesEvent(ev: { thread: number; clothes: Outfit }) {
  byThread.set(ev.thread, ev.clothes)
  subs.forEach((f) => f())
}
const load = (thread: number) => {
  if (byThread.has(thread)) return Promise.resolve()
  let p = inflight.get(thread)
  if (!p) {
    p = fetch(`/api/clothes?thread=${thread}`)
      .then((r) => (r.ok && r.headers.get("content-type")?.includes("json") ? r.json() : { garments: [] }))
      .then((c: Outfit) => clothesEvent({ thread, clothes: c }), () => {})
      .finally(() => inflight.delete(thread))
    inflight.set(thread, p)
  }
  return p
}
const takeOff = (thread: number, id: string) =>
  fetch("/api/clothes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ thread, take: id }) }).catch(() => {})

// The main chat's thread is the outermost room.
export function useRootId() {
  return useRootRoomId()
}

type Wear = { thread?: number; outfit?: Outfit; plain: boolean; setPlain: (v: boolean) => void; todos?: Todo[]; dressed: boolean }
const WearCtx = createContext<Wear>({ plain: false, setPlain: () => {}, dressed: false })
export function useWear(thread: number | undefined, todos?: Todo[]): Wear {
  useEffect(() => void (thread && load(thread)), [thread])
  const outfit = useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => (thread ? byThread.get(thread) : undefined),
  )
  const [plain, setPlain] = useView<boolean>(`clothes.${thread ?? 0}.plain`, false)
  const dressed = !!outfit && (outfit.garments.length > 0 || !!outfit.theme || !!outfit.css)
  return useMemo(() => ({ thread, outfit, plain, setPlain, todos, dressed }), [thread, outfit, plain, setPlain, todos, dressed])
}
const worn = (w: Wear, where: Where) => (w.plain || !w.outfit ? [] : w.outfit.garments.filter((g) => g.where === where))

// The thread's root: its theme and css, scoped to [data-dress=ID], and what it wears over everything.
export function Dress({ wear, className, attrs, children }: { wear: Wear; className?: string; attrs?: Record<string, string>; children: ReactNode }) {
  const t = wear.plain ? undefined : wear.outfit?.theme
  const style = useMemo(() => {
    const s: Record<string, string> = {}
    // A background or ink repaints every surface from the pair (cards, bubbles, tabs, muted text, borders), so a
    // light theme reads in the user's dark mode and a dark one in light; the missing half is black or white by contrast.
    const ink = paper(t)
    if (ink) {
      const { bg, fg, dark } = ink
      const mix = (p: number) => `color-mix(in oklab, ${fg} ${p}%, ${bg})`
      Object.assign(s, {
        colorScheme: dark ? "dark" : "light",
        "--background": bg, "--card": bg, "--popover": bg, "--sidebar": bg,
        "--foreground": fg, "--card-foreground": fg, "--popover-foreground": fg, "--secondary-foreground": fg, "--accent-foreground": fg,
        "--muted": mix(7), "--secondary": mix(7), "--accent": mix(9),
        "--muted-foreground": mix(62), "--border": mix(14), "--input": mix(18), "--ring": mix(40),
        "--primary": fg, "--primary-foreground": bg, "--color-brand-text": fg,
      })
    }
    if (t?.accent) (s["--brand"] = t.accent), (s["--primary"] = t.accent), (s["--color-brand"] = t.accent), (s["--color-brand-text"] = t.accent), (s["--primary-foreground"] = "#fff")
    if (t?.radius) s["--radius"] = t.radius
    if (t?.font) s.fontFamily = t.font === "serif" ? "ui-serif, Georgia, serif" : t.font === "mono" ? "ui-monospace, monospace" : t.font === "sans" ? "var(--font-sans)" : t.font
    return s as CSSProperties
  }, [t])
  // the same paint for the window around the thread (its header, the artifact beside it), so there's no seam
  const frame = useMemo(() => {
    const v = Object.entries(style as Record<string, string>).filter(([k]) => k.startsWith("--"))
    const font = (style as Record<string, string>).fontFamily
    if (!v.some(([k]) => k === "--background")) return font ? `font-family: ${font};` : ""
    const scheme = (style as Record<string, string>).colorScheme
    return v.map(([k, x]) => `${k}: ${x};`).join(" ") + ` background: var(--background); color: var(--foreground);${scheme ? ` color-scheme: ${scheme};` : ""}${font ? ` font-family: ${font};` : ""}`
  }, [style])
  const css = !wear.plain && wear.outfit?.css
  const full = worn(wear, "full")
  const floats = worn(wear, "float")
  return (
    <WearCtx.Provider value={wear}>
      <div className={cn("relative", (t?.background || t?.foreground) && "bg-background text-foreground", className)} style={style} data-dress={wear.thread} {...attrs}>
        {frame && <style>{`[data-modal]:has([data-dress="${wear.thread}"]) { ${frame} }`}</style>}
        {/* the thread's css reaches its whole window: header, artifact and thread */}
        {css && <style>{`[data-modal]:has([data-dress="${wear.thread}"]), [data-dress="${wear.thread}"]:not([data-modal] *) { ${css} }`}</style>}
        {children}
        {floats.length > 0 && <FloatStack thread={wear.thread!} garments={floats} />}
        {full.length > 0 && <Full thread={wear.thread!} garments={full} />}
      </div>
    </WearCtx.Provider>
  )
}

const fmtSec = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`)

function StatusDot({ state }: { state?: LiveState }) {
  if (state === "running") {
    return (
      <span className="relative inline-flex size-2 shrink-0" aria-label="running">
        <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-500/60 motion-safe:animate-ping" />
        <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
      </span>
    )
  }
  if (state === "done") return <Check className="size-3 shrink-0 text-emerald-500" aria-label="done" />
  if (state === "error") return <span className="inline-flex size-2 shrink-0 rounded-full bg-destructive" aria-label="error" />
  return <span className="inline-flex size-2 shrink-0 rounded-full bg-muted-foreground/50" aria-label="idle" />
}

// Floating, minimizable corner popups (where: "float"), scoped to this thread's view. Ephemeral garments expire
// automatically once expiresAt passes.
function FloatStack({ thread, garments }: { thread: number; garments: Garment[] }) {
  const [now, setNow] = useState(() => Date.now())
  const tick = garments.some((g) => ("live" in g && g.live.state === "running" && g.live.startedAt) || typeof g.expiresAt === "number")
  useEffect(() => {
    if (!tick) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [tick])
  const active = garments.filter((g) => !(typeof g.expiresAt === "number" && g.expiresAt <= now))
  if (!active.length) return null
  return (
    <div
      className="pointer-events-none absolute right-3 bottom-28 z-30 flex flex-col items-end gap-2 sm:right-5 sm:bottom-24"
      data-region-where="float"
    >
      {active.map((g) => (
        <FloatItem key={g.id} thread={thread} g={g} now={now} />
      ))}
    </div>
  )
}

function FloatItem({ thread, g, now }: { thread: number; g: Garment; now: number }) {
  const [open, setOpen] = useView<boolean>(`clothes.${thread}.${g.id}.open`, !g.folded)
  const title = g.title ?? g.id
  const live = "live" in g ? g.live : undefined
  const elapsed = live?.startedAt && live.state === "running" ? fmtSec(Math.max(0, Math.floor((now - live.startedAt) / 1000))) : undefined
  const pct = live?.progress && live.progress[1] > 0 ? Math.max(0, Math.min(100, (live.progress[0] / live.progress[1]) * 100)) : undefined

  if (!open) {
    return (
      <div
        data-garment={g.id}
        data-float-mini=""
        className="pointer-events-auto inline-flex max-w-[min(calc(100vw-1.5rem),22rem)] items-center gap-1 rounded-full border border-border/80 bg-background/95 py-1 pr-1.5 pl-3 text-xs shadow-lg shadow-black/10 backdrop-blur-md transition-colors hover:border-foreground/25 dark:shadow-black/45"
      >
        <button type="button" onClick={() => setOpen(true)} className="flex min-w-0 items-center gap-2 text-left" aria-expanded={false} title={`Expand ${title}`}>
          <StatusDot state={live?.state} />
          <span className="truncate font-medium text-foreground">{title}</span>
          {g.summary && <span className="truncate font-mono text-[11px] tabular-nums text-muted-foreground">{g.summary}</span>}
          {elapsed && <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/80">{elapsed}</span>}
          <ChevronUp className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
        <button type="button" onClick={() => takeOff(thread, g.id)} aria-label="Dismiss" className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
          <X className="size-3" />
        </button>
      </div>
    )
  }

  return (
    <section
      data-garment={g.id}
      data-float-open=""
      className="pointer-events-auto w-[min(calc(100vw-1.5rem),24rem)] overflow-hidden rounded-xl border border-border/80 bg-background/95 shadow-xl shadow-black/12 backdrop-blur-md dark:shadow-black/50"
    >
      <div className="flex items-center gap-2 px-3 py-2 text-xs">
        <button type="button" onClick={() => setOpen(false)} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={true} title={`Minimize ${title}`}>
          <StatusDot state={live?.state} />
          <span className="truncate font-medium text-foreground">{title}</span>
          {g.summary && <span className="truncate font-mono text-[11px] tabular-nums text-muted-foreground">{g.summary}</span>}
        </button>
        {elapsed && <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">{elapsed}</span>}
        <button type="button" onClick={() => setOpen(false)} aria-label="Minimize" title="Minimize" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
          <Minus className="size-3.5" />
        </button>
        <button type="button" onClick={() => takeOff(thread, g.id)} aria-label="Dismiss" title="Dismiss" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
          <X className="size-3.5" />
        </button>
      </div>
      {pct !== undefined ? (
        <div className="h-[2px] w-full bg-muted">
          <div className={cn("h-full transition-[width] duration-500 ease-out", live?.state === "error" ? "bg-destructive" : "bg-emerald-500")} style={{ width: `${pct}%` }} />
        </div>
      ) : (
        <div className="border-t border-border/60" />
      )}
      <div className="max-h-[44dvh] overflow-y-auto overscroll-contain">
        <Body thread={thread} g={g} now={now} />
      </div>
    </section>
  )
}

function LiveBody({ live, expiresAt, now }: { live: LiveCard; expiresAt?: number; now?: number }) {
  const left = expiresAt && now ? Math.max(0, Math.ceil((expiresAt - now) / 1000)) : undefined
  return (
    <div className="flex flex-col text-xs">
      {live.headline && <div className="px-3 pt-2 pb-1 text-[11px] text-muted-foreground">{live.headline}</div>}
      {live.rows && live.rows.length > 0 && (
        <div className="flex flex-col divide-y divide-border/40 px-3 py-1">
          {live.rows.map((r, i) => (
            <div key={`${r.label}-${i}`} className="flex items-center gap-2 py-1.5">
              <span className="flex size-3.5 shrink-0 items-center justify-center">
                {r.state === "running" ? (
                  <LoaderCircle className="size-3 text-emerald-500 motion-safe:animate-spin" />
                ) : r.state === "done" ? (
                  <Check className="size-3 text-emerald-500" />
                ) : r.state === "error" ? (
                  <span className="size-1.5 rounded-full bg-destructive" />
                ) : (
                  <span className="size-1.5 rounded-full bg-muted-foreground/35" />
                )}
              </span>
              <span className={cn("min-w-0 flex-1 truncate font-mono text-[11px]", r.state === "pending" ? "text-muted-foreground/65" : "text-foreground")}>
                {r.label}
                {r.detail && <span className="ml-1.5 font-sans text-[11px] text-muted-foreground">{r.detail}</span>}
              </span>
              {r.frac !== undefined && (
                <span className="hidden h-1 w-10 shrink-0 overflow-hidden rounded-full bg-muted sm:inline-block" aria-hidden>
                  <span className="block h-full rounded-full bg-foreground/65 transition-[width] duration-300" style={{ width: `${Math.round(r.frac * 100)}%` }} />
                </span>
              )}
              {r.metric && <span className={cn("shrink-0 font-mono text-[11px] tabular-nums", r.state === "running" ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}>{r.metric}</span>}
            </div>
          ))}
        </div>
      )}
      {(live.foot || left !== undefined || live.progress) && (
        <div className="flex items-center justify-between gap-2 border-t border-border/50 bg-muted/25 px-3 py-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">
          <span className="truncate">{live.foot ?? ""}</span>
          <span className="shrink-0">{left !== undefined ? `closes in ${fmtSec(left)}` : live.progress ? `${live.progress[0]}/${live.progress[1]}` : ""}</span>
        </div>
      )}
    </div>
  )
}

function Full({ thread, garments }: { thread: number; garments: Garment[] }) {
  const g = garments[garments.length - 1]
  const [closed, setClosed] = useView<string>(`clothes.${thread}.full`, "")
  if (closed === g.id) return null
  return (
    <div className="absolute inset-0 z-40 flex flex-col bg-background" data-garment={g.id}>
      <button className="absolute top-2 right-2 z-10 rounded-full border bg-background/80 p-1.5 text-muted-foreground backdrop-blur hover:text-foreground" aria-label="Close" onClick={() => setClosed(g.id)}>
        <X className="size-4" />
      </button>
      <div className="min-h-0 flex-1 overflow-auto">
        <Body thread={thread} g={g} fill />
      </div>
    </div>
  )
}

// The top or bottom garments, stacked; plus, on top, the Plain switch when the thread wears anything.
export function Region({ where, className, room }: { where: "top" | "bottom"; className?: string; room?: boolean }) {
  const w = useContext(WearCtx)
  // a thread that isn't a room has no room panel: what it wears there sits on top
  const list = where === "top" && !room ? [...worn(w, "top"), ...worn(w, "room")] : worn(w, where)
  if (!w.thread || !list.length) return null
  return (
    <div className={cn("flex shrink-0 flex-col gap-2 overflow-y-auto overscroll-contain px-3 py-2", where === "top" && "max-h-[45dvh]", where === "bottom" && "max-h-[35dvh] px-0", className)} data-region-where={where}>
      {list.map((g) => (g.bare ? <Body key={g.id} thread={w.thread!} g={g} /> : <Piece key={g.id} thread={w.thread!} g={g} />))}
    </div>
  )
}

// A room's own panel, the stage for canvases, visualizations and tui apps: what the room's thread wears there, above
// the grid, sized to the panel. A garment with no height shares the panel's height with the others; one with a height
// keeps it.
export function RoomWear({ thread, children }: { thread: number; children: ReactNode }) {
  const w = useWear(thread)
  const list = worn(w, "room")
  if (!list.length) return <>{children}</>
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-room-wear>
      {/* the stage takes room only while something on it is open; folded garments are just their title lines */}
      <div className="flex min-h-0 flex-none flex-col gap-2 overflow-y-auto overscroll-contain p-2 has-[[aria-expanded=true]]:flex-[3]">
        {list.map((g) => (
          <div key={g.id} className={cn("flex flex-col", g.height || g.bare ? "shrink-0" : "has-[[aria-expanded=true]]:min-h-[200px] has-[[aria-expanded=true]]:flex-1")} data-garment={g.id}>
            {g.bare ? <Body thread={thread} g={g} fill={!g.height} /> : <Piece thread={thread} g={g} fill={!g.height} />}
          </div>
        ))}
      </div>
      <div className="flex min-h-[140px] min-w-0 flex-1 flex-col border-t">{children}</div>
    </div>
  )
}

// A thread's stage garment (where: "stage"): sits as the default interactive stage beside the thread (with a one-tap
// switch back to the artifact's memo/source).
export function useStage(thread: number | undefined): Garment | undefined {
  const w = useWear(thread)
  return worn(w, "stage")[0]
}
export function StageBody({ thread, garment }: { thread: number; garment: Garment }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-garment={garment.id} data-region-where="stage">
      <Body thread={thread} g={garment} fill />
    </div>
  )
}
export function StagePane({ thread, garment, memoLabel = "Memo", children }: { thread: number; garment: Garment; memoLabel?: string; children: ReactNode }) {
  const [view, setView] = useView<"stage" | "memo">(`clothes.${thread}.stage`, "stage")
  const stageLabel = garment.title ?? "Studio"
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b bg-background px-3 py-1.5">
        <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setView("stage")}
            className={cn("rounded-md px-2.5 py-1 font-medium transition-colors", view === "stage" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}
          >
            {stageLabel}
          </button>
          <button
            type="button"
            onClick={() => setView("memo")}
            className={cn("rounded-md px-2.5 py-1 font-medium transition-colors", view === "memo" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}
          >
            {memoLabel}
          </button>
        </div>
      </div>
      {view === "stage" ? <StageBody thread={thread} garment={garment} /> : children}
    </div>
  )
}

// The Plain switch: the thread as it looks undressed, for when its clothes get in the way.
export function PlainToggle() {
  const w = useContext(WearCtx)
  if (!w.dressed) return null
  return (
    <button
      onClick={() => w.setPlain(!w.plain)}
      className={cn("mr-2 inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-sm text-muted-foreground hover:text-foreground", w.plain && "bg-muted")}
      title={w.plain ? "Show this thread's clothes" : "See this thread plain"}
      aria-pressed={w.plain}
    >
      <Shirt className="size-4" /> Plain
    </button>
  )
}

// The chat's scroller, with what goes beside, behind and in place of it.
export function ChatArea({ children }: { children: ReactNode }) {
  const w = useContext(WearCtx)
  const side = worn(w, "side")
  const behind = worn(w, "behind")
  const instead = worn(w, "instead")
  const [chat, setChat] = useState(false)
  if (!w.thread || (!side.length && !behind.length && !instead.length)) return <>{children}</>
  const showInstead = instead.length > 0 && !chat
  return (
    <div className="@container relative flex min-h-0 flex-1 flex-col">
      <div className="relative flex min-h-0 flex-1 flex-col @2xl:flex-row">
      {side.length > 0 && (
        <aside className="flex max-h-[40dvh] shrink-0 flex-col gap-2 overflow-y-auto border-b px-3 py-2 @2xl:order-2 @2xl:max-h-none @2xl:w-[min(40%,28rem)] @2xl:border-b-0 @2xl:border-l" data-region-where="side">
          {side.map((g) => (g.bare ? <Body key={g.id} thread={w.thread!} g={g} /> : <Piece key={g.id} thread={w.thread!} g={g} />))}
        </aside>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {behind.length > 0 && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden opacity-40" aria-hidden data-region-where="behind">
            {behind.map((g) => (
              <div key={g.id} className="absolute inset-0">
                <Body thread={w.thread!} g={g} fill />
              </div>
            ))}
          </div>
        )}
        {instead.length > 0 && (
          <button onClick={() => setChat(!chat)} className="absolute top-2 right-3 z-10 inline-flex items-center gap-1 rounded-full border bg-background/85 px-2.5 py-1 text-meta text-muted-foreground backdrop-blur hover:text-foreground">
            {chat ? <Shirt className="size-3.5" /> : <MessageSquare className="size-3.5" />} {chat ? instead[0].title ?? "Back" : "Chat"}
          </button>
        )}
        {showInstead ? (
          <div className="min-h-0 flex-1 overflow-auto" data-region-where="instead">
            <Body thread={w.thread} g={instead[0]} fill />
          </div>
        ) : (
          <div className={cn("relative flex min-h-0 flex-1 flex-col", behind.length > 0 && "[&_main]:bg-transparent")}>{children}</div>
        )}
      </div>
      </div>
    </div>
  )
}

// A url garment's page over the whole screen: its frame goes full screen where the browser allows it (desktop), else
// (iPhone Safari has no element full screen) the page opens in its own tab.
const fullScreen = (from: HTMLElement, url: string) => {
  const frame = from.closest("section")?.querySelector("iframe")
  if (frame && document.fullscreenEnabled && frame.requestFullscreen) void frame.requestFullscreen().catch(() => window.open(url, "_blank"))
  else window.open(url, "_blank")
}

// A garment with chrome: a title line that folds, Open (artifacts), full screen (pages), and ×.
function Piece({ thread, g, fill }: { thread: number; g: Garment; fill?: boolean }) {
  const { list } = useArtifactCatalog()
  const item = "artifact" in g ? list.find((i) => i.id === g.artifact) : undefined
  const [open, setOpen] = useView<boolean>(`clothes.${thread}.${g.id}.open`, !g.folded)
  const title = g.title ?? item?.title ?? ("cel" in g ? `cel(${g.cel})` : "view" in g ? g.view : "artifact" in g ? `artifact ${g.artifact}` : g.id)
  return (
    <section className={cn("overflow-hidden rounded-lg border bg-background", fill && open ? "flex min-h-0 flex-1 flex-col" : "shrink-0")} data-garment={g.id}>
      <div className="flex items-center gap-1 px-2 py-1 text-meta">
        <button className="flex min-w-0 flex-1 items-center gap-1 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate font-medium">{title}</span>
        </button>
        {"artifact" in g && (
          <button className="p-1 text-muted-foreground hover:text-foreground" aria-label="Open" onClick={() => openArtifact(g.artifact)}>
            <Maximize2 className="size-3.5" />
          </button>
        )}
        {"url" in g && (
          <button className="p-1 text-muted-foreground hover:text-foreground" aria-label="Full screen" onClick={(e) => fullScreen(e.currentTarget, g.url)}>
            <Maximize2 className="size-3.5" />
          </button>
        )}
        <button className="p-1 text-muted-foreground hover:text-foreground" aria-label="Take off" onClick={() => takeOff(thread, g.id)}>
          <X className="size-3.5" />
        </button>
      </div>
      {open && (
        <div className={cn("border-t", fill && "min-h-0 flex-1")}>
          <Body thread={thread} g={g} fill={fill} />
        </div>
      )}
    </section>
  )
}

// What a garment holds. fill: it takes the whole box it is given (behind, instead, full).
function Body({ thread, g, fill, now }: { thread: number; g: Garment; fill?: boolean; now?: number }) {
  const { list } = useArtifactCatalog()
  const h = fill ? "100%" : g.height
  return (
    <Suspense fallback={<div className="px-3 py-2 text-meta text-muted-foreground">Loading…</div>}>
      {"artifact" in g ? (
        (() => {
          const item = list.find((i) => i.id === g.artifact)
          return item ? <ArtifactBody id={g.artifact} version={item.version} type={item.type} height={h} bridgeMesh={g.id === "mesh-intranet"} /> : <div className="px-3 py-2 text-meta text-muted-foreground">Not on the list.</div>
        })()
      ) : "cel" in g ? (
        <div className="[&>div]:rounded-none [&>div]:border-0">
          <WorkerCel worker="" block={g.cel} height={typeof h === "number" ? h : undefined} />
        </div>
      ) : "view" in g ? (
        g.view === "ui-studio" ? (
          <UiStudio threadId={thread} />
        ) : null
      ) : "url" in g ? (
        <iframe title={g.title ?? g.id} src={g.url} allow="fullscreen" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" className="block w-full border-0 bg-background" style={{ height: h ?? 480 }} />
      ) : "html" in g ? (
        <HtmlFrame title={g.title ?? g.id} html={g.html} height={h} thread={thread} garmentId={g.id} />
      ) : "svg" in g ? (
        <iframe title={g.title ?? g.id} sandbox="" srcDoc={`<!doctype html><style>html,body{margin:0;height:100%}svg{width:100%;height:100%}</style>${g.svg}`} className="block w-full border-0 bg-transparent" style={{ height: h ?? 200 }} />
      ) : "markdown" in g ? (
        <MarkdownBody source={g.markdown} height={typeof h === "number" ? h : undefined} />
      ) : "live" in g ? (
        <LiveBody live={g.live} expiresAt={g.expiresAt} now={now} />
      ) : null}
    </Suspense>
  )
}

function ArtifactBody({ id, version, type, height, bridgeMesh }: { id: number; version: number; type: string; height?: number | string; bridgeMesh?: boolean }) {
  const framed = type === "html" || type === "react" || type === "svg"
  const [v, setV] = useState<string | null>()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const snapRef = useRef<unknown>(null)
  const visual = useVisualIdentity()
  const layout = useLogLayout()
  const [meshActive, setMeshActive] = useState(!!bridgeMesh)
  useEffect(() => {
    setMeshActive(!!bridgeMesh)
  }, [bridgeMesh, id, version])
  useEffect(() => {
    let live = true
    const got = framed
      ? embedFetch(`/api/artifacts/${id}/frame?version=${version}`).then((r) => (r.ok && r.status !== 204 ? r.text().then((t) => t.split("__ARTIFACT_ORIGIN__").join(location.origin)) : null))
      : fetch(`/api/artifacts/${id}?version=${version}`).then((r) => (r.ok ? r.json().then((d) => d.source as string) : null))
    got.then((x) => live && setV(x), () => live && setV(null))
    return () => void (live = false)
  }, [id, version, framed])
  useEffect(() => {
    if (!framed || !v) return
    const push = () => {
      const dark = document.documentElement.classList.contains("dark")
      syncFrameVisual(frameRef.current, visual, dark, layout)
    }
    push()
    const obs = new MutationObserver(push)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    const el = frameRef.current
    el?.addEventListener("load", push)
    return () => {
      obs.disconnect()
      el?.removeEventListener("load", push)
    }
  }, [framed, v, visual, layout])
  // Read-only Mesh SSE -> postMessage bridge (sandbox="allow-scripts" & connect-src 'none' remain intact).
  useEffect(() => {
    if (!framed || !v) return
    const onMsg = (e: MessageEvent) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow) return
      const d = e.data
      if (!d || typeof d !== "object") return
      if (d.type === "mesh:ready") setMeshActive(true)
      else if (d.type === "mesh:open" && meshActive && typeof d.id === "number" && Number.isInteger(d.id) && d.id > 0) openArtifact(d.id)
    }
    window.addEventListener("message", onMsg)
    return () => window.removeEventListener("message", onMsg)
  }, [framed, v, meshActive])
  useEffect(() => {
    if (!framed || !v || !meshActive) return
    const es = new EventSource("/api/mesh/stream")
    es.onmessage = (e) => {
      try {
        const payload = JSON.parse(e.data)
        if (payload?.type === "mesh:snapshot") snapRef.current = payload
        frameRef.current?.contentWindow?.postMessage(payload, "*")
      } catch {}
    }
    return () => {
      es.close()
      snapRef.current = null
    }
  }, [framed, v, meshActive])
  if (v === undefined) return <div className="px-3 py-2 text-meta text-muted-foreground">Loading…</div>
  if (v === null) return <div className="px-3 py-2 text-meta text-muted-foreground">Can't show it.</div>
  if (framed) {
    return (
      <iframe
        ref={frameRef}
        title={`artifact ${id}`}
        data-use-where="artifact"
        data-use-id={`artifact/${id}`}
        sandbox="allow-scripts"
        srcDoc={v}
        onLoad={() => {
          if (snapRef.current) frameRef.current?.contentWindow?.postMessage(snapRef.current, "*")
        }}
        className="block w-full border-0 bg-background"
        style={{ height: height ?? 200 }}
      />
    )
  }
  if (type === "code") return <pre className="overflow-x-auto p-2.5 font-mono text-[11px] leading-snug">{v}</pre>
  return <MarkdownBody source={v} height={typeof height === "number" ? height : undefined} />
}

function MarkdownBody({ source, height }: { source: string; height?: number }) {
  const visual = useVisualIdentity()
  return (
    <div
      data-visual-surface=""
      data-scheme={parseArtifactScheme("markdown", source)}
      data-visual-layout={visual.identity.layout}
      data-visual-density={visual.identity.density}
      className={cn("px-3 py-2 text-sm", viewerMarkdown.className)}
      style={height ? { maxHeight: height, overflowY: "auto" } : undefined}
    >
      <Markdown components={viewerMarkdown.components} remarkPlugins={viewerMarkdown.plugins} rehypePlugins={viewerMarkdown.rehype} remarkRehypeOptions={viewerMarkdown.remarkRehype}>
        {stripMarkdownFrontmatter(source)}
      </Markdown>
    </div>
  )
}

// Inline html: the thread's own type and ink by default (not the browser's serif), and, without a height, as tall
// as its content (it posts its height; sandboxed, so only the height crosses). Links open in a new tab.
function HtmlFrame({ title, html, height, thread, garmentId }: { title: string; html: string; height?: number | string; thread: number; garmentId: string }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const [ref, setRef] = useState<HTMLIFrameElement | null>(null)
  const [auto, setAuto] = useState(0)
  const base = useMemo(() => {
    if (!box) return null
    const cs = getComputedStyle(box)
    return `<!doctype html><meta charset=utf-8><base target=_blank><style>html,body{margin:0;background:transparent}body{padding:8px 12px;font-family:${cs.fontFamily || "system-ui, sans-serif"};color:${cs.color || "inherit"};font-size:14px;line-height:1.45}</style><script>new ResizeObserver(()=>parent.postMessage({logFrame:document.documentElement.scrollHeight},"*")).observe(document.documentElement)</script>${MEDIA_OBSERVER_SCRIPT}`
  }, [box])
  useEffect(() => {
    if (!ref || height !== undefined) return
    const on = (e: MessageEvent) => e.source === ref.contentWindow && typeof e.data?.logFrame === "number" && setAuto(Math.min(e.data.logFrame, 900))
    window.addEventListener("message", on)
    return () => window.removeEventListener("message", on)
  }, [ref, height])
  return (
    <div ref={setBox} className={cn("w-full", height === "100%" && "h-full flex-1")}>
      {base && <iframe ref={setRef} title={title} data-use-where="garment" data-use-id={`artifact/${thread}:${garmentId}`} sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" srcDoc={base + html} className="block w-full border-0 bg-transparent" style={{ height: height ?? (auto || 48) }} />}
    </div>
  )
}

// A theme's paper and ink, the missing one chosen for contrast; undefined when it sets neither (or a colour the
// browser can't read). Luminance through a 1×1 canvas, so any CSS colour works.
let probe: CanvasRenderingContext2D | null | undefined
function luminance(color: string): number | undefined {
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true })
  if (!probe) return undefined
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = "#010203"
  probe.fillStyle = color
  if (probe.fillStyle === "#010203" && color.toLowerCase() !== "#010203") return undefined
  probe.fillRect(0, 0, 1, 1)
  const [r, g, b] = [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function paper(t?: Outfit["theme"]): { bg: string; fg: string; dark: boolean } | undefined {
  if (!t?.background && !t?.foreground) return undefined
  const lb = t.background ? luminance(t.background) : undefined
  const lf = t.foreground ? luminance(t.foreground) : undefined
  if (lb === undefined && lf === undefined) return undefined
  const bg = lb !== undefined ? t.background! : lf! > 0.4 ? "#111111" : "#ffffff"
  const fg = lf !== undefined ? t.foreground! : lb! > 0.4 ? "#111111" : "#f5f5f5"
  return { bg, fg, dark: (lb ?? (lf! > 0.4 ? 0 : 1)) < 0.4 }
}
