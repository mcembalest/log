// macOS Finder-style Column View (Miller columns) for Artifacts: rooms as folders, artifacts as files.
// Desktop: side-by-side resizable columns with active vs ancestor selection, arrow-key navigation, a right-hand
// Preview/Inspector column when an artifact is selected, and a clickable Path Bar at the bottom.
// Phone: single-column drill-down with a clickable breadcrumb bar at the top.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowUpRight, ChevronLeft, ChevronRight, FolderPlus, HardDrive } from "lucide-react"
import {
  homePath,
  MemberDialogs,
  membersOf,
  MoreMenu,
  openArtifact,
  rootOf,
  useArtifactCatalog,
  type Act,
  type ArtifactItem,
  type Member,
  type RoomItem,
} from "@/components/ArtifactCard"
import { ago, ArtifactPeek, PreviewTrigger, Recent, RoomPeek } from "@/components/ArtifactPreview"
import { ARTIFACT_META, ArtifactIcon, FormatTag, IconBox, RoomIcon } from "@/components/FileIcon"
import { CostAlert } from "@/components/CostAlert"
import { CostPill } from "@/components/CostPill"
import { Button } from "@/components/ui/button"
import { openFile } from "@/lib/files"
import { useMobile } from "@/lib/mobile"
import { costIn, useThreadCosts } from "@/lib/threadCost"
import { cn } from "@/lib/utils"

const DEFAULT_WIDTH = 248
const MIN_WIDTH = 176
const MAX_WIDTH = 440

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

const formatDate = (t: number) =>
  new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })

type ColumnData = {
  parentId: number | undefined
  room?: RoomItem // undefined for root
  members: Member[]
}

