import { describe, expect, test } from "bun:test"
import {
  auditBoundaryInvariants,
  buildMeshGraph,
  formatScope,
  formatTruthSummary,
  isBundleSettled,
  layoutThoughtCards,
  LOG_ENCLOSURE_ID,
  LOG_WEB_ID,
  type MeshSnapshot,
  type ThoughtCardInput,
} from "./mesh-layout"
import type { SheafData } from "./sheaf-layout"

describe("mesh-layout", () => {
  test("canonicalizes organ names (Log never Core, Library, Mesh inferred from grants)", () => {
    const snap: MeshSnapshot = {
      at: 1_700_000_000_000,
      lastEntryId: 100,
      organs: { log: 10, ui: 20, ref: 30, workers: 40 },
      organNames: { "10": "Core", "30": "Library" },
      clients: [
        { id: "client-a", threads: [1, 90], send: [90], readOnly: false },
        { id: "client-b", threads: [1, 10, 90], send: [90], readOnly: false },
      ],
      events: [],
    }
    const g = buildMeshGraph(snap, { todos: 50 })
    expect(g.meshNodeId).toBe("90")
    expect(g.byId.get("10")?.label).toBe("Log")
    expect(g.byId.get("30")?.label).toBe("Library")
    expect(g.byId.get("90")?.label).toBe("Mesh")
    expect(g.byId.get("90")?.zone).toBe("hub")
    expect(g.byId.get("50")?.label).toBe("Todos")
    expect(g.nodes.some((n) => /duet/i.test(n.label) || /duet/i.test(n.role))).toBe(false)
  })

  test("binds configured accounts strictly against live clients and never fakes unconnected accounts active", () => {
    const snap: MeshSnapshot = {
      at: 1_700_000_000_000,
      lastEntryId: 200,
      organs: { log: 10, mesh: 90, ui: 20 },
      clients: [
        { id: "client-gpt", threads: [1, 90], send: [90], readOnly: false },
        { id: "client-extra", threads: [1, 2, 3, 4, 5], send: [], readOnly: true },
      ],
      accounts: [
        { id: "acct-gpt-work", label: "GPT Work", clientId: "client-gpt", target: "mesh", kind: "mcp" },
        { id: "acct-claude-work", label: "Claude Work", clientId: "client-claude-missing", target: "mesh", kind: "mcp" },
        { id: "acct-host", label: "Model Host", kind: "host", target: "1" },
        { id: "acct-personal", label: "Personal Account", kind: "unconnected" },
      ],
      devices: [
        { id: "dev-host", label: "Host", links: [{ to: "client-gpt", kind: "device" }, { to: "acct-host", kind: "device" }] },
        {
          id: "dev-phone",
          label: "Phone",
          role: "iPhone reaching Mesh and Log via PWA",
          links: [{ to: "mesh", kind: "pwa" }],
        },
      ],
      events: [],
    }

    const g = buildMeshGraph(snap)
    const liveGpt = g.byId.get("client-gpt")
    expect(liveGpt?.status).toBe("active")
    expect(liveGpt?.scopeRead).toBe("read #1, #90")
    expect(liveGpt?.scopeSend).toBe("send #90")

    // Missing live grant stays strictly unconnected.
    const missingClaude = g.byId.get("acct-claude-work")
    expect(missingClaude?.status).toBe("unconnected")
    expect(missingClaude?.zone).toBe("unconnected")

    const personal = g.byId.get("acct-personal")
    expect(personal?.status).toBe("unconnected")

    // Unclaimed live client is appended cleanly with read-only status.
    const extra = g.byId.get("client-extra")
    expect(extra?.status).toBe("readonly")
    expect(extra?.scopeRead).toBe("read 5 threads")
    expect(extra?.scopeSend).toBe("read-only")

    // Device links carry declared=true; legacy configured "mesh" phone PWA link normalizes to Log web UI -> Log enclosure.
    const devLinks = g.links.filter((l) => l.from.startsWith("dev-"))
    expect(devLinks.length).toBeGreaterThanOrEqual(3)
    expect(devLinks.every((l) => l.declared === true)).toBe(true)
    expect(
      g.links.some((l) => l.from === "dev-phone" && l.to === LOG_WEB_ID && l.kind === "direct" && l.flowKind === "direct" && l.declared === true),
    ).toBe(true)
    expect(g.links.some((l) => l.from === "dev-phone" && (l.to === "90" || l.to === "1"))).toBe(false)
    expect(g.byId.get("dev-phone")?.role).not.toMatch(/mesh|pwa/i)
    // Log web reaches the whole Log enclosure portal, never the Mesh design organ or Main-only gateway.
    expect(g.byId.get(LOG_WEB_ID)?.zone).toBe("web")
    expect(g.byId.get(LOG_ENCLOSURE_ID)?.zone).toBe("enclosure")
    expect(
      g.links.some((l) => l.from === LOG_WEB_ID && l.to === LOG_ENCLOSURE_ID && l.kind === "direct" && l.declared === true),
    ).toBe(true)
    expect(g.links.some((l) => l.from === LOG_WEB_ID && (l.to === "90" || l.to === "1"))).toBe(false)
    expect(g.hasUnconnectedAccounts).toBe(true)
    expect(g.accountsSplitY).not.toBeNull()
  })

  test("routes default devices through Log web UI to whole Log enclosure, preserves declared vs observed, and handles all-threads MCP grants", () => {
    const snap: MeshSnapshot = {
      at: 1_700_000_000_000,
      lastEntryId: 250,
      organs: { log: 10, mesh: 90, ui: 20 },
      clients: [
        { id: "loggpt", threads: [], send: [], readOnly: false, tier: "principal-admin", allThreads: true, allSend: true },
        { id: "scoped-ro", threads: [1, 90], send: [], readOnly: true },
      ],
      events: [],
    }
    const sheafWithWeb: SheafData = {
      since: 0,
      now: 1_700_000_000_000,
      days: 7,
      root: 1,
      nodes: [
        { id: 1, title: "Main", home: null, room: true, state: "idle", turns: [], turnCount: 5, usd: 0.2, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
        { id: 10, title: "Log", home: 1, room: false, state: "idle", turns: [], turnCount: 2, usd: 0.1, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
        { id: 90, title: "Mesh", home: 1, room: false, state: "idle", turns: [], turnCount: 1, usd: 0.1, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
      ],
      workers: [],
      edges: [],
      clients: [
        {
          id: "log-web",
          label: "Log web",
          kind: "web",
          status: "connected",
          readOnly: false,
          threads: [1, 10, 90],
          send: [1, 10, 90],
          evidence: [{ thread: 1, count: 14, lastAt: 1_700_000_000_000 }],
          lastAt: 1_700_000_000_000,
          eventCount: 14,
        },
      ],
      counts: { states: { running: 0, gated: 0, blocked: 0, idle: 3, muted: 0 }, truths: { incorporated: 0, read: 0, submitted: 0, queued: 0, unknown: 0 }, activeWorkers: 0, clients: 1 },
    }

    // Without observed web turns: log-web -> log-enclosure is declared=true.
    const gDeclared = buildMeshGraph(snap)
    for (const devId of ["dev-host", "dev-laptop", "dev-phone"]) {
      expect(
        gDeclared.links.some((l) => l.from === devId && l.to === LOG_WEB_ID && l.kind === "direct" && l.declared === true),
      ).toBe(true)
      expect(gDeclared.links.some((l) => l.from === devId && l.to === "90")).toBe(false)
    }
    const webEdgeDeclared = gDeclared.links.find((l) => l.from === LOG_WEB_ID && l.to === LOG_ENCLOSURE_ID)
    expect(webEdgeDeclared?.declared).toBe(true)

    // With observed web turns from sheaf: log-web -> log-enclosure becomes observed (declared not true), while device links remain declared.
    const gObserved = buildMeshGraph(snap, {}, sheafWithWeb)
    const webEdgeObs = gObserved.links.find((l) => l.from === LOG_WEB_ID && l.to === LOG_ENCLOSURE_ID)
    expect(webEdgeObs?.declared).toBeUndefined()
    expect(webEdgeObs?.edgeCount).toBe(14)
    expect(gObserved.links.filter((l) => l.from.startsWith("dev-")).every((l) => l.declared === true)).toBe(true)

    // All-threads MCP grant gets both read & send edges targeting the whole Log enclosure, not dropped as empty threads[].
    const gpt = gObserved.byId.get("loggpt")
    expect(gpt?.scopeRead).toBe("all threads")
    expect(gpt?.scopeSend).toBe("all threads")
    expect(gpt?.configError).toBeUndefined()
    expect(
      gObserved.links.some((l) => l.from === "loggpt" && l.to === LOG_ENCLOSURE_ID && l.kind === "scoped-read"),
    ).toBe(true)
    expect(
      gObserved.links.some((l) => l.from === "loggpt" && l.to === LOG_ENCLOSURE_ID && l.kind === "scoped-send"),
    ).toBe(true)

    // Explicitly scoped client stays strictly scoped (zero access broadening).
    expect(gObserved.links.some((l) => l.from === "scoped-ro" && l.to === "1" && l.kind === "scoped-read")).toBe(true)
    expect(gObserved.links.some((l) => l.from === "scoped-ro" && l.to === "90" && l.kind === "scoped-read")).toBe(true)
    expect(gObserved.links.some((l) => l.from === "scoped-ro" && l.to === LOG_ENCLOSURE_ID)).toBe(false)
    expect(gObserved.links.some((l) => l.from === "scoped-ro" && l.kind === "scoped-send")).toBe(false)
    expect(auditBoundaryInvariants(gObserved)).toEqual([])
  })

  test("preserves all exact endpoints for multi-thread narrow grants and isolates per-thread observed traffic overlay", () => {
    const snap: MeshSnapshot = {
      at: 1_700_000_000_000,
      lastEntryId: 260,
      organs: { log: 10, ui: 20, mesh: 90 },
      clients: [
        // Multi-thread narrow grant: must emit exact endpoints for all granted read/send targets (never collapse to one exclusive organ).
        { id: "narrow-multi", threads: [1, 10, 90], send: [10, 90], readOnly: false },
        // Wildcard grant: routes to whole Log enclosure portal.
        { id: "wild-admin", threads: [], send: [], readOnly: false, allThreads: true, allSend: true },
      ],
      events: [],
    }
    const sheaf: SheafData = {
      since: 0,
      now: 1_700_000_000_000,
      days: 7,
      root: 1,
      nodes: [
        { id: 1, title: "Main", home: null, room: true, state: "idle", turns: [], turnCount: 5, usd: 0.2, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
        { id: 10, title: "Log", home: 1, room: false, state: "idle", turns: [], turnCount: 4, usd: 0.1, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
        { id: 20, title: "UI", home: 1, room: false, state: "idle", turns: [], turnCount: 3, usd: 0.1, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
        { id: 90, title: "Mesh", home: 1, room: false, state: "idle", turns: [], turnCount: 1, usd: 0.1, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
      ],
      workers: [],
      edges: [],
      clients: [
        {
          id: "log-web",
          label: "Log web",
          kind: "web",
          status: "connected",
          readOnly: false,
          threads: [1, 10, 20, 90],
          send: [1, 10, 20, 90],
          evidence: [
            { thread: 1, count: 9, lastAt: 1_700_000_000_000 },
            { thread: 20, count: 3, lastAt: 1_700_000_000_000 },
          ],
          lastAt: 1_700_000_000_000,
          eventCount: 12,
        },
        {
          id: "wild-admin",
          label: "wild-admin",
          kind: "mcp",
          status: "connected",
          readOnly: false,
          threads: [1, 10, 20, 90],
          send: [1, 10, 20, 90],
          evidence: [{ thread: 10, count: 6, lastAt: 1_700_000_000_000 }],
          lastAt: 1_700_000_000_000,
          eventCount: 6,
        },
      ],
      counts: { states: { running: 0, gated: 0, blocked: 0, idle: 4, muted: 0 }, truths: { incorporated: 0, read: 0, submitted: 0, queued: 0, unknown: 0 }, activeWorkers: 0, clients: 2 },
    }

    const g = buildMeshGraph(snap, {}, sheaf)
    expect(auditBoundaryInvariants(g)).toEqual([])

    const narrowReads = g.links.filter((l) => l.from === "narrow-multi" && l.kind === "scoped-read").map((l) => l.to).sort()
    const narrowSends = g.links.filter((l) => l.from === "narrow-multi" && l.kind === "scoped-send").map((l) => l.to).sort()
    expect(narrowReads).toEqual(["1", "10", "90"])
    expect(narrowSends).toEqual(["10", "90"])

    expect(g.links.filter((l) => l.from === "wild-admin" && l.kind === "scoped-read").map((l) => l.to)).toEqual([LOG_ENCLOSURE_ID])
    expect(g.links.filter((l) => l.from === "wild-admin" && l.kind === "scoped-send").map((l) => l.to)).toEqual([LOG_ENCLOSURE_ID])

    // Per-thread observed traffic lives strictly in observedTraffic (separate from authorization links, never attributed to devices).
    expect(g.observedTraffic.map((o) => `${o.from}->${o.to}:${o.edgeCount}`).sort()).toEqual([
      `${LOG_WEB_ID}->1:9`,
      `${LOG_WEB_ID}->20:3`,
      "wild-admin->10:6",
    ])
    expect(g.observedTraffic.every((o) => o.declared === false && o.kind === "observed")).toBe(true)
    expect(g.observedTraffic.some((o) => o.from.startsWith("dev-"))).toBe(false)
  })

  test("preserves 4 distinct membrane states, attaches rooms/metrics from sheaf, and keeps read != incorporated", () => {
    const snap: MeshSnapshot = {
      at: 1_700_000_000_000,
      lastEntryId: 300,
      organs: { log: 10, mesh: 90, ui: 20 },
      clients: [
        { id: "client-rw", threads: [1, 90], send: [90], readOnly: false },
        { id: "client-ro", threads: [1], send: [], readOnly: true },
      ],
      accounts: [
        { id: "client-rw", clientId: "client-rw", label: "Active RW", kind: "mcp", target: "mesh" },
        { id: "acct-unconn", label: "Personal", kind: "unconnected" },
      ],
      events: [],
    }
    const sheaf: SheafData = {
      since: 0,
      now: 1_700_000_000_000,
      days: 7,
      root: 1,
      nodes: [
        { id: 1, title: "Main", home: null, room: true, state: "idle", turns: [], turnCount: 12, usd: 1, lastAt: 1, openTodos: 1, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
        { id: 10, title: "Log", home: 1, room: false, state: "running", turns: [], turnCount: 8, usd: 0.5, lastAt: 1, openTodos: 2, gates: 0, queuedMail: 1, runningWorkers: 1, waits: 0 },
        { id: 500, title: "Research", home: 1, room: true, state: "idle", turns: [], turnCount: 5, usd: 0.2, lastAt: 1, openTodos: 1, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
        { id: 501, title: "Paper", home: 500, room: false, state: "idle", turns: [], turnCount: 2, usd: 0.1, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
      ],
      workers: [],
      edges: [
        { id: "e1", from: 1, to: 10, at: 1, kind: "ask", truth: "read" },
        { id: "e2", from: 1, to: 10, at: 2, kind: "report", truth: "incorporated" },
      ],
      clients: [
        { id: "legacy-client", label: "Legacy App", kind: "mcp", status: "historical", readOnly: true, threads: [], send: [], historicalThreads: [1, 10], evidence: [], lastAt: 1, eventCount: 3 },
      ],
      overlaps: [
        { id: "ov1", kind: "todo", label: "shared-todo", threads: [10, 501], rooms: [500], weight: 1, lastAt: 1 },
      ],
      counts: { nodes: 4, rooms: 2, edges: 2, workers: 0, gated: 0, running: 1, queued: 1, clients: 1 },
    }

    // Default Organigram hides historical no-grant clients; opt-in surfaces all 4 boundary states.
    const gDefault = buildMeshGraph(snap, {}, sheaf)
    expect(gDefault.byId.get("legacy-client")).toBeUndefined()

    const g = buildMeshGraph(snap, {}, sheaf, { includeHistorical: true })
    // 4 distinct boundary states
    expect(g.byId.get("client-rw")?.status).toBe("active")
    expect(g.byId.get("client-ro")?.status).toBe("readonly")
    expect(g.byId.get("legacy-client")?.status).toBe("historical")
    expect(g.byId.get("acct-unconn")?.status).toBe("unconnected")
    // Interior project room & real metrics
    expect(g.byId.get("500")?.zone).toBe("room")
    expect(g.byId.get("500")?.metrics?.childCount).toBe(1)
    expect(g.byId.get("10")?.metrics?.turns).toBe(8)
    expect(g.roomOf.get(501)).toBe(500)
    // Honest TruthCounts: read + incorporated is NOT settled
    const mainToLog = g.links.find((l) => l.from === "1" && l.to === "10")
    expect(mainToLog?.truths?.read).toBe(1)
    expect(mainToLog?.truths?.incorporated).toBe(1)
    expect(mainToLog?.settled).toBe(false)
    expect(isBundleSettled({ incorporated: 2, read: 0, submitted: 0, queued: 0, unknown: 0 })).toBe(true)
    expect(isBundleSettled({ incorporated: 1, read: 1, submitted: 0, queued: 0, unknown: 0 })).toBe(false)
    expect(formatTruthSummary({ incorporated: 1, read: 1, submitted: 0, queued: 0, unknown: 0 })).toBe("1 incorporated, 1 read")
    // Overlaps bridge
    expect(g.overlaps.length).toBe(1)
  })

  test("separates read vs send MCP edges, flags send-without-read config errors, removes PWA/LogGPT/LogClaude display labels, and builds honest principal bars", () => {
    const snap: MeshSnapshot = {
      at: 1_700_000_000_000,
      lastEntryId: 400,
      organs: { log: 10, mesh: 90, ui: 20 },
      clients: [
        { id: "loggpt", threads: [1, 90], send: [90], readOnly: false },
        { id: "log-claude", threads: [1, 90], send: [], readOnly: true },
        { id: "broken-send", threads: [], send: [90], readOnly: false },
      ],
      events: [],
    }
    const sheaf: SheafData = {
      since: 0,
      now: 1_700_000_000_000,
      days: 7,
      root: 1,
      nodes: [
        { id: 1, title: "Main", home: null, room: true, state: "idle", turns: [], turnCount: 10, usd: 0.5, lastAt: 1, openTodos: 0, gates: 0, queuedMail: 0, runningWorkers: 0, waits: 0 },
      ],
      workers: [],
      edges: [],
      clients: [
        { id: "log-web", label: "Log web", kind: "web", status: "connected", readOnly: false, threads: [1], send: [1], evidence: [], lastAt: 1, eventCount: 40 },
        { id: "loggpt", label: "loggpt", kind: "mcp", status: "connected", readOnly: false, threads: [1, 90], send: [90], evidence: [], lastAt: 1, eventCount: 10 },
      ],
      counts: { nodes: 1, rooms: 1, edges: 0, workers: 0, gated: 0, running: 0, queued: 0, clients: 2 },
    }
    const g = buildMeshGraph(snap, {}, sheaf)

    // Clean product names + brand marks; stored clientId stays stable; zero PWA/LogGPT/LogClaude display text.
    const gpt = g.byId.get("loggpt")
    expect(gpt?.label).toBe("ChatGPT")
    expect(gpt?.brand).toBe("chatgpt")
    expect(gpt?.clientId).toBe("loggpt")

    const claude = g.byId.get("log-claude")
    expect(claude?.label).toBe("Claude")
    expect(claude?.brand).toBe("claude")

    expect(g.byId.get("rexcel")?.label).toBe("Rex")
    expect(g.byId.get("rexcel")?.brand).toBe("rex")
    expect(g.byId.get("1")?.brand).toBe("log")

    for (const n of g.nodes) {
      expect(n.label).not.toMatch(/\bpwa\b|loggpt|logclaude/i)
      expect(n.sub ?? "").not.toMatch(/\bpwa\b|loggpt|logclaude/i)
    }

    // Read and send are always separate paths emitting every exact granted endpoint on narrow grants.
    const gptRead = g.links.filter((l) => l.from === "loggpt" && l.flowKind === "scoped-read").map((l) => l.to).sort()
    const gptSend = g.links.filter((l) => l.from === "loggpt" && l.flowKind === "scoped-send").map((l) => l.to).sort()
    expect(gptRead).toEqual(["1", "90"])
    expect(gptSend).toEqual(["90"])

    // Read-only grant gets scoped-read for all granted threads only (no scoped-send).
    expect(g.links.filter((l) => l.from === "log-claude" && l.flowKind === "scoped-read").map((l) => l.to).sort()).toEqual(["1", "90"])
    expect(g.links.filter((l) => l.from === "log-claude" && l.flowKind === "scoped-send").length).toBe(0)

    // Send without read flags a config error and emits NO active send edge.
    const broken = g.byId.get("broken-send")
    expect(broken?.configError).toBeTruthy()
    expect(g.links.filter((l) => l.from === "broken-send" && l.flowKind === "scoped-send").length).toBe(0)

    // Single-human Log omits invented multi-principal rails (e389587).
    expect(g.principals.length).toBe(0)
  })

  test("keeps finite-seven and hidden-finite bundles visibly distinct from wildcard and web grants on LOG_ENCLOSURE_ID", () => {
    const snap: MeshSnapshot = {
      at: 1_700_000_000_000,
      lastEntryId: 100,
      organs: {
        log: 10,
        ui: 20,
        todos: 30,
        workers: 40,
        artifacts: 50,
        memory: 60,
        ref: 70,
        usage: 80,
        mesh: 90,
      },
      clients: [
        // 7 visible interior targets (excludes 70, 80, 90) -> bundles on overview, expands to exact 7 on focus
        { id: "finite-seven", threads: [1, 10, 20, 30, 40, 50, 60], send: [1, 10, 20, 30, 40, 50, 60], readOnly: false },
        // 2 non-visible sub-thread targets -> bundles on overview, never wildcard
        { id: "finite-hidden", threads: [9991, 9992], send: [], readOnly: true },
        // True wildcard client -> all threads
        { id: "wildcard-client", threads: [], send: [], readOnly: false, allThreads: true, allSend: true },
      ],
      events: [],
    }
    const g = buildMeshGraph(snap, {}, null)

    expect(auditBoundaryInvariants(g)).toEqual([])

    const f7Node = g.byId.get("finite-seven")
    expect(f7Node?.sub).toBe("7 threads")
    expect(f7Node?.scopeRead).toBe("read 7 threads")
    expect(f7Node?.scopeSend).toBe("send 7 threads")
    const f7Read = g.links.find((l) => l.from === "finite-seven" && l.kind === "scoped-read")
    const f7Send = g.links.find((l) => l.from === "finite-seven" && l.kind === "scoped-send")
    expect(f7Read?.to).toBe(LOG_ENCLOSURE_ID)
    expect(f7Read?.scopeMode).toBe("bundled-finite")
    expect(f7Read?.bundledCount).toBe(7)
    expect([...(f7Read?.bundledTargets ?? [])].sort()).toEqual(["1", "10", "20", "30", "40", "50", "60"])
    expect(f7Read?.bundledTargets).not.toContain("70")
    expect(f7Read?.bundledTargets).not.toContain("80")
    expect(f7Read?.bundledTargets).not.toContain("90")
    expect(f7Send?.scopeMode).toBe("bundled-finite")
    expect(f7Send?.bundledCount).toBe(7)

    const fhNode = g.byId.get("finite-hidden")
    expect(fhNode?.sub).toBe("2 threads (ro)")
    const fhRead = g.links.find((l) => l.from === "finite-hidden" && l.kind === "scoped-read")
    expect(fhRead?.to).toBe(LOG_ENCLOSURE_ID)
    expect(fhRead?.scopeMode).toBe("bundled-finite")
    expect(fhRead?.bundledCount).toBe(2)
    expect(fhRead?.bundledTargets).toEqual([])
    expect(g.links.find((l) => l.from === "finite-hidden" && l.kind === "scoped-send")).toBeUndefined()

    const wcNode = g.byId.get("wildcard-client")
    expect(wcNode?.sub).toBe("all threads")
    const wcRead = g.links.find((l) => l.from === "wildcard-client" && l.kind === "scoped-read")
    const wcSend = g.links.find((l) => l.from === "wildcard-client" && l.kind === "scoped-send")
    expect(wcRead?.to).toBe(LOG_ENCLOSURE_ID)
    expect(wcRead?.scopeMode).toBe("wildcard")
    expect(wcRead?.bundledTargets).toBeUndefined()
    expect(wcSend?.scopeMode).toBe("wildcard")

    const webLink = g.links.find((l) => l.from === LOG_WEB_ID && l.kind === "direct")
    expect(webLink?.to).toBe(LOG_ENCLOSURE_ID)
    expect(g.byId.get(LOG_WEB_ID)?.sub).toBe("all threads")

    // Tampering a finite-bundled link into wildcard is caught by auditBoundaryInvariants.
    const tampered = {
      ...g,
      links: g.links.map((l) => (l.from === "finite-seven" && l.kind === "scoped-read" ? { ...l, scopeMode: "wildcard" as const } : l)),
    }
    expect(auditBoundaryInvariants(tampered).some((m) => m.includes("contradicts finite scope"))).toBe(true)
  })

  test("formats scope labels cleanly without middot chains", () => {
    expect(formatScope([1, 2], [2], false)).toEqual({ read: "read #1, #2", send: "send #2" })
    expect(formatScope([1, 2, 3, 4], [], true)).toEqual({ read: "read 4 threads", send: "read-only" })
  })

  test("layoutThoughtCards separates overlapping streaming cards, avoids node obstacles, and stays in stage bounds", () => {
    const cards: ThoughtCardInput[] = [
      { id: "1", anchorX: 380, anchorY: 280, anchorR: 28, width: 260, height: 110, zone: "core" },
      { id: "10", anchorX: 430, anchorY: 220, anchorR: 24, width: 260, height: 120, zone: "organ" },
      { id: "20", anchorX: 330, anchorY: 220, anchorR: 24, width: 260, height: 115, zone: "organ" },
      { id: "90", anchorX: 560, anchorY: 280, anchorR: 26, width: 260, height: 105, zone: "hub" },
    ]
    const obstacles = [
      { x: 408, y: 142, rx: 32, ry: 32 },
      { x: 380, y: 280, rx: 36, ry: 36 },
      { x: 560, y: 280, rx: 34, ry: 34 },
    ]
    const stageW = 1280
    const stageH = 680
    const placed = layoutThoughtCards(cards, stageW, stageH, 12, obstacles)
    expect(placed).toHaveLength(4)

    for (const c of placed) {
      expect(c.x).toBeGreaterThanOrEqual(12)
      expect(c.y).toBeGreaterThanOrEqual(12)
      expect(c.x + c.width).toBeLessThanOrEqual(stageW - 12)
      expect(c.y + c.height).toBeLessThanOrEqual(stageH - 12)
    }

    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i]
        const b = placed[j]
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
        expect(overlapX > 0 && overlapY > 0).toBe(false)
      }
    }
  })
})
