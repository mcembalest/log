import { describe, expect, test } from "bun:test"
import type { ExplorerData, ExplorerThread } from "@/components/explorer/types"
import { crumbOf, ledgerRows, messageGrid, movedTo, openLoops, partnersOf, withPlacedOrder } from "./thread-ledger"

const thread = (id: number, home: number | null, more: Partial<ExplorerThread> = {}): ExplorerThread => ({
  id, title: `t${id}`, home, room: false, todos: [], asks: 0, keys: 0, jobs: { n: 0, usd: 0 }, usd: 0, turns: 0, lastAt: null, spark: [], said: 0, knows: [], ...more,
})
const data = (threads: ExplorerThread[]): ExplorerData => ({ since: 0, days: 7, threads, edges: [], topics: 0, knowledge: [] })

describe("thread ledger", () => {
  test("crumbs name the folders between Main and the thread, and survive a loop", () => {
    const list = [thread(1, null), thread(2, 1), thread(3, 2), thread(4, 3), thread(8, 9), thread(9, 8)]
    const byId = new Map(list.map((t) => [t.id, t]))
    expect(crumbOf(byId.get(4)!, byId)).toBe("t2 › t3")
    expect(crumbOf(byId.get(1)!, byId)).toBe("")
    expect(crumbOf(byId.get(8)!, byId)).toBe("t9")
  })

  test("sorts by the chosen column, counts jobs as spend, hides quiet threads until searched", () => {
    const d = data([thread(1, null, { turns: 9, usd: 1 }), thread(2, 1, { turns: 3, usd: 1, jobs: { n: 1, usd: 5 } }), thread(3, 1)])
    expect(ledgerRows(d, "turns").map((r) => r.thread.id)).toEqual([1, 2])
    expect(ledgerRows(d, "spend").map((r) => r.thread.id)).toEqual([2, 1])
    expect(ledgerRows(d, "turns", "T3").map((r) => r.thread.id)).toEqual([3])
  })

  test("partners add both directions and ignore self-mail", () => {
    const edges = [{ from: 1, to: 2, n: 3 }, { from: 2, to: 1, n: 4 }, { from: 1, to: 3, n: 5 }, { from: 1, to: 1, n: 90 }]
    expect(partnersOf(edges, 1)).toEqual([{ id: 2, sent: 3, received: 4 }, { id: 3, sent: 5, received: 0 }])
  })

  test("the grid keeps every count, seats partners together and says what it left out", () => {
    const edges = [{ from: 1, to: 4, n: 10 }, { from: 4, to: 1, n: 8 }, { from: 2, to: 3, n: 9 }, { from: 3, to: 2, n: 7 }, { from: 5, to: 1, n: 1 }]
    const g = messageGrid(edges, 4)
    expect([...g.ids].sort()).toEqual([1, 2, 3, 4])
    expect(Math.abs(g.ids.indexOf(1) - g.ids.indexOf(4))).toBe(1)
    expect(Math.abs(g.ids.indexOf(2) - g.ids.indexOf(3))).toBe(1)
    expect([g.count(1, 4), g.count(4, 1), g.max, g.shown, g.total]).toEqual([10, 8, 10, 34, 35])
    expect(messageGrid([]).ids).toEqual([])
  })

  test("a hand-made order holds as threads come and go", () => {
    expect(movedTo([1, 2, 3, 4], 4, 1)).toEqual([1, 4, 2, 3])
    expect(movedTo([1, 2, 3], 1, 9)).toEqual([2, 3, 1])
    expect(withPlacedOrder([1, 2, 3], [])).toEqual([1, 2, 3])
    expect(withPlacedOrder([1, 2, 3, 5], [3, 9, 1, 2])).toEqual([3, 5, 1, 2])
    expect(withPlacedOrder([7, 1, 2], [2, 1, 2])).toEqual([7, 2, 1])
  })

  test("open loops: notes first, then unpublished edits, then waits; nothing else", () => {
    const d = data([thread(1, null, { waits: ["k"] }), thread(2, 1), thread(3, 1), thread(4, 1, { turns: 50 })])
    const shares = new Map([[2, { id: 2, live: 3, newest: 5 }], [3, { id: 3, live: 1, newest: 1, open: 2 }], [4, { id: 4, live: 2, newest: 2 }]])
    expect(openLoops(d, shares).map((l) => [l.id, l.notes, l.behind, l.waits.length])).toEqual([[3, 2, 0, 0], [2, 0, 2, 0], [1, 0, 0, 1]])
  })
})
