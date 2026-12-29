import { describe, expect, test } from "bun:test"
import {
  isTodosToposShellModal,
  isToposFaceModal,
  rememberedHashForModal,
  resolveRememberedTodosTopos,
  resolveTodosSidebarFace,
} from "@/lib/todos-topos-state"

describe("todos-topos-state", () => {
  test("recognizes todos and topos shell modals (excluding standalone files)", () => {
    expect(isTodosToposShellModal({ kind: "todos" })).toBe(true)
    expect(isTodosToposShellModal({ kind: "todos", roomId: 289677 })).toBe(true)
    expect(isTodosToposShellModal({ kind: "topos", tab: "organigram" })).toBe(true)
    expect(isTodosToposShellModal({ kind: "topos", tab: "timeweave" })).toBe(true)
    expect(isTodosToposShellModal({ kind: "topos", tab: "timewire" })).toBe(true)
    expect(isTodosToposShellModal({ kind: "topos", tab: "organigram", roomId: 289677 })).toBe(true)
    expect(isTodosToposShellModal({ kind: "topos", tab: "files" })).toBe(false)
    expect(isTodosToposShellModal({ kind: "artifacts" })).toBe(false)
    expect(isTodosToposShellModal({ kind: "cost" })).toBe(false)
    expect(isToposFaceModal({ kind: "topos", tab: "timeweave" })).toBe(true)
    expect(isToposFaceModal({ kind: "topos", tab: "timewire" })).toBe(true)
    expect(isToposFaceModal({ kind: "todos" })).toBe(false)
  })

  test("retains last topos/todos hash and restores exact modal target", () => {
    expect(rememberedHashForModal({ kind: "topos", tab: "organigram" })).toBe("#topos/organigram")
    expect(rememberedHashForModal({ kind: "topos", tab: "timeweave" })).toBe("#topos/timeweave")
    expect(rememberedHashForModal({ kind: "topos", tab: "timewire" })).toBe("#topos/timewire")
    expect(rememberedHashForModal({ kind: "topos", tab: "organigram", roomId: 289677 })).toBe("#topos/room/289677")
    expect(rememberedHashForModal({ kind: "todos", roomId: 289677 })).toBe("#todos/room/289677")
    expect(rememberedHashForModal({ kind: "artifacts" })).toBeUndefined()
    expect(rememberedHashForModal({ kind: "cost" })).toBeUndefined()

    expect(resolveRememberedTodosTopos("#topos/organigram")).toEqual({ kind: "topos", tab: "organigram" })
    expect(resolveRememberedTodosTopos("#topos/timeweave")).toEqual({ kind: "topos", tab: "timeweave" })
    expect(resolveRememberedTodosTopos("#topos/timeline")).toEqual({ kind: "topos", tab: "timeweave" })
    expect(resolveRememberedTodosTopos("#topos/timewire")).toEqual({ kind: "topos", tab: "timewire" })
    expect(resolveRememberedTodosTopos("#topos/room/289677")).toEqual({ kind: "topos", tab: "organigram", roomId: 289677 })
    expect(resolveRememberedTodosTopos("#todos/room/289677")).toEqual({ kind: "todos", roomId: 289677 })
    expect(resolveRememberedTodosTopos("#files")).toEqual({ kind: "todos" })
    expect(resolveRememberedTodosTopos(undefined)).toEqual({ kind: "todos" })
  })

  test("sidebar button retains topos face when viewing Files, Usage, System, or Main chat", () => {
    expect(resolveTodosSidebarFace(undefined, "#topos/organigram")).toBe("topos")
    expect(resolveTodosSidebarFace({ kind: "artifacts" }, "#topos/timeline")).toBe("topos")
    expect(resolveTodosSidebarFace({ kind: "cost" }, "#topos/room/289677")).toBe("topos")
    expect(resolveTodosSidebarFace({ kind: "system" }, "#todos/room/289677")).toBe("todos")
    expect(resolveTodosSidebarFace({ kind: "todos" }, "#topos/organigram")).toBe("todos")
    expect(resolveTodosSidebarFace({ kind: "topos", tab: "organigram" }, "#todos")).toBe("topos")
  })
})
