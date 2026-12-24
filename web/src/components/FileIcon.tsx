// Shared semantic icons and subtle format badges across Log's filesystem and organ views
// (Artifacts columns/grid/cards, Ref library, FileViewer directories, Memory topics, QuickJump).
import type { ReactNode } from "react"
import {
  AppWindow,
  Archive,
  BookMarked,
  BookOpenText,
  Boxes,
  CalendarClock,
  Compass,
  Cpu,
  Database,
  File,
  FileArchive,
  FileCode2,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  Globe,
  History,
  Lock,
  PenLine,
  Pin,
  Scale,
  ScrollText,
  Server,
  Shapes,
  Target,
  Terminal,
  User,
} from "lucide-react"
import type { ArtifactType } from "@/components/ArtifactCard"
import { cn } from "@/lib/utils"

export type IconTone = "brand" | "sky" | "blue" | "indigo" | "violet" | "rose" | "orange" | "amber" | "emerald" | "teal" | "slate"

const TONE_FG: Record<IconTone, string> = {
  brand: "text-brand-text",
  sky: "text-sky-600 dark:text-sky-400",
  blue: "text-blue-600 dark:text-blue-400",
  indigo: "text-indigo-600 dark:text-indigo-400",
  violet: "text-violet-600 dark:text-violet-400",
  rose: "text-rose-600 dark:text-rose-400",
  orange: "text-orange-600 dark:text-orange-400",
  amber: "text-amber-600 dark:text-amber-400",
  emerald: "text-emerald-600 dark:text-emerald-400",
  teal: "text-teal-600 dark:text-teal-400",
  slate: "text-muted-foreground",
}

const TONE_BG: Record<IconTone, string> = {
  brand: "bg-brand/12 text-brand-text",
  sky: "bg-sky-500/12 text-sky-600 dark:bg-sky-400/12 dark:text-sky-400",
  blue: "bg-blue-500/12 text-blue-600 dark:bg-blue-400/12 dark:text-blue-400",
  indigo: "bg-indigo-500/12 text-indigo-600 dark:bg-indigo-400/12 dark:text-indigo-400",
  violet: "bg-violet-500/12 text-violet-600 dark:bg-violet-400/12 dark:text-violet-400",
  rose: "bg-rose-500/12 text-rose-600 dark:bg-rose-400/12 dark:text-rose-400",
  orange: "bg-orange-500/12 text-orange-600 dark:bg-orange-400/12 dark:text-orange-400",
  amber: "bg-amber-500/12 text-amber-600 dark:bg-amber-400/12 dark:text-amber-400",
  emerald: "bg-emerald-500/12 text-emerald-600 dark:bg-emerald-400/12 dark:text-emerald-400",
  teal: "bg-teal-500/12 text-teal-600 dark:bg-teal-400/12 dark:text-teal-400",
  slate: "bg-muted text-muted-foreground",
}

const TONE_BADGE: Record<IconTone, string> = {
  brand: "bg-brand/14 text-brand-text",
  sky: "bg-sky-500/14 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300",
  blue: "bg-blue-500/14 text-blue-700 dark:bg-blue-400/15 dark:text-blue-300",
  indigo: "bg-indigo-500/14 text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300",
  violet: "bg-violet-500/14 text-violet-700 dark:bg-violet-400/15 dark:text-violet-300",
  rose: "bg-rose-500/14 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300",
  orange: "bg-orange-500/14 text-orange-700 dark:bg-orange-400/15 dark:text-orange-300",
  amber: "bg-amber-500/14 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300",
  emerald: "bg-emerald-500/14 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
  teal: "bg-teal-500/14 text-teal-700 dark:bg-teal-400/15 dark:text-teal-300",
  slate: "bg-muted text-muted-foreground",
}

export function iconToneFg(tone: IconTone, active?: boolean) {
  return active ? "text-white/95" : TONE_FG[tone]
}

export function iconToneBg(tone: IconTone) {
  return TONE_BG[tone]
}

export function FormatTag({ label, tone = "slate", className }: { label: string; tone?: IconTone; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded px-1 py-px font-mono text-[9.5px] font-semibold tracking-wider uppercase leading-none",
        TONE_BADGE[tone],
        className,
      )}
    >
      {label}
    </span>
  )
}

