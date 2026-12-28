// Pure layout, organ resolution, client-grant binding, Bezier routing, and collision-free thought-card
// placement for the native Topos Mesh lens. Zero DOM or React imports so layout invariants are unit-testable.

import type { MereoOverlap, OmegaTruth, SheafClient, SheafData, SheafNode } from "@/components/explorer/sheaf-layout"
import {
  classifyFlowKind,
  inferClientBrand,
  type BrandMarkName,
  type EdgeKind,
  type PrincipalBarLayout,
} from "@/components/explorer/visual-grammar"

export type MeshPacketKind = "mcp" | "ask" | "report" | "fyi" | "worker"

export type MeshEvent =
  | {
      type: "packet"
      entryId?: number
      from: string
      to: string
      kind: MeshPacketKind
      text: string
      t: string
      at: number
    }
  | {
      type: "think"
      entryId?: number
      live?: boolean
      node: string
      headline: string
      text: string
      tool?: string
      t: string
      at: number
    }

export interface MeshClientGrant {
  id: string
  threads: number[]
  send: number[]
  readOnly: boolean
  tier?: "scoped" | "principal-admin"
  allThreads?: boolean
  allSend?: boolean
}

export interface MeshAccountSpec {
  id: string
  label: string
  sub?: string
  clientId?: string
  target?: string
  kind?: "mcp" | "host" | "unconnected"
  role?: string
}

export interface MeshDeviceSpec {
  id: string
  label: string
  sub?: string
  role?: string
  links: { to: string; kind: "device" | "pwa" | "direct" }[]
}

export interface MeshSnapshot {
  at: number
  lastEntryId: number
  clients: MeshClientGrant[]
  events: MeshEvent[]
  organs?: Record<string, number>
  organNames?: Record<string, string>
  accounts?: MeshAccountSpec[]
  devices?: MeshDeviceSpec[]
}

export type MeshZone =
  | "core"
  | "hub"
  | "enclosure"
  | "organ"
  | "room"
  | "worker"
  | "web"
  | "external"
  | "host"
  | "unconnected"
  | "device"
export type MeshShape = "circle" | "portal" | "room" | "pill" | "device"
export type MeshNodeStatus = "active" | "thinking" | "idle" | "readonly" | "historical" | "unconnected"
export type MeshLinkKind =
  | "mcp"
  | "scoped-read"
  | "scoped-send"
  | "host"
  | "device"
  | "pwa"
  | "direct"
  | "mail"
  | "worker"
  | "historical"
  | "overlap"
  | "observed"

export type TruthCounts = Record<OmegaTruth, number>

export interface MeshNodeMetrics {
  turns: number
  usd: number
  runningWorkers: number
  queuedMail: number
  childCount: number
  openTodos: number
  gates: number
}

export interface MeshNode {
  id: string
  label: string
  sub?: string
  role: string
  vsm?: string
  zone: MeshZone
  shape: MeshShape
  x: number
  y: number
  r: number
  w?: number
  h?: number
  cid?: number
  room?: boolean
  external?: boolean
  status: MeshNodeStatus
  scopeRead?: string
  scopeSend?: string
  /** Set when send is configured without read (config error — no active send edge emitted). */
  configError?: string
  clientId?: string
  brand?: BrandMarkName
  secondaryBrand?: BrandMarkName
  metrics?: MeshNodeMetrics
}

export type MeshScopeMode = "exact" | "bundled-finite" | "wildcard"

export interface MeshLink {
  id: string
  from: string
  to: string
  kind: MeshLinkKind
  /** Unified visual grammar flow type (request, support, handoff, context, direct, scoped-read, scoped-send, unconnected, hierarchy). */
  flowKind: EdgeKind
  bend: number
  /** True for configured device↔account topology (declared, not observed MCP attribution). */
  declared?: boolean
  /** Distinguishes exact scoped edges, finite grants bundled to the enclosure on overview, and true wildcard grants. */
  scopeMode?: MeshScopeMode
  /** Exact permitted thread count when `scopeMode === "bundled-finite"`. */
  bundledCount?: number
  /** Exact visible interior node IDs revealed when focusing a `bundled-finite` link. */
  bundledTargets?: string[]
  truths?: TruthCounts
  settled?: boolean
  edgeCount?: number
  overlapLabel?: string
  overlapKind?: "memory" | "todo"
}

export interface MeshGraph {
  width: number
  height: number
  meshNodeId: string
  nodes: MeshNode[]
  links: MeshLink[]
  overlaps: MeshLink[]
  /** Per-thread observed client activity from sheaf.clients[].evidence, kept strictly separate from declared/authorized links. */
  observedTraffic: MeshLink[]
  principals: PrincipalBarLayout[]
  byId: Map<string, MeshNode>
  roomOf: Map<number, number>
  hasUnconnectedAccounts: boolean
  accountsSplitY: number | null
}

export interface Point {
  x: number
  y: number
}

export interface ThoughtObstacle {
  x: number
  y: number
  rx: number
  ry: number
}

export interface ThoughtCardInput {
  id: string
  anchorX: number
  anchorY: number
  anchorR: number
  width: number
  height: number
  zone: MeshZone
}

export interface PlacedThoughtCard {
  id: string
  x: number
  y: number
  width: number
  height: number
  lineX1: number
  lineY1: number
  lineX2: number
  lineY2: number
}

export const VB_W = 1180
export const VB_H = 660
export const INTRANET_CX = 408
export const INTRANET_CY = 334
export const LOG_WEB_ID = "log-web"
export const LOG_ENCLOSURE_ID = "log-enclosure"
export const LOG_ENCLOSURE_ANCHOR: Point = { x: 629, y: 204 }

export const CANONICAL_ORGAN_NAMES: Record<string, string> = {
  log: "Log",
  mesh: "Mesh",
  ui: "UI",
  todos: "Todos",
  workers: "Workers",
  artifacts: "Artifacts",
  ref: "Library",
  usage: "Usage",
  memory: "Memory",
  room: "Log room",
}

const ORGAN_DESCRIPTIONS: Record<string, string> = {
  log: "Log artifact (server, docs, deploy)",
  mesh: "Membrane and scoped boundary",
  ui: "Web app, Topos, and Design Kit",
  todos: "Open obligations and gates",
  workers: "Execution substrate and containers",
  artifacts: "Threads, rooms, and clothes",
  ref: "Sources, papers, and provenance",
  usage: "Billing, quotas, and balancing",
  memory: "Durable topics and recall",
  room: "Organs room",
}

const ORGAN_VSM: Record<string, string> = {
  main: "S5 Policy",
  mesh: "S4 Membrane",
  log: "S3 Control",
  ui: "S1 Surface",
  todos: "S3* Obligations",
  workers: "S1 Compute",
  artifacts: "S2 Rooms",
  ref: "Sources",
  usage: "S3* Audit",
  memory: "Memory",
}

const ROOM_SLOTS: { x: number; y: number }[] = [
  { x: 108, y: 178 },
  { x: 96, y: 288 },
  { x: 112, y: 520 },
  { x: 604, y: 556 },
]

