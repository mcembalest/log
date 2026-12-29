// Unified Todos ⟲ Topos shell: one surface with a playful π-rotation flip (`to[d ⟲ p]os`) between:
// - `todos` face: fast, zero-friction commitment & gate queue (TodosBody; zero heavy-graph fetches until flipped)
// - `topos` face: 3 structural/temporal lenses — Organigram (unified Live Organigram + Mesh membrane + Obligations + Overlaps),
//   Timeweave (#topos/timeweave, stalks & delivery curves), and Timewire (#topos/timewire, 4D braided cable history),
//   plus an optional Almanac broadsheet drill-in. Files lives directly on its own sidebar icon (#files / ArtifactsNav).
import { type CSSProperties, lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react"
import { ArrowLeft, Cable, FolderTree, LayoutGrid, MessageSquare, Network, Waypoints } from "lucide-react"
import { resolvePlace } from "@/components/ActivePlacesStrip"
import { useArtifactCatalog, useArtifactThread } from "@/components/ArtifactCard"
import { useTodosLive } from "@/components/HoldupLine"
import { Modal } from "@/components/Modal"
import { SystemIcon } from "@/components/systems"
import { badgeItemsOf, todosLiveKey } from "@/components/TodosList"
import { TodosBoundaryBoard } from "@/components/todos/TodosBoundaryBoard"
import { TodosThreadPane } from "@/components/todos/TodosThreadPane"
import type { Todo } from "@/components/TodoModal"
import { ToFlipSwitch, type TodosToposFace } from "@/components/ToFlipWord"
import { CANONICAL_ORGAN_NAMES } from "@/components/explorer/mesh-layout"
import type { SharedTimeFocus } from "@/components/explorer/TimewireView"
import { MAIN, organ } from "@/lib/instance"
import { useMobile } from "@/lib/mobile"
import { logLayoutCssVars, useLogLayout } from "@/lib/use-log-layout"
import { navigateTop, openModal, replaceTop, useModals, type ToposFocus, type ToposTab } from "@/lib/modals"
import type { Topic } from "@/lib/teach"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"

const OrganigramView = lazy(() => import("@/components/explorer/OrganigramView").then((m) => ({ default: m.OrganigramView })))
const SheafView = lazy(() => import("@/components/explorer/SheafView").then((m) => ({ default: m.SheafView })))
const TimewireView = lazy(() => import("@/components/explorer/TimewireView").then((m) => ({ default: m.TimewireView })))
const ExplorerLesson = lazy(() => import("@/components/teach/explorer"))

type ToposLens = Exclude<ToposTab, "almanac" | "files">

const TABS: { id: ToposLens; label: string; Icon: typeof Waypoints; lesson: Topic }[] = [
  { id: "organigram", label: "Organigram", Icon: Network, lesson: "explorer" },
  { id: "timeweave", label: "Timeweave", Icon: Waypoints, lesson: "explorer" },
  { id: "timewire", label: "Timewire", Icon: Cable, lesson: "explorer" },
]

const normalizeLens = (v: string | undefined): ToposLens | undefined => {
  if (v === "organigram" || v === "timeweave" || v === "timewire") return v
  if (v === "timeline" || v === "sheaf") return "timeweave"
  if (v === "timetube") return "timewire"
  return undefined
}

const isLens = (v: string | undefined): v is ToposLens =>
  v === "organigram" || v === "timeweave" || v === "timewire"

const DEFAULT_TAB: ToposLens = "organigram"

const buildOrganLabelMap = (): Map<number, string> => {
  const map = new Map<number, string>([[1, "Main"]])
  const organs = (globalThis as { __log?: { organs?: Partial<Record<string, number>> } }).__log?.organs ?? {}
  for (const [role, id] of Object.entries(organs)) {
    if (typeof id === "number" && Number.isInteger(id) && id > 0) {
      map.set(id, CANONICAL_ORGAN_NAMES[role] ?? role[0].toUpperCase() + role.slice(1))
    }
  }
  return map
}

export function ToposShell({
  todos,
  send,
  initialFace = "topos",
  initialTab,
  initialFocus,
  initialRoomId,
  initialTodosRoomId,
  onClose,
}: {
  todos: Todo[]
  send?: (text: string) => Promise<unknown>
  initialFace?: TodosToposFace
  initialTab?: ToposTab
  initialFocus?: ToposFocus
  initialRoomId?: number
  initialTodosRoomId?: number
  onClose: () => void
}) {
  const mobile = useMobile()
  const layout = useLogLayout()
  const layoutVars = useMemo(() => logLayoutCssVars(layout), [layout])
  const [face, setFace] = useState<TodosToposFace>(initialFace)
  const [savedTab, setSavedTab] = useView<string>("topos.lens.v2", DEFAULT_TAB)
  const fallback: ToposTab = normalizeLens(savedTab) ?? DEFAULT_TAB
  const [tab, setTab] = useState<ToposTab>(initialRoomId ? "organigram" : (initialTab ?? fallback))
  const [focus, setFocus] = useState<ToposFocus | undefined>(initialFocus)
  const [roomId, setRoomId] = useState<number | null>(initialRoomId ?? null)
  const [todosRoomId, setTodosRoomId] = useState<number | null>(initialTodosRoomId ?? null)
  const [ownerFilter, setOwnerFilter] = useState<{ id: number; label: string } | null>(null)
  const [threadOpen, setThreadOpen] = useView<boolean>("todos.thread.open", true)
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false)
  const [threadRefreshTick, setThreadRefreshTick] = useState(0)
  const [sharedTimeFocus, setSharedTimeFocus] = useState<SharedTimeFocus>({})
  const updateSharedTimeFocus = useCallback((patch: Partial<SharedTimeFocus>) => {
    setSharedTimeFocus((prev) => {
      const nextDay = patch.dayIso !== undefined ? patch.dayIso : prev.dayIso
      const nextThread = patch.threadId !== undefined ? patch.threadId : prev.threadId
      if (nextDay === prev.dayIso && nextThread === prev.threadId) return prev
      return { dayIso: nextDay, threadId: nextThread }
    })
  }, [])

  const { list: catalogList, rooms: catalogRooms, open: streamingId } = useArtifactCatalog()
  const streamingThread = useArtifactThread()
  const modalStack = useModals()
  const todosThreadId = organ("todos")
  const hasTodosThread = todosThreadId > MAIN
  const topModal = modalStack[modalStack.length - 1]?.modal
  const isTopShell = topModal?.kind === "todos" || topModal?.kind === "topos"
  const todosThreadBusy = hasTodosThread && streamingId === todosThreadId && streamingThread.live.busy
  const activeZoomRoomId = face === "todos" ? todosRoomId : roomId
  const activeZoomRoomTitle = useMemo(
    () => (activeZoomRoomId != null ? catalogRooms.find((r) => r.id === activeZoomRoomId)?.title : undefined),
    [catalogRooms, activeZoomRoomId],
  )
  const handleThreadSettled = useCallback(() => setThreadRefreshTick((n) => n + 1), [])

  useEffect(() => {
    setFace(initialFace)
  }, [initialFace])

  useEffect(() => {
    setTodosRoomId(initialTodosRoomId ?? null)
  }, [initialTodosRoomId])

  useEffect(() => {
    setRoomId(initialRoomId ?? null)
    if (initialRoomId != null) {
      setTab("organigram")
      setFace("topos")
    }
  }, [initialRoomId])

  useEffect(() => {
    if (initialRoomId != null) return
    if (initialTab && initialTab !== "files") setTab(initialTab)
    else setTab(normalizeLens(savedTab) ?? DEFAULT_TAB)
  }, [initialTab, savedTab, initialRoomId])

  useEffect(() => {
    setFocus(initialFocus)
  }, [initialFocus])

  // Single shared /api/todos live projection across both faces (zero double-polling).
  const liveKey = useMemo(() => todosLiveKey(todos), [todos])
  const todosLive = useTodosLive(liveKey)

  const organLabels = useMemo(() => buildOrganLabelMap(), [])
  const ownerPlace = useCallback(
    (ownerId: number) => resolvePlace(ownerId, catalogList, catalogRooms, organLabels.get(ownerId)),
    [catalogList, catalogRooms, organLabels],
  )

  const gateCount = useMemo(() => badgeItemsOf(todos).length, [todos])

  const pickTab = (next: ToposTab) => {
    setTab(next)
    setRoomId(null)
    if (isLens(next)) setSavedTab(next)
    if (next !== "organigram") setFocus(undefined)
    const targetTab = next === "almanac" ? "organigram" : next
    if (roomId != null) {
      navigateTop({ kind: "topos", tab: targetTab })
    } else {
      replaceTop({ kind: "topos", tab: targetTab })
    }
  }

  const flipFace = () => {
    const next: TodosToposFace = face === "todos" ? "topos" : "todos"
    setFace(next)
    if (next === "topos") {
      setOwnerFilter(null)
      if (todosRoomId != null) {
        setRoomId(todosRoomId)
        setTab("organigram")
        replaceTop({ kind: "topos", tab: "organigram", roomId: todosRoomId })
      } else {
        const targetTab = tab === "almanac" ? "organigram" : tab
        replaceTop({ kind: "topos", tab: targetTab })
      }
    } else if (roomId != null) {
      setTodosRoomId(roomId)
      setRoomId(null)
      navigateTop({ kind: "todos", roomId })
    } else {
      replaceTop({ kind: "todos", ...(todosRoomId != null ? { roomId: todosRoomId } : {}) })
    }
  }

  const handleZoomTodosRoom = useCallback((nextRoomId: number) => {
    setTodosRoomId(nextRoomId)
    setOwnerFilter(null)
    setFace("todos")
    navigateTop({ kind: "todos", roomId: nextRoomId })
  }, [])

  const handleExitTodosRoom = useCallback(() => {
    setTodosRoomId(null)
    setFace("todos")
    navigateTop({ kind: "todos" })
  }, [])

  const handleZoomRoom = useCallback((nextRoomId: number) => {
    setRoomId(nextRoomId)
    setFocus(undefined)
    setTab("organigram")
    setFace("topos")
    navigateTop({ kind: "topos", tab: "organigram", roomId: nextRoomId })
  }, [])

  const handleExitRoom = useCallback(() => {
    setRoomId(null)
    setFocus(undefined)
    setTab("organigram")
    setFace("topos")
    navigateTop({ kind: "topos", tab: "organigram" })
  }, [])

  const handleFlipToOwnerTodos = useCallback((ownerId: number, label: string) => {
    setOwnerFilter({ id: ownerId, label })
    setRoomId(null)
    setFace("todos")
    navigateTop({ kind: "todos" })
  }, [])

  const openFilesAt = useCallback((targetId?: number) => {
    if (targetId != null && Number.isInteger(targetId) && targetId > 0) {
      openModal({ kind: "artifacts", focusId: targetId })
    } else {
      openModal({ kind: "artifacts" })
    }
  }, [])

  const activeTabMeta = TABS.find((t) => t.id === tab) ?? TABS[0]
  const lesson: Topic = face === "todos" ? "todos" : activeTabMeta.lesson

  const desktopThreadBtn =
    !mobile && hasTodosThread ? (
      <button
        type="button"
        data-todos-thread-toggle
        aria-pressed={threadOpen}
        onClick={() => setThreadOpen(!threadOpen)}
        title={threadOpen ? "Hide Todos ⟲ Topos thread" : "Show Todos ⟲ Topos thread"}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
          threadOpen
            ? "border-foreground/30 bg-background text-foreground shadow-xs"
            : "border-border/90 bg-muted/40 text-muted-foreground hover:border-foreground/40 hover:bg-muted hover:text-foreground",
        )}
      >
        <MessageSquare className="size-3.5 shrink-0" />
        <span>Thread</span>
        {todosThreadBusy && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />}
      </button>
    ) : undefined

  const switcher =
    face === "topos" ? (
      <div
        role="tablist"
        aria-label="Topos lenses"
        data-topos-tabs
        className={cn(
          "inline-flex items-center rounded-lg border bg-muted/40 p-0.5",
          mobile && (hasTodosThread ? "grid w-full grid-cols-4" : "grid w-full grid-cols-3"),
        )}
      >
        {TABS.map(({ id, label, Icon }) => {
          const on = (!mobile || !mobileThreadOpen) && (tab === id || (tab === "almanac" && id === "organigram"))
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={on}
              data-topos-tab-btn={id}
              onClick={() => {
                setMobileThreadOpen(false)
                pickTab(id)
              }}
              className={cn(
                "inline-flex cursor-pointer items-center justify-center rounded-md transition-colors",
                mobile ? "h-8 gap-1 px-1.5 text-[11px]" : "h-7 gap-1.5 px-2.5 text-xs",
                on ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className={cn(mobile ? "size-3" : "size-3.5", "shrink-0")} />
              <span className="truncate">{label}</span>
            </button>
          )
        })}
        {mobile && hasTodosThread && (
          <button
            type="button"
            role="tab"
            aria-selected={mobileThreadOpen}
            data-todos-mobile-tab="thread"
            onClick={() => setMobileThreadOpen(true)}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-[11px] transition-colors",
              mobileThreadOpen ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <MessageSquare className="size-3 shrink-0" />
            <span className="truncate">Thread</span>
            {todosThreadBusy && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />}
          </button>
        )}
      </div>
    ) : undefined

  const headerActions =
    face === "todos" ? (
      <div className="flex items-center gap-1.5">
        {desktopThreadBtn}
        {todosRoomId == null && (
          <button
            type="button"
            data-todos-open-files
            onClick={() => openFilesAt()}
            title="Browse folders, files and threads in Files"
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border/90 bg-muted/40 px-2.5 text-xs font-medium text-foreground transition-colors hover:border-foreground/40 hover:bg-muted"
          >
            <FolderTree className="size-3.5 shrink-0" />
            <span>Files</span>
          </button>
        )}
      </div>
    ) : !mobile ? (
      <div className="flex items-center gap-1.5">
        {desktopThreadBtn}
        {switcher}
      </div>
    ) : undefined

  const mobileTodosSwitcher =
    mobile && face === "todos" && hasTodosThread ? (
      <div
        role="tablist"
        aria-label="Todos view"
        data-todos-mobile-tabs
        className="grid w-full grid-cols-2 items-center rounded-lg border bg-muted/40 p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={!mobileThreadOpen}
          data-todos-mobile-tab="board"
          onClick={() => setMobileThreadOpen(false)}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-colors",
            !mobileThreadOpen ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <LayoutGrid className="size-3.5 shrink-0" />
          <span>Board</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileThreadOpen}
          data-todos-mobile-tab="thread"
          onClick={() => setMobileThreadOpen(true)}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-colors",
            mobileThreadOpen ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <MessageSquare className="size-3.5 shrink-0" />
          <span>Thread</span>
          {todosThreadBusy && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />}
        </button>
      </div>
    ) : undefined

  const modalKind = face === "todos" ? "todos" : "topos"
  const todosThreadVisible = hasTodosThread && (mobile ? mobileThreadOpen : threadOpen)
  const todosThreadStreamActive = isTopShell && hasTodosThread && (mobile || threadOpen)

  const faceWorkspace =
    face === "todos" ? (
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-[var(--visual-max-board-w,1440px)]">
          <TodosBoundaryBoard
            todos={todos}
            live={todosLive}
            roomId={todosRoomId}
            ownerFilter={ownerFilter?.id ?? null}
            ownerFilterLabel={ownerFilter?.label}
            onClearOwnerFilter={ownerFilter ? () => setOwnerFilter(null) : undefined}
            ownerPlace={ownerPlace}
            onZoomRoom={handleZoomTodosRoom}
            onExitRoom={handleExitTodosRoom}
            onOpenToposRoom={handleZoomRoom}
            onOpenInFiles={openFilesAt}
            send={send}
            refreshTick={threadRefreshTick}
          />
        </div>
      </div>
    ) : tab === "timeweave" ? (
      <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Timeweave…</div>}>
        <SheafView sharedFocus={sharedTimeFocus} onFocusChange={updateSharedTimeFocus} />
      </Suspense>
    ) : tab === "timewire" ? (
      <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Timewire…</div>}>
        <TimewireView sharedFocus={sharedTimeFocus} onFocusChange={updateSharedTimeFocus} />
      </Suspense>
    ) : tab === "almanac" ? (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b px-4 py-2 text-xs">
          <button
            type="button"
            onClick={() => pickTab("organigram")}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-muted"
          >
            <ArrowLeft className="size-3" />
            <span>Organigram</span>
          </button>
          <span className="text-muted-foreground">Almanac &amp; Tape broadsheet</span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[var(--log-almanac-px,12px)] py-4" style={layoutVars as CSSProperties}>
          <div className="mx-auto w-full max-w-[var(--log-almanac-max-w,1152px)]">
            <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Almanac…</div>}>
              <ExplorerLesson />
            </Suspense>
          </div>
        </div>
      </div>
    ) : (
      <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Organigram…</div>}>
        <OrganigramView
          todos={todos}
          todosLive={todosLive}
          initialFocus={focus}
          roomId={roomId}
          onZoomRoom={handleZoomRoom}
          onZoomTodosRoom={handleZoomTodosRoom}
          onExitRoom={handleExitRoom}
          onFlipToOwnerTodos={handleFlipToOwnerTodos}
          onOpenAlmanac={() => setTab("almanac")}
          onOpenInFiles={openFilesAt}
        />
      </Suspense>
    )

  return (
    <Modal
      wide
      fill
      title={<ToFlipSwitch face={face} onFlip={flipFace} gateCount={gateCount} />}
      icon={<SystemIcon name={face === "todos" ? "Todos" : "Topos"} />}
      lesson={lesson}
      actions={headerActions}
      under={
        mobile && (mobileTodosSwitcher || switcher) ? (
          <div className="px-1 pb-1">{mobileTodosSwitcher ?? switcher}</div>
        ) : undefined
      }
      onClose={onClose}
      data-modal={modalKind}
      data-todos-topos-face={face}
      data-topos-tab={face === "topos" ? tab : undefined}
    >
      {mobile ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-todos-workspace="mobile">
          <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", mobileThreadOpen && "hidden")}>
            {faceWorkspace}
          </div>
          {hasTodosThread && (
            <div
              className={cn("flex min-h-0 flex-1 flex-col", !mobileThreadOpen && "hidden")}
              data-todos-thread-pane
            >
              <TodosThreadPane
                roomId={activeZoomRoomId}
                roomTitle={activeZoomRoomTitle}
                streamActive={todosThreadStreamActive}
                onSettled={handleThreadSettled}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden" data-todos-workspace="desktop">
          {todosThreadVisible && (
            <aside
              aria-label="Todos ⟲ Topos thread"
              data-todos-thread-pane
              className="flex w-[clamp(320px,31%,420px)] shrink-0 flex-col border-r bg-background/60"
            >
              <TodosThreadPane
                roomId={activeZoomRoomId}
                roomTitle={activeZoomRoomTitle}
                streamActive={todosThreadStreamActive}
                onCollapse={() => setThreadOpen(false)}
                onSettled={handleThreadSettled}
              />
            </aside>
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{faceWorkspace}</div>
        </div>
      )}
    </Modal>
  )
}
