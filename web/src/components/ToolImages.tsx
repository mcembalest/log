// Inline live images read or created by tool calls during working/thinking, with a zoomable lightbox,
// automatic retry + SSE-reconnect recovery, click-to-retry fallback, and horizontal wrapping thumbnail rows.
import { memo, useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { ChevronLeft, ChevronRight, Code2, Maximize2, RotateCw, X, ZoomIn, ZoomOut } from "lucide-react"
import { cn } from "@/lib/utils"
import { useMobile } from "@/lib/mobile"
import type { Tool, ToolImage } from "@/lib/chat-types"

export const MAX_INLINE_IMAGES = 24
export const IMAGE_RETRY_DELAYS_MS = [400, 1200, 3000] as const
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|avif|svg|bmp)$/i

// Append ?r=<token> ONLY on retries so initial 200 immutable responses hit browser HTTP cache untouched.
export function toolImageUrlWithRetry(src: string, retryToken: number): string {
  if (!retryToken || retryToken <= 0) return src
  const sep = src.includes("?") ? "&" : "?"
  return `${src}${sep}r=${retryToken}`
}

// Derive a short human-readable caption without middot chains.
export function toolImageCaption(img: ToolImage, tool?: Tool): string {
  if (img.label?.trim()) return img.label.trim()
  const summary = tool?.summary?.trim()
  if (summary) {
    const first = summary.split(/\s+/)[0]?.replace(/^["'`]|["'`,;:)]$/g, "") ?? ""
    if (first.includes("/") || IMAGE_EXT.test(first)) {
      const base = first.split("/").filter(Boolean).pop()
      if (base) return base
    }
  }
  return img.toolName || tool?.name || "Image"
}

export type ToolImageEntry = {
  image: ToolImage
  tool?: Tool
}

type ImageLoadState = {
  /** Number of retries dispatched so far (0 = clean initial URL). */
  attempt: number
  /** True while waiting for the next scheduled backoff retry timer. */
  retrying: boolean
  /** True once all automatic retries are exhausted (renders click-to-retry). */
  failed: boolean
}

export function ToolImageLightbox({
  entries,
  initialIndex,
  retryTokens,
  onRetry,
  onClose,
  onOpenStep,
}: {
  entries: ToolImageEntry[]
  initialIndex: number
  retryTokens?: Record<string, number>
  onRetry?: (src: string) => void
  onClose: () => void
  onOpenStep?: (callId: string) => void
}) {
  const [idx, setIdx] = useState(() => Math.min(Math.max(0, initialIndex), Math.max(0, entries.length - 1)))
  const [zoomed, setZoomed] = useState(false)
  const [brokenInModal, setBrokenInModal] = useState(false)
  const mobile = useMobile()
  const current = entries[idx]
  const multi = entries.length > 1

  useEffect(() => {
    setZoomed(false)
    setBrokenInModal(false)
  }, [idx, retryTokens?.[current?.image.src ?? ""]])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        onClose()
      } else if (multi && e.key === "ArrowLeft") {
        e.preventDefault()
        setIdx((n) => (n - 1 + entries.length) % entries.length)
      } else if (multi && e.key === "ArrowRight") {
        e.preventDefault()
        setIdx((n) => (n + 1) % entries.length)
      } else if (e.key === "z" || e.key === "Z") {
        setZoomed((z) => !z)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [entries.length, multi, onClose])

  if (!current || typeof document === "undefined") return null
  const caption = toolImageCaption(current.image, current.tool)
  const callId = current.image.callId || current.tool?.id
  const currentUrl = toolImageUrlWithRetry(current.image.src, retryTokens?.[current.image.src] ?? 0)

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={caption}
      data-card
      data-tool-lightbox
      className="fixed inset-0 z-50 flex flex-col bg-black/88 text-white backdrop-blur-xs animate-in fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-xs text-white/90">{caption}</span>
          {multi && (
            <span className="shrink-0 rounded-full bg-white/12 px-2 py-0.5 font-mono text-[11px] tabular-nums text-white/80">
              {idx + 1} / {entries.length}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            title={zoomed ? "Fit to screen (Z)" : "Full size (Z)"}
            aria-label={zoomed ? "Fit to screen" : "Full size"}
            className={cn(
              "inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/8 px-2.5 text-xs text-white/90 transition-colors hover:bg-white/18",
              mobile ? "min-h-10" : "h-7",
            )}
          >
            {zoomed ? <ZoomOut className="size-3.5" /> : <ZoomIn className="size-3.5" />}
            <span>{zoomed ? "Fit" : "100%"}</span>
          </button>
          {callId && onOpenStep && (
            <button
              type="button"
              onClick={() => {
                onClose()
                onOpenStep(callId)
              }}
              title="Inspect tool step"
              className={cn(
                "inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/8 px-2.5 text-xs text-white/90 transition-colors hover:bg-white/18",
                mobile ? "min-h-10" : "h-7",
              )}
            >
              <Code2 className="size-3.5" />
              <span>Step</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close image viewer"
            title="Close (Esc)"
            className={cn(
              "inline-flex items-center justify-center rounded-full border border-white/15 bg-white/8 text-white/90 transition-colors hover:bg-white/18",
              mobile ? "size-10" : "size-7",
            )}
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      <div
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto overscroll-contain p-3 sm:p-6"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose()
        }}
      >
        {multi && !zoomed && (
          <button
            type="button"
            onClick={() => setIdx((n) => (n - 1 + entries.length) % entries.length)}
            aria-label="Previous image"
            className="absolute left-2 z-10 inline-flex size-10 items-center justify-center rounded-full border border-white/15 bg-black/55 text-white/90 transition-colors hover:bg-black/80 sm:left-4"
          >
            <ChevronLeft className="size-5" />
          </button>
        )}

        {brokenInModal ? (
          <button
            type="button"
            onClick={() => {
              setBrokenInModal(false)
              onRetry?.(current.image.src)
            }}
            className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-4 py-2.5 font-mono text-xs text-white/90 hover:bg-white/20"
          >
            <RotateCw className="size-3.5" />
            <span>Retry image</span>
          </button>
        ) : (
          <img
            src={currentUrl}
            alt={caption}
            onClick={() => setZoomed((z) => !z)}
            onError={() => setBrokenInModal(true)}
            draggable={false}
            className={cn(
              "rounded-lg bg-neutral-900/60 shadow-2xl",
              zoomed
                ? "m-auto max-w-none cursor-zoom-out"
                : "max-h-[calc(100dvh-9rem)] max-w-[min(92vw,76rem)] cursor-zoom-in object-contain",
            )}
          />
        )}

        {multi && !zoomed && (
          <button
            type="button"
            onClick={() => setIdx((n) => (n + 1) % entries.length)}
            aria-label="Next image"
            className="absolute right-2 z-10 inline-flex size-10 items-center justify-center rounded-full border border-white/15 bg-black/55 text-white/90 transition-colors hover:bg-black/80 sm:right-4"
          >
            <ChevronRight className="size-5" />
          </button>
        )}
      </div>

      {multi && (
        <div className="flex shrink-0 items-center justify-center gap-1.5 overflow-x-auto border-t border-white/10 px-3 py-2">
          {entries.map((e, i) => (
            <button
              key={`${e.image.src}:${i}`}
              type="button"
              onClick={() => setIdx(i)}
              aria-label={`View image ${i + 1}`}
              className={cn(
                "h-12 w-16 shrink-0 overflow-hidden rounded-md border bg-neutral-900/70 transition-all",
                i === idx ? "border-white ring-2 ring-white/40" : "border-white/20 opacity-60 hover:opacity-100",
              )}
            >
              <img
                src={toolImageUrlWithRetry(e.image.src, retryTokens?.[e.image.src] ?? 0)}
                alt=""
                loading="lazy"
                draggable={false}
                className="size-full object-contain"
              />
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  )
}

export const ToolImages = memo(function ToolImages({
  entries,
  className,
  onOpenStep,
}: {
  entries: ToolImageEntry[]
  className?: string
  onOpenStep?: (callId: string) => void
}) {
  const [openAt, setOpenAt] = useState<number | null>(null)
  const [loadState, setLoadState] = useState<Record<string, ImageLoadState>>({})
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const manualSeqRef = useRef(IMAGE_RETRY_DELAYS_MS.length + 1)

  const clearTimer = useCallback((src: string) => {
    const t = timersRef.current.get(src)
    if (t !== undefined) {
      clearTimeout(t)
      timersRef.current.delete(src)
    }
  }, [])

  // Clean up pending backoff timers on unmount.
  useEffect(() => {
    const timers = timersRef.current
    return () => {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
    }
  }, [])

  // Automatically recover any failed or retrying tiles when SSE reconnects or the browser regains connectivity.
  useEffect(() => {
    if (typeof window === "undefined") return
    const recoverAll = () => {
      setLoadState((prev) => {
        let changed = false
        const next: Record<string, ImageLoadState> = { ...prev }
        for (const [src, st] of Object.entries(prev)) {
          if (st.failed || st.retrying) {
            clearTimer(src)
            manualSeqRef.current += 1
            next[src] = { attempt: manualSeqRef.current, retrying: false, failed: false }
            changed = true
          }
        }
        return changed ? next : prev
      })
    }
    window.addEventListener("log:sse-open", recoverAll)
    window.addEventListener("online", recoverAll)
    return () => {
      window.removeEventListener("log:sse-open", recoverAll)
      window.removeEventListener("online", recoverAll)
    }
  }, [clearTimer])

  const handleImageError = useCallback(
    (src: string) => {
      setLoadState((prev) => {
        const cur = prev[src] ?? { attempt: 0, retrying: false, failed: false }
        if (cur.retrying) return prev
        // Automatic bounded backoff retries (0 -> 400ms -> 1200ms -> 3000ms).
        if (cur.attempt < IMAGE_RETRY_DELAYS_MS.length) {
          const delay = IMAGE_RETRY_DELAYS_MS[cur.attempt]
          const nextAttempt = cur.attempt + 1
          clearTimer(src)
          const timer = setTimeout(() => {
            timersRef.current.delete(src)
            setLoadState((curr) => ({
              ...curr,
              [src]: { attempt: nextAttempt, retrying: false, failed: false },
            }))
          }, delay)
          timersRef.current.set(src, timer)
          return { ...prev, [src]: { attempt: cur.attempt, retrying: true, failed: false } }
        }
        return { ...prev, [src]: { attempt: cur.attempt, retrying: false, failed: true } }
      })
    },
    [clearTimer],
  )

  const handleImageLoad = useCallback(
    (src: string) => {
      clearTimer(src)
      setLoadState((prev) => {
        const cur = prev[src]
        if (!cur || (!cur.retrying && !cur.failed)) return prev
        return { ...prev, [src]: { ...cur, retrying: false, failed: false } }
      })
    },
    [clearTimer],
  )

  const handleManualRetry = useCallback(
    (src: string) => {
      clearTimer(src)
      manualSeqRef.current += 1
      const token = manualSeqRef.current
      setLoadState((prev) => ({
        ...prev,
        [src]: { attempt: token, retrying: false, failed: false },
      }))
    },
    [clearTimer],
  )

  if (!entries.length) return null

  const visible = entries.slice(0, MAX_INLINE_IMAGES)
  const overflow = entries.length - visible.length
  const single = entries.length === 1
  const retryTokens: Record<string, number> = {}
  for (const [src, st] of Object.entries(loadState)) {
    if (st.attempt > 0) retryTokens[src] = st.attempt
  }

  return (
    <>
      <div
        data-tool-images={entries.length}
        data-tool-images-layout={single ? "single" : "row-wrap"}
        className={cn(
          single ? "flex max-w-full" : "flex max-w-full flex-wrap items-start gap-1.5",
          className,
        )}
      >
        {visible.map((entry, i) => {
          const { image, tool } = entry
          const caption = toolImageCaption(image, tool)
          const isLastOverflow = overflow > 0 && i === visible.length - 1
          const st = loadState[image.src]
          const retrying = !!st?.retrying
          const broken = !!st?.failed
          const imgUrl = toolImageUrlWithRetry(image.src, st?.attempt ?? 0)

          return (
            <button
              key={`${image.src}:${i}`}
              type="button"
              onClick={() => {
                if (broken) handleManualRetry(image.src)
                else setOpenAt(i)
              }}
              aria-label={broken ? `Retry ${caption}` : `Open ${caption}`}
              data-tool-image-tile
              data-tool-image-state={broken ? "failed" : retrying ? "retrying" : "ready"}
              className={cn(
                "group relative flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-lg border border-border/75 bg-muted/35 text-left transition-colors hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-ring",
                single ? "max-w-[min(22rem,100%)]" : "w-[calc((100%-0.75rem)/3)] min-w-[6.25rem] sm:w-32",
              )}
            >
              <div
                className={cn(
                  "relative flex w-full items-center justify-center overflow-hidden bg-background/70",
                  single ? "max-h-52 min-h-20" : "h-20 sm:h-[5.5rem]",
                )}
              >
                {broken ? (
                  <span className="inline-flex flex-col items-center gap-1 px-2 py-2 font-mono text-[10px] text-muted-foreground group-hover:text-foreground">
                    <RotateCw className="size-3.5" />
                    <span>Retry image</span>
                  </span>
                ) : retrying ? (
                  <span className="inline-flex items-center gap-1 px-2 py-2 font-mono text-[10px] text-muted-foreground animate-pulse">
                    <RotateCw className="size-3 animate-spin" />
                    <span>Loading</span>
                  </span>
                ) : (
                  <img
                    src={imgUrl}
                    alt={caption}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onLoad={() => handleImageLoad(image.src)}
                    onError={() => handleImageError(image.src)}
                    className={cn(
                      "block transition-transform duration-150 group-hover:scale-[1.015]",
                      single ? "max-h-52 max-w-full object-contain" : "size-full object-contain p-0.5",
                    )}
                  />
                )}
                {isLastOverflow && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/55 font-mono text-sm font-semibold tabular-nums text-white">
                    +{overflow}
                  </span>
                )}
              </div>
              <div className="flex w-full items-center justify-between gap-1 border-t border-border/50 px-1.5 py-0.5 text-meta text-muted-foreground">
                <span className="min-w-0 truncate font-mono text-[10px]">{caption}</span>
                {broken ? (
                  <RotateCw className="size-2.5 shrink-0 opacity-70" />
                ) : (
                  <Maximize2 className="size-2.5 shrink-0 opacity-55 transition-opacity group-hover:opacity-100" />
                )}
              </div>
            </button>
          )
        })}
      </div>
      {openAt !== null && (
        <ToolImageLightbox
          entries={entries}
          initialIndex={openAt}
          retryTokens={retryTokens}
          onRetry={handleManualRetry}
          onClose={() => setOpenAt(null)}
          onOpenStep={onOpenStep}
        />
      )}
    </>
  )
})