export const emptyTruthCounts = (): TruthCounts => ({
  incorporated: 0,
  read: 0,
  submitted: 0,
  queued: 0,
  unknown: 0,
})

export const isBundleSettled = (t: TruthCounts): boolean =>
  t.incorporated > 0 && t.read === 0 && t.submitted === 0 && t.queued === 0 && t.unknown === 0

export const formatTruthSummary = (t: TruthCounts): string => {
  const parts: string[] = []
  if (t.incorporated) parts.push(`${t.incorporated} incorporated`)
  if (t.read) parts.push(`${t.read} read`)
  if (t.submitted) parts.push(`${t.submitted} submitted`)
  if (t.queued) parts.push(`${t.queued} queued`)
  if (t.unknown) parts.push(`${t.unknown} unknown`)
  return parts.join(", ")
}

const ORGAN_SLOTS: Record<string, { x: number; y: number; r: number }> = {
  memory: { x: 406, y: 138, r: 28 },
  log: { x: 526, y: 178, r: 29 },
  ui: { x: 286, y: 178, r: 28 },
  todos: { x: 196, y: 274, r: 28 },
  workers: { x: 202, y: 404, r: 29 },
  artifacts: { x: 300, y: 500, r: 29 },
  ref: { x: 424, y: 522, r: 28 },
  usage: { x: 534, y: 486, r: 28 },
}

const clipText = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

const RING_ORDER = ["memory", "log", "ui", "todos", "workers", "artifacts", "ref", "usage"] as const

const normalizeOrganLabel = (roleKey: string, rawName?: string): string => {
  const canonical = CANONICAL_ORGAN_NAMES[roleKey]
  if (!rawName || !rawName.trim()) return canonical ?? roleKey[0].toUpperCase() + roleKey.slice(1)
  // Guard against legacy "Core" label for the Log organ.
  if (roleKey === "log" && rawName.trim().toLowerCase() === "core") return "Log"
  return rawName.trim()
}

export const formatScope = (
  threads: number[],
  send: number[],
  readOnly: boolean,
  opts?: { allThreads?: boolean; allSend?: boolean },
): { read: string; send: string } => {
  const hasAllThreads = Boolean(opts?.allThreads)
  const hasAllSend = Boolean(opts?.allSend)
  const read = hasAllThreads
    ? "all threads"
    : threads.length === 0
      ? "no read threads"
      : threads.length <= 3
        ? `read ${threads.map((t) => `#${t}`).join(", ")}`
        : `read ${threads.length} threads`
  const sendLabel =
    readOnly || (!hasAllSend && send.length === 0)
      ? "read-only"
      : hasAllSend
        ? "all threads"
        : send.length <= 3
          ? `send ${send.map((t) => `#${t}`).join(", ")}`
          : `send ${send.length} threads`
  return { read, send: sendLabel }
}

const inferMeshThreadId = (
  organs: Record<string, number>,
  clients: MeshClientGrant[],
): number | undefined => {
  if (Number.isInteger(organs.mesh) && organs.mesh > 1) return organs.mesh
  const counts = new Map<number, number>()
  const known = new Set(Object.values(organs))
  for (const c of clients) {
    for (const tid of c.send) {
      if (tid > 1 && !known.has(tid)) {
        counts.set(tid, (counts.get(tid) ?? 0) + 1)
      }
    }
  }
  let best: number | undefined
  let bestCount = 0
  for (const [tid, n] of counts) {
    if (n > bestCount) {
      best = tid
      bestCount = n
    }
  }
  return best
}

const prettyClientLabel = (id: string): { label: string; sub: string; brand?: BrandMarkName; secondaryBrand?: BrandMarkName } => {
  const inferred = inferClientBrand(id, undefined, "mcp")
  return {
    label: inferred.productName,
    sub: ":4749",
    brand: inferred.brand ?? undefined,
    secondaryBrand: inferred.secondaryBrand,
  }
}

const cleanDisplaySub = (raw?: string): string | undefined => {
  if (!raw) return undefined
  const stripped = raw
    .replace(/\blog\s*pwa\b/gi, "Log web")
    .replace(/\s*\/\s*pwa\b/gi, "")
    .replace(/\bpwa\b/gi, "web")
    .replace(/\bloggpt\b/gi, "MCP")
    .replace(/\blog-?claude\b/gi, "MCP")
    .trim()
  return stripped || undefined
}

