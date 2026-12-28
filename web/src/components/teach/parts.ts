// Every part of How Log works' pictures, as data: one entry per part, drawn by one renderer (PartModal.tsx) at
// #teach/<tab>/<part>. A picture names a part by its id (part="todos/gate"); a part's links name more parts, so depth
// has no limit. A tab's surface is its pictures only: no caption and no hint (graphs.ts).
//
// web/src/components/teach/check.ts imports this file (Node strips types), so it is data only: no imports but
// types, no JSX. It fails on a part id with no entry, an entry no picture reaches,
// a dead link, or a code link whose file doesn't exist or doesn't contain its symbol.
//
// A code link is file#symbol, never file:line: { file, sym } names a function, const or export (for a .tla an action or
// invariant, for a .md a heading), so it stays true while the file around it changes and needs no re-anchoring.
// Every claim a part makes cites one. Ids are <tab>/<slug>; a part shared by tabs lives under the tab that explains it.

export type Kind = "run" | "disk" | "outside" | "conv" | "loose" | "cross"
export type Link =
  | { part: string } // another part
  | { tab: string } // a tab of How Log works
  | { file: string; sym?: string; does?: string } // the code, opened in the file viewer at its symbol: repo-relative, or ~/…
  | { memo: string } // an organ's memo
  | { commit: string; subject: string } // a commit in the repo
export type Part = { id: string; name: string; sub?: string; kind?: Kind; lines: string[]; inside?: string[]; links?: Link[] }

// The TLA+ specs a picture draws a lifecycle from (specs/tla). A picture names an action only as act("Name");
// check.ts fails on a name its spec doesn't define and, for a spec with `all`, on an action of the spec's Next that is
// neither drawn nor linked ({ file: spec, sym: action }) from a part a picture reaches.
export const SPECS: Record<string, { file: string; all?: boolean }> = {
  todo: { file: "specs/tla/TodoLifecycle.tla", all: true },
  lock: { file: "specs/tla/LandLock.tla" },
}

// The repo, as the file viewer reaches it.
const REPO = "~/Code/log/"
export const fileOf = (l: { file: string }) => ({ path: l.file.startsWith("~") ? l.file : REPO + l.file })

import { MORE } from "./parts-more.ts"

