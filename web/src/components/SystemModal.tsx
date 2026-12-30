// Unified System shell: Settings (Log's single config via CardBody, zero parallel store, the workers' config
// included), Global Memory & Context, and the generic Design Kit (tokens, primitives, thread wardrobe, runtime
// switches). Legacy #memory routes here; the live workers and their terminals are in Plex (components/PlexModal),
// where #sheet and #system/workers now go. A live System thread (SystemThreadPane) docks on the left on desktop (Thread
// toggle, kept in view state) and is a fourth tab on mobile; #system/thread opens with it showing.
import { lazy, Suspense, useEffect, useMemo, useState } from "react"
import { Brain, MessageSquare, Palette, SlidersHorizontal } from "lucide-react"
import { useArtifactCatalog, useArtifactThread } from "@/components/ArtifactCard"
import type { Step } from "@/components/ChatChrome"
import type { MarkdownSetup } from "@/components/FileViewer"
import { Modal } from "@/components/Modal"
import { MemoryModal } from "@/components/MemoryModal"
import { MemoryNav } from "@/components/nav/MemoryNav"
import { navOn } from "@/components/nav/flag"
import { CardBody } from "@/components/settings/CardBody"
import { SystemThreadPane, systemThreadIds, systemThreadTargets } from "@/components/SystemThreadPane"
import { SystemIcon } from "@/components/systems"
import { useMobile } from "@/lib/mobile"
import { useModals, type SystemTab } from "@/lib/modals"
import type { Topic } from "@/lib/teach"
import { cn } from "@/lib/utils"
import { useView } from "@/lib/view"

const UiStudio = lazy(() => import("@/components/UiStudio"))

type WorkTab = Exclude<SystemTab, "thread">
const workTab = (t: SystemTab): WorkTab => (t === "thread" ? "settings" : t)

const TABS: { id: WorkTab; label: string; short: string; Icon: typeof SlidersHorizontal; lesson: Topic }[] = [
  { id: "settings", label: "Settings", short: "Settings", Icon: SlidersHorizontal, lesson: "log" },
  { id: "memory", label: "Memory", short: "Memory", Icon: Brain, lesson: "memory" },
  { id: "design", label: "Design Kit", short: "Design", Icon: Palette, lesson: "ui" },
]

