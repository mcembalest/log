// Every view's remembered state goes through useView; don't call localStorage directly.
//
// One store for what each view remembers: which file Library had open, Library's sort and
// filters, the Workers sheet's view, the raw toggle, each organ's sort, folds. Kept on the server (GET/PUT /api/view,
// view.ts, log_state "view"), so the phone and the Mac share it, and mirrored in localStorage ("log.view") so the
// first paint has it before the server answers. Once the server answers, its values win (except a write still on its
// way). Writes go to the mirror at once and to the server ~300 ms later, the last one per key. Other devices pick a
// change up on load, when a tab regains focus/visibility, or when a view calls refreshView(). A value is at most 2 KB
// as JSON (the server refuses more).
//
//   const [sort, setSort] = useView("library.view", { sort: "added" })   // in a component
//   getView("fold", {}), setView("fold", next), onView(fn)              // outside React (lib/fold.ts)
//   adopt("raw", "log.rawView", (s) => s === "1")                        // once: an old localStorage key moves in
import { useCallback, useSyncExternalStore } from "react"

const MIRROR = "log.view"
const DEBOUNCE = 300

type Values = Record<string, unknown>

// The one place that touches localStorage (through storage(), so the lint rule against it doesn't fire here).
const storage = (): Storage | undefined => {
  try {
    return localStorage
  } catch {
    return undefined // private window or storage off: the server copy is enough
  }
}
const readMirror = (): Values => {
  try {
    const v = JSON.parse(storage()?.getItem(MIRROR) ?? "{}")
    return v && typeof v === "object" ? v : {}
  } catch {
    return {}
  }
}
const writeMirror = () => {
  try {
    storage()?.setItem(MIRROR, JSON.stringify(values))
  } catch {
    // full or off: the server copy is enough
  }
}
const readOld = (key: string) => {
  try {
    return storage()?.getItem(key) ?? null
  } catch {
    return null
  }
}
const removeOld = (key: string) => {
  try {
    storage()?.removeItem(key)
  } catch {
    // storage off: nothing to remove
  }
}

let values: Values = readMirror()
const pending = new Map<string, ReturnType<typeof setTimeout>>()
const inFlightPut = new Map<string, number>()
const keyRev = new Map<string, number>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

// Old localStorage keys to move in: new key → [old key, parse]. Until the server answers, an old value stands in.
const olds = new Map<string, [string, (raw: string) => unknown]>()
export function adopt(key: string, oldKey: string, parse: (raw: string) => unknown) {
  olds.set(key, [oldKey, parse])
  const raw = readOld(oldKey)
  if (raw === null) return
  if (loaded) {
    // A view that loads after the server answered: the load pass has already run, so settle this key now. The server's
    // value (or a local write) wins; with none, the old value is seeded to the server. Either way the old key goes.
    if (values[key] === undefined) {
      try {
        const v = parse(raw)
        if (v !== undefined) {
          values = { ...values, [key]: v }
          writeMirror()
          put(key)
          notify()
        }
      } catch {
        // unreadable: dropped with the old key
      }
    }
    removeOld(oldKey)
    return
  }
  if (values[key] !== undefined) return
  try {
    const v = parse(raw)
    if (v !== undefined) values = { ...values, [key]: v }
  } catch {
    // unreadable: the initial value stands
  }
}

const put = (key: string) => {
  pending.delete(key)
  const n = (inFlightPut.get(key) ?? 0) + 1
  inFlightPut.set(key, n)
  fetch("/api/view", { method: "PUT", body: JSON.stringify({ key, value: values[key] ?? null }), keepalive: true })
    .catch(() => {})
    .finally(() => {
      const left = (inFlightPut.get(key) ?? 1) - 1
      if (left <= 0) inFlightPut.delete(key)
      else inFlightPut.set(key, left)
    })
}

// Merge a server snapshot into local state while preserving any key with a pending timer, an in-flight PUT, or a
// local write made after this GET started (compared against `snap`).
export function mergeServerView(
  current: Values,
  server: Values,
  snap: ReadonlyMap<string, number>,
  curRev: ReadonlyMap<string, number>,
  activePending: ReadonlySet<string>,
  activePut: ReadonlySet<string>,
): Values {
  const next: Values = { ...server }
  const keepKeys = new Set<string>([...activePending, ...activePut, ...curRev.keys()])
  for (const k of keepKeys) {
    const dirty = activePending.has(k) || activePut.has(k) || (curRev.get(k) ?? 0) !== (snap.get(k) ?? 0)
    if (!dirty) continue
    if (current[k] === undefined) delete next[k]
    else next[k] = current[k]
  }
  return next
}

