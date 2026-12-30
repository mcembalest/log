import { describe, expect, test } from "bun:test"
import type { Config, Setting } from "./config"
import { docLink, nextPluginList, pluginCounts, pluginRows, pluginSettings, pluginSummary } from "./plugins"

const OPTIONS = { tweets: "Tweet cards", voice: "Voice inbox", scan: "Scan panel" }
const pluginsSetting = (value: string[]): Setting => ({
  path: "system.plugins",
  group: "system",
  label: "Plugins",
  help: "",
  type: "list",
  value,
  default: Object.keys(OPTIONS),
  options: OPTIONS,
  applies: "restart",
})
const liveMax: Setting = { path: "tweets.max", group: "system", label: "Cards", help: "Most per message.", type: "number", value: 4, default: 4, min: 1, max: 10 }

const base = (over: Partial<Config> = {}, value = ["tweets", "voice", "scan"]): Config => ({
  groups: [],
  settings: [pluginsSetting(value)],
  generations: [],
  watchers: [],
  picks: {} as Config["picks"],
  ...over,
})

const registered: Partial<Config> = {
  plugins: [
    { name: "tweets", required: false, kind: "standard", description: "Tweet cards in threads", ui: { label: "Tweet cards" }, docThread: 42, settings: ["tweets.max"] },
    { name: "mine", required: true, kind: "local", docThread: "personal", settings: ["mine.mode"] },
    { name: "voice", required: false, settings: [] },
  ],
  pluginSchemas: {
    tweets: { "tweets.max": { type: "number", label: "Cards", help: "Most per message.", default: 4, min: 1, max: 10 } },
    mine: { "mine.mode": { type: "choice", label: "Mode", help: "How it runs.", default: "quiet", options: { quiet: "Quietly", loud: "Out loud" }, applies: "restart" } },
  },
  pluginStatuses: [
    { name: "tweets", ok: true, extensions: [] },
    { name: "mine", ok: true, extensions: [] },
    { name: "voice", ok: false, error: "no key", extensions: [] },
  ],
}

describe("docLink", () => {
  test("links numeric threads only", () => {
    expect(docLink(42)).toBe("#artifact/42")
    expect(docLink("17")).toBe("#artifact/17")
    expect(docLink("personal")).toBeUndefined()
    expect(docLink(undefined)).toBeUndefined()
    expect(docLink(0)).toBeUndefined()
  })
})

describe("pluginRows", () => {
  test("prefers registered manifests, with status, kind, required and doc link", () => {
    const rows = pluginRows(base(registered))
    expect(rows.map((r) => r.name)).toEqual(["tweets", "mine", "voice"])
    expect(rows[0]).toMatchObject({ label: "Tweet cards", kind: "standard", required: false, toggleable: true, doc: "#artifact/42", status: { ok: true } })
    expect(rows[1]).toMatchObject({ label: "mine", kind: "local", required: true, on: true, toggleable: false })
    expect(rows[1].doc).toBeUndefined()
    expect(rows[2].status).toEqual({ ok: false, error: "no key" })
  })

  test("a registered plugin outside system.plugins' options gets no switch", () => {
    const rows = pluginRows(base({ plugins: [{ name: "mcp", required: false, settings: [] }] }))
    expect(rows[0].toggleable).toBe(false)
    expect(rows[0].on).toBe(true)
  })

  test("falls back to the activity snapshot's plugins without manifests", () => {
    const c = base({
      activity: {
        mutedRooms: [], mutedThreads: [], activeWatchers: 0, totalWatchers: 0, runs7d: 0, tree: [],
        nightly: { on: false, time: "03:00", model: "", account: "", jobs: [] },
        plugins: [{ id: "tweets", label: "Tweet cards", on: false }, { id: "voice", label: "Voice inbox", on: true }],
      },
    })
    const rows = pluginRows(c)
    expect(rows.map((r) => [r.name, r.label, r.on, r.toggleable])).toEqual([["tweets", "Tweet cards", false, true], ["voice", "Voice inbox", true, true]])
    expect(pluginRows(base())).toEqual([])
  })
})

describe("nextPluginList", () => {
  test("adds and removes in option order, only for names system.plugins accepts", () => {
    const c = base({}, ["scan"])
    expect(nextPluginList(c, "tweets", true)).toEqual(["tweets", "scan"])
    expect(nextPluginList(c, "scan", false)).toEqual([])
    expect(nextPluginList(c, "mcp", true)).toBeUndefined()
    expect(nextPluginList(base({ settings: [] }), "tweets", true)).toBeUndefined()
  })
})

describe("pluginSettings", () => {
  test("live control when the config knows the path, read-only declaration otherwise", () => {
    const c = base({ ...registered, settings: [pluginsSetting(["tweets"]), liveMax] })
    const tweets = pluginSettings(c, "tweets")
    expect(tweets).toHaveLength(1)
    expect("live" in tweets[0] && tweets[0].live.path).toBe("tweets.max")
    const mine = pluginSettings(c, "mine")
    expect(mine).toEqual([{ path: "mine.mode", declared: { label: "Mode", help: "How it runs.", type: "choice", default: "Quietly", applies: "restart" } }])
    expect(pluginSettings(c, "voice")).toEqual([])
  })

  test("a manifest setting without a declaration still renders, never crashes", () => {
    const c = base({ plugins: [{ name: "x", required: false, settings: ["x.y"] }] })
    expect(pluginSettings(c, "x")).toEqual([{ path: "x.y", declared: { label: "x.y", help: "", type: "unknown", default: "Not set" } }])
  })
})

describe("counts", () => {
  test("active follows live status when given, else on", () => {
    expect(pluginCounts(base(registered))).toEqual({ registered: 3, active: 2, failed: 1 })
    expect(pluginSummary(base(registered))).toBe("2/3 active · 1 failed")
    expect(pluginSummary(base())).toBe("None registered")
  })
})