export function SystemModal({
  initialTab = "settings",
  connected,
  busy,
  step,
  md,
  send,
  onClose,
}: {
  initialTab?: SystemTab
  connected: boolean
  busy: boolean
  step?: Step
  md: MarkdownSetup
  send: (text: string) => Promise<unknown>
  onClose: () => void
}) {
  const mobile = useMobile()
  const [tab, setTab] = useState<WorkTab>(workTab(initialTab))
  const [threadOpen, setThreadOpen] = useView<boolean>("system.thread.open", true)
  const [mobileThreadOpen, setMobileThreadOpen] = useState(initialTab === "thread")
  useEffect(() => {
    setTab(workTab(initialTab))
    if (initialTab === "thread") {
      setThreadOpen(true)
      setMobileThreadOpen(true)
    }
  }, [initialTab, setThreadOpen])

  const threadIds = useMemo(systemThreadIds, [])
  const threadIdList = useMemo(() => systemThreadTargets(threadIds).map((t) => threadIds[t]), [threadIds])
  const hasThread = threadIdList.length > 0
  const { open: streamingId } = useArtifactCatalog()
  const streamingThread = useArtifactThread()
  const threadBusy =
    streamingId != null && threadIdList.includes(streamingId) && streamingThread.live.busy

  const modalStack = useModals()
  const topKind = modalStack[modalStack.length - 1]?.modal.kind
  const isTop = topKind === "system" || topKind === "memory"
  const threadVisible = hasThread && (mobile ? mobileThreadOpen : threadOpen)
  const threadStreamActive = isTop && threadVisible

  const active = TABS.find((t) => t.id === tab) ?? TABS[0]

  const threadBtn =
    !mobile && hasThread ? (
      <button
        type="button"
        data-system-thread-toggle
        aria-pressed={threadOpen}
        onClick={() => setThreadOpen(!threadOpen)}
        title={threadOpen ? "Hide System thread" : "Show System thread"}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
          threadOpen
            ? "border-foreground/30 bg-background text-foreground shadow-xs"
            : "border-border/90 bg-muted/40 text-muted-foreground hover:border-foreground/40 hover:bg-muted hover:text-foreground",
        )}
      >
        <MessageSquare className="size-3.5 shrink-0" />
        <span>Thread</span>
        {threadBusy && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />}
      </button>
    ) : undefined

  const switcher = (
    <div
      role="tablist"
      aria-label="System views"
      data-system-tabs
      className={cn(
        "inline-flex items-center rounded-lg border bg-muted/40 p-0.5",
        mobile && (hasThread ? "grid w-full grid-cols-4" : "grid w-full grid-cols-3"),
      )}
    >
      {TABS.map(({ id, label, short, Icon }) => {
        const on = (!mobile || !mobileThreadOpen) && tab === id
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={on}
            data-system-tab-btn={id}
            onClick={() => {
              setTab(id)
              setMobileThreadOpen(false)
            }}
            className={cn(
              "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-colors",
              mobile ? "h-8 px-1" : "h-7 px-2.5",
              on ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span className="truncate">{mobile ? short : label}</span>
          </button>
        )
      })}
      {mobile && hasThread && (
        <button
          type="button"
          role="tab"
          aria-selected={mobileThreadOpen}
          data-system-tab-btn="thread"
          onClick={() => setMobileThreadOpen(true)}
          className={cn(
            "inline-flex h-8 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1 text-xs transition-colors",
            mobileThreadOpen ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <MessageSquare className="size-3.5 shrink-0" />
          <span className="truncate">Thread</span>
          {threadBusy && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />}
        </button>
      )}
    </div>
  )

  const workspace =
    tab === "settings" ? (
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
        <div className="mx-auto w-full max-w-2xl">
          <CardBody connected={connected} busy={busy} step={step} inSystem />
        </div>
      </div>
    ) : tab === "memory" ? (
      navOn ? (
        <MemoryNav md={md} send={send} onClose={onClose} embedded />
      ) : (
        <MemoryModal md={md} send={send} onClose={onClose} />
      )
    ) : (
      <Suspense fallback={<div className="grid h-40 place-items-center text-xs text-muted-foreground">Loading Design Kit…</div>}>
        <UiStudio embedded />
      </Suspense>
    )

  return (
    <Modal
      wide
      fill
      title="System"
      icon={<SystemIcon name="System" />}
      lesson={active.lesson}
      actions={
        !mobile ? (
          <div className="flex items-center gap-2">
            {threadBtn}
            {switcher}
          </div>
        ) : undefined
      }
      under={mobile ? <div className="px-1 pb-1">{switcher}</div> : undefined}
      onClose={onClose}
      data-modal={tab === "memory" ? "memory" : "system"}
      data-system-tab={tab}
    >
      {mobile ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-system-workspace="mobile">
          <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", threadVisible && "hidden")}>{workspace}</div>
          {hasThread && (
            <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden", !threadVisible && "hidden")} data-system-thread-pane>
              <SystemThreadPane tab={tab} streamActive={threadStreamActive} />
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden" data-system-workspace="desktop">
          {threadVisible && (
            <aside
              aria-label="System thread"
              data-system-thread-pane
              className="flex w-[clamp(320px,31%,420px)] shrink-0 flex-col border-r bg-background/60"
            >
              <SystemThreadPane tab={tab} streamActive={threadStreamActive} onCollapse={() => setThreadOpen(false)} />
            </aside>
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{workspace}</div>
        </div>
      )}
    </Modal>
  )
}
