// Deterministic, zero-private-data fixture for the static demo build and local UI preview loop.
// Every timestamp is pinned relative to NOW so snapshots, layouts, and tests stay reproducible.
import type { ToposEntities } from "@/components/explorer/topos-types"
import type { WeaveCells, WeaveData, WeaveMinutes } from "@/components/explorer/weave-types"
import { BUILTIN_SCHEMES, DEFAULT_VISUAL_IDENTITY, renderVisualCss } from "@/lib/visual-tokens"

export const NOW = 1_760_000_000_000 // 2025-10-09T08:53:20.000Z

export type DemoMessage = {
  id: number
  role: "user" | "assistant" | "third"
  text: string
  at: number
  from?: string
  by?: string
  cost?: number
  replyTo?: { id: number; author: "me" | "log"; excerpt: string }
}

export type DemoArtifact = {
  id: number
  title: string
  type: "markdown" | "react" | "html" | "svg" | "code"
  version: number
  home: number | null
  room?: boolean
  updatedAt: number
  path?: string
  summary?: string
}

export type DemoRoom = {
  id: number
  title: string
  home: number | null
  updatedAt: number
}

export type DemoTodo = {
  id: string
  text: string
  status: "pending" | "active" | "done"
  owner: number | "main"
  who: "log" | "max"
  next?: string
  gate?: string
  choices?: string[]
  detail?: string
  created: number
  touched: number
}

export const rooms: DemoRoom[] = [
  { id: 1, title: "Main chat", home: null, updatedAt: NOW },
  { id: 100, title: "Workspace", home: 1, updatedAt: NOW - 15 * 60_000 },
  { id: 101, title: "Research", home: 1, updatedAt: NOW - 45 * 60_000 },
]

export const artifacts: DemoArtifact[] = [
  {
    id: 201,
    title: "Architecture Notes",
    type: "markdown",
    version: 2,
    home: 100,
    updatedAt: NOW - 12 * 60_000,
    path: "~/Artifacts/Workspace/Architecture Notes.md",
    summary: "Local edit-loop architecture and verification contracts.",
  },
  {
    id: 202,
    title: "UI Surface Guide",
    type: "markdown",
    version: 1,
    home: 100,
    updatedAt: NOW - 28 * 60_000,
    path: "~/Artifacts/Workspace/UI Surface Guide.md",
    summary: "Responsive checks and browser paint budgets.",
  },
  {
    id: 203,
    title: "Experiment Log",
    type: "markdown",
    version: 1,
    home: 101,
    updatedAt: NOW - 52 * 60_000,
    path: "~/Artifacts/Research/Experiment Log.md",
    summary: "Baseline vs improved edit-loop measurements.",
  },
]

export const sources: Record<number, Record<number, { title: string; type: string; source: string; at: number }>> = {
  201: {
    1: {
      title: "Architecture Notes",
      type: "markdown",
      source: "# Architecture Notes\n\nInitial draft of the isolated preview loop.",
      at: NOW - 60 * 60_000,
    },
    2: {
      title: "Architecture Notes",
      type: "markdown",
      source: "# Architecture Notes\n\n- Per-worktree loopback port (`127.0.0.1`)\n- Fail-closed demo shim\n- Measured browser paint under 500ms",
      at: NOW - 12 * 60_000,
    },
  },
  202: {
    1: {
      title: "UI Surface Guide",
      type: "markdown",
      source: "# UI Surface Guide\n\nKeep desktop (`1440px`) and mobile (`390px`) layouts free of horizontal overflow.",
      at: NOW - 28 * 60_000,
    },
  },
  203: {
    1: {
      title: "Experiment Log",
      type: "markdown",
      source: "# Experiment Log\n\nDeterministic fixtures allow instant UI inspection without live credentials.",
      at: NOW - 52 * 60_000,
    },
  },
}