export function buildMeshGraph(
  snapshot: MeshSnapshot | null,
  windowOrgans: Partial<Record<string, number>> = {},
  sheaf: SheafData | null = null,
  opts: { includeHistorical?: boolean } = {},
): MeshGraph {
  const mergedOrgans: Record<string, number> = {}
  for (const [k, v] of Object.entries(windowOrgans)) {
    if (typeof v === "number" && Number.isInteger(v) && v > 0) mergedOrgans[k] = v
  }
  for (const [k, v] of Object.entries(snapshot?.organs ?? {})) {
    if (typeof v === "number" && Number.isInteger(v) && v > 0) mergedOrgans[k] = v
  }

  const organNames = snapshot?.organNames ?? {}
  const clients = snapshot?.clients ?? []
  const clientById = new Map<string, MeshClientGrant>(clients.map((c) => [c.id, c]))
  const sheafById = new Map<number, SheafNode>((sheaf?.nodes ?? []).map((n) => [n.id, n]))
  const childCounts = new Map<number, number>()
  const roomOf = new Map<number, number>()
  for (const sn of sheaf?.nodes ?? []) {
    if (sn.home !== null) childCounts.set(sn.home, (childCounts.get(sn.home) ?? 0) + 1)
  }
  // Map every thread to its enclosing top-level room (or itself if it is an organ / top-level thread).
  const organIdSet = new Set<number>(Object.values(mergedOrgans))
  for (const sn of sheaf?.nodes ?? []) {
    if (sn.id === 1 || organIdSet.has(sn.id)) {
      roomOf.set(sn.id, sn.id)
      continue
    }
    let cur: SheafNode | undefined = sn
    let topRoom = sn.room ? sn.id : 1
    for (let d = 0; d < 8 && cur; d++) {
      if (cur.room && cur.home === 1) {
        topRoom = cur.id
        break
      }
      if (cur.home && organIdSet.has(cur.home)) {
        topRoom = cur.home
        break
      }
      cur = cur.home !== null ? sheafById.get(cur.home) : undefined
    }
    roomOf.set(sn.id, topRoom)
  }

  const metricsOf = (cid?: number): MeshNodeMetrics | undefined => {
    if (!cid) return undefined
    const sn = sheafById.get(cid)
    if (!sn) return undefined
    return {
      turns: sn.turnCount,
      usd: sn.usd,
      runningWorkers: sn.runningWorkers,
      queuedMail: sn.queuedMail,
      childCount: childCounts.get(cid) ?? 0,
      openTodos: sn.openTodos,
      gates: sn.gates,
    }
  }

  const meshCid = inferMeshThreadId(mergedOrgans, clients)
  const meshNodeId = meshCid ? String(meshCid) : "mesh"

  const nodes: MeshNode[] = [
    {
      id: "1",
      label: "Main",
      role: "Root orchestrator",
      vsm: ORGAN_VSM.main,
      zone: "core",
      shape: "circle",
      x: INTRANET_CX,
      y: INTRANET_CY,
      r: 33,
      cid: 1,
      room: true,
      brand: "log",
      status: "active",
      metrics: metricsOf(1),
    },
    {
      id: meshNodeId,
      label: normalizeOrganLabel("mesh", organNames[meshNodeId]),
      role: ORGAN_DESCRIPTIONS.mesh,
      vsm: ORGAN_VSM.mesh,
      zone: "hub",
      shape: "circle",
      x: 626,
      y: INTRANET_CY,
      r: 32,
      ...(meshCid ? { cid: meshCid } : {}),
      status: "active",
      metrics: metricsOf(meshCid),
    },
    {
      id: LOG_ENCLOSURE_ID,
      label: "Log",
      sub: "all threads",
      role: "Whole Log enclosure (all rooms and threads)",
      zone: "enclosure",
      shape: "portal",
      x: LOG_ENCLOSURE_ANCHOR.x,
      y: LOG_ENCLOSURE_ANCHOR.y,
      r: 17,
      external: false,
      brand: "log",
      status: "active",
    },
  ]

  // Place internal organs around Main.
  const placedIds = new Set<string>(["1", meshNodeId])
  const ringRoles: string[] = [...RING_ORDER]
  for (const key of Object.keys(mergedOrgans)) {
    if (key !== "mesh" && key !== "room" && !ringRoles.includes(key)) ringRoles.push(key)
  }

  let extraIdx = 0
  for (const roleKey of ringRoles) {
    const cid = mergedOrgans[roleKey]
    if (!cid || cid === 1 || placedIds.has(String(cid))) continue
    const id = String(cid)
    placedIds.add(id)
    const slot = ORGAN_SLOTS[roleKey] ?? {
      x: INTRANET_CX + Math.cos((extraIdx++ * Math.PI) / 4 - 0.6) * 185,
      y: INTRANET_CY + Math.sin((extraIdx * Math.PI) / 4 - 0.6) * 165,
      r: 28,
    }
    nodes.push({
      id,
      label: normalizeOrganLabel(roleKey, organNames[id]),
      role: ORGAN_DESCRIPTIONS[roleKey] ?? `${normalizeOrganLabel(roleKey)} organ`,
      vsm: ORGAN_VSM[roleKey],
      zone: "organ",
      shape: "circle",
      x: slot.x,
      y: slot.y,
      r: slot.r,
      cid,
      room: sheafById.get(cid)?.room ?? false,
      status: "idle",
      metrics: metricsOf(cid),
    })
  }

  // Place up to 4 active non-organ top-level Rooms from /api/explorer/sheaf into the Organigram interior.
  const orgRoomId = mergedOrgans.room
  const extraRooms = (sheaf?.nodes ?? [])
    .filter(
      (n) =>
        n.room &&
        n.home === 1 &&
        n.id !== orgRoomId &&
        !placedIds.has(String(n.id)) &&
        (n.turnCount > 0 || n.openTodos > 0 || (childCounts.get(n.id) ?? 0) > 0),
    )
    .sort((a, b) => b.openTodos * 6 + b.turnCount - (a.openTodos * 6 + a.turnCount))
    .slice(0, ROOM_SLOTS.length)

  extraRooms.forEach((rm, idx) => {
    const id = String(rm.id)
    placedIds.add(id)
    const slot = ROOM_SLOTS[idx]
    const kids = childCounts.get(rm.id) ?? 0
    nodes.push({
      id,
      label: clipText(rm.title || `Room ${rm.id}`, 13),
      sub: kids > 0 ? `${kids} ${kids === 1 ? "thread" : "threads"}` : undefined,
      role: `Project room (${kids} direct ${kids === 1 ? "thread" : "threads"})`,
      vsm: "Room",
      zone: "room",
      shape: "room",
      x: slot.x,
      y: slot.y,
      r: 26,
      w: 102,
      h: 40,
      cid: rm.id,
      room: true,
      status: rm.state === "running" ? "active" : "idle",
      metrics: metricsOf(rm.id),
    })
  })

  // Execution substrate node (strictly internal compute rail, never an external account).
  const workersId = mergedOrgans.workers ? String(mergedOrgans.workers) : undefined
  nodes.push({
    id: "rexcel",
    label: "Rex",
    sub: "workers",
    role: "Internal compute rail (Rex containers and background workers)",
    vsm: "Compute",
    zone: "worker",
    shape: "circle",
    x: 80,
    y: 404,
    r: 28,
    external: false,
    brand: "rex",
    status: "idle",
  })

  // Build Accounts rail (x = 846): built-in Log web UI (reaching whole Log enclosure) +
  // configured accounts bound against live mcp-grants clients + unmatched live clients.
  const sheafClientsById = new Map<string, SheafClient>((sheaf?.clients ?? []).map((c) => [c.id, c]))
  const sheafWebClient = sheafClientsById.get(LOG_WEB_ID) ?? (sheaf?.clients ?? []).find((c) => c.kind === "web")
  const observedWebTurns = sheafWebClient?.eventCount ?? 0
  const observedWebThreads = sheafWebClient?.evidence?.length ?? 0

  const activeAccounts: {
    node: Omit<MeshNode, "x" | "y">
    target: string
    readTargets?: string[]
    sendTargets?: string[]
    readScopeMode?: MeshScopeMode
    sendScopeMode?: MeshScopeMode
    readBundledCount?: number
    sendBundledCount?: number
    readBundledTargets?: string[]
    sendBundledTargets?: string[]
    grant?: MeshClientGrant
    linkKind: MeshLinkKind
    declared?: boolean
    edgeCount?: number
  }[] = [
    {
      node: {
        id: LOG_WEB_ID,
        label: "Log web",
        sub: "all threads",
        role:
          observedWebTurns > 0
            ? `Browser web UI reaching all Log threads (${observedWebTurns} observed turns across ${observedWebThreads} ${observedWebThreads === 1 ? "thread" : "threads"})`
            : "Browser web UI reaching all Log threads directly over Tailscale",
        zone: "web",
        shape: "pill",
        r: 24,
        w: 170,
        h: 42,
        external: true,
        brand: "chrome",
        secondaryBrand: "log",
        status: "active",
        scopeRead: "all threads",
        scopeSend: "all threads",
      },
      target: LOG_ENCLOSURE_ID,
      linkKind: "direct",
      declared: observedWebTurns === 0,
      ...(observedWebTurns > 0 ? { edgeCount: observedWebTurns } : {}),
    },
  ]
  const unconnectedAccounts: { node: Omit<MeshNode, "x" | "y">; target?: string; linkKind?: MeshLinkKind }[] = []
  const claimedClients = new Set<string>()

  const interiorIds = new Set<string>(nodes.map((n) => n.id))
  type ScopedTargetResolution = {
    targets: string[]
    scopeMode?: MeshScopeMode
    bundledCount?: number
    bundledTargets?: string[]
  }
  const resolveScopedTargets = (tids: number[]): ScopedTargetResolution => {
    const out: string[] = []
    const seen = new Set<string>()
    for (const tid of tids) {
      const direct = String(tid)
      let mapped: string | undefined
      if (interiorIds.has(direct)) {
        mapped = direct
      } else {
        const rm = roomOf.get(tid)
        if (rm != null && interiorIds.has(String(rm))) mapped = String(rm)
      }
      if (mapped && !seen.has(mapped)) {
        seen.add(mapped)
        out.push(mapped)
      }
    }
    // If a finite grant spans >6 visible interior targets or only non-visible sub-threads,
    // bundle on overview to LOG_ENCLOSURE_ID while tagging `bundled-finite` + preserving exact visible targets for focus.
    if (out.length === 0 || out.length > 6) {
      return {
        targets: [LOG_ENCLOSURE_ID],
        scopeMode: "bundled-finite",
        bundledCount: tids.length,
        bundledTargets: out,
      }
    }
    return { targets: out, scopeMode: "exact" }
  }

  const resolveMcpGrant = (grant: MeshClientGrant) => {
    const scope = formatScope(grant.threads, grant.send, grant.readOnly, {
      allThreads: grant.allThreads,
      allSend: grant.allSend,
    })
    const hasRead = Boolean(grant.allThreads) || grant.threads.length > 0
    const sendWithoutRead = !hasRead && (grant.send.length > 0 || Boolean(grant.allSend))
    const readRes: ScopedTargetResolution = !hasRead
      ? { targets: [] }
      : grant.allThreads
        ? { targets: [LOG_ENCLOSURE_ID], scopeMode: "wildcard" }
        : resolveScopedTargets(grant.threads)
    const readSet = new Set(grant.threads)
    const effectiveSendThreads = grant.allThreads
      ? grant.send
      : grant.send.filter((tid) => readSet.has(tid))
    const hasSend = !grant.readOnly && hasRead && (Boolean(grant.allSend) || effectiveSendThreads.length > 0)
    const sendRes: ScopedTargetResolution = !hasSend
      ? { targets: [] }
      : grant.allSend
        ? { targets: [LOG_ENCLOSURE_ID], scopeMode: "wildcard" }
        : resolveScopedTargets(effectiveSendThreads)
    const target = sendRes.targets[0] ?? readRes.targets[0] ?? LOG_ENCLOSURE_ID
    const finiteBundled = readRes.scopeMode === "bundled-finite" || sendRes.scopeMode === "bundled-finite"
    const finiteSummary =
      finiteBundled && !grant.allThreads
        ? `${grant.threads.length} ${grant.threads.length === 1 ? "thread" : "threads"}`
        : undefined
    return {
      scope,
      sendWithoutRead,
      target,
      readTargets: readRes.targets,
      sendTargets: sendRes.targets,
      readScopeMode: readRes.scopeMode,
      sendScopeMode: sendRes.scopeMode,
      readBundledCount: readRes.bundledCount,
      sendBundledCount: sendRes.bundledCount,
      readBundledTargets: readRes.bundledTargets,
      sendBundledTargets: sendRes.bundledTargets,
      finiteSummary,
    }
  }

  if (snapshot?.accounts?.length) {
    for (const spec of snapshot.accounts) {
      const grantKey = spec.clientId ?? spec.id
      const grant = clientById.get(grantKey)
      if (grant) claimedClients.add(grant.id)
      const inferred = inferClientBrand(grantKey, spec.label, spec.kind)
      const safeLabel = inferred.brand ? inferred.productName : spec.label.replace(/\bloggpt\b/gi, "ChatGPT").replace(/\blog-?claude\b/gi, "Claude")

      if (spec.kind === "host") {
        activeAccounts.push({
          node: {
            id: spec.id,
            label: clipText(spec.label, 20),
            sub: clipText(cleanDisplaySub(spec.sub) ?? "API host", 22),
            role: spec.role ?? `${spec.label} model host`,
            zone: "host",
            shape: "pill",
            r: 24,
            w: 170,
            h: 42,
            external: true,
            brand: inferred.brand ?? undefined,
            status: "active",
          },
          target: spec.target === "mesh" ? meshNodeId : (spec.target ?? "1"),
          linkKind: "host",
        })
      } else if (grant) {
        const {
          scope,
          sendWithoutRead,
          target,
          readTargets,
          sendTargets,
          readScopeMode,
          sendScopeMode,
          readBundledCount,
          sendBundledCount,
          readBundledTargets,
          sendBundledTargets,
          finiteSummary,
        } = resolveMcpGrant(grant)
        const sc = sheafClientsById.get(grant.id)
        activeAccounts.push({
          node: {
            id: grant.id,
            label: clipText(safeLabel, 20),
            sub: sendWithoutRead
              ? "config error"
              : grant.readOnly
                ? finiteSummary
                  ? `${finiteSummary} (ro)`
                  : "read-only"
                : grant.allThreads
                  ? "all threads"
                  : finiteSummary,
            role: spec.role ?? (grant.allThreads ? `${safeLabel} MCP client (all threads)` : `${safeLabel} scoped MCP client`),
            zone: "external",
            shape: "pill",
            r: 24,
            w: 170,
            h: 42,
            external: true,
            brand: inferred.brand ?? undefined,
            status: grant.readOnly ? "readonly" : "active",
            scopeRead: scope.read,
            scopeSend: sendWithoutRead ? "send without read (invalid)" : scope.send,
            ...(sendWithoutRead ? { configError: "Send grant configured without read grant; send edge suppressed." } : {}),
            clientId: grant.id,
          },
          target,
          readTargets,
          sendTargets,
          readScopeMode,
          sendScopeMode,
          readBundledCount,
          sendBundledCount,
          readBundledTargets,
          sendBundledTargets,
          grant,
          linkKind: "mcp",
          ...(sc && sc.eventCount > 0 ? { edgeCount: sc.eventCount } : {}),
        })
      } else {
        unconnectedAccounts.push({
          node: {
            id: spec.id,
            label: clipText(safeLabel, 20),
            sub: clipText(cleanDisplaySub(spec.sub) ?? "unconnected", 22),
            role: spec.role ?? `${safeLabel} (not connected)`,
            zone: "unconnected",
            shape: "pill",
            r: 20,
            w: 170,
            h: 36,
            external: true,
            brand: inferred.brand ?? undefined,
            status: "unconnected",
          },
        })
      }
    }
  }

  // Append any live MCP clients not already bound to a configured account.
  for (const grant of clients) {
    if (claimedClients.has(grant.id)) continue
    const pretty = prettyClientLabel(grant.id)
    const {
      scope,
      sendWithoutRead,
      target,
      readTargets,
      sendTargets,
      readScopeMode,
      sendScopeMode,
      readBundledCount,
      sendBundledCount,
      readBundledTargets,
      sendBundledTargets,
      finiteSummary,
    } = resolveMcpGrant(grant)
    const sc = sheafClientsById.get(grant.id)
    activeAccounts.push({
      node: {
        id: grant.id,
        label: clipText(pretty.label, 20),
        sub: clipText(
          sendWithoutRead
            ? "config error"
            : grant.readOnly
              ? finiteSummary
                ? `${finiteSummary} (ro)`
                : "read-only"
              : grant.allThreads
                ? "all threads"
                : finiteSummary ?? pretty.sub,
          22,
        ),
        role: grant.readOnly
          ? `${pretty.label} scoped MCP client (read-only)`
          : grant.allThreads
            ? `${pretty.label} MCP client (all threads)`
            : `${pretty.label} scoped MCP client`,
        zone: "external",
        shape: "pill",
        r: 24,
        w: 170,
        h: 42,
        external: true,
        brand: pretty.brand,
        status: grant.readOnly ? "readonly" : "active",
        scopeRead: scope.read,
        scopeSend: sendWithoutRead ? "send without read (invalid)" : scope.send,
        ...(sendWithoutRead ? { configError: "Send grant configured without read grant; send edge suppressed." } : {}),
        clientId: grant.id,
      },
      target,
      readTargets,
      sendTargets,
      readScopeMode,
      sendScopeMode,
      readBundledCount,
      sendBundledCount,
      readBundledTargets,
      sendBundledTargets,
      grant,
      linkKind: "mcp",
      ...(sc && sc.eventCount > 0 ? { edgeCount: sc.eventCount } : {}),
    })
  }

  // Append historical-only MCP clients from /api/explorer/sheaf only when explicitly requested (hidden in default view).
  if (opts.includeHistorical) {
    for (const sc of (sheaf?.clients ?? []) as SheafClient[]) {
      if (sc.kind !== "mcp" || sc.status !== "historical") continue
      if (claimedClients.has(sc.id) || activeAccounts.some((a) => a.node.id === sc.id)) continue
      if (/duet/i.test(sc.id) || /duet/i.test(sc.label)) continue
      const histThreads = sc.historicalThreads ?? sc.threads
      const histLabel = histThreads.length > 0 ? `${histThreads.length} past ${histThreads.length === 1 ? "thread" : "threads"}` : "historical"
      const inferred = inferClientBrand(sc.id, sc.label, "mcp")
      activeAccounts.push({
        node: {
          id: sc.id,
          label: clipText(inferred.brand ? inferred.productName : sc.label || sc.id, 20),
          sub: "historical (no grant)",
          role: `Historical MCP client (${histLabel}, no active grant)`,
          zone: "external",
          shape: "pill",
          r: 22,
          w: 170,
          h: 40,
          external: true,
          brand: inferred.brand ?? undefined,
          status: "historical",
          scopeRead: histLabel,
          scopeSend: "no active grant",
          clientId: sc.id,
        },
        target: meshNodeId,
        linkKind: "historical",
      })
    }
  }

  // Ensure a Model Host anchor exists in generic mode (when no instance/mesh.json provided one).
  if (!snapshot?.accounts?.length) {
    activeAccounts.push({
      node: {
        id: "model-host",
        label: "Model Host",
        sub: "Active API",
        role: "Configured thread and System One model API",
        zone: "host",
        shape: "pill",
        r: 24,
        w: 170,
        h: 42,
        external: true,
        status: "active",
      },
      target: "1",
      linkKind: "host",
    })
  }

  // Lay out accounts vertically inside [96, 588] with clean breathing room.
  const acctX = 846
  const activeStep = activeAccounts.length > 4 ? 54 : 60
  const unconnStep = unconnectedAccounts.length > 4 ? 46 : 50
  const splitGap = activeAccounts.length > 0 && unconnectedAccounts.length > 0 ? 32 : 0
  const totalAcctH =
    Math.max(0, activeAccounts.length - 1) * activeStep +
    splitGap +
    Math.max(0, unconnectedAccounts.length - 1) * unconnStep
  const acctStartY = Math.max(96, Math.round((VB_H - totalAcctH) / 2))

  let curY = acctStartY
  const links: MeshLink[] = []
  const linkKeys = new Set<string>()
  const addLink = (
    from: string,
    to: string,
    kind: MeshLinkKind,
    bend = 0,
    declared = false,
    flowOverride?: EdgeKind,
    edgeCount?: number,
    scopeMeta?: { scopeMode?: MeshScopeMode; bundledCount?: number; bundledTargets?: string[] },
  ) => {
    if (from === to) return
    const key = `${from}->${to}:${kind}`
    if (linkKeys.has(key)) return
    linkKeys.add(key)
    const flowKind = flowOverride ?? classifyFlowKind(kind === "mail" ? "hierarchy" : kind)
    links.push({
      id: key,
      from,
      to,
      kind,
      flowKind,
      bend,
      ...(declared ? { declared: true } : {}),
      ...(edgeCount != null && edgeCount > 0 ? { edgeCount } : {}),
      ...(scopeMeta?.scopeMode ? { scopeMode: scopeMeta.scopeMode } : {}),
      ...(scopeMeta?.bundledCount != null ? { bundledCount: scopeMeta.bundledCount } : {}),
      ...(scopeMeta?.bundledTargets !== undefined ? { bundledTargets: scopeMeta.bundledTargets } : {}),
    })
  }

  activeAccounts.forEach((item, idx) => {
    nodes.push({ ...item.node, x: acctX, y: curY })
    const bend = item.linkKind === "host" ? 0.22 : item.linkKind === "direct" ? -0.1 : idx === 1 ? 0.02 : 0.04
    if (item.linkKind === "mcp" && item.grant) {
      // Read and send are always separate paths (never one double-headed arrow).
      // Wildcard grants carry scopeMode="wildcard"; bundled finite grants carry scopeMode="bundled-finite"
      // with bundledCount + exact visible bundledTargets for focus expansion.
      const readList = item.readTargets ?? []
      const sendList = item.sendTargets ?? []
      readList.forEach((rt, rIdx) => {
        const offset = (rIdx - (readList.length - 1) / 2) * 0.05
        addLink(item.node.id, rt, "scoped-read", bend - 0.06 + offset, false, "scoped-read", item.edgeCount, {
          scopeMode: item.readScopeMode,
          ...(item.readScopeMode === "bundled-finite"
            ? { bundledCount: item.readBundledCount, bundledTargets: item.readBundledTargets }
            : {}),
        })
      })
      sendList.forEach((st, sIdx) => {
        const offset = (sIdx - (sendList.length - 1) / 2) * 0.05
        addLink(item.node.id, st, "scoped-send", bend + 0.06 + offset, false, "scoped-send", item.edgeCount, {
          scopeMode: item.sendScopeMode,
          ...(item.sendScopeMode === "bundled-finite"
            ? { bundledCount: item.sendBundledCount, bundledTargets: item.sendBundledTargets }
            : {}),
        })
      })
    } else if (item.linkKind === "historical") {
      // Historical clients have no active grant; do not draw an active gate edge.
      addLink(item.node.id, item.target, "historical", bend, true, "unconnected")
    } else {
      addLink(
        item.node.id,
        item.target,
        item.linkKind,
        bend,
        Boolean(item.declared),
        item.linkKind === "direct" ? "direct" : undefined,
        item.edgeCount,
      )
    }
    curY += activeStep
  })

  let accountsSplitY: number | null = null
  if (unconnectedAccounts.length > 0) {
    if (activeAccounts.length > 0) {
      accountsSplitY = curY - activeStep / 2 + splitGap / 2
      curY += splitGap
    }
    unconnectedAccounts.forEach((item) => {
      nodes.push({ ...item.node, x: acctX, y: curY })
      curY += unconnStep
    })
  }

  // Devices rail (x = 1082).
  const devX = 1082
  const activeMcpIds = activeAccounts.filter((a) => a.node.zone === "external" && a.node.status === "active").map((a) => a.node.id)
  const hostId = activeAccounts.find((a) => a.node.zone === "host")?.node.id

  const defaultDevices: MeshDeviceSpec[] = [
    {
      id: "dev-host",
      label: "Host",
      sub: ":4747 / :4749",
      role: "Always-on Log server, web UI, and MCP host",
      links: [
        { to: LOG_WEB_ID, kind: "direct" as const },
        ...activeMcpIds.map((to) => ({ to, kind: "device" as const })),
        ...(hostId ? [{ to: hostId, kind: "device" as const }] : []),
      ],
    },
    {
      id: "dev-laptop",
      label: "Laptop",
      sub: "Workstation",
      role: "Tailnet workstation reaching Log web UI and apps",
      links: [
        { to: LOG_WEB_ID, kind: "direct" as const },
        ...activeMcpIds.map((to) => ({ to, kind: "device" as const })),
      ],
    },
    {
      id: "dev-phone",
      label: "Phone",
      sub: "Log web",
      role: "Mobile browser reaching Log web UI directly",
      links: [{ to: LOG_WEB_ID, kind: "direct" }],
    },
  ]

  const LEGACY_ENCLOSURE_TARGETS = new Set(["mesh", "log", "log-web", "log-enclosure", "enclosure", "1"])
  const normalizeDeviceLink = (
    lk: { to: string; kind: "device" | "pwa" | "direct" },
  ): { to: string; kind: "device" | "direct" } => {
    if (lk.kind === "pwa" || lk.kind === "direct") {
      const target =
        lk.to === meshNodeId || LEGACY_ENCLOSURE_TARGETS.has(lk.to.toLowerCase()) ? LOG_WEB_ID : lk.to
      return { to: target, kind: "direct" }
    }
    return { to: lk.to === "mesh" ? meshNodeId : lk.to, kind: "device" }
  }
  const cleanDeviceRole = (raw: string): string =>
    raw
      .replace(/reaching\s+mesh(?:\s+and\s+log)?\s+via\s+(?:pwa|web(?:\s+ui)?)/gi, "reaching Log web UI directly")
      .replace(/\bpwa\b/gi, "web UI")

  const deviceSpecs = snapshot?.devices?.length ? snapshot.devices : defaultDevices
  const devYs =
    deviceSpecs.length === 3
      ? [180, 334, 520]
      : deviceSpecs.map((_, i) => Math.round(160 + (i * 360) / Math.max(1, deviceSpecs.length - 1)))

  const nodeIdsNow = new Set(nodes.map((n) => n.id))
  const devYById = new Map<string, number>()
  deviceSpecs.forEach((dev, i) => {
    const isWebDev = dev.links.some((l) => l.kind === "pwa" || l.kind === "direct") || /web|pwa/i.test(dev.sub ?? "")
    const y = devYs[i] ?? 334
    devYById.set(dev.id, y)
    nodes.push({
      id: dev.id,
      label: dev.label,
      sub: cleanDisplaySub(dev.sub)?.replace(/^iPhone\s+/i, "") ?? (isWebDev ? "Log web" : undefined),
      role: cleanDeviceRole(dev.role ?? dev.label),
      zone: "device",
      shape: "device",
      x: devX,
      y,
      r: 24,
      w: 132,
      h: 48,
      external: true,
      status: "active",
    })
    nodeIdsNow.add(dev.id)
  })

  const logWebY = nodes.find((n) => n.id === LOG_WEB_ID)?.y ?? acctStartY
  deviceSpecs.forEach((dev) => {
    const devY = devYById.get(dev.id) ?? 334
    dev.links.forEach((lk, j) => {
      const norm = normalizeDeviceLink(lk)
      if (!nodeIdsNow.has(norm.to)) return
      const isDirect = norm.kind === "direct"
      const bend = isDirect
        ? devY > logWebY + 120
          ? 0.15
          : devY > logWebY + 20
            ? 0.06
            : -0.05
        : (j - (dev.links.length - 1) / 2) * 0.07
      addLink(dev.id, norm.to, norm.kind, bend, true, isDirect ? "direct" : "hierarchy")
    })
  })

  // Internal Log intranet links (plus room links).
  addLink("1", meshNodeId, "mail", 0)
  const logId = mergedOrgans.log ? String(mergedOrgans.log) : undefined
  const uiId = mergedOrgans.ui ? String(mergedOrgans.ui) : undefined
  for (const n of nodes) {
    if (n.zone === "organ" || n.zone === "room") addLink("1", n.id, "mail", 0)
  }
  if (logId && nodeIdsNow.has(logId)) {
    addLink(meshNodeId, logId, "mail", 0.08)
    if (uiId && nodeIdsNow.has(uiId)) addLink(uiId, logId, "mail", -0.06)
    if (workersId && nodeIdsNow.has(workersId)) addLink(logId, workersId, "mail", 0.06)
    addLink(logId, "rexcel", "worker", -0.14)
  }
  if (workersId && nodeIdsNow.has(workersId)) {
    addLink(workersId, "rexcel", "worker", 0)
  } else {
    addLink("1", "rexcel", "worker", 0.1)
  }

  const byId = new Map(nodes.map((n) => [n.id, n]))

  // Attach honest TruthCounts (read != incorporated) & dominant observed flow kind from /api/explorer/sheaf edges.
  if (sheaf?.edges?.length) {
    const pairTruths = new Map<
      string,
      { from: string; to: string; truths: TruthCounts; count: number; kinds: Partial<Record<EdgeKind, number>> }
    >()
    for (const e of sheaf.edges) {
      const fromId = byId.has(String(e.from)) ? String(e.from) : String(roomOf.get(e.from) ?? 1)
      const toId = byId.has(String(e.to)) ? String(e.to) : String(roomOf.get(e.to) ?? 1)
      if (fromId === toId || !byId.has(fromId) || !byId.has(toId)) continue
      const key = `${fromId}->${toId}`
      const cur = pairTruths.get(key) ?? { from: fromId, to: toId, truths: emptyTruthCounts(), count: 0, kinds: {} }
      cur.truths[e.truth] = (cur.truths[e.truth] ?? 0) + 1
      cur.count += 1
      const fk = classifyFlowKind(e.kind)
      cur.kinds[fk] = (cur.kinds[fk] ?? 0) + 1
      pairTruths.set(key, cur)
    }
    for (const bundle of pairTruths.values()) {
      const existing = links.find(
        (l) => (l.from === bundle.from && l.to === bundle.to) || (l.from === bundle.to && l.to === bundle.from),
      )
      if (existing) {
        const merged = existing.truths ?? emptyTruthCounts()
        merged.incorporated += bundle.truths.incorporated
        merged.read += bundle.truths.read
        merged.submitted += bundle.truths.submitted
        merged.queued += bundle.truths.queued
        merged.unknown += bundle.truths.unknown
        existing.truths = merged
        existing.edgeCount = (existing.edgeCount ?? 0) + bundle.count
        existing.settled = isBundleSettled(merged)
        // Promote resting structural link to dominant observed flow kind when observed request/support/handoff exists.
        if (existing.kind === "mail") {
          const req = bundle.kinds.request ?? 0
          const sup = bundle.kinds.support ?? 0
          const hnd = bundle.kinds.handoff ?? 0
          if (req > 0 && req >= sup && req >= hnd) existing.flowKind = "request"
          else if (sup > 0 && sup >= hnd) existing.flowKind = "support"
          else if (hnd > 0) existing.flowKind = "handoff"
          else existing.flowKind = "context"
        }
      }
    }
  }

  // Real memory & todo mereotopological bridges across visible interior nodes (for Overlaps overlay).
  const overlaps: MeshLink[] = []
  const seenOverlap = new Set<string>()
  for (const ov of (sheaf?.overlaps ?? []) as MereoOverlap[]) {
    const endpoints = Array.from(
      new Set(
        [...ov.threads, ...ov.rooms]
          .map((id) => (byId.has(String(id)) ? String(id) : String(roomOf.get(id) ?? "")))
          .filter((id) => id && byId.has(id)),
      ),
    )
    if (endpoints.length < 2) continue
    const [a, b] = endpoints[0] < endpoints[1] ? [endpoints[0], endpoints[1]] : [endpoints[1], endpoints[0]]
    const key = `ov:${ov.kind}:${a}-${b}`
    if (seenOverlap.has(key)) continue
    seenOverlap.add(key)
    overlaps.push({
      id: key,
      from: a,
      to: b,
      kind: "overlap",
      flowKind: ov.kind === "todo" ? "request" : "context",
      bend: ov.kind === "todo" ? 0.18 : -0.18,
      overlapKind: ov.kind,
      overlapLabel: ov.label,
    })
  }

  // Separate per-thread observed client activity overlay from sheaf.clients[].evidence.
  // Strictly isolated from declared device links and authorization edges; never infers per-device attribution.
  const observedTraffic: MeshLink[] = []
  for (const sc of (sheaf?.clients ?? []) as SheafClient[]) {
    const clientNodeId = sc.kind === "web" ? LOG_WEB_ID : sc.id
    if (!byId.has(clientNodeId) || !sc.evidence?.length) continue
    const perTarget = new Map<string, number>()
    for (const ev of sc.evidence) {
      if (ev.count <= 0) continue
      const targetId = byId.has(String(ev.thread))
        ? String(ev.thread)
        : (() => {
            const rm = roomOf.get(ev.thread)
            return rm != null && byId.has(String(rm)) ? String(rm) : "1"
          })()
      if (!byId.has(targetId) || targetId === clientNodeId) continue
      perTarget.set(targetId, (perTarget.get(targetId) ?? 0) + ev.count)
    }
    const entries = [...perTarget.entries()].sort((a, b) => b[1] - a[1])
    entries.forEach(([targetId, count], i) => {
      observedTraffic.push({
        id: `obs:${clientNodeId}->${targetId}`,
        from: clientNodeId,
        to: targetId,
        kind: "observed",
        flowKind: sc.kind === "web" ? "direct" : "scoped-send",
        bend: (i - (entries.length - 1) / 2) * 0.07,
        declared: false,
        edgeCount: count,
      })
    })
  }

  // Single-human Log does not split activity into invented multi-principal rails (e389587).
  // Multi-principal bar layout (`layoutPrincipalBars`) stays opt-in for genuinely multi-principal views.
  const principals: PrincipalBarLayout[] = []

  // Filter links so both endpoints always exist.
  const validLinks = links.filter((l) => byId.has(l.from) && byId.has(l.to))

  return {
    width: VB_W,
    height: VB_H,
    meshNodeId,
    nodes,
    links: validLinks,
    overlaps,
    observedTraffic,
    principals,
    byId,
    roomOf,
    hasUnconnectedAccounts: unconnectedAccounts.length > 0,
    accountsSplitY,
  }
}

