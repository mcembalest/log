import { describe, expect, test } from "bun:test"
import { ownerThreadUrls } from "./Thread"
import { resolveTodosThreadTarget } from "../todos/TodosThreadPane"

describe("OwnerThread controls", () => {
  test("point the Context button and the raw log at the owner's thread", () => {
    expect(ownerThreadUrls(16694)).toEqual({
      context: "/api/artifacts/16694/context",
      raw: "/api/artifacts/16694/raw",
    })
  })

  test("follow the Todos pane when it switches between the Todos and room threads", () => {
    const urlsFor = (target: "todos" | "room") =>
      ownerThreadUrls(resolveTodosThreadTarget({ todosId: 16694, roomId: 289677, target }))
    expect(urlsFor("todos")).toEqual({ context: "/api/artifacts/16694/context", raw: "/api/artifacts/16694/raw" })
    expect(urlsFor("room")).toEqual({ context: "/api/artifacts/289677/context", raw: "/api/artifacts/289677/raw" })
    expect(urlsFor("todos")).toEqual(ownerThreadUrls(16694))
  })
})
