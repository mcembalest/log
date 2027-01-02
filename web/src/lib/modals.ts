// Every modal in log's view is an entry on one stack, and every entry is a hash: #plex, #library, #artifacts,
// #todos (the systems in the sidebar), and #plex/<cel> (the workers and their terminals; the legacy #sheet, #workers
// and #system/workers open it too), #file/<path>, #artifact/<id>, #todo/<id>,
// #teach/<topic>, #teach/<topic>/<part> (a part of a picture), #cost (#cost/workers), #system (#system/memory, #system/design, #system/thread: its docked thread), #memory, #doc/<owner>/<path> (a file beside its owner thread). Opening pushes
// a history entry whose hash is the new top, so the address restores the top modal, a reload restores the whole stack
// (it is kept in history.state), and Back, a phone's back gesture or the browser's, closes the top one. A modal
// opened from another stacks on it; closing it returns to the one below.
// Kept tiny: it is in the main bundle; components/Modals renders the stack.
import { useSyncExternalStore } from "react"
import type { CelTarget } from "@/lib/cels"
import { FOLDED, LESSONS, type Topic } from "@/lib/teach"
import { REF } from "@/lib/instance"
import { normalizeThreadAddress, parseThreadHash, parseThreadTarget, resolveThreadAddress, threadHashOf } from "./thread-hash.ts"

export { normalizeThreadAddress, parseThreadHash, parseThreadTarget, resolveThreadAddress, threadHashOf }

export type ToposTab = "organigram" | "timeweave" | "timewire" | "files"
export type ToposFocus = "membrane" | "obligations" | "threads"
export type SystemTab = "settings" | "memory" | "design" | "thread"

export type Modal =
  | { kind: "topos"; tab?: ToposTab; focus?: ToposFocus; roomId?: number }
  | { kind: "plex"; cel?: CelTarget } // Plex: the live workers and their terminals (legacy #sheet, #workers, #system/workers)
  | { kind: "file"; path: string; line?: number; owner?: number } // ~/Ref is the Library; owner: beside that thread (#doc)
  | { kind: "artifacts"; focusId?: number }
  | { kind: "artifact"; id: number }
  | { kind: "thread"; address: string }
  | { kind: "todos"; roomId?: number }
  | { kind: "todo"; id: string }
  | { kind: "system"; tab?: SystemTab }
  | { kind: "teach"; topic: Topic }
  | { kind: "part"; id: string } // "<tab>/<part>": one part of How Log works' pictures (components/teach/parts.ts)
  | { kind: "explore"; id: string } // one name in the Log explorer, in depth (components/explorer/NodeSheet)
  | { kind: "q"; name: string; day?: string; args?: string } // the records behind a number: a named query's rows and its SQL (components/Records)
  | { kind: "cost"; span?: "workers" }
  | { kind: "memory" }
  | { kind: "secrets" }

export const LIBRARY = REF

export function hashOf(m: Modal): string {
  switch (m.kind) {
    case "plex": {
      const c = m.cel?.label ?? m.cel?.worker
      return c ? `#plex/${encodeURIComponent(c)}` : "#plex"
    }
    case "file":
      // A Memory or Library file opened from the nav shell (components/nav, flag nav), beside its organ's owner thread.
      if (m.owner) return `#doc/${encodeURIComponent(`${m.owner}/${m.path}`)}`
      return m.path === LIBRARY && !m.line ? "#library" : `#file/${encodeURIComponent(m.line ? `${m.path}:${m.line}` : m.path)}`
    case "topos":
      if (m.roomId != null && Number.isInteger(m.roomId) && m.roomId > 0) return `#topos/room/${m.roomId}`
      if (m.focus === "membrane") return "#topos/mesh"
      if (m.focus === "threads") return "#topos/threads"
      return m.tab ? `#topos/${m.tab}` : "#topos"
    case "artifacts":
      return m.focusId ? `#files/${m.focusId}` : "#files"
    case "artifact":
    case "thread":
      return threadHashOf(m)
    case "todos":
      return m.roomId != null && Number.isInteger(m.roomId) && m.roomId > 0 ? `#todos/room/${m.roomId}` : "#todos"
    case "todo":
      return `#todo/${encodeURIComponent(m.id)}`
    case "system":
      return m.tab && m.tab !== "settings" ? `#system/${m.tab}` : "#system"
    case "teach":
      return `#teach/${m.topic}`
    case "part":
      return `#teach/${m.id}`
    case "explore":
      return `#explore/${encodeURIComponent(m.id)}`
    case "q":
      return `#q/${encodeURIComponent((m.day ? `${m.name}/${m.day}` : m.name) + (m.args ? `?${m.args}` : ""))}`
    case "cost":
      return m.span ? `#cost/${m.span}` : "#cost"
    default:
      return `#${m.kind}`
  }
}

