// How Log works' pictures as graphs: names, the real flows between them, and the order things travel them. No
// coordinates: ELK lays every picture out (./layout.ts writes ./layout.json, check.ts fails if it is stale or if a
// picture carries a hand-written coordinate), and ./Diagram.tsx draws ELK's boxes and routes: proper diagram
// software, nothing hand-rolled.
//
// Show, don't describe: a picture is names, plain verbs on its edges, and the
// motion. No title, no caption, no sublabel that explains: a node's sub is only ever itself a name (a real path, a
// result's names), and check.ts fails on a title or a non-mono sub over 3 words. If a picture needs words to make
// sense, fix its names and edges. Up is purpose: the user is the first partition, on top. An edge is a real flow, in its
// direction, with a plain verb where a reader would otherwise guess; its part (./parts.ts) holds the file#symbol, and
// depth (a lifecycle's other actions, its invariants) is in the part modals, a tap away. trip: the edge's
// place in the story, so its dot plays in order (equal numbers play together); back: a trip the other way along a
// two-way edge. The one accent: the dots, and what the user sees (sees).
//
// Data only (Node imports this file for layout.ts and check.ts, stripping the types): no imports, no JSX.

export type GNode = {
  id: string
  name: string
  sub?: string[] // under the name, one entry per line: only ever itself a name (a path, a result), never an explanation
  part?: string
  topic?: string // a link to another tab
  sees?: boolean // what the user sees: the accent
  mono?: boolean // a real name: a file, a table, a branch
  view?: boolean // a generated view of records, or a heading: muted, italic
  size?: number
  p?: number // ELK partition: 0 is the top
  in?: string // the group it sits in
}
export type GEdge = {
  from: string
  to: string
  label?: string
  part?: string
  mono?: boolean
  dotted?: boolean // a view drawn from records, or a file that only sometimes backs it
  both?: boolean // an arrowhead at each end
  plain?: boolean // no arrowhead: a home, not a flow
  trip?: number
  back?: number
  straight?: boolean // the main path: ELK keeps it on one straight line
  loop?: boolean // a lifecycle's back edge: one U, on the main path's left
  tail?: boolean // its label sits by its source, taking no row of its own
  aside?: boolean // a side path off the main path: it leaves and rejoins the main path on the left
  ev?: EdgeEvidence[] // typed evidence: check.ts requires it on every edge and resolves every pin at HEAD
}
// An edge's evidence, typed: what kind of relation the line draws (rel), where in the repo it is (pin, file#symbol),
// and how sure (level): declared in code, derived from code by reading it, or tested (witness: the test's
// file#symbol). No "observed": a public picture never cites a private count or a live database.
export type EdgeRel = "call" | "import" | "data" | "control" | "containment" | "transport" | "effect"
export type EdgeLevel = "declared" | "derived" | "tested"
export type EdgeEvidence = { rel: EdgeRel; pin: string; level: EdgeLevel; witness?: string }
// A group: outline is a hairline round it (the shape is the fact: the Mac's screen, the phone); divider is a dotted
// line under it (a lifecycle's "open" states); none is only a name at its top left.
export type GGroup = { id: string; name?: string; part?: string; mono?: boolean; style: "outline" | "divider" | "none"; round?: number; p?: number }
export type Graph = {
  id: string
  label: string // what a screen reader hears
  dir?: "DOWN" | "RIGHT"
  elk?: Record<string, string> // this picture's own ELK options
  nodes: GNode[]
  edges: GEdge[]
  groups?: GGroup[]
}

// A TLA+ action, as drawn: check.ts finds each in its spec (parts.ts SPECS; "todo" unless named).
const act = (name: string, spec = "todo") => (void spec, name)

// Type, in the 440-unit frame: 14 units is 11px at 390.
export const SIZE = { max: 18, big: 16, name: 15, small: 14 }
export const SUB = 14
export const LINE = 18 // a sub line's height
export const PAD = { across: 7, down: 5 } // round a name, so a line stops short of it
// A text's width, from Geist's and the mono font's average advance (ELK needs sizes before anything is drawn).
export const textWidth = (s: string, size: number, mono?: boolean) => s.length * size * (mono ? 0.61 : 0.55)
export const nodeSize = (n: GNode) => {
  const size = n.size ?? SIZE.name
  const w = Math.max(textWidth(n.name, size, n.mono), ...(n.sub ?? []).map((l) => textWidth(l, SUB)))
  return { w: Math.ceil(w + 2 * PAD.across), h: Math.ceil(size + 2 * PAD.down + (n.sub?.length ?? 0) * LINE) }
}
// A label may break onto a second line (\n), the lines LABEL_GAP apart (kit.tsx).
export const labelSize = (e: GEdge) => {
  const lines = (e.label ?? "").split("\n")
  return { w: Math.ceil(Math.max(...lines.map((l) => textWidth(l, SIZE.small, e.mono))) + 8), h: SIZE.small + 6 + (lines.length - 1) * (SIZE.small + 4) }
}

// ---- Log: the whole ----

