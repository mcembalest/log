// The parts Artifacts, Memory and Library each build their own page from: the organ's title and icon, one search box over
// that organ whose hits show their path, and its groups as Collapsible headers of the same rows. Each organ keeps its
// own pieces inside (rooms and tiles, In mind and Pin, the Annotated tab).
import { names } from "@/lib/vocabulary"
import { type ReactNode } from "react"
import { ArrowUpDown, Brain, ChevronLeft, ChevronRight, FolderOpen, Search } from "lucide-react"
import { Modal } from "@/components/Modal"
import { SystemIcon } from "@/components/systems"
import { iconToneBg, type IconTone } from "@/components/FileIcon"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Item } from "@/components/ui/item"
import { adopt, useView } from "@/lib/view"
import { useFold } from "@/lib/fold"
import { LIBRARY, type Modal as ModalKind } from "@/lib/modals"
import type { Topic } from "@/lib/teach"
import { cn } from "@/lib/utils"
import { Split } from "@/components/nav/Thread"

export type Organ = "artifacts" | "memory" | "library"
const ORGANS: { organ: Organ; title: string; icon: ReactNode; modal: ModalKind }[] = [
  { organ: "artifacts", title: names.files, icon: <FolderOpen className="size-4" />, modal: { kind: "artifacts" } },
  { organ: "memory", title: "Memory", icon: <Brain className="size-4" />, modal: { kind: "system", tab: "memory" } },
  { organ: "library", title: names.library, icon: <SystemIcon name="Library" />, modal: { kind: "file", path: LIBRARY } },
]

