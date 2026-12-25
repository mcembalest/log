// How Log works' tab bodies, one lazy chunk: each tab's pictures and words (lib/teach has their labels).
import { type Tab, type Topic } from "@/lib/teach"
import mapUrl from "./thread-map.svg"
import ExplorerLesson from "./explorer"
import LogLesson from "./log"
import RefLesson from "./ref"
import MemoryLesson from "./memory"
import TodosLesson from "./todos"
import ArtifactsLesson from "./artifacts"
import WorkersLesson from "./workers"
import ServicesLesson from "./services"
import UsageLesson from "./usage"
import UiLesson from "./ui"

const BODIES: Record<Tab, () => React.ReactNode> = {
  explorer: ExplorerLesson,
  log: LogLesson,
  ref: RefLesson,
  memory: MemoryLesson,
  todos: TodosLesson,
  artifacts: ArtifactsLesson,
  workers: WorkersLesson,
  services: ServicesLesson,
  usage: UsageLesson,
  ui: UiLesson,
}

const orientation: Record<Exclude<Tab, "explorer">, string> = {
  log: "Log is a multithread system for personal work. Start at Main and browse like a filesystem. Every folder and file has a conversation you can return to.",
  ref: "Ref keeps the sources behind a project. A thread checking a claim can go back to the original page.",
  memory: "History keeps what happened. Memory helps each thread bring relevant facts and instructions into its next turn.",
  todos: "A todo records who owns the work. When a decision needs you, your answer returns to that owner.",
  artifacts: "A room holds related work. An artifact keeps the versions of a document and its own conversation.",
  workers: "A thread can send independent jobs to Workers in parallel. The thread receives the results and decides what to use.",
  services: "Background services keep Log running between conversations.",
  usage: "Usage connects recorded model calls and job costs to the threads doing the work.",
  ui: "The interface lets you follow several conversations and return to the work each one produced.",
}

export default function Lessons({ topic }: { topic: Topic }) {
  const Lesson = BODIES[topic]
  if (topic === "explorer") return <Lesson />
  const picture = <figure>
    <div className="overflow-x-auto rounded-lg border bg-[#faf9f6]/5 p-1" tabIndex={0} aria-label="How threads work together">
      <img src={mapUrl} className="mx-auto w-full max-w-[760px]" alt="Main is the root of a file tree. Conversations cross branches, and worker results return to the same thread on any device." />
    </div>
    <figcaption className="mt-2 text-sm text-muted-foreground">Browse your work like a filesystem rooted at Main. Open a conversation at any folder or file, message across branches, and receive worker results on any device.</figcaption>
  </figure>
  return <>
    <div className="mb-5 space-y-3">
      <p className="text-sm">{orientation[topic]}</p>
      {topic === "log" ? picture : <details><summary className="cursor-pointer text-sm text-muted-foreground">How threads work together</summary>{picture}</details>}
    </div>
    <Lesson />
  </>
}