/** Shared invariant audit for boundary topology graphs so Organigram and Timeline stay semantically aligned. */
export function auditBoundaryInvariants(graph: MeshGraph): string[] {
  const issues: string[] = []
  for (const lk of graph.links) {
    const src = graph.byId.get(lk.from)
    if (src?.zone === "device") {
      if (lk.declared !== true) issues.push(`device link ${lk.id} must be declared=true`)
      if (lk.kind === "direct" && (lk.to === graph.meshNodeId || lk.to === "1")) {
        issues.push(`device direct link ${lk.id} must target ${LOG_WEB_ID}, not ${lk.to}`)
      }
    }
    if (lk.from === LOG_WEB_ID && lk.kind === "direct" && lk.to !== LOG_ENCLOSURE_ID) {
      issues.push(`log-web direct link ${lk.id} must target ${LOG_ENCLOSURE_ID}, not ${lk.to}`)
    }
    if ((lk.kind === "scoped-read" || lk.kind === "scoped-send") && lk.to === LOG_ENCLOSURE_ID) {
      if (lk.scopeMode !== "wildcard" && lk.scopeMode !== "bundled-finite") {
        issues.push(`portal link ${lk.id} must explicitly set scopeMode=wildcard|bundled-finite`)
      }
      const dirScope = lk.kind === "scoped-read" ? src?.scopeRead : src?.scopeSend
      if (lk.scopeMode === "bundled-finite") {
        if (!lk.bundledCount || lk.bundledCount <= 0) {
          issues.push(`bundled-finite link ${lk.id} must carry positive bundledCount`)
        }
        if (dirScope === "all threads") {
          issues.push(`bundled-finite link ${lk.id} contradicts all-threads scope on ${lk.from}`)
        }
      }
      if (lk.scopeMode === "wildcard" && dirScope && dirScope !== "all threads") {
        issues.push(`wildcard link ${lk.id} contradicts finite scope "${dirScope}" on ${lk.from}`)
      }
    }
  }
  for (const obs of graph.observedTraffic) {
    const src = graph.byId.get(obs.from)
    if (src?.zone === "device") issues.push(`observedTraffic ${obs.id} must never attribute traffic to a device`)
    if (obs.declared === true) issues.push(`observedTraffic ${obs.id} must have declared=false`)
  }
  return issues
}

