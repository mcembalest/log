// Wire format of GET /api/explorer/weave and /api/explorer/weave/minutes (explorer/weave.ts). No DOM, no React.

/** Flat [slot, received, written, slot, received, written, …] with slots ascending; a slot is an hour or minute since 1970 UTC. */
export type WeaveCells = number[]

export type WeaveState = "running" | "gated" | "blocked" | "idle"
export type WeaveTruth = "queued" | "submitted" | "read" | "incorporated"

export interface WeaveThread {
  id: number
  title: string
  /** Room this thread lives in; null for the main chat. */
  home: number | null
  room: boolean
  /** No longer in the catalogue, kept so totals stay whole. */
  deleted?: boolean
  state: WeaveState
  stateReason?: string
  openTodos: number
  gates: number
  /** Messages by hour over the whole history. */
  hours: WeaveCells
}

export interface WeaveLink {
  /** Entry id once delivered, or a "bb:12" / "mail:…" id while it waits. */
  id: string
  at: number
  /** Thread id, or "app:<grant id>" for an MCP app. */
  from: number | string
  to: number
  /** Raw kind as written: ask, report, fyi, send, tell, … */
  kind: string
  truth: WeaveTruth
  /** Only for waiting messages; a delivered one's text comes from /api/explorer/weave/preview?id=. */
  preview?: string
}

export interface WeaveWorker {
  id: string
  thread: number
  name: string
  cel?: string
  status: string
  started: number
  ended: number | null
}

export interface WeaveData {
  now: number
  root: number
  bounds: { minAt: number; maxAt: number }
  threads: WeaveThread[]
  links: WeaveLink[]
  workers: WeaveWorker[]
}

export interface WeaveMinutes {
  since: number
  until: number
  /** Messages by minute, by thread id. */
  threads: Record<string, WeaveCells>
}
