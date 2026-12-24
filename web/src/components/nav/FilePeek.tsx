// Warm hover preview card for disk entries (folders, text/code/markdown files, images, binaries) in FileViewer lists.
import { useEffect, useState, type ReactNode } from "react"
import { DiskFileIcon, diskSpec, FormatTag } from "@/components/FileIcon"
import { ago, Fade, PeekCard, useHead } from "@/components/nav/Peek"
import { fileUrl } from "@/lib/files"

export type DirEntry = { name: string; dir: boolean; size?: number; mtime: number; denied?: boolean }

const formatSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`

const isImage = (name: string) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(name)

const isTextPreviewable = (name: string) =>
  /\.(md|mdx|txt|log|json|jsonl|ya?ml|toml|xml|plist|csv|tsv|ts|tsx|mts|js|jsx|mjs|cjs|py|sh|bash|zsh|fish|lua|rs|go|swift|c|cpp|h|hpp|java|kt|rb|css|scss|html?|sql|tex|conf|cfg|ini|env|gitignore|diff|patch)$/i.test(name) ||
  /^(makefile|dockerfile|readme|license)$/i.test(name)

const dirCache = new Map<string, Promise<DirEntry[]>>()
function peekDir(path: string): Promise<DirEntry[]> {
  if (!dirCache.has(path)) {
    const p = fetch(`/api/dir?path=${encodeURIComponent(path)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => (Array.isArray(d.entries) ? (d.entries as DirEntry[]) : []))
    p.catch(() => dirCache.delete(path))
    dirCache.set(path, p)
  }
  return dirCache.get(path)!
}

export function FileEntryPeek({ fullPath, entry }: { fullPath: string; entry: DirEntry }) {
  const spec = diskSpec(entry.name, { dir: entry.dir, denied: entry.denied })
  const img = !entry.dir && !entry.denied && isImage(entry.name)
  const textable = !entry.dir && !entry.denied && isTextPreviewable(entry.name)
  const head = useHead(textable ? fileUrl(fullPath) : undefined, 1400)
  const [children, setChildren] = useState<DirEntry[] | null>()

  useEffect(() => {
    if (!entry.dir || entry.denied) return
    let live = true
    setChildren(undefined)
    peekDir(fullPath).then(
      (list) => live && setChildren(list),
      () => live && setChildren(null),
    )
    return () => {
      live = false
    }
  }, [entry.dir, entry.denied, fullPath])

  const meta = [entry.dir ? "Folder" : formatSize(entry.size ?? 0), entry.mtime ? ago(entry.mtime) : undefined].filter(Boolean).join(" · ")

  let box: ReactNode
  if (entry.dir) {
    if (children === undefined) {
      box = <div className="p-3 text-xs text-muted-foreground">Loading…</div>
    } else if (!children || !children.length) {
      box = <div className="p-3 text-xs text-muted-foreground">{children === null ? "Unreadable folder." : "Empty folder."}</div>
    } else {
      box = (
        <div className="flex flex-col gap-0.5 p-2">
          {children.slice(0, 7).map((c) => (
            <div key={c.name} className="flex items-center gap-2 text-xs">
              <DiskFileIcon name={c.name} dir={c.dir} denied={c.denied} className="size-3.5" />
              <span className="min-w-0 flex-1 truncate text-foreground/85">{c.name}</span>
              {!c.dir && c.size !== undefined && <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{formatSize(c.size)}</span>}
            </div>
          ))}
          {children.length > 7 && <div className="pt-0.5 pl-5 text-[10px] text-muted-foreground">+{children.length - 7} more</div>}
        </div>
      )
    }
  } else if (img) {
    box = (
      <div className="flex h-full w-full items-center justify-center bg-muted/30 p-2">
        <img src={fileUrl(fullPath)} alt={entry.name} className="max-h-full max-w-full rounded object-contain" />
      </div>
    )
  } else if (textable) {
    box =
      head === undefined ? (
        <div className="p-3 text-xs text-muted-foreground">Loading…</div>
      ) : !head ? (
        <div className="p-3 text-xs text-muted-foreground">Empty file.</div>
      ) : (
        <>
          <pre className="p-2.5 font-mono text-[10.5px] leading-snug whitespace-pre-wrap break-words text-muted-foreground">{head.split("\n").slice(0, 14).join("\n")}</pre>
          <Fade />
        </>
      )
  } else {
    box = (
      <div className="flex h-full flex-col items-center justify-center gap-1.5 p-4 text-center text-xs text-muted-foreground">
        <DiskFileIcon name={entry.name} className="size-8" />
        <span>
          {spec.tag ? `${spec.tag} file` : "Binary file"} · {formatSize(entry.size ?? 0)}
        </span>
      </div>
    )
  }

  return (
    <PeekCard
      icon={<DiskFileIcon name={entry.name} dir={entry.dir} denied={entry.denied} open={entry.dir} />}
      tone={spec.tone}
      pill={spec.tag ? <FormatTag label={spec.tag} tone={spec.tone} /> : undefined}
      title={entry.name}
      meta={meta}
      box={box}
      foot={<div className="truncate font-mono text-[10.5px] text-muted-foreground">{fullPath}</div>}
    />
  )
}