const log: Graph = {
  id: "log",
  label:
    "The user asks the main chat, and it answers them. Library, Memory, Todos and Artifacts hang from the main chat; it sets Workers a job only for long or parallel work, and the report comes back to it. UI and Usage cut across all of it.",
  // The user's drawing (~/Artifacts/Log/drawing.jpg): the user over the main chat, the organs hanging from it, Workers at the end
  // of its line. UI and Usage cut across everything, so they are the tab's one line, not peers in the graph.
  elk: { "elk.layered.crossingMinimization.forceNodeModelOrder": "true", "elk.spacing.nodeNode": "22" },
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "log/max", p: 0 },
    { id: "main", name: "the main chat", size: SIZE.big, part: "log/main", p: 1 },
    { id: "ref", name: "Library", topic: "library", p: 2 },
    { id: "memory", name: "Memory", topic: "memory", p: 2 },
    { id: "todos", name: "Todos", topic: "todos", p: 2 },
    { id: "artifacts", name: "Artifacts", topic: "artifacts", p: 2 },
    { id: "workers", name: "Workers", topic: "workers", p: 3 },
  ],
  edges: [
    // The user's message (Composer's POST /api/send) becomes the main chat's turn input; the answer streams back.
    {
      from: "max", to: "main", label: "ask and answer", both: true, straight: true, part: "log/talks", trip: 1, back: 5,
      ev: [
        { rel: "transport", pin: "web/src/lib/send.ts#postOnce", level: "declared" },
        { rel: "data", pin: "server/inputs.ts#userInput", level: "tested", witness: "harness/parallel-intents.test.ts#userInput" },
      ],
    },
    // Home, not a flow (the user's drawing hangs Library from the main chat): Library is an organ thread.
    {
      from: "main", to: "ref", plain: true,
      ev: [
        { rel: "containment", pin: "server/organs.ts#ROLES", level: "declared" },
        { rel: "containment", pin: "server/organs.ts#ORGAN_THREADS", level: "declared" },
      ],
    },
    // Home, not a flow: Memory is an organ thread.
    {
      from: "main", to: "memory", plain: true,
      ev: [
        { rel: "containment", pin: "server/organs.ts#ROLES", level: "declared" },
        { rel: "containment", pin: "server/organs.ts#ORGAN_THREADS", level: "declared" },
      ],
    },
    // A thread sets its own job, only for long or parallel work (the rexcel tool); the job's notes come back to it.
    {
      from: "main", to: "workers", label: "jobs", both: true, straight: true, part: "log/bus", trip: 3, back: 4,
      ev: [
        { rel: "call", pin: "log.ts#rexcel", level: "declared" },
        { rel: "transport", pin: "log.ts#deliver", level: "declared" },
      ],
    },
    // The todo tool, offered in the main chat and the organ threads (HAS_TODO).
    {
      from: "main", to: "todos", part: "todos/tool", trip: 2,
      ev: [
        { rel: "call", pin: "todos/todos.ts#todoTool", level: "tested", witness: "todos/todos.test.ts#todoTool" },
        { rel: "control", pin: "artifacts/rooms.ts#HAS_TODO", level: "declared" },
      ],
    },
    // Home, not a flow: every artifact's rooms climb to the main chat.
    {
      from: "main", to: "artifacts", plain: true,
      ev: [{ rel: "containment", pin: "artifacts/rooms.ts#flagUp", level: "declared" }],
    },
  ],
}

// ---- Library ----

const ref: Graph = {
  id: "ref",
  label:
    "Scan.app scans into ~/.log-server/library; log and workers add sources to it and set ref-catalog records, which render its README.md. Library, the reader, opens ~/.log-server/library and shows the user a page, and keeps their place in reading.",
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "library/max", p: 0 },
    { id: "view", name: "Library", sees: true, size: SIZE.big, part: "library/view", p: 1 },
    { id: "reading", name: "reading", mono: true, size: SIZE.small, part: "library/reading", p: 1 },
    { id: "files", name: "~/.log-server/library", sub: ["reading/ software/ hardware/"], mono: true, size: SIZE.big, part: "library/files", p: 2 },
    { id: "readme", name: "README.md", view: true, mono: true, size: SIZE.small, part: "library/readme", p: 2 },
    { id: "catalog", name: "ref-catalog", mono: true, size: SIZE.small, part: "library/catalog", p: 3 },
    { id: "scan", name: "Scan.app", part: "library/scan", p: 4 },
    { id: "log", name: "log · workers", part: "library/log", p: 4 },
  ],
  edges: [
    // Scan.app writes its annotated PDFs into ~/.log-server/library; log serves the folder and reads a scan's name back from its -annotated twin.
    { from: "scan", to: "files", label: "scans", part: "library/scans", trip: 1, ev: [{ rel: "data", pin: "ref/files.ts#handleFiles", level: "tested", witness: "ref/files.test.ts#handleFiles" }, { rel: "data", pin: "ref/provenance.ts#stripExt", level: "derived" }] },
    // A thread fetches a source into ~/.log-server/library when the work needs it.
    { from: "log", to: "files", label: "sources", part: "library/log", trip: 2, ev: [{ rel: "call", pin: "log.ts#preamble", level: "declared" }, { rel: "data", pin: "ref/files.ts#handleFiles", level: "tested", witness: "ref/files.test.ts#handleFiles" }] },
    // set and rm change one ref-catalog record.
    { from: "log", to: "catalog", label: "sets", part: "library/sets", trip: 3, ev: [{ rel: "effect", pin: "scripts/ref-catalog.ts#records", level: "declared" }] },
    { from: "catalog", to: "readme", label: "renders", dotted: true, part: "library/renders", trip: 4, ev: [{ rel: "data", pin: "scripts/ref-catalog.ts#render", level: "declared" }] },
    // GET /api/dir serves ~/.log-server/library; the Library reads its README.
    { from: "files", to: "view", label: "opens", part: "library/files", trip: 5, ev: [{ rel: "transport", pin: "ref/files.ts#handleFiles", level: "tested", witness: "ref/files.test.ts#handleFiles" }, { rel: "data", pin: "web/src/components/Library.tsx#fromReadme", level: "declared" }] },
    { from: "view", to: "max", label: "a page", part: "library/view", trip: 6, ev: [{ rel: "data", pin: "web/src/components/Library.tsx#SECTIONS", level: "declared" }] },
    { from: "view", to: "reading", label: "keeps", both: true, part: "library/place", trip: 7, ev: [{ rel: "data", pin: "ref/reading.ts#handleReading", level: "declared" }] },
  ],
}

// ---- Memory ----

