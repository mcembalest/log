// Persistent navigation memory for the dual Todos ⟲ Topos surface:
// switching to Files / Library / Usage / System / Main chat retains the user's last
// Todos/Topos face, lens (Organigram vs Timeline), and zoomed room instead of resetting to #todos.
import type { TodosToposFace } from "@/components/ToFlipWord"
import { hashOf, parse as parseModalHash, type Modal } from "@/lib/modals"

export const TODOS_TOPOS_LAST_KEY = "todosTopos.last"

export const isToposFaceModal = (m: Modal | undefined): boolean =>
  (m?.kind === "topos" && m.tab !== "files") || m?.kind === "explore"

export const isTodosToposShellModal = (m: Modal | undefined): boolean =>
  m?.kind === "todos" || (m?.kind === "topos" && m.tab !== "files")

export function resolveRememberedTodosTopos(savedHash: string | undefined): Modal {
  if (typeof savedHash === "string" && savedHash.startsWith("#")) {
    const parsed = parseModalHash(savedHash)
    if (isTodosToposShellModal(parsed)) return parsed!
  }
  return { kind: "todos" }
}

export function resolveTodosSidebarFace(
  top: Modal | undefined,
  savedHash: string | undefined,
): TodosToposFace {
  if (isToposFaceModal(top)) return "topos"
  if (top?.kind === "todos") return "todos"
  return isToposFaceModal(resolveRememberedTodosTopos(savedHash)) ? "topos" : "todos"
}

export function rememberedHashForModal(m: Modal | undefined): string | undefined {
  if (!isTodosToposShellModal(m)) return undefined
  return hashOf(m!)
}