export const metaOf = (id: number) => {
  const item = artifacts.find((a) => a.id === id)
  if (!item) return null
  const versions = Object.entries(sources[id]).map(([n, v]) => ({ n: Number(n), at: v.at }))
  return { ...item, versions }
}

export const frameOf = (id: number, version: number): string | null => {
  const rec = sources[id]?.[version]
  if (!rec) return null
  const escaped = rec.source.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)
  return `<!doctype html><html><body style="font-family:system-ui;padding:16px"><pre>${escaped}</pre></body></html>`
}

export const mainMessages: DemoMessage[] = [
  {
    id: 10_001,
    role: "user",
    text: "Show the deterministic demo preview and verify the local UI loop.",
    at: NOW - 18 * 60_000,
    from: "Desktop",
  },
  {
    id: 10_002,
    role: "assistant",
    text: "Demo mode is running locally with a deterministic fixture and fail-closed API/media guards. Open Topos (`#topos/organigram` or `#topos/timeline`) or a Log file to inspect.",
    at: NOW - 17 * 60_000,
    cost: 0.004,
  },
]

export const threads: Record<number, DemoMessage[]> = {
  201: [
    { id: 11_001, role: "user", text: "Summarize the preview loop constraints.", at: NOW - 14 * 60_000, from: "Desktop" },
    { id: 11_002, role: "assistant", text: "Loopback-only (`127.0.0.1`), deterministic per-worktree port, zero external calls.", at: NOW - 13 * 60_000, cost: 0.002 },
  ],
  202: [
    { id: 11_003, role: "assistant", text: "Checked desktop and mobile viewports with zero overflow.", at: NOW - 27 * 60_000, cost: 0.002 },
  ],
  203: [
    { id: 11_004, role: "assistant", text: "Recorded baseline and improved preview paint timings.", at: NOW - 51 * 60_000, cost: 0.002 },
  ],
}

export const replies = [
  "This is the deterministic demo view: requests stay local and unmocked API/media paths are blocked fail-closed.",
]

export const threadReply = "Demo thread reply: edits are read-only in static demo mode."

export const todos: DemoTodo[] = [
  {
    id: "preview-loop",
    text: "Keep local UI preview and browser paint under 500ms",
    status: "active",
    owner: 202,
    who: "log",
    next: "Run per-worktree loopback preview and record FCP/paint metrics.",
    created: NOW - 3 * 3600_000,
    touched: NOW - 10 * 60_000,
  },
  {
    id: "demo-fixture",
    text: "Keep static demo fixture deterministic and fail-closed",
    status: "done",
    owner: 201,
    who: "log",
    created: NOW - 6 * 3600_000,
    touched: NOW - 20 * 60_000,
  },
]

export const todoLive: Record<string, { live: boolean; at: number; outcome: string; state: string }> = {
  "preview-loop": { live: false, at: NOW - 10 * 60_000, outcome: "DONE", state: "idle" },
}

export const todoDetail = (id: string) => {
  const item = todos.find((t) => t.id === id)
  return item ? { todo: item, jobs: jobs.filter((j) => j.todo === id), commits: [] } : { error: "not found" }
}

export const jobs = [
  {
    id: "demo-job-1",
    name: "Verify demo build and browser paint",
    todo: "preview-loop",
    thread: 202,
    addr: "1.0",
    status: "done",
    outcome: "DONE",
    start: NOW - 25 * 60_000,
    end: NOW - 24 * 60_000,
    cost: 0.01,
  },
]

export const sheet: {
  blocks: Record<string, { cols?: number; rows?: number; status?: string; name?: string }>
  order: string[]
} = {
  blocks: {
    "1.0": { cols: 100, rows: 24, status: "done", name: "preview-check" },
  },
  order: ["1.0"],
}

export const screens: Record<string, string> = {
  "1.0": "demo preview: 0 errors, FCP < 250ms, all unmocked endpoints blocked\r\n",
}

