// Pure layout & single-count edge projection for a room-scoped Topos local chart (#topos/room/<id>).
// Projects server-restricted SheafData (?room=<id>) into:
// - an interior room membrane containing the room hub, direct child rooms (recursive zoom targets),
//   and direct artifacts/threads (with deeper descendants cleanly rolled up to their direct child room)
// - exterior boundary stubs on left/right rails (one stub per stable external thread ID)
// - interior & crossing edge bundles where every SheafEdge ID is counted exactly once.
import type { SheafBoundaryStub, SheafData, SheafEdge, SheafNode, SheafState } from "./sheaf-layout"

export interface RoomChartNode {
  id: number
  title: string
  kind: "hub" | "subroom" | "thread"
  x: number
  y: number
  r: number
  w?: number
  h?: number
  state: SheafState
  turns: number
  openTodos: number
  gates: number
  runningWorkers: number
  descendantCount: number
}

export interface RoomChartStub {
  stub: SheafBoundaryStub
  side: "left" | "right"
  x: number
  y: number
  w: number
  h: number
}

export interface RoomChartBundle {
  id: string
  fromX: number
  fromY: number
  toX: number
  toY: number
  bend: number
  crossing?: "in" | "out"
  fromId: number
  toId: number
  edgeIds: string[]
  count: number
  settled: boolean
  latestAt: number
}

export interface RoomChartLayout {
  roomId: number
  title: string
  vbW: number
  vbH: number
  membrane: { x: number; y: number; w: number; h: number }
  nodes: RoomChartNode[]
  stubs: RoomChartStub[]
  interiorBundles: RoomChartBundle[]
  crossingBundles: RoomChartBundle[]
  uniqueInteriorEdgeCount: number
  uniqueCrossingEdgeCount: number
}

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

