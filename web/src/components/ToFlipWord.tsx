// Playful typographic π-rotation wordmark: rotates the middle `d` by 180° (π rad) around its bowl center
// to transform `Todos` into `Topos` and back, embodying the single Todos ⟲ Topos surface.
import { RotateCw } from "lucide-react"
import { cn } from "@/lib/utils"

export type TodosToposFace = "todos" | "topos"

/** Plain spinning wordmark (used in the 4-surface rail and phone bar). */
export function ToFlipWord({ face, className }: { face: TodosToposFace; className?: string }) {
  return (
    <span
      className={cn("toflip", className)}
      data-face={face}
      aria-label={face === "topos" ? "Topos" : "Todos"}
    >
      <span aria-hidden="true">To</span>
      <span className="toflip-axis" aria-hidden="true">
        <span className="toflip-glyph">d</span>
      </span>
      <span aria-hidden="true">os</span>
    </span>
  )
}

/** Interactive header flip control for the unified Todos ⟲ Topos shell. */
export function ToFlipSwitch({
  face,
  onFlip,
  gateCount = 0,
}: {
  face: TodosToposFace
  onFlip: () => void
  gateCount?: number
}) {
  const nextLabel = face === "todos" ? "Flip to Topos organigram" : "Flip to Todos queue"
  return (
    <button
      type="button"
      onClick={onFlip}
      title={nextLabel}
      aria-label={`${face === "topos" ? "Topos" : "Todos"}. ${nextLabel}`}
      aria-pressed={face === "topos"}
      data-toflip-btn
      data-face={face}
      className="toflip-btn group"
    >
      <ToFlipWord face={face} className="text-[15px] font-semibold tracking-tight" />
      <span className="toflip-cue" aria-hidden="true">
        <RotateCw className="toflip-cue-icon size-3" />
        <span className="toflip-cue-next">{face === "todos" ? "Topos" : "Todos"}</span>
        {face === "topos" && gateCount > 0 && (
          <span className="toflip-cue-badge" title={`${gateCount} waiting on you`}>
            {gateCount}
          </span>
        )}
      </span>
    </button>
  )
}
