import { describe, expect, test } from "bun:test"
import {
  activeSidebarId,
  cloneSidebarItems,
  DEFAULT_SIDEBAR_ITEMS,
  interpretSidebarCommand,
  isDefaultSidebar,
  normalizeSidebarItems,
  parseSidebarConfig,
  serializeSidebarConfig,
  sidebarConfigProblem,
  type SidebarItem,
  type SidebarWorkspaceContext,
} from "./sidebar-config"

const WORKSPACE: SidebarWorkspaceContext = {
  rooms: [
    { id: 16670, title: "Log", kind: "room" },
    { id: 267519, title: "Codemode", kind: "room" },
  ],
  artifacts: [
    { id: 25243, title: "UI", kind: "artifact" },
    { id: 17437, title: "Log Spec", kind: "artifact" },
  ],
}

describe("sidebar-config validation & serialization", () => {
  test("empty string parses to the canonical defaults (including Files) and serializes back to empty", () => {
    const items = parseSidebarConfig("")
    expect(items).toEqual(cloneSidebarItems(DEFAULT_SIDEBAR_ITEMS))
    expect(items.map((i) => i.id)).toEqual(["todos", "files", "library", "system", "usage"])
    expect(isDefaultSidebar(items)).toBe(true)
    expect(serializeSidebarConfig(items)).toBe("")
    expect(sidebarConfigProblem("")).toBeUndefined()
  })

  test("valid custom sidebar round-trips cleanly", () => {
    const custom: SidebarItem[] = [
      { id: "main", label: "Main chat", icon: "message", target: { kind: "main" } },
      { id: "files", label: "Files", icon: "files", target: { kind: "files" } },
      ...cloneSidebarItems(DEFAULT_SIDEBAR_ITEMS).filter((i) => i.id !== "files"),
    ]
    const raw = serializeSidebarConfig(custom)
    expect(raw.length).toBeGreaterThan(0)
    expect(sidebarConfigProblem(raw)).toBeUndefined()
    expect(parseSidebarConfig(raw)).toEqual(custom)
    expect(isDefaultSidebar(custom)).toBe(false)
  })

  test("rejects unsafe URLs, bad hashes, duplicate IDs, and all-hidden configs", () => {
    expect(sidebarConfigProblem("not json")).toBeDefined()
    expect(sidebarConfigProblem("[]")).toBeDefined()
    expect(
      sidebarConfigProblem(
        JSON.stringify([{ id: "x", label: "Bad", icon: "link", target: { kind: "url", url: "javascript:alert(1)" } }]),
      ),
    ).toBeDefined()
    expect(
      sidebarConfigProblem(
        JSON.stringify([{ id: "x", label: "Bad", icon: "compass", target: { kind: "hash", hash: "no-hash" } }]),
      ),
    ).toBeDefined()
    expect(
      sidebarConfigProblem(
        JSON.stringify([{ id: "todos", label: "Todos", icon: "todos", target: { kind: "todos" }, hidden: true }]),
      ),
    ).toBeDefined()
    expect(
      normalizeSidebarItems([
        { id: "dup", label: "One", icon: "main" as never, target: { kind: "main" } },
      ]).error,
    ).toBeDefined()
    expect(
      normalizeSidebarItems([
        { id: "dup", label: "One", icon: "message", target: { kind: "main" } },
        { id: "dup", label: "Two", icon: "files", target: { kind: "topos", tab: "files" } },
      ]).error,
    ).toBeDefined()
  })
})