export const jobCosts: Record<string, number> = { "demo-job-1": 0.01 }
export const todoCosts: Record<string, number> = { "preview-loop": 0.01 }
export const threadCosts: Record<string, number> = { "201": 0.002, "202": 0.004, "203": 0.002 }
export const roomCosts: Record<string, number> = { "100": 0.006, "101": 0.002 }

export const costDaily = (byHour: boolean) => ({
  at: NOW,
  buckets: byHour
    ? [
        { key: "08:00", total: 0.01, claudeCode: 0, causes: { chat: 0.01 }, threads: { "202": 0.01 } },
      ]
    : [
        { key: "2025-10-09", total: 0.01, claudeCode: 0, causes: { chat: 0.01 }, threads: { "202": 0.01 } },
      ],
  total: 0.01,
})

export const toolCalls: Record<string, unknown> = {}

export const context = {
  model: "demo-model",
  tokens: 1200,
  limit: 128_000,
  sections: [
    { name: "system", tokens: 600 },
    { name: "messages", tokens: 600 },
  ],
}

export const memory = {
  topics: [
    { topic: "demo/overview", title: "Demo Overview", updatedAt: NOW - 3600_000, pinned: false },
  ],
}

export const dirs: Record<string, string[]> = {
  "~/.log-server/library": ["guide.md"],
  memory: ["summary.md"],
}

export const files: Record<string, string> = {
  "~/.log-server/library/guide.md": "# Library Guide\n\nDeterministic demo fixture content.",
  "memory/summary.md": "# Memory Summary\n\nDemo mode uses local deterministic fixtures with fail-closed boundaries.",
}

export const health = {
  ok: true,
  session: "ok",
  lastError: null,
  uptime: 120,
  startedAt: NOW - 120_000,
  release: { id: "demo-fixture", sha: "0000000", clientBuild: "demo" },
}

export const visualTokens = (() => {
  const identity = DEFAULT_VISUAL_IDENTITY
  const schemes = [...BUILTIN_SCHEMES]
  const css = renderVisualCss(identity, { scope: "root", schemes })
  const surfaceCss = renderVisualCss(identity, { scope: "surface" })
  const hostCss = renderVisualCss(identity, { scope: "host", schemes })
  return {
    generation: 1,
    identity,
    schemes,
    activeSchemeId: identity.preset,
    css,
    surfaceCss,
    hostCss,
  }
})()

export const config = {
  generations: [{ n: 1, at: NOW - 3600_000, why: "demo default" }],
  current: {
    visual: { preset: DEFAULT_VISUAL_IDENTITY.preset },
  },
  settings: [],
  sync: {
    desired: {},
    applied: {},
    inSync: true,
    pendingRestart: [],
    file: { path: "demo-config.json", status: "in-sync" },
  },
}

const HOUR = 3600_000
const DAY = 24 * HOUR

