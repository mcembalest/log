import { describe, expect, test } from "bun:test"
import { resolveTodosThreadTarget } from "./TodosThreadPane"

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
