// The trace: a turn as the model made it, thoughts and actions interleaved on one spine between its replies. On by
// default (the Thinking switch above the thread turns it off, view key "thinking"); off, a turn shows as before:
// replies only, steps in Info. Thinking comes from the message's parts (server/messages.ts) and, while a reply
// streams, from live.thinking; a codemode step opens inline to its script and the wiring of the calls it made.
import { Fragment, memo, useEffect, useRef, useState } from "react"
import { Brain, Braces, FilePen, FileText, LayoutPanelTop, ListTodo, Search, Terminal, Wrench } from "lucide-react"
import { Toggle } from "@/components/ui/toggle"
import { cn } from "@/lib/utils"
import { useView } from "@/lib/view"
import { useMobile } from "@/lib/mobile"
import { CodemodeStep } from "@/components/Codemode"
import { ToolModal } from "@/components/InfoModal"
import { ArtifactCards } from "@/components/ArtifactCard"
import { MessageBubble, widthOf } from "@/components/Message"
import { Prose } from "@/components/Prose"
import { ToolImages, type ToolImageEntry } from "@/components/ToolImages"
import type { Message, Part, Tool } from "@/lib/chat-types"

const KEY = "thinking"
export const useThinking = () => useView(KEY, true)[0] !== false

export function ThinkingToggle({ className }: { className?: string }) {
  const [on, set] = useView(KEY, true)
  return (
    <Toggle
      variant="outline"
      size="sm"
      pressed={on !== false}
      onPressedChange={(p) => set(p)}
      aria-label="Show thinking"
      title="Show thinking and steps in the chat"
      className={cn("mr-2 text-muted-foreground", className)}
    >
      <Brain /> Thinking
    </Toggle>
  )
}

// A message's parts in order; without thinking the server sends none, and the order is its text, then its tools.
const partsOf = (m: Message): Part[] => m.parts ?? [...(m.text.trim() ? [{ k: "text" as const, text: m.text }] : []), ...(m.tools ?? []).map((_, i) => ({ k: "tool" as const, i }))]

// Runs: consecutive thoughts and actions share one spine; a reply breaks it.
type TracePart = Part | { k: "images"; entries: ToolImageEntry[] }
type Item = { m: Message; p: TracePart; key: string }
type Run = { kind: "trace"; items: Item[] } | { kind: "text"; item: Item }

type SpineEntry =
  | { kind: "item"; item: Item }
  | { kind: "image-sequence"; key: string; tools: Tool[]; entries: ToolImageEntry[] }

// Coalesce consecutive image-reading tool steps (and orphan toolImages) on a trace spine into one
// horizontal wrapping thumbnail row so multi-image sequences stay compact instead of stacking vertically.
export function coalesceTraceImageRuns(items: Item[], byCall: Map<string, ToolImageEntry[]>): SpineEntry[] {
  const out: SpineEntry[] = []
  let seqKey = ""
  let seqTools: Tool[] = []
  let seqEntries: ToolImageEntry[] = []
  let seqItems: Item[] = []

  const flush = () => {
    if (!seqItems.length) return
    if (seqItems.length === 1) {
      out.push({ kind: "item", item: seqItems[0] })
    } else {
      out.push({ kind: "image-sequence", key: seqKey, tools: seqTools, entries: seqEntries })
    }
    seqKey = ""
    seqTools = []
    seqEntries = []
    seqItems = []
  }

  for (const item of items) {
    const { m, p, key } = item
    if (p.k === "images" && p.entries.length > 0) {
      if (!seqItems.length) seqKey = key
      seqItems.push(item)
      seqEntries.push(...p.entries)
      continue
    }
    if (p.k === "tool") {
      const tool = m.tools?.[p.i]
      const imgs = tool?.id ? byCall.get(tool.id) : undefined
      if (tool && tool.name !== "codemode" && !tool.artifact && imgs?.length) {
        if (!seqItems.length) seqKey = key
        seqItems.push(item)
        seqTools.push(tool)
        seqEntries.push(...imgs)
        continue
      }
    }
    flush()
    out.push({ kind: "item", item })
  }
  flush()
  return out
}

const indexTurnToolImages = (messages: Message[]) => {
  const toolById = new Map<string, Tool>()
  for (const m of messages) {
    for (const t of m.tools ?? []) if (t.id) toolById.set(t.id, t)
  }
  const byCall = new Map<string, ToolImageEntry[]>()
  const orphansByMsg = new Map<number, ToolImageEntry[]>()
  for (const m of messages) {
    if (!m.toolImages?.length) continue
    for (const img of m.toolImages) {
      const tool = img.callId ? toolById.get(img.callId) : undefined
      if (tool && img.callId) {
        const list = byCall.get(img.callId)
        if (list) list.push({ image: img, tool })
        else byCall.set(img.callId, [{ image: img, tool }])
      } else {
        const list = orphansByMsg.get(m.id)
        if (list) list.push({ image: img })
        else orphansByMsg.set(m.id, [{ image: img }])
      }
    }
  }
  return { byCall, orphansByMsg }
}

