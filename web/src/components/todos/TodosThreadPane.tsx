// Embedded live Todos ⟲ Topos dual-identity thread docked beside BOTH faces of the #todos / #topos workspace.
// Integration across the total topos produces todos; this single thread stays mounted across face flips so the user
// can steer goals, navigate the topos, switch to a zoomed room's thread, or ask Todos ⟲ Topos to reconfigure the UI.
import { useEffect, useMemo, useState } from "react"
import { ArrowUpRight, MessageSquare, PanelLeftClose } from "lucide-react"
import { openArtifact, setInlineArtifact, useArtifactCatalog, useArtifactThread } from "@/components/ArtifactCard"
import { OwnerThread } from "@/components/nav/Thread"
import { MAIN, organ } from "@/lib/instance"
import { cn } from "@/lib/utils"

export type TodosThreadTarget = "todos" | "room"

export function resolveTodosThreadTarget({
  todosId,
  roomId,
  target,
}: {
  todosId: number
  roomId: number | null
  target: TodosThreadTarget
}): number {
  if (target === "room" && roomId != null && Number.isInteger(roomId) && roomId > MAIN) {
    return roomId
  }
  return todosId
}

export function TodosThreadPane({
  roomId,
  roomTitle,
  streamActive,
  onCollapse,
  onSettled,
}: {
  roomId: number | null
  roomTitle?: string
  streamActive: boolean
  onCollapse?: () => void
  onSettled?: () => void
}) {
  const todosId = organ("todos")
  const hasRoomThread = roomId != null && Number.isInteger(roomId) && roomId > MAIN && roomId !== todosId
  const [target, setTarget] = useState<TodosThreadTarget>("todos")

  // Reset to the Todos thread whenever exiting a room.
  useEffect(() => {
    if (!hasRoomThread) setTarget("todos")
  }, [hasRoomThread])

  const activeThreadId = useMemo(
    () => resolveTodosThreadTarget({ todosId, roomId, target }),
    [todosId, roomId, target],
  )

  const canStream = activeThreadId > MAIN
  useEffect(() => {
    if (!streamActive || !canStream) {
      setInlineArtifact(undefined, "todos")
      return
    }
    setInlineArtifact(activeThreadId, "todos")
    return () => setInlineArtifact(undefined, "todos")
  }, [activeThreadId, canStream, streamActive])

  const { open } = useArtifactCatalog()
  const thread = useArtifactThread()
  const isBusy = open === activeThreadId && thread.live.busy

  if (!canStream) {
    return (
      <div
        className="flex h-full min-h-0 flex-col items-center justify-center p-4 text-center text-xs text-muted-foreground"
        data-todos-thread-unavailable
      >
        Todos thread is unavailable in this demo build.
      </div>
    )
  }

  const head = (
    <div className="flex w-full min-w-0 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-1.5">
        <MessageSquare className="size-3.5 shrink-0 text-foreground/75" />
        <span className="truncate font-medium text-foreground">
          {target === "room" && hasRoomThread ? `${roomTitle ?? `Folder ${roomId}`} thread` : "Todos ⟲ Topos"}
        </span>
        {isBusy && (
          <span
            aria-label="Working"
            className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
            data-todos-thread-busy
          />
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {hasRoomThread && (
          <div
            role="group"
            aria-label="Thread target"
            className="inline-flex items-center rounded-md border bg-muted/40 p-0.5 text-[11px]"
            data-todos-thread-target
          >
            <button
              type="button"
              onClick={() => setTarget("todos")}
              data-todos-thread-pick="todos"
              className={cn(
                "cursor-pointer rounded px-1.5 py-0.5 transition-colors",
                target === "todos" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Todos
            </button>
            <button
              type="button"
              onClick={() => setTarget("room")}
              data-todos-thread-pick="room"
              className={cn(
                "max-w-24 cursor-pointer truncate rounded px-1.5 py-0.5 transition-colors",
                target === "room" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
              title={roomTitle ?? `Folder ${roomId}`}
            >
              {roomTitle ?? "Folder"}
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={() => openArtifact(activeThreadId)}
          title="Open full thread and design doc"
          aria-label="Open full thread"
          data-todos-thread-open-full
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowUpRight className="size-3.5" />
        </button>
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            title="Hide Todos ⟲ Topos thread"
            aria-label="Hide Todos ⟲ Topos thread"
            data-todos-thread-hide
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <PanelLeftClose className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col" data-todos-thread-root={activeThreadId}>
      <OwnerThread
        key={activeThreadId}
        owner={activeThreadId}
        head={head}
        emptyText="Talk to Todos ⟲ Topos — steer goals, navigate the topos, or reconfigure this view."
        onSettled={onSettled}
      />
    </div>
  )
}
