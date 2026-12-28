import { describe, expect, test } from "bun:test"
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
