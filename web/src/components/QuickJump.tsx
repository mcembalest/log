// QuickJump (Cmd+K / top-bar search button): instant unified jump across Log's systems, live Rexcel cels + listening
// TCP ports, Library sources, files and folders, and open todos. Inspired by pi-roam's unified switcher; zero extra deps.
import { names } from "@/lib/vocabulary"
import { useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { CheckSquare, Compass, Layers, Search, Terminal, X } from "lucide-react"
import { ArtifactIcon, DiskFileIcon, RoomIcon } from "@/components/FileIcon"
import { useArtifactCatalog, type ArtifactType } from "@/components/ArtifactCard"
import { LIBRARY, openModal, type Modal } from "@/lib/modals"
import { Button } from "@/components/ui/button"
import type { Todo } from "@/components/TodoModal"
import { cn } from "@/lib/utils"

type DirEntry = { name: string; dir?: boolean }
type SheetCelLite = { label?: string; state?: string; title?: string; job?: { title?: string; todo?: string }; ports?: number[]; proc?: string }

type Entry = {
  id: string
  group: "Systems" | "Cels" | typeof names.library | typeof names.folders | typeof names.files | "Todos"
  title: string
  hint?: string
  modal: Modal
}

const SYSTEM_ENTRIES: Entry[] = [
  { id: "sys:topos", group: "Systems", title: `${names.topos} Organigram`, hint: "Live organigram, Mesh membrane, obligations & folders", modal: { kind: "topos", tab: "organigram" } },
  { id: "sys:topos-mesh", group: "Systems", title: `${names.topos} Mesh`, hint: "Live membrane, Devices × Accounts & SSE traffic", modal: { kind: "topos", tab: "organigram", focus: "membrane" } },
  { id: "sys:topos-timeweave", group: "Systems", title: `${names.topos} Timeweave`, hint: "Live thread-map, stalks, workers & delivery", modal: { kind: "topos", tab: "timeweave" } },
  { id: "sys:topos-timewire", group: "Systems", title: `${names.topos} Timewire`, hint: "4D braided cable of Log's full history", modal: { kind: "topos", tab: "timewire" } },
  { id: "sys:artifacts", group: "Systems", title: names.files, hint: "Browse folders, files and their threads", modal: { kind: "artifacts" } },
  { id: "sys:threads", group: "Systems", title: `${names.topos} Threads`, hint: "Turns, spend and who talks to whom", modal: { kind: "topos", tab: "organigram", focus: "threads" } },
  { id: "sys:todos", group: "Systems", title: "Todos", hint: "Open list & gates waiting on you", modal: { kind: "todos" } },
  { id: "sys:library", group: "Systems", title: names.library, hint: "Papers, books & long-term files", modal: { kind: "file", path: LIBRARY } },
  { id: "sys:settings", group: "Systems", title: "System · Settings", hint: "Config, schedules, plugins & server", modal: { kind: "system", tab: "settings" } },
  { id: "sys:memory", group: "Systems", title: "System · Memory & Context", hint: "Pinned topics & global context", modal: { kind: "system", tab: "memory" } },
  { id: "sys:workers", group: "Systems", title: `${names.plex} · Workers & Terminals`, hint: "Rexcel cels, jobs & Rex terminals", modal: { kind: "plex" } },
  { id: "sys:design", group: "Systems", title: "System · Design Kit", hint: "Tokens, primitives & thread wardrobe", modal: { kind: "system", tab: "design" } },
  { id: "sys:usage", group: "Systems", title: "Usage & Plans", hint: "Cost, allocation & billing clarity", modal: { kind: "cost" } },
  { id: "sys:secrets", group: "Systems", title: "Secrets", hint: "Keychain list", modal: { kind: "secrets" } },
]

export function QuickJump({ todos }: { todos: Todo[] }) {
  const { list: artifacts, rooms } = useArtifactCatalog()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const [idx, setIdx] = useState(0)
  const [cels, setCels] = useState<[string, SheetCelLite][]>([])
  const [refFiles, setRefFiles] = useState<DirEntry[]>([])
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setOpen((v) => !v)
      } else if (e.key === "Escape") {
        setOpen(false)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  useEffect(() => {
    if (!open) return
    setQ("")
    setIdx(0)
    setTimeout(() => inputRef.current?.focus(), 10)
    fetch("/api/sheet")
      .then((r) => (r.ok ? r.json() : undefined))
      .then((s) => {
        if (s?.cels && typeof s.cels === "object") setCels(Object.entries(s.cels as Record<string, SheetCelLite>))
      })
      .catch(() => {})
    fetch(`/api/dir?path=${encodeURIComponent(LIBRARY)}`)
      .then((r) => (r.ok ? r.json() : undefined))
      .then((d) => Array.isArray(d?.entries) && setRefFiles(d.entries))
      .catch(() => {})
  }, [open])

  const items = useMemo<Entry[]>(() => {
    const celEntries: Entry[] = cels.slice(0, 30).map(([addr, c]) => {
      const ports = c.ports?.length ? ` · :${c.ports.join(" :")}` : ""
      const label = c.job?.title || c.title || c.proc || "shell"
      return {
        id: `cel:${addr}`,
        group: "Cels",
        title: `cel ${addr} · ${label.slice(0, 56)}`,
        hint: `${c.state || "idle"}${ports}`,
        modal: { kind: "plex", cel: { label: addr } },
      }
    })
    const refEntries: Entry[] = refFiles.slice(0, 40).map((f) => ({
      id: `ref:${f.name}`,
      group: names.library,
      title: f.name,
      hint: f.dir ? `${names.library} folder` : `${names.library} file`,
      modal: { kind: "file", path: `${LIBRARY}/${f.name}` },
    }))
    const todoEntries: Entry[] = todos
      .filter((t) => t.status !== "done")
      .slice(0, 40)
      .map((t) => ({
        id: `todo:${t.id}`,
        group: "Todos",
        title: t.text,
        hint: t.gate ? `gate · ${t.id}` : `${t.status} · ${t.id}`,
        modal: { kind: "todo", id: t.id },
      }))
    const roomEntries: Entry[] = rooms
      .filter((r) => r.home != null)
      .slice(0, 60)
      .map((r) => ({
        id: `room:${r.id}`,
        group: names.folders,
        title: r.title || `Folder ${r.id}`,
        hint: `folder · #${r.id}`,
        modal: { kind: "artifact", id: r.id },
      }))
    const artEntries: Entry[] = artifacts.slice(0, 120).map((a) => ({
      id: `art:${a.id}`,
      group: names.files,
      title: a.title || `File ${a.id}`,
      hint: `${a.type || "doc"} · #${a.id}`,
      modal: { kind: "artifact", id: a.id },
    }))
    const all = [...SYSTEM_ENTRIES, ...celEntries, ...refEntries, ...todoEntries, ...roomEntries, ...artEntries]
    const needle = q.trim().toLowerCase()
    if (!needle) return [...SYSTEM_ENTRIES, ...celEntries.slice(0, 4), ...refEntries.slice(0, 4), ...todoEntries.slice(0, 5), ...roomEntries.slice(0, 3), ...artEntries.slice(0, 6)]
    const terms = needle.split(/\s+/)
    return all
      .filter((e) => {
        const aliases = e.group === names.folders ? `${names.files} rooms artifacts` : e.group === names.files ? "artifacts" : ""
        const hay = `${e.title} ${e.hint ?? ""} ${e.group} ${aliases}`.toLowerCase()
        return terms.every((t) => hay.includes(t))
      })
      .slice(0, 26)
  }, [q, todos, artifacts, cels, refFiles])

  useEffect(() => {
    setIdx(0)
  }, [q])

  const pick = (entry?: Entry) => {
    if (!entry) return
    setOpen(false)
    openModal(entry.modal)
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => setOpen(true)}
        aria-label="Quick jump (Cmd+K)"
        title="Quick jump (⌘K)"
        className="text-muted-foreground hover:text-foreground"
      >
        <Search className="size-4" />
      </Button>
      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-3 pt-[12vh] backdrop-blur-xs"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setOpen(false)
            }}
          >
            <div className="flex max-h-[70vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border bg-background shadow-2xl">
              <div className="flex items-center gap-2 border-b px-3 py-2.5">
                <Search className="size-4 shrink-0 text-muted-foreground" />
                <input
                  ref={inputRef}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault()
                      setIdx((i) => Math.min(items.length - 1, i + 1))
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault()
                      setIdx((i) => Math.max(0, i - 1))
                    } else if (e.key === "Enter") {
                      e.preventDefault()
                      pick(items[idx])
                    }
                  }}
                  placeholder={`Jump to a system, worker, ${names.library} source, Log file, folder or todo…`}
                  className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                />
                <button type="button" onClick={() => setOpen(false)} className="rounded p-1 text-muted-foreground hover:bg-muted">
                  <X className="size-4" />
                </button>
              </div>
              <div className="overflow-y-auto p-1.5">
                {items.length === 0 ? (
                  <div className="px-3 py-6 text-center text-xs text-muted-foreground">No matches</div>
                ) : (
                  items.map((item, i) => {
                    const icon =
                      item.group === "Cels" ? (
                        <Terminal className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      ) : item.group === names.library ? (
                        <DiskFileIcon name={item.title} dir={item.hint === `${names.library} folder`} />
                      ) : item.group === "Todos" ? (
                        <CheckSquare className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      ) : item.group === names.files || item.group === names.folders ? (
                        item.group === names.folders ? (
                          <RoomIcon archive={item.title === "Archive"} />
                        ) : (
                          <ArtifactIcon type={(item.hint as ArtifactType) || "markdown"} />
                        )
                      ) : item.id === "sys:workers" ? (
                        <Terminal className="size-4 shrink-0 text-muted-foreground" />
                      ) : item.id === "sys:threads" ? (
                        <Compass className="size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <Layers className="size-4 shrink-0 text-muted-foreground" />
                      )
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setIdx(i)}
                        onClick={() => pick(item)}
                        className={cn(
                          "flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors",
                          i === idx ? "bg-muted text-foreground" : "text-foreground/85 hover:bg-muted/60",
                        )}
                      >
                        {icon}
                        <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
                        {item.hint && <span className="shrink-0 truncate text-[11px] text-muted-foreground max-w-44">{item.hint}</span>}
                      </button>
                    )
                  })
                )}
              </div>
              <div className="hidden items-center justify-between border-t px-3 py-1.5 text-[11px] text-muted-foreground sm:flex">
                <span>↑↓ move · ↵ open · esc close</span>
                <span>⌘K</span>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
