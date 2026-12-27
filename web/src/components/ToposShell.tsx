// Unified Todos ⟲ Topos shell: one surface with a playful π-rotation flip (`to[d ⟲ p]os`) between:
// - `todos` face: fast, zero-friction commitment & gate queue (TodosBody; zero heavy-graph fetches until flipped)
// - `topos` face: 3 orthogonal lenses — Organigram (unified Live Organigram + Mesh membrane + Obligations + Overlaps),
//   Timeline (#topos/timeline, stalks & delivery curves), and Files (#topos/files, rooms & artifacts), plus an optional
//   Almanac broadsheet drill-in. Preserves every existing hash route (#todos, #topos, #topos/mesh, #mesh, #artifacts, #explorer).
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeft, FolderTree, Network, Waypoints } from "lucide-react"
import { ActivePlacesStrip, resolvePlace } from "@/components/ActivePlacesStrip"
import { useArtifactCatalog } from "@/components/ArtifactCard"
import { useTodosLive } from "@/components/HoldupLine"
import { Modal } from "@/components/Modal"
import { ArtifactsNav } from "@/components/nav/ArtifactsNav"
import { SystemIcon } from "@/components/systems"
import { gatesOf, overdueOf, TodosBody, todosLiveKey } from "@/components/TodosList"
import type { Todo } from "@/components/TodoModal"
import { ToFlipSwitch, type TodosToposFace } from "@/components/ToFlipWord"
import { CANONICAL_ORGAN_NAMES } from "@/components/explorer/mesh-layout"
import { useMobile } from "@/lib/mobile"
import { navigateTop, replaceTop, type ToposFocus, type ToposTab } from "@/lib/modals"
import type { Topic } from "@/lib/teach"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"

const OrganigramView = lazy(() => import("@/components/explorer/OrganigramView").then((m) => ({ default: m.OrganigramView })))
const SheafView = lazy(() => import("@/components/explorer/SheafView").then((m) => ({ default: m.SheafView })))
const ExplorerLesson = lazy(() => import("@/components/teach/explorer"))

const TABS: { id: Exclude<ToposTab, "almanac">; label: string; Icon: typeof Waypoints; lesson: Topic }[] = [
  { id: "organigram", label: "Organigram", Icon: Network, lesson: "explorer" },
  { id: "files", label: "Files", Icon: FolderTree, lesson: "artifacts" },
  { id: "timeline", label: "Timeline", Icon: Waypoints, lesson: "explorer" },
]

const isLens = (v: string | undefined): v is Exclude<ToposTab, "almanac"> =>
  v === "organigram" || v === "timeline" || v === "files"

