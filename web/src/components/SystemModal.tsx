// Unified System shell: Settings (Log's single config via CardBody, zero parallel store), Global Memory & Context,
// Workers (operational cels & runs), and the generic Design Kit (tokens, primitives, thread wardrobe, runtime switches).
// Legacy hashes (#system, #memory, #sheet, #sheet/<cel>) all route cleanly here.
import { lazy, Suspense, useEffect, useState } from "react"
import { Brain, LayoutGrid, Palette, SlidersHorizontal } from "lucide-react"
import type { Step } from "@/components/ChatChrome"
import type { MarkdownSetup } from "@/components/FileViewer"
import { Modal } from "@/components/Modal"
import { MemoryModal } from "@/components/MemoryModal"
import { MemoryNav } from "@/components/nav/MemoryNav"
import { navOn } from "@/components/nav/flag"
import { CardBody } from "@/components/settings/CardBody"
import { SystemIcon } from "@/components/systems"
import type { CelTarget } from "@/lib/cels"
import { useMobile } from "@/lib/mobile"
import type { SystemTab } from "@/lib/modals"
import type { Topic } from "@/lib/teach"
import { cn } from "@/lib/utils"

const SheetViewer = lazy(() => import("@/components/Sheet"))
const UiStudio = lazy(() => import("@/components/UiStudio"))

const TABS: { id: SystemTab; label: string; short: string; Icon: typeof SlidersHorizontal; lesson: Topic }[] = [
  { id: "settings", label: "Settings", short: "Settings", Icon: SlidersHorizontal, lesson: "log" },
  { id: "memory", label: "Memory", short: "Memory", Icon: Brain, lesson: "memory" },
  { id: "workers", label: "Workers", short: "Workers", Icon: LayoutGrid, lesson: "workers" },
  { id: "design", label: "Design Kit", short: "Design", Icon: Palette, lesson: "ui" },
]

export function SystemModal({
  initialTab = "settings",
  cel,
  connected,
  busy,
  step,
  md,
  send,
  onClose,
}: {
  initialTab?: SystemTab
  cel?: CelTarget
  connected: boolean
  busy: boolean
  step?: Step
  md: MarkdownSetup
  send: (text: string) => Promise<unknown>
  onClose: () => void
}) {
  const mobile = useMobile()
  const [tab, setTab] = useState<SystemTab>(initialTab)
  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const active = TABS.find((t) => t.id === tab) ?? TABS[0]

  const switcher = (
    <div
      role="tablist"
      aria-label="System views"
      data-system-tabs
      className={cn(
        "inline-flex items-center rounded-lg border bg-muted/40 p-0.5",
        mobile && "grid w-full grid-cols-4",
      )}
    >
      {TABS.map(({ id, label, short, Icon }) => {
        const on = tab === id
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={on}
            data-system-tab-btn={id}
            onClick={() => setTab(id)}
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
    </div>
  )

  return (
    <Modal
      wide
      fill
      title="System"
      icon={<SystemIcon name="System" />}
      lesson={active.lesson}
      actions={!mobile ? switcher : undefined}
      under={mobile ? <div className="px-1 pb-1">{switcher}</div> : undefined}
      onClose={onClose}
      data-modal={tab === "memory" ? "memory" : tab === "workers" ? "sheet" : "system"}
      data-system-tab={tab}
    >
      {tab === "settings" ? (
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
      ) : tab === "workers" ? (
        <Suspense fallback={<div className="grid h-40 place-items-center text-xs text-muted-foreground">Loading Workers…</div>}>
          <SheetViewer target={{ cel }} onClose={onClose} embedded />
        </Suspense>
      ) : (
        <Suspense fallback={<div className="grid h-40 place-items-center text-xs text-muted-foreground">Loading Design Kit…</div>}>
          <UiStudio embedded />
        </Suspense>
      )}
    </Modal>
  )
}
