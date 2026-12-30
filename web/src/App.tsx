import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { ChatArea, Dress, PlainToggle, Region, useRootId, useWear } from "@/components/Clothes"
import { AppWindowMac, ChevronRight, Maximize2, Minimize2, PanelLeft } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from "@/components/ui/drawer"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { cn } from "@/lib/utils"
import { Toaster } from "@/components/ui/sonner"
import { openAbout } from "@/lib/about"
import { MainHelp } from "@/components/Dispatch"
import { QuickJump } from "@/components/QuickJump"
import type { Todo } from "@/components/TodoModal"
import { badgeItemsOf } from "@/components/TodosList"
import { FirstRun } from "@/components/FirstRun"
import { CardBody } from "@/components/settings/CardBody"
import { configChanged } from "@/components/settings/config"
import { eventsUrl } from "@/lib/push"
import { artifactEvent } from "@/components/ArtifactCard"
import { ModalStack } from "@/components/Modals"
import { SidebarIcon } from "@/components/SidebarIcon"
import { SidebarModal } from "@/components/SidebarModal"
import { ToFlipWord, type TodosToposFace } from "@/components/ToFlipWord"
import { useMobile } from "@/lib/mobile"
import { useLogLayoutCssVars } from "@/lib/use-log-layout"
import { RawBar, RawLog, useRaw } from "@/components/RawView"
import { celOf, closeAll, hashOf, LIBRARY, type Modal, openModal, parse as parseModalHash, useModals } from "@/lib/modals"
import { activeSidebarId, type ActiveModalShape, type SidebarItem, sidebarItemTitle } from "@/lib/sidebar-config"
import { useSidebar } from "@/lib/sidebar"
import { names } from "@/lib/vocabulary"
import {
  isTodosToposShellModal,
  rememberedHashForModal,
  resolveRememberedTodosTopos,
  resolveTodosSidebarFace,
  TODOS_TOPOS_LAST_KEY,
} from "@/lib/todos-topos-state"
import { useView } from "@/lib/view"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { initialDraft, submit, Composer, type ComposerHandle } from "@/components/Composer"
import { useThreadQueue } from "@/lib/useQueue"
import { Replies } from "@/components/Message"
import { viewerMarkdown } from "@/components/Prose"
import { InfoHost } from "@/components/InfoModal"
import { useTranscript, Transcript, NewMessagePill } from "@/components/Transcript"

export { draftKey, readDraft, Composer } from "@/components/Composer"
export { widthOf, Bubble, Replies, QueuedBubble } from "@/components/Message"
export { type LiveSender, Sender, CodeBlock, Prose, viewerMarkdown, CopyButton } from "@/components/Prose"
export { type Turn, toTurns, latentOn, QUIET, type Fold, foldLatent, foldLabel, LatentRun, AssistantTurn, ThirdTurn, MyTurn, EventLine, Typing, useTranscript, Pending, Transcript, NewMessagePill } from "@/components/Transcript"
export { InfoHost } from "@/components/InfoModal"


export { type Tool, type ToolCall, type ReplyTo, type Queued, type Message, type Part } from "@/lib/chat-types"
import type { Message, Queued } from "@/lib/chat-types"
import { Offline, ownBuild, requestReload, setStreamUp, StepLine, UpdatePill, useConnected, currentStep, type Step } from "@/components/ChatChrome"
export { Offline, StepLine, UpdatePill, useConnected, currentStep, type Step }
type Event =
  | { type: "reset"; build?: string; messages: Message[]; more?: boolean; busy?: boolean; text?: string; thinking?: string; todos?: Todo[]; queue?: Queued[] }
  | { type: "message"; message: Message }
  | { type: "live"; busy: boolean; text: string; thinking?: string }
  | { type: "todos"; todos: Todo[] }
  | { type: "queue"; queue: Queued[] }
  | { type: "config" }
  | { type: "sheet" }
  | { type: "reload"; build?: string }

