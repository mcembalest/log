// Client store for Log's declarative programmable sidebar (GET /api/sidebar, saved via POST /api/config).
// Stays live across reloads and devices via the server's { type: "config" } SSE broadcast.
import { useEffect, useSyncExternalStore } from "react"
import { toast } from "sonner"
import {
  cloneSidebarItems,
  DEFAULT_SIDEBAR_ITEMS,
  isDefaultSidebar,
  parseSidebarConfig,
  serializeSidebarConfig,
  type SidebarItem,
} from "@/lib/sidebar-config"

export type SidebarSnapshot = {
  generation: number
  items: SidebarItem[]
  visibleItems: SidebarItem[]
  isDefault: boolean
  ready: boolean
}

const makeSnapshot = (items: SidebarItem[], generation: number, ready: boolean): SidebarSnapshot => {
  const copy = cloneSidebarItems(items)
  return {
    generation,
    items: copy,
    visibleItems: copy.filter((i) => !i.hidden),
    isDefault: isDefaultSidebar(copy),
    ready,
  }
}

let snapshot: SidebarSnapshot = makeSnapshot(cloneSidebarItems(DEFAULT_SIDEBAR_ITEMS), 0, false)
const subs = new Set<() => void>()
let loading = false

const commit = (next: SidebarSnapshot) => {
  snapshot = next
  subs.forEach((fn) => fn())
}

type SidebarPayload = {
  generation?: number
  items?: SidebarItem[]
  raw?: string
}

export const loadSidebar = () => {
  if (typeof fetch === "undefined" || loading) return
  loading = true
  fetch("/api/sidebar", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : undefined))
    .then(
      (d: SidebarPayload | undefined) => {
        if (!d) return
        const items = Array.isArray(d.items) && d.items.length ? d.items : parseSidebarConfig(d.raw)
        const gen = typeof d.generation === "number" ? d.generation : snapshot.generation
        commit(makeSnapshot(items, gen, true))
      },
      () => {},
    )
    .finally(() => {
      loading = false
    })
}

export const sidebarChanged = () => {
  loading = false
  loadSidebar()
}

export function useSidebar(): SidebarSnapshot {
  useEffect(() => {
    if (!snapshot.ready) loadSidebar()
  }, [])
  return useSyncExternalStore(
    (fn) => (subs.add(fn), () => void subs.delete(fn)),
    () => snapshot,
  )
}

export type SaveSidebarResult = {
  ok: boolean
  prevGeneration?: number
  generation?: number
  error?: string
}

export async function saveSidebar(items: readonly SidebarItem[], why = "sidebar customized"): Promise<SaveSidebarResult> {
  const prevGeneration = snapshot.generation
  const serialized = serializeSidebarConfig(items)
  const r = await fetch("/api/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      set: { "visual.sidebar": serialized || null },
      why,
    }),
  }).catch(() => undefined)
  const d = await r?.json().catch(() => undefined)
  if (!r?.ok) {
    const err = d?.error ?? "Not saved: Log didn't answer"
    toast.error(err)
    return { ok: false, error: err }
  }
  const nextGen = typeof d?.generations?.[0]?.n === "number" ? d.generations[0].n : prevGeneration + 1
  commit(makeSnapshot(cloneSidebarItems(items), nextGen, true))
  if (prevGeneration > 0 && nextGen !== prevGeneration) {
    toast(isDefaultSidebar(items) ? "Sidebar reset to defaults" : "Sidebar updated", {
      action: {
        label: "Undo",
        onClick: () => void rollbackSidebar(prevGeneration),
      },
    })
  } else {
    toast(isDefaultSidebar(items) ? "Sidebar reset to defaults" : "Sidebar updated")
  }
  return { ok: true, prevGeneration, generation: nextGen }
}

export async function rollbackSidebar(generation: number): Promise<boolean> {
  const r = await fetch("/api/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to: generation, why: "undo sidebar change" }),
  }).catch(() => undefined)
  const d = await r?.json().catch(() => undefined)
  if (!r?.ok) {
    toast.error(d?.error ?? "Undo failed")
    return false
  }
  sidebarChanged()
  toast("Sidebar change undone")
  return true
}

export type SidebarAiProposal =
  | { ok: true; items: SidebarItem[]; summary: string; changed: boolean; source: "instant" | "ai"; model?: string }
  | { ok: false; error: string }

export async function requestSidebarAi(prompt: string, items: readonly SidebarItem[]): Promise<SidebarAiProposal> {
  const r = await fetch("/api/sidebar/ai", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt, items }),
  }).catch(() => undefined)
  const d = await r?.json().catch(() => undefined)
  if (!r?.ok || !d?.ok || !Array.isArray(d.items)) {
    return { ok: false, error: d?.error ?? "Could not interpret sidebar instruction" }
  }
  return {
    ok: true,
    items: d.items,
    summary: typeof d.summary === "string" ? d.summary : "Updated sidebar",
    changed: Boolean(d.changed),
    source: d.source === "ai" ? "ai" : "instant",
    ...(typeof d.model === "string" ? { model: d.model } : {}),
  }
}
