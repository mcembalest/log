// Shared thread transport hook for Main chat, Artifact/Room threads, and Nav OwnerThread.
// Keeps send, steer, mode switching, cancel/edit-to-composer, and queued mail delivery identical everywhere.
import { useCallback, useMemo, useRef, type RefObject } from "react"
import type { Message, Queued } from "@/lib/chat-types"
import type { ComposerHandle } from "@/components/Composer"
import { createThreadQueueActions, deliverPendingMail, postOnce, threadEndpoints, type SendFn, type SendMode } from "@/lib/send"

function replyMessageOf(item: Queued, messages: Message[]): Message | undefined {
  if (!item.replyTo) return undefined
  const hit = messages.find((m) => m.id === item.replyTo!.id)
  if (hit) return hit
  const role: Message["role"] =
    item.replyTo.author === "me" ? "user" : item.replyTo.author === "event" ? "event" : "assistant"
  return { id: item.replyTo.id, role, text: item.replyTo.excerpt }
}

export function useThreadQueue({
  artifactId,
  messages,
  setReplying,
  composer,
}: {
  artifactId?: number
  messages: Message[]
  setReplying: (m: Message | undefined) => void
  composer: RefObject<ComposerHandle | null>
}) {
  const messagesRef = useRef(messages)
  messagesRef.current = messages

  const ep = useMemo(() => threadEndpoints(artifactId), [artifactId])

  const onSend: SendFn = useCallback(
    (text: string, replyTo?: number, images?: string[], whenBusy?: SendMode) =>
      postOnce(ep.send, { text, replyTo, images, ...(whenBusy ? { whenBusy } : {}) }),
    [ep.send],
  )

  const onStop = useCallback(() => {
    void fetch(ep.stop, { method: "POST" })
  }, [ep.stop])

  const onRetry = useCallback(() => {
    void fetch(ep.retry, { method: "POST" })
  }, [ep.retry])

  const onRestore = useCallback(
    (item: Queued) => {
      const reply = replyMessageOf(item, messagesRef.current)
      if (reply) setReplying(reply)
      composer.current?.restore({
        text: item.text,
        images: item.images,
        mode: item.mode,
      })
    },
    [setReplying, composer],
  )

  const queueActions = useMemo(
    () => createThreadQueueActions({ artifactId, onRestore }),
    [artifactId, onRestore],
  )

  const onDeliverMail = useMemo(
    () => (artifactId === undefined ? undefined : () => deliverPendingMail(artifactId)),
    [artifactId],
  )

  return { onSend, onStop, onRetry, queueActions, onDeliverMail }
}