function useLog() {
  const [messages, setMessages] = useState<Message[]>([])
  const [live, setLive] = useState<{ busy: boolean; text: string; thinking?: string }>({ busy: false, text: "" })
  const [todos, setTodos] = useState<Todo[]>([])
  const [queue, setQueue] = useState<Queued[]>([])
  const [connected, setConnectedState] = useState(false)
  const setConnected = useCallback((up: boolean) => (setStreamUp(up), setConnectedState(up)), [])
  // A new view gets only the latest turns; more says older messages are still on the server.
  const [more, setMore] = useState(false)
  const first = useRef<number>(undefined)
  first.current = messages[0]?.id
  // Fetches the turns before the earliest message the view has (all of them with all), and puts them in front.
  const earlier = useCallback(async (all = false) => {
    const before = first.current
    if (before === undefined) return
    const res = await fetch(`/api/messages?before=${before}${all ? "&turns=all" : ""}`)
    if (!res.ok) return
    const older: { messages: Message[]; more: boolean } = await res.json()
    // Unless a reset has replaced the transcript meanwhile.
    if (first.current !== before) return
    setMessages((m) => [...older.messages, ...m])
    setMore(older.more)
  }, [])
  useEffect(() => {
    let source: EventSource
    let retry: number | undefined
    // EventSource retries a dropped stream by itself, but gives up for good on an error response (a proxy's 502
    // while the Mac sleeps, say); then start over every few seconds until log answers again.
    const connect = () => {
      source = new EventSource(eventsUrl())
      source.onopen = () => {
        setConnected(true)
        window.dispatchEvent(new Event("log:sse-open"))
      }
      source.onerror = () => {
        setConnected(false)
        if (source.readyState === EventSource.CLOSED) retry = window.setTimeout(connect, 3000)
      }
      source.onmessage = onMessage
    }
    const onMessage = (e: MessageEvent) => {
      const event: Event = JSON.parse(e.data)
      // Artifacts' list and the open artifact's thread ride this stream (components/ArtifactCard).
      if (event.type.startsWith("artifact:")) return artifactEvent(event as unknown as Parameters<typeof artifactEvent>[0])
      if (event.type === "reload") {
        requestReload(event.build)
      } else if (event.type === "reset") {
        // Missed a rebuild while asleep: flag UpdatePill without dropping the fresh transcript state.
        const own = ownBuild()
        if (event.build && own && !own.endsWith(event.build)) requestReload(event.build)
        window.dispatchEvent(new Event("log:sse-open"))
        setMessages(event.messages)
        setMore(event.more ?? false)
        // A reset after the transcript shrinks carries only messages; keep the rest.
        if (event.busy !== undefined) setLive({ busy: event.busy, text: event.text ?? "", thinking: event.thinking })
        if (event.todos) setTodos(event.todos)
        if (event.queue) setQueue(event.queue)
      } else if (event.type === "message") {
        setMessages((m) => [...m, event.message])
        if (event.message.role === "assistant") setLive((l) => ({ ...l, text: "", thinking: "" }))
      } else if (event.type === "live") {
        setLive({ busy: event.busy, text: event.text, thinking: event.thinking })
      } else if (event.type === "todos") {
        setTodos(event.todos)
      } else if (event.type === "queue") {
        setQueue(event.queue)
      } else if (event.type === "config") {
        configChanged()
      } else if (event.type === "sheet") {
        window.dispatchEvent(new Event("log:sheet"))
      }
    }
    // A phone suspends a page in the background, and the stream it comes back with can still say it is open while
    // nothing arrives. Back after more than a few seconds away, start over; the new stream begins with a reset.
    let hiddenAt = 0
    const onVisibility = () => {
      if (document.hidden) hiddenAt = Date.now()
      else if (hiddenAt && Date.now() - hiddenAt > 5000) {
        clearTimeout(retry)
        source.close()
        connect()
      }
    }
    document.addEventListener("visibilitychange", onVisibility)
    connect()
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      clearTimeout(retry)
      source.close()
    }
  }, [])
  return { messages, more, earlier, live, connected, todos, queue }
}

// Fills the screen with the log and back. In the menu bar app the panel belongs to the app, so ask it through its
// `log` message handler; it reports changes (such as the panel closing) with a `log:expanded` event. A plain
// browser uses the Fullscreen API.
type Bridge = { postMessage: (m: unknown) => void }
const app = (window as { webkit?: { messageHandlers?: { log?: Bridge } } }).webkit?.messageHandlers?.log

