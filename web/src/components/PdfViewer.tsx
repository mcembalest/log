// PDF viewer for Ref & FileViewer: lazy pdf.js rendering with pinch, double-tap, Ctrl/Cmd-wheel, and +/- zoom.
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ZoomControls, ZoomResetButton, useReaderZoom } from "@/components/ReaderZoom"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { fileUrl } from "@/lib/files"
import { useMobile } from "@/lib/mobile"
import type { Pos } from "@/lib/reading"
import { cn } from "@/lib/utils"

const scrollerOf = (el: Element | null) => el?.closest<HTMLElement>("[data-scroll]") ?? undefined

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

export function Pdf({ path, size, place, onPlace }: { path: string; size: number; place?: Pos; onPlace: (pos: Pos, label: string) => void }) {
  const mobile = useMobile()
  const [doc, setDoc] = useState<import("pdfjs-dist").PDFDocumentProxy>()
  const [ratio, setRatio] = useState(0.75)
  const [failed, setFailed] = useState(false)
  const [page, setPage] = useState(1)
  const [fit, setFit] = useState<"width" | "page">(mobile ? "width" : "page")
  const [viewH, setViewH] = useState(800)
  const [viewW, setViewW] = useState(800)
  const { ref: setBox, targetRef: box, zoom, settledZoom, zoomIn, zoomOut, resetZoom } = useReaderZoom({ min: 0.75, max: 4, doubleTapTo: 2 })

  useEffect(() => {
    let live = true
    let loading: import("pdfjs-dist").PDFDocumentLoadingTask | undefined
    ;(async () => {
      const pdfjs = await import("pdfjs-dist")
      pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default
      if (!live) return
      loading = pdfjs.getDocument({
        url: `${fileUrl(path)}&reader=1`,
        disableAutoFetch: true,
        disableStream: true,
        wasmUrl: "/pdfjs/wasm/",
        standardFontDataUrl: "/pdfjs/standard_fonts/",
        cMapUrl: "/pdfjs/cmaps/",
      })
      const d = await loading.promise
      if (!live) return
      const v = (await d.getPage(1)).getViewport({ scale: 1 })
      if (!live) return
      setRatio(v.width / v.height)
      setDoc(d)
    })().catch(() => live && setFailed(true))
    return () => {
      live = false
      void loading?.destroy().catch(() => {})
    }
  }, [path, size])

  const canvases = () => [...(box.current?.querySelectorAll("canvas") ?? [])]
  const jump = (n: number, f = 0) => {
    const cs = canvases()
    const c = cs[Math.min(n, cs.length) - 1]
    const sc = scrollerOf(box.current)
    if (c && sc) sc.scrollTop = c.offsetTop + f * c.offsetHeight - 12
  }
  const restored = useRef(false)
  useLayoutEffect(() => {
    const sc = scrollerOf(box.current)
    if (!doc || !sc || restored.current) return
    if (sc.clientHeight !== viewH || sc.clientWidth !== viewW) {
      setViewH(sc.clientHeight)
      setViewW(sc.clientWidth)
      return
    }
    restored.current = true
    if (place?.page) jump(place.page, place.f ?? 0)
  }, [doc, viewH, viewW]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const sc = scrollerOf(box.current)
    if (!doc || !sc) return
    setViewH(sc.clientHeight)
    setViewW(sc.clientWidth)
    let frame = 0
    const onScroll = () => {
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
      setViewH(sc.clientHeight)
      setViewW(sc.clientWidth)
    })
    ro.observe(sc)
    return () => {
      sc.removeEventListener("scroll", onScroll)
      ro.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [doc, onPlace])

  useEffect(() => {
    if (!doc || !box.current) return
    let active = true
    const drawn = new Map<number, { cancel: () => void }>()
    const io = new IntersectionObserver(
      (items) => {
        if (!active) return
        for (const it of items) {
          const canvas = it.target as HTMLCanvasElement
          const n = Number(canvas.dataset.page)
          if (it.isIntersecting && !drawn.has(n)) {
            const task = { cancel: () => {} }
            drawn.set(n, task)
            doc.getPage(n).then((page) => {
              if (!active || drawn.get(n) !== task) return
              const v1 = page.getViewport({ scale: 1 })
              if (Math.abs(v1.width / v1.height - ratio) > 0.01) canvas.style.aspectRatio = `${v1.width} / ${v1.height}`
              const maxDpr = settledZoom > 2 ? 1.5 : Math.min(devicePixelRatio, 2)
              const scale = Math.min(4.5, (canvas.clientWidth / v1.width) * maxDpr)
              const viewport = page.getViewport({ scale })
              canvas.width = viewport.width
              canvas.height = viewport.height
              const r = page.render({ canvas, viewport })
              task.cancel = () => r.cancel()
              return r.promise
            }).catch((e) => {
              if (active && drawn.get(n) === task && e?.name !== "RenderingCancelledException") {
                drawn.delete(n)
                console.warn("pdf page", n, e)
              }
            })
          } else if (!it.isIntersecting && drawn.has(n)) {
            drawn.get(n)?.cancel()
            drawn.delete(n)
            canvas.width = canvas.height = 0
          }
        }
      },
      { root: scrollerOf(box.current), rootMargin: "20% 0px" },
    )
    canvases().forEach((c) => io.observe(c))
    return () => {
      active = false
      io.disconnect()
      drawn.forEach((t) => t.cancel())
    }
  }, [doc, ratio, fit, viewH, viewW, settledZoom])

  if (failed) return <div className="p-6 text-sm text-muted-foreground">Couldn't read this PDF.</div>
  if (!doc) return <Skeleton className="m-4 h-24 rounded-lg bg-black/5 dark:bg-white/5" />
  const n = doc.numPages
  const basePx = fit === "page" ? Math.min(Math.max(240, viewW - 24), Math.round((viewH - 24) * ratio)) : Math.max(240, viewW - 24)
  const pagePx = Math.round(basePx * zoom)
  const zoomed = Math.abs(zoom - 1) > 0.02
  return (
    <>
      <div ref={setBox} data-zoom={zoom} className={cn("flex min-h-full min-w-fit flex-col gap-3 bg-muted/50 p-3", zoom > 1.02 ? "items-start" : "items-center")}>
        {Array.from({ length: n }, (_, i) => (
          <canvas key={i} data-page={i + 1} className="shrink-0 bg-white shadow-sm" style={{ width: `${pagePx}px`, aspectRatio: ratio }} />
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
