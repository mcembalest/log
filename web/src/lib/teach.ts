// How Log works (components/teach): one modal of diagram tabs, the whole and one per organ, completely faithful and
// simple. Every picture has the same three rows: what the user sees on top, who
// writes and reads in the middle, what it keeps at the bottom. Opened from anywhere with openTeach(topic)
// (lib/modals), or by the link /#teach/<topic> (/#about is the Log tab). Kept tiny: it is in the main bundle, the
// tabs' bodies are a lazy chunk. The labels live here so the tab bar shows at once.
import { names } from "./vocabulary.ts"
export const LESSONS = [
  { topic: "log", short: "Log", title: "Log", description: "Main, folders and files have their own threads. Topos shows the current arrangement in Organigram and the history in Timeweave and Timewire." },
  { topic: "library", short: names.library, title: names.library, description: "What the work reads and cites: the user's files in ~/.log-server/library, the catalog records the README is drawn from, and their place in each thing." },
  { topic: "memory", short: "Memory", title: "Memory", description: "What log knows and what it has in mind: the memory table, every thread's verbatim history, its standing asks and its keys." },
  { topic: "todos", short: "Todos", title: "Todos", description: "One list across threads. Each Todo has an owner. A gate asks for a decision." },
  { topic: "artifacts", short: names.files, title: `${names.files} and ${names.folders.toLowerCase()}`, description: "Log files keep their versions and threads. Folders can hold files and other folders, with a thread of their own." },
  { topic: "workers", short: "Workers", title: "Workers", description: "How a thread delegates work, follows the job and reviews its result." },
  { topic: "services", short: "Services", title: "Background services", description: "How background processes support the server." },
  { topic: "usage", short: "Usage", title: "Usage", description: "Today, Health, Lifetime and Workers show calls, cache use and cost by thread, payer and job." },
  { topic: "ui", short: "UI", title: "UI", description: "One app on the Mac, the phone and any browser: taps are counted, and the UI thread changes it through workers." },
] as const

export type Tab = (typeof LESSONS)[number]["topic"]
export type Topic = Tab
export const tabOf = (t: Topic): Tab => t
export const lesson = (t: Topic): { title: string; description: string } => LESSONS.find((l) => l.topic === t)!

// Old links still open the right tab: the folded topic lessons, the renamed or merged tabs (ref is Library, threads is Artifacts, rex is Workers, Where it runs went into Log's part modals), and
// pi-durable, a part of Log.
export const FOLDED: Record<string, Topic> = { rexcel: "workers", rex: "workers", ref: "library", threads: "artifacts", rooms: "artifacts", cost: "usage", durable: "log", system: "log" }

// No text in a diagram renders below text-meta (11px, web/UI.md). A picture too narrow for that at its smallest text
// keeps its size and scrolls sideways inside its frame (kit.tsx, legible) instead of shrinking.
export const MIN_TEXT_PX = 11