export { useMobile }

// A phone on its side, with little height to spare.
const shortQuery = window.matchMedia("(max-height: 500px)")

function useShort() {
  return useSyncExternalStore(
    (onChange) => {
      shortQuery.addEventListener("change", onChange)
      return () => shortQuery.removeEventListener("change", onChange)
    },
    () => shortQuery.matches,
  )
}

// The keyboard. iOS Safari doesn't resize the page for it (100dvh stays full height, and it ignores the viewport's
// interactive-widget), so the app takes its height from the visual viewport, the part the keyboard leaves uncovered:
// --app-height, set on each resize and cleared once the keyboard is down. iOS also scrolls the page to show the caret;
// rather than fight that, the app moves down with it (--app-top), so it stays on screen with the composer at the bottom.
// A Drawer (components/Modal) sits on the same visible part: its bottom at --app-bottom, its height from --app-height.
function useKeyboard(on: boolean) {
  useEffect(() => {
    const vv = window.visualViewport
    if (!on || !vv) return
    const root = document.documentElement
    const fit = () => {
      const up = window.innerHeight - vv.height > 120
      root.style.setProperty("--app-height", up ? `${Math.round(vv.height)}px` : "")
      root.style.setProperty("--app-top", up ? `${Math.round(vv.offsetTop)}px` : "")
      root.style.setProperty("--app-bottom", up ? `${Math.max(0, Math.round(window.innerHeight - vv.offsetTop - vv.height))}px` : "")
    }
    fit()
    vv.addEventListener("resize", fit)
    vv.addEventListener("scroll", fit)
    return () => {
      vv.removeEventListener("resize", fit)
      vv.removeEventListener("scroll", fit)
      root.style.removeProperty("--app-height")
      root.style.removeProperty("--app-top")
      root.style.removeProperty("--app-bottom")
    }
  }, [on])
}

// In the menu bar app the same page shows either in the panel or in a window; log.swift sets window.logInWindow (and
// <html data-window>) and says when it changes with a `log:window` event. In the window the header is the title bar:
// it clears the traffic lights, drags the window, and has no expand or window button.
function useInWindow() {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener("log:window", onChange)
      return () => window.removeEventListener("log:window", onChange)
    },
    () => !!(window as { logInWindow?: boolean }).logInWindow,
  )
}

// A mouse down on the header's empty space moves the window; a double click zooms it (or what the system says).
const onTitleBar = (e: import("react").MouseEvent) => {
  if (!app || !(window as { logInWindow?: boolean }).logInWindow || e.button !== 0) return
  if ((e.target as globalThis.Element).closest("button, a, input, textarea, select, [role], [contenteditable]")) return
  app.postMessage({ type: e.type === "dblclick" ? "titleDoubleClick" : "drag" })
}

function WindowButton() {
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      onClick={() => app?.postMessage({ type: "window" })}
      title="Open in a window"
      aria-label="Open in a window"
      className="text-muted-foreground/60"
    >
      <AppWindowMac className="size-3.5" />
    </Button>
  )
}

function ExpandButton() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (app) {
      const onExpanded = (e: globalThis.Event) => setOn((e as CustomEvent<boolean>).detail)
      // Esc collapses, unless something else (an expanded live block, a menu) takes it.
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(":popover-open")) return
        app.postMessage({ type: "expand", on: false })
      }
      window.addEventListener("log:expanded", onExpanded)
      window.addEventListener("keydown", onKey)
      return () => {
        window.removeEventListener("log:expanded", onExpanded)
        window.removeEventListener("keydown", onKey)
      }
    }
    const onChange = () => setOn(!!document.fullscreenElement)
    document.addEventListener("fullscreenchange", onChange)
    return () => document.removeEventListener("fullscreenchange", onChange)
  }, [])
  if (!app && !document.fullscreenEnabled) return null
  const toggle = () => {
    if (app) app.postMessage({ type: "expand", on: !on })
    else if (on) document.exitFullscreen()
    else document.documentElement.requestFullscreen()
  }
  const Icon = on ? Minimize2 : Maximize2
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={toggle}
          aria-label={on ? "Restore" : "Fill the screen"}
          aria-pressed={on}
          className="text-muted-foreground/60"
        >
          <Icon className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{on ? "Restore (Esc)" : "Fill the screen"}</TooltipContent>
    </Tooltip>
  )
}

