// Shared view status pills & connection state (extracted from App.tsx to keep component imports cycle-free).
import { useEffect, useState, useSyncExternalStore } from "react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import type { Message } from "@/lib/chat-types"

const READING = "log.reading"
let updatePending = false
const updated = new Set<() => void>()

export const ownBuild = () =>
  document.querySelector<HTMLScriptElement>('script[type=module][src*="/assets/index-"]')?.src

export function reload() {
  try {
    const scrolls = [...document.querySelectorAll<HTMLElement>("[data-scroll][data-reading]")].map((e) => e.scrollTop)
    if (scrolls.some((y) => y > 0)) sessionStorage.setItem(READING, JSON.stringify({ hash: location.hash, scrolls }))
  } catch {}
  location.reload()
}

;(function restoreReading() {
  let saved: { hash: string; scrolls: number[] } | undefined
  try {
    saved = JSON.parse(sessionStorage.getItem(READING) ?? "null") ?? undefined
    sessionStorage.removeItem(READING)
  } catch {}
  if (!saved || saved.hash !== location.hash) return
  const until = Date.now() + 8000
  const tick = () => {
    const els = [...document.querySelectorAll<HTMLElement>("[data-scroll][data-reading]")]
    const done = els.length >= saved.scrolls.length && saved.scrolls.every((y, i) => y === 0 || (els[i].scrollHeight - els[i].clientHeight >= y && ((els[i].scrollTop = y), true)))
    if (!done && Date.now() < until) window.setTimeout(tick, 250)
  }
  window.setTimeout(tick, 250)
})()

export function requestReload(targetBuild?: string) {
  const own = ownBuild()
  if (targetBuild && own && own.endsWith(targetBuild)) return
  if (updatePending) return
  updatePending = true
  updated.forEach((fn) => fn())
}

function useUpdatePending() {
  return useSyncExternalStore(
    (on) => {
      updated.add(on)
      return () => void updated.delete(on)
    },
    () => updatePending,
  )
}

export function UpdatePill({ inline }: { inline?: boolean }) {
  const pending = useUpdatePending()
  if (!pending) return null
  return (
    <Button
      variant="outline"
      onClick={reload}
      className={cn(
        inline ? "mx-auto mb-2 flex" : "absolute top-full left-1/2 mt-2 -translate-x-1/2",
        "h-auto animate-in rounded-full bg-background px-3 py-1 text-xs font-normal text-muted-foreground shadow-md fade-in hover:bg-background dark:border-border dark:bg-background dark:hover:bg-background",
      )}
    >
      Updated · tap to reload
    </Button>
  )
}

let streamUp = false
const streamWatchers = new Set<() => void>()

export const setStreamUp = (up: boolean) => {
  if (up === streamUp) return
  streamUp = up
  streamWatchers.forEach((w) => w())
}

export const useConnected = () =>
  useSyncExternalStore(
    (w) => (streamWatchers.add(w), () => void streamWatchers.delete(w)),
    () => streamUp,
  )

export function Offline({ connected, inline }: { connected: boolean; inline?: boolean }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (connected) return setShown(false)
    const t = setTimeout(() => setShown(true), 1500)
    return () => clearTimeout(t)
  }, [connected])
  if (!shown) return null
  return (
    <div
      role="status"
      className={cn(
        "animate-in rounded-full bg-muted px-3 py-1 text-note whitespace-nowrap text-muted-foreground shadow-sm fade-in slide-in-from-top-1",
        inline ? "mx-auto mb-2 w-fit" : "absolute top-full left-1/2 mt-2 -translate-x-1/2",
      )}
    >
      Can't reach log · reconnecting…
    </div>
  )
}

export type Step = { name: string; summary: string; at?: number }

export function currentStep(messages: Message[]): Step | undefined {
  const last = [...messages].reverse().find((m) => m.role === "assistant")
  const tool = last?.tools?.at(-1)
  return tool && !last?.stopped ? { name: tool.name, summary: tool.summary, at: last?.at } : undefined
}

/** Time since `at`, ticking each second ("12s", "3m 4s"); empty when there is no start. */
export function useElapsed(at?: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (at === undefined) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [at])
  if (at === undefined) return ""
  const s = Math.max(0, Math.round((now - at) / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

// What log is doing, on one slim line: the step (or "thinking"), its summary cut to fit, and the time it has run.
// Standalone uses (the server row in log's card); a chat docks the same status in its Composer's busy bar instead.
export function StepLine({ busy, step, className }: { busy: boolean; step?: Step; className?: string }) {
  const elapsed = useElapsed(busy ? step?.at : undefined)
  if (!busy) return null
  return (
    <div
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-[var(--visual-composer-inner-radius,6px)] border px-2.5 py-1 text-note [[data-visual-density=compact]_&]:px-2 [[data-visual-density=compact]_&]:py-0.5",
        className,
      )}
      data-step-line
    >
      <span className="shrink-0 font-medium">{step ? step.name : "thinking"}</span>
      {step?.summary && <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{step.summary}</span>}
      {elapsed && <span className="ml-auto shrink-0 pl-1 text-xs text-muted-foreground tabular-nums">{elapsed}</span>}
    </div>
  )
}
