// The Usage tab: every call counted where it is made. From the code at HEAD:
// - Every thread's model call leaves its tokens, and cost if metered, on its pi.assistant entry, and a span in
//   telemetry.sqlite (telemetry.ts openTelemetry, RETENTION_MS: 90 days).
// - Claude Code's own session logs are indexed into log_state cc-call (claudecode.ts).
// - The laptops' Claude Code posts its calls over OTLP into log_state cc-otel (usage/otel.ts handleOtel).
// - Usage (components/CostExplorer.tsx CostModal) reads them, and job records (costhistory.ts jobRuns, sourceOf) to tie
//   each Claude Code call to its job. The user's taps (log_state use) are read only by the Usage thread, so the UI tab draws them.
//
// Drawn by ELK from ./graphs.ts (the "usage" graph); see ./Diagram.tsx.
import { Diagram } from "./Diagram"
import { Surface } from "./kit"

function UsagePicture() {
  return <Diagram id="usage" />
}

export default function UsageLesson() {
  return (
    <Surface tab="usage">
      <UsagePicture />
    </Surface>
  )
}