const runsOf = (messages: Message[], orphansByMsg: Map<number, ToolImageEntry[]>): Run[] => {
  const runs: Run[] = []
  for (const m of messages) {
    const parts: TracePart[] = [...partsOf(m)]
    const orphans = orphansByMsg.get(m.id)
    if (orphans?.length) parts.push({ k: "images", entries: orphans })
    parts.forEach((p, j) => {
      const item = { m, p, key: `${m.id}:${j}` }
      const last = runs.at(-1)
      if (p.k === "text") runs.push({ kind: "text", item })
      else if (last?.kind === "trace") last.items.push(item)
      else runs.push({ kind: "trace", items: [item] })
    })
  }
  return runs
}

// live: the thought streaming now; done: its answer has begun, so it no longer streams.
export const TraceTurn = memo(function TraceTurn({ messages, live, done }: { messages: Message[]; live?: string; done?: boolean }) {
  const mobile = useMobile()
  const { byCall, orphansByMsg } = indexTurnToolImages(messages)
  const runs = runsOf(messages, orphansByMsg)
  const firstText = new Set<number>()
  const liveThought = live?.trim() ? <Thought text={live} live={!done} /> : null
  const lastIsTrace = runs.at(-1)?.kind === "trace"
  // An artifact card shows once, at the last step that touched it (ArtifactCards' later).
  const all = messages.flatMap((m) => m.tools ?? [])
  const [inspectStep, setInspectStep] = useState<string | null>(null)
  return (
    <>
      {runs.map((r, i) => {
        if (r.kind === "text") {
          const { m, p } = r.item
          const first = !firstText.has(m.id)
          firstText.add(m.id)
          const text = (p as { text: string }).text
          return (
            <div key={r.item.key} data-log={first ? m.id : undefined}>
              <MessageBubble message={m} wide={widthOf(text, mobile)}>
                <Prose text={text} />
              </MessageBubble>
            </div>
          )
        }
        const end = i === runs.length - 1
        const spineEntries = coalesceTraceImageRuns(r.items, byCall)
        return (
          <Spine key={r.items[0].key} live={end && !!live && !done}>
            {spineEntries.map((entry) => {
              if (entry.kind === "image-sequence") {
                const toolNames = new Set(entry.tools.map((t) => t.name))
                const badgeName = toolNames.size === 1 ? entry.tools[0].name : "images"
                const Icon = ICONS[badgeName] ?? FileText
                const firstId = entry.tools[0]?.id
                return (
                  <div key={entry.key} className="relative min-w-0 py-0.5" data-trace-image-sequence={entry.entries.length}>
                    <span className="absolute top-0 -left-5">
                      <Node kind="act" />
                    </span>
                    <button
                      type="button"
                      disabled={!firstId}
                      onClick={() => firstId && setInspectStep(firstId)}
                      className="flex max-w-full min-w-0 items-center gap-2 rounded-md py-0.5 text-left text-xs transition-colors enabled:hover:text-foreground"
                    >
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-brand/30 bg-brand/8 px-2 py-px font-mono text-[11px] font-medium text-brand-text">
                        <Icon className="size-3" />
                        {badgeName}
                      </span>
                      <span className="truncate font-mono text-muted-foreground">
                        {entry.entries.length} images
                      </span>
                    </button>
                    <ToolImages
                      entries={entry.entries}
                      className="mt-1.5"
                      onOpenStep={(id) => setInspectStep(id)}
                    />
                  </div>
                )
              }
              const { m, p, key } = entry.item
              return p.k === "think" ? (
                <Thought key={key} text={p.text} />
              ) : p.k === "images" ? (
                <div key={key} className="relative min-w-0 py-0.5">
                  <span className="absolute top-0 -left-5">
                    <Node kind="act" />
                  </span>
                  <ToolImages entries={p.entries} onOpenStep={(id) => setInspectStep(id)} />
                </div>
              ) : p.k === "tool" && m.tools?.[p.i] ? (
                <Fragment key={key}>
                  <Action tool={m.tools[p.i]} images={m.tools[p.i].id ? byCall.get(m.tools[p.i].id!) : undefined} />
                  <ArtifactCards tools={[m.tools[p.i]]} later={all.slice(all.indexOf(m.tools[p.i]) + 1)} />
                </Fragment>
              ) : null
            })}
            {end && liveThought}
          </Spine>
        )
      })}
      {!lastIsTrace && liveThought && <Spine live={!done}>{liveThought}</Spine>}
      {inspectStep && <ToolModal id={inspectStep} onClose={() => setInspectStep(null)} />}
    </>
  )
})

// The spine: a hairline down the left, a node per step. Live, its end glows.
function Spine({ live, children }: { live?: boolean; children: React.ReactNode }) {
  return (
    <div data-trace className={cn("trace-spine relative ml-2 flex flex-col gap-1 py-0.5 pl-5", live && "trace-live")}>
      {children}
    </div>
  )
}

