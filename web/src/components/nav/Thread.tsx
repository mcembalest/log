// The thread beside something in the nav shell: a Memory or Library file (components/nav/Doc), or the Library's shelf.
// Split lays it out as an artifact's view does: thread left, the thing right; on the phone the thing first and the
// thread one tap away (Tabs, both kept mounted). OwnerThread is ArtifactView's Thread (not exported from there, and
// outside this brief's files) for whichever thread is streamed (ArtifactCard's follow), plus what a file needs: open at
// its latest mention, and, when asked, a composer that starts with the file's path. Its controls match ArtifactView's
// Thread: RawBar (thinking, context, raw) under the head, the raw log in place of the transcript, and the live status
// strip (offline, update, current step) above the composer.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { Message } from "@/lib/chat-types"
import { currentStep, Offline, StepLine, UpdatePill, useConnected } from "@/components/ChatChrome"
import { RawBar, RawLog, useRaw } from "@/components/RawView"
import { Composer, draftKey, readDraft, type ComposerHandle } from "@/components/Composer"
import { InfoHost } from "@/components/InfoModal"
import { PendingMailStrip } from "@/components/PendingMailStrip"
import { NewMessagePill, Transcript, useTranscript } from "@/components/Transcript"
import { Replies } from "@/components/Message"
import { Sender } from "@/components/Prose"
import { earlierArtifact, useArtifactCatalog, useArtifactThread, type ThreadState } from "@/components/ArtifactCard"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useMobile } from "@/lib/mobile"
import { stripLibraryPrefix } from "@/lib/reading"
import { postOnce } from "@/lib/send"
import { useThreadQueue } from "@/lib/useQueue"
import { cn } from "@/lib/utils"

export function Split({ thread, label, children }: { thread: ReactNode; label: string; children: ReactNode }) {
  const mobile = useMobile()
  const [tab, setTab] = useState<"thread" | "doc">("doc")
  if (mobile)
    return (
      <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)} className="flex min-h-0 flex-1 flex-col gap-0">
        <TabsList className="mx-auto my-1.5">
          <TabsTrigger value="thread" data-doc-tab="thread">
            Thread
          </TabsTrigger>
          <TabsTrigger value="doc" data-doc-tab="doc">
            {label}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="thread" forceMount className="min-h-0 flex-1 data-[state=inactive]:hidden">
          {thread}
        </TabsContent>
        <TabsContent value="doc" forceMount className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden">
          {children}
        </TabsContent>
      </Tabs>
    )
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-[min(34rem,38%)] min-w-80 flex-col border-r">{thread}</div>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  )
}

