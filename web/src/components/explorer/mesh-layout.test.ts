import { describe, expect, test } from "bun:test"
import {
  buildMeshGraph,
  formatScope,
  layoutThoughtCards,
  type MeshSnapshot,
  type ThoughtCardInput,
} from "./mesh-layout"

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
        { id: "dev-phone", label: "Phone", links: [{ to: "mesh", kind: "pwa" }] },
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

    // Device PWA link resolves "mesh" alias to node "90".
    expect(g.links.some((l) => l.from === "dev-phone" && l.to === "90" && l.kind === "pwa")).toBe(true)
    expect(g.hasUnconnectedAccounts).toBe(true)
    expect(g.accountsSplitY).not.toBeNull()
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
