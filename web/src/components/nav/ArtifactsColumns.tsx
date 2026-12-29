// macOS Finder-style Column View (Miller columns) paired with a live inline Artifact + Thread workspace:
// Desktop: sleek resizable file columns on the left + the selected artifact's live durable thread and full rendered
// artifact (or room thread) open immediately on the right — zero need to click "Open artifact".
// Phone: single-column drill-down with a clickable breadcrumb bar at the top.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowUpRight, ChevronLeft, ChevronRight, FolderPlus, HardDrive, Maximize2, PanelLeftClose, PanelLeftOpen } from "lucide-react"
import {
  MemberDialogs,
  membersOf,
  MoreMenu,
  openArtifact,
  rootOf,
  setInlineArtifact,
  useArtifactCatalog,
  type Act,
  type Member,
  type RoomItem,
} from "@/components/ArtifactCard"
import { PreviewTrigger } from "@/components/ArtifactPreview"
import { ARTIFACT_META, ArtifactIcon, FormatTag, RoomIcon } from "@/components/FileIcon"
import { CostAlert } from "@/components/CostAlert"
import { CostPill } from "@/components/CostPill"
import { Num } from "@/components/Num"
import { Button } from "@/components/ui/button"
import { usd } from "@/lib/cost"
import { openFile } from "@/lib/files"
import { useLogLayout } from "@/lib/use-log-layout"
import { useMobile } from "@/lib/mobile"
import { costIn, useThreadCosts } from "@/lib/threadCost"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"
import { trailToMember } from "@/components/ActivePlacesStrip"

const InlineArtifactBody = lazy(() => import("@/components/ArtifactView").then((m) => ({ default: m.InlineArtifactBody })))

const MIN_WIDTH = 144
const MAX_WIDTH = 320

function sortColumn(ms: Member[], isRoot: boolean, order: ((a: Member, b: Member) => number) | null, archiveLast: boolean): Member[] {
  const rs = ms.filter((m) => m.kind === "room")
  const as = ms.filter((m) => m.kind === "artifact")
  if (order) {
    rs.sort(order)
    as.sort(order)
  }
  if (isRoot && archiveLast) rs.sort((a, b) => Number(a.item.title === "Archive") - Number(b.item.title === "Archive"))
  return [...rs, ...as]
}

const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, "~")

type ColumnData = {
  parentId: number | undefined
  room?: RoomItem // undefined for root
  members: Member[]
}

type WorkspaceMode = "split" | "thread" | "artifact"

