// Artifacts in the nav shell: macOS Finder-style columns (ArtifactsColumns) or the icon-grid RoomTree, switched in the
// toolbar (remembered in view state). A search lists hits as the shell's rows, each with where it lives; the preview
// and the open (thread left, editor right) are the artifact's own.
import { useEffect, useMemo, useState } from "react"
import { Columns3, LayoutGrid } from "lucide-react"
import { PreviewTrigger } from "@/components/ArtifactPreview"
import { homePath, MemberOrder, openArtifact, rootOf, RoomTree, useArtifactCatalog, type Member } from "@/components/ArtifactCard"
import { ARTIFACT_META, ArtifactIcon, FormatTag, RoomIcon } from "@/components/FileIcon"
import { CostAlert } from "@/components/CostAlert"
import { ArtifactsColumns } from "@/components/nav/ArtifactsColumns"
import { matches, NavRow, NavShell, NoHits, useSort } from "@/components/nav/Shell"
import { costIn, useThreadCosts } from "@/lib/threadCost"
import { cn } from "@/lib/utils"
import { adopt, useView } from "@/lib/view"

const SORTS = { recent: "Recent", name: "Name", cost: "Cost" }
type ViewMode = "columns" | "grid"
adopt("nav.view.artifacts", "nav.view.artifacts", (s) => s)

export function ArtifactsNav({
  onClose,
  embedded,
  focus,
}: {
  onClose: () => void
  embedded?: boolean
  focus?: { id: number; seq: number } | null
}) {
  const { list, rooms } = useArtifactCatalog()
  const [q, setQ] = useState("")
  const [sort, setSort] = useSort<keyof typeof SORTS>("artifacts", SORTS, "recent")
  const [rawView, setView] = useView<string>("nav.view.artifacts", "columns")
  const view: ViewMode = rawView === "grid" ? "grid" : "columns"

  useEffect(() => {
    if (!focus) return
    setQ("")
    if (rawView !== "columns") setView("columns")
  }, [focus, rawView, setView])
  // Cost: this week's figure (/api/cost/items, a room summing its members), the highest first.
  const week = useThreadCosts().week
  const order = useMemo(() => {
    if (sort === "name") return (a: Member, b: Member) => a.item.title.localeCompare(b.item.title)
    if (sort === "cost") return (a: Member, b: Member) => costIn(b.item.id, week, list, rooms) - costIn(a.item.id, week, list, rooms) || b.item.updatedAt - a.item.updatedAt
    return null
  }, [sort, week, list, rooms])
  const n = list.length
  const r = rooms.filter((x) => x.home != null).length
  const searching = !!q.trim()
  const columnsMode = !searching && view === "columns"
  const viewToggle = (
    <div role="group" aria-label="View mode" className="inline-flex h-9 shrink-0 items-center rounded-md border bg-muted/40 p-0.5" data-artifacts-view-toggle>
      <button
        type="button"
        aria-pressed={view === "columns"}
        onClick={() => setView("columns")}
        title="Columns view"
        data-artifacts-view="columns"
        className={cn(
          "inline-flex h-7.5 items-center gap-1 rounded-sm px-2 text-xs transition-colors",
          view === "columns" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <Columns3 className="size-3.5" />
        <span className="hidden sm:inline">Columns</span>
      </button>
      <button
        type="button"
        aria-pressed={view === "grid"}
        onClick={() => setView("grid")}
        title="Grid view"
        data-artifacts-view="grid"
        className={cn(
          "inline-flex h-7.5 items-center gap-1 rounded-sm px-2 text-xs transition-colors",
          view === "grid" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <LayoutGrid className="size-3.5" />
        <span className="hidden sm:inline">Grid</span>
      </button>
    </div>
  )
  return (
    <NavShell
      organ="artifacts"
      sub={`${n} ${n === 1 ? "file" : "files"} · ${r} ${r === 1 ? "folder" : "folders"}`}
      lesson="artifacts"
      q={q}
      setQ={setQ}
      placeholder="Search"
      sorts={SORTS}
      sort={sort}
      setSort={setSort}
      tools={viewToggle}
      flush={columnsMode}
      embedded={embedded}
      onClose={onClose}
    >
      {columnsMode ? (
        <ArtifactsColumns order={order} archiveLast={sort !== "cost"} focus={focus} />
      ) : (
        <div className="p-2 @3xl/nav:px-5 @3xl/nav:py-4">
          <MemberOrder.Provider value={order}>
            {searching ? (
              <Hits q={q} order={order} />
            ) : (
              <RoomTree room={rootOf(rooms)} label="Main chat" empty="No Log files yet. Ask Log to create a document, diagram or page, or open a text file from Library as a Log file." />
            )}
          </MemberOrder.Provider>
        </div>
      )}
    </NavShell>
  )
}

function Hits({ q, order }: { q: string; order: ((a: Member, b: Member) => number) | null }) {
  const { list, rooms } = useArtifactCatalog()
  const week = useThreadCosts().week
  // Where it lives, as its rooms (Log › Workers); the main chat when it lives there.
  const where = (id: number) => homePath(rooms, list, id).filter((x) => x.home != null).map((x) => x.title).join(" › ") || "Main chat"
  const hits: Member[] = [
    ...rooms.filter((x) => x.home != null && matches(q, `${x.title} ${where(x.id)}`)).map((item) => ({ kind: "room" as const, item })),
    ...list.filter((x) => matches(q, `${x.title} ${x.type} ${x.path ?? ""} ${where(x.id)}`)).map((item) => ({ kind: "artifact" as const, item })),
  ].sort(order ?? ((a, b) => b.item.updatedAt - a.item.updatedAt))
  if (!hits.length) return <NoHits q={q} />
  return (
    <div className="flex flex-col" data-nav-hits>
      {hits.map((m) => {
        const file = m.kind === "artifact" ? m.item.path?.replace(/^\/Users\/[^/]+/, "~") : undefined
        const cost = costIn(m.item.id, week, list, rooms)
        const tone = m.kind === "room" ? (m.item.title === "Archive" ? "slate" : "sky") : (ARTIFACT_META[m.item.type]?.tone ?? "slate")
        return (
          <NavRow
            key={`${m.kind}:${m.item.id}`}
            icon={m.kind === "room" ? <RoomIcon archive={m.item.title === "Archive"} /> : <ArtifactIcon type={m.item.type} />}
            tone={tone}
            tag={m.kind === "artifact" ? <FormatTag label={ARTIFACT_META[m.item.type]?.tag ?? m.item.type} tone={tone} /> : undefined}
            title={m.item.title}
            meta={file ? `${where(m.item.id)} · ${file}` : where(m.item.id)}
            alert={<CostAlert cost={cost} item={{ kind: m.kind, id: m.item.id }} />}
            onOpen={() => openArtifact(m.item.id)}
            wrap={(row) => <PreviewTrigger m={m}>{row}</PreviewTrigger>}
            data-artifact-item={m.item.id}
          />
        )
      })}
    </div>
  )
}
