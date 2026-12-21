// The Workers tab: formulas in, job records out, and a job record's life from its TLA+ spec. From the code at HEAD:
// - The thread holding the context sets a job with rexcel set, a formula line in ~/.log/macros, and lands it with
//   rexcel land (harness/prompt.ts; rexcel).
// - engine.lua runs the line in a cel; the job's agent works the formula contained by default, in its own worktree,
//   committing on its branch job/<id> (rexcel: "runs contained by default").
// - log watches the cels by Rex events, writes the job record ~/.log/jobs/<id>.json (workers/jobs-store.ts openStore,
//   also a runs row in log.sqlite), and sends the thread that set the job a note for a report or a decision only
//   (workers/events.ts startEvents; log.ts deliver).
// The life is drawn from specs/tla/JobConform.tla: each action only through act(), each invariant through inv();
// check.ts fails on a name the spec doesn't define or an action of Next left out.
//
// Drawn by ELK from ./graphs.ts (the "workers" and "job-life" graphs); see ./Diagram.tsx.
import { Diagram } from "./Diagram"
import { Surface } from "./kit"

function WorkersPicture() {
  return <Diagram id="workers" />
}

function JobLifecyclePicture() {
  return <Diagram id="job-life" />
}

export default function WorkersLesson() {
  return (
    <Surface tab="workers">
      <WorkersPicture />
      <JobLifecyclePicture />
    </Surface>
  )
}