const retry = () => void fetch("/api/retry", { method: "POST" })
// The configurable sidebar and phone tab bar (lib/sidebar), defaulting to the four canonical surfaces.
// Todos (⟲ Topos) carries the number of gates waiting on the user and overdue items (/api/needs), or a ring of progress.
const modalShapeOf = (entry: { hash: string; modal: Modal } | undefined): ActiveModalShape | undefined => {
  if (!entry) return undefined
  const m = entry.modal
  return {
    kind: m.kind,
    hash: entry.hash,
    ...("tab" in m && m.tab ? { tab: m.tab } : {}),
    ...("focus" in m && m.focus ? { focus: m.focus } : {}),
    ...("roomId" in m && m.roomId ? { roomId: m.roomId } : {}),
    ...("id" in m && m.id !== undefined ? { id: m.id } : {}),
    ...("path" in m && m.path ? { path: m.path } : {}),
    ...("span" in m && m.span ? { span: m.span } : {}),
    ...("topic" in m && m.topic ? { topic: m.topic } : {}),
  }
}

function sidebarTargetModal(t: SidebarItem["target"], rememberedTodosTopos?: Modal): Modal | undefined {
  switch (t.kind) {
    case "files":
      return { kind: "artifacts" }
    case "todos":
      return rememberedTodosTopos ?? { kind: "todos" }
    case "topos":
      if (t.tab === "threads" || t.tab === "almanac") return { kind: "topos", tab: "organigram", focus: "threads" }
      return t.tab === "files"
        ? { kind: "artifacts" }
        : {
            kind: "topos",
            tab: t.tab === "timeline" ? "timeweave" : t.tab === "timetube" ? "timewire" : t.tab,
            focus: t.focus,
            roomId: t.roomId,
          }
    case "library":
      return { kind: "file", path: LIBRARY }
    case "system":
      return { kind: "system", tab: t.tab }
    case "plex":
      return { kind: "plex", cel: t.cel ? celOf(t.cel) : undefined }
    case "usage":
      return { kind: "cost", span: t.span }
    case "artifact":
      return { kind: "artifact", id: t.id }
    case "file":
      return { kind: "file", path: t.path }
    case "hash":
      return parseModalHash(t.hash)
    default:
      return undefined
  }
}

const legacySystemName = (item: SidebarItem): string | undefined => {
  switch (item.target.kind) {
    case "todos":
      return "Todos"
    case "library":
      return "Library"
    case "system":
      return !item.target.tab ? "System" : undefined
    case "plex":
      return !item.target.cel ? names.plex : undefined
    case "usage":
      return !item.target.span ? "Usage" : undefined
    default:
      return undefined
  }
}

function SidebarNavButton({
  item,
  todos,
  face,
  onNavigate,
}: {
  item: SidebarItem
  todos: Todo[]
  face?: TodosToposFace
  onNavigate: (item: SidebarItem) => void
}) {
  const isTodos = item.target.kind === "todos"
  // Overdue items (a due date passed) count with the gates, as /api/needs counts them.
  const waiting = isTodos ? badgeItemsOf(todos) : []
  const gates = waiting.length
  const done = todos.filter((t) => t.status === "done").length
  const working = isTodos && !gates && todos.length > 0 && done < todos.length
  const displayName = isTodos && item.label === "Todos" ? (face === "topos" ? "Topos" : "Todos") : item.label
  const iconName = isTodos && item.icon === "todos" && face === "topos" ? "topos" : item.icon
  const waitingSummary =
    waiting.length > 0
      ? waiting
          .slice(0, 3)
          .map((t) => t.id)
          .join(", ") + (waiting.length > 3 ? ` +${waiting.length - 3}` : "")
      : ""
  const label = gates
    ? `${displayName}: ${gates} waiting (${waitingSummary})`
    : working
      ? `${displayName}: ${done} of ${todos.length} done`
      : isTodos
        ? displayName
        : sidebarItemTitle(item)
  const sysName = legacySystemName(item)
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => onNavigate(item)}
      title={isTodos && item.label === "Todos" ? `${label} (Todos ⟲ Topos)` : label}
      aria-label={label}
      data-system={sysName}
      data-sidebar-item={item.id}
      className="relative shrink-0 rounded-full text-muted-foreground"
    >
      <SidebarIcon name={iconName} />
      {gates > 0 && (
        <span className="absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-amber-500 px-1 text-[10px] leading-none font-semibold text-white tabular-nums ring-2 ring-background">
          {gates}
        </span>
      )}
      {working && (
        <span className="absolute -top-0.5 -right-1 grid place-items-center rounded-full bg-background p-px">
          <Ring value={done / todos.length} />
        </span>
      )}
    </Button>
  )
}