// A cel named in a link: an address (1.0, macro) or a worker's name.
export const celOf = (arg: string): CelTarget => (/^[01.]+$|^macro$/.test(arg) ? { label: arg } : { worker: arg })

export function parse(hash: string): Modal | undefined {
  const m = /^#([a-z]+)(?:\/(.+))?$/.exec(hash)
  if (!m) return undefined
  let arg: string | undefined
  try {
    arg = m[2] && decodeURIComponent(m[2])
  } catch {
    return undefined
  }
  switch (m[1]) {
    case "plex":
    case "sheet": // legacy
    case "workers": // legacy
      return { kind: "plex", cel: arg ? celOf(arg) : undefined }
    case "library":
      return { kind: "file", path: LIBRARY }
    case "file": {
      if (!arg) return undefined
      const line = /:(\d+)$/.exec(arg)
      return line ? { kind: "file", path: arg.slice(0, line.index), line: Number(line[1]) } : { kind: "file", path: arg }
    }
    case "topos": {
      if (!arg) return { kind: "topos" }
      const roomMatch = /^room\/(\d+)$/.exec(arg)
      if (roomMatch) {
        const roomId = Number(roomMatch[1])
        return Number.isSafeInteger(roomId) && roomId > 0 ? { kind: "topos", tab: "organigram", roomId } : undefined
      }
      if (arg === "organigram" || arg === "topology") return { kind: "topos", tab: "organigram" }
      if (arg === "mesh") return { kind: "topos", tab: "organigram", focus: "membrane" }
      if (arg === "timeweave" || arg === "timeline" || arg === "sheaf") return { kind: "topos", tab: "timeweave" }
      if (arg === "timewire" || arg === "timetube") return { kind: "topos", tab: "timewire" }
      if (arg === "files") return { kind: "topos", tab: "files" }
      if (arg === "explorer") return { kind: "topos", tab: "organigram" }
      if (arg === "threads" || arg === "almanac") return { kind: "topos", tab: "organigram", focus: "threads" }
      return undefined
    }
    case "mesh":
      return arg ? undefined : { kind: "topos", tab: "organigram", focus: "membrane" }
    case "cost":
      return !arg ? { kind: "cost" } : arg === "workers" ? { kind: "cost", span: "workers" } : undefined
    case "todos": {
      if (!arg || arg === "plan") return { kind: "todos" }
      const roomMatch = /^room\/(\d+)$/.exec(arg)
      if (roomMatch) {
        const roomId = Number(roomMatch[1])
        return Number.isSafeInteger(roomId) && roomId > 0 ? { kind: "todos", roomId } : undefined
      }
      if (arg === "rooms") return { kind: "topos", tab: "files" }
      if (arg === "explorer") return { kind: "topos", tab: "organigram" }
      return undefined
    }
    case "system":
      if (arg && (arg === "workers" || arg.startsWith("workers/"))) {
        // Workers left System for Plex; an old link (and its cel) still lands there.
        const cel = arg.slice("workers/".length)
        return { kind: "plex", cel: cel ? celOf(cel) : undefined }
      }
      return !arg
        ? { kind: "system" }
        : arg === "settings" || arg === "memory" || arg === "design" || arg === "thread"
          ? { kind: "system", tab: arg }
          : undefined
    case "files": {
      if (!arg) return { kind: "artifacts" }
      if (/^\d+$/.test(arg)) return { kind: "artifacts", focusId: Number(arg) }
      return undefined
    }
    case "artifacts":
    case "memory":
    case "secrets":
      return arg ? undefined : { kind: m[1] }
    case "artifact":
    case "thread":
      return parseThreadTarget(arg)
    case "todo":
      return arg ? { kind: "todo", id: arg } : undefined
    case "explore":
      return arg ? { kind: "explore", id: arg } : undefined
    case "q": {
      // #q/<name>[/<day>][?thread=&todo=&from=&to=], the view's parameters as /api/q takes them
      const q = arg ? /^([\w-]+)(?:\/(\d{4}-\d\d-\d\d))?(?:\?([\w=&.-]+))?$/.exec(arg) : null
      return q ? { kind: "q", name: q[1], day: q[2], args: q[3] } : undefined
    }
    case "doc": {
      const d = arg ? /^(\d+)\/(.+)$/.exec(arg) : null
      return d ? { kind: "file", path: d[2], owner: Number(d[1]) } : undefined
    }
    case "about":
      return { kind: "teach", topic: "log" }
    case "explorer":
      return arg ? undefined : { kind: "topos", tab: "organigram" }
    case "teach": {
      // Explorer left How Log works; its thread table lives in Topos.
      if (arg === "explorer") return { kind: "topos", tab: "organigram", focus: "threads" }
      const part = arg && /^([a-z]+)\/[a-z0-9-]+$/.exec(arg)
      // An old part link (#teach/rex/land) opens the same slug under the tab it moved to.
      if (part) return LESSONS.some((l) => l.topic === part[1]) ? { kind: "part", id: arg! } : FOLDED[part[1]] ? { kind: "part", id: `${FOLDED[part[1]]}/${arg!.split("/")[1]}` } : undefined
      return LESSONS.some((l) => l.topic === arg) ? { kind: "teach", topic: arg as Topic } : arg && FOLDED[arg] ? { kind: "teach", topic: FOLDED[arg] } : undefined
    }
  }
}

