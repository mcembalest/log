// Timewire's toolbar, legend, day readout, date scrubber, Twist / Turn / Tilt sliders and moments. Split from TimewireView.tsx.
import type { ReactNode } from "react"
import { ArrowLeftRight, Cpu, Info, Orbit, Pause, Play, RefreshCw, RotateCcw, X } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  formatMomentLabel,
  groupHueRgb,
  SHELL_SHIELD_COLOR_DARK,
  SHELL_SHIELD_COLOR_LIGHT,
  SHIELD_COLOR_DARK,
  SHIELD_COLOR_LIGHT,
  type TimewireGroup,
  type TimewireMoment,
} from "@/components/explorer/timewire-model"
import { cn } from "@/lib/utils"

export type SlicePreset = "whole" | "14" | "3"

type DataAttrs = Record<`data-${string}`, string>

function Toggle({ on, onClick, title, data, children }: { on: boolean; onClick: () => void; title: string; data: `data-${string}`; children: ReactNode }) {
  const attrs: DataAttrs = { [data]: "" }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      title={title}
      {...attrs}
      className={cn(
        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-meta font-medium transition-colors sm:px-2.5 sm:text-xs",
        on ? "border-foreground/40 bg-muted/60 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  )
}

export function TimewireToolbar({
  slice,
  days,
  onSlice,
  above,
  onAbove,
  bondsOn,
  onBonds,
  workersOn,
  onWorkers,
  onReset,
  onRefresh,
  loading,
}: {
  slice: SlicePreset
  days: number
  onSlice: (next: SlicePreset) => void
  above: boolean
  onAbove: () => void
  bondsOn: boolean
  onBonds: () => void
  workersOn: boolean
  onWorkers: () => void
  onReset: () => void
  onRefresh: () => void
  loading: boolean
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-1.5 border-b px-2.5 py-1 sm:gap-2 sm:px-5 sm:py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={slice}
          onValueChange={(v) => {
            if (v) onSlice(v as SlicePreset)
          }}
          className="[&_button]:h-7 [&_button]:px-2 [&_button]:text-meta sm:[&_button]:px-2.5 sm:[&_button]:text-xs"
          data-timewire-slice
        >
          <ToggleGroupItem value="whole">All time</ToggleGroupItem>
          <ToggleGroupItem value="14" disabled={days < 4}>
            2 weeks
          </ToggleGroupItem>
          <ToggleGroupItem value="3" disabled={days < 2}>
            3 days
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Toggle on={above} onClick={onAbove} title="See this day as the Organigram, from above" data="data-timewire-above">
          <Orbit className="size-3.5 shrink-0" />
          <span>From above</span>
        </Toggle>
        <Toggle on={bondsOn} onClick={onBonds} title="Show or hide messages between threads" data="data-timewire-bonds">
          <ArrowLeftRight className="size-3.5 shrink-0" />
          <span>{bondsOn ? "Messages" : "Messages off"}</span>
        </Toggle>
        <Toggle on={workersOn} onClick={onWorkers} title="Show or hide background worker activity" data="data-timewire-workers">
          <Cpu className={cn("size-3.5 shrink-0", !workersOn && "opacity-50")} />
          <span>{workersOn ? "Workers" : "Workers off"}</span>
        </Toggle>
        <button
          type="button"
          onClick={onReset}
          title="Reset camera angle and twist"
          aria-label="Reset camera angle and twist"
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <RotateCcw className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onRefresh}
          title="Refresh live history"
          aria-label="Refresh live history"
          className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
        </button>
      </div>
    </div>
  )
}

function Slider({ label, min, max, value, unit, onChange, data }: { label: string; min: number; max: number; value: number; unit: string; onChange: (v: number) => void; data: `data-${string}` }) {
  const attrs: DataAttrs = { [data]: "" }
  return (
    <label className="flex items-center gap-2">
      <span className="w-10 shrink-0">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-6 min-w-0 flex-1 accent-foreground"
        {...attrs}
      />
      <span className="w-8 shrink-0 text-right font-mono text-meta tabular-nums">
        {value}
        {unit}
      </span>
    </label>
  )
}

/** Twist of the cable's lay, then the camera's turn and tilt. */
export function TimewireSliders({
  twist,
  onTwist,
  turn,
  onTurn,
  tilt,
  onTilt,
}: {
  twist: number
  onTwist: (v: number) => void
  turn: number
  onTurn: (v: number) => void
  tilt: number
  onTilt: (v: number) => void
}) {
  return (
    <div className="grid grid-cols-1 gap-2.5 text-xs text-muted-foreground sm:grid-cols-3">
      <Slider label="Twist" min={0} max={100} value={twist} unit="%" onChange={onTwist} data="data-timewire-twist" />
      <Slider label="Turn" min={0} max={360} value={turn} unit="°" onChange={onTurn} data="data-timewire-turn" />
      <Slider label="Tilt" min={-70} max={70} value={tilt} unit="°" onChange={onTilt} data="data-timewire-tilt" />
    </div>
  )
}

/** Room colours (click one to show only it), then what the other marks mean. */
export function TimewireLegend({ groups, isDark, isolated, onIsolate }: { groups: TimewireGroup[]; isDark: boolean; isolated: number | null; onIsolate: (idx: number) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-meta text-muted-foreground sm:gap-x-3.5 sm:gap-y-1 sm:text-xs" data-timewire-legend>
        {groups.map((g, idx) => {
          const rgb = groupHueRgb(g, isDark)
          const color = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`
          const active = isolated === idx
          return (
            <button
              key={`${g.id}-${idx}`}
              type="button"
              onClick={() => onIsolate(idx)}
              title={active ? "Show every room again" : `Show only ${g.title}`}
              aria-pressed={active}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:text-foreground",
                active && "bg-muted font-medium text-foreground ring-1 ring-foreground/25",
                isolated !== null && !active && "opacity-45",
              )}
            >
              <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
              <span>{g.title}</span>
            </button>
          )
        })}
        <span className="inline-flex items-center gap-1.5 px-1 py-0.5">
          <span
            className="inline-block size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: isDark ? SHIELD_COLOR_DARK : SHIELD_COLOR_LIGHT }}
          />
          <span>AI workers</span>
        </span>
        <span className="inline-flex items-center gap-1.5 px-1 py-0.5">
          {/* Hollow, so it can't be mistaken for the solid grey "Other" room dot. */}
          <span
            className="inline-block size-2.5 shrink-0 rounded-full border-[1.5px] border-dotted"
            style={{ borderColor: isDark ? SHELL_SHIELD_COLOR_DARK : SHELL_SHIELD_COLOR_LIGHT }}
          />
          <span>Shell tasks</span>
        </span>
        <span className="inline-flex items-center gap-1.5 px-1 py-0.5">
          <ArrowLeftRight className="size-3 shrink-0 opacity-80" />
          <span>Thread messages (double line = both ways)</span>
        </span>
      </div>

      <p className="flex items-start gap-1.5 text-meta leading-snug text-muted-foreground" data-timewire-missing-note>
        <Info className="mt-0.5 size-3 shrink-0 opacity-75" />
        <span>
          Messages between threads go back to Nov 8 and are complete from Dec 25 onward — earlier gaps are
          missing sender metadata, not silence.
        </span>
      </p>
    </div>
  )
}

/** The day's numbers in one hairline row, ending with whatever is selected and a button that clears it. */
export function TimewireStats({
  day,
  user,
  jobs,
  threads,
  crossTalk,
  selected,
  onClear,
}: {
  day: string
  user: number
  jobs: { agent: number; shell: number }
  threads: number
  crossTalk: number
  selected: string | null
  onClear: () => void
}) {
  // Hairline typographic readout, no boxed stat cards.
  return (
    <div
      className="grid grid-cols-2 gap-x-4 gap-y-2 border-y border-border/70 py-2.5 sm:grid-cols-3 lg:grid-cols-6"
      data-timewire-stats
    >
      <div>
        <span className="block text-meta text-muted-foreground">Day</span>
        <strong className="block truncate text-lg font-medium tabular-nums">{day}</strong>
      </div>
      <div>
        <span className="block text-meta text-muted-foreground">Your messages</span>
        <strong className="block truncate text-lg font-medium tabular-nums">{user}</strong>
      </div>
      <div>
        <span className="block text-meta text-muted-foreground">AI workers</span>
        <strong className="block truncate text-lg font-medium tabular-nums">{jobs.agent}</strong>
      </div>
      <div>
        <span className="block text-meta text-muted-foreground">Shell tasks</span>
        <strong className="block truncate text-lg font-medium tabular-nums">{jobs.shell}</strong>
      </div>
      <div>
        <span className="block text-meta text-muted-foreground">Active threads</span>
        <strong className="block truncate text-lg font-medium tabular-nums">
          {threads}
          {crossTalk > 0 && (
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
              {crossTalk} links
            </span>
          )}
        </strong>
      </div>
      <div className="min-w-0">
        <span className="block text-meta text-muted-foreground">Selected</span>
        {selected ? (
          <span className="flex min-w-0 items-center gap-1" data-timewire-selected>
            <strong className="truncate text-lg font-medium text-foreground" title={selected}>
              {selected}
            </strong>
            <button
              type="button"
              onClick={onClear}
              aria-label="Clear selection"
              title="Clear selection (Esc)"
              className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </span>
        ) : (
          <strong className="block truncate text-sm font-normal leading-7 text-muted-foreground">
            Click any thread
          </strong>
        )}
      </div>
    </div>
  )
}

export function TimewireScrubber({ playing, onPlay, day, maxDay, label, onDay }: { playing: boolean; onPlay: () => void; day: number; maxDay: number; label: string; onDay: (day: number) => void }) {
  return (
    <div className="flex items-center gap-2.5 text-xs text-muted-foreground">
      <button
        type="button"
        onClick={onPlay}
        data-timewire-play
        className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium text-foreground hover:bg-muted"
      >
        {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
        <span>{playing ? "Pause" : "Play"}</span>
      </button>
      <label htmlFor="tw-cut" className="shrink-0">
        Date
      </label>
      <input
        id="tw-cut"
        type="range"
        min={0}
        max={maxDay}
        step={1}
        value={day}
        onChange={(e) => onDay(Number(e.target.value))}
        className="h-6 min-w-0 flex-1 accent-foreground"
        data-timewire-scrub
      />
      <span className="w-14 shrink-0 text-right font-mono text-meta tabular-nums">{label}</span>
    </div>
  )
}

/** Days the server marks as worth a look; click one to go there. */
export function TimewireMoments({ moments, activeDay, onDay }: { moments: TimewireMoment[]; activeDay: number; onDay: (day: number) => void }) {
  if (!moments.length) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs" data-timewire-milestones>
      <span className="mr-1 text-meta text-muted-foreground">Moments</span>
      {moments.map((m) => (
        <button
          key={`${m.id}-${m.day}`}
          type="button"
          onClick={() => onDay(m.day)}
          aria-pressed={activeDay === m.day}
          className={cn(
            "cursor-pointer rounded-md border px-2 py-1 text-meta transition-colors",
            activeDay === m.day
              ? "border-foreground/50 bg-muted font-medium text-foreground"
              : "border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground",
          )}
        >
          {formatMomentLabel(m)}
        </button>
      ))}
    </div>
  )
}