// The ways a message may name a file: the path as written, without ~/, under its organ's root, or its distinctive stem.
const names = (path: string) => {
  const bare = path.replace(/^~\//, "")
  const rel = stripLibraryPrefix(path).replace(/^memory:/, "")
  const stem = rel.split("/").pop()!.replace(/\.[^.]+$/, "")
  return [path, bare, rel, ...(stem.length >= 12 ? [stem] : [])]
}

// Where a thread's controls point: its live context (RawBar's Context button) and its raw durable log (RawLog).
export const ownerThreadUrls = (owner: number) => ({
  context: `/api/artifacts/${owner}/context`,
  raw: `/api/artifacts/${owner}/raw`,
})

const EMPTY_THREAD: ThreadState = {
  messages: [],
  live: { busy: false, text: "" },
  queue: [],
  pendingMail: [],
}

export function OwnerThread({
  owner,
  path,
  prefill,
  lastId,
  head,
  emptyText,
  onSettled,
}: {
  owner: number
  path?: string
  prefill?: boolean
  lastId?: number
  head?: ReactNode
  emptyText?: string
  onSettled?: () => void
}) {
  const { list, rooms, open } = useArtifactCatalog()
  const liveThread = useArtifactThread()
  const mobile = useMobile()
  const lastOwnRef = useRef<{ owner: number; thread: ThreadState }>({ owner, thread: EMPTY_THREAD })
  if (lastOwnRef.current.owner !== owner) {
    lastOwnRef.current = { owner, thread: EMPTY_THREAD }
  }
  if (open === owner) {
    lastOwnRef.current = { owner, thread: liveThread }
  }
  const activeThread = open === owner ? liveThread : lastOwnRef.current.thread
  const { messages, more, live, queue, pendingMail } = activeThread
  const onEarlier = useCallback((all?: boolean) => earlierArtifact(owner, all), [owner])
  const t = useTranscript({ messages, live, queue, more, earlier: onEarlier })
  const rawOn = useRaw()
  const urls = ownerThreadUrls(owner)
  const connected = useConnected()
  const wasBusyRef = useRef(false)
  const onSettledRef = useRef(onSettled)
  onSettledRef.current = onSettled
  useEffect(() => {
    if (open !== owner) return
    if (wasBusyRef.current && !live.busy) onSettledRef.current?.()
    wasBusyRef.current = live.busy
  }, [live.busy, open, owner])
  const input = useRef<HTMLTextAreaElement>(null)
  const composerRef = useRef<ComposerHandle>(null)
  // A file's draft is its own (per file in this thread), started with its path when asked: once, before the Composer
  // below reads it, so whatever is typed survives a reload.
  const draft = path ? `${draftKey(owner)}.${path}` : draftKey(owner)
  useState(() => {
    if (!path || !prefill || readDraft(draft).text) return
    try {
      // eslint-disable-next-line no-restricted-properties -- a composer draft: unsent text stays on the device it was typed on
      localStorage.setItem(draft, JSON.stringify({ text: `${path} ` }))
    } catch {
      // storage off: the composer starts empty
    }
  })
  const [replying, setReplying] = useState<Message | undefined>(() => readDraft(draft).replyTo)
  const cancelReply = useCallback(() => setReplying(undefined), [])
  const [info, setInfo] = useState<{ id: number; steps?: boolean }>()
  const replies = useMemo(
    () => ({
      reply: (m: Message) => {
        setReplying(m)
        input.current?.focus()
      },
      info: (id: number, steps?: boolean) => setInfo({ id, steps }),
      jump: t.jump,
    }),
    [t.jump],
  )
  // Once the thread has come: to the latest mention (the newest message at or before the server's lastId, which may be
  // a step's entry rather than a message; else the last message naming the file). Without one it stays at the newest.
  const mention = useMemo(() => {
    if (lastId !== undefined) return [...messages].reverse().find((m) => m.id <= lastId)?.id
    if (!path) return undefined
    const ns = names(path)
    return [...messages].reverse().find((m) => ns.some((n) => m.text?.includes(n)))?.id
  }, [messages, path, lastId])
  const jumped = useRef(false)
  const jump = t.jump
  useEffect(() => {
    if (jumped.current || !messages.length) return
    jumped.current = true
    if (mention !== undefined) setTimeout(() => jump(mention), 120)
  }, [messages.length, mention, jump])
  const { onSend, onStop, onRetry, queueActions, onDeliverMail } = useThreadQueue({
    artifactId: owner,
    messages,
    setReplying,
    composer: composerRef,
  })
  const sendHere = useCallback((text: string, via: "card") => postOnce(`/api/artifacts/${owner}/send`, { text, via }), [owner])
  const who = (rooms.find((r) => r.id === owner) ?? list.find((i) => i.id === owner))?.title ?? `thread ${owner}`
  return (
    <Replies.Provider value={replies}>
      <Sender.Provider value={sendHere}>
        <div className="flex h-full min-h-0 flex-col" data-artifact-thread data-doc-thread={owner}>
          <div className="flex min-h-9 items-center border-b px-3 py-1 text-xs text-muted-foreground">{head ?? <span className="truncate">{who}'s thread</span>}</div>
          {/* ArtifactView's Thread controls: thinking, the thread's context, and the raw durable log in place of the transcript. */}
          <RawBar context={urls.context} />
          {rawOn && <RawLog base={urls.raw} />}
          <div
            ref={t.main}
            onScroll={t.onScroll}
            className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]", rawOn && "hidden")}
          >
            <div ref={t.content} className="flex flex-col gap-2 px-3 py-4">
              {!t.turns.length && !live.busy && !queue.length && !pendingMail.length && (
                <div className="py-8 text-center text-sm text-muted-foreground">{emptyText ?? "Nothing here yet."}</div>
              )}
              <Transcript t={t} live={live} queue={queue} retry={onRetry} queueActions={queueActions} />
              <PendingMailStrip mail={pendingMail} busy={live.busy} onDeliver={onDeliverMail} />
            </div>
          </div>
          <div className={cn("relative px-3 pb-3", mobile && "pb-[max(var(--page-safe-bottom,env(safe-area-inset-bottom)),0.75rem)]")}>
            <NewMessagePill t={t} />
            {/* What the thread is doing now and whether log is reachable; hidden when idle and connected. */}
            <Offline connected={connected} inline />
            <UpdatePill inline />
            <StepLine busy={live.busy} step={live.busy ? currentStep(messages) : undefined} className="mb-2" />
            <Composer
              input={input}
              composer={composerRef}
              busy={live.busy}
              replying={replying}
              onCancelReply={cancelReply}
              onSend={onSend}
              onStop={onStop}
              draft={draft}
            />
          </div>
        </div>
        <InfoHost target={info} turns={t.turns} onClose={() => setInfo(undefined)} />
      </Sender.Provider>
    </Replies.Provider>
  )
}