export function quadControl(a: Point, b: Point, bend = 0.16): Point {
  const mx = (a.x + b.x) / 2
  const my = (a.y + b.y) / 2
  const dx = b.x - a.x
  const dy = b.y - a.y
  return { x: mx - dy * bend, y: my + dx * bend }
}

export function quadPoint(a: Point, b: Point, c: Point, t: number): Point {
  const u = 1 - t
  return {
    x: u * u * a.x + 2 * u * t * c.x + t * t * b.x,
    y: u * u * a.y + 2 * u * t * c.y + t * t * b.y,
  }
}

export function quadPath(a: Point, b: Point, bend = 0): string {
  if (Math.abs(bend) < 0.001) return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} L ${b.x.toFixed(1)} ${b.y.toFixed(1)}`
  const c = quadControl(a, b, bend)
  return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${c.x.toFixed(1)} ${c.y.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`
}

const rectOverlapArea = (
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): number => {
  const ox = Math.min(ax + aw, bx + bw) - Math.max(ax, bx)
  const oy = Math.min(ay + ah, by + bh) - Math.max(ay, by)
  return ox > 0 && oy > 0 ? ox * oy : 0
}

/**
 * Deterministic obstacle-aware, collision-free placement for auto-expanding HTML streaming thought cards in
 * stage coordinates. Evaluates perimeter candidate slots around each anchor node so cards land in open canvas
 * margin (avoiding organ/account nodes), then separates any remaining card-to-card overlaps cleanly.
 */
