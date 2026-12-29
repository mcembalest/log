// Fast-jump active places ribbon shared across both faces of Todos ⟲ Topos.
// Gives Max redundant 1-click paths to active rooms (drilled straight into Files), recent active artifacts/threads,
// and Files itself without needing to flip modes or hunt through menus.
import { useMemo } from "react"
import { ArrowUpRight, FileText, Folder, FolderTree } from "lucide-react"
import { openArtifact, useArtifactCatalog } from "@/components/ArtifactCard"
import type { Todo } from "@/components/TodoModal"
import { rankActivePlaces } from "@/lib/active-places"
import { cn } from "@/lib/utils"

export { rankActivePlaces, resolvePlace, trailToMember, type PlaceKind, type ResolvedPlace } from "@/lib/active-places"

export function ActivePlacesStrip({
  todos,
  onOpenFiles,
  onSelectRoom,
  activeRoomId,
  compact = false,
  showFilesButton = true,
  className,
}: {
  todos: readonly Todo[]
  /** Opens Files, optionally pre-drilled straight to a room or artifact id. */
  onOpenFiles: (focusId?: number) => void
  /** Optional handler for room pills (e.g. Organigram zooms into #topos/room/<id> instead of leaving for Files). */
  onSelectRoom?: (roomId: number) => void
  /** Highlights the currently zoomed room pill when present. */
  activeRoomId?: number | null
  /** Compact single-line ribbon mode (e.g. docked under the Organigram toolbar). */
  compact?: boolean
  showFilesButton?: boolean
  className?: string
}) {
  const { list, rooms } = useArtifactCatalog()
  const ranked = useMemo(
    () => rankActivePlaces(todos, list, rooms, { maxRooms: compact ? 4 : 5, maxArtifacts: compact ? 6 : 7 }),
    [todos, list, rooms, compact],
  )

  if (!showFilesButton && ranked.rooms.length === 0 && ranked.artifacts.length === 0) return null

  return (
    <nav
      aria-label="Active places fast jump"
      data-active-places-strip={compact ? "compact" : "full"}
      className={cn(
        "flex w-full min-w-0 shrink-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        compact
          ? "border-b border-border/80 bg-muted/20 px-3 py-1.5"
          : "mb-4 border-b border-border/70 pb-3",
        className,
      )}
    >
      {showFilesButton && (
        <button
          type="button"
          data-fast-files
          onClick={() => onOpenFiles()}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-foreground/25 bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-foreground/50 hover:bg-muted"
          title="Open Files to browse folders, files and threads"
        >
          <FolderTree className="size-3.5 shrink-0" />
          <span>Files</span>
        </button>
      )}

      {ranked.rooms.length > 0 && (
        <>
          <span className="shrink-0 pl-1 font-mono text-meta tracking-wider text-muted-foreground uppercase">Folders</span>
          {ranked.rooms.map((r) => {
            const active = activeRoomId != null && activeRoomId === r.id
            return (
              <button
                key={`room-${r.id}`}
                type="button"
                data-place-room={r.id}
                aria-current={active ? "page" : undefined}
                onClick={() => (onSelectRoom ? onSelectRoom(r.id) : onOpenFiles(r.id))}
                title={onSelectRoom ? `Open the ${r.title} folder` : `Open ${r.title} folder in Files`}
                className={cn(
                  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs text-foreground transition-colors hover:border-foreground/40 hover:bg-muted",
                  active ? "border-foreground/50 bg-muted font-medium" : "border-border/80 bg-background/80",
                )}
              >
                <Folder className="size-3 shrink-0 text-muted-foreground" />
                <span className="max-w-28 truncate">{r.title}</span>
                {r.openTodos > 0 && (
                  <span className="rounded-sm bg-muted px-1 font-mono text-meta text-muted-foreground tabular-nums">
                    {r.openTodos}
                  </span>
                )}
              </button>
            )
          })}
        </>
      )}

      {ranked.artifacts.length > 0 && (
        <>
          <span className="shrink-0 pl-1.5 font-mono text-meta tracking-wider text-muted-foreground uppercase">Active</span>
          {ranked.artifacts.map((a) => (
            <button
              key={`art-${a.id}`}
              type="button"
              data-place-artifact={a.id}
              onClick={() => openArtifact(a.id)}
              title={a.roomTitle ? `Open ${a.title} (${a.roomTitle})` : `Open ${a.title}`}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/70 px-2 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:bg-muted hover:text-foreground"
            >
              <FileText className="size-3 shrink-0 opacity-75" />
              <span className="max-w-32 truncate">{a.title}</span>
              <ArrowUpRight className="size-2.5 shrink-0 opacity-60" />
            </button>
          ))}
        </>
      )}
    </nav>
  )
}
