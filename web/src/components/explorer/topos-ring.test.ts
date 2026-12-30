// The same ring stands behind Organigram, Timeweave and Timewire, on every screen.
import { describe, expect, test } from "bun:test"
import { buildMeshGraph, OTHER_FOLDERS_ID } from "./mesh-layout"
import { angleOf, recentVolume, seatThreads, shownSources, threadTally } from "./topos-ring"
import type { ToposEntities, ToposThread } from "./topos-types"
import { DEFAULT_ORGAN_ORDER, ringPoint } from "@/lib/organigram-layout"

const thread = (id: number, title: string, home: number | null, total: number, more: Partial<ToposThread> = {}): ToposThread => ({ id, title, home, room: false, total, ...more })
const organs = DEFAULT_ORGAN_ORDER.map((role, i) => ({ role, id: 200 + i, label: role }))
const NOW = 40 * 86_400_000
const topos: ToposEntities = {
  at: NOW,
  root: 1,
  organRoom: 100,
  organs,
  sources: [
    { key: "device:desk", kind: "device", label: "Desk", status: "active", configId: "desk", total: 7, lastAt: NOW, hours: [NOW / 3_600_000 - 2, 4, NOW / 3_600_000 - 1, 3] },
    { key: "device:unnamed", kind: "device", label: "Unnamed device", status: "active", total: 2, lastAt: NOW, hours: [1, 2] },
    { key: "app:one", kind: "account", label: "One Work", status: "active", configId: "acct-one", total: 5, lastAt: NOW, hours: [NOW / 3_600_000 - 30, 5] },
    { key: "app:two", kind: "account", label: "Two Home", status: "unconnected", configId: "two", total: 0, lastAt: null, hours: [] },
    { key: "app:gone", kind: "account", label: "Gone", status: "past", total: 3, lastAt: NOW, hours: [2, 3] },
  ],
  threads: [
    thread(1, "Main", null, 90, { room: true }),
    thread(100, "Organs", 1, 4, { room: true }),
    ...organs.map((o, i) => thread(o.id, o.label, 100, 30 + i, { organ: o.role })),
    thread(300, "Inside an organ", organs[0].id, 6),
    ...Array.from({ length: 9 }, (_, i) => thread(400 + i, `Folder ${i}`, 1, 9 - i, { room: true })),
    thread(500, "In a folder", 400, 50),
    thread(501, "Loose", 1, 2),
    thread(502, "Deleted", 400, 8, { deleted: true }),
    thread(503, "Silent", 1, 0),
  ],
}
const snapshot = {
  at: NOW, lastEntryId: 1, organs: Object.fromEntries([...organs.map((o) => [o.role, o.id]), ["room", 100]]), clients: [{ id: "one", threads: [], send: [], readOnly: false, allThreads: true, allSend: true }],
  accounts: [{ id: "acct-one", clientId: "one", label: "One Work", kind: "mcp" as const }, { id: "two", label: "Two Home", kind: "unconnected" as const }],
  devices: [{ id: "desk", label: "Desk", links: [] }],
  events: [],
}
const graphAt = (w: number, h: number) => buildMeshGraph(snapshot, {}, null, { topos, stage: { w, h, scale: 1, config: {} } })

describe("the shared ring", () => {
  test("every thread with messages has exactly one seat", () => {
    const { seats, seatOf } = seatThreads(topos)
    const seated = seats.flatMap((s) => s.threads.map((t) => t.id))
    expect([...seated].sort()).toEqual(topos.threads.filter((t) => t.total).map((t) => t.id).sort())
    expect(new Set(seated).size).toBe(seated.length)
    expect(seatOf.get(300)?.key).toBe(`organ:${organs[0].role}`)
    expect(seatOf.get(500)?.key).toBe("folder:400")
    for (const id of [100, 501, 502]) expect(seatOf.get(id)?.key).toBe("other")
  })

  test("Organigram shows the same organs, folders, devices and accounts on a phone and on a desk", () => {
    const { seats, steps } = seatThreads(topos)
    const shown = (w: number, h: number) => {
      const g = graphAt(w, h)
      for (const s of seats.filter((x) => x.ring !== "core" && x.role !== "mesh")) {
        const n = g.byId.get(s.id === null ? OTHER_FOLDERS_ID : String(s.id))!
        const at = ringPoint(g.geometry, steps, s.slot, s.ring === "organ" ? "organ" : "outer")
        expect([n.x, n.y]).toEqual([at.x, at.y])
        // Up on the screen is less y; the angle runs counterclockwise from the right.
        expect(Math.sign(Math.round(1e6 * (g.geometry.cy - n.y)))).toBe(Math.sign(Math.round(1e6 * Math.sin(angleOf(s.slot, steps)))))
      }
      const right = g.nodes.filter((n) => n.zone === "device" || n.zone === "external" || n.zone === "unconnected" || n.zone === "host")
      expect(right.length).toBe(shownSources(topos).length)
      for (const n of right) expect(n.x).toBeGreaterThan(g.geometry.cx + g.geometry.outerX)
      return [...g.nodes].map((n) => `${n.zone} ${n.label} ${n.volume?.total ?? ""}`).sort()
    }
    const desk = shown(1180, 660)
    expect(shown(390, 520)).toEqual(desk)
    expect(desk).toContain("device Unnamed device 2")
    expect(desk).toContain("external One Work 5")
    expect(desk.join()).not.toContain("Gone")
  })

  test("volume by day and the tally count every message and thread once", () => {
    expect(recentVolume(topos.sources[0], NOW, 86_400_000, 3)).toEqual([0, 0, 7])
    expect(recentVolume(topos.sources[2], NOW, 86_400_000, 3)).toEqual([0, 5, 0])
    const used = topos.threads.filter((t) => t.total).length
    expect(threadTally(topos.threads)).toBe(`${used} threads with messages, 1 of them deleted. 1 more have none.`)
  })
})
