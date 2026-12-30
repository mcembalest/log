// Devices and accounts beside the Timewire cable, laid out as Organigram lays them out (mesh-layout.ts): accounts and the
// built-in Log web gateway in the column next to Log, devices beyond them. A device never writes straight into a thread:
// its messages pass through Log web (or the account it signs in to) first, so every drawn path has two hops.
// Pure data, no DOM. timewire-model.ts re-exports all of it.
import { shownSources } from "@/components/explorer/topos-ring"
import type { ToposEntities, ToposSource } from "@/components/explorer/topos-types"
import type { Counted, TimewireData } from "@/components/explorer/timewire-model"

export type SourceWire = Counted & {
  source: ToposSource
  /** Every thread it wrote to over the whole history. */
  threads: Set<number>
  /** What it sent each day, by thread. */
  byDay: Map<number, Array<{ to: number; count: number }>>
  total: number
}

/** Each device and account with its messages by day, in the shared order. */
export function buildSourceWires(data: TimewireData, topos: ToposEntities): SourceWire[] {
  const wires = new Map(
    shownSources(topos).map((source): [string, SourceWire] => [
      source.key,
      { source, firstDay: 0, counts: new Array<number>(data.days.length).fill(0), threads: new Set(), byDay: new Map(), total: 0 },
    ]),
  )
  for (const l of data.links) {
    const w = typeof l.from === "string" ? wires.get(l.from) : undefined
    if (!w) continue
    w.counts[l.day] += l.count
    w.total += l.count
    w.threads.add(l.to)
    const day = w.byDay.get(l.day)
    if (day) day.push({ to: l.to, count: l.count })
    else w.byDay.set(l.day, [{ to: l.to, count: l.count }])
  }
  return [...wires.values()]
}

/**
 * Cable coordinates of each wire. As in Organigram they stand to the right of the ring: accounts first, devices beyond.
 * A narrow canvas has room for one column, with devices above accounts.
 */
export function sourcePositions(wires: readonly SourceWire[], narrow: boolean): Array<[number, number]> {
  const column = (list: readonly SourceWire[], x: number, reach: number) =>
    new Map(list.map((w, i): [string, [number, number]] => [w.source.key, [list.length > 1 ? reach - (2 * reach * i) / (list.length - 1) : 0, -x]]))
  const devices = wires.filter((w) => w.source.kind === "device")
  const accounts = wires.filter((w) => w.source.kind === "account")
  const at = narrow
    ? column([...devices, ...accounts], 0.86, Math.min(0.7, 0.07 * wires.length))
    : new Map([...column(accounts, 0.86, Math.min(0.6, 0.1 * accounts.length)), ...column(devices, 1.42, Math.min(0.6, 0.12 * devices.length))])
  return wires.map((w) => at.get(w.source.key)!)
}

// ---------- Organigram's right side: Devices -> Accounts / Log web -> Log ----------

/** Key of the built-in Log web gateway, the same one topos-entities.ts names in a device's `routes`. */
export const LOG_WEB_KEY = "web:log"

export type SourceNode = Counted & {
  key: string
  kind: "web" | "account" | "device"
  label: string
  /** The shared Topos entry; absent for Log web, which is built in. */
  source?: ToposSource
  /** "gateway" for Log web; else the source's own status. */
  status: ToposSource["status"] | "gateway"
  /** Every thread it wrote to over the whole history (Log web: every thread a device wrote to through it). */
  threads: Set<number>
  /** What it sent each day, by thread. */
  byDay: Map<number, Array<{ to: number; count: number }>>
  total: number
  /** An account nothing connects to: drawn after a gap, below the ones in use, as Organigram does. */
  idle: boolean
}

export type DeviceLink = { from: string; to: string; kind: "web" | "account" }

export type SourceTopology = {
  /** Accounts column (Log web, accounts in use, then idle ones), then devices. */
  nodes: SourceNode[]
  byKey: Map<string, SourceNode>
  accounts: SourceNode[]
  devices: SourceNode[]
  /** Device -> Log web or account, from each device's `routes`. */
  deviceLinks: DeviceLink[]
  /** An account that hosts the models reaches the main chat. */
  hostLinks: Array<{ from: string; to: number }>
}

