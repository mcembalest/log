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
  compact = false,
  showFilesButton = true,
  className,
}: {
  todos: readonly Todo[]
  /** Opens Files, optionally pre-drilled straight to a room or artifact id. */
  onOpenFiles: (focusId?: number) => void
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
        "flex w-full min-w-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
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
          title="Open Files (rooms, artifacts, and live threads)"
        >
          <FolderTree className="size-3.5 shrink-0" />
          <span>Files</span>
        </button>
      )}

      {ranked.rooms.length > 0 && (
        <>
          <span className="shrink-0 pl-1 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Rooms</span>
          {ranked.rooms.map((r) => (
            <button
              key={`room-${r.id}`}
              type="button"
              data-place-room={r.id}
              onClick={() => onOpenFiles(r.id)}
              title={`Open ${r.title} room in Files`}
              className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-background/80 px-2 text-xs text-foreground transition-colors hover:border-foreground/40 hover:bg-muted"
            >
              <Folder className="size-3 shrink-0 text-muted-foreground" />
              <span className="max-w-28 truncate">{r.title}</span>
              {r.openTodos > 0 && (
                <span className="rounded-sm bg-muted px-1 font-mono text-[10px] text-muted-foreground tabular-nums">
                  {r.openTodos}
                </span>
              )}
            </button>
          ))}
        </>
      )}

      {ranked.artifacts.length > 0 && (
        <>
          <span className="shrink-0 pl-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Active</span>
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
