// Interactive Iteration Depth Inspector (k = 1..K) for stacked Codemode circuit components:
// batched tool calls, System One fan-outs, and multi-iteration for/while loops.
import { ChevronLeft, ChevronRight, Layers } from "lucide-react"
import { cn } from "@/lib/utils"
import { cut, fmtBytes, fmtMs, targetOf, type CodemodeCall } from "@/components/CodemodeBox"
import type { Sys1FanoutItem } from "@/components/Sys1Wiring"
import type { DataflowNode } from "@/lib/js-dataflow"
import type { LoopIterationSlice } from "@/lib/js-dataflow-runtime"

export type IterDeckItem = {
  k: number
  status: "ok" | "error" | "running" | "parked" | "cancelled"
  label: string
  ms?: number
  bytes?: number
  call?: CodemodeCall
  sys1Item?: Sys1FanoutItem
  slice?: LoopIterationSlice
}

export function extractIterDeckItems(node?: DataflowNode): IterDeckItem[] {
  if (!node) return []
  if (node.batchCalls && node.batchCalls.length >= 2) {
    return node.batchCalls.map((c, idx) => ({
      k: idx + 1,
      status: c.status,
      label: targetOf(c.args, c.subject) || c.name,
      ms: c.durationMs ?? (c.start !== undefined && c.end !== undefined ? Math.max(0, c.end - c.start) : undefined),
      bytes: c.outputBytes,
      call: c,
    }))
  }
  const sys1Items = node.call?.sys1Fanout?.items
  if (sys1Items && sys1Items.length >= 2) {
    return sys1Items.map((it, idx) => ({
      k: idx + 1,
      status: it.status,
      label: it.sys1.statePreview || `item ${idx + 1}`,
      ms: it.durationMs,
      bytes: it.sys1.stateBytes,
      sys1Item: it,
    }))
  }
  const slices = node.loopInfo?.slices
  if (slices && slices.length >= 2) {
    return slices.map((sl) => ({
      k: sl.k,
      status: sl.status,
      label: sl.label || sl.calls.map((c) => c.name).join(" → ") || `iteration ${sl.k}`,
      ms: sl.durationMs,
      bytes: sl.bytes || undefined,
      slice: sl,
    }))
  }
  return []
}

