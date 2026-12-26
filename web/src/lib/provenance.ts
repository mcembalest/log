// Provenance for a Library source (GET /api/library/provenance, alias /api/ref/provenance): versioned file fingerprint, catalog note,
// citing artifacts (with versions), memory/decisions, threads and todos, cached 30 s per path.
import type { Mention } from "@/lib/mentions"

export type RefProvenance = {
  path: string
  stem: string
  file: { size: number; mtime: number; sha256: string } | null
  catalog: { key: string; section: string; text: string } | null
  artifacts: { id: number; title: string; version: number; path?: string; count: number }[]
  memory: { topic: string; id: number; at: number; cites: number[]; isDecision: boolean }[]
  threads: Mention[]
  todos: { id: string; text: string; status: string; owner?: number | string }[]
}

const cache = new Map<string, Promise<RefProvenance>>()

export const provenanceOf = (path: string): Promise<RefProvenance> => {
  const hit = cache.get(path)
  if (hit) return hit
  const req = fetch(`/api/ref/provenance?path=${encodeURIComponent(path)}`).then((r) => {
    if (!r.ok) throw new Error(`Provenance lookup failed (${r.status})`)
    return r.json() as Promise<RefProvenance>
  })
  cache.set(path, req)
  req.then(
    () => setTimeout(() => cache.delete(path), 30_000),
    () => cache.delete(path),
  )
  return req
}
