// The demo's log: answers the view's /api requests and event streams from the deterministic fixture, in the page,
// with no server. Installed before the view's modules load (demo/main.ts). Fail-closed: unmocked /api/*, /media/*,
// and any cross-origin requests are deterministically blocked and never reach the network.
import * as F from "./fixture"
import {
  DEFAULT_SIDEBAR_ITEMS,
  interpretSidebarCommand,
  normalizeSidebarItems,
  parseSidebarConfig,
  type SidebarItem,
} from "../src/lib/sidebar-config"

type Json = Record<string, unknown> | unknown[]

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const text = (body: string, type = "text/plain") =>
  new Response(body, { headers: { "content-type": `${type}; charset=utf-8` } })
const blocked = (reason: string, path: string, status = 404) =>
  json({ error: reason, blocked: true, path }, status)

export type DemoRequestKind = "api" | "media" | "external" | "asset"

export function classifyDemoRequest(rawUrl: string | URL, origin: string): { kind: DemoRequestKind; url: URL } {
  const url = new URL(String(rawUrl), origin)
  if (url.protocol === "data:" || url.protocol === "blob:") return { kind: "asset", url }
  if (url.origin !== origin) return { kind: "external", url }
  if (/(^|\/)api(\/|$)/.test(url.pathname)) return { kind: "api", url }
  if (/(^|\/)media(\/|$)/.test(url.pathname)) return { kind: "media", url }
  return { kind: "asset", url }
}

// ---- The event streams ----
type Listener = (data: unknown) => void
const views = new Set<Listener>()
let open: number | null = null
const emit = (ev: unknown) => views.forEach((l) => l(ev))
let fontsIn: Promise<void> | undefined

export class DemoEventSource extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSED = 2
  readyState = 0
  readonly url: string
  readonly withCredentials = false
  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  private off?: () => void
  constructor(url: string | URL) {
    super()
    this.url = String(url)
    fontsIn ??=
      typeof document !== "undefined" && document.fonts
        ? document.fonts.load("15px 'Geist Variable'").then(() => undefined, () => undefined)
        : Promise.resolve()
    fontsIn.then(() => this.start())
  }
  private send = (data: unknown) => {
    if (this.readyState !== 1) return
    const e = new MessageEvent("message", { data: JSON.stringify(data) })
    this.onmessage?.(e)
    this.dispatchEvent(e)
  }
  private start() {
    if (this.readyState === 2) return
    const origin = typeof location !== "undefined" ? location.origin : "http://127.0.0.1"
    const { kind, url: u } = classifyDemoRequest(this.url, origin)
    if (kind !== "api") {
      this.readyState = 2
      const err = new Event("error")
      this.onerror?.(err)
      this.dispatchEvent(err)
      return
    }
    this.readyState = 1
    const e = new Event("open")
    this.onopen?.(e)
    this.dispatchEvent(e)
    if (u.pathname.endsWith("/api/events")) {
      this.send({ type: "artifact:list", artifacts: F.artifacts, rooms: F.rooms, open })
      this.send({ type: "reset", messages: state.messages, more: false, busy: state.busy, text: state.live, todos: F.todos, queue: [] })
      if (open !== null) sendThreadState(open, this.send)
      views.add(this.send)
      this.off = () => views.delete(this.send)
    } else if (u.pathname.endsWith("/api/mesh/stream")) {
      this.send({ type: "mesh:snapshot", ...F.meshSnapshot() })
    } else if (u.pathname.endsWith("/api/cel/stream")) {
      const blocks = (u.searchParams.get("block") ?? "").split(",").filter(Boolean)
      blocks.forEach((block) => {
        const info = F.sheet.blocks[block]
        if (!info) return this.send({ type: "gone", block })
        this.send({ type: "frame", block, cols: info.cols ?? 100, rows: info.rows ?? 30, vt: `\x1b[2J\x1b[H${F.screens[block] ?? ""}` })
        if (info.status) this.send({ type: "status", block, status: info.status })
      })
    } else {
      this.readyState = 2
      const err = new Event("error")
      this.onerror?.(err)
      this.dispatchEvent(err)
    }
  }
  close() {
    this.readyState = 2
    this.off?.()
  }
}

