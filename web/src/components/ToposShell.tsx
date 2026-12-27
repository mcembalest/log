// First-class Topos shell: direct access to Log's whole multithread space across four lenses:
// Topology (default: rooms as regions around Main, real cross-room arrows and overlaps, local chart φ of a region),
// Timeline (#topos/timeline, formerly #topos/sheaf: live thread-map with conversation stalks, worker spurs and
// delivery states), Files (Finder-style room & artifact browser), and Explorer (Universe, Threads, Almanac, Tape).
// Remembers the user's last lens on #topos; preserves #artifacts (Files) and #explorer (Explorer).
import { lazy, Suspense, useEffect, useState } from "react"
import { Compass, FolderTree, Network, Waypoints } from "lucide-react"
import { Modal } from "@/components/Modal"
import { SystemIcon } from "@/components/systems"
import { ArtifactsNav } from "@/components/nav/ArtifactsNav"
import { useMobile } from "@/lib/mobile"
import type { ToposTab } from "@/lib/modals"
import type { Topic } from "@/lib/teach"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"

const ToposDiagram = lazy(() => import("@/components/explorer/ToposDiagram").then((m) => ({ default: m.ToposDiagram })))
const SheafView = lazy(() => import("@/components/explorer/SheafView").then((m) => ({ default: m.SheafView })))
const ExplorerLesson = lazy(() => import("@/components/teach/explorer"))

const TABS: { id: ToposTab; label: string; Icon: typeof Waypoints; lesson: Topic }[] = [
  { id: "topology", label: "Topology", Icon: Network, lesson: "explorer" },
  { id: "timeline", label: "Timeline", Icon: Waypoints, lesson: "explorer" },
  { id: "files", label: "Files", Icon: FolderTree, lesson: "artifacts" },
  { id: "explorer", label: "Explorer", Icon: Compass, lesson: "explorer" },
]

const isTab = (v: string | undefined): v is ToposTab => v === "files" || v === "topology" || v === "timeline" || v === "explorer"
const DEFAULT_TAB: ToposTab = "topology"

export function ToposShell({
  initialTab,
  onClose,
}: {
  initialTab?: ToposTab
  onClose: () => void
}) {
  const mobile = useMobile()
  // "topos.lens" (not the old "topos.tab", whose remembered "sheaf" was just the previous default): Topology leads.
  const [savedTab, setSavedTab] = useView<string>("topos.lens", DEFAULT_TAB)
  const fallback: ToposTab = isTab(savedTab) ? savedTab : DEFAULT_TAB
  const [tab, setTab] = useState<ToposTab>(initialTab ?? fallback)

  useEffect(() => {
    if (initialTab) setTab(initialTab)
    else setTab(isTab(savedTab) ? savedTab : DEFAULT_TAB)
  }, [initialTab, savedTab])

  const pick = (next: ToposTab) => {
    setTab(next)
    setSavedTab(next)
  }

  const active = TABS.find((t) => t.id === tab) ?? TABS[0]

  const switcher = (
    <div
      role="tablist"
      aria-label="Topos lenses"
      data-topos-tabs
      className={cn(
        "inline-flex items-center rounded-lg border bg-muted/40 p-0.5",
        mobile && "grid w-full grid-cols-4",
      )}
    >
      {TABS.map(({ id, label, Icon }) => {
        const on = tab === id
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={on}
            data-topos-tab-btn={id}
            onClick={() => pick(id)}
            className={cn(
              "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-xs transition-colors",
              mobile ? "h-8" : "h-7",
              on ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span>{label}</span>
          </button>
        )
      })}
    </div>
  )

  return (
    <Modal
      wide
      fill
      title="Topos"
      icon={<SystemIcon name="Topos" />}
      lesson={active.lesson}
      actions={!mobile ? switcher : undefined}
      under={mobile ? <div className="px-1 pb-1">{switcher}</div> : undefined}
      onClose={onClose}
      data-modal={tab === "files" ? "artifacts" : "topos"}
      data-topos-tab={tab}
    >
      {tab === "files" ? (
        <ArtifactsNav onClose={onClose} embedded />
      ) : tab === "topology" ? (
        <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Topology…</div>}>
          <ToposDiagram />
        </Suspense>
      ) : tab === "timeline" ? (
        <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Timeline…</div>}>
          <SheafView />
        </Suspense>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6">
          <div className="mx-auto w-full max-w-6xl">
            <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Explorer…</div>}>
              <ExplorerLesson />
            </Suspense>
          </div>
        </div>
      )}
    </Modal>
  )
}