// ---- The stack ----
// history.state: { modals: the stack's hashes, base: how many of them were there before this run of pushes }. Every
// entry at or above base was pushed (one history entry each), so closing it is history.back(); one below base (a
// link opened in a fresh tab, a reload) is closed by replacing the entry.
export type Entry = { key: number; hash: string; modal: Modal }
type State = { modals: string[]; base: number }

let stack: Entry[] = []
let base = 0
let key = 0
const subs = new Set<() => void>()

const stateOf = (): State | undefined => {
  const s = history.state as Partial<State> | null
  if (!Array.isArray(s?.modals)) return undefined
  // Each kept hash in its current form, so a stack saved with a legacy one (#sheet) comes back as it is now (#plex).
  const hashes = s.modals.flatMap((h) => {
    const m = typeof h === "string" ? parse(h) : undefined
    return m ? [hashOf(m)] : []
  })
  return { modals: hashes, base: s.base ?? 0 }
}

const sameToposShell = (a: Modal, b: Modal): boolean =>
  ((a.kind === "topos" && a.tab !== "files") || a.kind === "todos") &&
  ((b.kind === "topos" && b.tab !== "files") || b.kind === "todos")

// The entries for these hashes, keeping each one that stays where it was (so it isn't remounted).
function show(hashes: string[]) {
  const next = hashes.map((h, i) => {
    const prev = stack[i]
    if (prev?.hash === h) return prev
    const parsed = parse(h)!
    if (prev && sameToposShell(prev.modal, parsed)) return { key: prev.key, hash: h, modal: parsed }
    return { key: ++key, hash: h, modal: parsed }
  })
  if (next.length === stack.length && next.every((e, i) => e === stack[i])) return
  stack = next
  subs.forEach((fn) => fn())
}

const url = (hashes: string[]) => location.pathname + location.search + (hashes.at(-1) ?? "")

function write(hashes: string[], b: number, push: boolean) {
  base = b
  const s: State = { modals: hashes, base }
  if (push) history.pushState(s, "", url(hashes))
  else history.replaceState(s, "", url(hashes))
  show(hashes)
}