// ---- Deterministic demo state ----
const state = { messages: [...F.mainMessages], busy: false, live: "" }
const threads: Record<number, typeof F.mainMessages> = Object.fromEntries(Object.entries(F.threads).map(([k, v]) => [k, [...v]]))
let nextId = 20_000

function stream(reply: string, on: { live: (busy: boolean, text: string) => void; done: (text: string) => void }) {
  const words = reply.split(/(?<=\s)/)
  let i = 0
  on.live(true, "")
  setTimeout(function step() {
    i = Math.min(words.length, i + 3)
    on.live(true, words.slice(0, i).join(""))
    if (i < words.length) return void setTimeout(step, 40)
    setTimeout(() => {
      on.done(reply)
      on.live(false, "")
    }, 60)
  }, 120)
}

function sendMain(body: { text?: string; replyTo?: number }) {
  const bodyText = (body.text ?? "").trim()
  if (!bodyText) return
  const replyOf = body.replyTo !== undefined ? state.messages.find((m) => m.id === body.replyTo) : undefined
  const mine = {
    id: nextId++,
    role: "user" as const,
    text: bodyText,
    at: F.NOW + nextId,
    from: "Desktop",
    ...(replyOf && {
      replyTo: {
        id: replyOf.id,
        author: replyOf.role === "user" ? ("me" as const) : ("log" as const),
        excerpt: replyOf.text.split("\n")[0].slice(0, 120),
      },
    }),
  }
  state.messages.push(mine)
  emit({ type: "message", message: mine })
  stream(F.replies[0], {
    live: (busy, t) => {
      state.busy = busy
      state.live = t
      emit({ type: "live", busy, text: t })
    },
    done: (t) => {
      const m = { id: nextId++, role: "assistant" as const, text: t, at: F.NOW + nextId, cost: 0.004 }
      state.messages.push(m)
      emit({ type: "message", message: m })
    },
  })
}

function sendThread(id: number, body: { text?: string }) {
  const bodyText = (body.text ?? "").trim()
  if (!bodyText) return
  const list = (threads[id] ??= [])
  const mine = { id: nextId++, role: "user" as const, text: bodyText, at: F.NOW + nextId, from: "Desktop" }
  list.push(mine)
  emit({ type: "artifact:message", id, message: mine })
  stream(F.threadReply, {
    live: (busy, t) => emit({ type: "artifact:live", id, busy, text: t }),
    done: (t) => {
      const m = { id: nextId++, role: "assistant" as const, text: t, at: F.NOW + nextId, cost: 0.003 }
      list.push(m)
      emit({ type: "artifact:message", id, message: m })
    },
  })
}

// Deep links can open before the event stream connects. Replay the current thread to that subscriber.
function sendThreadState(id: number, send: Listener) {
  send({ type: "artifact:reset", id, messages: threads[id] ?? [], busy: false, text: "", queue: [] })
  const meta = F.metaOf(id)
  if (meta) send({ type: "artifact:meta", id, artifact: meta })
}

function openThread(id: number | null) {
  open = id
  if (id !== null) sendThreadState(id, emit)
}

// ---- Pure route table (fail-closed on any unmocked path) ----
const fileMeta = (path: string) => {
  const name = path.split("/").pop() ?? path
  if (F.dirs[path]) return { path, name, root: "~/.log-server/library", size: 0, mtime: F.NOW - 864e5, kind: "dir" }
  if (F.files[path] === undefined) return undefined
  return {
    path,
    name,
    root: path.startsWith("~/.log-server/library") || path.startsWith("~/Ref") ? "~/.log-server/library" : "memory",
    size: new Blob([F.files[path]]).size,
    mtime: F.NOW - 864e5,
    kind: "markdown",
    type: "text/markdown",
  }
}

const costItems = () => ({
  at: F.NOW,
  jobs: F.jobCosts,
  todos: F.todoCosts,
  artifacts: { ...F.threadCosts },
  rooms: { ...F.roomCosts },
  removed: {},
})

