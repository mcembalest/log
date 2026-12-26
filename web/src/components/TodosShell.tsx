// Unified Todos shell (topos — the place where threads exist): Plan (todos & gates), Rooms (artifacts & rooms),
// and Explorer (live topology across Universe, Almanac, Tape and Threads). Legacy hashes (#todos, #artifacts,
// #explorer) all land on the matching tab with zero lost functionality.
import { lazy, Suspense, useEffect, useState } from "react"
import { Compass, ListTodo, Shapes } from "lucide-react"
import { Modal } from "@/components/Modal"
import { SystemIcon } from "@/components/systems"
import { ArtifactsNav } from "@/components/nav/ArtifactsNav"
import type { Todo } from "@/components/TodoModal"
import { gatesOf, overdueOf, TodosBody } from "@/components/TodosList"
import { useMobile } from "@/lib/mobile"
import type { TodosTab } from "@/lib/modals"
import type { Topic } from "@/lib/teach"
import { cn } from "@/lib/utils"

const ExplorerLesson = lazy(() => import("@/components/teach/explorer"))

const TABS: { id: TodosTab; label: string; Icon: typeof ListTodo; lesson: Topic }[] = [
  { id: "plan", label: "Plan", Icon: ListTodo, lesson: "todos" },
  { id: "rooms", label: "Rooms", Icon: Shapes, lesson: "artifacts" },
  { id: "explorer", label: "Explorer", Icon: Compass, lesson: "explorer" },
]

export function TodosShell({
  todos,
  initialTab = "plan",
  onClose,
}: {
  todos: Todo[]
  initialTab?: TodosTab
  onClose: () => void
}) {
  const mobile = useMobile()
  const [tab, setTab] = useState<TodosTab>(initialTab)
  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const gates = gatesOf(todos).length + overdueOf(todos).filter((t) => !gatesOf([t]).length).length
  const active = TABS.find((t) => t.id === tab) ?? TABS[0]

  const switcher = (
    <div
      role="tablist"
      aria-label="Todos views"
      data-todos-tabs
      className={cn(
        "inline-flex items-center rounded-lg border bg-muted/40 p-0.5",
        mobile && "grid w-full grid-cols-3",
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
            data-todos-tab-btn={id}
            onClick={() => setTab(id)}
            className={cn(
              "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 text-xs transition-colors",
              mobile ? "h-8" : "h-7",
              on ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5 shrink-0" />
            <span>{label}</span>
            {id === "plan" && gates > 0 && (
              <span className="grid h-4 min-w-4 place-items-center rounded-full bg-amber-500 px-1 text-[10px] leading-none font-semibold text-white tabular-nums">
                {gates}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )

  return (
    <Modal
      wide
      fill
      title="Todos"
      icon={<SystemIcon name="Todos" />}
      lesson={active.lesson}
      actions={!mobile ? switcher : undefined}
      under={mobile ? <div className="px-1 pb-1">{switcher}</div> : undefined}
      onClose={onClose}
      data-modal={tab === "rooms" ? "artifacts" : "todos"}
      data-todos-tab={tab}
    >
      {tab === "plan" ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto w-full max-w-3xl">
            <TodosBody todos={todos} />
          </div>
        </div>
      ) : tab === "rooms" ? (
        <ArtifactsNav onClose={onClose} embedded />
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
