// How Log works' tab bodies, one lazy chunk: each tab's pictures and words (lib/teach has their labels).
import { type Tab, type Topic } from "@/lib/teach"
import mapUrl from "./thread-map.svg"
import ExplorerLesson from "./explorer"
import LogLesson from "./log"
import LibraryLesson from "./ref"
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
  library: LibraryLesson,
  memory: MemoryLesson,
  todos: TodosLesson,
  artifacts: ArtifactsLesson,
  workers: WorkersLesson,
  services: ServicesLesson,
  usage: UsageLesson,
  ui: UiLesson,
}

const orientation: Record<Exclude<Tab, "explorer">, string> = {
  log: "Start at Main. In Files, each Log file and folder has a thread you can return to.",
  library: "Library holds ordinary files. Open a supported text file as a Log file to give it a thread and version history.",
  memory: "History keeps what happened. Memory helps each thread bring relevant facts and instructions into its next turn.",
  todos: "A todo records who owns the work. When a decision needs you, your answer returns to that owner.",
  artifacts: "A Log folder groups files and other folders. Each has its own thread. Log keeps every file version, even without a linked file on disk.",
  workers: "A thread can send independent jobs to Workers in parallel. The thread receives the results and decides what to use.",
  services: "Background services keep Log running between conversations.",
  usage: "Usage connects recorded model calls and job costs to the threads doing the work.",
  ui: "The interface lets you follow several conversations and return to the work each one produced.",
}

export default function Lessons({ topic }: { topic: Topic }) {
  const Lesson = BODIES[topic]
  if (topic === "explorer") return <Lesson />
  const picture = <figure>
    <div className="overflow-hidden rounded-lg border bg-white p-1" tabIndex={0} aria-label="How threads work together">
      <img src={mapUrl} className="mx-auto block h-auto w-full max-w-[760px]" alt="Main chat branches into nested folders and versioned Log files. Each has a thread. Threads exchange messages and receive results from workers." />
    </div>
    <figcaption className="mt-2 text-sm text-muted-foreground">Folders hold Log files and other folders. Each has its own thread. Threads can exchange messages and ask workers for help.</figcaption>
  </figure>
  return <>
    <div className="mb-5 space-y-3">
      <p className="text-sm">{orientation[topic]}</p>
      {topic === "log" ? picture : <details><summary className="cursor-pointer text-sm text-muted-foreground">How threads work together</summary>{picture}</details>}
    </div>
    <Lesson />
  </>
}