const memory: Graph = {
  id: "memory",
  label:
    "Left to right: the user opens the Memory window, which edits and pins topics, rows of log.sqlite. Each turn a thread has in mind, in order, after the prompt: pinned topics, from the memory and pins tables; standing asks, from standing; keys, as they are; the compaction and the recent entries, from entries; with each message of the user's, recall: the topic paragraphs and their past messages nearest in meaning. A thread writes back into entries, and through its tools into memory, standing and keys; the user corrects it from the Memory window.",
  dir: "RIGHT",
  elk: { "elk.layered.spacing.edgeEdgeBetweenLayers": "4", "elk.layered.spacing.edgeNodeBetweenLayers": "6", "elk.layered.thoroughness": "30" },
  // Where a table and what's in mind share a name (keys), it is one name; a line only where the names differ.
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "memory/max", p: 0 },

    { id: "view", name: "Memory", sees: true, part: "memory/view", p: 1 },
    { id: "thread", name: "a thread", part: "memory/thread", p: 1 },
    { id: "t-head", name: "log.sqlite", view: true, mono: true, size: SIZE.small, part: "log/sqlite", p: 2 },
    { id: "memory", name: "memory", mono: true, size: SIZE.small, part: "memory/table", p: 2 },
    { id: "pins", name: "pins", mono: true, size: SIZE.small, part: "memory/pinned", p: 2 },
    { id: "standing", name: "standing", mono: true, size: SIZE.small, part: "memory/standing", p: 2 },
    { id: "entries", name: "entries", mono: true, size: SIZE.small, part: "memory/entries", p: 2 },
    { id: "m-head", name: "in mind", view: true, part: "memory/prompt", p: 3 },
    { id: "m-topics", name: "pinned topics", part: "memory/facts", p: 3 },
    { id: "m-compaction", name: "the compaction", part: "memory/summary", p: 3 },
    { id: "m-asks", name: "standing asks", part: "memory/thread", p: 3 },
    { id: "keys", name: "keys", mono: true, part: "memory/keys", p: 3 },
    { id: "m-recall", name: "recall", part: "memory/recall", p: 3 },
    { id: "m-entries", name: "recent entries", part: "memory/compaction", p: 3 },
  ],
  edges: [
    // log.ts section "pinned".
    { from: "memory", to: "m-topics", trip: 1, ev: [{ rel: "data", pin: "memory/memory.ts#pinnedSection", level: "declared" }, { rel: "data", pin: "log.ts#pinnedSection", level: "derived" }] },
    { from: "pins", to: "m-topics", part: "memory/pins-arrow", trip: 1, ev: [{ rel: "data", pin: "memory/memory.ts#pinnedSection", level: "declared" }, { rel: "data", pin: "memory/pins.ts#pinRows", level: "tested", witness: "memory/pins.test.ts#pinRows" }] },
    // log.ts section "standing".
    { from: "standing", to: "m-asks", trip: 2, ev: [{ rel: "data", pin: "memory/standing.ts#standingSection", level: "declared" }] },
    // The compaction is an entry in entries.
    { from: "entries", to: "m-compaction", trip: 3, ev: [{ rel: "data", pin: "harness/compaction.ts#compactionText", level: "tested", witness: "harness/compaction.test.ts#compactionText" }] },
    // pi's context: the entries after the last compaction.
    { from: "entries", to: "m-entries", trip: 4, ev: [{ rel: "data", pin: "log.ts#compactionText", level: "derived" }] },
    // Every thread's turn writes its entries to log.sqlite.
    { from: "thread", to: "entries", part: "memory/facts", trip: 5, ev: [{ rel: "effect", pin: "log.ts#commit", level: "declared" }] },
    // tools.memory writes a topic row.
    { from: "thread", to: "memory", part: "memory/facts", trip: 5, ev: [{ rel: "effect", pin: "memory/memtable.ts#memoryTool", level: "tested", witness: "memory/structured.test.ts#memoryTool" }] },
    // tools.standing records an ask.
    { from: "thread", to: "standing", part: "memory/standing", trip: 5, ev: [{ rel: "effect", pin: "memory/standing.ts#standingTool", level: "tested", witness: "memory/structured.test.ts#standingTool" }] },
    // tools.keys writes a key.
    { from: "thread", to: "keys", part: "memory/keys", trip: 5, ev: [{ rel: "effect", pin: "memory/keys.ts#keysTool", level: "tested", witness: "memory/structured.test.ts#keysTool" }] },
    // Recall indexes unpinned topics by paragraph; log.ts adds them to the user's message.
    { from: "memory", to: "m-recall", part: "memory/recall", trip: 4, ev: [{ rel: "data", pin: "memory/recall.ts#openRecall", level: "tested", witness: "memory/recall.test.ts#openRecall" }, { rel: "data", pin: "log.ts#recalled", level: "derived" }] },
    // Recall indexes the user's own entries from before the thread's last compaction.
    { from: "entries", to: "m-recall", part: "memory/recall", trip: 4, ev: [{ rel: "data", pin: "memory/recall.ts#openRecall", level: "tested", witness: "memory/recall.test.ts#openRecall" }] },
    // The Memory window.
    { from: "max", to: "view", part: "memory/max", trip: 6, ev: [{ rel: "call", pin: "web/src/components/MemoryModal.tsx#MemoryModal", level: "declared" }, { rel: "data", pin: "web/src/components/MemoryModal.tsx#useMemory", level: "declared" }] },
    { from: "view", to: "memory", part: "memory/edits", trip: 7, ev: [{ rel: "effect", pin: "memory/memory.ts#handleMemory", level: "declared" }] },
    { from: "view", to: "pins", part: "memory/pins-arrow", trip: 7, ev: [{ rel: "effect", pin: "memory/pins.ts#addPin", level: "tested", witness: "memory/pins.test.ts#addPin" }, { rel: "transport", pin: "memory/memory.ts#handleMemory", level: "declared" }] },
    // Correct the context sends "[memory] correct the context: " to the thread.
    { from: "max", to: "thread", part: "memory/max", trip: 8, ev: [{ rel: "data", pin: "web/src/components/MemoryModal.tsx#PREFIX", level: "declared" }] },
  ],
}

// ---- Todos ----

const todos: Graph = {
  id: "todos",
  label:
    "A todo's owner thread (the main chat, or the thread whose work it is) adds it to log.todos, the one list. A gate goes up through Todos, the window, to the user; their tap goes back to that owner (the Todos thread for the main chat's), which closes it on the list. Commits carry Todo: <id>, so the todo lists its work.",
  // The fewest true lines: owners write, the gate up, the tap down to the owner, the work in. Read top to bottom by the dot.
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "todos/max", p: 0 },
    { id: "view", name: "Todos", sees: true, size: SIZE.big, part: "todos/list", p: 1 },
    { id: "owner", name: "its owner thread", part: "todos/threads", p: 2 },
    { id: "doc", name: "log.todos", mono: true, part: "todos/doc", p: 3 },
    { id: "commits", name: "commits", part: "todos/commits", p: 4 },
  ],
  edges: [
    // The owner adds and closes its todos with the todo tool.
    { from: "owner", to: "doc", label: "adds · closes", both: true, part: "todos/tool", trip: 1, ev: [{ rel: "call", pin: "todos/todos.ts#todoTool", level: "tested", witness: "todos/todos.test.ts#todoTool" }, { rel: "control", pin: "todos/owners.ts#ownersKeepTodos", level: "declared" }] },
    { from: "doc", to: "view", label: "a gate", part: "todos/gate", trip: 2, ev: [{ rel: "data", pin: "todos/todos.ts#gateConfig", level: "tested", witness: "todos/todos.test.ts#gateConfig" }] },
    { from: "view", to: "max", label: "pushed", part: "todos/gate", trip: 3, ev: [{ rel: "transport", pin: "server/push.ts#gatePushes", level: "declared" }] },
    // A tap goes to the owner, the Todos thread only for main's.
    { from: "max", to: "owner", label: "taps", part: "todos/tap", trip: 4, ev: [{ rel: "control", pin: "log.ts#todoWord", level: "declared" }] },
    // Todo: trailers on threads' and workers' commits.
    { from: "commits", to: "doc", label: "Todo: <id>", mono: true, part: "todos/commits", trip: 5, ev: [{ rel: "data", pin: "todos/todos.ts#declared", level: "declared" }] },
  ],
}

