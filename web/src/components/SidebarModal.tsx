// Compact GUI + AI modal to program Log's sidebar directly without talking to a thread.
// Saves declaratively via POST /api/config ("visual.sidebar") with instant live preview, Apply, Undo, and Reset.
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react"
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Command,
  Eye,
  EyeOff,
  GripVertical,
  Loader2,
  PanelLeft,
  Plus,
  RotateCcw,
  Undo2,
  X,
} from "lucide-react"
import { Modal } from "@/components/Modal"
import { SidebarIcon } from "@/components/SidebarIcon"
import { useArtifactCatalog } from "@/components/ArtifactCard"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { d, type Rect, type SpeculativeCandidate } from "@/lib/declarative-drag"
import { useDeclarativeDrag } from "@/lib/use-declarative-drag"
import {
  cloneSidebarItems,
  DEFAULT_SIDEBAR_ITEMS,
  describeSidebarTarget,
  isDefaultSidebar,
  makeUniqueSidebarId,
  MAX_SIDEBAR_ITEMS,
  MAX_SIDEBAR_LABEL,
  normalizeSidebarTarget,
  sameSidebarTarget,
  serializeSidebarConfig,
  SIDEBAR_ICON_NAMES,
  SIDEBAR_PRESETS,
  type SidebarIconName,
  type SidebarItem,
  type SidebarPreset,
  type SidebarTarget,
} from "@/lib/sidebar-config"
import { requestSidebarAi, rollbackSidebar, saveSidebar, useSidebar } from "@/lib/sidebar"
import { useMobile } from "@/lib/mobile"
import { cn } from "@/lib/utils"

type ProposalBanner = {
  summary: string
  source: "instant" | "ai"
  model?: string
  before: SidebarItem[]
}

const EXAMPLE_PROMPTS = [
  "Add Main chat and Files at the top",
  "Only Main chat, Files, Todos, System",
  "Reset defaults",
] as const

