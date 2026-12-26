// Progressive-disclosure provenance popover for a Library reading: keeps the first reading minimal, and on demand
// reveals the versioned source fingerprint, catalog note, citing artifacts (by version), memory/decisions, threads
// (including Main chat) and todos.
import { useState } from "react"
import { BookMarked, CheckSquare, FileText, MessagesSquare, Scale } from "lucide-react"
import { openArtifact, rootOf, useArtifactCatalog } from "@/components/ArtifactCard"
import { OWNER } from "@/components/nav/flag"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { closeAll, openModal, replaceTop } from "@/lib/modals"
import { provenanceOf, type RefProvenance as ProvenanceData } from "@/lib/provenance"

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`)
const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })

export function RefProvenance({ path, className, jump }: { path: string; className: string; jump?: (id: number) => void }) {
  const root = rootOf(useArtifactCatalog().rooms)
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<ProvenanceData | null>()
  const [expanded, setExpanded] = useState(false)

  const load = () => {
    setData(undefined)
    provenanceOf(path).then(setData, () => setData(null))
  }

  const openThread = (thread: number, lastId: number) => {
    setOpen(false)
    if (thread === root && jump) {
      closeAll()
      setTimeout(() => jump(lastId), 300)
      return
    }
    replaceTop({ kind: "file", path, owner: thread })
  }

  const hasLinks = !!data && (data.artifacts.length > 0 || data.memory.length > 0 || data.threads.length > 0 || data.todos.length > 0)
  const note = data?.catalog?.text ?? ""
  const longNote = note.length > 220

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) {
          setExpanded(false)
          load()
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          title="Source, citations & threads"
          aria-label="Source, citations & threads"
          data-threads
          data-provenance
          className={className}
        >
          <MessagesSquare />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-auto p-3 text-xs">
        {data === null ? (
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span>Couldn’t load provenance.</span>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={load}>Retry</Button>
          </div>
        ) : data === undefined ? (
          <div className="py-1 text-muted-foreground">Loading source &amp; citations…</div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">Source &amp; trace</span>
                {data.file && (
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums" title={`SHA-256 ${data.file.sha256}`}>
                    {fmtSize(data.file.size)} · {fmtDate(data.file.mtime)}
                    {data.file.sha256 ? ` · ${data.file.sha256.slice(0, 7)}` : ""}
                  </span>
                )}
              </div>
              {data.catalog && (
                <div className="space-y-1 pt-0.5">
                  {data.catalog.section && (
                    <div className="text-[11px] text-muted-foreground">{data.catalog.section}</div>
                  )}
                  {note && (
                    <p className="leading-relaxed text-muted-foreground break-words">
                      {longNote && !expanded ? `${note.slice(0, 220).trimEnd()}…` : note}
                      {longNote && (
                        <button
                          type="button"
                          className="ml-1 text-foreground underline underline-offset-2"
                          onClick={() => setExpanded((v) => !v)}
                        >
                          {expanded ? "Less" : "More"}
                        </button>
                      )}
                    </p>
                  )}
                </div>
              )}
            </div>

            {data.artifacts.length > 0 && (
              <div className="space-y-1 border-t pt-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <FileText className="size-3" />
                  <span>Artifacts</span>
                </div>
                <div className="space-y-0.5">
                  {data.artifacts.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-accent"
                      onClick={() => {
                        setOpen(false)
                        openArtifact(a.id)
                      }}
                    >
                      <span className="truncate text-foreground">{a.title}</span>
                      <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                        v{a.version}
                        {a.count > 1 ? ` · ${a.count}×` : ""}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {data.memory.length > 0 && (
              <div className="space-y-1 border-t pt-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <Scale className="size-3" />
                  <span>Decisions &amp; memory</span>
                </div>
                <div className="space-y-0.5">
                  {data.memory.map((m) => (
                    <button
                      key={m.topic}
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-accent"
                      onClick={() => {
                        setOpen(false)
                        openModal({ kind: "file", path: `memory:${m.topic}`, owner: OWNER.memory })
                      }}
                    >
                      <span className="truncate text-foreground">{m.topic}</span>
                      {m.isDecision && (
                        <span className="ml-auto shrink-0 text-[11px] font-medium text-muted-foreground">decision</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {data.threads.length > 0 && (
              <div className="space-y-1 border-t pt-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <MessagesSquare className="size-3" />
                  <span>Threads</span>
                </div>
                <div className="space-y-0.5">
                  {data.threads.map((t) => (
                    <button
                      key={t.thread}
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-accent"
                      onClick={() => openThread(t.thread, t.lastId)}
                    >
                      <span className="truncate text-foreground">{t.thread === root ? "Main chat" : t.title}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted-foreground tabular-nums">{t.count}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {data.todos.length > 0 && (
              <div className="space-y-1 border-t pt-2">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <CheckSquare className="size-3" />
                  <span>Todos</span>
                </div>
                <div className="space-y-0.5">
                  {data.todos.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-accent"
                      onClick={() => {
                        setOpen(false)
                        openModal({ kind: "todo", id: t.id })
                      }}
                    >
                      <span className="truncate text-foreground">{t.text}</span>
                      <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{t.status}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {!hasLinks && (
              <div className="flex items-center justify-between gap-2 border-t pt-2 text-muted-foreground">
                <span>No citations or threads yet.</span>
                <button
                  type="button"
                  className="inline-flex shrink-0 items-center gap-1 text-foreground underline underline-offset-2"
                  onClick={() => {
                    setOpen(false)
                    replaceTop({ kind: "file", path, owner: OWNER.library })
                  }}
                >
                  <BookMarked className="size-3" />
                  Library thread
                </button>
              </div>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