// specs/tla/TodoLifecycle.tla: a todo's status (none, pending, active, done) moved by todoTool. What else happens to an
// open one (Tap, Expire, Park, Fail, Recover, CostGate, Star) and the invariants are in its parts (todos/while-open,
// todos/holds), linked from todos/lifecycle.
const todoLife: Graph = {
  id: "todo-life",
  label:
    "From TodoLifecycle.tla. Add puts a todo on the list, pending or active; Drop takes it off from any state. Write moves it down the one line, pending, active, done, back from active to pending, and reopens a done one. While it is open: Tap, Expire, Park, Fail, Recover, CostGate and Star. It always holds DoneIsQuiet, ParkedIsGate and CostGateOnce.",
  // The main path on one straight line (pending, active, done); every way back on one side.
  elk: { "elk.layered.feedbackEdges": "true" },
  groups: [{ id: "list", name: "on the list", style: "divider", p: 1 }],
  nodes: [
    { id: "none", name: "not on the list", view: true, part: "todos/lifecycle", p: 0 },
    { id: "pending", name: "pending", mono: true, in: "list" },
    { id: "active", name: "active", mono: true, in: "list" },
    { id: "done", name: "done", mono: true, in: "list" },
  ],
  edges: [
    // Add puts it on the list (pending, or straight to active); Drop takes it off from any state: one line, both ways.
    // Add puts it on the list (pending, or straight to active); Drop takes it off from any state: one line, both ways.
    { from: "none", to: "list", label: `${act("Add", "todo")} · ${act("Drop", "todo")}`, mono: true, both: true, straight: true, part: "todos/add", trip: 1, ev: [{ rel: "control", pin: "specs/tla/TodoLifecycle.tla#Add", level: "declared" }, { rel: "control", pin: "specs/tla/TodoLifecycle.tla#Drop", level: "declared" }] },
    { from: "pending", to: "active", label: act("Write", "todo"), mono: true, both: true, straight: true, part: "todos/write", trip: 2, ev: [{ rel: "control", pin: "specs/tla/TodoLifecycle.tla#Write", level: "declared" }] },
    { from: "active", to: "done", label: act("Write", "todo"), mono: true, straight: true, part: "todos/write", trip: 3, ev: [{ rel: "control", pin: "specs/tla/TodoLifecycle.tla#Write", level: "declared" }] },
    // Write reopens a done one.
    { from: "done", to: "pending", label: act("Write", "todo"), mono: true, loop: true, part: "todos/write", trip: 4, ev: [{ rel: "control", pin: "specs/tla/TodoLifecycle.tla#Write", level: "declared" }] },
  ],
}

// ---- Artifacts ----

const artifacts: Graph = {
  id: "artifacts",
  label:
    "The user talks to an artifact's thread, which writes a version into the artifact; every version is kept, v1, v2, v3, and a file in ~/Artifacts can back them. The artifact's home is a room, whose home is the main chat; a flag climbs that tree, up one room at a time.",
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "artifacts/max", p: 0 },
    { id: "main", name: "the main chat", part: "log/main", p: 1 },
    { id: "room", name: "a room", part: "artifacts/room", p: 2 },
    { id: "room2", name: "another room", part: "artifacts/room", p: 2 },
    { id: "artifact", name: "an artifact", sees: true, part: "artifacts/artifact", p: 3 },
    { id: "thread", name: "its thread", part: "artifacts/thread", p: 3 },
    { id: "versions", name: "v1 · v2 · v3", mono: true, size: SIZE.small, part: "artifacts/doc", p: 4 },
    { id: "file", name: "~/Artifacts", mono: true, size: SIZE.small, part: "artifacts/files", p: 4 },
  ],
  edges: [
    // The user's words reach the artifact's thread as its input.
    { from: "max", to: "thread", label: "talks", part: "artifacts/max", trip: 1, ev: [{ rel: "data", pin: "server/inputs.ts#userInput", level: "tested", witness: "harness/parallel-intents.test.ts#userInput" }] },
    { from: "thread", to: "artifact", label: "a version", part: "artifacts/versions", trip: 2, ev: [{ rel: "effect", pin: "artifacts/rooms.ts#version", level: "declared" }] },
    { from: "artifact", to: "versions", label: "keeps", part: "artifacts/doc", trip: 3, ev: [{ rel: "data", pin: "artifacts/docs.ts#ArtifactIndex", level: "tested", witness: "artifacts/core.test.ts#ArtifactIndex" }] },
    { from: "versions", to: "file", label: "a file", dotted: true, both: true, part: "artifacts/file-backed", trip: 4, ev: [{ rel: "effect", pin: "artifacts/filebacked.ts#writeThrough", level: "declared" }, { rel: "data", pin: "artifacts/filebacked.ts#fileInfo", level: "tested", witness: "artifacts/core.test.ts#fileInfo" }] },
    { from: "artifact", to: "room", label: "flags", part: "artifacts/tell", trip: 5, ev: [{ rel: "control", pin: "artifacts/rooms.ts#flagUp", level: "declared" }] },
    // Every room's home climbs to the main chat.
    { from: "room", to: "main", label: "home", part: "artifacts/view", trip: 6, ev: [{ rel: "containment", pin: "artifacts/rooms.ts#roomOf", level: "declared" }] },
    { from: "room2", to: "main", part: "artifacts/view", ev: [{ rel: "containment", pin: "artifacts/rooms.ts#roomOf", level: "declared" }] },
  ],
}

// ---- Workers ----