export const PARTS: Part[] = [
  // ---- Log: the whole ----
  {
    id: "log/max",
    name: "User",
    sub: "the one person Log serves",
    lines: ["You can talk to Main or open a room or artifact directly. Each thread keeps its own history."],
    links: [{ part: "log/talks" }, { part: "todos/gate" }, { tab: "ui" }],
  },
  {
    id: "log/talks",
    name: "talks · reads · taps",
    sub: "The user and the main chat",
    lines: ["A message goes in as POST /api/send and becomes a log.user entry; every entry log commits comes back to every open view over /api/events.", "A tap on a gate's choice goes to the todo's owner as [todo <id>]; a voice memo (via the optional voice plugin) is transcribed and goes in as their message."],
    links: [
      { file: "server/inputs.ts", sym: "userInput", does: "The user's message and its log.user entry" },
      { file: "server/integrations.ts", sym: "voiceSettings", does: "optional voice plugin settings" },
      { file: "log.ts", sym: "todoWord", does: "a tap on a gate, to the Todos thread" },
      { part: "log/entries" },
    ],
  },
  {
    id: "log/main",
    name: "the main chat",
    sub: "log, the agent",
    lines: ["The main conversation is the root of the room tree. pi-durable makes it durable: every step is committed to log.sqlite before it shows.", "Its model turns run on a harness; its tools reach every organ."],
    links: [
      { file: "log.ts", sym: "root", does: "the root conversation, the same one every start" },
      { part: "log/durable" },
      { part: "log/harness" },
      { part: "log/tools" },
      { part: "artifacts/thread" },
    ],
  },
  {
    id: "log/durable",
    name: "pi-durable",
    sub: "the conversation, made durable",
    lines: ["Every turn and tool call is a durable task in log.sqlite; after a kill, launchd starts log again and the same root carries on where it was."],
    links: [
      { file: "log.ts", sym: "openNodeSqliteStorage", does: "opens log.sqlite" },
      { file: "~/Code/log/node_modules/@earendil-works/pi-durable/README.md", sym: "Persist and Resume", does: "how resuming works" },
      { part: "log/resume" },
      { part: "log/codemode" },
      { part: "log/sqlite" },
    ],
  },
  {
    id: "log/resume",
    name: "resumes after a kill",
    lines: ["log calls harness.resume() once as it starts: whatever was mid-turn carries on, and an interrupted bash or edit is reported, never run twice."],
    links: [
      { file: "log.ts", sym: "resume", does: "called once as log starts" },
      { part: "log/process" },
    ],
  },
  {
    id: "log/codemode",
    name: "code mode",
    sub: "one script, the same tools",
    lines: ["The model may answer with one JavaScript script that calls the same tools in a sandbox, so many reads come back as a few lines; each result is journaled, so a script resumes too."],
    links: [{ file: "log.ts", sym: "createCodemodeExtension", does: "installs code mode" }],
  },
  {
    id: "log/harness",
    name: "the harness",
    sub: "what runs a turn's model calls",
    lines: ["A HarnessAdapter declares how a thread's turns run and what they measure: pi-ai for a direct API model (Neon on AP's key), or an agent CLI over ACP (Neon on Personal AI Pro).", "The view shows only what the harness says it measures."],
    links: [
      { file: "harness/harness.ts", sym: "HarnessAdapter", does: "the seam and its capabilities" },
      { file: "harness/acp.ts", does: "the generic external harness" },
      { file: "harness/agy.ts", does: "Neon on AI Pro, a thin preset on it" },
      { file: "harness/models.ts", sym: "MODELS", does: "NeonApi: Neon direct via pi-ai (Keychain key)" },
      { file: "harness/drivers.ts", sym: "drivers", does: "the contact card's Threads, Workers and Nightly rows: model + harness + payer" },
      { file: "server/config.ts", sym: "SCHEMA", does: "one versioned config for every setting, with generations and rollback" },
      { file: "server/config-api.ts", sym: "configRoutes", does: "GET/POST /api/config and /api/watchers for the contact card" },
      { part: "usage/billing" },
    ],
  },
  {
    id: "log/tools",
    name: "tools",
    sub: "how the main chat reaches the organs",
    lines: [
      "bash, read, edit and write; artifact makes, tells, flags and dresses; keys, standing, history and incident are script-only.",
      "todo edits the user's list only for explicitly allowlisted organs (TODO_ORGAN_ROLES) or a thread's own todos; new organs and membrane threads start without it.",
    ],
    links: [
      { file: "todos/tool.ts", sym: "todoTool", does: "the todo tool" }, { file: "todos/owners.ts", sym: "ownersKeepTodos", does: "a thread that owns a todo edits its own items, no relay" },
      { file: "server/organs.ts", sym: "TODO_ORGAN_ROLES", does: "explicit organ allowlist for shared todo access" },
      { file: "artifacts/tool.ts", sym: "artifactTool", does: "the artifact tool" },
      { file: "memory/history.ts", sym: "historyTool", does: "searches a thread's own verbatim entries" },
      { file: "memory/incident.ts", sym: "incidentTool", does: "records a compaction incident as an entry" },
    ],
  },
  {
    id: "log/bus",
    name: "message bus",
    sub: "tell · flag · job notes · listener events",
    lines: ["Threads mail each other: a tell carries its kind (ask, report, fyi) and refs checked on sending; a flag climbs the rooms to the main chat; job notes and listener events reach whoever set them.", "A working thread reads mail at once; an idle one at its next wake, or now when it can't wait."],
    links: [
      { part: "artifacts/tell" },
      { part: "workers/notes" },
      { part: "log/listeners" },
      { part: "artifacts/latent" },
    ],
  },
  {
    id: "log/listeners",
    name: "listener events",
    sub: "a thread's watches on outside things",
    lines: ["A thread can watch a source, such as a software release or a daily clock; one 60-second tick polls the due ones and notes each match to that thread.",],
    links: [
      { file: "server/activity.ts", sym: "isThreadMuted", does: "scheduled activity and inherited room mutes" },
      { file: "server/listeners.ts", sym: "startListeners", does: "the tick and its delivery" },
      { file: "server/pr-reconcile.ts", sym: "createPrReconciler", does: "worker and read-only GitHub PR reconciliation into durable follow-up handoffs" },
    ],
  },
  {
    id: "log/sqlite",
    name: "log.sqlite",
    sub: "the SQLite file everything is kept in",
    lines: ["One SQLite file holds every thread's entries, the documents (the Todos list, each artifact and room), and the state code keeps: log_state, keys, pins, listeners.", "Writing people author stays in their own files."],
    links: [
      { file: "server/state.ts", sym: "stateDb", does: "log_state: the state that used to sit in side files" },
      { part: "log/entries" },
      { part: "log/files" },
      { part: "log/backup" },
      { part: "log/process" },
    ],
  },
  {
    id: "log/entries",
    name: "entries",
    sub: "every step, in order",
    lines: ["log.user is the user's message; pi.assistant a model turn with its tokens; pi.tool-result a tool's result; pi.compaction a compaction; log.event a job or listener note; log.third another thread's tell."],
    links: [
      { file: "server/inputs.ts", sym: "userInput", does: "a log.user entry" },
      { file: "artifacts/docs.ts", sym: "THIRD", does: "a log.third entry" },
      { part: "memory/entries" },
    ],
  },
  {
    id: "log/files",
    name: "your files",
    sub: "~/Artifacts, ~/.log-server/library",
    lines: ["What people write as documents stays in ordinary files, readable without Log running: memos in ~/Artifacts, reading in ~/.log-server/library.", "Durable facts and state that code writes live in log.sqlite."],
    links: [{ part: "memory/table" }, { part: "artifacts/files" }, { part: "library/files" }, { file: "server/state.ts", sym: "stateDb", does: "where code-written state goes" }],
  },
  {
    id: "log/backup",
    name: "backups",
    sub: "daily: local, and restic on R2",
    lines: ["Each day a snapshot of log.sqlite (memory included) and code bundles go to backups/ (newest 3 stay); restic then sends ~/Artifacts, ~/.log-server/library, media/, the bundles and a slim database copy to R2, encrypted.", "The slim copy keeps the thread history, not tool results, system prompts or runtime tables; the full database stays local. restic keeps 14 days, 8 weeks and 12 months."],
    links: [
      { file: "server/integrations.ts", sym: "backupSettings", does: "daily backup settings" },
      { file: "server/optional.ts", sym: "BACKUP_DIR", does: "where the local dailies go" },
    ],
  },
  {
    id: "log/process",
    name: "where it runs",
    sub: "one Bun process, the last good commit",
    lines: ["One Bun process serves the app, the harness and the timers from ~/.log-server/live, the active release.", "A watchdog checks it every minute and pushes the user; a dead-man on Cloudflare pushes them if the mini itself goes quiet."],
    links: [
      { file: "server/release.ts", sym: "releaseIdentity", does: "the release reported by the running server" },
      { file: "log.ts", sym: "SERVER_LABEL", does: "the server's launchd job" },
      { part: "services/launchd" },
      { part: "log/plugins" },
      { part: "log/resume" },
    ],
  },
  {
    id: "log/plugins",
    name: "plugins",
    sub: "optional organs",
    lines: ["Tweets, sharing and its feedback, reading, scan, the night routine and voice load as plugins; core log runs without them. LOG_PLUGINS picks which load."],
    links: [
      { file: "server/plugins.ts", sym: "createPluginRegistry", does: "the plugin seam" },
      { file: "server/optional.ts", sym: "loadOptionalModules", does: "loads optional instance plugins" },
      { file: "docs/instances.md", sym: "External plugin seam (`createInstance`)", does: "private instance layout" },
    ],
  },

  // ---- Library ----
  {
    id: "library/view",
    name: "Library",
    sub: "the sidebar's book",
    lines: ["~/.log-server/library as a library: Reading, Research by topic, Docs and Hardware, with titles and authors from the names and the README."],
    links: [{ part: "library/item" }, { part: "library/mentions" },
      { file: "web/src/components/systems.tsx", sym: "SYSTEMS", does: "Library in the sidebar" },
      { file: "web/src/components/Library.tsx", sym: "SECTIONS", does: "its sections" },
      { file: "web/src/components/Library.tsx", sym: "fromReadme", does: "titles from the README" },
    ],
  },
  {
    id: "library/item",
    name: "an item",
    sub: "its text, its Annotated scan",
    lines: ["A paper or book opens in the file viewer, a PDF by range so page 1 comes first; the user's pen-marked scan of it is its Annotated tab."],
    links: [{ file: "ref/files.ts", sym: "handleFiles", does: "serves ~/.log-server/library read-only, refusing secrets" }, { part: "library/scan" }, { part: "library/place" }],
  },
  {
    id: "library/mentions",
    name: "Source, citations & threads",
    lines: ["Follow a Library source to its versioned fingerprint, catalog note, citing artifacts, decisions/memory, threads and todos; one tap opens the item beside a thread or jumps to what it influenced."],
    links: [
      { file: "ref/mentions.ts", sym: "makeMentions", does: "which threads mention a file" },
      { file: "ref/provenance.ts", sym: "makeProvenance", does: "versioned source, catalog, artifacts, memory and todos" },
      { file: "web/src/components/RefProvenance.tsx", sym: "RefProvenance", does: "the provenance popover" },
    ],
  },
  {
    id: "library/scan",
    name: "Scan.app",
    sub: "The user's desk scanner",
    lines: ["Shoots the user's pen-marked pages with the overhead scanner on their desk and saves them as annotated.pdf in the paper's own folder."],
    links: [{ file: "~/Code/scan/scan.swift", does: "the app" }, { part: "library/hardware" }],
  },
  {
    id: "library/hardware",
    name: "hardware/",
    sub: "the scanner's notes",
    lines: ["The overhead scanner: a camera and its foot pedal, and how Scan.app reads them."],
    links: [{ file: "~/.log-server/library/hardware/czur-shine-1300/README.md", does: "the scanner's notes" }],
  },
  {
    id: "library/log",
    name: "log, workers",
    sub: "add sources, keep the catalog",
    lines: ["They fetch the closest, most reputable copy when the work needs it, a .txt beside each PDF to search; the catalog entry is set with ref-catalog.ts, never by hand."],
    links: [{ part: "library/sets" }, { part: "library/free-copies" }, { file: "log.ts", sym: "preamble", does: "the prompt points log at ~/.log-server/library/README.md" }],
  },
  {
    id: "library/free-copies",
    name: "legal free copies only",
    lines: ["A book or paper with no legal free copy gets a catalog entry marked (no file), often noting it can be scanned."],
    links: [{ file: "memory/memtable.ts", sym: "readTopic", does: "The user's rule: the memory topic projects/library" }],
  },
  {
    id: "library/max",
    name: "User",
    sub: "reads",
    lines: ["Read on your Mac or phone. Library remembers your place across devices."],
    links: [{ part: "library/place" }, { part: "library/view" }],
  },
  {
    id: "library/scans",
    name: "writes scans",
    lines: ["Scan.app writes annotated.pdf beside the paper it marks up, in ~/.log-server/library/reading/."],
    links: [{ part: "library/scan" }],
  },
  {
    id: "library/sets",
    name: "sets catalog records",
    lines: ["bun scripts/ref-catalog.ts set or rm changes one record of the store ref-catalog; render writes the README from all of them, and check diffs disk against the catalog both ways."],
    links: [
      { file: "scripts/ref-catalog.ts", sym: "STORE", does: "the store" },
      { file: "scripts/ref-catalog.ts", sym: "records", does: "the records, in order" },
    ],
  },
  {
    id: "library/place",
    name: "your place",
    lines: ["Where the user is in each thing, written by the reader through /api/reading into one log_state record, shared by the phone and the Mac."],
    links: [{ file: "ref/reading.ts", sym: "handleReading", does: "GET and PUT /api/reading" }, { part: "library/reading" }],
  },
  {
    id: "library/files",
    name: "~/.log-server/library",
    sub: "The user's own files",
    lines: ["reading/ in one flat folder named author-year-title, software/ with each tool's docs and its update.sh, hardware/, and images/."],
    links: [{ part: "library/readme" }, { part: "library/hardware" }, { part: "log/files" }],
  },
  {
    id: "library/readme",
    name: "README.md",
    sub: "a view of the catalog records",
    lines: ["Generated from the ref-catalog records; render refuses to overwrite it if someone edited it by hand since the last render.", "It is a view: the records are the source."],
    links: [
      { file: "scripts/ref-catalog.ts", sym: "HEADER", does: "the generated header: edit with the script" },
      { file: "scripts/ref-catalog.ts", sym: "render", does: "writes the README from the records" },
      { part: "library/catalog" },
    ],
  },
  {
    id: "library/renders",
    name: "renders",
    lines: ["ref-catalog.ts render writes ~/.log-server/library/README.md from the records, in their order."],
    links: [{ file: "scripts/ref-catalog.ts", sym: "render", does: "the render" }, { part: "library/readme" }],
  },
  {
    id: "library/catalog",
    name: "ref-catalog",
    sub: "log_state, a record per entry",
    lines: ["One record per README entry, keyed by its path: its section, its text and its order. Lines that are no entry are kept as notes of their section."],
    links: [{ file: "scripts/ref-catalog.ts", sym: "parse", does: "README text into records" }, { part: "library/sets" }, { part: "log/sqlite" }],
  },
  {
    id: "library/reading",
    name: "reading",
    sub: "log_state, your place",
    lines: ["One log_state document: the user's place in each thing they read."],
    links: [{ file: "ref/reading.ts", sym: "handleReading", does: "reads and writes it" }],
  },

  // ---- Memory ----
  {
    id: "memory/view",
    name: "Memory",
    sub: "what the Log knows, and what it has in mind",
    lines: ["Every part that can steer log, each a row saying how it reaches the model: always, by compaction, or on demand.", "The user pins or unpins a topic here, opens one to edit, or corrects the context."],
    links: [{ part: "memory/topic" }, { file: "web/src/components/MemoryModal.tsx", sym: "MemoryModal", does: "the window" }, { file: "memory/memory.ts", sym: "handleMemory", does: "its data and its writes" }],
  },
  {
    id: "memory/prompt",
    name: "the prompt",
    lines: ["log's own rules, in sections the code writes, lead every thread's prompt, before its pinned topics, standing asks and keys."],
    links: [{ file: "log.ts", sym: "sections", does: "the prompt's sections" }, { part: "memory/thread" }],
  },
  {
    id: "memory/topic",
    name: "a topic",
    sub: "opened, edited by the user",
    lines: ["A memory topic opens in the window; the user's edit is a new version, written only if the topic hasn't changed since they opened it."],
    links: [{ file: "web/src/components/MemoryTopic.tsx", sym: "TopicView", does: "shows and edits it" }, { file: "memory/memory.ts", sym: "handleMemory", does: "POST /api/memory/topic: a row by max" }],
  },
  {
    id: "memory/summary",
    name: "the compaction",
    sub: "what stands in for older entries",
    lines: ["The latest compaction's fixed text, in full: the thread's open todos, the user's own messages from the replaced range word for word, and a pointer to history."],
    links: [{ file: "web/src/components/MemoryModal.tsx", sym: "SummaryView", does: "shows it" }, { part: "memory/compaction" }],
  },
  {
    id: "memory/max",
    name: "User",
    sub: "pins, edits, corrects",
    lines: ["You can pin, edit or correct a memory topic."],
    links: [{ part: "memory/pins-arrow" }, { part: "memory/edits" }],
  },
  {
    id: "memory/thread",
    name: "every thread",
    sub: "pinned topics in mind every turn",
    lines: ["The main chat and every artifact or room thread get the same sections before every model call: the pinned topics, the thread's standing asks and its keys.", "It writes facts with tools.memory, keys and asks as they happen."],
    links: [
      { part: "memory/prompt" },
      { file: "memory/memory.ts", sym: "pinnedSection", does: "the pinned topics, read before every request" },
      { file: "memory/standing.ts", sym: "standingSection", does: "the standing asks" },
      { file: "memory/keys.ts", sym: "keysSection", does: "the keys" },
    ],
  },
  {
    id: "memory/compaction",
    name: "compaction",
    sub: "lossless, no model call",
    lines: ["When a thread nears 400k tokens, the older entries are replaced in context by a fixed text the code builds, and about 20k tokens of the newest stay verbatim.", "Nothing is deleted: every entry stays in log.sqlite."],
    links: [
      { file: "harness/compaction.ts", sym: "compactionHook", does: "every compaction, with no model call" },
      { file: "harness/compaction.ts", sym: "compactionText", does: "the fixed text" },
      { file: "usage/cost.ts", sym: "COMPACT_AT", does: "where it starts" },
    ],
  },
  {
    id: "memory/edits",
    name: "edits",
    lines: ["The user's edit of a topic is a new row by max; the version before stays."],
    links: [{ file: "memory/memory.ts", sym: "handleMemory", does: "the write" }],
  },
  {
    id: "memory/pins-arrow",
    name: "pins",
    lines: ["A pin adds a row to the pins table in log.sqlite, at the end; an unpin removes it. A pin is in mind from the next turn."],
    links: [{ file: "memory/pins.ts", sym: "addPin", does: "adds a pin row" }, { file: "memory/memory.ts", sym: "handleMemory", does: "POST /api/memory/pin" }],
  },
  {
    id: "memory/facts",
    name: "reads · writes",
    lines: ["A thread reads the pinned topics every turn and any other topic when it needs it; it writes each durable fact the user states to the right topic, citing their message."],
    links: [{ file: "memory/memory.ts", sym: "pinnedSection", does: "the pinned topics, every turn" }, { file: "memory/memtable.ts", sym: "memoryTool", does: "tools.memory" }, { part: "memory/table" }],
  },
  {
    id: "memory/recall",
    name: "recall",
    sub: "what rides along with the user's message",
    lines: [
      "With each message of the user's, the unpinned topic paragraphs and past messages of their nearest in meaning ride along, each with its source.",
      "Local embeddings, about 65 ms, free; in the message, not the prompt, so the cache holds. On in every thread.",
    ],
    links: [
      { file: "memory/recall.ts", sym: "openRecall", does: "the index and the search" },
      { file: "log.ts", sym: "recalled", does: "adds it to the user's message" },
    ],
  },
  {
    id: "memory/table",
    name: "memory",
    sub: "a table in log.sqlite",
    lines: ["One topic per fact area, grouped by the first part of its path; every version is a row, each citing the entries it rests on.", "The old git history came in version for version; all but 3 of the 22 topics now cite the user's entries, the rest as they are touched."],
    links: [{ file: "memory/memtable.ts", sym: "writeTopic", does: "every write is a new row" }, { part: "log/files" }],
  },
  {
    id: "memory/pinned",
    name: "pins",
    sub: "which topics are always in mind",
    lines: ["Rows of the pins table in log.sqlite; today only core is pinned, about 480 tokens, every line quoting the user with its entry id, in every prompt."],
    links: [
      { file: "memory/pins.ts", sym: "pinPaths", does: "the pinned paths, in order" },
      { file: "memory/memory.ts", sym: "PIN_CAP", does: "the budget" },
    ],
  },
  {
    id: "memory/entries",
    name: "entries",
    sub: "every thread, verbatim",
    lines: ["Every message, tool call and result of every thread, in order, never deleted; a thread searches its own with the history tool rather than guessing."],
    links: [{ file: "memory/history.ts", sym: "historyTool", does: "searches a thread's entries" }, { part: "log/entries" }],
  },
  {
    id: "memory/keys",
    name: "keys",
    sub: "promises, waits, constraints",
    lines: ["A thread's promises, waits and constraints, written to the keys table as they happen; a key leaves only when superseded or retired, so compaction can't lose it."],
    links: [{ file: "memory/keys.ts", sym: "keysTool", does: "writes a key" }, { file: "memory/keys.ts", sym: "KINDS", does: "the kinds" }],
  },
  {
    id: "memory/standing",
    name: "standing",
    sub: "rows, the user's standing asks",
    lines: ["Rows of the standing table: the user's lasting asks for a thread's work, in their own words, only what they said or confirmed, checked against their message; replacing one appends a row."],
    links: [{ file: "memory/standing.ts", sym: "standingTool", does: "records an ask" }, { file: "memory/standing.ts", sym: "readLedger", does: "a thread's ledger from its rows" }],
  },

  // ---- Todos ----
  {
    id: "todos/list",
    name: "Todos",
    sub: "by whose move it is",
    lines: ["Your move holds the gates and what only the user can do; Log's move, what log or a worker is on, each with its holdup line.", "Someday folds away; done items fold into Done today and the Logbook."],
    links: [
      { part: "todos/todo" },
      { file: "web/src/components/TodosList.tsx", sym: "TodosBody", does: "the list" },
      { file: "web/src/components/TodosList.tsx", sym: "TodosModal", does: "the Todos surface" },
      { part: "todos/holdup" },
      { part: "todos/star" },
    ],
  },
  {
    id: "todos/holdup",
    name: "the holdup line",
    sub: "what a todo waits on, now",
    lines: ["One line, worded from the server's records, never by a model: running in which cel, blocked, checking or waiting."],
    links: [
      { file: "web/src/components/HoldupLine.tsx", sym: "HoldupLine", does: "the line" },
      { file: "web/src/lib/holdup.ts", sym: "HoldupState", does: "its states" },
      { file: "todos/prs.ts", sym: "reconcilePrs", does: "canonical PR obligations on TodoItem.prs and pure reconciliation" },
      { file: "server/pr-reconcile.ts", sym: "createPrReconciler", does: "full-SHA PR observation and durable owner follow-ups" },
    ],
  },
  {
    id: "todos/star",
    name: "★ priority",
    lines: ["The user stars a todo in its window; it floats to the top of its group, is never parked, and the star goes when it is done."],
    links: [{ file: "todos/todos.ts", sym: "withPriority", does: "the star" }],
  },
  {
    id: "todos/gate",
    name: "a gate",
    sub: "a decision only the user makes",
    lines: ["A question with its choices as buttons and detail behind a tap; each new one is pushed to their phone once and counted in the menu bar.", "An open gate past 7 days is parked, silently."],
    links: [
      { file: "server/push.ts", sym: "gatePushes", does: "each new gate, pushed once" },
      { file: "app/log.swift", sym: "pollNeeds", does: "the menu bar's count" },
      { file: "todos/todos.ts", sym: "gateConfig", does: "the cap and the days before a question is put away, from the config" },
      { part: "todos/cap" },
      { part: "usage/gate" },
    ],
  },
  {
    id: "todos/cap",
    name: "at most 8 open gates",
    lines: ["A write past 8 open gates still stands; the tool's answer says it is over the cap and asks to fold new questions into an existing gate."],
    links: [{ file: "todos/tool.ts", sym: "todoTool", does: "the over-cap note" }],
  },
  {
    id: "todos/todo",
    name: "a todo",
    sub: "its owner's thread, the todo on top",
    lines: ["A thread's todo opens as that thread, the todo pinned above the chat; only the main chat's keep a window of their own.", "What was done comes first, under the outcome: the jobs that worked it and every commit in any repo whose Todo: trailer names it."],
    links: [{ file: "todos/view.ts", sym: "todoView", does: "GET /api/todos/<id>" }, { file: "todos/view.ts", sym: "declared", does: "the commits that name it" }],
  },
  {
    id: "todos/max",
    name: "User",
    sub: "taps a choice",
    lines: ["Your tap updates the todo in every open view and sends it back to its owner."],
    links: [{ part: "todos/tap" }],
  },
  {
    id: "todos/tap",
    name: "a tap",
    sub: "[todo <id>] → its owner",
    lines: ["The tap goes to the thread that owns the todo, the Todos thread when main owns it.", "It stays pending until the owner writes the todo; after 30 minutes untouched it shows as not handled."],
    links: [
      { file: "log.ts", sym: "todoWord", does: "marks it and sends it on" },
      { file: "todos/todos.ts", sym: "withPending", does: "pending" },
      { file: "todos/todos.ts", sym: "expirePending", does: "not handled" },
    ],
  },
  {
    id: "todos/threads",
    name: "its writers",
    sub: "each owner writes its own",
    lines: ["Every owner thread, the main chat among them, adds and closes its own items on the user's one list.", "Todos maintains the shared list. Questions that need your answer stay attached to a todo until you respond."],
    links: [{ file: "todos/todos.ts", sym: "sharedList", does: "the shared list" }, { file: "todos/owners.ts", sym: "ownersKeepTodos", does: "owners edit their own" }, { file: "todos/tool.ts", sym: "staleIds", does: "the refusal" }],
  },
  {
    id: "todos/tool",
    name: "the todo tool",
    lines: ["Patches or the whole list: text, status, next step, a gate with its choices and detail, an outcome, an owner; the server keeps the times."],
    links: [{ file: "todos/tool.ts", sym: "todoTool", does: "the tool" }, { file: "todos/todos.ts", sym: "merge", does: "what each write carries over" }],
  },
  {
    id: "todos/rules",
    name: "log, by rule",
    lines: ["The server writes the list too: it parks a gate past 7 days, opens the cost gate at a todo's first $100, and marks #ERR when its worker keeps failing."],
    links: [
      { file: "log.ts", sym: "sweep", does: "parks old gates every 10 minutes" },
      { file: "log.ts", sym: "costGate", does: "the cost gate, once a minute" },
      { file: "log.ts", sym: "markTodo", does: "#ERR" },
      { part: "todos/err" },
      { part: "todos/night" },
    ],
  },
  {
    id: "todos/night",
    name: "the night routine",
    sub: "night.ts, at 23:30",
    lines: ["Once a night the server sets a fixed routine as ordinary jobs, each on its own todo: vet the code and these pictures, and vet the memos. No card, no ticks."],
    links: [{ file: "server/night.ts", sym: "ROUTINE", does: "the two jobs" }, { file: "server/config.ts", sym: "SCHEMA", does: "nightly.time, on, model and account" }, { file: "docs/instances.md", sym: "State and instance directories", does: "instance ops and policy files" }],
  },
  {
    id: "todos/err",
    name: "#ERR",
    lines: ["Failed runs within a day mark the todo #ERR, and a success clears it; the owner thread should then make it a gate."],
    links: [{ file: "todos/todos.ts", sym: "withError", does: "the mark" }, { file: "todos/todos.ts", sym: "errorAfter", does: "three failures in a day" }],
  },
  {
    id: "todos/workers",
    name: "workers",
    sub: "commit with Todo: <id>",
    lines: ["A brief names its todo; every commit for it ends with a Todo: trailer, and its job record carries the todo, so the todo lists its work."],
    links: [{ part: "todos/jobs" }, { part: "workers/branch" }, { part: "workers/jobs" }],
  },
  {
    id: "todos/doc",
    name: "log.todos",
    sub: "one document in log.sqlite",
    lines: ["The whole list is one document on the main chat's conversation, replaced on each write, with a revision per item to catch stale writes."],
    links: [{ file: "todos/todos.ts", sym: "Todos", does: "the document" }],
  },
  {
    id: "todos/commits",
    name: "commits",
    sub: "in any repo",
    lines: ["A thread or a worker ends each commit for a todo with a Todo: trailer; every repo under ~/Code is searched for them, and a commit may name several todos."],
    links: [{ file: "todos/view.ts", sym: "declared", does: "the search" }, { part: "todos/workers" }],
  },
  {
    id: "todos/jobs",
    name: "jobs/",
    sub: "a record per job",
    lines: ["Each job record names the todo it worked."],
    links: [{ part: "workers/jobs" }],
  },
  {
    id: "todos/lifecycle",
    name: "a todo's life",
    sub: "TodoLifecycle.tla",
    lines: ["Written from todos.ts and model-checked: every action drawn is in the spec, and the spec's every action is drawn.", "status moves only by the todo tool; the rest happens to an open todo."],
    links: [
      { file: "specs/tla/TodoLifecycle.tla", sym: "Next", does: "the actions" },
      { file: "specs/tla/run.sh", does: "model-checked with the others" },
      { part: "todos/while-open" },
      { part: "todos/holds" },
    ],
  },
  {
    id: "todos/add",
    name: "Add · Drop",
    lines: ["The todo tool puts a new item on the list, pending or active; drop takes one off from any state."],
    links: [{ file: "specs/tla/TodoLifecycle.tla", sym: "Add", does: "in the spec" }, { file: "todos/todos.ts", sym: "merge", does: "in the code" }, { part: "todos/drop" }],
  },
  {
    id: "todos/write",
    name: "Write",
    lines: ["A todo write sets any status, done included, and can reopen a done one; it carries a parked mark, #ERR, the star and a cap only while they still apply."],
    links: [{ file: "specs/tla/TodoLifecycle.tla", sym: "Write", does: "in the spec" }, { file: "todos/todos.ts", sym: "merge", does: "in the code" }],
  },
  {
    id: "todos/drop",
    name: "Drop",
    lines: ["drop takes an item off the list from any state, and everything it carried with it."],
    links: [{ file: "specs/tla/TodoLifecycle.tla", sym: "Drop", does: "in the spec" }, { file: "todos/tool.ts", sym: "todoTool", does: "in the code" }],
  },
  {
    id: "todos/while-open",
    name: "while open",
    lines: ["Tap: the user's choice, pending. Expire: a tap untouched 30 minutes is not handled. Park: a gate past 7 days is parked. Fail: its worker keeps failing, #ERR. Recover: a later success clears #ERR.", "CostGate: Still worth it? at its first $100 or its cap. Star: the user's priority star."],
    links: [
      { file: "specs/tla/TodoLifecycle.tla", sym: "Tap", does: "withPending" },
      { file: "specs/tla/TodoLifecycle.tla", sym: "Expire", does: "expirePending" },
      { file: "specs/tla/TodoLifecycle.tla", sym: "Park", does: "sweepGates" },
      { file: "specs/tla/TodoLifecycle.tla", sym: "Fail", does: "withError" },
      { file: "specs/tla/TodoLifecycle.tla", sym: "Recover", does: "a later success" },
      { file: "specs/tla/TodoLifecycle.tla", sym: "CostGate", does: "costGates" },
      { file: "specs/tla/TodoLifecycle.tla", sym: "Star", does: "withPriority" },
      { part: "todos/rules" },
    ],
  },
  {
    id: "todos/holds",
    name: "always holds",
    lines: ["DoneIsQuiet: a done todo has no #ERR, star, cap or parked gate. ParkedIsGate: only an open gate is parked. CostGateOnce: the $100 gate opens once."],
    links: [
      { file: "specs/tla/TodoLifecycle.tla", sym: "DoneIsQuiet", does: "a done todo is quiet" },
      { file: "specs/tla/TodoLifecycle.tla", sym: "ParkedIsGate", does: "only gates park" },
      { file: "specs/tla/TodoLifecycle.tla", sym: "CostGateOnce", does: "the cost gate opens once" },
    ],
  },

  // ---- Artifacts ----
  {
    id: "artifacts/view",
    name: "Rooms & Artifacts",
    sub: "inside Topos",
    lines: ["The rooms, from the main chat down, and what is homed in each; a thing's preview shows its cost."],
    links: [{ file: "web/src/components/systems.tsx", sym: "SYSTEMS", does: "Topos in the sidebar" }, { part: "artifacts/room" }],
  },
  {
    id: "artifacts/artifact",
    name: "an artifact",
    sub: "its thread beside it",
    lines: ["The document on one side and its thread on the other; every version stays readable, each saying who wrote it."],
    links: [{ part: "artifacts/card" }, { part: "artifacts/outside" }, { file: "web/src/components/ArtifactView.tsx", sym: "ArtifactBody", does: "the artifact and its thread" }, { part: "artifacts/doc" }],
  },
  {
    id: "artifacts/card",
    name: "a card",
    sub: "in the main chat",
    lines: ["The main chat shows only a card for an artifact it made or changed; the card opens it."],
    links: [{ file: "web/src/components/ArtifactCard.tsx", sym: "ArtifactCards", does: "the cards" }],
  },
  {
    id: "artifacts/others",
    name: "other threads",
    lines: ["Any thread can tell another, or flag up to the room above; a thread's work is its own, so others ask rather than edit."],
    links: [{ part: "artifacts/tell" }],
  },
  {
    id: "artifacts/tell",
    name: "tell · flag",
    lines: ["artifact tell mails a third-person message to any thread, read at its next wake or at once with now; a box of only fyi letters waits 24 h, else 6 h.", "A flag goes to the enclosing room. Decisions requiring you can go straight to Main. A flag about a specific todo goes to its owner."],
    links: [{ part: "artifacts/others" }, 
      { file: "server/dispatch.ts", sym: "dispatchFeedback", does: "screen feedback to its owner and a copy to the Log room" },
      { file: "artifacts/docs.ts", sym: "thirdInput", does: "a third-person message" },
      { file: "artifacts/rooms.ts", sym: "flagUp", does: "a flag, up one room" },
      { file: "artifacts/rooms.ts", sym: "guardFlag", does: "retries a flag whose run failed" },
      { part: "artifacts/latent" },
    ],
  },
  {
    id: "artifacts/latent",
    name: "latent",
    sub: "read by the model, folded for the user",
    lines: ["Job notes and third-person tells reach the model unchanged but fold out of the user's view; a turn with nothing for them ends with a quiet ·."],
    links: [{ file: "web/src/components/Transcript.tsx", sym: "foldLatent", does: "how the view folds them" }],
  },
  {
    id: "artifacts/thread",
    name: "its thread",
    sub: "log's model, for this one",
    lines: ["An artifact's thread is a conversation of its own with log's model, tools and sections, plus an instruction about its artifact; it writes the versions with the artifact tool."],
    links: [{ part: "artifacts/entries" }, { file: "artifacts/tool.ts", sym: "artifactTool", does: "create, update, room, move, tell, flag" }],
  },
  {
    id: "artifacts/max",
    name: "User",
    sub: "saves, talks to its thread",
    lines: ["Save an edit to record a version in your name, or ask the thread to make the change."],
    links: [{ file: "artifacts/rooms.ts", sym: "httpWriter", does: "a save from the app is the user's" }],
  },
  {
    id: "artifacts/outside",
    name: "outside",
    sub: "a file edited on disk",
    lines: ["A change made to a backing file outside Log becomes a version labelled edited outside."],
    links: [{ file: "artifacts/filebacked.ts", sym: "OUTSIDE", does: "the label" }, { part: "artifacts/file-backed" }],
  },
  {
    id: "artifacts/versions",
    name: "versions",
    lines: ["Each change is a new version with its writer: a thread, a job, a commit or the user, as far as there is evidence, never a guess."],
    links: [{ file: "artifacts/rooms.ts", sym: "version", does: "a new version" }],
  },
  {
    id: "artifacts/file-backed",
    name: "each version, both ways",
    lines: ["An artifact can be a file: each version is written to it, and a change on disk comes back as a version. The server never commits to git."],
    links: [{ file: "artifacts/filebacked.ts", sym: "writeThrough", does: "a version, written to its file" }, { file: "artifacts/filebacked.ts", sym: "fileInfo", does: "which files can back one" }],
  },
  {
    id: "artifacts/entries",
    name: "entries",
    sub: "each thread's words",
    lines: ["Each artifact's and room's thread is a conversation in log.sqlite, its entries kept like the main chat's."],
    links: [{ part: "log/entries" }],
  },
  {
    id: "artifacts/room",
    name: "rexcel.room",
    sub: "a room's members",
    lines: ["A room is a thread whose document lists its members: the things homed here, which it owns."],
    links: [{ file: "artifacts/rooms.ts", sym: "Room", does: "the document" }, { file: "artifacts/rooms.ts", sym: "members", does: "its members, home or ref" }],
  },
  {
    id: "artifacts/doc",
    name: "rexcel.artifact",
    sub: "every version kept",
    lines: ["One document per artifact on its own conversation, rewindable; its versions keep their source and their writer."],
    links: [{ file: "artifacts/docs.ts", sym: "Artifact", does: "the document" }, { file: "artifacts/docs.ts", sym: "ArtifactIndex", does: "the list of all of them" }],
  },
  {
    id: "artifacts/files",
    name: "~/Artifacts",
    sub: "The user's own files",
    lines: ["The user's documents, by room: the organ memos are in ~/Artifacts/Log. Any of them can back an artifact."],
    links: [{ memo: "~/Artifacts/Log/Artifacts.md" }, { part: "log/files" }],
  },

  // ---- Workers ----
  {
    id: "workers/sheet",
    name: "Workers",
    sub: "inside System",
    lines: ["The user's own terminals, live, beside the latest jobs. The bar starts a job; a job's panel answers it, stops it, lands it or opens it in Rex."],
    links: [{ part: "workers/costs" }, { part: "workers/todo" }, { file: "workers/sheet.ts", sym: "startSheet", does: "streams every terminal" }],
  },
  {
    id: "workers/costs",
    name: "Usage · Workers",
    lines: ["What each job cost, how long it took and how it ended, by model."],
    links: [{ file: "web/src/components/CostExplorer.tsx", sym: "CostModal", does: "Usage's Workers view" }, { file: "workers/jobs-store.ts", sym: "handleJobs", does: "GET /api/jobs" }],
  },
  {
    id: "workers/todo",
    name: "a todo's work",
    lines: ["The jobs that worked a todo and their commits, under its outcome."],
    links: [{ part: "todos/todo" }],
  },
  {
    id: "workers/thread",
    name: "the Workers thread",
    lines: ["Hears how jobs ended that no other thread set, like the night's. Each thread runs, follows and lands its own."],
    links: [{ file: "harness/prompt.ts", sym: "WORKERS_ROLE", does: "its role" }, { part: "workers/land" }],
  },
  {
    id: "workers/asker",
    name: "a thread",
    sub: "the one that ran the job",
    lines: ["The thread holding the context does its own work, and runs a job only for long or parallel work. It lands the job, and the result reaches the user through it."],
    links: [{ part: "workers/notes" }, { part: "workers/ask" }, { part: "log/bus" }],
  },
  {
    id: "workers/set",
    name: "rexcel run",
    lines: ["Writes the job's record and opens a window for it in the Rex session jobs. --after makes it wait for other jobs."],
    links: [{ file: "workers/runner.ts", sym: "startRun", does: "the record" }, { file: "workers/runner.ts", sym: "launch", does: "the window" }],
  },
  {
    id: "workers/program",
    name: "runner.ts",
    sub: "the program a job is",
    lines: ["One program per job. It gives Claude the prompt on stdin, reads its structured output, and writes the record as it goes. Nothing is typed into a terminal or read off a screen."],
    links: [{ file: "workers/runner.ts", sym: "execRun", does: "one job, start to end" }, { part: "workers/jobs" }],
  },
  {
    id: "workers/agent",
    name: "Claude",
    sub: "contained by default",
    lines: ["By default it works in an Apple container that sees only its worktree, its brief and a scratch folder; its network reaches only the model API.", "--uncontained runs it on the Mac, for jobs that need it."],
    links: [{ file: "workers/contained", does: "starts the container" }, { file: "workers/container/README.md", does: "the container" }],
  },
  {
    id: "workers/branch",
    name: "job/<id>",
    sub: "its branch, in a worktree",
    lines: ["A job works on its own branch in a worktree of its repo, made when it starts; each commit ends with a Job: trailer."],
    links: [{ file: "workers/jobs-worktree.ts", sym: "makeWorktree", does: "the worktree and branch" }, { part: "workers/land" }],
  },
  {
    id: "workers/land",
    name: "Land",
    sub: "rexcel land, by whoever ran it",
    lines: ["Rebases job/<id> onto main, fast-forwards main and removes the worktree; it refuses on a conflict. Landings queue on one lock."],
    links: [{ file: "workers/jobs-worktree.ts", sym: "landJob", does: "the land" }, { file: "specs/tla/LandLock.tla", sym: "MutualExclusion", does: "one landing at a time" }],
  },
  {
    id: "workers/jobs",
    name: "jobs/<id>.json",
    sub: "~/.log-server/jobs/, one record per job",
    lines: ["Prompt, todo, worktree, timing, outcome, tokens and cost, each also a row of runs in log.sqlite: the one thing a job leaves behind."],
    links: [{ file: "workers/jobs-store.ts", sym: "openStore", does: "the record store" }, { file: "server/runs.ts", sym: "putJobRun", does: "its row of runs" }],
  },
  {
    id: "workers/log",
    name: "log",
    sub: "reads the records",
    lines: ["Looks at the open records every 3 seconds: tells a job's thread how it ended, once; starts the jobs that waited for it; closes one whose program died."],
    links: [{ file: "workers/runner.ts", sym: "sweepRuns", does: "the look" }],
  },
  {
    id: "workers/notes",
    name: "job notes",
    lines: ["One note when a job is DONE, FAILED or asking, to the thread that ran it, else to the Workers thread."],
    links: [{ file: "log.ts", sym: "tellJob", does: "where a note goes" }, { part: "workers/thread" }, { part: "log/bus" }],
  },
  {
    id: "workers/wait",
    name: "waiting",
    lines: ["A job that waits for others starts when all of them are DONE, and fails if one failed."],
    links: [{ file: "workers/runner.ts", sym: "depState", does: "ready, wait or failed" }, { file: "workers/runner.ts", sym: "kickDependents", does: "starts it, once" }],
  },
  {
    id: "workers/start",
    name: "queued",
    lines: ["Its window is opening. One that hasn't started in a minute is closed FAILED."],
    links: [{ file: "workers/runner.ts", sym: "launch", does: "opens it" }],
  },
  {
    id: "workers/ask",
    name: "asking",
    lines: ["A job that needs an answer ends its turn with ASK:. A reply runs it again in the same conversation, from the thread or from the user."],
    links: [{ file: "workers/runner.ts", sym: "replyRun", does: "the reply" }, { part: "workers/sheet" }],
  },
  {
    id: "workers/end",
    name: "a result",
    lines: ["Read from the last line of Claude's answer: DONE: or FAILED:. An error, or no answer, is FAILED. Then its container goes; a worktree stays only to be landed."],
    links: [{ file: "workers/runner.ts", sym: "extractVerdict", does: "reads the line" }, { file: "workers/jobs-lifecycle.ts", sym: "cleanupJob", does: "the cleanup" }],
  },

  // ---- UI ----
  {
    id: "ui/bar",
    name: "the sidebar",
    lines: [
      "Five default surfaces: Todos ⟲ Topos, Files, Library, System (Settings, Memory, Workers, Design Kit) and Usage, plus a programmable sidebar editor (GUI + AI modal).",
      "Todos flips into Topos (Organigram and Timeline) with URL room zoom and an active-places strip, while Files opens standalone from its own sidebar icon; legacy #todos, #mesh, #artifacts and #explorer routes stay live.",
    ],
    links: [
      { file: "web/src/components/systems.tsx", sym: "SYSTEMS", does: "the core surface icons (Todos ⟲ Topos, Library, System, Usage)" },
      { file: "web/src/lib/sidebar-config.ts", sym: "SIDEBAR_PRESETS", does: "programmable sidebar items, defaults (incl. standalone Files) and presets" },
      { file: "server/sidebar-ai.ts", sym: "runSidebarAi", does: "natural-language sidebar customization backed by visual.sidebar" },
      { file: "web/src/components/ToposShell.tsx", sym: "ToposShell", does: "Todos and Topos faces (Organigram and Timeline)" },
      { file: "web/src/components/ActivePlacesStrip.tsx", sym: "ActivePlacesStrip", does: "one-click jump to active rooms and threads" },
      { file: "web/src/components/explorer/RoomLocalChart.tsx", sym: "RoomLocalChart", does: "room zoom, breadcrumbs, crossing stubs and cutoff notices" },
      { file: "web/src/lib/modals.ts", sym: "parse", does: "hash routes (#topos, #artifacts, room zoom) and legacy aliases" },
    ],
  },
  {
    id: "ui/modal",
    name: "one window",
    sub: "two shapes",
    lines: ["Every view is one Modal: a stock Dialog on the Mac, a stock Drawer on the phone, chosen by the pointer. Each is a history entry, so Back closes it."],
    links: [{ part: "ui/teach" }, 
      { file: "web/src/components/Modal.tsx", sym: "Modal", does: "the window" },
      { file: "web/src/lib/mobile.ts", sym: "useMobile", does: "which shape" },
      { file: "web/src/lib/modals.ts", sym: "openModal", does: "a window, a history entry" },
      { part: "ui/theme" },
    ],
  },
  {
    id: "ui/theme",
    name: "one accent",
    lines: ["The shadcn theme's colours, light and dark, plus one accent, brand, on few things; one type scale with nothing under 11px."],
    links: [{ file: "web/src/index.css", does: "the theme, the accent and the type scale" }, { memo: "~/Artifacts/Log/UI.md" }],
  },
  {
    id: "ui/teach",
    name: "How Log works",
    sub: "these pictures",
    lines: ["Every name in these pictures and their parts is checked against the code: files, symbols, entry kinds, routes and spec actions."],
    links: [{ file: "web/src/components/teach/check.ts", does: "the check" }, { file: "web/src/components/teach/kit.tsx", sym: "Trip", does: "a dot on a real trip" }],
  },
  {
    id: "ui/max",
    name: "User",
    sub: "opens, taps; gates a change",
    lines: ["What you open and tap is counted, never what you type; a change that replaces or removes a view you use waits for your approval, with before and after shots."],
    links: [{ part: "ui/use" }, { memo: "~/Artifacts/Log/UI.md" }],
  },
  {
    id: "ui/thread",
    name: "the UI thread",
    sub: "keeps the rules, builds",
    lines: ["Owns everything visual: it keeps UI.md, and edits, tests and commits each change to web/ itself, from stock shadcn parts, checked at 390 and 1440."],
    links: [{ part: "ui/web" }, { file: "web/components.json", does: "what the shadcn CLI reads" }],
  },
  {
    id: "ui/use",
    name: "use",
    sub: "log_state: what you open, taps",
    lines: ["The evidence for cutting: a view or control nobody opens is a candidate to remove."],
    links: [{ part: "usage/use" }, { file: "web/src/lib/use.ts", does: "what the app sends" }, { file: "usage/use-api.ts", sym: "handleUse", does: "where it is kept" }],
  },
  {
    id: "ui/web",
    name: "web/",
    sub: "the app's code, in git",
    lines: ["Vite, React, Tailwind and shadcn; built into web/dist, and every open view reloads when it changes."],
    links: [{ file: "log.ts", sym: "reloadTimer", does: "a rebuilt UI reloads every view" }, { file: "web/src/lib/modals.ts", sym: "parse", does: "each view's address" }],
  },
  ...MORE,
]

export const PART = new Map(PARTS.map((p) => [p.id, p]))
