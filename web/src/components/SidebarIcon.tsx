// Clean Lucide icon renderer for declarative sidebar items. Zero emojis or decorative garnishes.
import {
  Bookmark,
  BookOpen,
  Coins,
  Compass,
  Cpu,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Layers,
  ListTodo,
  MessageSquare,
  Palette,
  Radio,
  SlidersHorizontal,
  Star,
  Terminal,
  Waypoints,
  Brain,
} from "lucide-react"
import type { ComponentType } from "react"
import type { SidebarIconName } from "@/lib/sidebar-config"

// Plex's multiplexer: one frame split into panes (a tall one with a prompt, two stacked beside it), the workers'
// terminals side by side. Drawn on Lucide's grid (24x24, stroke 2, round caps and joins, currentColor) so it sits
// with the rest of the rail in both themes.
export function Multiplexer({ className = "size-4" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-icon="plex"
      className={`lucide lucide-multiplexer ${className}`}
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M13 3v18" />
      <path d="M13 12h8" />
      <path d="m6 10 2 2-2 2" />
    </svg>
  )
}

const ICONS: Record<SidebarIconName, ComponentType<{ className?: string }>> = {
  message: MessageSquare,
  todos: ListTodo,
  topos: Waypoints,
  files: FolderOpen,
  timeline: GitBranch,
  mesh: Radio,
  library: BookOpen,
  system: SlidersHorizontal,
  memory: Brain,
  workers: Cpu,
  plex: Multiplexer,
  design: Palette,
  usage: Coins,
  folder: Folder,
  doc: FileText,
  terminal: Terminal,
  link: ExternalLink,
  star: Star,
  bookmark: Bookmark,
  compass: Compass,
  layers: Layers,
}

export function SidebarIcon({ name, className = "size-4" }: { name: SidebarIconName; className?: string }) {
  const Icon = ICONS[name] ?? Compass
  return <Icon className={className} />
}
