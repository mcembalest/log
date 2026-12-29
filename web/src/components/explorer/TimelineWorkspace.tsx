// Topos → Timeline (#topos/timeline) workspace: keeps existing SheafView ("Stalks") as the
// default sibling alongside the 4D braided-cable history view ("Timewire") via one compact switch.
import { lazy, Suspense, useEffect, useState } from "react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useView } from "@/lib/view"

const SheafView = lazy(() => import("@/components/explorer/SheafView").then((m) => ({ default: m.SheafView })))
const TimewireView = lazy(() => import("@/components/explorer/TimewireView").then((m) => ({ default: m.TimewireView })))

export type TimelineMode = "sheaf" | "timewire"

const isMode = (v: unknown): v is TimelineMode => v === "sheaf" || v === "timewire"

export function TimelineWorkspace({ initialMode }: { initialMode?: TimelineMode }) {
  const [savedMode, setSavedMode] = useView<string>("topos.timeline.mode", "sheaf")
  const [mode, setMode] = useState<TimelineMode>(() => initialMode ?? (isMode(savedMode) ? savedMode : "sheaf"))

  useEffect(() => {
    if (initialMode) {
      setMode(initialMode)
      setSavedMode(initialMode)
    }
  }, [initialMode, setSavedMode])

  const pickMode = (next: TimelineMode) => {
    setMode(next)
    setSavedMode(next)
  }

  const modeSwitch = (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={0}
      value={mode}
      onValueChange={(v) => isMode(v) && pickMode(v)}
      className="shrink-0 [&_button]:h-7 [&_button]:px-2 [&_button]:text-[11px] sm:[&_button]:px-2.5 sm:[&_button]:text-xs"
      data-timeline-mode-switch
    >
      <ToggleGroupItem value="sheaf">Stalks</ToggleGroupItem>
      <ToggleGroupItem value="timewire">Timewire</ToggleGroupItem>
    </ToggleGroup>
  )

  if (mode === "timewire") {
    return (
      <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Timewire…</div>}>
        <TimewireView modeSwitch={modeSwitch} />
      </Suspense>
    )
  }

  return (
    <Suspense fallback={<div className="py-12 text-center text-xs text-muted-foreground">Loading Timeline…</div>}>
      <SheafView leadingSlot={modeSwitch} />
    </Suspense>
  )
}