export function IconBox({
  tone = "slate",
  size = "md",
  file,
  className,
  children,
}: {
  tone?: IconTone
  size?: "sm" | "md" | "lg"
  file?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center transition-colors duration-100",
        size === "sm" && "size-8 rounded-lg [&_svg]:size-4",
        size === "md" && "size-9 rounded-lg [&_svg]:size-4.5",
        size === "lg" && "size-12 rounded-xl [&_svg]:size-5.5",
        file ? "overflow-hidden rounded-lg border border-border/80 bg-card shadow-2xs" : TONE_BG[tone],
        file && TONE_FG[tone],
        className,
      )}
    >
      {children}
      {file && <span className="pointer-events-none absolute -top-px -right-px size-2.5 rounded-bl-[3px] border-b border-l border-border/80 bg-muted" />}
    </span>
  )
}

// ---- Rooms / Folders ----
export function RoomIcon({
  open,
  archive,
  active,
  className,
}: {
  open?: boolean
  archive?: boolean
  active?: boolean
  className?: string
}) {
  if (archive) {
    return <Archive className={cn("size-4 shrink-0", active ? "text-white/90" : "text-muted-foreground", className)} />
  }
  const Icon = open ? FolderOpen : Folder
  return (
    <Icon
      fill="currentColor"
      fillOpacity={active ? 0.28 : 0.18}
      className={cn("size-4 shrink-0", active ? "text-white/95" : "text-sky-600 dark:text-sky-400", className)}
    />
  )
}

// ---- Artifacts ----
export const ARTIFACT_META: Record<ArtifactType, { label: string; tag: string; tone: IconTone; Icon: typeof FileText }> = {
  react: { label: "React", tag: "JSX", tone: "sky", Icon: AppWindow },
  html: { label: "HTML", tag: "HTML", tone: "orange", Icon: Globe },
  svg: { label: "SVG", tag: "SVG", tone: "violet", Icon: Shapes },
  markdown: { label: "Markdown", tag: "MD", tone: "emerald", Icon: FileText },
  code: { label: "Code", tag: "CODE", tone: "amber", Icon: FileCode2 },
}

export function ArtifactIcon({
  type,
  active,
  className,
}: {
  type: ArtifactType
  active?: boolean
  className?: string
}) {
  const { Icon, tone } = ARTIFACT_META[type] ?? ARTIFACT_META.markdown
  return <Icon className={cn("size-4 shrink-0", iconToneFg(tone, active), className)} />
}

// ---- Real Disk Files (FileViewer, Ref, QuickJump) ----
export type DiskSpec = { Icon: typeof File; tone: IconTone; tag?: string; filled?: boolean }

export function diskSpec(name: string, opts?: { dir?: boolean; denied?: boolean; open?: boolean }): DiskSpec {
  if (opts?.denied) return { Icon: Lock, tone: "slate" }
  if (opts?.dir) {
    if (name === ".git") return { Icon: FolderGit2, tone: "orange", filled: true }
    if (name === "Archive") return { Icon: Archive, tone: "slate" }
    return { Icon: opts.open ? FolderOpen : Folder, tone: name.startsWith(".") || name === "node_modules" ? "slate" : "sky", filled: true }
  }
  const base = name.startsWith(".") ? name.slice(1) : name
  const ext = /\.([^./]+)$/.exec(base)?.[1].toLowerCase() ?? ""
  if (ext === "pdf") return { Icon: BookOpenText, tone: "rose", tag: "PDF" }
  if (ext === "md" || ext === "mdx") return { Icon: FileText, tone: "sky", tag: "MD" }
  if (ext === "html" || ext === "htm") return { Icon: Globe, tone: "orange", tag: "HTML" }
  if (ext === "ts" || ext === "tsx" || ext === "mts") return { Icon: FileCode2, tone: "blue", tag: ext.toUpperCase() }
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") return { Icon: FileCode2, tone: "amber", tag: ext.toUpperCase() }
  if (ext === "py") return { Icon: FileCode2, tone: "emerald", tag: "PY" }
  if (["sh", "bash", "zsh", "fish"].includes(ext)) return { Icon: FileTerminal, tone: "teal", tag: "SH" }
  if (["lua", "rs", "go", "swift", "c", "cpp", "h", "hpp", "java", "kt", "rb", "css", "scss", "sql", "tex"].includes(ext)) {
    return { Icon: FileCode2, tone: ext === "css" || ext === "scss" ? "violet" : ext === "sql" ? "indigo" : "teal", tag: ext.toUpperCase() }
  }
  if (["json", "jsonl", "yaml", "yml", "toml", "plist", "xml"].includes(ext)) return { Icon: FileJson, tone: "amber", tag: ext.toUpperCase() }
  if (["csv", "tsv"].includes(ext)) return { Icon: FileSpreadsheet, tone: "emerald", tag: ext.toUpperCase() }
  if (["sqlite", "sqlite3", "db"].includes(ext)) return { Icon: Database, tone: "indigo", tag: "DB" }
  if (["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp"].includes(ext)) return { Icon: FileImage, tone: "violet", tag: ext === "jpeg" ? "JPG" : ext.toUpperCase() }
  if (["zip", "tar", "gz", "tgz", "bz2", "xz"].includes(ext)) return { Icon: FileArchive, tone: "slate", tag: ext.toUpperCase() }
  if (["txt", "log"].includes(ext)) return { Icon: FileText, tone: "slate", tag: ext.toUpperCase() }
  return { Icon: File, tone: "slate", tag: ext ? ext.slice(0, 4).toUpperCase() : undefined }
}

