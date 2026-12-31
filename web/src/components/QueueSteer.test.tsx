import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Composer } from "@/components/Composer"
import { QueuedBubble } from "@/components/Message"
import { PendingMailStrip } from "@/components/PendingMailStrip"
import { createThreadQueueActions, parseQueueResponse, threadEndpoints, type QueueActions } from "@/lib/send"
import type { Queued } from "@/lib/chat-types"

const noopActions: QueueActions = {
  steer: async () => ({ ok: true }),
  setMode: async () => ({ ok: true }),
  cancel: async () => ({ ok: true }),
  edit: async () => ({ ok: true }),
}

describe("send.ts queue transport", () => {
  test("builds symmetric Main and Artifact endpoints", () => {
    expect(threadEndpoints()).toEqual({
      send: "/api/send",
      steer: "/api/steer",
      cancel: "/api/queue/cancel",
      mode: "/api/queue/mode",
      stop: "/api/stop",
      retry: "/api/retry",
      deliverMail: undefined,
    })
    expect(threadEndpoints(25243)).toEqual({
      send: "/api/artifacts/25243/send",
      steer: "/api/artifacts/25243/steer",
      cancel: "/api/artifacts/25243/queue/cancel",
      mode: "/api/artifacts/25243/queue/mode",
      stop: "/api/artifacts/25243/stop",
      retry: "/api/artifacts/25243/retry",
      deliverMail: "/api/artifacts/25243/mail/deliver",
    })
  })

  test("parseQueueResponse classifies ok, already_placed, and error", async () => {
    const ok = await parseQueueResponse(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }))
    expect(ok).toEqual({ ok: true })

    const gone = await parseQueueResponse(new Response(JSON.stringify({ ok: false, error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } }))
    expect(gone).toEqual({ ok: false, reason: "already_placed", status: 404 })

    const placed = await parseQueueResponse(new Response(JSON.stringify({ ok: false, error: "already_placed" }), { status: 404, headers: { "content-type": "application/json" } }))
    expect(placed).toEqual({ ok: false, reason: "already_placed", status: 404 })

    const conflict = await parseQueueResponse(new Response(JSON.stringify({ ok: false, error: "conflict" }), { status: 409, headers: { "content-type": "application/json" } }))
    expect(conflict).toEqual({ ok: false, reason: "error", status: 409, message: "conflict" })

    const fail = await parseQueueResponse(new Response(JSON.stringify({ error: "busy lock" }), { status: 500, headers: { "content-type": "application/json" } }))
    expect(fail).toEqual({ ok: false, reason: "error", status: 500, message: "busy lock" })
  })

  test("edit action only restores to composer when cancel succeeds", async () => {
    const origFetch = globalThis.fetch
    let restored: Queued | undefined
    const item: Queued = { id: 77, mode: "followUp", text: "Check mobile overflow" }
    try {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ status: "not_found" }), { status: 404, headers: { "content-type": "application/json" } })) as unknown as typeof fetch
      const actions = createThreadQueueActions({ artifactId: 25243, onRestore: (q) => (restored = q) })
      const r1 = await actions.edit!(item)
      expect(r1).toEqual({ ok: false, reason: "already_placed", status: 404 })
      expect(restored).toBeUndefined()

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch
      const r2 = await actions.edit!(item)
      expect(r2).toEqual({ ok: true })
      expect(restored).toEqual(item)
    } finally {
      globalThis.fetch = origFetch
    }
  })
})

describe("QueuedBubble", () => {
  test("renders clean controls with zero middots for steer and followUp items", () => {
    const steerHtml = renderToStaticMarkup(
      <QueuedBubble item={{ id: 1, mode: "steer", text: "Stop and pivot" }} index={0} total={2} actions={noopActions} />,
    )
    expect(steerHtml).toContain("#1")
    expect(steerHtml).toContain("Steer next")
    expect(steerHtml).toContain("Steer now")
    expect(steerHtml).toContain("Queue")
    expect(steerHtml).not.toContain("After reply")
    expect(steerHtml).toContain("Edit")
    expect(steerHtml).toContain("Cancel")
    expect(steerHtml).not.toContain("·")

    const followHtml = renderToStaticMarkup(
      <QueuedBubble item={{ id: 2, mode: "followUp", text: "Also add tests" }} index={1} total={2} actions={noopActions} />,
    )
    expect(followHtml).toContain("#2")
    expect(followHtml).toContain("Queued")
    expect(followHtml).not.toContain("After reply")
    expect(followHtml).toContain("Next step")
    expect(followHtml).not.toContain("·")

    const singleHtml = renderToStaticMarkup(
      <QueuedBubble item={{ id: 3, mode: "steer", text: "Solo queued" }} index={0} total={1} actions={noopActions} />,
    )
    expect(singleHtml).not.toContain("#1")
    expect(singleHtml).toContain("Steer next")
  })
})

