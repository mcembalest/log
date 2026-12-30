import { describe, expect, test } from "bun:test"
import { hashOf, parse } from "@/lib/modals"
import { modalPresentation } from "./Modal"

describe("modalPresentation", () => {
  test("renders non-compact modals as pages on both desktop and mobile so persistent sidebar stays visible", () => {
    expect(modalPresentation(true, true, false)).toBe("page")
    expect(modalPresentation(true, true, undefined)).toBe("page")
    expect(modalPresentation(true, false, false)).toBe("page")
  })

  test("keeps compact sheets as drawers on mobile and dialogs on desktop", () => {
    expect(modalPresentation(true, true, true)).toBe("drawer")
    expect(modalPresentation(true, false, true)).toBe("dialog")
  })

  test("honors pages=false preview override", () => {
    expect(modalPresentation(false, true, false)).toBe("drawer")
    expect(modalPresentation(false, false, false)).toBe("dialog")
  })
})

describe("Plex routes (lib/modals)", () => {
  test("#plex and #plex/<cel> open Plex and round-trip", () => {
    expect(parse("#plex")).toEqual({ kind: "plex", cel: undefined })
    expect(parse("#plex/1.0")).toEqual({ kind: "plex", cel: { label: "1.0" } })
    expect(parse("#plex/maestro")).toEqual({ kind: "plex", cel: { worker: "maestro" } })
    expect(hashOf({ kind: "plex" })).toBe("#plex")
    expect(hashOf({ kind: "plex", cel: { label: "10.1" } })).toBe("#plex/10.1")
    expect(hashOf(parse("#plex/maestro")!)).toBe("#plex/maestro")
  })

  test("legacy #sheet, #workers and #system/workers open Plex, keeping the cel", () => {
    expect(parse("#sheet")).toEqual({ kind: "plex", cel: undefined })
    expect(parse("#sheet/1.0")).toEqual({ kind: "plex", cel: { label: "1.0" } })
    expect(parse("#sheet/macro")).toEqual({ kind: "plex", cel: { label: "macro" } })
    expect(parse("#workers")).toEqual({ kind: "plex", cel: undefined })
    expect(parse("#workers/maestro")).toEqual({ kind: "plex", cel: { worker: "maestro" } })
    expect(parse("#system/workers")).toEqual({ kind: "plex", cel: undefined })
    expect(parse("#system/workers/0.1")).toEqual({ kind: "plex", cel: { label: "0.1" } })
    expect(hashOf(parse("#sheet/1.0")!)).toBe("#plex/1.0")
    expect(hashOf(parse("#system/workers")!)).toBe("#plex")
  })

  test("System keeps Settings, Memory and Design Kit; #cost/workers stays Usage", () => {
    expect(parse("#system")).toEqual({ kind: "system" })
    expect(parse("#system/settings")).toEqual({ kind: "system", tab: "settings" })
    expect(parse("#system/memory")).toEqual({ kind: "system", tab: "memory" })
    expect(parse("#system/design")).toEqual({ kind: "system", tab: "design" })
    expect(parse("#system/thread")).toEqual({ kind: "system", tab: "thread" })
    expect(parse("#system/bogus")).toBeUndefined()
    expect(parse("#cost/workers")).toEqual({ kind: "cost", span: "workers" })
  })
})