// Back or forward: the stack that entry had. A link to a hash (a click, or the address typed): it opens on the stack.
if (typeof window !== "undefined" && typeof history !== "undefined") {
  window.addEventListener("popstate", () => {
    const s = stateOf()
    if (s) {
      base = s.base
      return show(s.modals)
    }
    const m = parse(location.hash)
    const hashes = stack.map((e) => e.hash)
    if (m) write([...hashes, hashOf(m)], base, false)
    else write([], 0, false)
  })

  // On load: the stack from before a reload, or the modal the address names.
  const s = stateOf()
  const m = parse(location.hash)
  if (s && s.modals.at(-1) === (m && hashOf(m))) write(s.modals, Math.min(s.base, s.modals.length), false)
  else write(m ? [hashOf(m)] : [], m ? 1 : 0, false)
}

// A modal already on the stack isn't opened twice: the ones over it close instead.
export function openModal(m: Modal) {
  const h = hashOf(m)
  const hashes = stack.map((e) => e.hash)
  const i = hashes.lastIndexOf(h)
  if (i >= 0) return closeModal(hashes.length - 1 - i)
  write([...hashes, h], base, true)
}

// The top modal becomes this one, in place (a lesson's link to another lesson).
export function replaceTop(m: Modal) {
  const hashes = stack.map((e) => e.hash)
  if (!hashes.length) return openModal(m)
  write([...hashes.slice(0, -1), hashOf(m)], base, false)
}

// Navigate the top modal to a new hash with browser history push (Back/Forward step through nested room zoom).
export function navigateTop(m: Modal) {
  const h = hashOf(m)
  const hashes = stack.map((e) => e.hash)
  if (!hashes.length) return openModal(m)
  if (hashes.at(-1) === h) return
  write([...hashes.slice(0, -1), h], base, true)
}

// A lesson opens over whatever is open; from a lesson, another lesson takes its place, back at the top.
export const openTeach = (topic: Topic) => (stack.at(-1)?.modal.kind === "teach" ? replaceTop : openModal)({ kind: "teach", topic })

// A part of a picture opens over whatever is open (a tab, or another part), so Back steps out one level.
export const openPart = (id: string) => openModal({ kind: "part", id })

// Close the parts open over a tab: every part modal on top of the stack.
export function closeParts() {
  let n = 0
  while (n < stack.length && stack[stack.length - 1 - n].modal.kind === "part") n++
  closeModal(n)
}

// Close the top n modals (default 1).
export function closeModal(n = 1) {
  n = Math.min(n, stack.length)
  if (n <= 0) return
  const hashes = stack.map((e) => e.hash)
  const left = hashes.length - n
  if (left >= base) history.go(-n)
  else write(hashes.slice(0, left), left, false)
}

export const closeAll = () => closeModal(stack.length)

// Close down to the entry with this key (it stays).
export function closeTo(k: number) {
  const i = stack.findIndex((e) => e.key === k)
  if (i >= 0) closeModal(stack.length - 1 - i)
}

// Replace one entry in place (e.g. resolving a slug-addressed #thread/<slug> to its canonical numeric id).
export function replaceEntry(k: number, m: Modal) {
  const i = stack.findIndex((e) => e.key === k)
  if (i < 0) return
  const hashes = stack.map((e, j) => (j === i ? hashOf(m) : e.hash))
  write(hashes, base, false)
}

// Close one entry wherever it is (normally the top: only the top one gets Esc, a click outside or close).
export function closeEntry(k: number) {
  const i = stack.findIndex((e) => e.key === k)
  if (i < 0) return
  if (i === stack.length - 1) return closeModal()
  const hashes = stack.map((e) => e.hash).filter((_, j) => j !== i)
  write(hashes, Math.min(base, i), false)
}

export const modals = () => stack
export const onModals = (fn: () => void) => {
  subs.add(fn)
  return () => void subs.delete(fn)
}
export const useModals = () => useSyncExternalStore(onModals, modals)

// For the menu bar app: its count opens the todo that waits on the user.
if (typeof window !== "undefined") {
  ;(window as unknown as { logOpenTodo: (id: string) => void }).logOpenTodo = (id: string) => openModal({ kind: "todo", id })
}
