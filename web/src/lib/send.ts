// A POST that rides over a flaky first try: a network error or a 502/503/504 is
// tried once more after 1.5 s, with the same nonce so the server never submits it twice. Anything else (a 400, a 200)
// is the answer. The caller sees one promise: the Response, or the rejection of the second try.
import type { Queued } from "@/lib/chat-types"

const RETRY_AFTER = 1500
const GATEWAY = new Set([502, 503, 504])

export type SendMode = "steer" | "followUp"

export type SendFn = (text: string, replyTo?: number, images?: string[], whenBusy?: SendMode) => Promise<Response>

export type DraftRestore = {
  text: string
  images?: string[]
  mode?: SendMode
}

export type QueueActionResult =
  | { ok: true; alreadyPlaced?: boolean }
  | { ok: false; reason: "already_placed" | "error"; status?: number; message?: string }

export type QueueActions = {
  steer: (id: string | number) => Promise<QueueActionResult>
  setMode?: (id: string | number, mode: SendMode) => Promise<QueueActionResult>
  cancel?: (id: string | number) => Promise<QueueActionResult>
  edit?: (item: Queued) => Promise<QueueActionResult>
}

export async function postOnce(url: string, payload: object, wait = RETRY_AFTER): Promise<Response> {
  const body = JSON.stringify({ ...payload, nonce: crypto.randomUUID() })
  const go = () => fetch(url, { method: "POST", body, headers: { "content-type": "application/json" } })
  try {
    const res = await go()
    if (!GATEWAY.has(res.status)) return res
  } catch {
    /* fall through to the retry */
  }
  await new Promise((r) => setTimeout(r, wait))
  return go()
}

export function threadEndpoints(artifactId?: number) {
  const base = artifactId === undefined ? "/api" : `/api/artifacts/${artifactId}`
  return {
    send: `${base}/send`,
    steer: `${base}/steer`,
    cancel: `${base}/queue/cancel`,
    mode: `${base}/queue/mode`,
    stop: `${base}/stop`,
    retry: `${base}/retry`,
    deliverMail: artifactId === undefined ? undefined : `${base}/mail/deliver`,
  }
}

export async function parseQueueResponse(res: Response): Promise<QueueActionResult> {
  let data: Record<string, unknown> | undefined
  const ct = res.headers.get("content-type") ?? ""
  if (ct.includes("application/json")) {
    try {
      data = (await res.json()) as Record<string, unknown>
    } catch {
      /* ignore malformed body */
    }
  }
  const statusStr = typeof data?.status === "string" ? data.status : undefined
  const errorStr = typeof data?.error === "string" ? data.error : undefined
  const reasonStr = typeof data?.reason === "string" ? data.reason : undefined
  const already =
    res.status === 404 ||
    statusStr === "not_found" ||
    statusStr === "placed_meanwhile" ||
    statusStr === "already_placed" ||
    errorStr === "not_found" ||
    errorStr === "already_placed" ||
    reasonStr === "already_placed" ||
    data?.alreadyPlaced === true

  if (already) {
    if (res.ok && data?.alreadyPlaced === true && data?.ok !== false) return { ok: true, alreadyPlaced: true }
    return { ok: false, reason: "already_placed", status: res.status }
  }
  if (res.ok) return { ok: true }
  const msg = errorStr ?? `Request failed (${res.status})`
  return { ok: false, reason: "error", status: res.status, message: msg }
}

export async function postQueueAction(url: string, payload: object): Promise<QueueActionResult> {
  try {
    const res = await postOnce(url, payload)
    return await parseQueueResponse(res)
  } catch (e) {
    const message = e instanceof Error && e.message ? e.message : "Couldn't reach log"
    return { ok: false, reason: "error", message }
  }
}

export function createThreadQueueActions(opts: {
  artifactId?: number
  onRestore?: (item: Queued) => void
}): QueueActions {
  const ep = threadEndpoints(opts.artifactId)
  const cancel = (id: string | number) => postQueueAction(ep.cancel, { id })
  return {
    steer: (id) => postQueueAction(ep.steer, { id }),
    setMode: (id, mode) => postQueueAction(ep.mode, { id, mode }),
    cancel,
    edit: async (item) => {
      const res = await cancel(item.id)
      if (res.ok) opts.onRestore?.(item)
      return res
    },
  }
}

export function deliverPendingMail(artifactId: number): Promise<QueueActionResult> {
  const url = threadEndpoints(artifactId).deliverMail!
  return postQueueAction(url, {})
}
