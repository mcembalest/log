// The Library tab: what the work reads and cites. From the code at HEAD:
// - the user reads Library (components/systems.tsx SYSTEMS, components/Library.tsx); the reader keeps their place in log_state
//   reading (reading.ts handleReading).
// - ~/Ref is the user's own files: reading/, software/, hardware/, images/; README.md in it is a generated view of the
//   log_state ref-catalog records (scripts/ref-catalog.ts STORE, render).
// - Scan.app writes annotated scans beside a paper (~/Code/scan); log and workers add sources and set catalog records.
//
// Drawn by ELK from ./graphs.ts (the "ref" graph); see ./Diagram.tsx.
import { Diagram } from "./Diagram"
import { Surface } from "./kit"

function LibraryPicture() {
  return <Diagram id="ref" />
}

export default function LibraryLesson() {
  return (
    <Surface tab="library">
      <LibraryPicture />
    </Surface>
  )
}