export function layoutThoughtCards(
  cards: ThoughtCardInput[],
  stageW: number,
  stageH: number,
  pad = 12,
  obstacles: ThoughtObstacle[] = [],
): PlacedThoughtCard[] {
  if (!cards.length || stageW < 120 || stageH < 120) return []
  const gap = 10
  const placed: (ThoughtCardInput & { x: number; y: number; width: number; height: number })[] = []
  // Place left-to-right so left-ring nodes claim left margin and right-ring nodes claim right/center gutters without crossing leaders.
  const ordered = [...cards].sort((a, b) => a.anchorX - b.anchorX || a.anchorY - b.anchorY)

  for (const c of ordered) {
    const w = Math.min(c.width, Math.max(150, stageW - pad * 2))
    const h = Math.min(c.height, Math.max(54, stageH - pad * 2))
    const margin = Math.max(20, c.anchorR + 18)

    // Candidate slots: immediate cardinal/diagonal offsets around the anchor plus clean stage-edge margins.
    const rawCandidates: Point[] = [
      { x: c.anchorX - w - margin, y: c.anchorY - h / 2 },
      { x: c.anchorX - w - margin, y: c.anchorY - h },
      { x: c.anchorX - w - margin, y: c.anchorY },
      { x: c.anchorX + margin, y: c.anchorY - h / 2 },
      { x: c.anchorX + margin, y: c.anchorY - h },
      { x: c.anchorX + margin, y: c.anchorY },
      { x: c.anchorX - w / 2, y: c.anchorY - h - margin },
      { x: c.anchorX - w / 2, y: c.anchorY + margin },
      // Perimeter open-margin anchors (left rail, top/bottom center-right gutters between Intranet and Accounts)
      { x: pad, y: pad },
      { x: pad, y: Math.max(pad, c.anchorY - h / 2) },
      { x: pad, y: stageH - h - pad },
      { x: stageW * 0.52 - w / 2, y: pad },
      { x: stageW * 0.52 - w / 2, y: stageH - h - pad },
      { x: stageW * 0.36 - w / 2, y: stageH - h - pad },
    ]

    let bestX = pad
    let bestY = pad
    let bestScore = Number.POSITIVE_INFINITY

    for (const cand of rawCandidates) {
      const x = Math.max(pad, Math.min(stageW - w - pad, cand.x))
      const y = Math.max(pad, Math.min(stageH - h - pad, cand.y))

      // Heavy penalty for overlapping any graph node obstacle.
      let nodePenalty = 0
      for (const ob of obstacles) {
        nodePenalty += rectOverlapArea(
          x - 6,
          y - 6,
          w + 12,
          h + 12,
          ob.x - ob.rx,
          ob.y - ob.ry,
          ob.rx * 2,
          ob.ry * 2,
        )
      }

      // Very heavy penalty for overlapping already-placed cards.
      let cardPenalty = 0
      for (const prev of placed) {
        cardPenalty += rectOverlapArea(
          x - gap,
          y - gap,
          w + gap * 2,
          h + gap * 2,
          prev.x,
          prev.y,
          prev.width,
          prev.height,
        )
      }

      const dist = Math.hypot(x + w / 2 - c.anchorX, y + h / 2 - c.anchorY)
      const score = cardPenalty * 90 + nodePenalty * 85 + dist
      if (score < bestScore) {
        bestScore = score
        bestX = x
        bestY = y
      }
    }

    placed.push({ ...c, x: bestX, y: bestY, width: w, height: h })
  }

  // Final iterative AABB separation pass in case tight viewports caused minor card touches.
  for (let pass = 0; pass < 16; pass++) {
    let moved = false
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i]
        const b = placed[j]
        const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) + gap
        const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) + gap
        if (ox > 0 && oy > 0) {
          moved = true
          if (oy <= ox) {
            const dir = a.y + a.height / 2 <= b.y + b.height / 2 ? -1 : 1
            const shift = oy / 2
            a.y += dir * shift
            b.y -= dir * shift
          } else {
            const dir = a.x + a.width / 2 <= b.x + b.width / 2 ? -1 : 1
            const shift = ox / 2
            a.x += dir * shift
            b.x -= dir * shift
          }
          a.x = Math.max(pad, Math.min(stageW - a.width - pad, a.x))
          a.y = Math.max(pad, Math.min(stageH - a.height - pad, a.y))
          b.x = Math.max(pad, Math.min(stageW - b.width - pad, b.x))
          b.y = Math.max(pad, Math.min(stageH - b.height - pad, b.y))
        }
      }
    }
    if (!moved) break
  }

  return placed.map((b) => {
    const cxBox = b.x + b.width / 2
    const cyBox = b.y + b.height / 2
    const clampedX = Math.max(b.x, Math.min(b.x + b.width, b.anchorX))
    const clampedY = Math.max(b.y, Math.min(b.y + b.height, b.anchorY))
    const dx = cxBox - b.anchorX
    const dy = cyBox - b.anchorY
    const dist = Math.hypot(dx, dy) || 1
    return {
      id: b.id,
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.round(b.width),
      height: Math.round(b.height),
      lineX1: b.anchorX + (dx / dist) * b.anchorR,
      lineY1: b.anchorY + (dy / dist) * b.anchorR,
      lineX2: clampedX,
      lineY2: clampedY,
    }
  })
}