const DEFAULT_TAB: Exclude<ToposTab, "almanac"> = "organigram"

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
  initialFace = "topos",
  initialTab,
  initialFocus,
  initialRoomId,
  onClose,
}: {
  todos: Todo[]
  initialFace?: TodosToposFace
  initialTab?: ToposTab
  initialFocus?: ToposFocus
  initialRoomId?: number
  onClose: () => void
}) {
  const mobile = useMobile()
  const [face, setFace] = useState<TodosToposFace>(initialFace)
  const [savedTab, setSavedTab] = useView<string>("topos.lens.v2", DEFAULT_TAB)
  const fallback: ToposTab = isLens(savedTab) ? savedTab : DEFAULT_TAB
  const [tab, setTab] = useState<ToposTab>(initialRoomId ? "organigram" : (initialTab ?? fallback))
  const [focus, setFocus] = useState<ToposFocus | undefined>(initialFocus)
  const [roomId, setRoomId] = useState<number | null>(initialRoomId ?? null)
  const [focusOrganId, setFocusOrganId] = useState<string | null>(null)
  const [ownerFilter, setOwnerFilter] = useState<{ id: number; label: string } | null>(null)
  const [filesFocus, setFilesFocus] = useState<{ id: number; seq: number } | null>(null)
  const focusSeqRef = useRef(0)

  const { list: catalogList, rooms: catalogRooms } = useArtifactCatalog()

  useEffect(() => {
    setFace(initialFace)
  }, [initialFace])

  useEffect(() => {
    setRoomId(initialRoomId ?? null)
    if (initialRoomId != null) {
      setTab("organigram")
      setFace("topos")
    }
  }, [initialRoomId])

  useEffect(() => {
    if (initialRoomId != null) return
    if (initialTab) setTab(initialTab)
    else setTab(isLens(savedTab) ? savedTab : DEFAULT_TAB)
  }, [initialTab, savedTab, initialRoomId])

  useEffect(() => {
    setFocus(initialFocus)
  }, [initialFocus])

  // Single shared /api/todos live projection across both faces (zero double-polling).
  const liveKey = useMemo(() => todosLiveKey(todos), [todos])
  const todosLive = useTodosLive(liveKey)

  const organLabels = useMemo(() => buildOrganLabelMap(), [])
  const ownerLabel = useCallback((ownerId: number) => organLabels.get(ownerId), [organLabels])
  const ownerPlace = useCallback(
    (ownerId: number) => resolvePlace(ownerId, catalogList, catalogRooms, organLabels.get(ownerId)),
    [catalogList, catalogRooms, organLabels],
  )

  const gateCount = useMemo(
    () => gatesOf(todos).length + overdueOf(todos).filter((t) => !gatesOf([t]).length).length,
    [todos],
  )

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
    } else if (roomId != null) {
      setRoomId(null)
      navigateTop({ kind: "todos" })
    }
  }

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

  const handleOpenOwnerFromTodos = useCallback((ownerId: number) => {
    setRoomId(null)
    setFocusOrganId(String(ownerId))
    setFocus(undefined)
    setTab("organigram")
    setFace("topos")
  }, [])

  const handleFlipToOwnerTodos = useCallback((ownerId: number, label: string) => {
    setOwnerFilter({ id: ownerId, label })
    setRoomId(null)
    setFace("todos")
    navigateTop({ kind: "todos" })
  }, [])

  const openFilesAt = useCallback(
    (targetId?: number) => {
      if (targetId != null && Number.isInteger(targetId) && targetId > 0) {
        focusSeqRef.current += 1
        setFilesFocus({ id: targetId, seq: focusSeqRef.current })
      }
      setRoomId(null)
      setFocus(undefined)
      setTab("files")
      setSavedTab("files")
      setFace("topos")
      navigateTop({ kind: "topos", tab: "files" })
    },
    [setSavedTab],
  )

  const activeTabMeta = TABS.find((t) => t.id === tab) ?? TABS[0]
  const lesson: Topic = face === "todos" ? "todos" : activeTabMeta.lesson

  const switcher =
    face === "topos" ? (
      <div
        role="tablist"
        aria-label="Topos lenses"
        data-topos-tabs
        className={cn(
          "inline-flex items-center rounded-lg border bg-muted/40 p-0.5",
          mobile && "grid w-full grid-cols-3",
        )}
      >
        {TABS.map(({ id, label, Icon }) => {
          const on = tab === id || (tab === "almanac" && id === "organigram")
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={on}
              data-topos-tab-btn={id}
              onClick={() => pickTab(id)}
              className={cn(
                "inline-flex cursor-pointer items-center justify-center rounded-md transition-colors",
                mobile ? "h-8 gap-1.5 px-2 text-xs" : "h-7 gap-1.5 px-2.5 text-xs",
                on ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3.5 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          )
        })}
      </div>
    ) : undefined

  const todosFilesBtn =
    face === "todos" ? (
      <button
        type="button"
        data-todos-open-files
        onClick={() => openFilesAt()}
        title="Jump straight to Files (rooms, artifacts, and live threads)"
        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border/90 bg-muted/40 px-2.5 text-xs font-medium text-foreground transition-colors hover:border-foreground/40 hover:bg-muted"
      >
        <FolderTree className="size-3.5 shrink-0" />
        <span>Files</span>
      </button>
    ) : undefined

  const modalKind = face === "todos" ? "todos" : tab === "files" ? "artifacts" : "topos"

  return (
    <Modal
      wide
      fill={face === "topos"}
      title={<ToFlipSwitch face={face} onFlip={flipFace} gateCount={gateCount} />}
      icon={<SystemIcon name={face === "todos" ? "Todos" : "Topos"} />}
      lesson={lesson}
      actions={face === "todos" ? todosFilesBtn : !mobile ? switcher : undefined}
      under={mobile && switcher ? <div className="px-1 pb-1">{switcher}</div> : undefined}
      onClose={onClose}
      data-modal={modalKind}
      data-todos-topos-face={face}
      data-topos-tab={face === "topos" ? tab : undefined}
    >
      {face === "todos" ? (
        <div className="mx-auto w-full max-w-3xl">
          <ActivePlacesStrip todos={todos} onOpenFiles={openFilesAt} showFilesButton={false} />
          <TodosBody
            todos={todos}
            live={todosLive}
            ownerFilter={ownerFilter?.id ?? null}
            ownerFilterLabel={ownerFilter?.label}
            onClearOwnerFilter={ownerFilter ? () => setOwnerFilter(null) : undefined}
            ownerLabel={ownerLabel}
            ownerPlace={ownerPlace}
            onOpenOwner={handleOpenOwnerFromTodos}
            onOpenInFiles={openFilesAt}
          />
        </div>
      ) : tab === "files" ? (
        <ArtifactsNav onClose={onClose} embedded focus={filesFocus} />
      ) : tab === "timeline" ? (
        <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Timeline…</div>}>
          <SheafView />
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
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6">
            <div className="mx-auto w-full max-w-6xl">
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
            initialSelectedId={focusOrganId}
            roomId={roomId}
            onZoomRoom={handleZoomRoom}
            onExitRoom={handleExitRoom}
            onFlipToOwnerTodos={handleFlipToOwnerTodos}
            onOpenAlmanac={() => setTab("almanac")}
            onOpenInFiles={openFilesAt}
          />
        </Suspense>
      )}
    </Modal>
  )
}