const workers: Graph = {
  id: "workers",
  label:
    "A thread runs a job: its record is written and a program starts in a Rex window. The program gives Claude the prompt, writes the record as it goes, and Claude commits to the branch job/<id>, which the thread lands on main. log reads the record and tells the thread how it ended.",
  nodes: [
    { id: "asker", name: "a thread", part: "workers/asker", p: 0 },
    { id: "program", name: "runner.ts", mono: true, size: SIZE.small, part: "workers/program", p: 2 },
    { id: "agent", name: "Claude", part: "workers/agent", p: 3 },
    { id: "log", name: "log", part: "workers/log", p: 1 },
    { id: "jobs", name: "jobs/<id>.json", mono: true, size: SIZE.small, part: "workers/jobs", p: 2 },
    { id: "branch", name: "job/<id>", mono: true, size: SIZE.small, part: "workers/branch", p: 4 },
    { id: "main", name: "main", mono: true, size: SIZE.small, part: "workers/land", p: 5 },
  ],
  edges: [
    { from: "asker", to: "program", label: "runs a job", straight: true, part: "workers/set", trip: 2, ev: [{ rel: "call", pin: "workers/runner.ts#startRun", level: "declared" }] },
    { from: "program", to: "agent", label: "the prompt", straight: true, part: "workers/program", trip: 3, ev: [{ rel: "call", pin: "workers/runner.ts#execRun", level: "declared" }] },
    { from: "program", to: "jobs", label: "writes", part: "workers/jobs", trip: 4, ev: [{ rel: "effect", pin: "workers/runner.ts#execRun", level: "declared" }] },
    { from: "log", to: "jobs", label: "reads", part: "workers/log", trip: 5, ev: [{ rel: "data", pin: "workers/runner.ts#sweepRuns", level: "declared" }] },
    // A note goes to the thread that set the job.
    { from: "log", to: "asker", label: "how it ended", part: "workers/notes", trip: 5, ev: [{ rel: "transport", pin: "log.ts#tellJob", level: "declared" }] },
    // The job works on its branch job/<id>.
    { from: "agent", to: "branch", label: "commits", straight: true, part: "workers/branch", trip: 6, ev: [{ rel: "effect", pin: "workers/jobs-worktree.ts#makeWorktree", level: "tested", witness: "workers/jobs-lifecycle.test.ts#makeWorktree" }] },
    { from: "branch", to: "main", label: "lands", straight: true, part: "workers/land", trip: 7, ev: [{ rel: "effect", pin: "workers/jobs-worktree.ts#landJob", level: "tested", witness: "workers/jobs-lifecycle.test.ts#landJob" }] },
  ],
}

const jobLife: Graph = {
  id: "job-life",
  label:
    "A job's record: queued, then running, then DONE, FAILED or stopped, and landed if it committed. A job that waits for others is waiting first. One that asks a question is asking until a reply runs it again.",
  elk: { "elk.layered.feedbackEdges": "true" },
  nodes: [
    { id: "waiting", name: "waiting", mono: true, part: "workers/wait" },
    { id: "queued", name: "queued", mono: true, part: "workers/start" },
    { id: "running", name: "running", mono: true, part: "workers/program" },
    { id: "asking", name: "asking", mono: true, part: "workers/ask", p: 1 },
    { id: "result", name: "a result", sub: ["DONE · FAILED", "stopped"], mono: true, part: "workers/end", p: 1 },
    { id: "landed", name: "landed", mono: true, part: "workers/land", p: 2 },
  ],
  edges: [
    { from: "waiting", to: "queued", label: "the others are DONE", straight: true, part: "workers/wait", trip: 1, ev: [{ rel: "control", pin: "workers/runner.ts#kickDependents", level: "tested", witness: "workers/runner.test.ts#kickDependents" }] },
    { from: "queued", to: "running", label: "its window opens", straight: true, part: "workers/start", trip: 2, ev: [{ rel: "control", pin: "workers/runner.ts#execRun", level: "declared" }] },
    { from: "running", to: "result", label: "its last line", straight: true, part: "workers/end", trip: 3, ev: [{ rel: "control", pin: "workers/runner.ts#settle", level: "declared" }] },
    { from: "running", to: "asking", label: "ASK:", mono: true, aside: true, part: "workers/ask", ev: [{ rel: "control", pin: "workers/runner.ts#extractVerdict", level: "tested", witness: "workers/runner.test.ts#extractVerdict" }] },
    { from: "asking", to: "queued", label: "a reply", loop: true, part: "workers/ask", ev: [{ rel: "control", pin: "workers/runner.ts#replyRun", level: "tested", witness: "workers/runner.test.ts#replyRun" }] },
    { from: "result", to: "landed", label: "rexcel land", mono: true, straight: true, part: "workers/land", trip: 4, ev: [{ rel: "control", pin: "workers/jobs-worktree.ts#landJob", level: "tested", witness: "workers/jobs-lifecycle.test.ts#landJob" }] },
  ],
}

// ---- Usage ----

const usage: Graph = {
  id: "usage",
  label:
    "Every thread's call writes an entry and a span in telemetry.sqlite; Claude Code's calls are indexed into cc-call; on the laptops it also posts them to cc-otel. Usage reads all four, ties Claude Code's calls to their jobs by the job records, and shows the user.",
  // Four stores in one row: a little less room between names, so the row and its labels fit the frame. Job records,
  // which tie Claude Code's calls to their jobs, are in the reads' part (Workers draws them).
  elk: { "elk.spacing.nodeNode": "8" },
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "usage/max", p: 0 },
    { id: "view", name: "Usage", sees: true, part: "usage/view", p: 1 },
    { id: "entries", name: "entries", mono: true, size: SIZE.small, part: "usage/entries", p: 2 },
    { id: "telemetry", name: "telemetry.sqlite", mono: true, size: SIZE.small, part: "usage/telemetry", p: 2 },
    { id: "cc", name: "cc-call", mono: true, size: SIZE.small, part: "usage/cc-call", p: 2 },
    { id: "otel", name: "cc-otel", mono: true, size: SIZE.small, part: "usage/cc-otel", p: 2 },
    { id: "thread", name: "every thread", part: "usage/calls", p: 3 },
    { id: "claude", name: "Claude Code", part: "usage/claude-code", p: 3 },
  ],
  edges: [
    // Each pi.assistant entry carries its call's usage.
    { from: "thread", to: "entries", label: "an entry", part: "usage/each-call", trip: 1, ev: [{ rel: "effect", pin: "usage/costhistory.ts#readAll", level: "derived" }] },
    // pi.ai.request spans in telemetry.sqlite.
    { from: "thread", to: "telemetry", label: "a span", part: "usage/each-call", trip: 1, ev: [{ rel: "effect", pin: "usage/telemetry.ts#openTelemetry", level: "declared" }] },
    // log_state cc-call.
    { from: "claude", to: "cc", label: "indexed", part: "usage/claude-code", trip: 2, ev: [{ rel: "data", pin: "usage/claudecode.ts#claudeCodeCalls", level: "tested", witness: "usage/claudecode.test.ts#claudeCodeCalls" }] },
    // Claude Code's OTLP logs export, appended to log_state cc-otel.
    { from: "claude", to: "otel", label: "OTLP", part: "usage/cc-otel", trip: 2, ev: [{ rel: "transport", pin: "usage/otel.ts#handleOtel", level: "declared" }] },
    { from: "entries", to: "view", part: "usage/thread-reads", trip: 4, ev: [{ rel: "data", pin: "usage/costhistory.ts#dailyCost", level: "tested", witness: "usage/accounting.test.ts#dailyCost" }, { rel: "data", pin: "usage/costhistory.ts#readAll", level: "declared" }] },
    { from: "telemetry", to: "view", part: "usage/thread-reads", trip: 4, ev: [{ rel: "data", pin: "usage/costhistory.ts#dailyCost", level: "tested", witness: "usage/accounting.test.ts#dailyCost" }, { rel: "data", pin: "usage/costhistory.ts#telemetryPath", level: "declared" }] },
    { from: "cc", to: "view", part: "usage/thread-reads", trip: 4, ev: [{ rel: "data", pin: "usage/costhistory.ts#dailyCost", level: "tested", witness: "usage/accounting.test.ts#dailyCost" }, { rel: "data", pin: "usage/claudecode.ts#claudeCodeCalls", level: "tested", witness: "usage/claudecode.test.ts#claudeCodeCalls" }] },
    // The laptops' cc-otel rows (usage/views.sql laptops).
    { from: "otel", to: "view", part: "usage/thread-reads", trip: 4, ev: [{ rel: "data", pin: "web/src/components/CostToday.tsx#useLaptops", level: "declared" }] },
    { from: "view", to: "max", label: "shows", part: "usage/view", trip: 5, ev: [{ rel: "data", pin: "web/src/components/CostExplorer.tsx#CostModal", level: "declared" }] },
  ],
}

