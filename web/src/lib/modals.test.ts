import assert from "node:assert/strict"
import test from "node:test"
import { addressMap } from "../../../files/address.ts"
import {
  normalizeThreadAddress,
  parseThreadHash,
  parseThreadTarget,
  resolveThreadAddress,
  threadHashOf,
} from "./thread-hash.ts"

test("#artifact/<id> and #thread/<id> stay 100% compatible as { kind: 'artifact', id }", () => {
  assert.deepEqual(parseThreadHash("#artifact/123"), { kind: "artifact", id: 123 })
  assert.deepEqual(parseThreadHash("#thread/123"), { kind: "artifact", id: 123 })
  assert.equal(threadHashOf({ kind: "artifact", id: 123 }), "#artifact/123")
  assert.equal(parseThreadHash("#artifact/0"), undefined)
  assert.equal(parseThreadHash("#thread/0"), undefined)
  assert.equal(parseThreadHash("#artifact/"), undefined)
  assert.equal(parseThreadHash("#thread/"), undefined)
  assert.equal(parseThreadHash("#thread/%E0%A4%A"), undefined)
})

test("#artifact/<slug> and #thread/<slug> parse canonical hierarchical path slugs without truncating", () => {
  assert.deepEqual(parseThreadHash("#artifact/log-room/ui"), { kind: "thread", address: "log-room/ui" })
  assert.deepEqual(parseThreadHash("#thread/log-room/ui"), { kind: "thread", address: "log-room/ui" })
  assert.deepEqual(parseThreadHash("#thread/main"), { kind: "thread", address: "main" })
  assert.deepEqual(parseThreadHash("#thread/Main/Log%20Room/UI"), { kind: "thread", address: "log-room/ui" })
  assert.deepEqual(parseThreadHash("#artifact/%2FLog%20Room%2FUI%2F"), { kind: "thread", address: "log-room/ui" })
  assert.equal(threadHashOf({ kind: "thread", address: "log-room/ui" }), "#thread/log-room/ui")

  const longSeg = "a".repeat(48) + "-502"
  assert.deepEqual(parseThreadTarget(`research/${longSeg}`), { kind: "thread", address: `research/${longSeg}` })
  assert.equal(normalizeThreadAddress(`research/${longSeg}`), `research/${longSeg}`)
})

test("resolveThreadAddress matches exact canonical address from /api/rooms & /api/artifacts and rejects fuzzy/aliases/unknown", () => {
  const longTitle = "A Very Long Descriptive Thread Title That Definitely Exceeds Forty Eight Characters"
  const ix = {
    root: 1,
    rooms: [
      { id: 1, title: "Main chat", home: null },
      { id: 100, title: "Log Room", home: 1 },
      { id: 101, title: "UI", home: 100 },
    ],
    items: [
      { id: 201, title: "Paper Draft", home: 100 },
      { id: 501, title: longTitle, home: 100 },
      { id: 502, title: longTitle, home: 100 },
    ],
  }
  const at = addressMap(ix).byId
  const payload = {
    rooms: ix.rooms.map((r) => ({ ...r, address: at.get(r.id)! })),
    artifacts: ix.items.map((a) => ({ ...a, address: at.get(a.id)! })),
  }

  assert.equal(resolveThreadAddress("main", payload), 1)
  assert.equal(resolveThreadAddress("log-room", payload), 100)
  assert.equal(resolveThreadAddress("log-room/ui", payload), 101)
  assert.equal(resolveThreadAddress("/Main/Log Room/Paper Draft", payload), 201)
  assert.equal(resolveThreadAddress(at.get(501)!, payload), 501)
  assert.equal(resolveThreadAddress(at.get(502)!, payload), 502)

  // No fuzzy substring/prefix matching, no organ aliases, clean undefined fallback on unknown.
  assert.equal(resolveThreadAddress("Paper", payload), undefined)
  assert.equal(resolveThreadAddress("paper-draft", payload), undefined)
  assert.equal(resolveThreadAddress("core", payload), undefined)
  assert.equal(resolveThreadAddress("log-room/does-not-exist", payload), undefined)
  assert.equal(resolveThreadAddress("", payload), undefined)
})
