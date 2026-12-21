// The Memory tab: what a thread has in mind, and where it comes from. From the code at HEAD:
// - In mind, before every model call, in order (memory.ts pinnedSection; standing.ts; keys.ts; compaction.ts
//   compactionText): the prompt (log.ts preamble; code, not a row, so it is a part linked from every thread, not drawn), the pinned topics, the thread's standing asks, its keys, the latest
//   compaction's text, and the entries since it, verbatim.
// - Kept, all rows of log.sqlite: memory (every version of every topic, memtable.ts), pins (pins.ts),
//   standing (standing.ts), keys, entries.
// - the user pins and edits in the Memory window (components/MemoryModal.tsx; memory.ts handleMemory); a thread writes
//   facts, keys, asks and every entry (memtable.ts memoryTool, keys.ts keysTool, standing.ts standingTool).
//
// Drawn by ELK from ./graphs.ts (the "memory" graph); see ./Diagram.tsx.
import { Diagram } from "./Diagram"
import { Surface } from "./kit"

function MemoryPicture() {
  return <Diagram id="memory" />
}

export default function MemoryLesson() {
  return (
    <Surface tab="memory">
      <MemoryPicture />
    </Surface>
  )
}