export function CodemodeIterDeck({
  items,
  selectedK,
  onSelectK,
  onSelectCall,
}: {
  items: IterDeckItem[]
  selectedK: number | null
  onSelectK: (k: number | null) => void
  onSelectCall?: (call: CodemodeCall) => void
}) {
  if (items.length < 2) return null

  const maxMs = Math.max(1, ...items.map((it) => it.ms ?? 0))
  const totalCount = items.length
  const selected = selectedK !== null ? items.find((it) => it.k === selectedK) : undefined

  const step = (delta: number) => {
    if (selectedK === null) {
      onSelectK(delta > 0 ? 1 : totalCount)
      return
    }
    const next = selectedK + delta
    if (next < 1) onSelectK(totalCount)
    else if (next > totalCount) onSelectK(1)
    else onSelectK(next)
  }

  return (
    <section className="flex flex-col gap-2.5 rounded-lg border border-border/65 bg-muted/20 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-mono text-[11px]">
          <Layers className="size-3.5 text-indigo-600 dark:text-indigo-400" />
          <span className="font-semibold text-foreground">Iteration depth</span>
          <span className="rounded bg-muted px-1.5 py-px text-[10.5px] tabular-nums text-muted-foreground">
            k = 1..{totalCount}
          </span>
          {selected && (
            <span className="text-[11px] text-indigo-700 dark:text-indigo-300">
              inspecting k={selected.k}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 font-mono text-[10.5px]">
          <button
            type="button"
            onClick={() => onSelectK(null)}
            className={cn(
              "rounded border px-2 py-0.5 transition-colors",
              selectedK === null
                ? "border-foreground/30 bg-foreground/10 font-medium text-foreground"
                : "border-border/60 bg-background/70 text-muted-foreground hover:text-foreground",
            )}
          >
            All {totalCount}
          </button>
          <button
            type="button"
            onClick={() => step(-1)}
            aria-label="Previous iteration"
            className="inline-flex size-6 items-center justify-center rounded border border-border/60 bg-background/70 text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => step(1)}
            aria-label="Next iteration"
            className="inline-flex size-6 items-center justify-center rounded border border-border/60 bg-background/70 text-muted-foreground transition-colors hover:text-foreground"
          >
            <ChevronRight className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Depth plate selector grid */}
      <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto pr-0.5">
        {items.map((it) => {
          const active = selectedK === it.k
          const barPct = it.ms !== undefined ? Math.max(8, Math.min(100, Math.round((it.ms / maxMs) * 100))) : 0
          return (
            <button
              key={it.k}
              type="button"
              onClick={() => onSelectK(active ? null : it.k)}
              title={`k=${it.k} · ${it.label}${it.ms !== undefined ? ` · ${fmtMs(it.ms)}` : ""}${it.bytes ? ` · ${fmtBytes(it.bytes)}` : ""}`}
              className={cn(
                "group relative flex min-w-[72px] max-w-[190px] flex-col gap-0.5 overflow-hidden rounded-md border px-2 py-1 text-left font-mono text-[10.5px] transition-colors",
                active
                  ? "border-indigo-500/75 bg-indigo-500/12 text-foreground ring-1 ring-indigo-500/30"
                  : "border-border/60 bg-background/80 text-muted-foreground hover:border-foreground/35 hover:text-foreground",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 font-semibold tabular-nums text-foreground">
                  <span
                    className={cn(
                      "size-1.5 rounded-full",
                      it.status === "error"
                        ? "bg-red-500"
                        : it.status === "running" || it.status === "parked"
                          ? "animate-pulse bg-amber-500"
                          : "bg-emerald-500",
                    )}
                  />
                  k={it.k}
                </span>
                {it.ms !== undefined && (
                  <span className="text-[9.5px] tabular-nums text-muted-foreground">{fmtMs(it.ms)}</span>
                )}
              </div>
              <span className="truncate text-[9.5px] text-muted-foreground/85">{cut(it.label, 24)}</span>
              {barPct > 0 && (
                <span className="mt-0.5 block h-[2px] w-full overflow-hidden rounded-full bg-foreground/10">
                  <span
                    className={cn(
                      "block h-full rounded-full",
                      it.status === "error" ? "bg-red-500" : active ? "bg-indigo-500" : "bg-foreground/45",
                    )}
                    style={{ width: `${barPct}%` }}
                  />
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* When inspecting a single loop iteration slice (multiple calls in iteration k, or static shell/python binding) */}
      {selected?.slice && selected.slice.calls.length > 0 && (
        <div className="mt-1 flex flex-col gap-1.5 border-t border-border/50 pt-2.5">
          <div className="flex items-center justify-between font-mono text-[10.5px] text-muted-foreground">
            <span>Iteration k={selected.k} calls ({selected.slice.calls.length})</span>
            <span className="tabular-nums">
              {[selected.ms !== undefined ? fmtMs(selected.ms) : "", selected.bytes ? fmtBytes(selected.bytes) : ""].filter(Boolean).join(" · ")}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            {selected.slice.calls.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCall?.(c)}
                className="flex items-center justify-between gap-2 rounded border border-border/55 bg-background/80 px-2.5 py-1.5 text-left font-mono text-xs transition-colors hover:border-cyan-500/55 hover:bg-muted/60"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="font-semibold text-foreground">{c.name}</span>
                  <span className="truncate text-[11px] text-muted-foreground">{targetOf(c.args, c.subject) || "—"}</span>
                </span>
                <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
                  {[c.durationMs !== undefined ? fmtMs(c.durationMs) : "", c.outputBytes ? fmtBytes(c.outputBytes) : ""].filter(Boolean).join(" · ")}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      {selected?.slice && selected.slice.calls.length === 0 && selected.slice.label && (
        <div className="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-2 font-mono text-[11px] text-muted-foreground">
          <span>
            Iteration <span className="font-semibold text-foreground">k={selected.k}</span> binding:{" "}
            <code className="rounded bg-muted px-1.5 py-px text-foreground">{selected.slice.label}</code>
          </span>
          <span className="text-[10px]">executed inside shell loop</span>
        </div>
      )}

      {/* When inspecting a single Sys1 fanout item k */}
      {selected?.sys1Item && (
        <div className="mt-1 flex flex-col gap-2 border-t border-border/50 pt-2.5 font-mono text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="font-semibold text-emerald-700 dark:text-emerald-300">
              Item k={selected.k} · {selected.sys1Item.sys1.model}
            </span>
            <span className="tabular-nums">
              {[
                selected.ms !== undefined ? fmtMs(selected.ms) : "",
                selected.sys1Item.sys1.stateBytes ? fmtBytes(selected.sys1Item.sys1.stateBytes) : "",
                selected.sys1Item.sys1.inputTokens ? `${selected.sys1Item.sys1.inputTokens} tok` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          {selected.sys1Item.sys1.statePreview && (
            <pre className="max-h-32 overflow-auto rounded bg-background/80 p-2 text-[11px] whitespace-pre-wrap break-words text-foreground/85">
              {selected.sys1Item.sys1.statePreview}
            </pre>
          )}
          {selected.sys1Item.sys1.answers && (
            <div className="grid gap-1.5 sm:grid-cols-2">
              {Object.entries(selected.sys1Item.sys1.answers).map(([qid, ans]) => (
                <div key={qid} className="flex items-center justify-between gap-2 rounded border border-border/50 bg-background/75 px-2.5 py-1.5 text-[11px]">
                  <span className="truncate text-muted-foreground">{qid}</span>
                  <span className="shrink-0 font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
                    {ans.choice ??
                      (ans.score !== undefined
                        ? `score ${ans.score}`
                        : ans.probability !== undefined
                          ? `P ${(ans.probability * 100).toFixed(1)}%`
                          : "—")}
                    {ans.confidence !== undefined ? ` (${Math.round(ans.confidence * 100)}%)` : ""}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
