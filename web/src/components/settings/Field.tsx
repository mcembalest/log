// One setting: its name and its control. Its name opens the rest: what it does, its default, who last changed it, and
// what the code calls it.
import { useEffect, useId, useState } from "react"
import { ArrowDown, ArrowUp, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { change, isDefault, type Setting, show, when } from "@/components/settings/config"
import { useMobile } from "@/lib/mobile"
import { cn } from "@/lib/utils"

const save = (s: Setting, v: unknown) => void change({ [s.path]: v })

// Typed, then kept on Enter or on leaving the field; Escape puts back what was there.
function Typed({ s, id }: { s: Extract<Setting, { type: "number" | "text" | "time" }>; id: string }) {
  const [draft, setDraft] = useState(String(s.value))
  useEffect(() => setDraft(String(s.value)), [s.value])
  const commit = () => {
    const v = s.type === "number" ? Number(draft) : draft.trim()
    if (draft.trim() === String(s.value)) return
    if (s.type !== "text" && !draft.trim()) return setDraft(String(s.value))
    void change({ [s.path]: v }).then(() => setDraft((d) => d))
  }
  const wide = s.type === "text"
  return (
    <span className={cn("flex items-center gap-1.5", wide ? "w-full" : "shrink-0")}>
      {s.type === "number" && s.unit === "dollars" && <span className="text-note text-muted-foreground">$</span>}
      <Input
        id={id}
        type={s.type}
        value={draft}
        {...(s.type === "number" && { min: s.min, max: s.max, step: s.step ?? 1, inputMode: "numeric" as const })}
        placeholder={wide ? "Not set" : undefined}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur()
          if (e.key === "Escape") {
            e.stopPropagation()
            setDraft(String(s.value))
          }
        }}
        className={cn("tabular-nums", s.type === "number" && "w-24 text-right", s.type === "time" && "w-32")}
      />
      {s.type === "number" && s.unit && s.unit !== "dollars" && <span className="text-note text-muted-foreground">{s.unit}</span>}
    </span>
  )
}

function List({ s }: { s: Extract<Setting, { type: "list" }> }) {
  const mobile = useMobile()
  const rest = Object.keys(s.options).filter((k) => !s.value.includes(k))
  const move = (i: number, by: number) => {
    const next = [...s.value]
    next.splice(i + by, 0, ...next.splice(i, 1))
    save(s, next)
  }
  const flip = (k: string, on: boolean) => save(s, on ? [...s.value, k] : s.value.filter((x) => x !== k))
  return (
    <div className="flex flex-col">
      {(s.ordered ? [...s.value, ...rest] : Object.keys(s.options)).map((k) => {
        const i = s.value.indexOf(k), on = i >= 0
        return (
          <div key={k} className={cn("flex items-center gap-2", mobile ? "min-h-10" : "min-h-8")}>
            <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
              <Checkbox checked={on} onCheckedChange={(v) => flip(k, v === true)} />
              <span className={cn("truncate", !on && "text-muted-foreground")}>{s.options[k]}</span>
            </label>
            {s.ordered && on && (
              <span className="flex">
                <Button variant="ghost" size={mobile ? "icon" : "icon-xs"} disabled={i === 0} aria-label={`${s.options[k]} earlier`} onClick={() => move(i, -1)}>
                  <ArrowUp />
                </Button>
                <Button variant="ghost" size={mobile ? "icon" : "icon-xs"} disabled={i === s.value.length - 1} aria-label={`${s.options[k]} later`} onClick={() => move(i, 1)}>
                  <ArrowDown />
                </Button>
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

function IdList({ s, id }: { s: Extract<Setting, { type: "ids" }>; id: string }) {
  const text = s.value.join(", ")
  const [draft, setDraft] = useState(text)
  useEffect(() => setDraft(text), [text])
  const commit = () => {
    if (draft.trim() === text) return
    const nums = draft.split(/[\s,]+/).filter(Boolean).map(Number)
    if (nums.some((n) => !Number.isInteger(n) || n <= 0)) return setDraft(text)
    save(s, [...new Set(nums)].sort((a, b) => a - b))
  }
  return (
    <Input
      id={id}
      value={draft}
      placeholder="None"
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur()
        if (e.key === "Escape") {
          e.stopPropagation()
          setDraft(text)
        }
      }}
      className="w-full font-mono text-xs"
    />
  )
}

export function Field({ s }: { s: Setting }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const mobile = useMobile()
  const changed = !isDefault(s)
  const under = s.type === "list" || s.type === "text" || s.type === "ids" // too wide to sit beside its name
  const control =
    s.type === "switch" ? (
      <Switch id={id} aria-label={s.label} checked={s.value} onCheckedChange={(v) => save(s, v)} />
    ) : s.type === "choice" ? (
      <Select value={s.value} onValueChange={(v) => v !== s.value && save(s, v)}>
        <SelectTrigger aria-label={s.label} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(s.options).map(([k, label]) => (
            <SelectItem key={k} value={k}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : s.type === "list" ? (
      <List s={s} />
    ) : s.type === "ids" ? (
      <IdList s={s} id={id} />
    ) : (
      <Typed s={s} id={id} />
    )
  return (
    <div className="flex flex-col gap-1.5 py-2" data-setting={s.path}>
      <div className="flex items-center justify-between gap-3">
        <button
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn("flex min-w-0 items-center gap-1 rounded text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50", mobile && "min-h-10")}
        >
          <span className="min-w-0">{s.label}</span>
          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground/60 transition-transform", open && "rotate-90")} />
        </button>
        {!under && control}
      </div>
      {under && control}
      {s.waiting && <p className="text-xs text-amber-700 dark:text-amber-400">Starts after a restart.</p>}
      {open && (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <p className="text-pretty">{s.help}</p>
          <p>
            {changed ? `Normally ${show(s, s.default)}.` : "This is the default."}
            {s.last && ` Last changed ${when(s.last.at)}, ${s.last.by}.`}
          </p>
          <div className="flex items-center gap-3">
            <span className="font-mono">{s.path}</span>
            {changed && (
              <Button variant="link" className="h-auto p-0 text-xs" onClick={() => save(s, null)}>
                Use the default
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
