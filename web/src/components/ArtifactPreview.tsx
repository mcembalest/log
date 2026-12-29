// A peek at an artifact or room without opening it, wherever one is drawn as a link (columns, tiles, chat cards,
// "Told" lines). Delegates hover/touch timing to PeekTrigger (warm hover switching, click/scroll dismiss).
import { useEffect, useState } from "react"
import Markdown from "react-markdown"
import { viewerMarkdown } from "@/components/Prose"
import { membersOf, openArtifact, useArtifactCatalog, type Member } from "@/components/ArtifactCard"
import { ARTIFACT_META, ArtifactIcon, FormatTag, IconBox, RoomIcon } from "@/components/FileIcon"
import { PeekTrigger } from "@/components/nav/Peek"
import { CostPill } from "@/components/CostPill"
import { VisualArtifactFrame } from "@/components/VisualFrame"
import { parseArtifactScheme, stripMarkdownFrontmatter } from "@/lib/artifact-scheme"
import { useVisualIdentity } from "@/lib/visual"
import { costIn, useThreadCosts } from "@/lib/threadCost"
import { cn } from "@/lib/utils"
import { embedFetch } from "@/lib/embed"

// ---- Fetches, each once per key ----
type Said = { who: string; text: string; at?: number }
const cache = new Map<string, Promise<unknown>>()
const once = <T,>(key: string, get: () => Promise<T>): Promise<T> => {
  if (!cache.has(key)) {
    const p = get()
    p.catch(() => cache.delete(key))
    cache.set(key, p)
  }
  return cache.get(key) as Promise<T>
}
const getJson = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
const sourceOf = (id: number, n: number) => once<{ source: string }>(`src:${id}:${n}`, () => getJson(`/api/artifacts/${id}?version=${n}`))
const frameOf = (id: number, n: number) =>
  once<string | null>(`frame:${id}:${n}`, () =>
    embedFetch(`/api/artifacts/${id}/frame?version=${n}`).then((r) =>
      r.status === 204 ? null : r.ok ? r.text().then((t) => t.split("__ARTIFACT_ORIGIN__").join(location.origin)) : Promise.reject(new Error(String(r.status))),
    ),
  )