// ---- UI ----

const ui: Graph = {
  id: "ui",
  label:
    "The user says yes on a gate to the UI thread, which asked. It commits to web/ itself, which builds the one window: a Dialog on the Mac, a Drawer on the phone.",
  // One line down the middle, from the user's yes to their two screens. The user's yes is a tap
  // on the UI thread's gate (it reaches the thread through the Todos thread), never a word to workers or the UI thread.
  groups: [
    { id: "mac", name: "Mac", part: "ui/bar", style: "outline", round: 6, p: 4 },
    { id: "phone", name: "phone", style: "outline", round: 12, p: 4 },
  ],
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "ui/max", p: 0 },
    { id: "thread", name: "UI thread", part: "ui/thread", p: 1 },
    { id: "web", name: "web/", mono: true, size: SIZE.small, part: "ui/web", p: 3 },
    { id: "dialog", name: "Dialog", sees: true, size: SIZE.small, part: "ui/modal", in: "mac" },
    { id: "drawer", name: "Drawer", sees: true, size: SIZE.small, part: "ui/modal", in: "phone" },
  ],
  edges: [
    // The tap reaches the asking thread through the Todos thread.
    { from: "max", to: "thread", label: "yes, on a gate", straight: true, part: "todos/gate", trip: 1, ev: [{ rel: "control", pin: "log.ts#todoWord", level: "declared" }] },
    // Threads edit, test and commit their own work.
    { from: "thread", to: "web", label: "commits", straight: true, part: "ui/web", trip: 2, ev: [{ rel: "call", pin: "log.ts#rexcel", level: "derived" }] },
    { from: "web", to: "mac", part: "ui/web", trip: 4, ev: [{ rel: "data", pin: "web/src/components/Modal.tsx#Dialog", level: "declared" }] },
    { from: "web", to: "phone", label: "builds", tail: true, part: "ui/web", trip: 4, ev: [{ rel: "data", pin: "web/src/components/Modal.tsx#Drawer", level: "declared" }, { rel: "control", pin: "web/src/lib/mobile.ts#useMobile", level: "declared" }] },
  ],
}

// ---- Journeys: how a message, a job and a fact move through Log (the Log tab, under the whole) ----
// Each is one path from top to bottom in the order things happen, the user (or the thread that starts it) on top.

const message: Graph = {
  id: "message",
  label:
    "A message: the user sends it from any view; the server takes it, recall adds the memory nearest to it, and the thread it went to (or a todo's owner) takes a turn: its tools act, it mails other threads, and its answer streams into the view they sent from.",
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "log/max", p: 0 },
    { id: "send", name: "/api/send", mono: true, part: "log/talks", p: 1 },
    { id: "recall", name: "recall", mono: true, part: "memory/recall", p: 2 },
    { id: "turn", name: "a thread's turn", sub: ["harness/view.ts"], size: SIZE.big, part: "log/durable", p: 3 },
    { id: "tools", name: "tools", mono: true, size: SIZE.small, part: "log/tools", p: 4 },
    { id: "mail", name: "other threads", size: SIZE.small, part: "artifacts/tell", p: 4 },
    { id: "view", name: "his view", sees: true, part: "ui/thread", p: 5 },
    { id: "version", name: "a new version", sub: ["~/Artifacts"], size: SIZE.small, part: "artifacts/versions", p: 5 },
  ],
  edges: [
    // Every view posts the user's words to /api/send; a nonce drops a repeat.
    { from: "max", to: "send", label: "sends", straight: true, part: "log/talks", trip: 1, ev: [{ rel: "data", pin: "server/inputs.ts#userInput", level: "tested", witness: "harness/parallel-intents.test.ts#userInput" }, { rel: "control", pin: "server/nonce.ts#submitOnce", level: "tested", witness: "server/nonce.test.ts#submitOnce" }] },
    // log.ts wraps the message with recall's nearest topics and past messages.
    { from: "send", to: "recall", label: "adds what was said before", straight: true, part: "memory/recall", trip: 2, ev: [{ rel: "data", pin: "log.ts#recalled", level: "declared" }, { rel: "data", pin: "memory/recall.ts#openRecall", level: "tested", witness: "memory/recall.test.ts#openRecall" }] },
    // [todo id] goes to the todo's owner thread, the Todos thread only for main's; recall feeds the turn.
    { from: "recall", to: "turn", label: "to its thread or todo owner", straight: true, part: "todos/tap", trip: 3, ev: [{ rel: "control", pin: "todos/todos.ts#ownerOf", level: "declared" }, { rel: "control", pin: "log.ts#todoWord", level: "declared" }, { rel: "data", pin: "log.ts#recalled", level: "derived" }] },
    { from: "turn", to: "tools", part: "log/tools", trip: 4, ev: [{ rel: "call", pin: "harness/codemode.ts#replaySafe", level: "tested", witness: "harness/codemode.test.ts#replaySafe" }] },
    // A tell waits in the mailbox until the receiver wakes, or wakes it when marked now.
    { from: "turn", to: "mail", label: "mail", part: "artifacts/tell", trip: 4, ev: [{ rel: "transport", pin: "harness/mail.ts#post", level: "declared" }] },
    { from: "turn", to: "view", straight: true, part: "ui/thread", trip: 5, ev: [{ rel: "transport", pin: "log.ts#onAnswer", level: "declared" }] },
    // update makes a version, written through to its file.
    { from: "tools", to: "version", part: "artifacts/versions", trip: 5, ev: [{ rel: "effect", pin: "artifacts/tool.ts#artifactTool", level: "tested", witness: "artifacts/core.test.ts#artifactTool" }, { rel: "effect", pin: "artifacts/filebacked.ts#writeThrough", level: "declared" }] },
  ],
}

