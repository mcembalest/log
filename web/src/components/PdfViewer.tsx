// PDF viewer for Library & FileViewer: lazy pdf.js rendering with pinch, double-tap, Ctrl/Cmd-wheel, and +/- zoom.
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ZoomControls, ZoomResetButton, useReaderZoom } from "@/components/ReaderZoom"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { fileUrl, fileVersion } from "@/lib/files"
import { useMobile } from "@/lib/mobile"
import { createPdfScheduler, type PdfRenderHandle } from "@/lib/pdfSchedule"
import type { Pos } from "@/lib/reading"
import { cn } from "@/lib/utils"

const scrollerOf = (el: Element | null) => el?.closest<HTMLElement>("[data-scroll]") ?? undefined

const PDF_RANGE_CHUNK = 65536
// Cache HEAD length for versioned (?v=…) immutable PDF URLs so repeated opens skip even the HEAD round trip.
const pdfLengthCache = new Map<string, number>()

async function createRangeTransport(
  pdfjs: typeof import("pdfjs-dist"),
  url: string,
  cacheable: boolean,
  signal: AbortSignal,
  onError: () => void,
): Promise<{ range: import("pdfjs-dist").PDFDataRangeTransport; length: number } | undefined> {
  let length = cacheable ? pdfLengthCache.get(url) : undefined
  if (length === undefined) {
    const head = await fetch(url, { method: "HEAD", signal })
    if (!head.ok || head.headers.get("accept-ranges") !== "bytes") return undefined
    const n = Number(head.headers.get("content-length"))
    if (!Number.isInteger(n) || n <= 2 * PDF_RANGE_CHUNK) return undefined
    length = n
    if (cacheable) {
      if (pdfLengthCache.size > 64) pdfLengthCache.clear()
      pdfLengthCache.set(url, length)
    }
  }
  const active = new Set<AbortController>()
  let aborted = false
  class CachedRangeTransport extends pdfjs.PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      if (aborted) return
      const ac = new AbortController()
      active.add(ac)
      const last = Math.min(length! - 1, end - 1)
      fetch(url, { headers: { range: `bytes=${begin}-${last}` }, signal: ac.signal })
        .then(async (r) => {
          if (aborted) return
          if (r.status === 206) {
            const buf = new Uint8Array(await r.arrayBuffer())
            if (!aborted) this.onDataRange(begin, buf)
          } else if (r.status === 200) {
            const buf = new Uint8Array(await r.arrayBuffer())
            if (!aborted) this.onDataRange(begin, buf.subarray(begin, last + 1))
          } else {
            onError()
          }
        })
        .catch((e) => {
          if (!aborted && e?.name !== "AbortError") onError()
        })
        .finally(() => active.delete(ac))
    }
    override abort() {
      aborted = true
      for (const ac of active) ac.abort()
      active.clear()
    }
  }
  return { range: new CachedRangeTransport(length, null), length }
}

export function Where({ label, inline, children }: { label: string; inline?: boolean; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const pop = (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="pointer-events-auto rounded-full bg-background/85 text-xs text-muted-foreground tabular-nums shadow-sm backdrop-blur">
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" className="w-60">
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  )
  return inline ? pop : <div className="pointer-events-none sticky bottom-3 z-10 flex justify-center">{pop}</div>
}

export function JumpTo({ label, max, value, go }: { label: string; max: number; value: number; go: (n: number) => void }) {
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        const n = Number(new FormData(e.currentTarget).get("n"))
        if (n >= 0) go(Math.min(max, n))
      }}
    >
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <Input name="n" type="number" inputMode="numeric" min={0} max={max} defaultValue={value} className="h-8 text-base md:text-sm" />
      <Button type="submit" size="sm">
        Go
      </Button>
    </form>
  )
}