function SidebarCustomizeButton({ onClick, compact, active }: { onClick: () => void; compact?: boolean; active?: boolean }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={onClick}
      title="Customize sidebar"
      aria-label="Customize sidebar"
      aria-pressed={active || undefined}
      data-sidebar-customize
      data-on={active || undefined}
      className={cn(
        "shrink-0 rounded-full text-muted-foreground/75 transition-colors hover:bg-muted hover:text-foreground data-on:bg-muted data-on:text-foreground",
        compact ? "size-8" : "size-8",
      )}
    >
      <PanelLeft className="size-3.5" />
    </Button>
  )
}

// The transcript's and composer's column: nearly the whole window, capped at --visual-max-chat-w (visual.geometry.maxChatW),
// with side margins compiled continuously from the content width (log-layout-ir chatPadX -> --log-chat-px).
export const column = "mx-auto w-full max-w-[var(--visual-max-chat-w,1600px)] px-[var(--log-chat-px,16px)]"

function Ring({ value }: { value: number }) {
  const c = 2 * Math.PI * 6
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 -rotate-90">
      <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" className="stroke-muted-foreground/25" />
      <circle
        cx="8" cy="8" r="6" fill="none" strokeWidth="2.5" strokeLinecap="round"
        className="stroke-brand transition-[stroke-dashoffset] duration-500"
        strokeDasharray={c} strokeDashoffset={c * (1 - value)}
      />
    </svg>
  )
}

// Undo sits in a toast outside the card: tapping it leaves the card open.
const keepForToast = (e: { target: EventTarget | null; detail?: { originalEvent?: globalThis.Event }; preventDefault: () => void }) => {
  if (((e.detail?.originalEvent?.target ?? e.target) as globalThis.Element | null)?.closest?.("[data-sonner-toaster]")) e.preventDefault()
}

// Like the contact at the top of an iMessage thread: the mark, its name beneath, presence on the avatar. Tapping it
// opens log's card, a view of its one config (components/settings): the few settings the user changes, then every other. The systems log drives,
// Usage and Memory among them, have their own icons in the top bar. A stock
// Popover in the panel, a stock Drawer (drag down to close) on a phone. Compact (a short phone screen, e.g. on its
// side), it is one small row: the avatar beside the name.
function Contact({ connected, compact, busy, step }: { connected: boolean; compact?: boolean; busy: boolean; step?: Step }) {
  const [open, setOpen] = useState(false)
  const mobile = useMobile()
  const short = useShort()

  const body = <CardBody connected={connected} busy={busy} step={step} short={short} />

  const trigger = (
    <button
      title="log"
      className={cn(
        "flex flex-col items-center gap-0.5 rounded-xl px-2 outline-none focus-visible:ring-2 focus-visible:ring-brand/40",
        compact && "min-h-11 flex-row gap-2",
      )}
    >
      <div className="relative">
        <img src="/log.svg" alt="" className={cn("size-10 rounded-full shadow-sm ring-1 ring-black/5 dark:ring-white/10", compact && "size-8")} />
        <span
          title={connected ? "connected" : "disconnected"}
          className={cn("absolute right-0 bottom-0 size-2.5 rounded-full ring-2 ring-background", connected ? "bg-green-500" : "bg-red-500")}
        />
      </div>
      <div className="flex items-center text-note font-medium tracking-tight lowercase">
        log
        <ChevronRight className={cn("size-3 text-muted-foreground/50 transition-transform duration-200", open && "rotate-90")} />
      </div>
    </button>
  )

  if (mobile)
    return (
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent data-card aria-describedby={undefined} onInteractOutside={keepForToast} className="group/card max-h-[85dvh] rounded-t-3xl dark:bg-card">
          <div className="overflow-y-auto overscroll-contain px-5 pt-3 pb-[max(env(safe-area-inset-bottom),1.25rem)]">
            <div className={cn("mb-5 flex flex-col items-center gap-1 group-has-data-settings-page/card:hidden", compact && "mb-3 flex-row justify-center gap-2.5")}>
              <img src="/log.svg" alt="" className={cn("size-16 rounded-full shadow-sm ring-1 ring-black/5 dark:ring-white/10", compact && "size-9")} />
              <DrawerTitle className="text-lg font-semibold tracking-tight lowercase">log</DrawerTitle>
            </div>
            {body}
          </div>
        </DrawerContent>
      </Drawer>
    )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent data-card aria-label="log" onInteractOutside={keepForToast} sideOffset={8} collisionPadding={8} className={cn("max-h-[70vh] w-72 lg:w-96 2xl:w-[28rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl p-4", short && "max-h-(--radix-popover-content-available-height) min-[560px]:w-xl")}>
        {body}
      </PopoverContent>
    </Popover>
  )
}

