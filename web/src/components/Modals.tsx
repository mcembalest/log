// The modal stack (lib/modals), drawn bottom to top: each entry its system's modal, each one components/Modal.
// Every entry stays mounted under the ones above it, so closing the top returns to the one below as it was left.
// One exception: only the topmost artifact is drawn, since the view follows one artifact's thread at a time (a doc,
// which shows its organ's owner thread, counts as one).
import { lazy, memo, Suspense, useCallback, useEffect, useMemo } from "react"
import type { Step } from "@/components/ChatChrome"
import { CostModal } from "@/components/CostExplorer"
import type { MarkdownSetup } from "@/components/FileViewer"
import { SecretsModal } from "@/components/SecretsModal"
import { navOn, threadOf, todoOwners, todoThreadOn } from "@/components/nav/flag"
import { refollow, useArtifactCatalog, useRootRoomId } from "@/components/ArtifactCard"
import { PlexModal } from "@/components/PlexModal"
import { SystemModal } from "@/components/SystemModal"
import { ToposShell } from "@/components/ToposShell"
import { ArtifactsNav } from "@/components/nav/ArtifactsNav"
import { Lesson } from "@/components/teach/Host"
import { type Todo, TodoModal, TodoPin } from "@/components/TodoModal"
import { closeEntry, type Entry, LIBRARY, replaceEntry, resolveThreadAddress, useModals } from "@/lib/modals"

const FileViewer = lazy(() => import("@/components/FileViewer"))
const ArtifactView = lazy(() => import("@/components/ArtifactView"))
// The nav shell (flag nav, components/nav): the Library list and an opened file, lazy as the viewer is.
const LibraryNav = lazy(() => import("@/components/nav/LibraryNav"))
const Doc = lazy(() => import("@/components/nav/Doc"))
// A part of How Log works' pictures: one renderer for every part, with the parts' data.
const PartModal = lazy(() => import("@/components/teach/PartModal"))
const NodeSheet = lazy(() => import("@/components/explorer/NodeSheet"))
const Records = lazy(() => import("@/components/Records"))

// An artifact, a file beside its owner thread (#doc) or the shelf (flag nav): each shows the one streamed thread.
const isThread = (e: Entry) => threadOf(e.modal) !== undefined

type Props = {
  md: MarkdownSetup
  todos: Todo[]
  send: (text: string) => Promise<unknown>
  jump: (id: number) => void
  connected: boolean
  busy: boolean
  step?: Step
}

export const ModalStack = memo(function ModalStack(props: Props) {
  const stack = useModals()
  // a todo opens in its owner's thread under the preview: keep the owners threadOf reads current
  useEffect(() => {
    if (!todoThreadOn) return
    todoOwners.clear()
    for (const t of props.todos) if (typeof t.owner === "number") todoOwners.set(t.id, t.owner)
    refollow()
  }, [props.todos])
  const artifact = [...stack].reverse().find((e) => isThread(e))?.key
  return <Layer stack={stack} i={0} artifact={artifact} {...props} />
})

// Each entry inside the boundary of the one below it, so a modal mounts only after every modal under it (some are
// lazy chunks): after a reload the stack comes back in order, the top one on top, and the top one takes Esc.
function Layer({ stack, i, artifact, ...props }: Props & { stack: Entry[]; i: number; artifact?: number }) {
  const e = stack[i]
  if (!e) return null
  return (
    <Suspense key={e.key} fallback={null}>
      {(!isThread(e) || e.key === artifact) && <One e={e} {...props} />}
      <Layer stack={stack} i={i + 1} artifact={artifact} {...props} />
    </Suspense>
  )
}

// A stable target: a new object each render would look like a new link to the viewer.
function FileModal({ path, line, md, jump, onClose }: { path: string; line?: number; md: MarkdownSetup; jump: (id: number) => void; onClose: () => void }) {
  const target = useMemo(() => ({ path, line }), [path, line])
  return <FileViewer target={target} md={md} jump={jump} onClose={onClose} />
}