const nodeOf = (wire: SourceWire, kind: SourceNode["kind"]): SourceNode => ({
  key: wire.source.key,
  kind,
  label: wire.source.label,
  source: wire.source,
  status: wire.source.status,
  firstDay: wire.firstDay,
  counts: wire.counts,
  threads: wire.threads,
  byDay: wire.byDay,
  total: wire.total,
  idle: wire.source.kind === "account" && wire.source.status === "unconnected",
})

/** Devices -> Accounts / Log web, as Organigram draws them, with Log web carrying all the devices' own messages. */
export function buildSourceTopology(data: TimewireData, topos: ToposEntities): SourceTopology {
  const wires = buildSourceWires(data, topos)
  const devices = wires.filter((w) => w.source.kind === "device").map((w) => nodeOf(w, "device"))
  const accountNodes = wires.filter((w) => w.source.kind === "account").map((w) => nodeOf(w, "account"))
  const accountKeys = new Set(accountNodes.map((a) => a.key))

  const deviceLinks: DeviceLink[] = []
  for (const d of devices) {
    const routes = d.source?.routes ?? [{ to: LOG_WEB_KEY, kind: "web" as const }]
    const seen = new Set<string>()
    for (const r of routes) {
      if (seen.has(r.to) || (r.kind === "account" && !accountKeys.has(r.to))) continue
      seen.add(r.to)
      deviceLinks.push({ from: d.key, to: r.kind === "web" ? LOG_WEB_KEY : r.to, kind: r.kind })
    }
    // What a device itself sends reaches Log through Log web, whatever else it signs in to.
    if (d.total > 0 && !seen.has(LOG_WEB_KEY)) deviceLinks.push({ from: d.key, to: LOG_WEB_KEY, kind: "web" })
  }

  const webDevices = new Set(deviceLinks.filter((l) => l.to === LOG_WEB_KEY).map((l) => l.from))
  const web: SourceNode | null = webDevices.size
    ? {
        key: LOG_WEB_KEY,
        kind: "web",
        label: "Log web",
        status: "gateway",
        firstDay: 0,
        counts: new Array<number>(data.days.length).fill(0),
        threads: new Set(),
        byDay: new Map(),
        total: 0,
        idle: false,
      }
    : null
  if (web) {
    for (const d of devices) {
      if (!webDevices.has(d.key)) continue
      d.counts.forEach((n, i) => (web.counts[i] += n))
      web.total += d.total
      for (const t of d.threads) web.threads.add(t)
      for (const [day, list] of d.byDay) {
        const into = web.byDay.get(day) ?? []
        for (const { to, count } of list) {
          const same = into.find((x) => x.to === to)
          if (same) same.count += count
          else into.push({ to, count })
        }
        web.byDay.set(day, into)
      }
    }
    for (const list of web.byDay.values()) list.sort((a, b) => b.count - a.count || a.to - b.to)
  }

  const accounts = [...(web ? [web] : []), ...accountNodes.filter((a) => !a.idle), ...accountNodes.filter((a) => a.idle)]
  const nodes = [...accounts, ...devices]
  const hostLinks = accountNodes.filter((a) => a.status === "host").map((a) => ({ from: a.key, to: data.root }))
  return { nodes, byKey: new Map(nodes.map((n) => [n.key, n])), accounts, devices, deviceLinks, hostLinks }
}

/** Accounts stand nearer the cable than devices, as in Organigram. */
export const ACCOUNTS_X = 0.86
export const DEVICES_X = 1.46
/** Room left between the accounts in use and the idle ones, in slots. */
const IDLE_GAP = 0.8

/**
 * Cable coordinates [y, z] of each node, in `nodes` order. Accounts (with Log web on top and idle ones after a gap) in the
 * column next to the cable, devices beyond them. A narrow canvas has one column: devices above accounts.
 */
