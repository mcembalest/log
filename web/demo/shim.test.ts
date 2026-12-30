import { describe, expect, test } from "bun:test"
import * as F from "./fixture"
import { classifyDemoRequest, handleDemoFetch, routeDemoRequest } from "./shim"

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
