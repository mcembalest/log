// The raw durable view: one toggle switches every durable thread (the main chat, rooms, artifact
// threads) between its nice view and a direct listing of the entries in log.sqlite. One row per entry: time, kind,
// a one-line preview; a large entry is cut and opens in full. Paged from the end, live at the end, read-only.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Braces, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Toggle } from "@/components/ui/toggle"
import { ThinkingToggle } from "@/components/Trace"
import { Item } from "@/components/ui/item"
import { cn } from "@/lib/utils"
import { modals, onModals } from "@/lib/modals"
import { adopt, setView, useView } from "@/lib/view"
import { ContextButton } from "@/components/ContextView"

// ---- The choice, shared by every thread (view state, lib/view.ts, key "raw") ----
const KEY = "raw"
adopt(KEY, "log.rawView", (s) => s === "1")
export const setRaw = (on: boolean) => setView(KEY, on)
export const useRaw = () => useView(KEY, false)[0] === true

export function RawToggle({ className }: { className?: string }) {
  const on = useRaw()
  return (
    <Toggle
      variant="outline"
      size="sm"
      pressed={on}
      onPressedChange={setRaw}
      aria-label="Raw view"
      title="Show the durable log as stored"
      className={cn("text-muted-foreground", className)}
    >
      <Braces /> Raw
    </Toggle>
  )
}

// ---- The listing ----
type Row = { id: number; at?: number; kind: string; preview: string; size: number; head: string }

const time = (at?: number) =>
  at === undefined
    ? ""
    : new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)

function Entry({ row, base }: { row: Row; base: string }) {
  const [open, setOpen] = useState(false)
  const [full, setFull] = useState<string>()
  const large = row.size > row.head.length
  const loadFull = () =>
    fetch(`${base}${base.includes("?") ? "&" : "?"}entry=${row.id}`)
      .then((r) => r.json())
      .then((j) => setFull(j.json))
      .catch(() => setFull("(could not load)"))
  return (
    <div className="border-b border-border/60 text-xs">
      <Item asChild className="flex-nowrap items-start gap-2 rounded-none border-0 px-3 py-1.5 text-xs transition-none hover:bg-muted/50 max-md:min-h-11">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="text-left"
      >
        <ChevronRight className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="w-12 shrink-0 text-muted-foreground tabular-nums hidden @2xl:inline">{row.id}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 @2xl:flex-row @2xl:gap-3">
          <span className="shrink-0 text-muted-foreground tabular-nums @2xl:w-36">{time(row.at)}</span>
          <span className="shrink-0 font-medium @2xl:w-32">{row.kind}</span>
          <span className="min-w-0 truncate font-mono text-muted-foreground">{row.preview}</span>
        </span>
      </button>
      </Item>
      {open && (
        <div className="px-3 pb-2 pl-8">
          <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[11px] leading-snug break-all whitespace-pre-wrap">
            {full ?? row.head}
            {!full && large && "…"}
          </pre>
          {large && !full && (
            <Button variant="outline" size="xs" className="mt-1.5" onClick={loadFull}>
              Show all ({kb(row.size)})
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

// base: "/api/raw" (the main chat) or "/api/artifacts/<id>/raw".
export function RawLog({ base }: { base: string }) {
  const [rows, setRows] = useState<Row[]>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const stick = useRef(true) // following the live end
  const loadOlder = useRef<((before: number) => void) | null>(null)

  useEffect(() => {
    const el = box.current
    if (!el) return
    setRows([])
    setMore(false)
    setError(false)
    setLoaded(false)
    stick.current = true
    let newest = 0
    let active = false
    let inView = false
    let timer: number | undefined
    let pending: AbortController | undefined
    let queuedBefore = 0

    // Serialize both directions. A slow initial page must not race a retry or a different thread.
    const read = async (before = 0) => {
      if (!active || pending || document.hidden || !el.getClientRects().length) return
      window.clearTimeout(timer)
      const request = new AbortController()
      pending = request
      const query = before ? `before=${before}&limit=60` : newest ? `after=${newest}` : "limit=60"
      try {
        const res = await fetch(`${base}?${query}`, { signal: request.signal })
        if (!res.ok) throw Error()
        const { items, more }: { items: Row[]; more: boolean } = await res.json()
        if (request.signal.aborted) return
        if (before) {
          const height = el.scrollHeight
          stick.current = false
          setRows(r => [...items, ...r])
          setMore(more)
          requestAnimationFrame(() => { if (active) el.scrollTop += el.scrollHeight - height })
        } else {
          if (!newest) setMore(more)
          const fresh = items.filter(row => row.id > newest)
          if (fresh.length) {
            newest = fresh.at(-1)!.id
            setRows(r => [...r, ...fresh])
          }
        }
        setError(false)
      } catch {
        if (!request.signal.aborted) setError(true)
      } finally {
        if (!request.signal.aborted) {
          pending = undefined
          setLoaded(true)
          const next = queuedBefore
          queuedBefore = 0
          if (next && !before) void read(next)
          else timer = window.setTimeout(() => void read(), 1500)
        }
      }
    }
    loadOlder.current = before => {
      if (pending) queuedBefore = before
      else void read(before)
    }

    // Both Split and ArtifactView keep inactive phone tabs mounted. An open page also
    // covers the main log without changing its layout, so geometry alone isn't enough.
    const pause = () => {
      active = false
      window.clearTimeout(timer)
      pending?.abort()
      pending = undefined
      queuedBefore = 0
    }
    const sync = () => {
      const visible = inView && !document.hidden && (base !== "/api/raw" || !modals().length)
      if (active === visible) return
      if (!visible) return pause()
      active = true
      void read()
    }
    const observer = new IntersectionObserver(entries => {
      inView = entries.at(-1)?.isIntersecting ?? false
      sync()
    })
    observer.observe(el)
    const unsubscribe = onModals(sync)
    document.addEventListener("visibilitychange", sync)
    return () => {
      pause()
      loadOlder.current = null
      observer.takeRecords()
      observer.disconnect()
      unsubscribe()
      document.removeEventListener("visibilitychange", sync)
    }
  }, [base])

  useLayoutEffect(() => {
    const el = box.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [rows])

  const older = () => {
    if (rows.length) loadOlder.current?.(rows[0].id)
  }
  const onScroll = () => {
    const el = box.current
    if (!el) return
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    if (el.scrollTop < 80 && more && rows.length) older()
  }

  return (
    <div ref={box} onScroll={onScroll} data-raw-view className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]">
      <div className="mx-auto max-w-5xl">
        {more && (
          <div className="flex justify-center py-2">
            <Button variant="secondary" size="xs" className="rounded-full font-normal text-muted-foreground" onClick={older}>
              Load older
            </Button>
          </div>
        )}
        {rows.map((r) => (
          <Entry key={r.id} row={r} base={base} />
        ))}
        {loaded && !rows.length && <div className="py-8 text-center text-sm text-muted-foreground">{error ? "Could not read the log." : "No entries yet."}</div>}
        {error && rows.length > 0 && <div className="py-2 text-center text-xs text-muted-foreground">Not updating: the server did not answer.</div>}
        <div className="px-3 py-2 text-center text-[11px] text-muted-foreground">live end · {rows.length} shown</div>
      </div>
    </div>
  )
}

// The strip above a thread: Context (with its url) and the Raw toggle, right-aligned.
export function RawBar({ before, context }: { before?: ReactNode; context?: string } = {}) {
  return (
    <div className="flex justify-end px-3 pt-1.5">
      {before}
      <ThinkingToggle />
      {context && <ContextButton url={context} />}
      <RawToggle />
    </div>
  )
}