const job: Graph = {
  id: "job",
  label:
    "A job: a thread writes a prompt with rexcel run; runner.ts runs Claude on it, contained in a worktree; the job's record keeps its time, cost and result; how it ended comes back to the thread as a note; the thread lands its branch.",
  nodes: [
    { id: "thread", name: "a thread", size: SIZE.big, part: "workers/asker", p: 0 },
    { id: "set", name: "rexcel run", mono: true, part: "workers/set", p: 1 },
    { id: "program", name: "runner.ts", mono: true, part: "workers/program", p: 2 },
    { id: "agent", name: "Claude", sub: ["container · worktree"], part: "workers/agent", p: 3 },
    { id: "record", name: "runs", sub: ["its record, kept"], mono: true, size: SIZE.small, part: "workers/jobs", p: 4 },
    { id: "note", name: "DONE: note", mono: true, size: SIZE.small, part: "workers/notes", p: 4 },
    { id: "land", name: "rexcel land", mono: true, part: "workers/land", p: 5 },
  ],
  edges: [
    { from: "thread", to: "set", label: "writes a prompt", straight: true, part: "workers/set", trip: 1, ev: [{ rel: "call", pin: "workers/runner.ts#startRun", level: "declared" }] },
    { from: "set", to: "program", label: "starts", straight: true, part: "workers/program", trip: 2, ev: [{ rel: "call", pin: "workers/runner.ts#launch", level: "declared" }] },
    { from: "program", to: "agent", label: "runs", straight: true, part: "workers/agent", trip: 3, ev: [{ rel: "call", pin: "workers/runner.ts#execRun", level: "declared" }] },
    { from: "agent", to: "record", label: "records", dotted: true, part: "workers/jobs", trip: 4, ev: [{ rel: "effect", pin: "workers/runner.ts#settle", level: "declared" }] },
    { from: "agent", to: "note", label: "reports", part: "workers/notes", trip: 4, ev: [{ rel: "data", pin: "workers/runner.ts#sweepRuns", level: "declared" }] },
    { from: "note", to: "land", label: "the thread lands it", part: "workers/land", trip: 5, ev: [{ rel: "effect", pin: "workers/jobs-worktree.ts#landJob", level: "tested", witness: "workers/jobs-lifecycle.test.ts#landJob" }] },
  ],
}

const fact: Graph = {
  id: "fact",
  label:
    "A fact: the user says something that lasts; the thread records their exact words as a standing ask, or writes a memory topic citing the entries it rests on; pins and standing asks go into every turn's prompt, recall brings the rest back when a message touches it, and compaction never drops them.",
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "memory/max", p: 0 },
    { id: "thread", name: "a thread", size: SIZE.big, part: "memory/thread", p: 1 },
    { id: "standing", name: "standing", mono: true, part: "memory/standing", p: 2 },
    { id: "memory", name: "memory", mono: true, part: "memory/table", p: 2 },
    { id: "prompt", name: "every turn", view: true, part: "memory/prompt", p: 3 },
    { id: "recall", name: "his next message", view: true, part: "memory/recall", p: 3 },
  ],
  edges: [
    // A standing ask must quote the user's message word for word.
    { from: "max", to: "thread", label: "says", straight: true, part: "memory/max", trip: 1, ev: [{ rel: "data", pin: "memory/standing.ts#verbatim", level: "declared" }] },
    { from: "thread", to: "standing", label: "his words", part: "memory/standing", trip: 2, ev: [{ rel: "effect", pin: "memory/standing.ts#standingTool", level: "tested", witness: "memory/structured.test.ts#standingTool" }] },
    // Every version kept, each citing its entries.
    { from: "thread", to: "memory", label: "writes, citing him", part: "memory/table", trip: 2, ev: [{ rel: "effect", pin: "memory/memtable.ts#openMemory", level: "declared" }] },
    { from: "standing", to: "prompt", part: "memory/standing", trip: 3, ev: [{ rel: "data", pin: "memory/standing.ts#standingSection", level: "declared" }] },
    { from: "memory", to: "prompt", label: "core, pinned", part: "memory/pinned", trip: 3, ev: [{ rel: "data", pin: "memory/memory.ts#pinnedSection", level: "declared" }] },
    { from: "memory", to: "recall", label: "rides along", part: "memory/recall", trip: 3, ev: [{ rel: "data", pin: "memory/recall.ts#openRecall", level: "tested", witness: "memory/recall.test.ts#openRecall" }] },
    // A save in the Memory window is a by: max version.
    { from: "max", to: "memory", label: "edits", dotted: true, part: "memory/max", trip: 4, ev: [{ rel: "effect", pin: "memory/memtable.ts#writeTopic", level: "declared" }] },
  ],
}

const change: Graph = {
  id: "change",
  label:
    "A change to Log: the thread that made it commits it, the hook refuses what breaks the rules, deploy.ts puts the commit live or rolls back, and a watchdog keeps it up.",
  nodes: [
    { id: "thread", name: "a thread", size: SIZE.big, part: "log/durable", p: 0 },
    { id: "commit", name: "git commit", sub: ["precommit.ts"], mono: true, part: "log/commit", p: 1 },
    { id: "deploy", name: "deploy.ts", mono: true, part: "log/deploy", p: 2 },
    { id: "live", name: "~/.log-server/live", mono: true, part: "log/process", p: 3 },
    { id: "watch", name: "watchdog", sub: ["2 misses: push"], mono: true, size: SIZE.small, part: "log/watchdog", p: 4 },
    { id: "deadman", name: "dead-man", sub: ["Cloudflare"], size: SIZE.small, part: "log/watchdog", p: 5 },
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "log/max", p: 6 },
  ],
  edges: [
    // The hook checks at the commit: types, size, loose files, backstory.
    { from: "thread", to: "commit", label: "edits", straight: true, part: "log/commit", trip: 1, ev: [{ rel: "control", pin: "scripts/precommit.ts#BACKSTORY", level: "declared" }] },
    { from: "commit", to: "deploy", straight: true, part: "log/deploy", trip: 2, ev: [{ rel: "call", pin: "scripts/deploy.ts#check", level: "declared" }] },
    // Health within 45 s, or back to live-good.
    { from: "deploy", to: "live", label: "healthy in 45 s, else rolls back", straight: true, part: "log/deploy", trip: 3, ev: [{ rel: "control", pin: "scripts/deploy.ts#finish", level: "declared" }] },
    { from: "live", to: "watch", label: "every minute", straight: true, part: "log/watchdog", trip: 4, ev: [{ rel: "data", pin: "server/health.ts#serveHealth", level: "tested", witness: "server/health.test.ts#serveHealth" }, { rel: "call", pin: "server/watchdog.ts#push", level: "declared" }] },
    // The beat to deadman/, each minute; after two misses it pushes.
    { from: "watch", to: "deadman", label: "beats", straight: true, part: "log/watchdog", trip: 5, ev: [{ rel: "transport", pin: "server/watchdog.ts#deadman", level: "declared" }, { rel: "transport", pin: "deadman/worker.ts#beat", level: "declared" }] },
    { from: "deadman", to: "max", label: "15 min silent", dotted: true, part: "log/watchdog", trip: 6, ev: [{ rel: "control", pin: "deadman/worker.ts#LATE", level: "declared" }] },
  ],
}

