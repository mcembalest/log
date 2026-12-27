// How the user uses the view: small events, batched to
// POST /api/use (server: use.ts), which appends them to log_state "use" in log.sqlite on the mini. The Usage thread reads them
// (usage/use.ts) to see what is opened, what is tapped and what is on screen but never touched.
//
// Recorded: a modal opening and closing (every modal is on the one stack in lib/modals: a todo, an artifact or room, the
// cost view, ...) with how long it was open while the view was visible; each tap on a control, with its label and where
// it sits (the modal, or the top bar / chat / composer) and the todo or artifact id; a notification opened; the view
// shown and hidden; and, once a modal has settled, the labels of the controls in it (so a control nobody taps shows up).
// The device is added by the server, the way /api/send tells them apart.
//
// Never recorded: message text, anything typed, artifact content. A label comes only from a control's aria-label,
// title or data-use, or the text of a stock control (shadcn's data-slot: a button, a tab, a menu item), never from
// inside a message, and never over 40 characters; any other tappable thing is recorded by kind and id alone. Taps inside
// an artifact's iframe never reach this document.
//
// A page run by automation (navigator.webdriver, true in a headless Chrome) records
// nothing (else a test run's thousands of events are filed as the user's).
//
// Losing events is fine: they go every 5 s or when the view is hidden, by sendBeacon (fetch keepalive without it), and
// nothing waits on them.
import { modals, onModals, type Entry } from "@/lib/modals"
import { normalizeMediaTarget, roundRate, roundSec, type MediaAction, type MediaKind, type MediaMeta } from "@/lib/media-use"

export type UseEvent = {
  t: number
  ev: "open" | "close" | "tap" | "notif" | "visible" | "hidden" | "seen" | "media"
  target?: string // a modal (its hash without #: "todo/x", "artifact/12", "room/12", "cost"), a tap's label, or a normalized media path
  where?: string // a tap's, media player's, or seen list's place: the modal kind, "garment", "live", "topbar", "chat", "composer", "menu", "other"
  id?: string // the todo or artifact/room the tap, media, or list was about
  ms?: number // close: how long it was open and visible; media: active playback ms since last flush
  seen?: string[] // seen: the labels of the controls on screen
  media?: MediaMeta // media: playback kind, action, position/duration seconds, playback rate, muted
}

const LABEL_MAX = 40
const CONTROLS = "button, a[href], [role=button], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=switch], [role=checkbox], [role=option], summary"
const PRIVATE = "[data-msg], [data-log], [data-bubble], [data-use-private]"

let queue: UseEvent[] = []
let timer: number | undefined
const rooms = new Set<number>() // artifact ids that are rooms (ArtifactView says so), recorded as room/<id>

const resolveRoomRef = (v: string | undefined): string | undefined =>
  v && rooms.size ? v.replace(/^artifact\/(\d+)(?=$|:)/, (s, n) => (rooms.has(Number(n)) ? `room/${n}` : s)) : v

const flush = () => {
  clearTimeout(timer)
  timer = undefined
  if (!queue.length) return
  const events = queue.map((e) => {
    const target = resolveRoomRef(e.target)
    const id = resolveRoomRef(e.id)
    return target !== e.target || id !== e.id ? { ...e, ...(target !== undefined && { target }), ...(id !== undefined && { id }) } : e
  })
  queue = []
  const body = JSON.stringify({ events })
  try {
    if (navigator.sendBeacon?.("/api/use", new Blob([body], { type: "text/plain" }))) return
  } catch { /* fall back to fetch */ }
  fetch("/api/use", { method: "POST", body, keepalive: true }).catch(() => {})
}

export function record(e: Omit<UseEvent, "t">) {
  if (navigator.webdriver) return
  queue.push({ t: Date.now(), ...e })
  if (queue.length >= 100) return flush()
  timer ??= window.setTimeout(flush, 5000)
}

// ArtifactView: this artifact is a room.
export const markRoom = (id: number) => void rooms.add(id)

const short = (s: string | null | undefined) => {
  const v = (s ?? "").replace(/\s+/g, " ").trim()
  return v && v.length <= LABEL_MAX ? v : ""
}

// A control's label: its data-use, aria-label or title; else a stock control's own text; else nothing.
export function labelOf(el: Element): string {
  const named = short(el.getAttribute("data-use")) || short(el.getAttribute("aria-label")) || short(el.getAttribute("title"))
  if (named) return named
  if (el.closest(PRIVATE) || !el.hasAttribute("data-slot")) return ""
  return short(el.textContent)
}

const top = () => modals().at(-1)
const kindOf = (e: Entry) => e.hash.slice(1).split("/")[0]

// Where a control sits: the top modal's kind when it is in a dialog, else the part of the page.
function whereOf(el: Element): string {
  const t = top()
  if (el.closest("[role=dialog]") && t) return kindOf(t)
  if (el.closest("[role=menu], [role=listbox], [data-radix-popper-content-wrapper]")) return "menu"
  if (el.closest("header")) return "topbar"
  if (el.closest("main")) return "chat"
  if (el.closest("footer")) return "composer"
  return "other"
}