export function DiskFileIcon({
  name,
  dir,
  denied,
  open,
  className,
}: {
  name: string
  dir?: boolean
  denied?: boolean
  open?: boolean
  className?: string
}) {
  const { Icon, tone, filled } = diskSpec(name, { dir, denied, open })
  const dimmed = !denied && (name.startsWith(".") || name === "node_modules")
  return (
    <Icon
      fill={filled ? "currentColor" : "none"}
      fillOpacity={filled ? 0.16 : 0}
      className={cn("size-4 shrink-0", TONE_FG[tone], dimmed && "opacity-65", className)}
    />
  )
}

// ---- Ref / Library items ----
export function refSpec(item: { section?: string; path: string; annotated?: string }): { Icon: typeof FileText; tone: IconTone; tag?: string } {
  if (item.section === "Docs") return { Icon: BookMarked, tone: "indigo", tag: "DOCS" }
  if (item.section === "Hardware") return { Icon: Cpu, tone: "teal", tag: "HW" }
  const ext = /\.([^./]+)$/.exec(item.path)?.[1].toLowerCase() ?? ""
  if (ext === "pdf") return { Icon: BookOpenText, tone: "rose", tag: "PDF" }
  if (ext === "html" || ext === "htm") return { Icon: Globe, tone: "orange", tag: "WEB" }
  if (ext === "md" || ext === "mdx") return { Icon: FileText, tone: "sky", tag: "MD" }
  if (ext === "txt") return { Icon: ScrollText, tone: "slate", tag: "TXT" }
  return { Icon: FileText, tone: "slate" }
}

export function RefIcon({
  section,
  path,
  annotated,
  className,
}: {
  section?: string
  path: string
  annotated?: string
  className?: string
}) {
  const { Icon, tone } = refSpec({ section, path, annotated })
  return (
    <span className="relative inline-flex items-center justify-center">
      <Icon className={cn("size-4 shrink-0", TONE_FG[tone], className)} />
      {annotated && (
        <span
          title="Includes pen-annotated copy"
          className="absolute -right-1.5 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-amber-500 text-white ring-2 ring-background"
        >
          <PenLine className="size-2" />
        </span>
      )}
    </span>
  )
}

// ---- Memory & Context items ----
export function memorySpec(part: { id: string; group?: string; pinned?: boolean }): { Icon: typeof FileText; tone: IconTone } {
  if (part.id === "prompt") return { Icon: Terminal, tone: "amber" }
  if (part.id === "summary") return { Icon: ScrollText, tone: "sky" }
  if (part.id === "history") return { Icon: History, tone: "slate" }
  if (part.id.startsWith("missing:")) return { Icon: Pin, tone: "amber" }
  if (part.id === "memory:deadlines") return { Icon: CalendarClock, tone: "rose" }
  if (part.id === "memory:infra") return { Icon: Server, tone: "teal" }
  if (part.group === "me") return { Icon: User, tone: "sky" }
  if (part.group === "goals") return { Icon: Target, tone: "emerald" }
  if (part.group === "projects") return { Icon: Boxes, tone: "violet" }
  if (part.group === "interests") return { Icon: Compass, tone: "amber" }
  if (part.group === "decisions") return { Icon: Scale, tone: "indigo" }
  if (part.pinned) return { Icon: Pin, tone: "brand" }
  return { Icon: FileText, tone: "slate" }
}

export function MemoryIcon({
  id,
  group,
  pinned,
  className,
}: {
  id: string
  group?: string
  pinned?: boolean
  className?: string
}) {
  const { Icon, tone } = memorySpec({ id, group, pinned })
  return <Icon className={cn("size-4 shrink-0", TONE_FG[tone], className)} />
}
