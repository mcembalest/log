import { describe, expect, test } from "bun:test"
import { resolveTodosThreadTarget } from "./TodosThreadPane"
import { badgeItemsOf } from "../TodosList"
import type { Todo } from "../TodoModal"

describe("resolveTodosThreadTarget", () => {
  test("defaults to the Todos organ thread on global boundary", () => {
    expect(resolveTodosThreadTarget({ todosId: 16694, roomId: null, target: "todos" })).toBe(16694)
    expect(resolveTodosThreadTarget({ todosId: 16694, roomId: null, target: "room" })).toBe(16694)
  })

  test("switches to the zoomed room thread when target is room", () => {
    expect(resolveTodosThreadTarget({ todosId: 16694, roomId: 289677, target: "room" })).toBe(289677)
    expect(resolveTodosThreadTarget({ todosId: 16694, roomId: 289677, target: "todos" })).toBe(16694)
  })

  test("falls back to Todos thread for invalid or MAIN room ids", () => {
    expect(resolveTodosThreadTarget({ todosId: 16694, roomId: 1, target: "room" })).toBe(16694)
    expect(resolveTodosThreadTarget({ todosId: 16694, roomId: 0, target: "room" })).toBe(16694)
    expect(resolveTodosThreadTarget({ todosId: 16694, roomId: -5, target: "room" })).toBe(16694)
  })
})

describe("badgeItemsOf", () => {
  test("returns exact unparked open gates plus deduped overdue open todos", () => {
    const now = Date.UTC(2026, 11, 29, 17, 0, 0)
    const todos: Todo[] = [
      { id: "providers", text: "OpenAI auth", status: "active", gate: "Pick auth?", choices: ["A", "B"], due: "2026-12-20" },
      { id: "austria", text: "Austria", status: "pending", gate: "Ready?", parked: true },
      { id: "answered", text: "Answered", status: "active", gate: "Pick?", pending: { text: "A", at: now } },
      { id: "late", text: "Overdue item", status: "active", due: "2026-12-28" },
      { id: "done-late", text: "Done overdue", status: "done", due: "2026-12-20", gate: "Old?" },
      { id: "lox", text: "Lox", status: "active", who: "max" },
    ]
    expect(badgeItemsOf(todos, now).map((t) => t.id)).toEqual(["providers", "late"])
  })
})
