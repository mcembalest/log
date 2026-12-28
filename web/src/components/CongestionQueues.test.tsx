import { describe, expect, test } from "bun:test"
import { isValidElement, type ReactElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { CongestionQueues, OwnerQueueRow, type CongestionSnapshot } from "./CongestionQueues"

type AnyProps = Record<string, unknown>

interface RenderedNode {
  tag: string
  props: AnyProps
  parent: RenderedNode | null
  children: RenderedNode[]
}

const SNAPSHOT: CongestionSnapshot = {
  at: 1_760_000_000_000,
  summary: {
    owners: 2,
    blockedOwners: 1,
    activeOwners: 1,
    unownedActive: 0,
    queued: 1,
    oldestQueuedMs: 120_000,
    running: 1,
    awaitingDelivery: 2,
    oldestAwaitingDeliveryMs: 300_000,
    handoffAsks: 1,
    oldestHandoffAskMs: 90_000,
    review: "unknown",
  },
  owners: [
    {
      ownerKey: "thread:25243",
      ownerId: 25243,
      ownerLabel: "UI",
      unowned: false,
      state: "blocked",
      review: "unknown",
      queued: {
        count: 1,
        oldestWaitMs: 120_000,
        items: [{ id: "job-q1", stage: "queued", name: "build-check", outcome: "queued", outcomeClass: "unknown", ageMs: 120_000, attempts: 1, deliveryAttempts: 0 }],
      },
      running: {
        count: 1,
        oldestWaitMs: 45_000,
        items: [{ id: "job-r1", stage: "running", name: "preview", outcome: "running", outcomeClass: "active", ageMs: 45_000, attempts: 1, deliveryAttempts: 0 }],
      },
      awaitingDelivery: {
        count: 2,
        oldestWaitMs: 300_000,
        byOutcome: { success: 1, failed: 0, asking: 1, unknown: 0 },
        items: [{ id: "job-d1", stage: "awaiting_delivery", name: "deploy-gate", outcome: "asking", outcomeClass: "asking", ageMs: 300_000, attempts: 1, deliveryAttempts: 1, todo: "ui-coherence" }],
      },
      askingOpen: {
        count: 1,
        oldestWaitMs: 300_000,
        items: [{ id: "job-a1", stage: "asking", name: "deploy-gate", outcome: "asking", outcomeClass: "asking", ageMs: 300_000, attempts: 1, deliveryAttempts: 1, todo: "ui-coherence" }],
      },
      handoffAsks: {
        count: 1,
        oldestWaitMs: 90_000,
        items: [{ id: "ask-1", stage: "handoff_asks", name: "review-a11y", outcome: "asking", outcomeClass: "asking", ageMs: 90_000, attempts: 1, deliveryAttempts: 0 }],
      },
      blockers: [
        {
          id: "job-d1",
          stage: "awaiting_delivery",
          name: "deploy-gate",
          outcome: "asking",
          outcomeClass: "asking",
          ageMs: 300_000,
          reason: "waiting on user decision",
          action: "answer in Todos",
          attempts: 1,
          deliveryAttempts: 1,
        },
      ],
      oldestBlocker: {
        id: "job-d1",
        stage: "awaiting_delivery",
        name: "deploy-gate",
        outcome: "asking",
        outcomeClass: "asking",
        ageMs: 300_000,
        reason: "waiting on user decision",
        action: "answer in Todos",
        attempts: 1,
        deliveryAttempts: 1,
      },
    },
    {
      ownerKey: "thread:16703",
      ownerId: 16703,
      ownerLabel: "Artifacts",
      unowned: false,
      state: "active",
      review: "unknown",
      queued: { count: 0, oldestWaitMs: null, items: [] },
      running: { count: 1, oldestWaitMs: 10_000, items: [] },
      awaitingDelivery: { count: 0, oldestWaitMs: null, byOutcome: { success: 0, failed: 0, asking: 0, unknown: 0 }, items: [] },
      askingOpen: { count: 0, oldestWaitMs: null, items: [] },
      handoffAsks: { count: 0, oldestWaitMs: null, items: [] },
      blockers: [],
      oldestBlocker: null,
    },
  ],
}

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr", "path", "rect", "circle", "line", "polyline", "polygon"])

function findNestedInteractiveHtml(html: string): string[] {
  const stack: Array<{ tag: string; interactive: boolean }> = []
  const violations: string[] = []
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>/g
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(html)) !== null) {
    const raw = match[0]
    const tag = match[1].toLowerCase()
    const attrs = match[2] ?? ""
    const selfClosing = match[3] === "/" || VOID_TAGS.has(tag)
    if (raw.startsWith("</")) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.splice(i)
          break
        }
      }
      continue
    }
    const isRoleButton = /\brole\s*=\s*["']button["']/i.test(attrs)
    const interactive = tag === "a" || tag === "button" || isRoleButton
    const interactiveAncestor = stack.find((entry) => entry.interactive)
    if (interactive && interactiveAncestor) {
      violations.push(`<${tag}> nested inside <${interactiveAncestor.tag}>`)
    }
    if (!selfClosing) stack.push({ tag, interactive })
  }
  return violations
}