export function sourceTopologyPositions(nodes: readonly SourceNode[], narrow: boolean): Array<[number, number]> {
  const devices = nodes.filter((n) => n.kind === "device")
  const accounts = nodes.filter((n) => n.kind !== "device")
  const at = new Map<string, [number, number]>()
  /** Top to bottom, with a gap before the first idle account; `x` is the distance from the cable. */
  const column = (list: readonly SourceNode[], x: number, slot: number, maxReach: number) => {
    const offsets: number[] = []
    let pos = 0
    list.forEach((n, i) => {
      if (i > 0) pos += n.idle && !list[i - 1].idle ? 1 + IDLE_GAP : 1
      offsets.push(pos)
    })
    const span = pos
    const reach = Math.min(maxReach, (slot * span) / 2)
    list.forEach((n, i) => at.set(n.key, [span > 0 ? reach - (2 * reach * offsets[i]) / span : 0, -x]))
  }
  if (narrow) column([...devices, ...accounts], ACCOUNTS_X, 0.07, 0.7)
  else {
    column(accounts, ACCOUNTS_X, 0.1, 0.6)
    column(devices, DEVICES_X, 0.12, 0.6)
  }
  return nodes.map((n) => at.get(n.key)!)
}

/** What lights up when one node or one thread is in focus: the whole two-hop path through it. */
export type TopologyFocus = {
  nodes: Set<string>
  /** "from>to" for device links, and "from>#thread" for host links. */
  links: Set<string>
  /** Threads at the end of the path; null when every thread stays lit. */
  threads: Set<number> | null
  /** For each node in the accounts column, the messages to draw bright from it into threads, by day. */
  flows: Map<string, Map<number, Array<{ to: number; count: number }>>>
  /** The thread in focus, when the focus is a thread. */
  thread?: number
}

const onlyTo = (byDay: SourceNode["byDay"], keep: (to: number) => boolean) => {
  const out = new Map<number, Array<{ to: number; count: number }>>()
  for (const [day, list] of byDay) {
    const kept = list.filter((x) => keep(x.to))
    if (kept.length) out.set(day, kept)
  }
  return out
}

/** Device: it, Log web and its accounts, and the threads it wrote to. Account or Log web: its devices, it, its threads. Thread: everyone upstream of it. */
export function topologyFocus(topo: SourceTopology, focus: { node?: string | null; thread?: number | null }): TopologyFocus | null {
  const nodes = new Set<string>()
  const links = new Set<string>()
  const flows: TopologyFocus["flows"] = new Map()
  const node = focus.node ? topo.byKey.get(focus.node) : undefined
  if (node?.kind === "device") {
    nodes.add(node.key)
    for (const l of topo.deviceLinks) {
      if (l.from !== node.key) continue
      nodes.add(l.to)
      links.add(`${l.from}>${l.to}`)
    }
    // Its own messages reach their threads through Log web.
    if (nodes.has(LOG_WEB_KEY)) flows.set(LOG_WEB_KEY, node.byDay)
    return { nodes, links, threads: new Set(node.threads), flows }
  }
  if (node) {
    nodes.add(node.key)
    for (const l of topo.deviceLinks) {
      if (l.to !== node.key) continue
      nodes.add(l.from)
      links.add(`${l.from}>${l.to}`)
    }
    flows.set(node.key, node.byDay)
    const threads = new Set(node.threads)
    for (const h of topo.hostLinks) {
      if (h.from !== node.key) continue
      links.add(`${h.from}>#${h.to}`)
      threads.add(h.to)
    }
    return { nodes, links, threads, flows }
  }
  if (focus.thread != null) {
    const id = focus.thread
    for (const n of topo.nodes) {
      if (!n.threads.has(id)) continue
      nodes.add(n.key)
      if (n.kind !== "device") flows.set(n.key, onlyTo(n.byDay, (to) => to === id))
    }
    for (const l of topo.deviceLinks) {
      // A device that wrote to it is lit with the path its messages took: through Log web.
      if (nodes.has(l.from) && l.to === LOG_WEB_KEY) links.add(`${l.from}>${l.to}`)
    }
    for (const h of topo.hostLinks) {
      if (h.to !== id) continue
      nodes.add(h.from)
      links.add(`${h.from}>#${h.to}`)
    }
    return { nodes, links, threads: null, flows, thread: id }
  }
  return null
}

/** The status line under a node's name, in plain words. */
export function nodeRole(node: SourceNode, topo: SourceTopology): string {
  if (node.kind === "web") return "Gateway"
  if (node.kind === "device") {
    const via = topo.deviceLinks.filter((l) => l.from === node.key).map((l) => topo.byKey.get(l.to)?.label ?? l.to)
    return via.length ? `via ${via.join(", ")}` : "No route"
  }
  if (node.status === "host") return "Model host"
  if (node.status === "unconnected") return "Not connected"
  if (node.status === "past") return "No longer connected"
  return "MCP"
}