// The todo or artifact a control is about: its own row, else the open modal's.
function idOf(el: Element): string | undefined {
  const own = el.closest("[data-todo], [data-artifact-card], [data-artifact-item]")
  if (own) return own.getAttribute("data-todo") ?? `artifact/${own.getAttribute("data-artifact-card") ?? own.getAttribute("data-artifact-item")}`
  const t = top()
  if (t && el.closest("[role=dialog]") && /^#(todo|artifact)\//.test(t.hash)) return decodeURIComponent(t.hash.slice(1))
}

// What a tap on something without a label is: its row's kind, else its role or tag.
function kindLabel(el: Element): string {
  if (el.closest("[data-todo]")) return "(todo row)"
  if (el.closest("[data-artifact-card], [data-artifact-item]")) return "(artifact)"
  if (el.closest(PRIVATE)) return "(in a message)"
  return `(${el.getAttribute("role") ?? el.tagName.toLowerCase()})`
}

function onTap(ev: Event) {
  const el = (ev.target as Element | null)?.closest?.(CONTROLS)
  if (!el || el.closest("[data-use-ignore]")) return
  const where = whereOf(el)
  record({ ev: "tap", target: labelOf(el) || kindLabel(el), where, id: idOf(el) })
}

// The labels of the controls in the top modal, once it has settled.
function seenIn(e: Entry) {
  setTimeout(() => {
    if (top() !== e || document.visibilityState !== "visible") return
    const dialog = [...document.querySelectorAll("[role=dialog]")].at(-1)
    if (!dialog) return
    const labels = new Set<string>()
    for (const el of dialog.querySelectorAll(CONTROLS)) {
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height || el.closest("[data-use-ignore]")) continue
      const l = labelOf(el)
      if (l) labels.add(l)
      if (labels.size >= 60) break
    }
    const t = kindOf(e)
    if (labels.size) record({ ev: "seen", where: t, id: /^(todo|artifact)$/.test(t) ? decodeURIComponent(e.hash.slice(1)) : undefined, seen: [...labels] })
  }, 1500)
}

// The top bar and composer: the controls always on screen, once per load.
function seenMain() {
  setTimeout(() => {
    for (const [sel, where] of [["header", "topbar"], ["footer", "composer"]] as const) {
      const box = [...document.querySelectorAll(sel)].find((b) => !b.closest("[role=dialog]"))
      if (!box) continue
      const labels = [...new Set([...box.querySelectorAll(CONTROLS)].map(labelOf).filter(Boolean))].slice(0, 60)
      if (labels.length) record({ ev: "seen", where, seen: labels })
    }
  }, 2500)
}

const MEDIA_ACTIONS = new Set<MediaAction>(["play", "pause", "ended", "seek", "heartbeat"])
const MEDIA_HEARTBEAT_MS = 30_000
const MEDIA_SEEK_DEBOUNCE_MS = 500