export function SidebarModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const mobile = useMobile()
  const live = useSidebar()
  const { list: artifacts, rooms } = useArtifactCatalog()

  const [draft, setDraft] = useState<SidebarItem[]>(() => cloneSidebarItems(live.items))
  const [aiPrompt, setAiPrompt] = useState("")
  const [aiBusy, setAiBusy] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)
  const [proposal, setProposal] = useState<ProposalBanner | null>(null)
  const [saving, setSaving] = useState(false)
  const [undoGen, setUndoGen] = useState<number | null>(null)

  const [addOpen, setAddOpen] = useState(false)
  const [addTab, setAddTab] = useState<"workspace" | "custom">("workspace")
  const [wsQuery, setWsQuery] = useState("")
  const [customLabel, setCustomLabel] = useState("")
  const [customTarget, setCustomTarget] = useState("")
  const [customError, setCustomError] = useState<string | null>(null)
  const aiInputRef = useRef<HTMLInputElement>(null)
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const reorderDrag = useDeclarativeDrag<SidebarItem[], { item: SidebarItem; originRect: Rect }>()

  // Sync draft when modal opens or live config updates externally (e.g. Undo toast or another device).
  useEffect(() => {
    if (!open) return
    setDraft(cloneSidebarItems(live.items))
    setAiError(null)
    setProposal(null)
    setCustomError(null)
  }, [open, live.generation, live.items])

  const displayDraft = reorderDrag.session ? reorderDrag.session.frame.previewState : draft
  const dirty = useMemo(
    () => serializeSidebarConfig(draft) !== serializeSidebarConfig(live.items),
    [draft, live.items],
  )
  const visibleDraft = useMemo(() => displayDraft.filter((i) => !i.hidden), [displayDraft])
  const draftIsDefault = useMemo(() => isDefaultSidebar(draft), [draft])

  // Declarative Dragging (D2): enumerate all N reordered SidebarItem[] states and let d.closest().withFloating()
  // rearrange siblings live while the dragged item tracks the pointer.
  const startRowDrag = (item: SidebarItem, idx: number, e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || draft.length < 2) return
    e.preventDefault()
    const candidates: SpeculativeCandidate<SidebarItem[]>[] = []
    let originRect: Rect | null = null
    for (let targetIdx = 0; targetIdx < draft.length; targetIdx++) {
      const el = rowRefs.current[draft[targetIdx].id]
      if (!el) continue
      const r = el.getBoundingClientRect()
      const rect: Rect = { x: r.left, y: r.top, width: r.width, height: r.height }
      if (targetIdx === idx) originRect = rect
      const next = cloneSidebarItems(draft)
      const [moved] = next.splice(idx, 1)
      next.splice(targetIdx, 0, moved)
      candidates.push({
        id: String(targetIdx),
        state: next,
        anchor: { x: rect.x + rect.width * 0.5, y: rect.y + rect.height * 0.5 },
        label: `Position ${targetIdx + 1}`,
      })
    }
    if (!originRect || candidates.length < 2) return
    const spec = d.closest(candidates, { stickyPx: 4, initialId: String(idx) }).withFloating()
    reorderDrag.startDrag({
      event: e,
      meta: { item, originRect },
      originAnchor: { x: originRect.x, y: originRect.y },
      spec,
      thresholdPx: 3,
      onCommit: (nextOrder) => setDraft(nextOrder),
    })
  }

  const workspaceHits = useMemo(() => {
    const q = wsQuery.trim().toLowerCase()
    const roomRows = rooms
      .filter((r) => r.home != null)
      .map((r) => ({ id: r.id, title: r.title || `Room ${r.id}`, kind: "room" as const }))
    const artRows = artifacts.map((a) => ({ id: a.id, title: a.title || `Artifact ${a.id}`, kind: "artifact" as const }))
    const all = [...roomRows, ...artRows]
    const filtered = q ? all.filter((x) => x.title.toLowerCase().includes(q) || String(x.id).includes(q)) : all
    return filtered.slice(0, 18)
  }, [rooms, artifacts, wsQuery])

  if (!open) return null

  const updateDraft = (fn: (prev: SidebarItem[]) => SidebarItem[]) => {
    setDraft((prev) => fn(cloneSidebarItems(prev)))
    setAiError(null)
  }

  const togglePreset = (preset: SidebarPreset) => {
    updateDraft((prev) => {
      const idx = prev.findIndex((i) => sameSidebarTarget(i.target, preset.target) || i.id === preset.id)
      if (idx >= 0) {
        if (prev[idx].hidden) {
          const next = [...prev]
          const copy = { ...next[idx] }
          delete copy.hidden
          next[idx] = copy
          return next
        }
        if (prev.filter((i) => !i.hidden).length <= 1) return prev
        return prev.filter((_, j) => j !== idx)
      }
      if (prev.length >= MAX_SIDEBAR_ITEMS) return prev
      const item: SidebarItem = {
        id: makeUniqueSidebarId(preset.id, prev),
        label: preset.label,
        icon: preset.icon,
        target: { ...preset.target },
      }
      // Put Main chat at the top by convention when quick-adding it.
      return preset.id === "main" ? [item, ...prev] : [...prev, item]
    })
  }

  const moveItem = (index: number, delta: -1 | 1) => {
    updateDraft((prev) => {
      const to = index + delta
      if (to < 0 || to >= prev.length) return prev
      const next = [...prev]
      const [item] = next.splice(index, 1)
      next.splice(to, 0, item)
      return next
    })
  }

  const renameItem = (id: string, label: string) => {
    setDraft((prev) =>
      prev.map((item) => (item.id === id ? { ...item, label: label.slice(0, MAX_SIDEBAR_LABEL) } : item)),
    )
  }

  const setItemIcon = (id: string, icon: SidebarIconName) => {
    setDraft((prev) => prev.map((item) => (item.id === id ? { ...item, icon } : item)))
  }

  const toggleHidden = (id: string) => {
    updateDraft((prev) => {
      const target = prev.find((i) => i.id === id)
      if (!target) return prev
      if (!target.hidden && prev.filter((i) => !i.hidden).length <= 1) return prev
      return prev.map((i) => {
        if (i.id !== id) return i
        if (i.hidden) {
          const copy = { ...i }
          delete copy.hidden
          return copy
        }
        return { ...i, hidden: true }
      })
    })
  }

  const removeItem = (id: string) => {
    updateDraft((prev) => {
      const target = prev.find((i) => i.id === id)
      if (!target) return prev
      if (!target.hidden && prev.filter((i) => !i.hidden).length <= 1) return prev
      return prev.filter((i) => i.id !== id)
    })
  }

  const pinWorkspace = (entry: { id: number; title: string; kind: "room" | "artifact" }) => {
    updateDraft((prev) => {
      const target: SidebarTarget = { kind: "artifact", id: entry.id }
      const existing = prev.findIndex((i) => sameSidebarTarget(i.target, target))
      if (existing >= 0) {
        const next = [...prev]
        const copy = { ...next[existing] }
        delete copy.hidden
        next[existing] = copy
        return next
      }
      if (prev.length >= MAX_SIDEBAR_ITEMS) return prev
      return [
        ...prev,
        {
          id: makeUniqueSidebarId(`${entry.kind}-${entry.id}`, prev),
          label: entry.title.slice(0, MAX_SIDEBAR_LABEL),
          icon: entry.kind === "room" ? "folder" : "doc",
          target,
        },
      ]
    })
  }

  const addCustomTarget = (e: FormEvent) => {
    e.preventDefault()
    setCustomError(null)
    const rawTarget = customTarget.trim()
    if (!rawTarget) {
      setCustomError("Enter a #hash, file path, or https:// URL.")
      return
    }
    let candidate: SidebarTarget
    let defaultIcon: SidebarIconName = "compass"
    let inferredLabel = rawTarget
    if (/^https?:\/\//i.test(rawTarget)) {
      candidate = { kind: "url", url: rawTarget }
      defaultIcon = "link"
      try {
        inferredLabel = new URL(rawTarget).hostname.replace(/^www\./, "")
      } catch {}
    } else if (rawTarget.startsWith("#")) {
      candidate = { kind: "hash", hash: rawTarget }
      defaultIcon = "compass"
      inferredLabel = rawTarget.slice(1).split("/")[0] || "Link"
    } else {
      candidate = { kind: "file", path: rawTarget }
      defaultIcon = "doc"
      inferredLabel = rawTarget.split("/").filter(Boolean).pop() || "File"
    }
    const norm = normalizeSidebarTarget(candidate)
    if (!norm.target) {
      setCustomError(norm.error ?? "Invalid target")
      return
    }
    const label = (customLabel.trim() || inferredLabel).slice(0, MAX_SIDEBAR_LABEL)
    if (draft.length >= MAX_SIDEBAR_ITEMS) {
      setCustomError(`Maximum ${MAX_SIDEBAR_ITEMS} sidebar buttons reached.`)
      return
    }
    updateDraft((prev) => [
      ...prev,
      {
        id: makeUniqueSidebarId(label, prev),
        label,
        icon: defaultIcon,
        target: norm.target!,
      },
    ])
    setCustomLabel("")
    setCustomTarget("")
  }

  const runAi = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || aiBusy) return
    setAiBusy(true)
    setAiError(null)
    const before = cloneSidebarItems(draft)
    const res = await requestSidebarAi(trimmed, before)
    setAiBusy(false)
    if (!res.ok) {
      setAiError(res.error)
      return
    }
    setDraft(res.items)
    setProposal({
      summary: res.summary,
      source: res.source,
      model: res.model,
      before,
    })
    setAiPrompt("")
  }

  const handleApply = async (itemsToSave: SidebarItem[] = draft, why?: string) => {
    if (saving) return
    const cleaned = itemsToSave.map((item) => ({
      ...item,
      label: item.label.trim() || "Button",
    }))
    if (!cleaned.some((i) => !i.hidden)) return
    setSaving(true)
    const res = await saveSidebar(cleaned, why ?? proposal?.summary ?? "sidebar customized")
    setSaving(false)
    if (res.ok) {
      if (res.prevGeneration && res.prevGeneration !== res.generation) {
        setUndoGen(res.prevGeneration)
      }
      setProposal(null)
    }
  }

  const handleReset = () => {
    const def = cloneSidebarItems(DEFAULT_SIDEBAR_ITEMS)
    setDraft(def)
    setProposal(null)
    setAiError(null)
  }

  const handleUndo = async () => {
    if (!undoGen) return
    const ok = await rollbackSidebar(undoGen)
    if (ok) {
      setUndoGen(null)
      setProposal(null)
    }
  }

  return (
    <Modal
      compact={!mobile}
      title="Sidebar"
      sub="Customize buttons directly or describe what you want."
      icon={<PanelLeft className="size-4" />}
      onClose={onClose}
      data-modal="sidebar-editor"
      className={cn(!mobile && "sm:max-w-xl")}
    >
      <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 pt-3.5 pb-4">
        {/* AI-powered natural-language bar */}
        <section className="flex flex-col gap-2">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void runAi(aiPrompt)
            }}
            className="flex items-center gap-1.5"
          >
            <div className="relative flex-1">
              <Command className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={aiInputRef}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Add Main chat and Files at the top…"
                aria-label="Program sidebar with AI"
                data-sidebar-ai-input
                className="h-9 pl-8 text-sm"
                disabled={aiBusy}
              />
            </div>
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={aiBusy || !aiPrompt.trim()}
              data-sidebar-ai-submit
              className="h-9 shrink-0 gap-1 px-3 text-xs font-medium"
            >
              {aiBusy ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowRight className="size-3.5" />}
              {aiBusy ? "Thinking" : "Preview"}
            </Button>
          </form>

          <div className="flex flex-wrap gap-1.5">
            {EXAMPLE_PROMPTS.map((example) => (
              <button
                key={example}
                type="button"
                disabled={aiBusy}
                onClick={() => void runAi(example)}
                className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground disabled:opacity-50"
              >
                {example}
              </button>
            ))}
          </div>

          {aiError && (
            <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
              {aiError}
            </p>
          )}

          {proposal && (
            <div
              data-sidebar-proposal
              className="sidebar-proposal-banner flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-foreground">Previewing</span>
                  <span className="rounded border border-border px-1.5 py-px font-mono text-[10px] uppercase text-foreground/80">
                    {proposal.source === "ai" ? "AI" : "Instant"}
                  </span>
                </div>
                <p className="mt-0.5 text-foreground/90">{proposal.summary}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setDraft(proposal.before)
                    setProposal(null)
                  }}
                >
                  Discard
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="sidebar-accent-btn h-7 px-2.5 text-xs font-semibold"
                  disabled={saving}
                  onClick={() => void handleApply(draft, proposal.summary)}
                >
                  Apply now
                </Button>
              </div>
            </div>
          )}
        </section>

        {/* Live miniature preview of visible sidebar buttons */}
        <section className="rounded-lg border border-border bg-muted/25 px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Live preview</span>
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {visibleDraft.length} visible
            </span>
          </div>
          <div className="flex items-center gap-2 overflow-x-auto pb-0.5" data-sidebar-preview>
            {visibleDraft.map((item) => (
              <div
                key={item.id}
                className="flex min-w-14 shrink-0 flex-col items-center gap-1 rounded-md border border-border/70 bg-background px-2 py-1.5 text-foreground"
              >
                <SidebarIcon name={item.icon} className="size-4" />
                <span className="max-w-18 truncate text-[10px] font-medium leading-tight">{item.label || "Button"}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Quick-add built-in surfaces (Main chat & Files first) */}
        <section className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-foreground">Quick-add surfaces</h3>
            <span className="text-[11px] text-muted-foreground">Click to toggle</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {SIDEBAR_PRESETS.map((preset) => {
              const existing = draft.find((i) => sameSidebarTarget(i.target, preset.target) || i.id === preset.id)
              const active = !!existing && !existing.hidden
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.hint}
                  data-sidebar-preset={preset.id}
                  data-active={active || undefined}
                  onClick={() => togglePreset(preset)}
                  className={cn(
                    "sidebar-accent-chip inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                    !active && "border-border bg-background text-muted-foreground hover:border-foreground/40 hover:text-foreground",
                  )}
                >
                  <SidebarIcon name={preset.icon} className="size-3.5 shrink-0" />
                  <span>{preset.label}</span>
                  {active ? <Check className="sidebar-accent-check size-3" /> : <Plus className="size-3 opacity-60" />}
                </button>
              )
            })}
          </div>
        </section>

        {/* Direct GUI editor for current buttons */}
        <section className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-foreground">Buttons ({draft.length}/{MAX_SIDEBAR_ITEMS})</h3>
            <button
              type="button"
              onClick={() => setAddOpen((v) => !v)}
              data-sidebar-add-custom-toggle
              className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline-offset-4 hover:underline"
            >
              <Plus className="size-3.5" />
              {addOpen ? "Hide custom add" : "Pin room, artifact, or link"}
            </button>
          </div>

          {addOpen && (
            <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-2.5">
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant={addTab === "workspace" ? "secondary" : "ghost"}
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setAddTab("workspace")}
                >
                  Rooms &amp; Artifacts
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={addTab === "custom" ? "secondary" : "ghost"}
                  className="h-7 px-2.5 text-xs"
                  onClick={() => setAddTab("custom")}
                >
                  Hash, Path, or URL
                </Button>
              </div>

              {addTab === "workspace" ? (
                <div className="flex flex-col gap-1.5">
                  <Input
                    value={wsQuery}
                    onChange={(e) => setWsQuery(e.target.value)}
                    placeholder="Filter rooms or artifacts by name or ID…"
                    className="h-8 text-xs"
                  />
                  <div className="max-h-36 overflow-y-auto divide-y divide-border/60 rounded-md border border-border bg-background">
                    {workspaceHits.length === 0 ? (
                      <p className="px-2.5 py-2 text-xs text-muted-foreground">No matching rooms or artifacts.</p>
                    ) : (
                      workspaceHits.map((entry) => {
                        const pinned = draft.some(
                          (i) => i.target.kind === "artifact" && i.target.id === entry.id && !i.hidden,
                        )
                        return (
                          <button
                            key={`${entry.kind}-${entry.id}`}
                            type="button"
                            onClick={() => pinWorkspace(entry)}
                            className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-muted"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <SidebarIcon name={entry.kind === "room" ? "folder" : "doc"} className="size-3.5 shrink-0 text-muted-foreground" />
                              <span className="truncate font-medium text-foreground">{entry.title}</span>
                              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">#{entry.id}</span>
                            </span>
                            <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
                              {pinned ? "Pinned" : "Pin"}
                            </span>
                          </button>
                        )
                      })
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={addCustomTarget} className="flex flex-col gap-1.5">
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    <Input
                      value={customLabel}
                      onChange={(e) => setCustomLabel(e.target.value)}
                      placeholder="Label (e.g. Secrets)"
                      maxLength={MAX_SIDEBAR_LABEL}
                      className="h-8 text-xs"
                    />
                    <Input
                      value={customTarget}
                      onChange={(e) => setCustomTarget(e.target.value)}
                      placeholder="#secrets, ~/Artifacts/..., or https://..."
                      className="h-8 text-xs font-mono"
                    />
                  </div>
                  {customError && <p className="text-xs text-destructive">{customError}</p>}
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" variant="secondary" className="h-7 px-3 text-xs">
                      Add button
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}

          <div className="flex flex-col divide-y divide-border/70 rounded-lg border border-border bg-background" data-sidebar-items>
            {displayDraft.map((item, idx) => {
              const lastVisible = !item.hidden && visibleDraft.length <= 1
              const isDraggedRow = reorderDrag.session?.meta.item.id === item.id
              return (
                <div
                  key={item.id}
                  ref={(el) => {
                    rowRefs.current[item.id] = el
                  }}
                  data-sidebar-row={item.id}
                  className={cn(
                    "flex items-center gap-1.5 px-2 py-1.5 transition-colors",
                    item.hidden && "bg-muted/30 opacity-65",
                    isDraggedRow && "bg-brand/10 opacity-45",
                  )}
                >
                  <button
                    type="button"
                    data-sidebar-drag-handle={item.id}
                    onPointerDown={(e) => startRowDrag(item, idx, e)}
                    title="Drag to reorder"
                    aria-label={`Drag ${item.label} to reorder`}
                    className="inline-flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground active:cursor-grabbing"
                  >
                    <GripVertical className="size-3.5" />
                  </button>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0 rounded-md border border-border/70"
                        title="Change icon"
                        aria-label={`Change icon for ${item.label}`}
                      >
                        <SidebarIcon name={item.icon} className="size-3.5" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-52 p-2">
                      <div className="grid grid-cols-5 gap-1">
                        {SIDEBAR_ICON_NAMES.map((iconName) => (
                          <button
                            key={iconName}
                            type="button"
                            onClick={() => setItemIcon(item.id, iconName)}
                            title={iconName}
                            className={cn(
                              "sidebar-accent-chip flex size-8 items-center justify-center rounded-md border transition-colors",
                              item.icon !== iconName && "border-transparent hover:bg-muted text-muted-foreground hover:text-foreground",
                            )}
                            data-active={item.icon === iconName || undefined}
                          >
                            <SidebarIcon name={iconName} className="size-4" />
                          </button>
                        ))}
                      </div>
                    </PopoverContent>
                  </Popover>

                  <div className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-2">
                    <Input
                      value={item.label}
                      onChange={(e) => renameItem(item.id, e.target.value)}
                      maxLength={MAX_SIDEBAR_LABEL}
                      aria-label={`Rename ${item.label}`}
                      className="h-7 min-w-0 flex-1 border-transparent bg-transparent px-1.5 text-xs font-medium shadow-none focus-visible:border-border focus-visible:bg-background"
                    />
                    <span className="truncate px-1.5 font-mono text-[10px] text-muted-foreground sm:max-w-36 sm:px-0">
                      {describeSidebarTarget(item.target)}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      disabled={idx === 0}
                      onClick={() => moveItem(idx, -1)}
                      title="Move up"
                      aria-label={`Move ${item.label} up`}
                    >
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      disabled={idx === draft.length - 1}
                      onClick={() => moveItem(idx, 1)}
                      title="Move down"
                      aria-label={`Move ${item.label} down`}
                    >
                      <ArrowDown className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      disabled={lastVisible}
                      onClick={() => toggleHidden(item.id)}
                      title={item.hidden ? "Show button" : "Hide button"}
                      aria-label={item.hidden ? `Show ${item.label}` : `Hide ${item.label}`}
                    >
                      {item.hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 text-muted-foreground hover:text-destructive"
                      disabled={lastVisible}
                      onClick={() => removeItem(item.id)}
                      title="Remove button"
                      aria-label={`Remove ${item.label}`}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        {/* Footer actions: Reset, Undo, Apply */}
      </div>
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-background/95 px-4 py-2.5 backdrop-blur">
          <div className="flex items-center gap-1.5">
            {!draftIsDefault && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                data-sidebar-reset
                onClick={handleReset}
              >
                <RotateCcw className="size-3.5" />
                Reset defaults
              </Button>
            )}
            {undoGen && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                data-sidebar-undo
                onClick={() => void handleUndo()}
              >
                <Undo2 className="size-3.5" />
                Undo last save
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {dirty && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 px-2.5 text-xs"
                onClick={() => {
                  setDraft(cloneSidebarItems(live.items))
                  setProposal(null)
                }}
              >
                Revert
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              disabled={!dirty || saving}
              data-sidebar-apply
              onClick={() => void handleApply()}
              className="sidebar-accent-btn h-8 px-4 text-xs font-semibold disabled:opacity-40"
            >
              {saving ? "Saving…" : "Apply"}
            </Button>
          </div>
        </footer>
      </div>
      {reorderDrag.session && reorderDrag.session.frame.floatingOffset && (
        <div
          data-sidebar-floating-row={reorderDrag.session.meta.item.id}
          style={{
            position: "fixed",
            left: reorderDrag.session.meta.originRect.x,
            top: reorderDrag.session.meta.originRect.y,
            width: reorderDrag.session.meta.originRect.width,
            transform: `translate3d(0px, ${reorderDrag.session.frame.floatingOffset.y.toFixed(1)}px, 0) scale(1.01)`,
            zIndex: 70,
            pointerEvents: "none",
          }}
          className="flex items-center gap-2 rounded-md border border-brand/70 bg-background/95 px-2.5 py-1.5 text-xs font-medium shadow-lg backdrop-blur-xs"
        >
          <GripVertical className="size-3.5 text-brand" />
          <SidebarIcon name={reorderDrag.session.meta.item.icon} className="size-3.5 shrink-0" />
          <span className="truncate text-foreground">{reorderDrag.session.meta.item.label}</span>
          <span className="ml-auto font-mono text-[10px] text-muted-foreground">
            {reorderDrag.session.frame.activeLabel}
          </span>
        </div>
      )}
    </Modal>
  )
}