export async function routeDemoRequest(method: string, u: URL, body?: Json): Promise<Response> {
  const p = u.pathname.replace(/^.*?(\/api\/)/, "/api/")
  const q = u.searchParams
  const ok = () => json({ ok: true })
  const none = (status = 404) => blocked("not in the demo", p, status)
  let m: RegExpExecArray | null

  if (p === "/api/health") return json(F.health)
  if (p === "/api/sidebar" && method === "GET") {
    return json({ generation: 1, items: DEFAULT_SIDEBAR_ITEMS, isDefault: true, raw: "" })
  }
  if (p === "/api/sidebar/ai" && method === "POST") {
    const payload = (body ?? {}) as { prompt?: string; items?: unknown }
    const norm = payload.items !== undefined ? normalizeSidebarItems(payload.items) : undefined
    const cur: SidebarItem[] = norm?.items ?? parseSidebarConfig("")
    const res = interpretSidebarCommand(String(payload.prompt ?? ""), cur, {
      rooms: F.rooms.map((r) => ({ id: r.id, title: r.title, kind: "room" as const })),
      artifacts: F.artifacts.map((a) => ({ id: a.id, title: a.title, kind: "artifact" as const })),
    })
    return json({ ok: res.confidence !== "none", items: res.items, summary: res.summary || "Updated sidebar", changed: res.changed, source: "instant" })
  }
  if (p === "/api/config") return method === "GET" ? json(F.config) : none(403)
  if (p === "/api/visual/tokens.json") return json(F.visualTokens)
  if (p === "/api/visual/tokens.css") return text(F.visualTokens.css, "text/css")
  if (p === "/api/messages") return json({ messages: [], more: false })
  if (p === "/api/send" && method === "POST") return sendMain((body ?? {}) as { text?: string; replyTo?: number }), ok()
  if (["/api/stop", "/api/retry", "/api/steer", "/api/restart", "/api/use", "/api/upload", "/api/dispatch", "/api/compact"].includes(p)) {
    return method === "GET" ? none() : ok()
  }
  if ((m = /^\/api\/tool\/(.+)$/.exec(p))) {
    const call = F.toolCalls[decodeURIComponent(m[1])]
    return call ? json(call) : none()
  }
  if (p === "/api/trace") return none()
  if (p === "/api/context" || /^\/api\/artifacts\/\d+\/context$/.test(p)) return json(F.context)

  // Topos
  if (p === "/api/mesh/snapshot" && method === "GET") return json(F.meshSnapshot())
  if (p === "/api/explorer/timewire" && method === "GET" && !q.has("room")) return json(F.buildTimewire())
  if (p === "/api/explorer/weave/preview" && method === "GET") {
    const link = F.buildSheaf().edges.find((edge) => edge.id === q.get("id"))
    return link ? json({ text: link.preview }) : none()
  }
  if (p === "/api/explorer/topos") return json(F.buildTopos())
  if (p === "/api/explorer/weave") return json(F.buildWeave())
  if (p === "/api/explorer/weave/minutes") {
    return json(F.buildWeaveMinutes(Number(q.get("since") ?? F.NOW - 86_400_000), Number(q.get("until") ?? F.NOW)))
  }
  if (p === "/api/explorer/sheaf") {
    const since = q.has("since") ? Number(q.get("since")) : undefined
    const until = q.has("until") ? Number(q.get("until")) : undefined
    const buckets = q.has("buckets") ? Number(q.get("buckets")) : 72
    return json(F.buildSheaf(since, until, buckets))
  }
  if (p === "/api/explorer/window") {
    const since = q.has("since") ? Number(q.get("since")) : undefined
    const until = q.has("until") ? Number(q.get("until")) : undefined
    const buckets = q.has("buckets") ? Number(q.get("buckets")) : 72
    return json(F.buildWindow(since, until, buckets))
  }
  if (p === "/api/explorer/threads" || p === "/api/explorer/atlas") {
    const days = Number(q.get("days")) || 7
    const s = F.buildSheaf()
    const threads = s.nodes.map(({ id, title, home, room, turns, usd, lastAt }) => ({
      id, title, home: id === 1 ? null : home ?? 1, room: id === 1 || room, usd, lastAt,
      said: turns.filter(t => t.side === "in").length, turns: turns.filter(t => t.side === "out").length,
      todos: [], asks: 0, keys: 0, jobs: { n: 0, usd: 0 }, spark: [], knows: [],
    }))
    return json({ days, since: s.now - days * 86400000, now: s.now, threads, topics: 0, knowledge: [],
      edges: s.edges.map(({ from, to }) => ({ from, to, n: 1 })) })
  }
  if (p === "/api/explorer") {
    const s = F.buildSheaf()
    return json({ since: s.since, now: s.now, bounds: s.bounds, nodes: s.nodes, edges: s.edges, workers: s.workers })
  }

  // Named usage queries
  if (["/api/q/cost-today", "/api/q/cost-span", "/api/q/lifetime"].includes(p)) return json({ value: F.overview.summary.totalUsd, rows: [] })

  // Artifacts and rooms
  if (p === "/api/artifacts/open" && method === "POST") return openThread(((body ?? {}) as { id?: number | null }).id ?? null), ok()
  if (p === "/api/artifacts" && method === "POST") return none(403)
  if ((m = /^\/api\/artifacts\/(\d+)\/(send|retry|stop|steer)$/.exec(p))) {
    if (m[2] === "send") sendThread(Number(m[1]), (body ?? {}) as { text?: string })
    return ok()
  }
  if ((m = /^\/api\/artifacts\/(\d+)\/recent$/.exec(p))) {
    const list = threads[Number(m[1])] ?? []
    return json(
      list
        .slice(-Number(q.get("n") ?? 2))
        .map((x) => ({ who: x.role === "user" ? "User" : x.role === "third" ? (x.by ?? "log") : "log", text: x.text, at: x.at })),
    )
  }
  if ((m = /^\/api\/artifacts\/(\d+)\/frame$/.exec(p))) {
    const id = Number(m[1])
    const v = Number(q.get("version") ?? F.artifacts.find((a) => a.id === id)?.version ?? 1)
    const f = F.frameOf(id, v)
    return f === null ? new Response(null, { status: 204 }) : text(f, "text/html")
  }
  if ((m = /^\/api\/artifacts\/(\d+)$/.exec(p))) {
    const id = Number(m[1])
    if (method !== "GET") return none(403)
    const vs = F.sources[id]
    const meta = F.metaOf(id)
    if (!vs || !meta) return none()
    const n = Number(q.get("version") ?? Math.max(...Object.keys(vs).map(Number)))
    return vs[n] ? json({ ...meta, n, ...vs[n], message: vs[n].title }) : none()
  }
  if ((m = /^\/api\/artifacts\/(\d+)\/(versions|messages)$/.exec(p)) && method === "GET") {
    const id = Number(m[1])
    const meta = F.metaOf(id)
    if (!meta) return none()
    if (m[2] === "versions") return json(meta.versions)
    const before = Number(q.get("before"))
    return json({ messages: (threads[id] ?? []).filter((msg) => !before || msg.id < before), more: false, pendingMail: [] })
  }
  if (p === "/api/rooms") return none(403)

  // Todos
  if (p === "/api/todos") return json({ live: F.todoLive })
  // The real offline projection handles boundary reads. No fake success on boundary actions.
  if (p === "/api/todos/boundary" || p.startsWith("/api/todos/boundary/")) return none()
  if ((m = /^\/api\/todos\/([^/]+)$/.exec(p))) {
    const id = decodeURIComponent(m[1])
    if (!F.todos.some((t) => t.id === id)) return none()
    return method === "GET" ? json(F.todoDetail(id)) : ok()
  }
  if (p === "/api/needs") {
    const gates = F.todos.filter((t) => t.gate && t.status !== "done")
    return json({ needs: gates.length, gates: gates.map(({ id, text: t, gate, choices }) => ({ id, text: t, gate, choices })), count: gates.length, overdue: 0, cap: 5, closedPerDay: 3 })
  }

  // Costs
  if (p === "/api/usage/congestion" && method === "GET") return json(F.congestion)
  if (p === "/api/usage/overview" && method === "GET") return json(F.overview)
  if (p === "/api/cost/items") {
    if (q.get("explain")) {
      const id = q.get("id") ?? ""
      const parts = F.jobs
        .filter((j) => j.todo === id)
        .map((j) => ({ kind: "job", id: j.id, cel: j.addr, name: j.name, usd: F.jobCosts[j.id] ?? 0 }))
      return json({ parts })
    }
    return json(costItems())
  }
  if (p === "/api/cost/daily") return json(F.costDaily(q.get("by")))
  if (p === "/api/cost/acks") return json({})
  if (p === "/api/cost/ack") return ok()

  // Workers
  if (p === "/api/sheet") return json(F.sheet)
  if (p === "/api/jobs") return json({ jobs: F.jobs })
  if ((m = /^\/api\/cel\/([^/]+)\/read$/.exec(p))) {
    const s = F.screens[m[1]]
    if (s === undefined) return none()
    // eslint-disable-next-line no-control-regex
    const plain = s.replace(/\x1b\[[0-9;]*m/g, "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)
    return json({ html: plain.split("\r\n").map((l) => `<div>${l || "&nbsp;"}</div>`).join("") })
  }
  if (p.startsWith("/api/cel/")) return ok()

  // Memory, Library, files
  if (p === "/api/memory") return json(F.memory)
  if (p === "/api/memory/summary") return json({ at: F.NOW - 5 * 36e5, markdown: F.files["memory/summary.md"] })
  if (p.startsWith("/api/memory/")) return ok()
  if (p === "/api/dir") {
    const path = q.get("path") ?? ""
    const names = F.dirs[path]
    if (!names) return none()
    return json({
      ...fileMeta(path),
      entries: names.map((n) => ({
        name: n.replace(/\/$/, ""),
        dir: n.endsWith("/"),
        mtime: F.NOW - 864e5,
        size: n.endsWith("/") ? 0 : new Blob([F.files[`${path}/${n}`] ?? ""]).size,
      })),
    })
  }
  if (p === "/api/file") {
    const path = q.get("path") ?? ""
    if (q.has("meta")) return fileMeta(path) ? json(fileMeta(path)!) : none()
    return F.files[path] !== undefined ? text(F.files[path], "text/markdown") : none()
  }
  if (p === "/api/reading") return method === "GET" ? json({}) : ok()
  if (p === "/api/mentions") return json([])
  if (p.startsWith("/api/push/")) return none()

  return none()
}

export async function handleDemoFetch(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  origin: string,
  passthrough: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): Promise<Response> {
  const req = input instanceof Request ? input : undefined
  const rawUrl = req ? req.url : String(input)
  const { kind, url } = classifyDemoRequest(rawUrl, origin)

  if (kind === "external") return blocked("external requests are blocked in demo mode", url.href, 403)
  if (kind === "media") return blocked("media requests are blocked in demo mode", url.pathname, 404)
  if (kind === "asset") return passthrough(input, init)

  const method = (init?.method ?? req?.method ?? "GET").toUpperCase()
  let body: Json | undefined
  const raw = init?.body
  if (typeof raw === "string") {
    try {
      body = JSON.parse(raw)
    } catch {
      body = undefined
    }
  }
  return routeDemoRequest(method, url, body)
}

export function installDemoShim() {
  if (typeof window === "undefined") return
  const realFetch = window.fetch.bind(window)

  window.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
    handleDemoFetch(input, init, location.origin, realFetch)

  window.EventSource = DemoEventSource as unknown as typeof EventSource

  if (navigator.sendBeacon) navigator.sendBeacon = () => true

  const XHROpen = XMLHttpRequest.prototype.open
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    const { kind } = classifyDemoRequest(url, location.origin)
    if (kind !== "asset") {
      ;(this as XMLHttpRequest & { demoBlocked?: boolean }).demoBlocked = true
      return XHROpen.call(this, method, "data:text/plain,blocked", true)
    }
    return (XHROpen as (...a: unknown[]) => void).call(this, method, url, ...rest)
  } as typeof XMLHttpRequest.prototype.open

  const XHRSend = XMLHttpRequest.prototype.send
  XMLHttpRequest.prototype.send = function (
    this: XMLHttpRequest & { demoBlocked?: boolean },
    b?: Document | XMLHttpRequestBodyInit | null,
  ) {
    if (this.demoBlocked) return void setTimeout(() => this.dispatchEvent(new ProgressEvent("error")), 10)
    return XHRSend.call(this, b)
  }

  if ("serviceWorker" in navigator) {
    try {
      Object.defineProperty(navigator.serviceWorker, "register", {
        value: () => Promise.reject(new Error("no service worker in the demo")),
      })
    } catch {
      // read-only in this browser
    }
  }

  if (window.top !== window) {
    let touched = false
    const on = () => void (touched = true)
    addEventListener("pointerdown", on, { capture: true })
    addEventListener("keydown", on, { capture: true })
    const focus = HTMLElement.prototype.focus
    HTMLElement.prototype.focus = function (this: HTMLElement, o?: FocusOptions) {
      if (touched) focus.call(this, o)
    }
  }
}

installDemoShim()
