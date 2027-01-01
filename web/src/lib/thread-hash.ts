// Pure hash parsing & exact canonical address resolution for #artifact/<slug-or-id> and #thread/<slug-or-id>.
// Mirrors files/address.ts normalizeAddress (exact only: NO fuzzy matching, NO organ aliases, NO segment truncation).
const ROOT_ADDRESS = "main"

const normalizeSegment = (raw: string): string => {
  const ascii = String(raw ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
  return ascii.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "untitled"
}

export function normalizeThreadAddress(raw: string): string {
  const segs = String(raw ?? "")
    .trim()
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
  if (segs.length > 1 && normalizeSegment(segs[0]) === ROOT_ADDRESS) segs.shift()
  return segs.map(normalizeSegment).join("/")
}

export type ThreadHashModal =
  | { kind: "artifact"; id: number }
  | { kind: "thread"; address: string }

// Parse the argument after #artifact/ or #thread/:
// - Positive integer -> { kind: "artifact", id } (100% compatible with #artifact/<id>)
// - Canonical slug path -> { kind: "thread", address } (normalized, exact only)
// - Empty / invalid -> undefined
export function parseThreadTarget(arg: string | undefined): ThreadHashModal | undefined {
  if (!arg) return undefined
  const trimmed = arg.trim()
  if (!trimmed) return undefined
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed)
    return Number.isSafeInteger(id) && id > 0 ? { kind: "artifact", id } : undefined
  }
  const address = normalizeThreadAddress(trimmed)
  return address ? { kind: "thread", address } : undefined
}

export function parseThreadHash(hash: string): ThreadHashModal | undefined {
  const m = /^#(artifact|thread)\/(.+)$/.exec(hash)
  if (!m) return undefined
  let arg: string
  try {
    arg = decodeURIComponent(m[2])
  } catch {
    return undefined
  }
  return parseThreadTarget(arg)
}

export function threadHashOf(m: ThreadHashModal): string {
  return m.kind === "artifact" ? `#artifact/${m.id}` : `#thread/${m.address}`
}

// Exact resolution against /api/rooms & /api/artifacts catalog entries carrying canonical `address`.
// Never fuzzy-matches titles or unscoped aliases; returns undefined if unknown.
export function resolveThreadAddress(
  address: string,
  catalog: {
    rooms?: readonly { id: number; address?: string }[]
    artifacts?: readonly { id: number; address?: string }[]
  },
): number | undefined {
  const key = normalizeThreadAddress(address)
  if (!key) return undefined
  for (const r of catalog.rooms ?? []) {
    if (r.address && normalizeThreadAddress(r.address) === key) return r.id
  }
  for (const a of catalog.artifacts ?? []) {
    if (a.address && normalizeThreadAddress(a.address) === key) return a.id
  }
  return undefined
}
