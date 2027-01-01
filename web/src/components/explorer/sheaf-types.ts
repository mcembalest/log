// Shared Sheaf data model, deliberately independent of React and the web hook.
import type { ActivityBin, TimeBounds, TimeWindowLod } from "./sheaf-query.ts"

export type SheafState = "running" | "gated" | "blocked" | "idle" | "muted"
export type OmegaTruth = "incorporated" | "read" | "submitted" | "queued" | "unknown"

export type SheafTurn = { at: number; side: "in" | "out"; w: number }
export type SheafWorker = {
  id: string
  thread: number
  name: string
  cel?: string
  status: string
  started: number
  ended: number | null
  cost: number
}
export type SheafEdge = {
  id: string
  from: number
  to: number
  at: number
  kind: string
  truth: OmegaTruth
  applied?: string | null
  bbId?: number | null
  refsOk?: number
  refsBad?: number
  preview?: string
  /** Set only in room-scoped views when one endpoint lies outside the room subsite. */
  crossing?: "in" | "out"
}
export type SheafNode = {
  id: number
  title: string
  home: number | null
  room: boolean
  type?: string
  path?: string
  state: SheafState
  stateReason?: string
  turns: SheafTurn[]
  turnCount: number
  usd: number
  lastAt: number | null
  openTodos: number
  gates: number
  queuedMail: number
  runningWorkers: number
  waits: number
}
export type SheafClientKind = "web" | "mcp"
export type SheafClientStatus = "connected" | "scoped" | "historical"
export type SheafClientEdgeKind = "web" | "active" | "scoped" | "historical"
export type SheafClientEvidence = {
  thread: number
  count: number
  lastAt: number
  preview?: string
}
export type SheafClient = {
  id: string
  label: string
  kind: SheafClientKind
  status: SheafClientStatus
  readOnly: boolean
  threads: number[]
  send: number[]
  historicalThreads?: number[]
  evidence: SheafClientEvidence[]
  lastAt: number | null
  eventCount: number
}
/** Real mereotopological connection across rooms (explorer/sheaf.ts `overlaps`). */
export type MereoOverlap = {
  id: string
  kind: "memory" | "todo"
  label: string
  threads: number[]
  rooms: number[]
  weight: number
  lastAt: number | null
  rel?: "waits" | "parent"
  todo?: string
}
export type SheafAncestor = { id: number; title: string }
export type SheafScope =
  | { kind: "global" }
  | { kind: "room"; roomId: number; title: string; ancestors: SheafAncestor[]; nodeCount: number }
export type SheafTruncation = {
  edgesCut: boolean
  edgeLimit: number
  oldestEdgeAt: number | null
  workersCut: boolean
  workerLimit: number
  oldestWorkerAt: number | null
  overlapsCut: boolean
  overlapLimit: number
}
export type SheafBoundaryStub = {
  id: number
  title: string
  home: number | null
  room: boolean
  roomId: number
  roomTitle: string
  inCount: number
  outCount: number
  edgeIds: string[]
}
export type SheafData = {
  since: number
  now: number
  days: number
  root: number
  bounds?: TimeBounds
  lod?: TimeWindowLod
  histogram?: ActivityBin[]
  scope?: SheafScope
  truncation?: SheafTruncation
  nodes: SheafNode[]
  workers: SheafWorker[]
  edges: SheafEdge[]
  boundaryStubs?: SheafBoundaryStub[]
  clients?: SheafClient[]
  overlaps?: MereoOverlap[]
  counts: {
    states: Record<SheafState, number>
    truths: Record<OmegaTruth, number>
    activeWorkers: number
    clients?: number
  }
}