export function ArtifactsColumns({
  order,
  archiveLast,
}: {
  order: ((a: Member, b: Member) => number) | null
  archiveLast: boolean
}) {
  const { list, rooms } = useArtifactCatalog()
  const week = useThreadCosts().week
  const mobile = useMobile()
  const root = rootOf(rooms)
  const rootRoom = useMemo(() => rooms.find((r) => r.home == null), [rooms])

  // Ordered selection trail of ids from root down: e.g. [AP, APlang, Languages, artifact].
  const [rawPath, setRawPath] = useState<number[]>([])
  const [widths, setWidths] = useState<Record<number, number>>({})
  const [pending, setPending] = useState<Act | null>(null)
  const touched = useRef(false)
  const stripRef = useRef<HTMLDivElement>(null)
  const prevColCount = useRef(0)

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

  // On desktop initial load, select the first room so two columns are open immediately instead of empty space.
  useEffect(() => {
    if (mobile || touched.current || rawPath.length > 0) return
    const firstRoom = columns[0]?.members.find((m) => m.kind === "room") ?? columns[0]?.members[0]
    if (firstRoom) setRawPath([firstRoom.item.id])
  }, [mobile, rawPath.length, columns])

  const selectAt = useCallback((colIdx: number, id: number) => {
    touched.current = true
    setRawPath((prev) => [...prev.slice(0, colIdx), id])
  }, [])

  const jumpToDepth = useCallback((depth: number) => {
    touched.current = true
    setRawPath((prev) => prev.slice(0, depth))
  }, [])

  // Auto-scroll strip right when a deeper column or inspector opens.
  const paneCount = columns.length + (selected ? 1 : 0)
  useEffect(() => {
    if (mobile) return
    if (paneCount > prevColCount.current) {
      requestAnimationFrame(() => {
        const el = stripRef.current
        if (el) el.scrollTo({ left: el.scrollWidth, behavior: "smooth" })
      })
    }
    prevColCount.current = paneCount
  }, [paneCount, mobile])

  // Keyboard navigation (Finder-style: ↑↓ within column, → into room, ← back to parent, Enter to open).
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
        if (selected.kind === "artifact" || e.metaKey || e.ctrlKey) {
          openArtifact(selected.item.id)
        } else {
          const childCol = columns[path.length]
          if (childCol?.members.length) selectAt(path.length, childCol.members[0].item.id)
          else openArtifact(selected.item.id)
        }
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [mobile, pending, path, columns, selected, selectAt, jumpToDepth])

  // Resize a column by dragging its right border; double-click resets to DEFAULT_WIDTH.
  const startResize = useCallback(
    (colIdx: number, e: React.PointerEvent) => {
      e.preventDefault()
      const startX = e.clientX
      const startW = widths[colIdx] ?? DEFAULT_WIDTH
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
    [widths],
  )

  // Breadcrumb trail for both the mobile header and the desktop bottom Path Bar.
  const trail = useMemo(() => {
    const out: Member[] = []
    for (let i = 0; i < path.length; i++) {
      const m = columns[i]?.members.find((x) => x.item.id === path[i])
      if (m) out.push(m)
    }
    return out
  }, [path, columns])

  if (!list.length && !rooms.some((r) => r.home != null)) {
    return <div className="px-4 py-12 text-center text-note text-muted-foreground">No artifacts yet. Ask log for a page, a diagram or a document, or open a file as one.</div>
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
              Artifacts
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
                title="New room"
                aria-label="New room"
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
              <span>Empty room</span>
              {currentRoom && (
                <Button variant="outline" size="sm" onClick={() => setPending({ m: { kind: "room", item: currentRoom }, what: "room" })}>
                  <FolderPlus className="size-3.5" />
                  New room here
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

  // ---- Desktop: macOS Finder Miller columns + Preview pane + Path Bar ----
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden select-none" data-artifacts-columns="desktop">
      <div ref={stripRef} className="flex min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
        {columns.map((col, colIdx) => {
          const w = widths[colIdx] ?? DEFAULT_WIDTH
          const selectedId = path[colIdx]
          const isActiveCol = colIdx === path.length - 1
          return (
            <div
              key={col.parentId ?? "root"}
              style={{ width: w }}
              data-col-pane={colIdx}
              className="relative flex h-full min-h-0 shrink-0 flex-col border-r border-border/80 bg-background"
            >
              {/* Column header */}
              <div className="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-border/60 bg-muted/20 px-2.5">
                <span className="truncate text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                  {col.room ? col.room.title : "Rooms"}
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  {col.room ? (
                    <>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        title={`Open ${col.room.title} room thread`}
                        aria-label={`Open ${col.room.title} room thread`}
                        onClick={() => openArtifact(col.room!.id)}
                        className="size-6 rounded text-muted-foreground hover:text-foreground"
                      >
                        <ArrowUpRight className="size-3.5" />
                      </Button>
                      <MoreMenu m={{ kind: "room", item: col.room }} ask={setPending} className="size-6 rounded opacity-70 hover:opacity-100" />
                    </>
                  ) : (
                    rootRoom && (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        title="New room"
                        aria-label="New room"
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
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
                {col.members.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 px-3 py-10 text-center text-xs text-muted-foreground">
                    <span>Empty</span>
                    {col.room && (
                      <div className="flex flex-wrap justify-center gap-1.5">
                        <Button variant="outline" size="xs" onClick={() => openArtifact(col.room!.id)}>
                          Open room
                        </Button>
                        <Button variant="ghost" size="xs" onClick={() => setPending({ m: { kind: "room", item: col.room! }, what: "room" })}>
                          New room
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <ul className="flex flex-col gap-0.5" role="listbox" aria-label={col.room ? col.room.title : "Rooms"}>
                    {col.members.map((m) => {
                      const isPicked = m.item.id === selectedId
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
                                "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors duration-100 outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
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
                                  title={`Open ${m.kind === "room" ? `${m.item.title} room thread` : m.item.title}`}
                                  aria-label={`Open ${m.item.title}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openArtifact(m.item.id)
                                  }}
                                  className={cn(
                                    "flex size-5.5 items-center justify-center rounded transition-colors",
                                    isActive ? "text-white/85 hover:bg-white/20 hover:text-white" : "text-muted-foreground hover:bg-background/80 hover:text-foreground",
                                  )}
                                >
                                  <ArrowUpRight className="size-3.5" />
                                </button>
                                <span onClick={(e) => e.stopPropagation()}>
                                  <MoreMenu
                                    m={m}
                                    ask={setPending}
                                    className={cn(
                                      "size-5.5 rounded opacity-100",
                                      isActive && "text-white/85 hover:bg-white/20 hover:text-white",
                                    )}
                                  />
                                </span>
                              </span>
                              {m.kind === "room" ? (
                                <span className={cn("flex shrink-0 items-center gap-0.5 text-[11px] tabular-nums", isActive ? "text-white/80" : "text-muted-foreground")}>
                                  <span className="group-hover/room:hidden">{count}</span>
                                  <ChevronRight className="size-3.5" />
                                </span>
                              ) : (
                                <span className={cn("shrink-0 font-mono text-[10px] tabular-nums group-hover/room:hidden", isActive ? "text-white/75" : "text-muted-foreground/70")}>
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
                onDoubleClick={() => setWidths((prev) => ({ ...prev, [colIdx]: DEFAULT_WIDTH }))}
                title="Drag to resize · Double-click to reset"
                className="absolute top-0 -right-[3px] z-10 h-full w-[5px] cursor-col-resize hover:bg-brand/40 active:bg-brand/60"
              />
            </div>
          )
        })}

        {/* Rightmost Preview / Inspector pane */}
        {selected?.kind === "artifact" ? (
          <ArtifactInspector
            item={selected.item}
            onJumpRoom={(roomId) => {
              const chain = homePath(rooms, list, roomId)
                .filter((r) => r.home != null)
                .map((r) => r.id)
              touched.current = true
              setRawPath(chain)
            }}
            ask={setPending}
          />
        ) : selected?.kind === "room" ? (
          <RoomInspector
            room={selected.item}
            onSelectMember={(memberId) => selectAt(path.length, memberId)}
            ask={setPending}
          />
        ) : null}
      </div>

      {/* macOS Finder-style bottom Path Bar */}
      <footer className="flex h-8 shrink-0 items-center justify-between gap-3 border-t border-border/80 bg-muted/20 px-3 text-xs text-muted-foreground" data-col-pathbar>
        <nav className="flex min-w-0 items-center gap-1 overflow-x-auto" aria-label="Path">
          <button
            onClick={() => jumpToDepth(0)}
            className="flex shrink-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
          >
            <RoomIcon className="size-3" />
            <span>Artifacts</span>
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
            title="Browse raw ~/Artifacts folder on disk"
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

function ArtifactInspector({
  item,
  onJumpRoom,
  ask,
}: {
  item: ArtifactItem
  onJumpRoom: (roomId: number) => void
  ask: (a: Act) => void
}) {
  const { list, rooms } = useArtifactCatalog()
  const week = costIn(item.id, useThreadCosts().week, list, rooms)
  const meta = ARTIFACT_META[item.type] ?? ARTIFACT_META.markdown
  const roomChain = homePath(rooms, list, item.id).filter((r) => r.home != null)
  const m: Extract<Member, { kind: "artifact" }> = { kind: "artifact", item }

  return (
    <aside
      data-col-inspector={item.id}
      className="flex h-full min-h-0 min-w-[300px] flex-1 flex-col overflow-y-auto overscroll-contain bg-background p-5 select-text"
    >
      <div className="mx-auto flex w-full max-w-md flex-col gap-4">
        {/* Live visual preview */}
        <button
          onClick={() => openArtifact(item.id)}
          title={`Open ${item.title}`}
          className="group relative h-52 w-full cursor-pointer overflow-hidden rounded-lg border bg-background text-left transition-colors hover:border-foreground/30 focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <ArtifactPeek m={m} />
        </button>

        {/* Title + primary actions */}
        <div className="flex flex-col gap-2">
          <div className="flex items-start gap-2.5">
            <IconBox tone={meta.tone} size="sm" file={!!item.path} className="mt-0.5">
              <ArtifactIcon type={item.type} />
            </IconBox>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <h3 className="text-sm font-semibold leading-snug break-words text-foreground">{item.title}</h3>
                <FormatTag label={meta.tag} tone={meta.tone} />
                <CostPill cost={week} className="shrink-0" />
              </div>
              <p className="text-xs text-muted-foreground">
                {meta.label} · v{item.version} · {ago(item.updatedAt)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 pt-1">
            <Button size="sm" onClick={() => openArtifact(item.id)} data-col-open={item.id} className="h-8 gap-1.5 px-3 text-xs">
              Open artifact
              <ArrowUpRight className="size-3.5" />
            </Button>
            {item.path && (
              <Button variant="outline" size="sm" onClick={() => openFile(item.path!)} className="h-8 px-2.5 text-xs">
                Raw file
              </Button>
            )}
            <MoreMenu m={m} ask={ask} className="ml-auto size-8 rounded-md opacity-100" />
          </div>
        </div>

        {/* Finder-style Information metadata table */}
        <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-1.5 border-t pt-3 text-xs">
          <dt className="text-muted-foreground">Kind</dt>
          <dd className="capitalize text-foreground">{item.type}</dd>

          <dt className="text-muted-foreground">Version</dt>
          <dd className="tabular-nums text-foreground">v{item.version}</dd>

          <dt className="text-muted-foreground">Modified</dt>
          <dd className="tabular-nums text-foreground">{formatDate(item.updatedAt)}</dd>

          <dt className="text-muted-foreground">Room</dt>
          <dd className="min-w-0 text-foreground">
            {roomChain.length === 0 ? (
              "Main chat"
            ) : (
              <span className="flex flex-wrap items-center gap-0.5">
                {roomChain.map((r, i) => (
                  <span key={r.id} className="inline-flex items-center gap-0.5">
                    {i > 0 && <ChevronRight className="size-3 text-muted-foreground" />}
                    <button onClick={() => onJumpRoom(r.id)} className="rounded hover:underline">
                      {r.title}
                    </button>
                  </span>
                ))}
              </span>
            )}
          </dd>

          {item.path && (
            <>
              <dt className="text-muted-foreground">File</dt>
              <dd className="min-w-0 break-all font-mono text-[11px] text-muted-foreground">{tilde(item.path)}</dd>
            </>
          )}

          {item.readOnly && (
            <>
              <dt className="text-muted-foreground">Access</dt>
              <dd className="text-muted-foreground">Read-only</dd>
            </>
          )}
        </dl>

        {/* Recent thread activity */}
        <div className="flex flex-col gap-1.5 border-t pt-3">
          <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Thread</div>
          <Recent id={item.id} />
        </div>
      </div>
    </aside>
  )
}

function RoomInspector({
  room,
  onSelectMember,
  ask,
}: {
  room: RoomItem
  onSelectMember: (id: number) => void
  ask: (a: Act) => void
}) {
  const { list, rooms } = useArtifactCatalog()
  const members = membersOf(list, rooms, room.id)
  const subRooms = members.filter((x) => x.kind === "room").length
  const artifacts = members.length - subRooms
  const week = costIn(room.id, useThreadCosts().week, list, rooms)
  const isArchive = room.title === "Archive"
  const m: Extract<Member, { kind: "room" }> = { kind: "room", item: room }

  return (
    <aside
      data-col-room-inspector={room.id}
      className="flex h-full min-h-0 min-w-[280px] flex-1 flex-col overflow-y-auto overscroll-contain bg-background/60 p-5 select-text"
    >
      <div className="mx-auto flex w-full max-w-md flex-col gap-4">
        <div className="flex items-start gap-3">
          <IconBox tone={isArchive ? "slate" : "sky"} size="md">
            <RoomIcon open archive={isArchive} className="size-5" />
          </IconBox>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="truncate text-sm font-semibold text-foreground">{room.title}</h3>
              <CostPill cost={week} className="shrink-0" />
            </div>
            <p className="text-xs text-muted-foreground">
              {[
                subRooms > 0 && `${subRooms} ${subRooms === 1 ? "room" : "rooms"}`,
                artifacts > 0 && `${artifacts} ${artifacts === 1 ? "artifact" : "artifacts"}`,
                !members.length && "Empty room",
                ago(room.updatedAt),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button size="sm" onClick={() => openArtifact(room.id)} className="h-8 gap-1.5 px-3 text-xs">
            Open room thread
            <ArrowUpRight className="size-3.5" />
          </Button>
          <Button variant="outline" size="sm" onClick={() => ask({ m, what: "room" })} className="h-8 gap-1 px-2.5 text-xs">
            <FolderPlus className="size-3.5" />
            New room
          </Button>
          <MoreMenu m={m} ask={ask} className="ml-auto size-8 rounded-md opacity-100" />
        </div>

        {members.length > 0 && (
          <div className="rounded-lg border bg-background">
            <RoomPeek id={room.id} onPick={(picked) => onSelectMember(picked.item.id)} />
          </div>
        )}

        <div className="flex flex-col gap-1.5 border-t pt-3">
          <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">Recent in room thread</div>
          <Recent id={room.id} />
        </div>
      </div>
    </aside>
  )
}