const note: Graph = {
  id: "note",
  label:
    "A reader's note: the user shares an artifact, Sync publishes the version they pick, a reader notes a block; the note is kept on Cloudflare, a copy is mailed to the artifact's thread, and Log's view shows it under its block, to resolve.",
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "artifacts/max", p: 0 },
    { id: "share", name: "a share", part: "artifacts/share", p: 1 },
    { id: "reader", name: "a reader", sees: true, part: "artifacts/reader-note", p: 2 },
    { id: "kv", name: "kept on Cloudflare", part: "artifacts/reader-note", p: 3 },
    { id: "thread", name: "its thread", size: SIZE.big, part: "artifacts/thread", p: 4 },
    { id: "block", name: "under its block", view: true, part: "artifacts/resolve", p: 4 },
  ],
  edges: [
    // Shares and syncs go through the optional sharing plugin.
    { from: "max", to: "share", label: "shares, syncs", straight: true, part: "artifacts/share", trip: 1, ev: [{ rel: "control", pin: "server/integrations.ts#sharingSettings", level: "declared" }] },
    // A key link for each reader.
    { from: "share", to: "reader", label: "reads", straight: true, part: "artifacts/share", trip: 2, ev: [{ rel: "data", pin: "server/optional.ts#shareLine", level: "declared" }] },
    // KV note: the queue, and a shown copy.
    { from: "reader", to: "kv", label: "a note", straight: true, part: "artifacts/reader-note", trip: 3, ev: [{ rel: "transport", pin: "usage/feedback.ts#line", level: "derived" }] },
    // Polls the queue and mails a copy.
    { from: "kv", to: "thread", label: "a copy", part: "artifacts/reader-note", trip: 4, ev: [{ rel: "transport", pin: "usage/feedback.ts#startFeedback", level: "declared" }] },
    // GET /api/share/<id>/notes.
    { from: "kv", to: "block", label: "to resolve", part: "artifacts/resolve", trip: 4, ev: [{ rel: "data", pin: "web/src/components/DocNotes.tsx#DocNotes", level: "declared" }] },
  ],
}


// The background services, in two pictures (one would be too wide for a phone): how clients reach the server and its
// isolated embed origin, then how the watchdog monitors health and alerts after missed heartbeats.
const servicesIn: Graph = {
  id: "services-in",
  elk: { "elk.layered.crossingMinimization.forceNodeModelOrder": "true", "elk.spacing.nodeNode": "18", "elk.layered.spacing.edgeEdgeBetweenLayers": "4" },
  label: "Reaching the server: clients connect locally or over a private proxy to log.server (:4747) for the app and API, while embedded artifact frames load from the isolated embed origin (:4748).",
  nodes: [
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "log/max", p: 0 },
    { id: "tailnet", name: "private proxy", mono: true, part: "services/tailnet", p: 1 },
    { id: "log.server", name: "log.server", sub: [":4747"], mono: true, part: "log/process", p: 2 },
    { id: "embed", name: "embed origin", sub: [":4748"], mono: true, part: "services/embed", p: 2 },
  ],
  edges: [
    // Clients reach the server locally or via an optional private proxy.
    { from: "max", to: "tailnet", label: "opens", straight: true, part: "services/tailnet", trip: 1, ev: [{ rel: "transport", pin: "server/origin.ts#webOrigins", level: "declared" }] },
    // / to 127.0.0.1:4747.
    { from: "tailnet", to: "log.server", label: "/", mono: true, straight: true, part: "services/tailnet", trip: 2, ev: [{ rel: "transport", pin: "server/origin.ts#webOrigins", level: "declared" }] },
    // The isolated embed origin on :4748, for untrusted artifact frames and media.
    { from: "tailnet", to: "embed", label: "frames", mono: true, part: "services/embed", trip: 2, ev: [{ rel: "transport", pin: "server/origin.ts#embedServe", level: "declared" }] },
  ],
}

const servicesUp: Graph = {
  id: "services-up",
  elk: { "elk.spacing.nodeNode": "22", "elk.layered.crossingMinimization.forceNodeModelOrder": "true", "elk.layered.spacing.edgeEdgeBetweenLayers": "4" },
  label: "Keeping the server up: a service manager restarts log.server if it exits; the watchdog checks /api/health every minute and sends heartbeats to an optional dead-man worker that alerts the user after 15 silent minutes.",
  nodes: [
    { id: "log.watchdog", name: "log.watchdog", mono: true, size: SIZE.small, part: "log/watchdog", p: 0 },
    { id: "log.server", name: "log.server", mono: true, size: SIZE.big, part: "log/process", p: 1 },
    { id: "deadman", name: "dead-man", sub: ["optional"], size: SIZE.small, part: "log/watchdog", p: 1 },
    { id: "max", name: "User", sees: true, size: SIZE.max, part: "log/max", p: 2 },
  ],
  edges: [
    // GET /api/health each minute.
    { from: "log.watchdog", to: "log.server", label: "health", part: "log/watchdog", trip: 1, ev: [{ rel: "data", pin: "server/health.ts#serveHealth", level: "tested", witness: "server/health.test.ts#serveHealth" }, { rel: "control", pin: "server/watchdog.ts#misses", level: "derived" }] },
    // POST a beat to deadman/ each minute.
    { from: "log.watchdog", to: "deadman", label: "beats", part: "log/watchdog", trip: 1, ev: [{ rel: "transport", pin: "server/watchdog.ts#deadman", level: "declared" }, { rel: "transport", pin: "deadman/worker.ts#beat", level: "declared" }] },
    { from: "deadman", to: "max", label: "15 min silent", dotted: true, part: "log/watchdog", trip: 2, ev: [{ rel: "control", pin: "deadman/worker.ts#LATE", level: "declared" }] },
  ],
}

export const GRAPHS: Graph[] = [log, message, job, fact, change, note, ref, memory, todos, todoLife, artifacts, workers, jobLife, usage, ui, servicesIn, servicesUp]
export const GRAPH = new Map(GRAPHS.map((g) => [g.id, g]))