function expandElement(node: ReactNode, parent: RenderedNode | null): RenderedNode[] {
  if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return []
  if (Array.isArray(node)) return node.flatMap((child) => expandElement(child, parent))
  if (!isValidElement(node)) return []
  const el = node as ReactElement<AnyProps>
  if (typeof el.type === "function") {
    const fn = el.type as (props: AnyProps) => ReactNode
    return expandElement(fn(el.props), parent)
  }
  if (typeof el.type !== "string") {
    return expandElement(el.props.children as ReactNode, parent)
  }
  const rendered: RenderedNode = { tag: el.type.toLowerCase(), props: el.props, parent, children: [] }
  rendered.children = expandElement(el.props.children as ReactNode, rendered)
  return [rendered]
}

function findNode(root: RenderedNode, predicate: (n: RenderedNode) => boolean): RenderedNode | null {
  if (predicate(root)) return root
  for (const child of root.children) {
    const found = findNode(child, predicate)
    if (found) return found
  }
  return null
}

function isInteractiveNode(node: RenderedNode): boolean {
  return node.tag === "a" || node.tag === "button" || node.props.role === "button"
}

function ancestors(node: RenderedNode): RenderedNode[] {
  const chain: RenderedNode[] = []
  let cur: RenderedNode | null = node
  while (cur) {
    chain.push(cur)
    cur = cur.parent
  }
  return chain
}

interface SyntheticEventLike {
  key?: string
  defaultPrevented: boolean
  propagationStopped: boolean
  preventDefault: () => void
  stopPropagation: () => void
}

function makeEvent(key?: string): SyntheticEventLike {
  const ev: SyntheticEventLike = {
    key,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      ev.defaultPrevented = true
    },
    stopPropagation() {
      ev.propagationStopped = true
    },
  }
  return ev
}

// Browser-faithful mouse click: bubbles onClick up ancestors, then performs native link navigation if not prevented.
function dispatchMouseClick(target: RenderedNode): { navigatedHref: string | null; defaultPrevented: boolean } {
  const ev = makeEvent()
  for (const node of ancestors(target)) {
    const handler = node.props.onClick as ((e: SyntheticEventLike) => void) | undefined
    if (handler) handler(ev)
    if (ev.propagationStopped) break
  }
  const navigatedHref = !ev.defaultPrevented && target.tag === "a" && typeof target.props.href === "string" ? target.props.href : null
  return { navigatedHref, defaultPrevented: ev.defaultPrevented }
}

// Browser-faithful keyboard activation: bubbles onKeyDown up ancestors; if not defaultPrevented, native controls activate.
function dispatchKeyPress(target: RenderedNode, key: "Enter" | " "): { navigatedHref: string | null; defaultPrevented: boolean } {
  const keyEv = makeEvent(key)
  for (const node of ancestors(target)) {
    const handler = node.props.onKeyDown as ((e: SyntheticEventLike) => void) | undefined
    if (handler) handler(keyEv)
    if (keyEv.propagationStopped) break
  }
  if (keyEv.defaultPrevented) {
    return { navigatedHref: null, defaultPrevented: true }
  }
  if (target.tag === "a" && key === "Enter" && typeof target.props.href === "string") {
    return { navigatedHref: target.props.href, defaultPrevented: false }
  }
  if (target.tag === "button" && (key === "Enter" || key === " ")) {
    return dispatchMouseClick(target)
  }
  return { navigatedHref: null, defaultPrevented: false }
}