// The server's values, once on startup and again whenever refreshView() runs (tab focus/visibility or on demand).
// Server values win over the mirror, except for keys with an unsent/in-flight local write or a write made after the
// GET began. On first load, any legacy localStorage key the server lacks is seeded then removed.
let loaded = false
let lastFetched = 0
let inFlightGet: Promise<void> | undefined

function fetchServerView(initial: boolean): Promise<void> {
  if (typeof fetch === "undefined") return Promise.resolve()
  if (inFlightGet) return inFlightGet
  const snap = new Map(keyRev)
  const req = fetch("/api/view")
    .then((r) => (r.ok ? (r.json() as Promise<Values>) : Promise.reject(new Error(String(r.status)))))
    .then((server) => {
      const next = mergeServerView(values, server, snap, keyRev, new Set(pending.keys()), new Set(inFlightPut.keys()))
      if (initial) {
        for (const [key, [oldKey, parse]] of olds) {
          const raw = readOld(oldKey)
          if (raw === null) continue
          if (next[key] === undefined) {
            try {
              const v = parse(raw)
              if (v !== undefined) {
                next[key] = v
                values = next
                put(key)
              }
            } catch {
              // unreadable: dropped with the old key
            }
          }
          removeOld(oldKey)
        }
      }
      values = next
      loaded = true
      lastFetched = Date.now()
      writeMirror()
      notify()
    })
    .catch(() => {
      // no server (offline, a static preview): the mirror stands
    })
    .finally(() => {
      if (inFlightGet === req) inFlightGet = undefined
    })
  inFlightGet = req
  return req
}

export const ready: Promise<void> = fetchServerView(true)
export const refreshView = (opts?: { minAgeMs?: number }): Promise<void> => {
  if (opts?.minAgeMs && loaded && Date.now() - lastFetched < opts.minAgeMs) return Promise.resolve()
  return fetchServerView(!loaded)
}
export const isLoaded = () => loaded

// Leaving the page: send what's still waiting. Returning to the tab: pull fresher cross-device state.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    for (const [key, t] of pending) {
      clearTimeout(t)
      put(key)
    }
  })
  window.addEventListener("focus", () => void refreshView({ minAgeMs: 3000 }))
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void refreshView({ minAgeMs: 3000 })
    })
  }
  // Another tab on this device changed something: follow it.
  window.addEventListener("storage", (e) => {
    if (e.key !== MIRROR) return
    const theirs = readMirror()
    for (const k of pending.keys()) theirs[k] = values[k]
    for (const k of inFlightPut.keys()) theirs[k] = values[k]
    values = theirs
    notify()
  })
}

export const getView = <T>(key: string, initial: T): T => (values[key] === undefined ? initial : (values[key] as T))

// Set (undefined or null forgets it). The mirror now, the server after DEBOUNCE.
export function setView(key: string, value: unknown) {
  keyRev.set(key, (keyRev.get(key) ?? 0) + 1)
  if (value === undefined || value === null) {
    values = { ...values }
    delete values[key]
  } else values = { ...values, [key]: value }
  writeMirror()
  clearTimeout(pending.get(key))
  pending.set(key, setTimeout(() => put(key), DEBOUNCE))
  notify()
}

export const onView = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

// [value, set] for this key; initial when nothing is kept. set takes a value or an updater, like useState's.
export function useView<T>(key: string, initial: T): [T, (v: T | ((old: T) => T)) => void] {
  const kept = useSyncExternalStore(onView, () => values[key]) as T | undefined
  const set = useCallback(
    (v: T | ((old: T) => T)) => setView(key, typeof v === "function" ? (v as (old: T) => T)(getView(key, initial)) : v),
    // initial is a default, read only when nothing is kept; a new literal each render shouldn't make a new setter
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )
  return [kept === undefined ? initial : kept, set]
}