// Resolve #thread/<slug> or #artifact/<slug> against the live catalog (or /api/rooms on cold load),
// then replace this modal entry with { kind: "artifact", id } or fall back cleanly if unknown.
function ThreadAddressModal({ entryKey, address, onClose }: { entryKey: number; address: string; onClose: () => void }) {
  const catalog = useArtifactCatalog()
  const rootId = useRootRoomId()
  const catalogId = resolveThreadAddress(address, { rooms: catalog.rooms, artifacts: catalog.list })
  useEffect(() => {
    if (catalogId !== undefined) {
      if (rootId !== undefined && catalogId === rootId) onClose()
      else replaceEntry(entryKey, { kind: "artifact", id: catalogId })
      return
    }
    let cancelled = false
    fetch("/api/rooms")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { root?: number; rooms?: { id: number; address?: string }[]; artifacts?: { id: number; address?: string }[] } | null) => {
        if (cancelled) return
        const id = data ? resolveThreadAddress(address, data) : undefined
        if (id !== undefined && id !== data?.root) replaceEntry(entryKey, { kind: "artifact", id })
        else onClose()
      })
      .catch(() => {
        if (!cancelled) onClose()
      })
    return () => {
      cancelled = true
    }
  }, [address, catalogId, entryKey, onClose, rootId])
  return null
}

function One({ e, md, todos, send, jump, connected, busy, step }: Props & { e: Entry }) {
  const close = useCallback(() => closeEntry(e.key), [e.key])
  const m = e.modal
  switch (m.kind) {
    case "topos":
      if (m.tab === "files") return <ArtifactsNav onClose={close} />
      return <ToposShell todos={todos} send={send} initialFace="topos" initialTab={m.tab} initialFocus={m.focus} initialRoomId={m.roomId} onClose={close} />
    case "plex":
      return <PlexModal cel={m.cel} onClose={close} />
    case "file":
      if (m.owner) return <Doc owner={m.owner} path={m.path} md={md} jump={jump} onClose={close} />
      if (navOn && m.path === LIBRARY && !m.line) return <LibraryNav onClose={close} />
      return <FileModal path={m.path} line={m.line} md={md} jump={jump} onClose={close} />
    case "artifacts":
      return <ArtifactsNav onClose={close} focus={m.focusId ? { id: m.focusId, seq: e.key } : null} />
    case "artifact":
      return <ArtifactView id={m.id} onClose={close} />
    case "thread":
      return <ThreadAddressModal entryKey={e.key} address={m.address} onClose={close} />
    case "todos":
      return <ToposShell todos={todos} send={send} initialFace="todos" initialTodosRoomId={m.roomId} onClose={close} />
    case "todo": {
      const owner = todoThreadOn ? todoOwners.get(m.id) : undefined
      if (owner) return <ArtifactView id={owner} onClose={close} pin={<TodoPin id={m.id} todos={todos} md={md} send={send} jump={jump} />} />
      return <TodoModal id={m.id} todos={todos} md={md} send={send} jump={jump} onClose={close} />
    }
    case "system":
      return <SystemModal initialTab={m.tab ?? "settings"} connected={connected} busy={busy} step={step} md={md} send={send} onClose={close} />
    case "teach":
      return <Lesson topic={m.topic} onClose={close} />
    case "part":
      return <PartModal id={m.id} onClose={close} />
    case "explore":
      return <NodeSheet id={m.id} onClose={close} />
    case "q":
      return <Records name={m.name} day={m.day} args={m.args} onClose={close} />
    case "cost":
      return <CostModal span={m.span} onClose={close} />
    case "secrets":
      return <SecretsModal onClose={close} />
    case "memory":
      return <SystemModal initialTab="memory" connected={connected} busy={busy} step={step} md={md} send={send} onClose={close} />
  }
}