function Node({ kind }: { kind: "think" | "act" | "code" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute top-[7px] -left-[3px] size-[7px] rounded-full ring-4 ring-background",
        kind === "think" && "border border-violet-400/80 bg-background",
        kind === "act" && "bg-brand",
        kind === "code" && "bg-emerald-500",
      )}
    />
  )
}

// A thought: quiet serif, its first lines until tapped. Live, its newest lines, as they come.
const Thought = memo(function Thought({ text, live }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const redacted = !text.trim()
  const long = text.length > 420 || text.split("\n").length > 5
  useEffect(() => {
    if (live && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text, live])
  return (
    <div className="relative">
      <span className="absolute top-0 -left-5">
        <Node kind="think" />
      </span>
      <button
        type="button"
        disabled={redacted || (!long && !live)}
        onClick={() => setOpen(!open)}
        className="group flex w-full flex-col items-start gap-0.5 text-left"
      >
        <span className={cn("flex items-center gap-1.5 text-[10px] font-medium tracking-[0.14em] text-violet-500/90 uppercase dark:text-violet-300/90", live && "animate-pulse")}>
          {redacted ? "thought · redacted" : live ? "thinking" : "thought"}
          {long && !live && <span className="tracking-normal normal-case opacity-0 transition-opacity group-hover:opacity-70">{open ? "less" : "more"}</span>}
        </span>
        {!redacted && (
          <div
            ref={box}
            className={cn(
              "max-w-[min(42rem,100%)] font-serif text-[13.5px] leading-relaxed whitespace-pre-wrap text-muted-foreground italic",
              !open && long && !live && "trace-fade max-h-[5.2rem] overflow-hidden",
              live && !open && "trace-fade-top max-h-[7.5rem] overflow-hidden",
            )}
          >
            {text.trim().split(/(\*\*[^*\n]+\*\*)/g).map((seg, idx) =>
              seg.startsWith("**") && seg.endsWith("**") && seg.length > 4 ? (
                <strong key={idx} className="font-semibold not-italic text-foreground/85">{seg.slice(2, -2)}</strong>
              ) : (
                <Fragment key={idx}>{seg}</Fragment>
              ),
            )}
            {live && <span className="trace-caret" />}
          </div>
        )}
      </button>
    </div>
  )
})

// A command's summary without its boilerplate prefix (cd somewhere &&, export PATH=…;), which every call repeats.
const lean = (s: string) => s.replace(/^(?:\s*(?:export PATH=\S+|cd \S+)\s*(?:&&|;)\s*)+/, "")

const ICONS: Record<string, typeof Terminal> = {
  codemode: Braces,
  bash: Terminal,
  Bash: Terminal,
  run_command: Terminal,
  read: FileText,
  Read: FileText,
  read_file: FileText,
  write: FilePen,
  Write: FilePen,
  edit: FilePen,
  Edit: FilePen,
  write_file: FilePen,
  replace_file_content: FilePen,
  grep: Search,
  find: Search,
  grep_search: Search,
  todo: ListTodo,
  artifact: LayoutPanelTop,
}

// An action: its tool and what it was given, in one line; tap for the call and its result. A script also shows its
// code and the wiring of its calls, and any images the step read or created render inline right below it.
const Action = memo(function Action({ tool, images }: { tool: Tool; images?: ToolImageEntry[] }) {
  const [shown, setShown] = useState(false)
  const Icon = ICONS[tool.name] ?? Wrench
  const code = tool.name === "codemode"
  return (
    <div className="relative min-w-0">
      <span className="absolute top-0 -left-5">
        <Node kind={code ? "code" : "act"} />
      </span>
      <button
        type="button"
        disabled={!tool.id}
        data-tool-pill={tool.name}
        onClick={() => setShown(true)}
        className="flex max-w-full min-w-0 items-center gap-2 rounded-md py-0.5 text-left text-xs transition-colors enabled:hover:text-foreground"
      >
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-px font-mono text-[11px] font-medium",
            code ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "border-brand/30 bg-brand/8 text-brand-text",
          )}
        >
          <Icon className="size-3" />
          {tool.name}
        </span>
        <span className="truncate font-mono text-muted-foreground" title={tool.summary}>{lean(tool.summary)}</span>
      </button>
      {code && tool.id && (
        <div className="mt-1 w-full rounded-lg border border-emerald-500/20 bg-emerald-500/[0.03] px-3 pt-1">
          <CodemodeStep id={tool.id} />
        </div>
      )}
      {!!images?.length && (
        <ToolImages
          entries={images}
          className="mt-1.5"
          onOpenStep={tool.id ? () => setShown(true) : undefined}
        />
      )}
      {shown && tool.id && <ToolModal id={tool.id} onClose={() => setShown(false)} />}
    </div>
  )
})