export function buildRoomChartLayout(data: SheafData, roomId: number): RoomChartLayout {
  const byId = new Map<number, SheafNode>()
  for (const n of data.nodes) byId.set(n.id, n)

  const roomNode = byId.get(roomId)
  const title =
    (data.scope?.kind === "room" && data.scope.roomId === roomId ? data.scope.title : undefined) ??
    roomNode?.title ??
    `Folder #${roomId}`

  // Partition direct children of `roomId` into sub-rooms and threads, and compute descendant rollups.
  const directSubrooms: SheafNode[] = []
  const directThreads: SheafNode[] = []
  for (const n of data.nodes) {
    if (n.id === roomId) continue
    if (n.home === roomId) {
      if (n.room) directSubrooms.push(n)
      else directThreads.push(n)
    }
  }

  const directIds = new Set<number>([roomId, ...directSubrooms.map((n) => n.id), ...directThreads.map((n) => n.id)])

  // Map any descendant node inside the subsite to its direct child room anchor (or roomId if detached).
  const anchorOf = (id: number): number | null => {
    if (!byId.has(id)) return null
    if (directIds.has(id)) return id
    const seen = new Set<number>()
    let cur: number | null = id
    while (cur != null && !seen.has(cur)) {
      seen.add(cur)
      const node = byId.get(cur)
      if (!node) break
      if (directIds.has(cur)) return cur
      cur = node.home
    }
    return roomId
  }

  const descCount = new Map<number, number>()
  const descTurns = new Map<number, number>()
  const descTodos = new Map<number, number>()
  for (const n of data.nodes) {
    if (n.id === roomId) continue
    const a = anchorOf(n.id)
    if (a != null && a !== n.id && a !== roomId) {
      descCount.set(a, (descCount.get(a) ?? 0) + 1)
      descTurns.set(a, (descTurns.get(a) ?? 0) + n.turnCount)
      descTodos.set(a, (descTodos.get(a) ?? 0) + n.openTodos)
    }
  }

  directSubrooms.sort(
    (a, b) =>
      (b.openTodos + (descTodos.get(b.id) ?? 0)) - (a.openTodos + (descTodos.get(a.id) ?? 0)) ||
      (b.turnCount + (descTurns.get(b.id) ?? 0)) - (a.turnCount + (descTurns.get(a.id) ?? 0)) ||
      a.title.localeCompare(b.title),
  )
  directThreads.sort(
    (a, b) =>
      b.openTodos - a.openTodos ||
      b.turnCount - a.turnCount ||
      a.title.localeCompare(b.title),
  )

  // Prepare boundary stubs (one per stable external thread ID, balanced across left & right exterior rails).
  const uniqueStubMap = new Map<number, SheafBoundaryStub>()
  for (const st of data.boundaryStubs ?? []) {
    if (!uniqueStubMap.has(st.id)) uniqueStubMap.set(st.id, st)
  }
  const sortedStubs = [...uniqueStubMap.values()].sort(
    (a, b) => b.inCount + b.outCount - (a.inCount + a.outCount) || a.id - b.id,
  )

  const leftStubs: SheafBoundaryStub[] = []
  const rightStubs: SheafBoundaryStub[] = []
  for (const st of sortedStubs) {
    if (st.inCount > st.outCount) leftStubs.push(st)
    else rightStubs.push(st)
  }
  if (leftStubs.length === 0 && rightStubs.length > 3) {
    const half = Math.floor(rightStubs.length / 2)
    leftStubs.push(...rightStubs.splice(0, half))
  } else if (rightStubs.length === 0 && leftStubs.length > 3) {
    const half = Math.floor(leftStubs.length / 2)
    rightStubs.push(...leftStubs.splice(0, half))
  }

  // Compute responsive viewBox height so dense rooms and many stubs breathe cleanly.
  const hasLeft = leftStubs.length > 0
  const hasRight = rightStubs.length > 0
  const vbW = 1120
  const memX = hasLeft ? 228 : 96
  const memRight = hasRight ? vbW - 228 : vbW - 96
  const memW = memRight - memX

  const subRows = directSubrooms.length > 0 ? Math.ceil(directSubrooms.length / 3) : 0
  const threadCols = Math.min(5, Math.max(3, Math.ceil(Math.sqrt(Math.max(1, directThreads.length)))))
  const threadRows = directThreads.length > 0 ? Math.ceil(directThreads.length / threadCols) : 0
  const interiorNeedH = 140 + subRows * 74 + threadRows * 88 + 44
  const stubNeedH = Math.max(leftStubs.length, rightStubs.length) * 56 + 100
  const vbH = Math.max(540, Math.min(820, Math.max(interiorNeedH, stubNeedH)))
  const memY = 44
  const memH = vbH - 88
  const membrane = { x: memX, y: memY, w: memW, h: memH }

  // Place interior nodes: room hub at top-center, sub-rooms band below hub, direct threads grid below sub-rooms.
  const nodes: RoomChartNode[] = []
  const nodeById = new Map<number, RoomChartNode>()
  const hubCx = memX + memW / 2
  const hubY = memY + 62

  const hub: RoomChartNode = {
    id: roomId,
    title: clip(title, 22),
    kind: "hub",
    x: hubCx,
    y: hubY,
    r: 28,
    state: roomNode?.state ?? "idle",
    turns: roomNode?.turnCount ?? 0,
    openTodos: roomNode?.openTodos ?? 0,
    gates: roomNode?.gates ?? 0,
    runningWorkers: roomNode?.runningWorkers ?? 0,
    descendantCount: directSubrooms.length + directThreads.length,
  }
  nodes.push(hub)
  nodeById.set(hub.id, hub)

  let cursorY = hubY + 78
  if (directSubrooms.length > 0) {
    const perRow = Math.min(3, directSubrooms.length)
    const cardW = Math.min(168, Math.floor((memW - 64) / perRow) - 18)
    const cardH = 46
    for (let i = 0; i < directSubrooms.length; i++) {
      const row = Math.floor(i / perRow)
      const col = i % perRow
      const rowCount = Math.min(perRow, directSubrooms.length - row * perRow)
      const rowW = rowCount * cardW + (rowCount - 1) * 18
      const startX = memX + (memW - rowW) / 2 + cardW / 2
      const rm = directSubrooms[i]
      const nd: RoomChartNode = {
        id: rm.id,
        title: clip(rm.title || `Folder #${rm.id}`, 18),
        kind: "subroom",
        x: startX + col * (cardW + 18),
        y: cursorY + row * 68,
        r: 24,
        w: cardW,
        h: cardH,
        state: rm.state,
        turns: rm.turnCount + (descTurns.get(rm.id) ?? 0),
        openTodos: rm.openTodos + (descTodos.get(rm.id) ?? 0),
        gates: rm.gates,
        runningWorkers: rm.runningWorkers,
        descendantCount: descCount.get(rm.id) ?? 0,
      }
      nodes.push(nd)
      nodeById.set(nd.id, nd)
    }
    cursorY += Math.ceil(directSubrooms.length / perRow) * 68 + 20
  }

  if (directThreads.length > 0) {
    const usableH = Math.max(80, memY + memH - cursorY - 32)
    const rowStep = threadRows > 1 ? Math.min(92, Math.max(66, usableH / threadRows)) : 0
    for (let i = 0; i < directThreads.length; i++) {
      const row = Math.floor(i / threadCols)
      const col = i % threadCols
      const rowCount = Math.min(threadCols, directThreads.length - row * threadCols)
      const spanW = Math.max(120, memW - 96)
      const stepX = rowCount > 1 ? spanW / (rowCount - 1) : 0
      const x = rowCount === 1 ? hubCx : memX + 48 + col * stepX
      const y = cursorY + 12 + row * rowStep
      const th = directThreads[i]
      const nd: RoomChartNode = {
        id: th.id,
        title: clip(th.title || `#${th.id}`, 16),
        kind: "thread",
        x,
        y,
        r: 20,
        state: th.state,
        turns: th.turnCount,
        openTodos: th.openTodos,
        gates: th.gates,
        runningWorkers: th.runningWorkers,
        descendantCount: 0,
      }
      nodes.push(nd)
      nodeById.set(nd.id, nd)
    }
  }

  // Place left & right boundary stubs vertically centered along the exterior rails.
  const stubs: RoomChartStub[] = []
  const stubById = new Map<number, RoomChartStub>()
  const placeStubRail = (list: SheafBoundaryStub[], side: "left" | "right") => {
    if (!list.length) return
    const w = 172
    const h = 42
    const step = list.length > 1 ? Math.min(56, Math.max(46, (vbH - 96) / (list.length - 1))) : 0
    const totalH = (list.length - 1) * step
    const startY = Math.max(64, (vbH - totalH) / 2)
    const x = side === "left" ? 106 : vbW - 106
    list.forEach((stub, idx) => {
      const placed: RoomChartStub = { stub, side, x, y: startY + idx * step, w, h }
      stubs.push(placed)
      stubById.set(stub.id, placed)
    })
  }
  placeStubRail(leftStubs, "left")
  placeStubRail(rightStubs, "right")

  // Project edges with strict single-count invariant (every SheafEdge.id counted at most once).
  const seenEdgeIds = new Set<string>()
  const interiorAcc = new Map<
    string,
    { fromId: number; toId: number; edgeIds: string[]; settled: boolean; latestAt: number }
  >()
  const crossingAcc = new Map<
    string,
    { fromId: number; toId: number; crossing: "in" | "out"; edgeIds: string[]; settled: boolean; latestAt: number }
  >()

  let uniqueInteriorEdgeCount = 0
  let uniqueCrossingEdgeCount = 0

  for (const e of data.edges as SheafEdge[]) {
    if (seenEdgeIds.has(e.id)) continue
    seenEdgeIds.add(e.id)

    if (e.crossing === "in" || e.crossing === "out") {
      const stubId = e.crossing === "in" ? e.from : e.to
      const insideRaw = e.crossing === "in" ? e.to : e.from
      const insideId = anchorOf(insideRaw)
      if (!stubById.has(stubId) || insideId == null || !nodeById.has(insideId)) continue
      uniqueCrossingEdgeCount += 1
      const fromId = e.crossing === "in" ? stubId : insideId
      const toId = e.crossing === "in" ? insideId : stubId
      const key = `${e.crossing}:${fromId}->${toId}`
      let b = crossingAcc.get(key)
      if (!b) {
        b = { fromId, toId, crossing: e.crossing, edgeIds: [], settled: true, latestAt: e.at }
        crossingAcc.set(key, b)
      }
      b.edgeIds.push(e.id)
      if (e.truth !== "incorporated") b.settled = false
      if (e.at > b.latestAt) b.latestAt = e.at
      continue
    }

    const fromId = anchorOf(e.from)
    const toId = anchorOf(e.to)
    if (fromId == null || toId == null || fromId === toId) continue
    if (!nodeById.has(fromId) || !nodeById.has(toId)) continue
    uniqueInteriorEdgeCount += 1
    const key = `${fromId}->${toId}`
    let b = interiorAcc.get(key)
    if (!b) {
      b = { fromId, toId, edgeIds: [], settled: true, latestAt: e.at }
      interiorAcc.set(key, b)
    }
    b.edgeIds.push(e.id)
    if (e.truth !== "incorporated") b.settled = false
    if (e.at > b.latestAt) b.latestAt = e.at
  }

  const interiorBundles: RoomChartBundle[] = [...interiorAcc.entries()].map(([id, b]) => {
    const a = nodeById.get(b.fromId)!
    const t = nodeById.get(b.toId)!
    const hasReverse = interiorAcc.has(`${b.toId}->${b.fromId}`)
    return {
      id,
      fromX: a.x,
      fromY: a.y,
      toX: t.x,
      toY: t.y,
      bend: hasReverse ? 0.18 : 0.08,
      fromId: b.fromId,
      toId: b.toId,
      edgeIds: b.edgeIds,
      count: b.edgeIds.length,
      settled: b.settled,
      latestAt: b.latestAt,
    }
  })

  const crossingBundles: RoomChartBundle[] = [...crossingAcc.entries()].map(([id, b]) => {
    const isIn = b.crossing === "in"
    const stub = stubById.get(isIn ? b.fromId : b.toId)!
    const inside = nodeById.get(isIn ? b.toId : b.fromId)!
    const stubEdgeX = stub.side === "left" ? stub.x + stub.w / 2 : stub.x - stub.w / 2
    const fromX = isIn ? stubEdgeX : inside.x
    const fromY = isIn ? stub.y : inside.y
    const toX = isIn ? inside.x : stubEdgeX
    const toY = isIn ? inside.y : stub.y
    return {
      id,
      fromX,
      fromY,
      toX,
      toY,
      bend: isIn ? 0.1 : -0.1,
      crossing: b.crossing,
      fromId: b.fromId,
      toId: b.toId,
      edgeIds: b.edgeIds,
      count: b.edgeIds.length,
      settled: b.settled,
      latestAt: b.latestAt,
    }
  })

  return {
    roomId,
    title,
    vbW,
    vbH,
    membrane,
    nodes,
    stubs,
    interiorBundles,
    crossingBundles,
    uniqueInteriorEdgeCount,
    uniqueCrossingEdgeCount,
  }
}
