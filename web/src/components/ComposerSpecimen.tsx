// A live specimen of the real chat Composer, busy, inside System → Design Kit. It reads the same --visual-composer-*
// tokens as every chat, so dragging Density, Composer padding, Radius or Scale condenses it in place while the
// running UI morphs. Sending and stopping do nothing here; the measured height shows what the chrome costs.
import { useEffect, useRef, useState } from "react"
import { Composer } from "@/components/Composer"
import type { Step } from "@/components/ChatChrome"
import type { SendFn } from "@/lib/send"
import { cn } from "@/lib/utils"

const noSend: SendFn = async () => new Response(null, { status: 204 })
const noop = () => {}

type Mode = "idle" | "thinking" | "tool"
const MODES: { id: Mode; label: string }[] = [
  { id: "thinking", label: "Thinking" },
  { id: "tool", label: "Tool" },
  { id: "idle", label: "Idle" },
]

export function ComposerSpecimen() {
  const input = useRef<HTMLTextAreaElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<Mode>("thinking")
  const [at] = useState(() => Date.now() - 12_000)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => setHeight(Math.round(el.getBoundingClientRect().height)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const step: Step | undefined =
    mode === "tool"
      ? { name: "bash", summary: "bun test web/src/components/QueueSteer.test.tsx", at }
      : mode === "thinking"
        ? { name: "thinking", summary: "", at }
        : undefined
  return (
    <div data-composer-specimen className="flex flex-col gap-1.5 border-t border-border/50 pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">Busy composer</span>
        <div className="flex items-center gap-2">
          <span data-composer-specimen-height className="font-mono text-[10px] text-muted-foreground tabular-nums">
            {height ? `${height}px tall` : ""}
          </span>
          <div className="flex rounded border border-border/70 p-0.5">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                data-composer-specimen-mode={m.id}
                onClick={() => setMode(m.id)}
                className={cn(
                  "cursor-pointer rounded-[3px] px-1.5 py-0.5 text-[11px] transition-colors",
                  mode === m.id ? "bg-foreground font-medium text-background" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div ref={box}>
        <Composer
          input={input}
          busy={mode !== "idle"}
          step={step}
          showStatus
          onCancelReply={noop}
          onSend={noSend}
          onStop={noop}
          preview
        />
      </div>
    </div>
  )
}
