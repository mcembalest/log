import { describe, expect, test } from "bun:test"
import * as F from "./fixture"
import { projectTodoLane } from "../../todos/boundary-lane"
import { buildCableGeometry, rawCountAt } from "../src/components/explorer/timewire-model"
import { DemoEventSource, classifyDemoRequest, handleDemoFetch, routeDemoRequest } from "./shim"

const ORIGIN = "http://127.0.0.1:5810"

describe("demo fixture and fail-closed shim", () => {
  test("fixture is deterministic and self-contained", () => {
    expect(F.NOW).toBe(1_760_000_000_000)
    expect(F.rooms.length).toBeGreaterThan(0)
    expect(F.artifacts.length).toBeGreaterThan(0)
    const sheaf = F.buildSheaf()
    expect(sheaf.bounds.minAt).toBeLessThan(sheaf.bounds.maxAt)
    expect(sheaf.histogram.length).toBe(72)
    expect(sheaf.nodes.length).toBeGreaterThan(0)
  })

  test("Files has one root, reachable folders and version metadata for every preview", () => {
    expect(F.rooms.filter(r => r.home === null).map(r => r.id)).toEqual([1])
    for (const item of F.artifacts) {
      expect(F.rooms.find(r => r.id === item.home)?.home).toBe(1)
      expect(F.metaOf(item.id)?.versions.map(v => v.n)).toContain(item.version)
    }
    expect(F.metaOf(201)?.versions.map(v => v.n)).toEqual([1, 2])
  })

  test("classifyDemoRequest separates api, media, external, and same-origin assets", () => {
    expect(classifyDemoRequest("/api/health", ORIGIN).kind).toBe("api")
    expect(classifyDemoRequest("/media/secret.png", ORIGIN).kind).toBe("media")
    expect(classifyDemoRequest("https://example.com/api/health", ORIGIN).kind).toBe("external")
    expect(classifyDemoRequest("https://cdn.example.com/a.js", ORIGIN).kind).toBe("external")
    expect(classifyDemoRequest("/assets/index.js", ORIGIN).kind).toBe("asset")
    expect(classifyDemoRequest("./log.svg", ORIGIN).kind).toBe("asset")
  })

  test("known mocked API routes return deterministic 200 payloads", async () => {
    for (const p of [
      "/api/health",
      "/api/config",
      "/api/visual/tokens.json",
      "/api/todos",
      "/api/needs",
      "/api/explorer/sheaf",
      "/api/explorer/topos",
      "/api/explorer/weave",
      "/api/explorer/weave/minutes",
      "/api/explorer/window",
      "/api/explorer/threads",
      "/api/explorer/atlas",
      "/api/usage/congestion",
      "/api/q/cost-today",
    ]) {
      const res = await routeDemoRequest("GET", new URL(p, ORIGIN))
      expect(res.status).toBe(200)
      const data = (await res.json()) as Record<string, unknown>
      expect(data).toBeTruthy()
      if (p === "/api/explorer/threads") expect(data.threads).toBeInstanceOf(Array)
    }
  })

  test("Timeweave's minutes add up to its hours", () => {
    const weave = F.buildWeave()
    expect(weave).toEqual(F.buildWeave())
    const minutes = F.buildWeaveMinutes(weave.bounds.minAt, F.NOW)
    const total = (cells: number[]) => cells.reduce((n, v, i) => (i % 3 ? n + v : n), 0)
    for (const t of weave.threads) {
      expect(total(t.hours)).toBeGreaterThan(10)
      expect(total(minutes.threads[t.id])).toBe(total(t.hours))
    }
  })

  test("Topos lenses share the same catalogue, history, workers and message destinations", async () => {
    const get = (path: string) => routeDemoRequest("GET", new URL("/api/explorer/" + path, ORIGIN))
    const wire = F.buildTimewire()
    expect(await (await get("timewire?fresh=1")).json()).toEqual(wire)
    expect((await get("timewire?room=100")).status).toBe(404)
    const topos = F.buildTopos()
    const weave = F.buildWeave()
    const geometry = buildCableGeometry(wire, topos)
    expect(topos.threads.map((t) => t.id)).toEqual([...F.rooms, ...F.artifacts].map((t) => t.id))
    for (const t of topos.threads) {
      const fiber = geometry.fiberById.get(t.id)!.thread
      expect(fiber.total).toBe(t.total)
      expect(fiber.home).toBe(t.home)
      const cells = weave.threads.find((w) => w.id === t.id)!.hours
      const days = new Map<string, number>()
      for (let i = 0; i < cells.length; i += 3) {
        const day = new Date(cells[i] * 3600_000).toISOString().slice(0, 10)
        days.set(day, (days.get(day) ?? 0) + cells[i + 1] + cells[i + 2])
      }
      wire.days.forEach((day, i) => expect(rawCountAt(fiber, i)).toBe(days.get(day) ?? 0))
    }
    expect(wire.daily.runsAgent.reduce((a, b) => a + b)).toBe(weave.workers.length)
    expect(weave.workers[0].thread).toBe(F.todos.find((t) => t.id === F.jobs[0].todo)!.owner)
    for (const link of weave.links) {
      expect(link.preview).toBeUndefined()
      expect((await get("weave/preview?id=" + link.id)).status).toBe(200)
      expect(wire.links.some((l) => l.from === link.from && l.to === link.to)).toBe(true)
    }
    expect((await get("weave/preview?id=missing")).status).toBe(404)
  })

  test("direct file links opened before SSE recover the thread and version history", async () => {
    const get = (suffix: string) => routeDemoRequest("GET", new URL("/api/artifacts/201" + suffix, ORIGIN))
    const open = (id: number | null) => routeDemoRequest("POST", new URL("/api/artifacts/open", ORIGIN), { id })
    await open(201)
    const stream = new DemoEventSource("/api/events")
    const events: unknown[] = []
    stream.onmessage = (e) => events.push(JSON.parse(e.data))
    try {
      await Promise.resolve()
      expect(events).toContainEqual({ type: "artifact:meta", id: 201, artifact: F.metaOf(201) })
      expect(events).toContainEqual(expect.objectContaining({ type: "artifact:reset", id: 201, messages: F.threads[201] }))
      const versions = await (await get("/versions")).json()
      expect(await (await get("?version=1")).json()).toMatchObject({ id: 201, n: 1, version: 2, versions, source: F.sources[201][1].source })
      expect((await get("?version=99")).status).toBe(404)
    } finally {
      stream.close()
      await open(null)
    }
  })

  test("Todos uses the offline projection and keeps its owner visible after the demo day", async () => {
    const url = new URL("/api/todos/boundary", ORIGIN)
    expect((await routeDemoRequest("GET", url)).status).toBe(404)
    expect((await routeDemoRequest("POST", new URL(url.href + "/action"))).status).toBe(404)
    const item = F.todos.find((t) => t.id === F.jobs[0].todo)!
    expect(projectTodoLane(item, { now: F.NOW + 365 * 86400_000, prs: [], hasOpenParent: false })).toBe("in_motion")
    expect(F.todoLive[item.id].live).toBe(false)
  })

  test("Organigram and Usage read synthetic snapshots without live services", async () => {
    const stream = new DemoEventSource("/api/mesh/stream")
    const events: unknown[] = []
    stream.onmessage = (e) => events.push(JSON.parse(e.data))
    await Promise.resolve()
    stream.close()
    expect(events).toEqual([{ type: "mesh:snapshot", ...F.meshSnapshot() }])
    const res = await routeDemoRequest("GET", new URL("/api/usage/overview", ORIGIN))
    expect(await res.json()).toEqual(F.overview)
    const { summary, hourly, threads, payers } = F.overview
    expect(hourly.reduce((a, b) => a + b.calls, 0)).toBe(summary.calls)
    expect(threads.reduce((a, b) => a + b.usd, 0)).toBe(summary.totalUsd)
    expect(payers.reduce((a, b) => a + b.usd, 0)).toBe(summary.planEquivUsd + summary.meteredUsd)
    expect(F.costDaily("hour").days[0].total).toBe(summary.totalUsd)
  })

  test("unmocked /api/*, /media/*, and external URLs are blocked fail-closed without passthrough", async () => {
    let passthroughCalls = 0
    const passthrough = async () => {
      passthroughCalls++
      return new Response("asset-ok", { status: 200 })
    }

    const unmockedApi = await handleDemoFetch("/api/secrets", undefined, ORIGIN, passthrough)
    expect(unmockedApi.status).toBe(404)
    expect(((await unmockedApi.json()) as { blocked?: boolean }).blocked).toBe(true)

    const media = await handleDemoFetch("/media/private/shot.png", undefined, ORIGIN, passthrough)
    expect(media.status).toBe(404)
    expect(((await media.json()) as { blocked?: boolean }).blocked).toBe(true)

    const external = await handleDemoFetch("https://api.openai.com/v1/models", undefined, ORIGIN, passthrough)
    expect(external.status).toBe(403)
    expect(((await external.json()) as { blocked?: boolean }).blocked).toBe(true)

    expect(passthroughCalls).toBe(0)

    const asset = await handleDemoFetch("/assets/app.js", undefined, ORIGIN, passthrough)
    expect(asset.status).toBe(200)
    expect(passthroughCalls).toBe(1)
  })
})
