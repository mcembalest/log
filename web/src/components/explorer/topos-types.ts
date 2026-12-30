// Wire format of GET /api/explorer/topos (explorer/topos-entities.ts): the one list of devices, accounts, organs and
// threads that Organigram, Timeweave and Timewire all draw from. No DOM, no React.

export interface ToposSource {
  /** "device:<id>" or "app:<grant id>"; the same key names the sender of a message in every view. */
  key: string
  kind: "device" | "account"
  label: string
  sub?: string
  /** host: serves the threads' model and sends no messages. past: wrote once, but has no grant now. */
  status: "active" | "host" | "unconnected" | "past"
  /** Id in instance/mesh.json, when it is configured there. */
  configId?: string
  /** Messages it sent over the whole history. */
  total: number
  lastAt: number | null
  /** Flat [hour, messages, hour, messages, …], hours since 1970 UTC, ascending. */
  hours: number[]
  /**
   * Devices only: where its messages pass before a thread, as Organigram draws it. "web:log" is the built-in Log web
   * gateway; "app:<grant>" an account the device signs in to. Absent means Log web.
   */
  routes?: Array<{ to: string; kind: "web" | "account" }>
}

export interface ToposOrgan {
  role: string
  id: number
  label: string
}

export interface ToposThread {
  id: number
  title: string
  /** Room this thread lives in; null for the main chat and for deleted threads. */
  home: number | null
  room: boolean
  /** Organ role, for organs only. */
  organ?: string
  deleted?: boolean
  /** Messages received and written over the whole history; 0 for a catalogued thread nobody has written in. */
  total: number
}

export interface ToposEntities {
  at: number
  root: number
  sources: ToposSource[]
  organs: ToposOrgan[]
  /** The room the organs live in: a folder, never an organ itself. */
  organRoom?: number
  threads: ToposThread[]
}
