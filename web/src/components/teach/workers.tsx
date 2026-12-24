// The Workers tab: how a job runs, and the life of its record. Drawn by ELK from ./graphs.ts ("workers", "job-life").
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