export function ArtifactsColumns({
  order,
  archiveLast,
  focus,
}: {
  order: ((a: Member, b: Member) => number) | null
  archiveLast: boolean
  focus?: { id: number; seq: number } | null
}) {
  const { list, rooms } = useArtifactCatalog()
  const costs = useThreadCosts()
  const week = costs.week
  const mobile = useMobile()
  const layout = useLogLayout()
  const defaultWidth = Math.round(layout.filesColW)
  const root = rootOf(rooms)
  const rootRoom = useMemo(() => rooms.find((r) => r.home == null), [rooms])

  // Persisted selection trail of ids from root down: e.g. [Log room, Mesh].
  const [rawPath, setRawPath] = useView<number[]>("artifacts.colPath", [])
  const [sidebarOpen, setSidebarOpen] = useView<boolean>("artifacts.colSidebar", true)
  const [rawMode, setMode] = useView<string>("artifacts.colMode", "split")
  const mode: WorkspaceMode = rawMode === "thread" || rawMode === "artifact" ? rawMode : "split"
  const [widths, setWidths] = useState<Record<number, number>>({})
  const [pending, setPending] = useState<Act | null>(null)
  const touched = useRef(false)
  const stripRef = useRef<HTMLDivElement>(null)
  const prevColCount = useRef(0)
  const appliedFocusSeq = useRef<number | null>(null)

  // Deep-link jump from Todos or Organigram straight into a specific room or artifact column.
  useEffect(() => {
    if (!focus || appliedFocusSeq.current === focus.seq) return
    if (rooms.length === 0 && list.length === 0) return
    const trail = trailToMember(focus.id, list, rooms, root)
    appliedFocusSeq.current = focus.seq
    if (trail && trail.length > 0) {
      touched.current = true
      setRawPath(trail)
    }
  }, [focus, list, rooms, root, setRawPath])

  const membersIn = useCallback(
    (roomId: number | undefined) => sortColumn(membersOf(list, rooms, roomId), roomId === root, order, archiveLast),
    [list, rooms, root, order, archiveLast],
  )

  // Heal selection trail against live rooms/artifacts (moves, deletes, renames).
  const { path, columns, selected } = useMemo(() => {
    const clean: number[] = []
    const cols: ColumnData[] = []
    let parentId = root
    let currentRoom: RoomItem | undefined = undefined
    let chosen: Member | undefined = undefined

    const rootMembers = membersIn(root)
    cols.push({ parentId: root, members: rootMembers })

    let ms = rootMembers
    for (const id of rawPath) {
      const hit = ms.find((m) => m.item.id === id)
      if (!hit) break
      clean.push(id)
      chosen = hit
      if (hit.kind === "room") {
        parentId = hit.item.id
        currentRoom = hit.item
        ms = membersIn(parentId)
        cols.push({ parentId, room: currentRoom, members: ms })
      } else {
        break
      }
    }
    return { path: clean, columns: cols, selected: chosen }
  }, [rawPath, root, membersIn])

  // On desktop initial load (when no saved path exists yet), open the first room AND its first artifact so a live
  // thread + artifact workspace is open immediately without requiring an extra click.
  useEffect(() => {
    if (mobile || touched.current || path.length > 0) return
    const firstRoom = columns[0]?.members.find((m) => m.kind === "room")
    if (firstRoom) {
      const kids = membersIn(firstRoom.item.id)
      const firstArt = kids.find((m) => m.kind === "artifact")
      setRawPath(firstArt ? [firstRoom.item.id, firstArt.item.id] : [firstRoom.item.id])
      return
    }
    const firstAny = columns[0]?.members[0]
    if (firstAny) setRawPath([firstAny.item.id])
  }, [mobile, path.length, columns, membersIn, setRawPath])

  // Stream the selected room/artifact live over pi-durable SSE while browsing on desktop.
  const selectedId = !mobile ? selected?.item.id : undefined
  useEffect(() => {
    setInlineArtifact(selectedId, "files")
    return () => setInlineArtifact(undefined, "files")
  }, [selectedId])

  const selectAt = useCallback(
    (colIdx: number, id: number) => {
      touched.current = true
      setRawPath([...path.slice(0, colIdx), id])
    },
    [path, setRawPath],
  )

  const jumpToDepth = useCallback(
    (depth: number) => {
      touched.current = true
      setRawPath(path.slice(0, depth))
    },
    [path, setRawPath],
  )

  // Auto-scroll column rail right when drilling into a deeper room.
  useEffect(() => {
    if (mobile) return
    if (columns.length > prevColCount.current) {
      requestAnimationFrame(() => {
        const el = stripRef.current
        if (el) el.scrollTo({ left: el.scrollWidth, behavior: "smooth" })
      })
    }
    prevColCount.current = columns.length
  }, [columns.length, mobile])

  // Keyboard navigation (Finder-style: ↑↓ within column, → into room, ← back to parent, Enter opens standalone).
  useEffect(() => {
    if (mobile) return
    const onKey = (e: KeyboardEvent) => {
      if (pending) return
      const target = e.target
      if (target instanceof HTMLElement && target.matches("input, textarea, select, [contenteditable]")) return
      const page = stripRef.current?.closest("[data-page]")
      if (page && page.parentElement?.lastElementChild !== page) return
      if (document.querySelector("[role=dialog]:not([data-page]), [role=alertdialog], [role=menu]")) return
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter"].includes(e.key)) return

      const activeColIdx = Math.max(0, path.length - 1)
      const activeCol = columns[activeColIdx]
      if (!activeCol) return

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!activeCol.members.length) return
        e.preventDefault()
        const curId = path[activeColIdx]
        const idx = activeCol.members.findIndex((m) => m.item.id === curId)
        const nextIdx =
          idx < 0
            ? 0
            : e.key === "ArrowDown"
              ? Math.min(activeCol.members.length - 1, idx + 1)
              : Math.max(0, idx - 1)
        const next = activeCol.members[nextIdx]
        if (next) {
          selectAt(activeColIdx, next.item.id)
          requestAnimationFrame(() => {
            stripRef.current?.querySelector(`[data-col-item="${next.item.id}"]`)?.scrollIntoView({ block: "nearest" })
          })
        }
      } else if (e.key === "ArrowRight") {
        if (selected?.kind !== "room") return
        const childCol = columns[path.length]
        if (!childCol?.members.length) return
        e.preventDefault()
        const first = childCol.members[0]
        selectAt(path.length, first.item.id)
        requestAnimationFrame(() => {
          stripRef.current?.querySelector(`[data-col-item="${first.item.id}"]`)?.scrollIntoView({ block: "nearest" })
        })
      } else if (e.key === "ArrowLeft") {
        if (path.length <= 1) return
        e.preventDefault()
        jumpToDepth(path.length - 1)
      } else if (e.key === "Enter" && selected) {
        e.preventDefault()
        if (selected.kind === "room" && !e.metaKey && !e.ctrlKey) {
          const childCol = columns[path.length]
          if (childCol?.members.length) {
            selectAt(path.length, childCol.members[0].item.id)
            return
          }
        }
        openArtifact(selected.item.id)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [mobile, pending, path, columns, selected, selectAt, jumpToDepth])

  // Resize a column by dragging its right border; double-click hands width back to the compiled layout IR (`filesColW`).
  const startResize = useCallback(
    (colIdx: number, e: React.PointerEvent) => {
      e.preventDefault()
      const startX = e.clientX
      const startW = widths[colIdx] ?? defaultWidth
      const onMove = (ev: PointerEvent) => {
        const w = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, startW + (ev.clientX - startX)))
        setWidths((prev) => ({ ...prev, [colIdx]: w }))
      }
      const onUp = () => {
        window.removeEventListener("pointermove", onMove)
        window.removeEventListener("pointerup", onUp)
      }
      window.addEventListener("pointermove", onMove)
      window.addEventListener("pointerup", onUp)
    },
    [widths, defaultWidth],
  )

  const trail = useMemo(() => {
    const out: Member[] = []
    for (let i = 0; i < path.length; i++) {
      const m = columns[i]?.members.find((x) => x.item.id === path[i])
      if (m) out.push(m)
    }
    return out
  }, [path, columns])

  if (!list.length && !rooms.some((r) => r.home != null)) {
    return <div className="px-4 py-12 text-center text-note text-muted-foreground">No Log files yet. Ask Log to create a document, diagram or page, or open a text file from Library as a Log file.</div>
  }

  // ---- Mobile: single-column drill-down with breadcrumb bar ----
  if (mobile) {
    const currentCol = columns[columns.length - 1]
    const currentRoom = currentCol.room
    const roomTrail = trail.filter((m) => m.kind === "room")
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-artifacts-columns="mobile">
        <div className="flex shrink-0 items-center gap-1 border-b bg-muted/20 px-2 py-1.5">
          {roomTrail.length > 0 && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Back"
              onClick={() => jumpToDepth(roomTrail.length - 1)}
              className="shrink-0 text-muted-foreground"
            >
              <ChevronLeft className="size-4" />
            </Button>
          )}
          <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs text-muted-foreground" aria-label="Path">
            <button
              onClick={() => jumpToDepth(0)}
              className={cn("shrink-0 rounded px-1 py-0.5 hover:bg-muted", roomTrail.length === 0 && "font-medium text-foreground")}
            >
              Files
            </button>
            {roomTrail.map((m, i) => (
              <span key={m.item.id} className="flex shrink-0 items-center gap-0.5">
                <ChevronRight className="size-3 opacity-50" />
                <button
                  onClick={() => jumpToDepth(i + 1)}
                  className={cn("max-w-36 truncate rounded px-1 py-0.5 hover:bg-muted", i === roomTrail.length - 1 && "font-medium text-foreground")}
                >
                  {m.item.title}
                </button>
              </span>
            ))}
          </nav>
          {currentRoom ? (
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => openArtifact(currentRoom.id)}
                className="h-7 gap-1 px-2 text-xs text-muted-foreground"
              >
                Thread
                <ArrowUpRight className="size-3" />
              </Button>
              <MoreMenu m={{ kind: "room", item: currentRoom }} ask={setPending} className="opacity-100" />
            </div>
          ) : (
            rootRoom && (
              <Button
                variant="ghost"
                size="icon-xs"
                title="New folder"
                aria-label="New folder"
                onClick={() => setPending({ m: { kind: "room", item: rootRoom }, what: "room" })}
                className="shrink-0 text-muted-foreground"
              >
                <FolderPlus className="size-4" />
              </Button>
            )
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
          {currentCol.members.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-12 text-center text-xs text-muted-foreground">
              <span>Empty folder</span>
              {currentRoom && (
                <Button variant="outline" size="sm" onClick={() => setPending({ m: { kind: "room", item: currentRoom }, what: "room" })}>
                  <FolderPlus className="size-3.5" />
                  New folder here
                </Button>
              )}
            </div>
          ) : (
            currentCol.members.map((m) => {
              const count = m.kind === "room" ? membersOf(list, rooms, m.item.id).length : 0
              const cost = costIn(m.item.id, week, list, rooms)
              return (
                <div key={m.item.id} className="flex items-center gap-1 border-b border-border/40 px-2 py-0.5 last:border-b-0">
                  <button
                    onClick={() => (m.kind === "room" ? selectAt(roomTrail.length, m.item.id) : openArtifact(m.item.id))}
                    data-col-item={m.item.id}
                    className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1.5 py-2 text-left active:bg-muted"
                  >
                    {m.kind === "room" ? (
                      <RoomIcon archive={m.item.title === "Archive"} />
                    ) : (
                      <ArtifactIcon type={m.item.type} />
                    )}
                    <span className="min-w-0 flex-1 truncate text-sm">{m.item.title}</span>
                    <CostAlert cost={cost} item={{ kind: m.kind, id: m.item.id }} className="shrink-0" />
                    {m.kind === "room" ? (
                      <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground tabular-nums">
                        {count}
                        <ChevronRight className="size-4 opacity-60" />
                      </span>
                    ) : (
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">v{m.item.version}</span>
                    )}
                  </button>
                  <MoreMenu m={m} ask={setPending} className="opacity-100" />
                </div>
              )
            })
          )}
        </div>
        <MemberDialogs pending={pending} onDone={() => setPending(null)} />
      </div>
    )
  }

  // ---- Desktop: Collapsible Finder Miller Columns (left) + Live Artifact & Thread Workspace (right) ----
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-artifacts-columns="desktop">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Miller-column browser rail (horizontally scrollable when deep, capped by compiled filesRailMaxW so workspace stays >= 360px) */}
        {sidebarOpen && (
          <div
            ref={stripRef}
            data-col-rail
            style={{ maxWidth: `${Math.round(layout.filesRailMaxW)}px` }}
            className="flex h-full min-h-0 shrink-0 overflow-x-auto overflow-y-hidden border-r border-border/80 bg-background select-none"
          >
            {columns.map((col, colIdx) => {
              const w = widths[colIdx] ?? defaultWidth
              const pickedId = path[colIdx]
              const isActiveCol = colIdx === path.length - 1
              return (
                <div
                  key={col.parentId ?? "root"}
                  style={{ width: w }}
                  data-col-pane={colIdx}
                  className="relative flex h-full min-h-0 shrink-0 flex-col border-r border-border/70 bg-background last:border-r-0"
                >
                  {/* Column header */}
                  <div className="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-border/60 bg-muted/20 px-2.5">
                    <span className="truncate text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      {col.room ? col.room.title : "Folders"}
                    </span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {col.room ? (
                        <MoreMenu m={{ kind: "room", item: col.room }} ask={setPending} className="size-6 rounded opacity-70 hover:opacity-100" />
                      ) : (
                        rootRoom && (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            title="New folder"
                            aria-label="New folder"
                            onClick={() => setPending({ m: { kind: "room", item: rootRoom }, what: "room" })}
                            className="size-6 rounded text-muted-foreground hover:text-foreground"
                          >
                            <FolderPlus className="size-3.5" />
                          </Button>
                        )
                      )}
                    </div>
                  </div>

                  {/* Column items */}
                  <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
                    {col.members.length === 0 ? (
                      <div className="flex flex-col items-center gap-2 px-3 py-10 text-center text-xs text-muted-foreground">
                        <span>Empty</span>
                        {col.room && (
                          <Button variant="ghost" size="xs" onClick={() => setPending({ m: { kind: "room", item: col.room! }, what: "room" })}>
                            New folder
                          </Button>
                        )}
                      </div>
                    ) : (
                      <ul className="flex flex-col gap-0.5" role="listbox" aria-label={col.room ? col.room.title : "Folders"}>
                        {col.members.map((m) => {
                          const isPicked = m.item.id === pickedId
                          const isActive = isPicked && isActiveCol
                          const isAncestor = isPicked && !isActiveCol
                          const count = m.kind === "room" ? membersOf(list, rooms, m.item.id).length : 0
                          const cost = costIn(m.item.id, week, list, rooms)
                          const inspected = selected?.item.id === m.item.id
                          return (
                            <li key={m.item.id} className="group/room relative flex items-center">
                              <PreviewTrigger m={m} disabled={inspected}>
                                <div
                                  role="option"
                                  aria-selected={isPicked}
                                  tabIndex={0}
                                  data-col-item={m.item.id}
                                  data-col-active={isActive || undefined}
                                  onClick={() => selectAt(colIdx, m.item.id)}
                                  onDoubleClick={() => openArtifact(m.item.id)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault()
                                      selectAt(colIdx, m.item.id)
                                    }
                                  }}
                                  className={cn(
                                    "flex h-7.5 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-[12.5px] transition-colors duration-100 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                                    isActive
                                      ? "bg-brand text-white"
                                      : isAncestor
                                        ? "bg-muted font-medium text-foreground"
                                        : "text-foreground/90 hover:bg-muted/75",
                                  )}
                                >
                                  {m.kind === "room" ? (
                                    <RoomIcon open={isPicked} archive={m.item.title === "Archive"} active={isActive} />
                                  ) : (
                                    <ArtifactIcon type={m.item.type} active={isActive} />
                                  )}
                                  <span className="min-w-0 flex-1 truncate">{m.item.title}</span>
                                  {!isActive && <CostAlert cost={cost} item={{ kind: m.kind, id: m.item.id }} className="shrink-0" />}
                                  <span className="hidden shrink-0 items-center gap-0.5 group-hover/room:flex group-focus-within/room:flex">
                                    <button
                                      type="button"
                                      title={`Pop out ${m.item.title}`}
                                      aria-label={`Pop out ${m.item.title}`}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        openArtifact(m.item.id)
                                      }}
                                      className={cn(
                                        "flex size-5 items-center justify-center rounded transition-colors",
                                        isActive ? "text-white/85 hover:bg-white/20 hover:text-white" : "text-muted-foreground hover:bg-background/80 hover:text-foreground",
                                      )}
                                    >
                                      <ArrowUpRight className="size-3" />
                                    </button>
                                    <span onClick={(e) => e.stopPropagation()}>
                                      <MoreMenu
                                        m={m}
                                        ask={setPending}
                                        className={cn(
                                          "size-5 rounded opacity-100",
                                          isActive && "text-white/85 hover:bg-white/20 hover:text-white",
                                        )}
                                      />
                                    </span>
                                  </span>
                                  {m.kind === "room" ? (
                                    <span className={cn("flex shrink-0 items-center gap-0.5 text-[10.5px] tabular-nums", isActive ? "text-white/80" : "text-muted-foreground")}>
                                      <span className="group-hover/room:hidden">{count}</span>
                                      <ChevronRight className="size-3" />
                                    </span>
                                  ) : (
                                    <span className={cn("shrink-0 font-mono text-[9.5px] tabular-nums group-hover/room:hidden", isActive ? "text-white/75" : "text-muted-foreground/70")}>
                                      {ARTIFACT_META[m.item.type]?.tag}
                                    </span>
                                  )}
                                </div>
                              </PreviewTrigger>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>

                  {/* Column right-edge resize handle */}
                  <div
                    onPointerDown={(e) => startResize(colIdx, e)}
                    onDoubleClick={() =>
                      setWidths((prev) => {
                        const next = { ...prev }
                        delete next[colIdx]
                        return next
                      })
                    }
                    title="Drag to resize · Double-click to reset"
                    className="absolute top-0 -right-[3px] z-10 h-full w-[5px] cursor-col-resize hover:bg-brand/40 active:bg-brand/60"
                  />
                </div>
              )
            })}
          </div>
        )}

        {/* Right live workspace: full Artifact + Durable Thread open immediately as you explore */}
        {selected ? (
          <LiveWorkspace
            selected={selected}
            mode={mode}
            onMode={setMode}
            sidebarOpen={sidebarOpen}
            onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
            ask={setPending}
            costs={costs}
          />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center text-xs text-muted-foreground">
            Select a file to see its versions and thread, or a folder to see its contents and thread.
          </div>
        )}
      </div>

      {/* macOS Finder-style bottom Path Bar */}
      <footer className="flex h-7.5 shrink-0 items-center justify-between gap-3 border-t border-border/80 bg-muted/20 px-3 text-xs text-muted-foreground select-none" data-col-pathbar>
        <nav className="flex min-w-0 items-center gap-1 overflow-x-auto" aria-label="Path">
          <button
            onClick={() => {
              if (!sidebarOpen) setSidebarOpen(true)
              jumpToDepth(0)
            }}
            className="flex shrink-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
          >
            <RoomIcon className="size-3" />
            <span>Files</span>
          </button>
          {trail.map((m, i) => {
            const last = i === trail.length - 1
            return (
              <span key={m.item.id} className="flex shrink-0 items-center gap-1">
                <ChevronRight className="size-3 opacity-50" />
                <button
                  onClick={() => jumpToDepth(i + 1)}
                  onDoubleClick={() => openArtifact(m.item.id)}
                  className={cn(
                    "flex max-w-48 cursor-pointer items-center gap-1 truncate rounded px-1 py-0.5 hover:bg-muted hover:text-foreground",
                    last && "font-medium text-foreground",
                  )}
                >
                  {m.kind === "room" ? (
                    <RoomIcon open={!last} archive={m.item.title === "Archive"} className="size-3" />
                  ) : (
                    <ArtifactIcon type={m.item.type} className="size-3" />
                  )}
                  <span className="truncate">{m.item.title}</span>
                </button>
              </span>
            )
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-3">
          {selected?.kind === "artifact" && selected.item.path && (
            <button
              onClick={() => openFile(selected.item.path!)}
              title="Open file in file viewer"
              className="hidden max-w-80 truncate font-mono text-[11px] text-muted-foreground hover:text-foreground hover:underline @5xl/nav:inline"
            >
              {tilde(selected.item.path)}
            </button>
          )}
          <button
            onClick={() => openFile("~/Artifacts")}
            title="Browse ~/Artifacts on disk"
            className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <HardDrive className="size-3" />
            <span>Disk</span>
          </button>
        </div>
      </footer>

      <MemberDialogs pending={pending} onDone={() => setPending(null)} />
    </div>
  )
}

function LiveWorkspace({
  selected,
  mode,
  onMode,
  sidebarOpen,
  onToggleSidebar,
  ask,
  costs,
}: {
  selected: Member
  mode: WorkspaceMode
  onMode: (m: WorkspaceMode) => void
  sidebarOpen: boolean
  onToggleSidebar: () => void
  ask: (a: Act) => void
  costs: ReturnType<typeof useThreadCosts>
}) {
  const { list, rooms } = useArtifactCatalog()
  const id = selected.item.id
  const isArt = selected.kind === "artifact"
  const meta = isArt ? ARTIFACT_META[selected.item.type] ?? ARTIFACT_META.markdown : null
  const life = costIn(id, costs.life, list, rooms)
  const week = Math.min(costIn(id, costs.week, list, rooms), life)
  const memberCount = !isArt ? membersOf(list, rooms, id).length : 0

  return (
    <section
      data-col-workspace={id}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {/* Compact live workspace header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/15 px-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={onToggleSidebar}
            title={sidebarOpen ? "Hide file columns" : "Show file columns"}
            aria-label={sidebarOpen ? "Hide file columns" : "Show file columns"}
            data-col-sidebar-toggle
            className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
          >
            {sidebarOpen ? <PanelLeftClose className="size-3.5" /> : <PanelLeftOpen className="size-3.5" />}
          </Button>
          {isArt ? (
            <ArtifactIcon type={selected.item.type} className="size-3.5 shrink-0" />
          ) : (
            <RoomIcon open archive={selected.item.title === "Archive"} className="size-3.5 shrink-0" />
          )}
          <span className="truncate text-xs font-semibold text-foreground">{selected.item.title}</span>
          {meta && <FormatTag label={meta.tag} tone={meta.tone} />}
          <span className="hidden shrink-0 font-mono text-[10.5px] text-muted-foreground tabular-nums sm:inline">
            {isArt ? `v${selected.item.version}` : `${memberCount} ${memberCount === 1 ? "item" : "items"}`}
          </span>
          {life > 0 && (
            <span className="hidden shrink-0 items-center gap-1 text-[11px] text-muted-foreground tabular-nums lg:inline-flex">
              <CostPill cost={week} />
              <Num q={isArt ? "artifact-cost" : "room-cost"} args={{ thread: String(id) }}>
                {usd(week) === usd(life) ? usd(life) : `${usd(week)} / ${usd(life)}`}
              </Num>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isArt && (
            <div
              role="group"
              aria-label="Workspace layout"
              data-col-workspace-mode
              className="inline-flex items-center rounded-md border bg-muted/40 p-0.5"
            >
              {(["split", "thread", "artifact"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={mode === m}
                  onClick={() => onMode(m)}
                  className={cn(
                    "cursor-pointer rounded-sm px-2 py-0.5 text-[11px] capitalize transition-colors",
                    mode === m ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {m === "artifact" ? "File" : m}
                </button>
              ))}
            </div>
          )}
          {isArt && selected.item.path && (
            <Button variant="ghost" size="xs" onClick={() => openFile(selected.item.path!)} className="hidden h-6.5 px-2 text-[11px] text-muted-foreground xl:inline-flex">
              Disk file
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => openArtifact(id)}
            title="Pop out full screen"
            aria-label="Pop out full screen"
            data-col-popout={id}
            className="size-6.5 text-muted-foreground hover:text-foreground"
          >
            <Maximize2 className="size-3.5" />
          </Button>
          <MoreMenu m={selected} ask={ask} className="size-6.5 rounded opacity-80 hover:opacity-100" />
        </div>
      </div>

      {/* Live durable thread + full rendered artifact */}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <Suspense fallback={<div className="m-auto text-xs text-muted-foreground">Opening live workspace…</div>}>
          <InlineArtifactBody id={id} mode={mode} />
        </Suspense>
      </div>
    </section>
  )
}
