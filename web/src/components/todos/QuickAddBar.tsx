// Top '+' quick-add bar for the Fractal Kanban Inner Boundary:
// lets Max capture a personal task or dispatch directly to a room without opening a thread.
import { useEffect, useRef, useState } from "react"
import { Folder, Plus, Star, User } from "lucide-react"
import type { BoundaryRoomOption, QuickAddPayload } from "@/lib/todos-boundary"
import { cn } from "@/lib/utils"

export function QuickAddBar({
  rooms,
  fixedRoom,
  autoFocus = false,
  onSubmit,
}: {
  rooms: readonly BoundaryRoomOption[]
  /** When zoomed into a room (Slice 2), quick-add defaults and scopes directly to that room. */
  fixedRoom?: { id: number; title: string } | null
  autoFocus?: boolean
  onSubmit: (payload: QuickAddPayload) => Promise<boolean>
}) {
  const [text, setText] = useState("")
  const [target, setTarget] = useState<string>(fixedRoom ? `room:${fixedRoom.id}` : "personal")
  const [priority, setPriority] = useState(false)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setTarget(fixedRoom ? `room:${fixedRoom.id}` : "personal")
  }, [fixedRoom?.id])

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = text.trim()
    if (!clean || busy) return
    setBusy(true)
    const parsedTarget: QuickAddPayload["target"] = fixedRoom
      ? { roomId: fixedRoom.id }
      : target.startsWith("room:")
        ? { roomId: Number(target.slice(5)) }
        : "personal"
    const ok = await onSubmit({
      text: clean,
      target: parsedTarget,
      ...(priority ? { priority: true } : {}),
    })
    setBusy(false)
    if (ok) {
      setText("")
      setPriority(false)
      inputRef.current?.focus()
    }
  }

  return (
    <form
      onSubmit={(e) => void submit(e)}
      data-kb-quick-add
      className="kb-quick-add flex w-full min-w-0 flex-wrap items-center gap-1.5 sm:flex-nowrap"
    >
      <div className="relative flex basis-full items-center sm:min-w-0 sm:basis-auto sm:flex-1">
        <Plus className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={busy}
          data-kb-quick-add-input
          placeholder={
            fixedRoom
              ? `Add to ${fixedRoom.title} queue…`
              : "Add a personal task or send one to a folder…"
          }
          aria-label={fixedRoom ? `Add task to ${fixedRoom.title}` : "Add a personal task or send one to a folder"}
          className="kb-input h-8 w-full min-w-0 rounded-md pr-2.5 pl-8 text-xs placeholder:text-muted-foreground/75 focus:outline-none"
        />
      </div>

      <div className="flex w-full shrink-0 items-center justify-between gap-1.5 sm:w-auto sm:justify-end">
        {fixedRoom ? (
          <span
            data-kb-quick-add-scope
            className="kb-chip kb-chip-accent inline-flex h-8 items-center gap-1 px-2 text-xs font-medium"
          >
            <Folder className="size-3 shrink-0" />
            <span className="max-w-28 truncate">{fixedRoom.title}</span>
          </span>
        ) : (
          <label className="relative inline-flex items-center">
            <span className="sr-only">Target</span>
            <span className="pointer-events-none absolute left-2 text-muted-foreground">
              {target === "personal" ? <User className="size-3" /> : <Folder className="size-3" />}
            </span>
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              disabled={busy}
              data-kb-quick-add-target
              aria-label="Task target"
              className="kb-select h-8 max-w-40 cursor-pointer appearance-none rounded-md pr-6 pl-6 text-xs font-medium focus:outline-none"
            >
              <option value="personal">Your Move</option>
              {rooms.map((r) => (
                <option key={r.id} value={`room:${r.id}`}>
                  {r.title}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPriority((v) => !v)}
            disabled={busy}
            aria-pressed={priority}
            data-kb-quick-add-pin
            title={priority ? "Pinned to top" : "Pin to top"}
            className={cn(
              "kb-icon-btn inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors",
              priority && "kb-icon-btn-on",
            )}
          >
            <Star className={cn("size-3.5", priority && "fill-current")} />
          </button>

          <button
            type="submit"
            disabled={busy || !text.trim()}
            data-kb-quick-add-submit
            className="kb-btn-primary inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-3 text-xs font-semibold transition-opacity disabled:cursor-not-allowed disabled:opacity-45"
          >
            <span>{busy ? "Adding…" : "Add"}</span>
          </button>
        </div>
      </div>
    </form>
  )
}
