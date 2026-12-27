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
import type { SidebarIconName } from "@/lib/sidebar-config"

const ICONS: Record<SidebarIconName, typeof MessageSquare> = {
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
