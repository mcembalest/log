// Inline live images read or created by tool calls during working/thinking, with a zoomable lightbox.
import { memo, useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { ChevronLeft, ChevronRight, Code2, Maximize2, X, ZoomIn, ZoomOut } from "lucide-react"
import { cn } from "@/lib/utils"
import { useMobile } from "@/lib/mobile"
import type { Tool, ToolImage } from "@/lib/chat-types"

const MAX_INLINE = 6
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|avif|svg|bmp)$/i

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

export function ToolImageLightbox({
  entries,
  initialIndex,
  onClose,
  onOpenStep,
}: {
  entries: ToolImageEntry[]
  initialIndex: number
  onClose: () => void
  onOpenStep?: (callId: string) => void
}) {
  const [idx, setIdx] = useState(() => Math.min(Math.max(0, initialIndex), Math.max(0, entries.length - 1)))
  const [zoomed, setZoomed] = useState(false)
  const mobile = useMobile()
  const current = entries[idx]
  const multi = entries.length > 1

  useEffect(() => {
    setZoomed(false)
  }, [idx])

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

        <img
          src={current.image.src}
          alt={caption}
          onClick={() => setZoomed((z) => !z)}
          draggable={false}
          className={cn(
            "rounded-lg bg-neutral-900/60 shadow-2xl",
            zoomed
              ? "m-auto max-w-none cursor-zoom-out"
              : "max-h-[calc(100dvh-9rem)] max-w-[min(92vw,76rem)] cursor-zoom-in object-contain",
          )}
        />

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
              <img src={e.image.src} alt="" loading="lazy" draggable={false} className="size-full object-contain" />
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
  const [failed, setFailed] = useState<Record<string, true>>({})
  const mobile = useMobile()

  if (!entries.length) return null

  const visible = entries.slice(0, MAX_INLINE)
  const overflow = entries.length - visible.length
  const single = entries.length === 1

  return (
    <>
      <div
        data-tool-images={entries.length}
        className={cn(
          single
            ? "flex max-w-full"
            : "grid max-w-full grid-cols-2 gap-1.5 sm:flex sm:flex-wrap sm:gap-2",
          className,
        )}
      >
        {visible.map((entry, i) => {
          const { image, tool } = entry
          const caption = toolImageCaption(image, tool)
          const isLastOverflow = overflow > 0 && i === visible.length - 1
          const broken = !!failed[image.src]
          return (
            <button
              key={`${image.src}:${i}`}
              type="button"
              onClick={() => setOpenAt(i)}
              aria-label={`Open ${caption}`}
              data-tool-image-tile
              className={cn(
                "group relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/75 bg-muted/35 text-left transition-colors hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-ring",
                single ? "max-w-[min(26rem,100%)]" : "w-full sm:w-44",
              )}
            >
              <div
                className={cn(
                  "relative flex w-full items-center justify-center overflow-hidden bg-background/70",
                  single ? "max-h-60 min-h-24" : mobile ? "h-28" : "h-32",
                )}
              >
                {broken ? (
                  <span className="px-3 py-4 font-mono text-meta text-muted-foreground">Image unavailable</span>
                ) : (
                  <img
                    src={image.src}
                    alt={caption}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    onError={() => setFailed((f) => ({ ...f, [image.src]: true }))}
                    className={cn(
                      "block transition-transform duration-150 group-hover:scale-[1.015]",
                      single ? "max-h-60 max-w-full object-contain" : "size-full object-contain p-1",
                    )}
                  />
                )}
                {isLastOverflow && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/55 font-mono text-sm font-semibold tabular-nums text-white">
                    +{overflow}
                  </span>
                )}
              </div>
              <div className="flex w-full items-center justify-between gap-1.5 border-t border-border/50 px-2 py-1 text-meta text-muted-foreground">
                <span className="min-w-0 truncate font-mono text-[11px]">{caption}</span>
                <Maximize2 className="size-3 shrink-0 opacity-60 transition-opacity group-hover:opacity-100" />
              </div>
            </button>
          )
        })}
      </div>
      {openAt !== null && (
        <ToolImageLightbox
          entries={entries}
          initialIndex={openAt}
          onClose={() => setOpenAt(null)}
          onOpenStep={onOpenStep}
        />
      )}
    </>
  )
})