function startMediaTracking() {
  const state = new WeakMap<HTMLMediaElement, { since: number; seekAt: number }>()
  const get = (el: HTMLMediaElement) => {
    let s = state.get(el)
    if (!s) {
      s = { since: 0, seekAt: 0 }
      state.set(el, s)
    }
    return s
  }
  const srcOf = (el: HTMLMediaElement) => el.currentSrc || el.getAttribute("src") || el.querySelector("source[src]")?.getAttribute("src") || ""
  const mediaLabel = (el: HTMLMediaElement) => el.getAttribute("data-use-media") || el.getAttribute("aria-label") || el.getAttribute("title") || ""
  const emitEl = (el: HTMLMediaElement, action: MediaAction, ms: number) => {
    const kind: MediaKind = el.tagName === "AUDIO" ? "audio" : "video"
    const pos = roundSec(el.currentTime)
    const dur = roundSec(el.duration)
    const rate = roundRate(el.playbackRate)
    record({
      ev: "media",
      target: normalizeMediaTarget(srcOf(el), mediaLabel(el), kind),
      where: whereOf(el),
      id: idOf(el),
      ms: Math.max(0, Math.round(ms)),
      media: {
        kind,
        action,
        ...(pos !== undefined && { pos }),
        ...(dur !== undefined && { dur }),
        ...(rate !== undefined && { rate }),
        muted: Boolean(el.muted),
      },
    })
  }
  const flushEl = (el: HTMLMediaElement, action: MediaAction, keepPlaying: boolean) => {
    const s = get(el)
    const now = Date.now()
    const ms = s.since ? Math.max(0, now - s.since) : 0
    s.since = keepPlaying && !el.paused && !el.ended && document.visibilityState === "visible" ? now : 0
    if (action === "heartbeat" && ms < 1000) return
    emitEl(el, action, ms)
  }
  const isMedia = (t: EventTarget | null): t is HTMLMediaElement => t instanceof HTMLMediaElement
  addEventListener(
    "play",
    (e) => {
      if (!isMedia(e.target)) return
      const s = get(e.target)
      s.since = document.visibilityState === "visible" ? Date.now() : 0
      emitEl(e.target, "play", 0)
    },
    true,
  )
  addEventListener(
    "pause",
    (e) => {
      if (isMedia(e.target)) flushEl(e.target, "pause", false)
    },
    true,
  )
  addEventListener(
    "ended",
    (e) => {
      if (isMedia(e.target)) flushEl(e.target, "ended", false)
    },
    true,
  )
  addEventListener(
    "seeked",
    (e) => {
      if (!isMedia(e.target)) return
      const s = get(e.target)
      const now = Date.now()
      if (now - s.seekAt < MEDIA_SEEK_DEBOUNCE_MS) return
      s.seekAt = now
      flushEl(e.target, "seek", !e.target.paused)
    },
    true,
  )
  const flushAll = (action: MediaAction, keepPlaying: boolean) => {
    document.querySelectorAll<HTMLMediaElement>("video, audio").forEach((el) => {
      if (state.get(el)?.since) flushEl(el, action, keepPlaying)
    })
  }
  window.setInterval(() => {
    if (document.visibilityState === "visible") flushAll("heartbeat", true)
  }, MEDIA_HEARTBEAT_MS)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushAll("pause", false)
    else
      document.querySelectorAll<HTMLMediaElement>("video, audio").forEach((el) => {
        if (!el.paused && !el.ended) get(el).since = Date.now()
      })
  })
  addEventListener("pagehide", () => flushAll("pause", false))

  // Sandboxed iframes (garments, chat live blocks, HTML/React artifacts) post `log:media` to parent.
  window.addEventListener("message", (e: MessageEvent) => {
    const d = e.data
    if (!d || typeof d !== "object" || d.type !== "log:media") return
    const kind: MediaKind = d.kind === "audio" ? "audio" : "video"
    const action = typeof d.action === "string" && MEDIA_ACTIONS.has(d.action as MediaAction) ? (d.action as MediaAction) : null
    if (!action) return
    const frame = [...document.querySelectorAll<HTMLIFrameElement>("iframe")].find((f) => f.contentWindow === e.source)
    if (!frame) return
    const msNum = typeof d.ms === "number" && Number.isFinite(d.ms) && d.ms >= 0 ? Math.min(Math.round(d.ms), 7 * 86_400_000 - 1) : 0
    const pos = roundSec(d.pos)
    const dur = roundSec(d.dur)
    const rate = roundRate(d.rate)
    const where = frame.getAttribute("data-use-where")?.slice(0, 40) || whereOf(frame)
    const id = frame.getAttribute("data-use-id")?.slice(0, 200) || idOf(frame)
    record({
      ev: "media",
      target: normalizeMediaTarget(d.src, d.label || frame.getAttribute("title"), kind),
      where,
      id,
      ms: msNum,
      media: {
        kind,
        action,
        ...(pos !== undefined && { pos }),
        ...(dur !== undefined && { dur }),
        ...(rate !== undefined && { rate }),
        ...(typeof d.muted === "boolean" && { muted: d.muted }),
      },
    })
  })
}

export function startUse() {
  if (navigator.webdriver) return
  startMediaTracking()
  // Opened modals and how long each was open while visible.
  const open = new Map<number, { hash: string; since: number; ms: number }>()
  let visible = document.visibilityState === "visible"
  const sync = () => {
    const now = Date.now()
    const stack = modals()
    const keys = new Set(stack.map((e) => e.key))
    for (const [k, o] of open)
      if (!keys.has(k)) {
        open.delete(k)
        record({ ev: "close", target: decodeURIComponent(o.hash.slice(1)), ms: o.ms + (visible ? now - o.since : 0) })
      }
    for (const e of stack)
      if (!open.has(e.key)) {
        open.set(e.key, { hash: e.hash, since: now, ms: 0 })
        record({ ev: "open", target: decodeURIComponent(e.hash.slice(1)) })
        seenIn(e)
      }
  }
  sync()
  onModals(sync)
  addEventListener("click", onTap, { capture: true, passive: true })
  record({ ev: "visible" })
  seenMain()
  document.addEventListener("visibilitychange", () => {
    const now = Date.now()
    const v = document.visibilityState === "visible"
    if (v === visible) return
    for (const o of open.values()) {
      if (visible) o.ms += now - o.since
      o.since = now
    }
    visible = v
    record({ ev: v ? "visible" : "hidden" })
    if (!v) flush()
  })
  addEventListener("pagehide", flush)
  // A tapped notification: the service worker posts its url to an open view, or opens a new one with ?via=push.
  navigator.serviceWorker?.addEventListener("message", (e) => {
    const url = typeof e.data?.open === "string" ? new URL(e.data.open, location.origin) : undefined
    if (url?.hash) record({ ev: "notif", target: decodeURIComponent(url.hash.slice(1)) })
  })
  const q = new URLSearchParams(location.search)
  if (q.get("via") === "push") {
    record({ ev: "notif", target: decodeURIComponent(location.hash.slice(1)) })
    q.delete("via")
    const s = q.toString()
    history.replaceState(history.state, "", location.pathname + (s ? `?${s}` : "") + location.hash)
  }
}
