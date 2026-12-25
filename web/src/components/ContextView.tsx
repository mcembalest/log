// Context entry point in a thread's RawBar: opens the unified Memory & Context organ scoped to that thread's
// live context URL, starting on the Token Map lens with full access to Memory topics and Breakdown.
import { useMemo, useState } from "react"
import { Gauge } from "lucide-react"
import { useArtifactCatalog } from "@/components/ArtifactCard"
import { MemoryNav } from "@/components/nav/MemoryNav"

export function ContextButton({ url }: { url: string }) {
  const [open, setOpen] = useState(false)
  const { list, rooms } = useArtifactCatalog()
  const threadTitle = useMemo(() => {
    const m = /^\/api\/artifacts\/(\d+)\/context$/.exec(url)
    if (!m) return undefined
    const id = Number(m[1])
    return (rooms.find((r) => r.id === id) ?? list.find((i) => i.id === id))?.title ?? `Thread ${id}`
  }, [url, list, rooms])

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="mr-2 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        title="Inspect live working memory & Memory topics"
        data-context-open
      >
        <Gauge className="size-4" /> Context
      </button>
      {open && <MemoryNav contextUrl={url} threadTitle={threadTitle} initialTab="map" onClose={() => setOpen(false)} />}
    </>
  )
}
