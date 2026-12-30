import { describe, expect, test } from "bun:test"
import { resolveSystemThreadTarget, systemThreadTargets, type SystemThreadIds } from "./SystemThreadPane"
import { hashOf, parse } from "../lib/modals"

const ids: SystemThreadIds = { log: 101, memory: 202, ui: 303 }

describe("resolveSystemThreadTarget", () => {
  test("follows the tab's organ by default", () => {
    expect(resolveSystemThreadTarget({ tab: "settings", pinned: null, ids })).toEqual({ target: "log", id: 101 })
    expect(resolveSystemThreadTarget({ tab: "memory", pinned: null, ids })).toEqual({ target: "memory", id: 202 })
    expect(resolveSystemThreadTarget({ tab: "design", pinned: null, ids })).toEqual({ target: "ui", id: 303 })
    expect(resolveSystemThreadTarget({ tab: "thread", pinned: null, ids })).toEqual({ target: "log", id: 101 })
  })

  test("a pinned target wins over the tab", () => {
    expect(resolveSystemThreadTarget({ tab: "settings", pinned: "ui", ids })).toEqual({ target: "ui", id: 303 })
    expect(resolveSystemThreadTarget({ tab: "design", pinned: "memory", ids })).toEqual({ target: "memory", id: 202 })
    expect(resolveSystemThreadTarget({ tab: "memory", pinned: "log", ids })).toEqual({ target: "log", id: 101 })
  })

  test("falls back to Log when the tab's (or pinned) organ is MAIN", () => {
    const noUi = { ...ids, ui: 1 }
    expect(resolveSystemThreadTarget({ tab: "design", pinned: null, ids: noUi })).toEqual({ target: "log", id: 101 })
    expect(resolveSystemThreadTarget({ tab: "settings", pinned: "ui", ids: noUi })).toEqual({ target: "log", id: 101 })
    expect(resolveSystemThreadTarget({ tab: "design", pinned: "ui", ids: noUi })).toEqual({ target: "log", id: 101 })
  })

  test("without a Log thread, falls back to the first organ that has one", () => {
    const noLog = { log: 1, memory: 202, ui: 303 }
    expect(resolveSystemThreadTarget({ tab: "settings", pinned: null, ids: noLog })).toEqual({ target: "memory", id: 202 })
    expect(resolveSystemThreadTarget({ tab: "settings", pinned: "log", ids: noLog })).toEqual({ target: "memory", id: 202 })
    expect(resolveSystemThreadTarget({ tab: "memory", pinned: null, ids: { log: 1, memory: 1, ui: 303 } })).toEqual({ target: "ui", id: 303 })
  })

  test("with no organ threads at all the id stays MAIN (unavailable)", () => {
    const none = { log: 1, memory: 1, ui: 1 }
    expect(resolveSystemThreadTarget({ tab: "memory", pinned: "memory", ids: none })).toEqual({ target: "log", id: 1 })
  })
})

describe("systemThreadTargets", () => {
  test("offers each distinct organ thread above MAIN", () => {
    expect(systemThreadTargets(ids)).toEqual(["log", "memory", "ui"])
    expect(systemThreadTargets({ log: 101, memory: 1, ui: 303 })).toEqual(["log", "ui"])
    expect(systemThreadTargets({ log: 101, memory: 101, ui: 1 })).toEqual(["log"])
    expect(systemThreadTargets({ log: 1, memory: 1, ui: 1 })).toEqual([])
  })
})

describe("#system/thread", () => {
  test("parses and hashes round-trip", () => {
    expect(parse("#system/thread")).toEqual({ kind: "system", tab: "thread" })
    expect(hashOf({ kind: "system", tab: "thread" })).toBe("#system/thread")
  })

  test("existing System routes are unchanged", () => {
    expect(parse("#system")).toEqual({ kind: "system" })
    expect(hashOf({ kind: "system", tab: "settings" })).toBe("#system")
    expect(parse("#system/memory")).toEqual({ kind: "system", tab: "memory" })
    expect(parse("#system/design")).toEqual({ kind: "system", tab: "design" })
    expect(parse("#system/workers")).toEqual({ kind: "plex", cel: undefined })
    expect(parse("#memory")).toEqual({ kind: "memory" })
  })
})
