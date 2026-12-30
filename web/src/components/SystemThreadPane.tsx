// Embedded live System thread docked beside the #system workspace (Settings, Memory, Design Kit), the same pattern as
// TodosThreadPane inside ToposShell. It follows the open tab's organ (Settings: Log, Memory: Memory, Design Kit: UI)
// until the user picks a target in the header switcher, then stays on that pick.
import { useEffect, useMemo, useState } from "react"
import { ArrowUpRight, MessageSquare, PanelLeftClose } from "lucide-react"
import { openArtifact, setInlineArtifact, useArtifactCatalog, useArtifactThread } from "@/components/ArtifactCard"
import { OwnerThread } from "@/components/nav/Thread"
import { MAIN, organ } from "@/lib/instance"
import type { SystemTab } from "@/lib/modals"
import { cn } from "@/lib/utils"

export type SystemThreadTarget = "log" | "memory" | "ui"
export type SystemThreadIds = Record<SystemThreadTarget, number>

export const SYSTEM_THREAD_LABEL: Record<SystemThreadTarget, string> = { log: "Log", memory: "Memory", ui: "UI" }
const ORDER: SystemThreadTarget[] = ["log", "memory", "ui"]
const TAB_TARGET: Record<SystemTab, SystemThreadTarget> = { settings: "log", memory: "memory", design: "ui", thread: "log" }

const usable = (id: number) => Number.isInteger(id) && id > MAIN

// The thread the pane shows: the user's pick if it has a thread, else the tab's organ, else Log, else the first organ
// that has one.
export function resolveSystemThreadTarget({
  tab,
  pinned,
  ids,
}: {
  tab: SystemTab
  pinned: SystemThreadTarget | null
  ids: SystemThreadIds
}): { target: SystemThreadTarget; id: number } {
  if (pinned && usable(ids[pinned])) return { target: pinned, id: ids[pinned] }
  const byTab = TAB_TARGET[tab] ?? "log"
  if (usable(ids[byTab])) return { target: byTab, id: ids[byTab] }
  const target = usable(ids.log) ? "log" : (systemThreadTargets(ids)[0] ?? "log")
  return { target, id: ids[target] }
}

// The targets the switcher offers: each with a thread of its own, one per distinct id.
export function systemThreadTargets(ids: SystemThreadIds): SystemThreadTarget[] {
  const seen = new Set<number>()
  return ORDER.filter((t) => {
    const id = ids[t]
    if (!usable(id) || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

export const systemThreadIds = (): SystemThreadIds => ({ log: organ("log"), memory: organ("memory"), ui: organ("ui") })

export function SystemThreadPane({
  tab,
  streamActive,
  onCollapse,
}: {
  tab: SystemTab
  streamActive: boolean
  onCollapse?: () => void
}) {
  const ids = useMemo(systemThreadIds, [])
  const targets = useMemo(() => systemThreadTargets(ids), [ids])
  const [pinned, setPinned] = useState<SystemThreadTarget | null>(null)

  const { target, id: activeThreadId } = useMemo(() => resolveSystemThreadTarget({ tab, pinned, ids }), [tab, pinned, ids])

  const canStream = usable(activeThreadId)
  useEffect(() => {
    if (!streamActive || !canStream) {
      setInlineArtifact(undefined, "system")
      return
    }
    setInlineArtifact(activeThreadId, "system")
    return () => setInlineArtifact(undefined, "system")
  }, [activeThreadId, canStream, streamActive])

  const { open } = useArtifactCatalog()
  const thread = useArtifactThread()
  const isBusy = open === activeThreadId && thread.live.busy

  if (!canStream) {
    return (
      <div
        className="flex h-full min-h-0 flex-col items-center justify-center p-4 text-center text-xs text-muted-foreground"
        data-system-thread-unavailable
      >
        System thread is unavailable in this build.
      </div>
    )
  }

  const label = SYSTEM_THREAD_LABEL[target]

  const head = (
    <div className="flex w-full min-w-0 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <MessageSquare className="size-3.5 shrink-0 text-foreground/75" />
        <span className="truncate font-medium text-foreground" data-system-thread-name>
          {label}
        </span>
        {isBusy && (
          <span
            aria-label="Working"
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
            data-system-thread-busy
          />
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {targets.length > 1 && (
          <div
            role="group"
            aria-label="Thread target"
            className="inline-flex items-center rounded-md border bg-muted/40 p-0.5 text-[11px]"
            data-system-thread-target
          >
            {targets.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={target === t}
                onClick={() => setPinned(t)}
                data-system-thread-pick={t}
                className={cn(
                  "cursor-pointer rounded px-1.5 py-0.5 transition-colors",
                  target === t ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {SYSTEM_THREAD_LABEL[t]}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => openArtifact(activeThreadId)}
          title="Open full thread"
          aria-label="Open full thread"
          data-system-thread-open-full
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowUpRight className="size-3.5" />
        </button>
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            title="Hide System thread"
            aria-label="Hide System thread"
            data-system-thread-hide
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <PanelLeftClose className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-system-thread-root={activeThreadId}>
      <OwnerThread
        key={activeThreadId}
        owner={activeThreadId}
        head={head}
        emptyText={`Talk to ${label}: ask about this view, or have it change settings, memory or design.`}
      />
    </div>
  )
}