describe("PendingMailStrip", () => {
  test("renders without middots and shows Deliver now only when idle", () => {
    const mail = [{ id: "m1", by: "Log", text: "Contract locked", at: 1_760_000_000_000, kind: "report" }]
    const idleHtml = renderToStaticMarkup(
      <PendingMailStrip mail={mail} busy={false} onDeliver={async () => ({ ok: true })} />,
    )
    expect(idleHtml).toContain("1 queued mail")
    expect(idleHtml).toContain("Next wake")
    expect(idleHtml).toContain("Deliver now")
    expect(idleHtml).not.toContain("·")

    const busyHtml = renderToStaticMarkup(
      <PendingMailStrip mail={mail} busy={true} onDeliver={async () => ({ ok: true })} />,
    )
    expect(busyHtml).toContain("1 queued mail")
    expect(busyHtml).not.toContain("Deliver now")
    expect(busyHtml).not.toContain("·")
  })
})

describe("Composer busy send-mode bar", () => {
  test("hides mode bar when idle and defaults to Steer when busy", () => {
    const input = { current: null }
    const idleHtml = renderToStaticMarkup(
      <TooltipProvider>
        <Composer input={input} busy={false} onCancelReply={() => {}} />
      </TooltipProvider>,
    )
    expect(idleHtml).not.toContain("data-busy-mode-bar")

    const busyHtml = renderToStaticMarkup(
      <TooltipProvider>
        <Composer input={input} busy={true} onCancelReply={() => {}} />
      </TooltipProvider>,
    )
    expect(busyHtml).toContain("data-busy-mode-bar")
    expect(busyHtml).toContain('data-send-mode="steer"')
    expect(busyHtml).toContain('data-send-mode="followUp"')
    expect(busyHtml).toContain("Queue")
    expect(busyHtml).not.toContain("After reply")
    expect(busyHtml).not.toContain("·")
    // The verbose inline prose is gone; no status is docked unless asked for
    expect(busyHtml).not.toContain("Alt+Enter waits for reply")
    expect(busyHtml).not.toContain("data-composer-status")
  })

  test("docks thinking / step status and the send mode onto one busy bar", () => {
    const input = { current: null }
    const thinkingHtml = renderToStaticMarkup(
      <TooltipProvider>
        <Composer input={input} busy={true} showStatus onCancelReply={() => {}} />
      </TooltipProvider>,
    )
    expect(thinkingHtml).toContain("data-composer-status")
    expect(thinkingHtml).toContain("thinking")
    expect(thinkingHtml.match(/data-busy-mode-bar/g)).toHaveLength(1)
    expect(thinkingHtml).not.toContain("·")

    const stepHtml = renderToStaticMarkup(
      <TooltipProvider>
        <Composer input={input} busy={true} step={{ name: "bash", summary: "bun test web/src/", at: Date.now() - 5000 }} onCancelReply={() => {}} />
      </TooltipProvider>,
    )
    expect(stepHtml).toContain("bash")
    expect(stepHtml).toContain("bun test web/src/")
    expect(stepHtml).toContain("tabular-nums")
    expect(stepHtml).toContain('data-send-mode="steer"')
    expect(stepHtml).toContain("Queue")
    expect(stepHtml).not.toContain("After reply")
    expect(stepHtml).not.toContain("·")

    const idleHtml = renderToStaticMarkup(
      <TooltipProvider>
        <Composer input={input} busy={false} showStatus step={{ name: "bash", summary: "x" }} onCancelReply={() => {}} />
      </TooltipProvider>,
    )
    expect(idleHtml).not.toContain("data-busy-mode-bar")
    expect(idleHtml).not.toContain("data-composer-status")
  })

  test("chrome reads the Design Kit --visual-composer-* tokens", () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <Composer input={{ current: null }} busy={true} onCancelReply={() => {}} />
      </TooltipProvider>,
    )
    for (const v of ["--visual-composer-pad", "--visual-composer-gap", "--visual-composer-radius", "--visual-composer-bar-h", "--visual-composer-control"]) {
      expect(html).toContain(v)
    }
  })
})