function renderOwnerRow(opts?: { isOpen?: boolean; expandedStage?: "blocker" | "queued" | "running" | "awaiting" | "asking" | "asks" | null }) {
  const toggles: Array<{ ownerKey: string; stage: string | undefined }> = []
  const stageChanges: string[] = []
  const owner = SNAPSHOT.owners[0]
  const tree = expandElement(
    <OwnerQueueRow
      owner={owner}
      maxTotal={6}
      isOpen={opts?.isOpen ?? false}
      expandedStage={opts?.expandedStage ?? null}
      drilldownId="drilldown-thread-25243"
      onToggle={(o, stage) => toggles.push({ ownerKey: o.ownerKey, stage })}
      onStage={(s) => stageChanges.push(s)}
    />,
    null,
  )[0]
  return { tree, toggles, stageChanges, owner }
}

describe("CongestionQueues accessibility structure", () => {
  test("renders zero role=button wrappers and zero nested interactive elements", () => {
    const collapsedHtml = renderToStaticMarkup(<CongestionQueues surface="usage" data={SNAPSHOT} />)
    expect(collapsedHtml).not.toContain('role="button"')
    expect(findNestedInteractiveHtml(collapsedHtml)).toEqual([])

    const expandedRowHtml = renderToStaticMarkup(
      <ul>
        <OwnerQueueRow
          owner={SNAPSHOT.owners[0]}
          maxTotal={6}
          isOpen
          expandedStage="blocker"
          drilldownId="drilldown-thread-25243"
          onToggle={() => {}}
          onStage={() => {}}
        />
      </ul>,
    )
    expect(expandedRowHtml).not.toContain('role="button"')
    expect(findNestedInteractiveHtml(expandedRowHtml)).toEqual([])
    expect(expandedRowHtml).toContain('aria-expanded="true"')
    expect(expandedRowHtml).toContain('aria-controls="drilldown-thread-25243"')
    expect(expandedRowHtml).toContain('id="drilldown-thread-25243"')
  })

  test("disclosure button, Asking · Todos link, stage chips, and blocker toggle are siblings", () => {
    const { tree } = renderOwnerRow()
    const toggleBtn = findNode(tree, (n) => n.props["data-congestion-toggle"] === "thread:25243")!
    const askingLink = findNode(tree, (n) => n.props["data-congestion-owner-asking-link"] === "thread:25243")!
    const queuedChip = findNode(tree, (n) => n.props["data-congestion-stage"] === "queued")!
    const askingStageBtn = findNode(tree, (n) => n.props["data-congestion-stage"] === "asking")!
    const blockerBtn = findNode(tree, (n) => n.props["data-congestion-blocker-toggle"] === "thread:25243")!

    expect(toggleBtn.tag).toBe("button")
    expect(toggleBtn.props.type).toBe("button")
    expect(toggleBtn.props["aria-expanded"]).toBe(false)
    expect(toggleBtn.props["aria-controls"]).toBe("drilldown-thread-25243")

    expect(askingLink.tag).toBe("a")
    expect(askingLink.props.href).toBe("#todos")

    // None of these interactive controls may sit inside any interactive ancestor.
    for (const control of [toggleBtn, askingLink, queuedChip, askingStageBtn, blockerBtn]) {
      const interactiveAncestors = ancestors(control).slice(1).filter(isInteractiveNode)
      expect(interactiveAncestors).toEqual([])
    }
    // Disclosure button and Asking · Todos link share the same non-interactive container.
    expect(toggleBtn.parent).toBe(askingLink.parent)
  })
})