export function NavShell({
  organ,
  sub,
  lesson,
  q,
  setQ,
  placeholder,
  back,
  title,
  sorts,
  sort,
  setSort,
  beside,
  tools,
  chips,
  flush,
  embedded,
  children,
  onClose,
}: {
  organ: Organ
  sub?: ReactNode
  lesson?: Topic
  q: string
  setQ: (q: string) => void
  placeholder: string
  back?: () => void
  title?: string // a view inside the organ (Memory's summary), with back
  sorts?: Record<string, string> // the Sort menu beside the search: value → label (useSort)
  sort?: string
  setSort?: (s: string) => void
  beside?: ReactNode // a thread left of the list (the Library's shelf), as an artifact's view
  tools?: ReactNode // the organ's own controls beside Sort (the Library's Filter)
  chips?: ReactNode // a row under the search (the Library's chosen filters)
  flush?: boolean // fills the modal body edge-to-edge without outer scrolling (Finder columns)
  embedded?: boolean // renders inside a parent shell (Todos or System) without a nested Modal
  children: ReactNode
  onClose: () => void
}) {
  const me = ORGANS.find((o) => o.organ === organ)!
  const under = !back && (
    <div className="flex flex-col gap-1.5 px-1 pb-1">
      <div className="flex max-w-4xl flex-wrap items-center gap-1.5">
        <div className="relative min-w-44 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} className="pl-8 text-base md:text-sm" data-nav-search />
        </div>
        {sorts && sort && setSort && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="h-9 shrink-0 gap-1 px-2 text-xs font-normal text-muted-foreground" data-nav-sort>
                <ArrowUpDown className="size-3.5" />
                {sorts[sort]}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuRadioGroup value={sort} onValueChange={setSort}>
                {Object.entries(sorts).map(([v, label]) => (
                  <DropdownMenuRadioItem key={v} value={v} data-nav-sort-item={v}>
                    {label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {tools}
      </div>
      {chips && <div className="-mx-1 flex flex-wrap items-center gap-1">{chips}</div>}
    </div>
  )
  const content = beside ? (
    <Split thread={beside} label={me.title}>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
    </Split>
  ) : (
    // Its width is the container the organ lays out by: one column in a drawer, rooms and groups side by side on a page.
    <div className={cn("@container/nav", flush && "flex min-h-0 flex-1 flex-col overflow-hidden")}>{children}</div>
  )
  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-nav={organ}>
        {back ? (
          <div className="flex shrink-0 items-center gap-1.5 border-b px-2 py-1.5">
            <Button variant="ghost" size="sm" onClick={back} className="h-8 gap-1 px-2 text-xs text-muted-foreground">
              <ChevronLeft className="size-4" />
              Back
            </Button>
            {title && <span className="truncate text-sm font-medium">{title}</span>}
          </div>
        ) : (
          <div className="shrink-0 border-b px-2 py-1.5">
            {under}
          </div>
        )}
        <div className={cn("flex min-h-0 flex-1 flex-col", flush ? "overflow-hidden" : "overflow-y-auto overscroll-contain")}>
          {content}
        </div>
      </div>
    )
  }
  return (
    <Modal wide={!!beside} fill title={title ?? me.title} icon={back ? undefined : me.icon} sub={sub} lesson={lesson} back={back} under={under} onClose={onClose} data-modal={organ} data-nav={organ}>
      {content}
    </Modal>
  )
}

// A group: › its title, its count (and anything the organ puts at the right), its rows. Folded or open is kept per id
// (lib/fold), as the Artifacts list's rooms are.
export function NavGroup({ id, title, count, right, open: byDefault = true, children }: { id: string; title: ReactNode; count?: number; right?: ReactNode; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useFold(`nav:${id}`, byDefault)
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <section className="flex flex-col" data-nav-group={id} data-open={open || undefined}>
        <div className="flex min-w-0 items-center gap-0.5">
          <Item asChild className="w-auto min-w-0 flex-1 flex-nowrap gap-1 rounded-lg border-0 px-0 py-1 pr-1.5 transition-none hover:bg-muted">
          <CollapsibleTrigger
            aria-label={open ? `Fold ${typeof title === "string" ? title : id}` : `Unfold ${typeof title === "string" ? title : id}`}
            data-use="Fold group"
            className="text-left"
          >
            <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
              <ChevronRight className={cn("size-4 transition-transform", open && "rotate-90")} />
            </span>
            <span className="truncate text-sm font-medium">{title}</span>
            {count !== undefined && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{count}</span>}
          </CollapsibleTrigger>
          </Item>
          {right && <span className="shrink-0 pr-2 text-xs text-muted-foreground tabular-nums">{right}</span>}
        </div>
        <CollapsibleContent className="flex flex-col pb-2 pl-1">{children}</CollapsibleContent>
      </section>
    </Collapsible>
  )
}

// A row, the same in every organ: icon, title, one quiet meta line. `alert` is the only thing beside the text (the !
// pill, UI.md §Rules 7); `action` sits outside the row (Memory's Pin). The row itself is the button, so the preview
// wraps it.
export function NavRow({
  icon,
  tone = "slate",
  tag,
  title,
  meta,
  alert,
  faint,
  serif,
  onOpen,
  wrap,
  action,
  live,
  ...data
}: {
  icon: ReactNode
  tone?: IconTone
  tag?: ReactNode
  title: ReactNode
  meta?: ReactNode
  alert?: ReactNode
  faint?: boolean
  serif?: boolean
  onOpen: () => void
  wrap?: (row: React.ReactElement) => React.ReactElement
  action?: ReactNode
  live?: boolean
} & Record<`data-${string}`, unknown>) {
  const iconWrap = cn(
    "flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors duration-100 [&_svg]:size-4.5 group-hover/row:ring-1 group-hover/row:ring-border/80",
    iconToneBg(tone),
  )
  const row = live ? (
    <Item asChild className={cn("group/row relative w-auto min-w-0 flex-1 flex-nowrap gap-3 rounded-lg border-0 px-2 py-1.5 transition-colors duration-100 hover:bg-muted/80", faint && "opacity-60")}>
    <div {...data}>
      <span className={iconWrap}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <button onClick={onOpen} className={cn("cursor-pointer truncate text-left text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/50", serif && "font-serif")}>
            {title}
          </button>
          {tag}
          {alert}
        </span>
        {meta && <span className="block truncate text-xs text-muted-foreground">{meta}</span>}
      </span>
      <ChevronRight className="pointer-events-none size-4 shrink-0 text-muted-foreground/70 opacity-0 transition-all duration-100 group-hover/row:translate-x-0.5 group-hover/row:opacity-100" />
    </div>
    </Item>
  ) : (
    <Item asChild className={cn("group/row w-auto min-w-0 flex-1 flex-nowrap gap-3 rounded-lg border-0 px-2 py-1.5 transition-colors duration-100 hover:bg-muted/80 active:bg-muted", faint && "opacity-60")}>
    <button onClick={onOpen} className="cursor-pointer text-left" {...data}>
      <span className={iconWrap}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={cn("truncate text-sm font-medium", serif && "font-serif")}>{title}</span>
          {tag}
          {alert}
        </span>
        {meta && <span className="block truncate text-xs text-muted-foreground">{meta}</span>}
      </span>
      <ChevronRight className="pointer-events-none size-4 shrink-0 text-muted-foreground/70 opacity-0 transition-all duration-100 group-hover/row:translate-x-0.5 group-hover/row:opacity-100" />
    </button>
    </Item>
  )
  return (
    <div className="flex min-w-0 items-center gap-1" data-nav-row>
      {wrap ? wrap(row) : row}
      {action}
    </div>
  )
}

// Search: every word somewhere in the haystack.
export const matches = (q: string, hay: string) => {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const h = hay.toLowerCase()
  return words.every((w) => h.includes(w))
}

export const NoHits = ({ q }: { q: string }) => <div className="px-2 py-8 text-center text-note text-muted-foreground">Nothing matches “{q}”.</div>

// One sort per organ, remembered as view state (lib/view.ts, key nav.sort.<organ>); Recent is the default.
for (const organ of ["artifacts", "memory", "library"] satisfies Organ[]) adopt(`nav.sort.${organ}`, `nav.sort.${organ}`, (s) => s)
export function useSort<S extends string>(organ: Organ, sorts: Record<S, string>, byDefault: S) {
  const [v, set] = useView<string>(`nav.sort.${organ}`, byDefault)
  const sort = v in sorts ? (v as S) : byDefault
  return [sort, set as (s: string) => void] as const
}
