// Unified preview trigger & card across all filesystem and organ lists (Library, Artifacts, FileViewer, Memory).
// Mouse: snappy HoverCard with warm-switch timing (220ms cold, 55ms while gliding across sibling items), dismissed
// immediately on click or scroll. Touch: 450ms long press opens the same preview in a bottom Drawer with Open.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { Slot } from "radix-ui"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerFooter, DrawerTitle } from "@/components/ui/drawer"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { iconToneBg, type IconTone } from "@/components/FileIcon"
import { cn } from "@/lib/utils"

const HOVER = "(hover: hover)"
const useHover = () =>
  useSyncExternalStore(
    (l) => {
      const q = matchMedia(HOVER)
      q.addEventListener("change", l)
      return () => q.removeEventListener("change", l)
    },
    () => matchMedia(HOVER).matches,
  )

const COLD_DELAY_MS = 220
const WARM_DELAY_MS = 55
const WARM_WINDOW_MS = 650
const CLOSE_DELAY_MS = 85
const PRESS_MS = 450
const SLOP = 8

let lastPreviewActiveAt = 0

export function PeekTrigger({
  title,
  peek,
  onOpen,
  side = "right",
  alignOffset = 0,
  disabled,
  dataAttr = "data-nav-hover",
  children,
}: {
  title: string
  peek: () => ReactNode
  onOpen: () => void
  side?: "right" | "left" | "top" | "bottom"
  alignOffset?: number
  disabled?: boolean
  dataAttr?: "data-nav-hover" | "data-artifact-hover"
  children: React.ReactElement
}) {
  const [drawer, setDrawer] = useState(false)
  const [card, setCard] = useState(false)
  const [delay, setDelay] = useState(COLD_DELAY_MS)
  const hover = useHover()
  const press = useRef<{ x: number; y: number; timer: number; fired: boolean }>(undefined)
  const cancel = () => {
    if (press.current) clearTimeout(press.current.timer)
    if (press.current && !press.current.fired) press.current = undefined
  }
  useEffect(() => {
    const onScroll = () => {
      cancel()
      setCard(false)
    }
    window.addEventListener("scroll", onScroll, true)
    return () => window.removeEventListener("scroll", onScroll, true)
  }, [])
  if (disabled) return children
  if (hover) {
    const hoverProps = dataAttr === "data-artifact-hover" ? { "data-artifact-hover": "" } : { "data-nav-hover": "" }
    return (
      <HoverCard
        openDelay={delay}
        closeDelay={CLOSE_DELAY_MS}
        open={card}
        onOpenChange={(open) => {
          setCard(open)
          if (open) lastPreviewActiveAt = Date.now()
          else lastPreviewActiveAt = Date.now()
        }}
      >
        <HoverCardTrigger
          asChild
          onPointerEnter={() => {
            const warm = Date.now() - lastPreviewActiveAt < WARM_WINDOW_MS
            setDelay(warm ? WARM_DELAY_MS : COLD_DELAY_MS)
          }}
          onClickCapture={() => setCard(false)}
        >
          {children}
        </HoverCardTrigger>
        <HoverCardContent
          side={side}
          align="start"
          alignOffset={alignOffset}
          sideOffset={8}
          collisionPadding={16}
          className="w-80 border-border/80 p-3 shadow-xl ring-1 ring-black/5 dark:ring-white/5"
          {...hoverProps}
        >
          {peek()}
        </HoverCardContent>
      </HoverCard>
    )
  }
  const touch = {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType !== "touch") return
      const p = { x: e.clientX, y: e.clientY, fired: false, timer: 0 }
      p.timer = window.setTimeout(() => {
        p.fired = true
        setDrawer(true)
      }, PRESS_MS)
      press.current = p
    },
    onPointerMove: (e: React.PointerEvent) => {
      const p = press.current
      if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onContextMenu: (e: React.MouseEvent) => {
      if (press.current) e.preventDefault()
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (!press.current?.fired) return
      press.current = undefined
      e.preventDefault()
      e.stopPropagation()
    },
  }
  return (
    <>
      <Slot.Root {...touch} className="select-none [-webkit-touch-callout:none]">
        {children}
      </Slot.Root>
      <Drawer open={drawer} onOpenChange={(o) => (setDrawer(o), o || (press.current = undefined))}>
        <DrawerContent data-nav-drawer>
          <DrawerTitle className="sr-only">{title}</DrawerTitle>
          <div className="px-4 pt-2">{peek()}</div>
          <DrawerFooter>
            <Button
              onClick={() => {
                setDrawer(false)
                onOpen()
              }}
              data-nav-drawer-open
            >
              Open
            </Button>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </>
  )
}

export function PeekCard({
  icon,
  tone = "slate",
  title,
  pill,
  meta,
  box,
  foot,
  serif,
}: {
  icon: ReactNode
  tone?: IconTone
  title: string
  pill?: ReactNode
  meta: string
  box: ReactNode
  foot?: ReactNode
  serif?: boolean
}) {
  return (
    <div className="flex flex-col gap-2.5" data-nav-preview>
      <div className="flex items-start gap-2.5">
        <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", iconToneBg(tone))}>{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className={serif ? "line-clamp-2 font-serif text-sm font-medium leading-snug" : "truncate text-sm font-medium"}>{title}</span>
            {pill}
          </div>
          <div className="truncate text-xs text-muted-foreground">{meta}</div>
        </div>
      </div>
      <div className="relative h-40 overflow-hidden rounded-md border bg-background">{box}</div>
      {foot}
    </div>
  )
}

export const Fade = () => <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-background to-transparent" />

// The first `max` characters of a file, without reading the rest (a book's text twin can be megabytes).
const heads = new Map<string, Promise<string>>()
export function headOf(url: string, max = 2000): Promise<string> {
  if (!heads.has(url)) {
    const p = (async () => {
      const r = await fetch(url)
      if (!r.ok || !r.body) throw new Error(String(r.status))
      const reader = r.body.getReader()
      const dec = new TextDecoder()
      let out = ""
      while (out.length < max) {
        const { done, value } = await reader.read()
        if (done) break
        out += dec.decode(value, { stream: true })
      }
      reader.cancel().catch(() => {})
      return out.slice(0, max)
    })()
    p.catch(() => heads.delete(url))
    heads.set(url, p)
  }
  return heads.get(url)!
}

export function useHead(url: string | undefined, max?: number) {
  const [v, setV] = useState<string | null>()
  useEffect(() => {
    let live = true
    setV(undefined)
    if (!url) return setV(null)
    headOf(url, max).then(
      (t) => live && setV(t),
      () => live && setV(null),
    )
    return () => {
      live = false
    }
  }, [url, max])
  return v
}

export const ago = (t: number) => {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}