describe("CongestionQueues mouse interactions", () => {
  test("clicking disclosure toggles owner row without navigating", () => {
    const { tree, toggles } = renderOwnerRow()
    const toggleBtn = findNode(tree, (n) => n.props["data-congestion-toggle"] === "thread:25243")!
    const res = dispatchMouseClick(toggleBtn)
    expect(res.navigatedHref).toBeNull()
    expect(toggles).toEqual([{ ownerKey: "thread:25243", stage: undefined }])
  })

  test("clicking Asking · Todos link navigates to #todos without toggling the row", () => {
    const { tree, toggles } = renderOwnerRow()
    const askingLink = findNode(tree, (n) => n.props["data-congestion-owner-asking-link"] === "thread:25243")!
    const res = dispatchMouseClick(askingLink)
    expect(res.defaultPrevented).toBe(false)
    expect(res.navigatedHref).toBe("#todos")
    expect(toggles).toEqual([])
  })

  test("clicking stage chips and oldest blocker opens only that stage", () => {
    const { tree, toggles } = renderOwnerRow()
    for (const stage of ["queued", "running", "awaiting", "asking", "asks"] as const) {
      const btn = findNode(tree, (n) => n.props["data-congestion-stage"] === stage)!
      const res = dispatchMouseClick(btn)
      expect(res.navigatedHref).toBeNull()
    }
    const blockerBtn = findNode(tree, (n) => n.props["data-congestion-blocker-toggle"] === "thread:25243")!
    dispatchMouseClick(blockerBtn)
    expect(toggles).toEqual([
      { ownerKey: "thread:25243", stage: "queued" },
      { ownerKey: "thread:25243", stage: "running" },
      { ownerKey: "thread:25243", stage: "awaiting" },
      { ownerKey: "thread:25243", stage: "asking" },
      { ownerKey: "thread:25243", stage: "asks" },
      { ownerKey: "thread:25243", stage: "blocker" },
    ])
  })
})

describe("CongestionQueues keyboard interactions", () => {
  test("Enter and Space on disclosure button toggle the row", () => {
    const { tree, toggles } = renderOwnerRow()
    const toggleBtn = findNode(tree, (n) => n.props["data-congestion-toggle"] === "thread:25243")!
    expect(dispatchKeyPress(toggleBtn, "Enter").navigatedHref).toBeNull()
    expect(dispatchKeyPress(toggleBtn, " ").navigatedHref).toBeNull()
    expect(toggles).toEqual([
      { ownerKey: "thread:25243", stage: undefined },
      { ownerKey: "thread:25243", stage: undefined },
    ])
  })

  test("Enter on Asking · Todos link navigates to #todos and never toggles the row", () => {
    const { tree, toggles } = renderOwnerRow()
    const askingLink = findNode(tree, (n) => n.props["data-congestion-owner-asking-link"] === "thread:25243")!
    const enterRes = dispatchKeyPress(askingLink, "Enter")
    expect(enterRes.defaultPrevented).toBe(false)
    expect(enterRes.navigatedHref).toBe("#todos")
    expect(toggles).toEqual([])

    const spaceRes = dispatchKeyPress(askingLink, " ")
    expect(spaceRes.defaultPrevented).toBe(false)
    expect(spaceRes.navigatedHref).toBeNull()
    expect(toggles).toEqual([])
  })

  test("Enter and Space on stage chips and oldest blocker activate only their own stage without row hijack", () => {
    const { tree, toggles } = renderOwnerRow()
    const queuedChip = findNode(tree, (n) => n.props["data-congestion-stage"] === "queued")!
    const askingStageBtn = findNode(tree, (n) => n.props["data-congestion-stage"] === "asking")!
    const blockerBtn = findNode(tree, (n) => n.props["data-congestion-blocker-toggle"] === "thread:25243")!

    expect(dispatchKeyPress(queuedChip, "Enter").navigatedHref).toBeNull()
    expect(dispatchKeyPress(queuedChip, " ").navigatedHref).toBeNull()
    expect(dispatchKeyPress(askingStageBtn, "Enter").navigatedHref).toBeNull()
    expect(dispatchKeyPress(blockerBtn, " ").navigatedHref).toBeNull()

    expect(toggles).toEqual([
      { ownerKey: "thread:25243", stage: "queued" },
      { ownerKey: "thread:25243", stage: "queued" },
      { ownerKey: "thread:25243", stage: "asking" },
      { ownerKey: "thread:25243", stage: "blocker" },
    ])
  })
})