export const buildSheaf = (sinceParam?: number, untilParam?: number, bucketCount = 72) => {
  const until = Number.isFinite(untilParam) ? Number(untilParam) : NOW
  const since = Number.isFinite(sinceParam) ? Number(sinceParam) : until - DAY
  const span = Math.max(60_000, until - since)
  const bins = Math.max(1, Math.min(240, Math.round(bucketCount || 72)))
  const step = span / bins
  const histogram = Array.from({ length: bins }, (_, i) => {
    const start = Math.round(since + i * step)
    const end = Math.round(since + (i + 1) * step)
    const wave = (i % 7 === 0 ? 3 : i % 3 === 0 ? 1 : 0)
    return { start, end, turns: wave, edges: i % 9 === 0 ? 1 : 0, workers: i % 12 === 0 ? 1 : 0, total: wave + (i % 9 === 0 ? 1 : 0) }
  })
  const nodes = [
    {
      id: 1,
      title: "Main",
      home: null,
      room: false,
      state: "idle",
      turns: [{ at: until - 20 * 60_000, side: "in", w: 2 }, { at: until - 19 * 60_000, side: "out", w: 3 }],
      turnCount: 2,
      usd: 0.004,
      lastAt: until - 19 * 60_000,
      openTodos: 1,
      gates: 0,
      queuedMail: 0,
      runningWorkers: 0,
      waits: 0,
    },
    {
      id: 100,
      title: "Workspace",
      home: null,
      room: true,
      state: "idle",
      turns: [{ at: until - 30 * 60_000, side: "out", w: 2 }],
      turnCount: 1,
      usd: 0.006,
      lastAt: until - 30 * 60_000,
      openTodos: 1,
      gates: 0,
      queuedMail: 0,
      runningWorkers: 0,
      waits: 0,
    },
    {
      id: 201,
      title: "Architecture Notes",
      home: 100,
      room: false,
      type: "markdown",
      state: "idle",
      turns: [{ at: until - 14 * 60_000, side: "in", w: 1 }, { at: until - 13 * 60_000, side: "out", w: 2 }],
      turnCount: 2,
      usd: 0.002,
      lastAt: until - 13 * 60_000,
      openTodos: 0,
      gates: 0,
      queuedMail: 0,
      runningWorkers: 0,
      waits: 0,
    },
    {
      id: 202,
      title: "UI Surface Guide",
      home: 100,
      room: false,
      type: "markdown",
      state: "idle",
      turns: [{ at: until - 28 * 60_000, side: "out", w: 2 }],
      turnCount: 1,
      usd: 0.004,
      lastAt: until - 28 * 60_000,
      openTodos: 1,
      gates: 0,
      queuedMail: 0,
      runningWorkers: 0,
      waits: 0,
    },
  ]
  const edges = [
    {
      id: "demo-edge-1",
      from: 1,
      to: 202,
      at: until - 26 * 60_000,
      kind: "ask",
      truth: "incorporated",
      applied: "demo:verified",
      preview: "Verify desktop and mobile preview paint budgets",
    },
    {
      id: "demo-edge-2",
      from: 202,
      to: 201,
      at: until - 15 * 60_000,
      kind: "report",
      truth: "read",
      preview: "Recorded FCP and appPaint metrics",
    },
  ].filter((e) => e.at >= since && e.at <= until)
  const sheafWorkers = [
    {
      id: "demo-job-1",
      thread: 202,
      name: "Verify demo build and browser paint",
      cel: "1.0",
      status: "done",
      started: until - 25 * 60_000,
      ended: until - 24 * 60_000,
      cost: 0.01,
    },
  ].filter((w) => w.started >= since && w.started <= until)
  return {
    since,
    now: until,
    days: Number((span / DAY).toFixed(3)),
    bounds: { minAt: NOW - 7 * DAY, maxAt: NOW },
    lod: span <= 6 * HOUR ? "fine" : span <= 7 * DAY ? "medium" : "coarse",
    histogram,
    root: 1,
    scope: { kind: "global" as const },
    truncation: {
      edgesCut: false,
      edgeLimit: 400,
      oldestEdgeAt: edges.length ? edges[0].at : null,
      workersCut: false,
      workerLimit: 200,
      oldestWorkerAt: sheafWorkers.length ? sheafWorkers[0].started : null,
      overlapsCut: false,
      overlapLimit: 200,
    },
    nodes,
    workers: sheafWorkers,
    edges,
    boundaryStubs: [],
    clients: [
      {
        id: "demo-web",
        label: "Log Web",
        kind: "web" as const,
        status: "connected" as const,
        readOnly: false,
        threads: [1, 201, 202],
        send: [1, 201, 202],
        evidence: [{ thread: 1, count: 2, lastAt: until - 18 * 60_000, preview: "Demo preview session" }],
        lastAt: until - 18 * 60_000,
        eventCount: 2,
      },
    ],
    overlaps: [],
    counts: {
      states: { running: 0, gated: 0, blocked: 0, idle: nodes.length, muted: 0 },
      truths: {
        incorporated: edges.filter((e) => e.truth === "incorporated").length,
        read: edges.filter((e) => e.truth === "read").length,
        submitted: 0,
        queued: 0,
        unknown: 0,
      },
      activeWorkers: 0,
      clients: 1,
    },
  }
}