describe("activeSidebarId most-specific-wins matching", () => {
  const items: SidebarItem[] = [
    { id: "main", label: "Main chat", icon: "message", target: { kind: "main" } },
    { id: "files", label: "Files", icon: "files", target: { kind: "files" } },
    { id: "todos", label: "Todos", icon: "todos", target: { kind: "todos" } },
    { id: "memory", label: "Memory", icon: "memory", target: { kind: "system", tab: "memory" } },
    { id: "system", label: "System", icon: "system", target: { kind: "system" } },
    { id: "art-25243", label: "UI", icon: "doc", target: { kind: "artifact", id: 25243 } },
  ]

  test("lights Main chat when stack is empty", () => {
    expect(activeSidebarId(items, undefined)).toBe("main")
  })

  test("prefers Files on #files and legacy #topos/files, and artifact button on #artifact/25243", () => {
    expect(activeSidebarId(items, { kind: "artifacts" })).toBe("files")
    expect(activeSidebarId(items, { kind: "topos", tab: "files" })).toBe("files")
    expect(activeSidebarId(items, { kind: "todos" })).toBe("todos")
    expect(activeSidebarId(items, { kind: "artifact", id: 25243 })).toBe("art-25243")
    expect(activeSidebarId(items, { kind: "system", tab: "memory" })).toBe("memory")
    expect(activeSidebarId(items, { kind: "system", tab: "settings" })).toBe("system")
  })
})

describe("interpretSidebarCommand deterministic instant interpreter", () => {
  test("handles Max's example: add Main chat and Files at the top", () => {
    const res = interpretSidebarCommand("add Main chat and Files at the top", DEFAULT_SIDEBAR_ITEMS, WORKSPACE)
    expect(res.confidence).toBe("exact")
    expect(res.changed).toBe(true)
    expect(res.items.map((i) => i.id)).toEqual(["main", "files", "todos", "library", "system", "usage"])
  })

  test("pins a workspace room or artifact by title", () => {
    const res = interpretSidebarCommand("pin Codemode room", DEFAULT_SIDEBAR_ITEMS, WORKSPACE)
    expect(res.confidence).toBe("exact")
    expect(res.changed).toBe(true)
    const pinned = res.items.at(-1)!
    expect(pinned.label).toBe("Codemode")
    expect(pinned.target).toEqual({ kind: "artifact", id: 267519 })
  })

  test("supports rename, move, hide, show, remove, swap, only, chained clauses, and reset", () => {
    const r1 = interpretSidebarCommand("rename Todos to Queue", DEFAULT_SIDEBAR_ITEMS)
    expect(r1.confidence).toBe("exact")
    expect(r1.items[0].label).toBe("Queue")

    const r2 = interpretSidebarCommand("move Usage to the top", DEFAULT_SIDEBAR_ITEMS)
    expect(r2.items[0].id).toBe("usage")

    const r3 = interpretSidebarCommand("hide Usage", DEFAULT_SIDEBAR_ITEMS)
    expect(r3.items.find((i) => i.id === "usage")?.hidden).toBe(true)

    const r4 = interpretSidebarCommand("show Usage", r3.items)
    expect(r4.items.find((i) => i.id === "usage")?.hidden).toBeUndefined()

    const r5 = interpretSidebarCommand("only Main chat, Files, Todos", DEFAULT_SIDEBAR_ITEMS)
    expect(r5.items.map((i) => i.id)).toEqual(["main", "files", "todos"])

    const r6 = interpretSidebarCommand("swap Main chat and Files", r5.items)
    expect(r6.items.map((i) => i.id)).toEqual(["files", "main", "todos"])

    const r7 = interpretSidebarCommand("add Main chat at the top; hide Usage", DEFAULT_SIDEBAR_ITEMS)
    expect(r7.confidence).toBe("exact")
    expect(r7.items[0].id).toBe("main")
    expect(r7.items.find((i) => i.id === "usage")?.hidden).toBe(true)

    const r8 = interpretSidebarCommand("reset defaults", r7.items)
    expect(isDefaultSidebar(r8.items)).toBe(true)
  })

  test("defers open-ended requests to the LLM tier", () => {
    const res = interpretSidebarCommand("build me a minimalist morning focus layout", DEFAULT_SIDEBAR_ITEMS, WORKSPACE)
    expect(res.confidence).toBe("none")
    expect(res.changed).toBe(false)
  })
})
