// Which threads mention a file (GET /api/mentions, mentions.ts), cached a minute per path.
export type Mention = { thread: number; title: string; count: number; lastId: number }
const got = new Map<string, Promise<Mention[]>>()
export const mentionsOf = (path: string): Promise<Mention[]> => {
  const cached = got.get(path)
  if (cached) return cached
  const request = fetch(`/api/mentions?path=${encodeURIComponent(path)}`).then((r) => {
    if (!r.ok) throw new Error(`Mention lookup failed (${r.status})`)
    return r.json() as Promise<Mention[]>
  })
  got.set(path, request)
  request.then(
    () => setTimeout(() => got.delete(path), 60_000),
    () => got.delete(path),
  )
  return request
}
