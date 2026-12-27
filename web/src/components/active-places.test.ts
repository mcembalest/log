import { describe, expect, test } from "bun:test"
import { rankActivePlaces, resolvePlace, trailToMember, type PlaceArtifact, type PlaceRoom, type PlaceTodo } from "../lib/active-places"

const ROOMS: PlaceRoom[] = [
  { id: 1, title: "Main chat", updatedAt: 100 },
  { id: 100, title: "Log", home: 1, updatedAt: 500 },
  { id: 200, title: "AP", home: 1, updatedAt: 300 },
  { id: 210, title: "APlang", home: 200, updatedAt: 400 },
  { id: 900, title: "Archive", home: 1, updatedAt: 9999 },
]

const ARTIFACTS: PlaceArtifact[] = [
  { id: 101, title: "UI", updatedAt: 900, home: 100 },
  { id: 102, title: "Mesh", updatedAt: 850, home: 100 },
  { id: 211, title: "Spec", updatedAt: 700, home: 210 },
  { id: 901, title: "Old Draft", updatedAt: 99999, home: 900 },
]

const TODOS: PlaceTodo[] = [
  { status: "active", owner: "101" },
  { status: "pending", owner: "102" },
  { status: "active", owner: "211" },
  { status: "done", owner: "901" },
]

describe("trailToMember", () => {
  test("resolves nested room and artifact trails from root", () => {
    expect(trailToMember(100, ARTIFACTS, ROOMS, 1)).toEqual([100])
    expect(trailToMember(101, ARTIFACTS, ROOMS, 1)).toEqual([100, 101])
    expect(trailToMember(211, ARTIFACTS, ROOMS, 1)).toEqual([200, 210, 211])
    expect(trailToMember(1, ARTIFACTS, ROOMS, 1)).toEqual([])
    expect(trailToMember(999999, ARTIFACTS, ROOMS, 1)).toBeNull()
  })
})

describe("resolvePlace", () => {
  test("classifies main, rooms, artifacts, and fallback labels", () => {
    expect(resolvePlace(1, ARTIFACTS, ROOMS)).toEqual({ id: 1, label: "Main", kind: "main" })
    expect(resolvePlace(100, ARTIFACTS, ROOMS)).toEqual({
      id: 100,
      label: "Log",
      kind: "room",
      roomId: 100,
      roomLabel: "Log",
    })
    expect(resolvePlace(101, ARTIFACTS, ROOMS)).toEqual({
      id: 101,
      label: "UI",
      kind: "artifact",
      roomId: 100,
      roomLabel: "Log",
    })
    expect(resolvePlace(777, ARTIFACTS, ROOMS, "Custom")).toEqual({
      id: 777,
      label: "Custom",
      kind: "artifact",
    })
  })
})

describe("rankActivePlaces", () => {
  test("excludes Archive, rolls up child todos/recency onto rooms, and orders by activity", () => {
    const res = rankActivePlaces(TODOS, ARTIFACTS, ROOMS)
    expect(res.rooms.map((r) => r.title)).not.toContain("Archive")
    expect(res.artifacts.map((a) => a.title)).not.toContain("Old Draft")

    // Log has 2 open todos and updatedAt 900 -> first room
    expect(res.rooms[0]).toMatchObject({ id: 100, title: "Log", openTodos: 2, updatedAt: 900 })
    // APlang has 1 open todo and updatedAt 700 -> second room
    expect(res.rooms[1]).toMatchObject({ id: 210, title: "APlang", openTodos: 1, updatedAt: 700 })
    // Artifacts ordered by updatedAt descending
    expect(res.artifacts.map((a) => a.id)).toEqual([101, 102, 211])
  })
})