export function Pdf({ path, size, mtime, place, onPlace }: { path: string; size: number; mtime?: number; place?: Pos; onPlace: (pos: Pos, label: string) => void }) {
  const mobile = useMobile()
  const [doc, setDoc] = useState<import("pdfjs-dist").PDFDocumentProxy>()
  const [ratio, setRatio] = useState(0.75)
  const [failed, setFailed] = useState(false)
  const [page, setPage] = useState(1)
  const [fit, setFit] = useState<"width" | "page">(mobile ? "width" : "page")
  const [viewSize, setViewSize] = useState<{ w: number; h: number } | null>(null)
  const { ref: setBox, targetRef: box, zoom, settledZoom, zoomIn, zoomOut, resetZoom } = useReaderZoom({ min: 0.75, max: 4, doubleTapTo: 2 })
  const schedulerRef = useRef<ReturnType<typeof createPdfScheduler> | null>(null)
  const skipNextScrollRef = useRef(false)

  useEffect(() => {
    let live = true
    const initAc = new AbortController()
    let loading: import("pdfjs-dist").PDFDocumentLoadingTask | undefined
    ;(async () => {
      const pdfjs = await import("pdfjs-dist")
      pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default
      if (!live) return
      const v = mtime !== undefined ? fileVersion({ mtime, size }) : undefined
      const url = `${fileUrl(path, v)}&reader=1`
      // Use HEAD + PDFDataRangeTransport so pdf.js never issues an aborted full-200 probe that evicts Chromium's
      // sparse 206 HTTP disk cache; falls back to normal { url } for small PDFs or servers without Accept-Ranges.
      const transport = await createRangeTransport(pdfjs, url, Boolean(v), initAc.signal, () => live && setFailed(true)).catch(() => undefined)
      if (!live) {
        transport?.range.abort()
        return
      }
      loading = pdfjs.getDocument({
        ...(transport ? { range: transport.range, length: transport.length } : { url }),
        disableAutoFetch: true,
        disableStream: true,
        rangeChunkSize: PDF_RANGE_CHUNK,
        wasmUrl: "/pdfjs/wasm/",
        standardFontDataUrl: "/pdfjs/standard_fonts/",
        cMapUrl: "/pdfjs/cmaps/",
      })
      const d = await loading.promise
      if (!live) return
      const firstPage = await d.getPage(1)
      if (!live) return
      const vp = firstPage.getViewport({ scale: 1 })
      firstPage.cleanup()
      setRatio(vp.width / vp.height)
      setDoc(d)
    })().catch(() => live && setFailed(true))
    return () => {
      live = false
      initAc.abort()
      void loading?.destroy().catch(() => {})
    }
  }, [path, size, mtime])

  const canvases = () => [...(box.current?.querySelectorAll("canvas") ?? [])]
  const jump = (n: number, f = 0) => {
    const cs = canvases()
    const c = cs[Math.min(n, cs.length) - 1]
    const sc = scrollerOf(box.current)
    if (c && sc) {
      skipNextScrollRef.current = true
      sc.scrollTop = c.offsetTop + f * c.offsetHeight - 12
      schedulerRef.current?.settleNow()
    }
  }
  const restored = useRef(false)
  useLayoutEffect(() => {
    const sc = scrollerOf(box.current)
    if (!doc || !sc) return
    const w = sc.clientWidth || 800
    const h = sc.clientHeight || 800
    if (!viewSize) {
      setViewSize({ w, h })
      return
    }
    if (!restored.current) {
      restored.current = true
      if (place?.page) jump(place.page, place.f ?? 0)
    }
  }, [doc, viewSize]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const sc = scrollerOf(box.current)
    if (!doc || !sc) return
    let frame = 0
    const onScroll = () => {
      if (skipNextScrollRef.current) skipNextScrollRef.current = false
      else schedulerRef.current?.onScroll()
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const cs = canvases()
        const y = sc.scrollTop + sc.clientHeight / 3
        let lo = 0
        let hi = cs.length - 1
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (cs[mid].offsetTop + cs[mid].offsetHeight < y) lo = mid + 1
          else hi = mid
        }
        const c = cs[lo]
        if (!c) return
        const f = Math.max(0, Math.min(1, (sc.scrollTop + 12 - c.offsetTop) / c.offsetHeight))
        setPage(lo + 1)
        onPlace({ page: lo + 1, f: Math.round(f * 1000) / 1000 }, `p. ${lo + 1} of ${doc.numPages}`)
      })
    }
    sc.addEventListener("scroll", onScroll, { passive: true })
    const ro = new ResizeObserver(() => {
      const w = sc.clientWidth
      const h = sc.clientHeight
      if (!w || !h) return
      setViewSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }))
    })
    ro.observe(sc)
    return () => {
      sc.removeEventListener("scroll", onScroll)
      ro.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [doc, onPlace])

  const sizeReady = viewSize !== null
  const viewW = viewSize?.w ?? 800
  const viewH = viewSize?.h ?? 800
  const basePx = fit === "page" ? Math.min(Math.max(240, viewW - 24), Math.round((viewH - 24) * ratio)) : Math.max(240, viewW - 24)
  const renderPx = Math.round(basePx * settledZoom)

  useEffect(() => {
    if (!doc || !box.current || !sizeReady) return
    const sc = scrollerOf(box.current)
    const canvasByPage = new Map<number, HTMLCanvasElement>()
    for (const c of canvases()) canvasByPage.set(Number(c.dataset.page), c)

    let active = true
    const scheduler = createPdfScheduler({
      settleMs: 80,
      maxConcurrent: 2,
      distance: (n) => {
        const c = canvasByPage.get(n)
        if (!c || !sc) return n
        const center = sc.scrollTop + sc.clientHeight / 2
        return Math.abs(c.offsetTop + c.offsetHeight / 2 - center)
      },
      start: (n, done) => {
        let canceled = false
        let pdfPage: import("pdfjs-dist").PDFPageProxy | undefined
        let renderTask: import("pdfjs-dist").RenderTask | undefined
        const handle: PdfRenderHandle = {
          cancel: () => {
            canceled = true
            renderTask?.cancel()
          },
          cleanup: () => {
            pdfPage?.cleanup()
            pdfPage = undefined
          },
        }
        doc
          .getPage(n)
          .then((p) => {
            if (!active || canceled) {
              p.cleanup()
              return
            }
            pdfPage = p
            const canvas = canvasByPage.get(n)
            if (!canvas) {
              p.cleanup()
              return
            }
            const v1 = p.getViewport({ scale: 1 })
            if (Math.abs(v1.width / v1.height - ratio) > 0.01) canvas.style.aspectRatio = `${v1.width} / ${v1.height}`
            const maxDpr = settledZoom > 2 ? 1.5 : Math.min(devicePixelRatio, 2)
            const scale = Math.min(4.5, (canvas.clientWidth / v1.width) * maxDpr)
            const viewport = p.getViewport({ scale })
            canvas.width = viewport.width
            canvas.height = viewport.height
            renderTask = p.render({ canvas, viewport })
            return renderTask.promise
          })
          .catch((e) => {
            if (active && !canceled && e?.name !== "RenderingCancelledException") {
              scheduler.markFailed(n, handle)
              console.warn("pdf page", n, e)
            }
          })
          .finally(done)
        return handle
      },
      evict: (n, handle) => {
        handle?.cancel()
        handle?.cleanup?.()
        const canvas = canvasByPage.get(n)
        if (canvas && (canvas.width !== 0 || canvas.height !== 0)) {
          canvas.width = 0
          canvas.height = 0
        }
      },
    })
    schedulerRef.current = scheduler

    const io = new IntersectionObserver(
      (items) => {
        if (!active) return
        for (const it of items) {
          const canvas = it.target as HTMLCanvasElement
          scheduler.setVisible(Number(canvas.dataset.page), it.isIntersecting)
        }
      },
      { root: sc, rootMargin: "20% 0px" },
    )
    canvasByPage.forEach((c) => io.observe(c))
    return () => {
      active = false
      io.disconnect()
      scheduler.dispose()
      if (schedulerRef.current === scheduler) schedulerRef.current = null
    }
  }, [doc, ratio, renderPx, sizeReady]) // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) return <div className="p-6 text-sm text-muted-foreground">Couldn't read this PDF.</div>
  if (!doc) return <Skeleton className="m-4 h-24 rounded-lg bg-black/5 dark:bg-white/5" />
  const n = doc.numPages
  const pagePx = Math.round(basePx * zoom)
  const zoomed = Math.abs(zoom - 1) > 0.02
  return (
    <>
      <div ref={setBox} data-zoom={zoom} className={cn("flex min-h-full min-w-fit flex-col gap-3 bg-muted/50 p-3", zoom > 1.02 ? "items-start" : "items-center")}>
        {Array.from({ length: n }, (_, i) => (
          <canvas key={i} data-page={i + 1} width={0} height={0} className="shrink-0 bg-white shadow-sm" style={{ width: `${pagePx}px`, aspectRatio: ratio }} />
        ))}
      </div>
      <div className="pointer-events-none sticky bottom-3 left-0 z-10 flex items-center justify-center gap-1.5">
        <Where label={zoomed ? `${page} / ${n} · ${Math.round(zoom * 100)}%` : `${page} / ${n}`} inline>
          {(close) => (
            <div className="flex flex-col gap-3">
              <JumpTo
                label="Page"
                max={n}
                value={page}
                go={(p) => {
                  jump(Math.max(1, p))
                  close()
                }}
              />
              <ZoomControls zoom={zoom} onOut={zoomOut} onIn={zoomIn} onReset={resetZoom} />
              {!mobile && (
                <ToggleGroup type="single" variant="outline" size="sm" value={fit} onValueChange={(v) => v && setFit(v as "width" | "page")}>
                  <ToggleGroupItem value="page">Fit page</ToggleGroupItem>
                  <ToggleGroupItem value="width">Fit width</ToggleGroupItem>
                </ToggleGroup>
              )}
            </div>
          )}
        </Where>
        {zoomed && <ZoomResetButton onReset={resetZoom} />}
      </div>
    </>
  )
}
