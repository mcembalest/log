import { describe, expect, test } from "bun:test"
import * as React from "react"
import { isValidElement, type ReactElement, type ReactNode } from "react"
import {
  ContextTreemap,
  makeTileRef,
  nextFocusRequest,
  resolveTile,
  type ContextData,
  type ContextItem,
  type ContextPart,
  type FocusRequest,
} from "./ContextPanels"

// ---- Minimal synchronous hook host (no DOM library in this repo; see CongestionQueues.test.tsx) ----
// Renders one stateful component by installing a tiny hooks dispatcher, expands the element tree like
// CongestionQueues.test.tsx does (keeping text), runs effects and callback refs, and re-renders on setState.

type AnyProps = Record<string, unknown>
interface RenderedNode {
  tag: string
  props: AnyProps
  parent: RenderedNode | null
  children: RenderedNode[]
  text: string
}

type Deps = readonly unknown[] | undefined
const depsChanged = (a: Deps, b: Deps) => !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]))

const internals = (React as unknown as Record<string, { H: unknown }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE

class HookHost<P extends object> {
  private slots: unknown[] = []
  private i = 0
  private pending: Array<() => void> = []
  private calledRefs = new Set<unknown>()
  private dirty = false
  tree: RenderedNode | null = null
  private comp: (props: P) => ReactNode
  private props: P

  constructor(comp: (props: P) => ReactNode, props: P) {
    this.comp = comp
    this.props = props
    this.flush(true)
  }

  rerender(props: P) {
    this.props = props
    this.flush(true)
  }

  act(fn: () => void) {
    fn()
    this.flush(false)
  }

  private slot<T>(init: () => T): { v: T } {
    const idx = this.i++
    if (!(idx in this.slots)) this.slots[idx] = { v: init() }
    return this.slots[idx] as { v: T }
  }

  private dispatcher() {
    const memo = <T,>(fn: () => T, deps: Deps): T => {
      const s = this.slot<{ value: T; deps: Deps } | null>(() => null)
      if (!s.v || depsChanged(s.v.deps, deps)) s.v = { value: fn(), deps }
      return s.v.value
    }
    const effect = (fn: () => void | (() => void), deps: Deps) => {
      const s = this.slot<{ deps: Deps; cleanup?: void | (() => void) } | null>(() => null)
      if (s.v && !depsChanged(s.v.deps, deps)) return
      const prev = s.v
      s.v = { deps }
      this.pending.push(() => {
        if (prev?.cleanup) prev.cleanup()
        s.v!.cleanup = fn()
      })
    }
    return {
      useState: <T,>(init: T | (() => T)) => {
        const s = this.slot<T>(() => (typeof init === "function" ? (init as () => T)() : init))
        const set = (u: T | ((cur: T) => T)) => {
          const next = typeof u === "function" ? (u as (cur: T) => T)(s.v) : u
          if (!Object.is(next, s.v)) {
            s.v = next
            this.dirty = true
          }
        }
        return [s.v, set]
      },
      useRef: <T,>(init: T) => this.slot(() => ({ current: init })).v,
      useMemo: memo,
      useCallback: <T,>(fn: T, deps: Deps) => memo(() => fn, deps),
      useEffect: effect,
      useLayoutEffect: effect,
      useInsertionEffect: effect,
    }
  }

  private flush(force: boolean) {
    for (let guard = 0; force || this.dirty; guard++) {
      if (guard > 25) throw new Error("render loop")
      force = false
      this.dirty = false
      this.i = 0
      this.pending = []
      const prev = internals.H
      internals.H = this.dispatcher()
      try {
        this.tree = expand(this.comp(this.props), null)[0] ?? null
      } finally {
        internals.H = prev
      }
      for (const run of this.pending) run()
      if (this.tree) this.attachRefs(this.tree)
    }
  }

  private attachRefs(node: RenderedNode) {
    const r = node.props.ref
    if (typeof r === "function" && !this.calledRefs.has(r)) {
      this.calledRefs.add(r)
      r({ clientWidth: 900 })
    }
    node.children.forEach((c) => this.attachRefs(c))
  }
}

function expand(node: ReactNode, parent: RenderedNode | null): RenderedNode[] {
  if (node == null || typeof node === "boolean") return []
  if (typeof node === "string" || typeof node === "number") return [{ tag: "#text", props: {}, parent, children: [], text: String(node) }]
  if (Array.isArray(node)) return node.flatMap((child) => expand(child, parent))
  if (!isValidElement(node)) return []
  const el = node as ReactElement<AnyProps>
  if (typeof el.type === "function") return expand((el.type as (props: AnyProps) => ReactNode)(el.props), parent)
  if (typeof el.type !== "string") return expand(el.props.children as ReactNode, parent)
  const rendered: RenderedNode = { tag: el.type.toLowerCase(), props: el.props, parent, children: [], text: "" }
  rendered.children = expand(el.props.children as ReactNode, rendered)
  rendered.text = rendered.children.map((c) => c.text).join("")
  return [rendered]
}

function findAll(root: RenderedNode | null, pred: (n: RenderedNode) => boolean, out: RenderedNode[] = []): RenderedNode[] {
  if (!root) return out
  if (pred(root)) out.push(root)
  root.children.forEach((c) => findAll(c, pred, out))
  return out
}
const find = (root: RenderedNode | null, pred: (n: RenderedNode) => boolean) => findAll(root, pred)[0] ?? null
const inspector = (h: HookHost<TreemapProps>) => find(h.tree, (n) => n.props["data-context-inspector"] === true)
const tile = (h: HookHost<TreemapProps>, aria: string) => {
  const hits = findAll(h.tree, (n) => n.props["data-context-tile"] === true && n.props["aria-label"] === aria)
  expect(hits.length).toBe(1)
  return hits[0]
}
const buttonText = (root: RenderedNode | null, text: string) => findAll(root, (n) => n.tag === "button" && n.text.trim() === text)
const click = (h: HookHost<TreemapProps>, n: RenderedNode) => h.act(() => (n.props.onClick as () => void)())

// ---- Fixtures ----
;(globalThis as Record<string, unknown>).ResizeObserver ??= class {
  observe() {}
  disconnect() {}
}

const mem = (topic: string, label: string, text: string, tokens: number): ContextItem => ({ label, tokens, text, source: { kind: "memory", topic } })
const ALPHA = mem("alpha", "Notes", "alpha body", 120)
const BETA = mem("beta", "Notes", "beta body", 80)

function snap(memItems: ContextItem[], convItems: ContextItem[] = [{ label: "user: hi", tokens: 150, text: "hi" }]): ContextData {
  const part = (key: string, group: ContextPart["group"], label: string, items: ContextItem[]): ContextPart => ({
    key,
    group,
    label,
    tokens: items.reduce((s, x) => s + x.tokens, 0),
    n: items.length,
    items,
  })
  return {
    now: 1000,
    estimated: 1000,
    compactAt: 8000,
    limit: 10000,
    parts: [part("memory", "rules", "Pinned memory", memItems), part("conversation", "conversation", "Conversation", convItems)],
    calls: [],
  }
}

type TreemapProps = Parameters<typeof ContextTreemap>[0]
function mount(d: ContextData, extra: Partial<TreemapProps> = {}) {
  const opened: string[] = []
  const pins: Array<[string, boolean]> = []
  const base = { pinnedSet: new Set<string>(), onOpenTopic: (t: string) => opened.push(t), onPin: (t: string, p: boolean) => pins.push([t, p]) }
  let props: TreemapProps = { d, ...base, ...extra }
  const host = new HookHost<TreemapProps>(ContextTreemap, props)
  const update = (next: Partial<TreemapProps>) => {
    props = { ...props, ...next }
    host.rerender(props)
  }
  return { host, opened, pins, update }
}

// ---- Pure resolver ----
describe("resolveTile identity", () => {
  test("same label, different memory topic never matches; disappearance returns null", () => {
    const d0 = snap([ALPHA, BETA])
    const ref = makeTileRef(d0.parts[0], 0)
    expect(ref.source).toBe("memory:alpha")
    expect(resolveTile(d0, ref)?.item).toBe(ALPHA)
    // Beta now sits at Alpha's old index with the same label — and even the same text.
    expect(resolveTile(snap([BETA]), ref)).toBeNull()
    expect(resolveTile(snap([mem("beta", "Notes", "alpha body", 120)]), ref)).toBeNull()
    // A source-less block with the same label/text never stands in for a sourced one.
    expect(resolveTile(snap([{ label: "Notes", tokens: 120, text: "alpha body" }]), ref)).toBeNull()
  })

  test("reorder follows the topic, and an edited single-block topic still resolves to that topic", () => {
    const ref = makeTileRef(snap([ALPHA, BETA]).parts[0], 0)
    const reordered = resolveTile(snap([BETA, ALPHA]), ref)
    expect(reordered?.item).toBe(ALPHA)
    expect(reordered?.itemIdx).toBe(1)
    const edited = mem("alpha", "Notes (edited)", "alpha body v2", 130)
    expect(resolveTile(snap([BETA, edited]), ref)?.item).toBe(edited)
  })

  test("source-less blocks: reorder follows exact text; disappearance never falls back by index", () => {
    const first = { label: "user", tokens: 50, text: "first" }
    const second = { label: "assistant", tokens: 40, text: "second" }
    const third = { label: "user", tokens: 30, text: "third" }
    const d0 = snap([ALPHA], [first, second, third])
    const ref = makeTileRef(d0.parts[1], 2)
    expect(ref.source).toBeNull()
    expect(resolveTile(snap([ALPHA], [third, first, second]), ref)?.item).toBe(third)
    // "third" is gone: neither index 2 nor the remaining same-label "user" block may be retargeted.
    expect(resolveTile(snap([ALPHA], [first, second, { label: "tool", tokens: 10, text: "x" }]), ref)).toBeNull()
    expect(resolveTile(snap([ALPHA], [first, second]), ref)).toBeNull()
    // A sourced block with matching label/text never stands in for a source-less one.
    expect(resolveTile(snap([ALPHA], [first, mem("t", "user", "third", 30)]), ref)).toBeNull()
  })

  test("identical duplicate blocks are distinguished by occurrence; the rest bucket is its own identity", () => {
    const dup = { label: "ok", tokens: 5, text: "ok" }
    const d0 = snap([ALPHA], [dup, { ...dup }])
    const ref1 = makeTileRef(d0.parts[1], 1)
    expect(ref1.occ).toBe(1)
    expect(resolveTile(d0, ref1)?.itemIdx).toBe(1)

    const rest = (n: number): ContextItem => ({ label: `${n} smaller ones`, tokens: n, text: `${n} items`, rest: true })
    const restRef = makeTileRef(snap([ALPHA], [dup, rest(3)]).parts[1], 1)
    expect(resolveTile(snap([ALPHA], [rest(4), dup]), restRef)?.item.label).toBe("4 smaller ones")
    expect(resolveTile(snap([ALPHA], [dup, { label: "3 smaller ones", tokens: 3, text: "3 items" }]), restRef)).toBeNull()
  })

  test("focus requests are distinct per jump, even to the same part", () => {
    const a = nextFocusRequest(null, "memory")
    const b = nextFocusRequest(a, "memory")
    expect(a.partKey).toBe("memory")
    expect(b.partKey).toBe("memory")
    expect(b.nonce).not.toBe(a.nonce)
  })
})

// ---- Rendered ContextTreemap ----
describe("ContextTreemap locked inspector across live refreshes", () => {
  test("locked topic removed while a same-label topic takes its index: explicit unavailable state, no actions on the neighbor", () => {
    const { host, opened, pins, update } = mount(snap([ALPHA, BETA]))
    click(host, tile(host, "Pinned memory: Notes (120 tokens)"))
    expect(inspector(host)!.text).toContain("Memory topic · alpha")

    update({ d: snap([BETA]) })
    const insp = inspector(host)!
    const unavailable = find(insp, (n) => n.props["data-context-unavailable"] === true)
    expect(unavailable).not.toBeNull()
    expect(unavailable!.text).toContain("Notes")
    expect(unavailable!.text).toContain("Memory topic · alpha")
    expect(unavailable!.text).toContain("no longer in live context")
    expect(insp.text).not.toContain("beta")
    for (const label of ["Open topic", "Pin", "Unpin", "Copy"]) expect(buttonText(insp, label)).toEqual([])
    expect(opened).toEqual([])
    expect(pins).toEqual([])

    click(host, buttonText(insp, "Clear selection")[0])
    expect(find(inspector(host), (n) => n.props["data-context-unavailable"] === true)).toBeNull()
    expect(inspector(host)!.text).toContain("Inspect any context block")
  })

  test("reorder keeps Alpha locked and Open topic / Pin / Unpin act on Alpha, never Beta", () => {
    const { host, opened, pins, update } = mount(snap([ALPHA, BETA]))
    click(host, tile(host, "Pinned memory: Notes (120 tokens)"))

    update({ d: snap([BETA, ALPHA]) })
    let insp = inspector(host)!
    expect(insp.text).toContain("Locked")
    expect(insp.text).toContain("Memory topic · alpha")
    click(host, buttonText(insp, "Open topic")[0])
    click(host, buttonText(insp, "Pin")[0])

    update({ d: snap([BETA, ALPHA]), pinnedSet: new Set(["alpha"]) })
    insp = inspector(host)!
    click(host, buttonText(insp, "Unpin")[0])

    expect(opened).toEqual(["alpha"])
    expect(pins).toEqual([
      ["alpha", true],
      ["alpha", false],
    ])
  })

  test("source-less tile reorder follows the block; disappearance shows unavailable instead of the neighbor", () => {
    const first = { label: "user: first", tokens: 50, text: "first body" }
    const second = { label: "user: second", tokens: 40, text: "second body" }
    const { host, update } = mount(snap([ALPHA], [first, second]))
    click(host, tile(host, "Conversation: user: second (40 tokens)"))

    update({ d: snap([ALPHA], [second, first]) })
    expect(inspector(host)!.text).toContain("second body")

    update({ d: snap([ALPHA], [first]) })
    const insp = inspector(host)!
    expect(find(insp, (n) => n.props["data-context-unavailable"] === true)!.text).toContain("user: second")
    expect(insp.text).not.toContain("first body")
    expect(buttonText(insp, "Copy")).toEqual([])
  })

  test("focusPartKey jump, then manual selection, survives d.parts refresh; a new jump re-focuses", () => {
    const conv = [{ label: "user: hi", tokens: 150, text: "hi there" }]
    // Same entrypoint contract as MemoryNav.jumpToPart: each jump is a fresh nextFocusRequest.
    let focus: FocusRequest = nextFocusRequest(null, "memory")
    const { host, update } = mount(snap([ALPHA, BETA], conv), { focusPartKey: focus.partKey, focusNonce: focus.nonce })
    expect(inspector(host)!.text).toContain("Memory topic · alpha")

    click(host, tile(host, "Conversation: user: hi (150 tokens)"))
    expect(inspector(host)!.text).toContain("hi there")

    // Live refresh: new parts array, same focus request — manual lock must stay.
    update({ d: snap([ALPHA, BETA], conv.map((x) => ({ ...x }))) })
    expect(inspector(host)!.text).toContain("hi there")
    expect(inspector(host)!.text).toContain("Locked")
    expect(inspector(host)!.text).not.toContain("Memory topic · alpha")

    // Jumping to the same part again is a new request and does re-focus it.
    focus = nextFocusRequest(focus, "memory")
    update({ focusPartKey: focus.partKey, focusNonce: focus.nonce })
    expect(inspector(host)!.text).toContain("Memory topic · alpha")
  })
})