const recentOf = (id: number) => {
  const key = `recent:${id}:${Math.floor(Date.now() / 30_000)}`
  return once<Said[]>(key, () => getJson(`/api/artifacts/${id}/recent?n=2`))
}
function useLoad<T>(load: () => Promise<T> | undefined, deps: unknown[]): T | undefined | "error" {
  const [v, setV] = useState<T | "error">()
  useEffect(() => {
    let live = true
    setV(undefined)
    load()?.then(
      (x) => live && setV(x),
      () => live && setV("error"),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return v
}

export const ago = (t: number) => {
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

// ---- The preview itself ----
export function Preview({ m }: { m: Member }) {
  const { list, rooms } = useArtifactCatalog()
  const count = m.kind === "room" ? membersOf(list, rooms, m.item.id).length : 0
  const sub = m.kind === "room" ? `folder · ${count} ${count === 1 ? "item" : "items"}` : `${m.item.type} · v${m.item.version}`
  const home = rooms.find((r) => r.id === m.item.home)
  const where = home && (home.home == null ? "main chat" : home.title)
  const week = costIn(m.item.id, useThreadCosts().week, list, rooms)
  const tone = m.kind === "room" ? (m.item.title === "Archive" ? "slate" : "sky") : (ARTIFACT_META[m.item.type]?.tone ?? "slate")
  return (
    <div className="flex flex-col gap-2.5" data-artifact-preview={m.item.id}>
      <div className="flex items-start gap-2.5">
        <IconBox tone={tone} size="sm" file={m.kind === "artifact" && !!m.item.path}>
          {m.kind === "room" ? <RoomIcon archive={m.item.title === "Archive"} /> : <ArtifactIcon type={m.item.type} />}
        </IconBox>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium">{m.item.title}</span>
            {m.kind === "artifact" && <FormatTag label={ARTIFACT_META[m.item.type]?.tag ?? m.item.type} tone={tone} />}
            <CostPill cost={week} className="shrink-0" />
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {[sub, where && `in ${where}`, ago(m.item.updatedAt)].filter(Boolean).join(" · ")}
          </div>
        </div>
      </div>
      <div className="relative h-40 overflow-hidden rounded-md border bg-background">{m.kind === "room" ? <RoomPeek id={m.item.id} /> : <ArtifactPeek m={m} />}</div>
      <Recent id={m.item.id} />
    </div>
  )
}

const Fade = () => <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-background to-transparent" />

export function ArtifactPeek({ m }: { m: Extract<Member, { kind: "artifact" }> }) {
  const { id, version, type } = m.item
  const visual = useVisualIdentity()
  const framed = type === "html" || type === "react" || type === "svg"
  const src = useLoad(() => (framed ? undefined : sourceOf(id, version)), [id, version, framed])
  const frame = useLoad(() => (framed ? frameOf(id, version) : undefined), [id, version, framed])
  const v = framed ? frame : src
  if (v === undefined) return <div className="p-3 text-xs text-muted-foreground">Loading…</div>
  if (v === "error" || v === null) return <div className="p-3 text-xs text-muted-foreground">No preview.</div>
  if (framed)
    return (
      <VisualArtifactFrame
        title={m.item.title}
        srcDoc={v as string}
        tabIndex={-1}
        ariaHidden
        className="pointer-events-none absolute top-0 left-0 h-[640px] w-[1280px] origin-top-left scale-25 border-0 bg-background"
      />
    )
  const source = (v as { source: string }).source
  if (type === "code")
    return (
      <>
        <pre className="p-2.5 font-mono text-[11px] leading-snug text-muted-foreground">{source.split("\n").slice(0, 12).join("\n")}</pre>
        <Fade />
      </>
    )
  return (
    <>
      <div
        data-visual-surface=""
        data-scheme={parseArtifactScheme("markdown", source)}
        data-visual-layout={visual.identity.layout}
        data-visual-density={visual.identity.density}
        className={cn("pointer-events-none min-h-full p-3 text-xs leading-snug select-none", viewerMarkdown.className, "[&_h1]:text-sm [&_h1]:font-semibold [&_h2]:text-xs [&_h2]:font-semibold [&_img]:max-h-24 [&_p]:my-1")}
      >
        <Markdown components={viewerMarkdown.components} remarkPlugins={viewerMarkdown.plugins} rehypePlugins={viewerMarkdown.rehype} remarkRehypeOptions={viewerMarkdown.remarkRehype}>
          {stripMarkdownFrontmatter(source).slice(0, 1500)}
        </Markdown>
      </div>
      <Fade />
    </>
  )
}

export function RoomPeek({ id, onPick }: { id: number; onPick?: (m: Member) => void }) {
  const { list, rooms } = useArtifactCatalog()
  const members = membersOf(list, rooms, id)
  if (!members.length) return <div className="p-3 text-xs text-muted-foreground">Empty folder.</div>
  return (
    <div className="grid grid-cols-4 gap-1 p-2">
      {members.slice(0, 8).map((x) => {
        const tone = x.kind === "room" ? (x.item.title === "Archive" ? "slate" : "sky") : (ARTIFACT_META[x.item.type]?.tone ?? "slate")
        const inner = (
          <>
            <IconBox tone={tone} size="sm" file={x.kind === "artifact" && !!x.item.path}>
              {x.kind === "room" ? <RoomIcon archive={x.item.title === "Archive"} /> : <ArtifactIcon type={x.item.type} />}
            </IconBox>
            <span className="line-clamp-2 w-full text-[10px] leading-tight break-words text-foreground/85">{x.item.title}</span>
          </>
        )
        return onPick ? (
          <button
            key={x.item.id}
            type="button"
            onClick={() => onPick(x)}
            className="flex min-w-0 flex-col items-center gap-1 rounded-md px-0.5 py-1 text-center transition-colors hover:bg-muted"
          >
            {inner}
          </button>
        ) : (
          <div key={x.item.id} className="flex min-w-0 flex-col items-center gap-1 py-1 text-center">
            {inner}
          </div>
        )
      })}
    </div>
  )
}

export function Recent({ id }: { id: number }) {
  const said = useLoad(() => recentOf(id), [id])
  if (said === undefined) return <div className="h-8" />
  if (said === "error" || !said.length) return <div className="text-xs text-muted-foreground">No messages yet.</div>
  return (
    <div className="flex flex-col gap-1" data-artifact-preview-recent>
      {said.map((s, i) => (
        <p key={i} className="line-clamp-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground/80">{s.who === "thread" ? "Thread" : s.who.replace(/^artifact \d+ "(.*)"$/, "$1")}:</span> {s.text.replace(/[#*_`>]+/g, "").replace(/\s+/g, " ")}
        </p>
      ))}
    </div>
  )
}

export function PreviewTrigger({
  m,
  side = "right",
  disabled,
  children,
}: {
  m: Member | undefined
  side?: "right" | "left" | "top" | "bottom"
  disabled?: boolean
  children: React.ReactElement
}) {
  if (!m) return children
  return (
    <PeekTrigger
      title={m.item.title}
      peek={() => <Preview m={m} />}
      onOpen={() => openArtifact(m.item.id)}
      side={side}
      disabled={disabled}
      dataAttr="data-artifact-hover"
    >
      {children}
    </PeekTrigger>
  )
}