export default function App() {
  const { messages, more, earlier, live, connected, todos, queue } = useLog()
  const mobile = useMobile()
  const layoutVars = useLogLayoutCssVars()
  useKeyboard(mobile)
  const short = useShort()
  const compact = mobile && short
  // the system whose window is on top lights up in the rail (with pages, the page beside it)
  const stack = useModals()
  const topEntry = stack.at(-1)
  const top = topEntry?.modal
  const sidebar = useSidebar()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const activeNavId = useMemo(
    () => (sidebarOpen ? undefined : activeSidebarId(sidebar.visibleItems, modalShapeOf(topEntry))),
    [sidebar.visibleItems, topEntry, sidebarOpen],
  )
  const [savedTodosToposHash, setSavedTodosToposHash] = useView<string>(TODOS_TOPOS_LAST_KEY, "#todos")
  const rememberedTodosTopos = useMemo(() => resolveRememberedTodosTopos(savedTodosToposHash), [savedTodosToposHash])
  useEffect(() => {
    const remembered = rememberedHashForModal(top)
    if (remembered && remembered !== savedTodosToposHash) setSavedTodosToposHash(remembered)
  }, [top, savedTodosToposHash, setSavedTodosToposHash])

  const onSidebarNavigate = useCallback(
    (item: SidebarItem) => {
      const wasSidebarOpen = sidebarOpen
      if (wasSidebarOpen) setSidebarOpen(false)
      const t = item.target
      if (t.kind === "main") {
        closeAll()
        return
      }
      if (t.kind === "url") {
        window.open(t.url, "_blank", "noopener,noreferrer")
        return
      }
      const m = sidebarTargetModal(t, rememberedTodosTopos)
      if (!m) return
      // Re-tapping the already-open root surface toggles cleanly back to main chat.
      if (!wasSidebarOpen && (topEntry?.hash === hashOf(m) || (t.kind === "todos" && isTodosToposShellModal(top) && activeNavId === item.id))) {
        closeAll()
        return
      }
      openModal(m)
    },
    [sidebarOpen, topEntry?.hash, top, activeNavId, rememberedTodosTopos],
  )
  const todosFace: TodosToposFace = resolveTodosSidebarFace(top, savedTodosToposHash)
  const tabBar = mobile && !short
  const rail = !mobile
  const inWindow = useInWindow()
  const input = useRef<HTMLTextAreaElement>(null)
  const composerRef = useRef<ComposerHandle>(null)
  const t = useTranscript({ messages, live, queue, more, earlier })
  const rawOn = useRaw()
  const { main, content, turns } = t
  const [replying, setReplying] = useState<Message | undefined>(initialDraft.replyTo)
  const cancelReply = useCallback(() => setReplying(undefined), [])
  const { queueActions } = useThreadQueue({
    messages,
    setReplying,
    composer: composerRef,
  })
  // Focus in the same gesture, so a phone's keyboard comes up.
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

  useEffect(() => {
    document.documentElement.toggleAttribute("data-mobile", mobile)
  }, [mobile])

  useEffect(() => {
    const dark = window.matchMedia("(prefers-color-scheme: dark)")
    const apply = () => document.documentElement.classList.toggle("dark", dark.matches)
    apply()
    dark.addEventListener("change", apply)
    return () => dark.removeEventListener("change", apply)
  }, [])


  const closeInfo = useCallback(() => setInfo(undefined), [])
  const wear = useWear(useRootId(), todos)
  return (
    <>
    <Replies.Provider value={replies}>
      <Toaster position="top-center" />
      {/* The main chat wears what its thread puts on (components/Clothes); nothing on, today's look. */}
      <Dress
        wear={wear}
        className={cn(
          "group/app flex h-(--app-height,100dvh) translate-y-(--app-top,0) flex-col bg-background text-foreground",
          mobile && "pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]",
        )}
      >
        <header
          onMouseDown={onTitleBar}
          onDoubleClick={onTitleBar}
          className={cn(
            "relative z-10 flex shrink-0 flex-col items-center gap-0.5 border-b bg-background/80 px-4 pt-2.5 pb-2 backdrop-blur",
            mobile && "touch-pan-x touch-pan-y pt-[calc(env(safe-area-inset-top)+0.5rem)]",
            compact && "pt-[calc(env(safe-area-inset-top)+0.25rem)] pb-1",
          )}
        >
          {/* Programmable navigation surfaces: labeled rail down the left on desktop, persistent tab bar along the
              bottom on upright phones, and compact header controls on short landscape phones. */}
          {!tabBar && !rail && (
            <div className={cn("absolute top-[env(safe-area-inset-top)] bottom-0 left-2 flex items-center gap-0.5", inWindow && "bottom-auto left-20 h-10")}>
              {sidebar.visibleItems[0] && (
                <SidebarNavButton item={sidebar.visibleItems[0]} todos={todos} face={todosFace} onNavigate={onSidebarNavigate} />
              )}
              <SidebarCustomizeButton compact active={sidebarOpen} onClick={() => setSidebarOpen((v) => !v)} />
            </div>
          )}
          <Contact connected={connected} compact={compact} busy={live.busy} step={live.busy ? currentStep(messages) : undefined} />
          <Offline connected={connected} />
          <UpdatePill />
          <div className={cn("absolute top-[env(safe-area-inset-top)] right-2 bottom-0 flex items-center", inWindow && "bottom-auto h-10")}>
            {!tabBar && !rail && (
              <>
                {sidebar.visibleItems.slice(1, 4).map((item) => (
                  <SidebarNavButton key={item.id} item={item} todos={todos} face={todosFace} onNavigate={onSidebarNavigate} />
                ))}
              </>
            )}
            <QuickJump todos={todos} />
            {/* How log works and Something's wrong… (components/Dispatch); ⌘⇧E with no window open. */}
            <MainHelp onAbout={openAbout} />
            {!mobile && !inWindow && app && <WindowButton />}
            {!mobile && !inWindow && <ExpandButton />}
          </div>
        </header>
        <div className="flex min-h-0 flex-1" style={layoutVars as CSSProperties}>
        {rail && (
          <nav aria-label="Systems" data-sidebar-rail className="flex w-[var(--visual-rail-w,76px)] shrink-0 flex-col items-center border-r">
            <div className="flex w-full flex-1 flex-col items-center gap-3 overflow-y-auto pt-4 pb-3">
              {sidebar.visibleItems.map((item) => {
                const isFlipTodos = item.target.kind === "todos" && item.label === "Todos"
                return (
                  <div
                    key={item.id}
                    data-on={activeNavId === item.id || undefined}
                    className="flex w-full flex-col items-center px-1 text-center text-[11px] text-muted-foreground transition-colors data-on:font-medium data-on:text-foreground [&[data-on]_button]:bg-muted [&[data-on]_button]:text-foreground"
                  >
                    <SidebarNavButton item={item} todos={todos} face={todosFace} onNavigate={onSidebarNavigate} />
                    <span className="max-w-full truncate">
                      {isFlipTodos ? <ToFlipWord face={todosFace} /> : item.label}
                    </span>
                  </div>
                )
              })}
            </div>
            <div className="flex w-full shrink-0 justify-center border-t border-border/60 py-2.5">
              <SidebarCustomizeButton active={sidebarOpen} onClick={() => setSidebarOpen((v) => !v)} />
            </div>
          </nav>
        )}
        <div className="relative flex min-w-0 flex-1 flex-col">
        {/* the pages' place (Modal.tsx Page, ?preview=pages): beside the rail on desktop, above the mobile tab bar */}
        <div id="log-pages" className={cn("pointer-events-none absolute inset-0 z-40", tabBar && "[--page-safe-bottom:0px]")} />
        <RawBar before={<PlainToggle />} context="/api/context" />
        {rawOn && <RawLog base="/api/raw" />}
        {!rawOn && <Region where="top" className={column} />}
        <ChatArea>
        <main
          ref={main}
          onScroll={t.onScroll}
          className={cn("flex-1 overflow-y-auto [overflow-anchor:none]", mobile && "touch-pan-x touch-pan-y overscroll-contain", rawOn && "hidden")}
        >
          <div ref={content} className={cn(column, "flex flex-col gap-2 py-4", !wear.plain && wear.outfit?.garments.some((g) => g.where === "float") && "pb-14")}>
            {connected && !messages.length && !more && !live.busy && !queue.length && <FirstRun />}
            <Transcript t={t} live={live} queue={queue} retry={retry} queueActions={queueActions} />
          </div>
        </main>
        </ChatArea>
        <footer
          className={cn(
            column,
            "relative pb-4",
            mobile && "touch-pan-x touch-pan-y px-3 pt-2",
            mobile && !tabBar && "pb-[max(env(safe-area-inset-bottom),0.75rem)]",
            tabBar && "pb-2",
          )}
        >
          <NewMessagePill t={t} />
          {!rawOn && <Region where="bottom" />}
          {/* No docked status: the transcript's tail and log's card in the header already say what it is doing. */}
          <Composer
            input={input}
            composer={composerRef}
            busy={live.busy}
            replying={replying}
            onCancelReply={cancelReply}
            showStatus={false}
          />
        </footer>
        </div>
        </div>
        {tabBar && (
          <nav
            aria-label="Systems"
            data-sidebar-tabbar
            className="relative z-40 flex shrink-0 items-center gap-1 border-t border-border/60 bg-background/95 px-2 pt-1 pb-[max(env(safe-area-inset-bottom),0.25rem)] backdrop-blur touch-pan-x touch-pan-y group-has-[textarea:focus]/app:hidden"
          >
            <div className="flex min-w-0 flex-1 items-center overflow-x-auto">
              {sidebar.visibleItems.map((item) => {
                const isFlipTodos = item.target.kind === "todos" && item.label === "Todos"
                return (
                  <div
                    key={item.id}
                    data-on={activeNavId === item.id || undefined}
                    className="flex min-w-14 flex-1 flex-col items-center px-0.5 text-[10px] leading-tight text-muted-foreground transition-colors data-on:font-medium data-on:text-foreground [&[data-on]_button]:bg-muted [&[data-on]_button]:text-foreground"
                  >
                    <SidebarNavButton item={item} todos={todos} face={todosFace} onNavigate={onSidebarNavigate} />
                    <span className="max-w-16 truncate">
                      {isFlipTodos ? <ToFlipWord face={todosFace} /> : item.label}
                    </span>
                  </div>
                )
              })}
            </div>
            <div className="flex shrink-0 items-center border-l border-border/60 pl-1">
              <SidebarCustomizeButton compact active={sidebarOpen} onClick={() => setSidebarOpen((v) => !v)} />
            </div>
          </nav>
        )}
      </Dress>
      <InfoHost target={info} turns={turns} onClose={closeInfo} />
    </Replies.Provider>
    {/* Outside Replies: an artifact's thread has its own Reply and Info. */}
    <ModalStack md={viewerMarkdown} todos={todos} send={submit} jump={t.jump} connected={connected} busy={live.busy} step={live.busy ? currentStep(messages) : undefined} />
    {/* Mounted after ModalStack so on mobile its Page portal always sits above open surfaces while keeping the tab bar visible. */}
    <SidebarModal open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
    </>
  )
}