export const buildWindow = (sinceParam?: number, untilParam?: number, bucketCount = 72) => {
  const s = buildSheaf(sinceParam, untilParam, bucketCount)
  return {
    bounds: s.bounds,
    window: {
      since: s.since,
      until: s.now,
      spanMs: s.now - s.since,
      bucketMs: Math.round((s.now - s.since) / Math.max(1, s.histogram.length)),
      lod: s.lod,
    },
    histogram: s.histogram,
  }
}

/** A week of messages for each demo thread, ending with the ones buildSheaf shows. */
const weaveMessages = () =>
  buildSheaf().nodes.map((node, n) => {
    const said = node.turns.map((t) => ({ at: t.at, out: t.side === "out" }))
    const oldest = Math.min(...said.map((m) => m.at))
    const past = Array.from({ length: 7 * 24 }, (_, h) => h).flatMap((h) => {
      const burst = (h * 7 + n * 5) % 11 < 3 && h % 24 > 5 ? 1 + ((h * 3 + n) % 4) : 0
      return Array.from({ length: burst }, (_, i) => ({
        at: NOW - 7 * DAY + h * HOUR + ((i * 13 + h * 7 + n * 3) % 60) * 60_000,
        out: i % 2 === 1,
      }))
    })
    return { node, messages: [...past.filter((m) => m.at < oldest), ...said].sort((a, b) => a.at - b.at) }
  })

const weaveCells = (messages: { at: number; out: boolean }[], slotMs: number): WeaveCells => {
  const cells: WeaveCells = []
  for (const m of messages) {
    const slot = Math.floor(m.at / slotMs)
    if (cells[cells.length - 3] !== slot) cells.push(slot, 0, 0)
    cells[cells.length - (m.out ? 1 : 2)]++
  }
  return cells
}

export const buildWeave = (): WeaveData => {
  const s = buildSheaf()
  const all = weaveMessages()
  return {
    now: NOW,
    root: 1,
    bounds: { minAt: Math.min(...all.flatMap((t) => t.messages.map((m) => m.at))), maxAt: NOW },
    threads: all.map(({ node, messages }) => ({
      id: node.id,
      title: node.title,
      home: node.home,
      room: node.room,
      state: "idle" as const,
      openTodos: node.openTodos,
      gates: node.gates,
      hours: weaveCells(messages, HOUR),
    })),
    links: s.edges.map((e) => ({
      id: e.id, at: e.at, from: e.from, to: e.to, kind: e.kind, truth: e.truth as "read" | "incorporated", preview: e.preview,
    })),
    workers: s.workers.map(({ id, thread, name, cel, status, started, ended }) => ({ id, thread, name, cel, status, started, ended })),
  }
}

export const buildWeaveMinutes = (since: number, until: number): WeaveMinutes => ({
  since,
  until,
  threads: Object.fromEntries(
    weaveMessages().map(({ node, messages }) => [
      String(node.id),
      weaveCells(messages.filter((m) => m.at >= since && m.at < until), 60_000),
    ]),
  ),
})

/** The one list Organigram, Timeweave and Timewire share. The demo has no devices or accounts of its own. */
export const buildTopos = (): ToposEntities => {
  const { threads, root, now } = buildWeave()
  return {
    at: now,
    root,
    sources: [],
    organs: [],
    threads: threads.map(({ id, title, home, room, hours }) => ({
      id, title, home, room, total: hours.reduce((n, v, i) => (i % 3 ? n + v : n), 0),
    })),
  }
}
