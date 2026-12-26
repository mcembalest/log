// Gwern-style ephemeral hover preview card for Codemode wiring diagram nodes.
// Appears on desktop pointer hover with a short intent delay, stays alive while the
// pointer moves into the card (pointer bridge), dies cleanly when the pointer leaves
// both node and card, and hardens into the full CodemodeModal on click.
import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Maximize2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { fmtBytes, fmtMs, inferEffect, parseArgs, targetOf, typeTag, type CodemodeCall } from "@/components/CodemodeBox"
import type { DataflowNode } from "@/lib/js-dataflow"

export type GwernAnchor = {
  node: DataflowNode
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }
}

const fmtTok = (n?: number) => {
  if (!n || n <= 0) return ""
  if (n < 1000) return `${n} tok`
  return `${(n / 1000).toFixed(1)}k tok`
}

const fmtUsd = (u?: number) => {
  if (!u || u <= 0) return ""
  if (u < 0.01) return `$${u.toFixed(4)}`
  return `$${u.toFixed(3)}`
}

const cleanTail = (s?: string, max = 320) => {
  if (!s) return ""
  const t = s.trim()
  return t.length > max ? `…${t.slice(-max)}` : t
}

export function CodemodeGwernCard({
  anchor,
  inputs,
  outputs,
  onCardEnter,
  onCardLeave,
  onHarden,
}: {
  anchor: GwernAnchor
  inputs: string[]
  outputs: string[]
  onCardEnter: () => void
  onCardLeave: () => void
  onHarden: (node: DataflowNode) => void
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({ left: -9999, top: -9999, ready: false })

  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const cw = Math.min(440, el.offsetWidth || 380)
    const ch = el.offsetHeight || 220
    const pad = 12
    const r = anchor.rect

    // Prefer right of node, then left, then below/above
    let left = r.right + 10
    let top = r.top - 8
    if (left + cw + pad > vw) {
      if (r.left - cw - 10 >= pad) {
        left = r.left - cw - 10
      } else {
        left = Math.max(pad, Math.min(vw - cw - pad, r.left + r.width / 2 - cw / 2))
        top = r.bottom + 10
        if (top + ch + pad > vh && r.top - ch - 10 >= pad) {
          top = r.top - ch - 10
        }
      }
    }
    top = Math.max(pad, Math.min(vh - ch - pad, top))
    setPos({ left, top, ready: true })
  }, [anchor])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCardLeave()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onCardLeave])

  const { node } = anchor
  const call: CodemodeCall | undefined = node.call
  const sys2 = call?.sys2
  const fan = call?.sys1Fanout
  const sql = call?.sqlPlan ?? node.sqlPlan
  const running = call?.status === "running"
  const bad = call?.status === "error"
  const eff = call ? inferEffect(call) : undefined
  const ms = call ? (node.batchMs ?? call.durationMs ?? (call.start !== undefined && call.end !== undefined ? call.end - call.start : undefined)) : undefined
  const bytes = call ? (node.batchBytes ?? call.outputBytes) : undefined

  const parsedArgs = call ? parseArgs(call.args) : undefined
  const bashCmd = call?.name === "bash" && typeof parsedArgs?.command === "string" ? parsedArgs.command : undefined

  const headerTitle = call ? call.name : node.varName || node.opLabel
  const headerBadge = call ? (node.batchCount && node.batchCount > 1 ? `×${node.batchCount}` : typeTag(call)) : node.opLabel

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={`Preview ${headerTitle}`}
      onMouseEnter={onCardEnter}
      onMouseLeave={onCardLeave}
      onClick={(e) => {
        e.stopPropagation()
        onHarden(node)
      }}
      style={{ left: pos.left, top: pos.top, opacity: pos.ready ? 1 : 0 }}
      className={cn(
        "fixed z-50 w-[410px] max-w-[calc(100vw-24px)] cursor-pointer rounded-lg border bg-popover/98 p-3 text-xs text-popover-foreground shadow-xl backdrop-blur-md transition-opacity duration-100",
        running
          ? "border-emerald-500/60 ring-1 ring-emerald-500/25"
          : bad
            ? "border-red-500/60"
            : "border-border/85 hover:border-foreground/35",
      )}
    >
      {/* Header strip */}
      <div className="flex items-center gap-1.5 border-b border-border/55 pb-1.5">
        <span className="font-mono text-[12px] font-semibold text-foreground">{headerTitle}</span>
        {headerBadge && (
          <span className="rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">{headerBadge}</span>
        )}
        {eff && <span className="font-mono text-[10px] text-muted-foreground/75">{eff}</span>}
        {running && (
          <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-px font-mono text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
            <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
            {sys2?.streaming ? "streaming" : "live"}
          </span>
        )}
        {bad && <span className="font-mono text-[10px] text-red-500">error</span>}
        <span className="ml-auto flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums text-muted-foreground">
          {[fmtMs(ms), bytes ? fmtBytes(bytes) : ""].filter(Boolean).join(" · ")}
          <Maximize2 className="size-3 opacity-60" />
        </span>
      </div>

      {/* Stacked depth preview strip: parallel laminated fan-out (⊗ ×N) vs sequential causal tiers (k = 1→K) */}
      {((node.stackDepth ?? 0) >= 2 || (node.loopInfo && node.loopInfo.iterations >= 2)) && (() => {
        const depthK = node.stackDepth ?? node.loopInfo?.iterations ?? 0
        const isParallel = node.stackMode === "parallel"
        const samples = node.batchCalls
          ? node.batchCalls.slice(0, 4).map((c, idx) => ({ k: idx + 1, status: c.status, txt: targetOf(c.args, c.subject) || c.name }))
          : node.loopInfo?.slices
            ? node.loopInfo.slices.slice(0, 4).map((s) => ({ k: s.k, status: s.status, txt: s.label || s.calls.map((c) => c.name).join("→") }))
            : []
        return (
          <div className={cn(
            "mt-1.5 flex flex-col gap-1 rounded border px-2 py-1.5 font-mono text-[10px]",
            isParallel ? "border-emerald-500/25 bg-emerald-500/[0.045]" : "border-indigo-500/25 bg-indigo-500/[0.045]",
          )}>
            <div className={cn("flex items-center justify-between gap-2", isParallel ? "text-emerald-700 dark:text-emerald-300" : "text-indigo-700 dark:text-indigo-300")}>
              <span className="font-semibold">{isParallel ? `parallel fan-out ⊗ ×${depthK}` : `sequential tiers k = 1→${depthK}`}</span>
              <span className="text-[9.5px] opacity-80">
                {isParallel ? "simultaneous copies" : (node.loopInfo?.feedbackLabel ?? "causal k → k+1")}
              </span>
            </div>
            {samples.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {samples.map((s) => (
                  <span key={s.k} className="inline-flex max-w-[140px] items-center gap-1 rounded bg-background/80 px-1.5 py-px text-[9.5px] text-foreground/85">
                    <span className={cn("size-1.5 shrink-0 rounded-full", s.status === "error" ? "bg-red-500" : s.status === "running" ? "bg-amber-500" : "bg-emerald-500")} />
                    <span className="shrink-0 font-semibold">k={s.k}</span>
                    <span className="truncate opacity-75">{s.txt}</span>
                  </span>
                ))}
                {depthK > samples.length && <span className="px-1 text-[9.5px] text-muted-foreground">+{depthK - samples.length} more</span>}
              </div>
            )}
          </div>
        )
      })()}

      {/* Sys2 (llm_query / models.complete): response-first hero + thinking + stop-reason + tok/s + secondary prompt */}
      {sys2 && (() => {
        const tokSec = !sys2.streaming && sys2.outputTokens && ms && ms >= 50 ? Math.round((sys2.outputTokens / (ms / 1000))) : undefined
        const truncated = sys2.stopReason === "length"
        const inTok = sys2.inputTokens ?? 0
        const outTok = sys2.outputTokens ?? 0
        const totTok = inTok + outTok
        const outFrac = totTok > 0 ? Math.max(0.06, Math.min(0.94, outTok / totTok)) : 0
        const answerText = sys2.streaming ? cleanTail(sys2.liveTail, 380) : sys2.outputPreview
        const thinkText = sys2.streaming ? cleanTail(sys2.liveThinkingTail, 260) : sys2.thinkingPreview
        return (
          <div className="mt-2 space-y-1.5">
            {/* Telemetry row: model · tokens · tok/s · cost · stopReason */}
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
              <span className="rounded bg-emerald-500/12 px-1.5 py-px font-medium text-emerald-700 dark:text-emerald-300">
                {sys2.model}
              </span>
              {sys2.streaming ? (
                <span className="tabular-nums text-foreground/85">
                  {sys2.liveThinkingChars ? `think ${sys2.liveThinkingChars.toLocaleString()}c · ` : ""}
                  {`${(sys2.liveChars ?? 0).toLocaleString()} chars`}
                </span>
              ) : (
                <>
                  {totTok > 0 && <span className="tabular-nums">{fmtTok(inTok)} → {fmtTok(outTok)}</span>}
                  {tokSec ? <span className="tabular-nums text-foreground/75">{tokSec} tok/s</span> : null}
                  {sys2.costUsd ? <span className="tabular-nums">{fmtUsd(sys2.costUsd)}</span> : null}
                </>
              )}
              {sys2.json && <span className="rounded bg-muted px-1 py-px text-[9px]">JSON</span>}
              {sys2.reasoning && <span className="rounded bg-muted px-1 py-px text-[9px]">{sys2.reasoning}</span>}
              {truncated && (
                <span className="rounded bg-amber-500/15 px-1.5 py-px text-[9.5px] font-medium text-amber-700 dark:text-amber-300">
                  truncated{sys2.maxTokens ? ` · max ${sys2.maxTokens}` : " (length)"}
                </span>
              )}
              {sys2.stopReason && !truncated && sys2.stopReason !== "stop" && (
                <span className="rounded bg-red-500/15 px-1.5 py-px text-[9.5px] text-red-600 dark:text-red-400">{sys2.stopReason}</span>
              )}
            </div>
            {/* Micro input/output token proportion bar */}
            {!sys2.streaming && totTok > 0 && (
              <div className="flex h-[3px] w-full overflow-hidden rounded-full bg-muted/80" title={`${inTok} input tok · ${outTok} output tok`}>
                <div className="h-full bg-foreground/25" style={{ width: `${(1 - outFrac) * 100}%` }} />
                <div className={cn("h-full", truncated ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `${outFrac * 100}%` }} />
              </div>
            )}
            {/* Hero: actual response (or explicit empty-output diagnostic when truncated by thinking) */}
            {answerText ? (
              <div className="rounded border border-border/60 bg-background/85 p-2">
                <div className="mb-1 flex items-center justify-between font-mono text-[9px] uppercase tracking-wide text-emerald-700/80 dark:text-emerald-400/80">
                  <span>{sys2.streaming ? "streaming output" : "response"}</span>
                  {!sys2.streaming && sys2.outputBytes ? <span className="normal-case opacity-75">{fmtBytes(sys2.outputBytes)}</span> : null}
                </div>
                <pre className="max-h-36 overflow-auto font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-words text-foreground/95">
                  {answerText}
                  {sys2.streaming && <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse bg-emerald-500 align-middle" />}
                </pre>
              </div>
            ) : !sys2.streaming && truncated ? (
              <div className="rounded border border-amber-500/35 bg-amber-500/[0.06] px-2 py-1.5 font-mono text-[10px] leading-snug text-amber-800 dark:text-amber-300">
                No visible text emitted — hit <code className="font-semibold">maxTokens{sys2.maxTokens ? ` (${sys2.maxTokens})` : ""}</code> during thinking.
              </div>
            ) : null}
            {/* Thinking trace (live or persisted) */}
            {thinkText && (
              <div className="rounded border border-emerald-500/20 bg-emerald-500/[0.04] px-2 py-1.5">
                <div className="mb-0.5 font-mono text-[9px] uppercase tracking-wide text-muted-foreground/75">thinking</div>
                <pre className="max-h-20 overflow-auto font-mono text-[10px] italic leading-snug whitespace-pre-wrap break-words text-muted-foreground">
                  {thinkText}
                </pre>
              </div>
            )}
            {/* Secondary compact prompt preview */}
            {sys2.promptPreview && (
              <div className="line-clamp-2 rounded bg-muted/40 px-2 py-1 font-mono text-[10px] leading-snug text-muted-foreground/85">
                <span className="mr-1 uppercase text-[9px] opacity-60">prompt</span>
                {sys2.promptPreview}
              </div>
            )}
          </div>
        )
      })()}

      {/* Sys1 fan-out live churn & probability summary */}
      {fan && (
        <div className="mt-2 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] tabular-nums text-muted-foreground">
            <span className="rounded bg-emerald-500/12 px-1.5 py-px font-medium text-emerald-700 dark:text-emerald-300">
              {fan.model}
            </span>
            <span>
              {fan.okCount}/{fan.count} done
            </span>
            {fan.runningCount > 0 && <span className="text-emerald-600 dark:text-emerald-400">{fan.runningCount} active</span>}
            {fan.concurrency > 1 && <span>{fan.concurrency}× par</span>}
            {fan.totalCostUsd > 0 && <span>{fmtUsd(fan.totalCostUsd)}</span>}
          </div>
          {fan.count > 0 && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn("h-full rounded-full bg-emerald-500 transition-all duration-200", fan.runningCount > 0 && "cm-stream-bar")}
                style={{ width: `${Math.max(4, Math.round((fan.okCount / fan.count) * 100))}%` }}
              />
            </div>
          )}
          <div className="space-y-1 pt-0.5">
            {fan.heads.slice(0, 4).map((h) => {
              const summary =
                h.type === "choice"
                  ? Object.entries(h.counts)
                      .sort((a, b) => b[1] - a[1])
                      .slice(0, 3)
                      .map(([k, v]) => `${k} ${Math.round((v / Math.max(1, h.answered)) * 100)}%`)
                      .join(" · ")
                  : h.type === "bool"
                    ? `true ${Math.round((h.trueCount / Math.max(1, h.answered)) * 100)}% · μ=${h.meanBool.toFixed(2)}`
                    : `μ=${h.meanScore.toFixed(2)}/${Math.max(1, h.labels.length - 1)}`
              return (
                <div key={h.id} className="flex items-center justify-between gap-2 rounded bg-muted/45 px-2 py-1 font-mono text-[10px]">
                  <span className="truncate font-medium text-foreground/90">{h.id}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{summary || "pending…"}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* SQL plan preview */}
      {sql && (
        <div className="mt-2 space-y-1">
          <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground">
            <span className="rounded bg-muted px-1.5 py-px">{sql.engine}</span>
            {sql.root.rows !== undefined && <span>{sql.root.rows.toLocaleString()} rows</span>}
            {sql.bytesScanned ? <span>{fmtBytes(sql.bytesScanned)} scanned</span> : null}
          </div>
          <pre className="max-h-32 overflow-auto rounded bg-muted/55 p-2 font-mono text-[10.5px] leading-snug whitespace-pre-wrap break-words text-foreground/85">
            {sql.query.slice(0, 420)}
          </pre>
        </div>
      )}

      {/* Generic tool (bash, tracepress, read, edit, etc.) */}
      {call && !sys2 && !fan && !sql && (
        <div className="mt-2 space-y-1.5">
          {targetOf(call.args, call.subject) && (
            <div className="truncate font-mono text-[10.5px] text-foreground/85">{targetOf(call.args, call.subject)}</div>
          )}
          <pre className="max-h-32 overflow-auto rounded bg-muted/55 p-2 font-mono text-[10.5px] leading-snug whitespace-pre-wrap break-all text-foreground/85">
            {(bashCmd ?? call.args).slice(0, 480)}
          </pre>
          {call.error && (
            <pre className="max-h-20 overflow-auto rounded bg-red-500/10 p-1.5 font-mono text-[10px] whitespace-pre-wrap text-red-500">
              {call.error.slice(0, 260)}
            </pre>
          )}
        </div>
      )}

      {/* Pure JS AST op / loop / gate */}
      {!call && (
        <div className="mt-2 space-y-1.5">
          {(inputs.length > 0 || outputs.length > 0) && (
            <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-muted-foreground">
              {inputs.length > 0 && (
                <span>
                  in: <span className="text-foreground">{inputs.slice(0, 4).join(", ")}</span>
                </span>
              )}
              {outputs.length > 0 && (
                <span>
                  out: <span className="text-foreground">{outputs.slice(0, 4).join(", ")}</span>
                </span>
              )}
              <span className="ml-auto opacity-70">L{node.line}</span>
            </div>
          )}
          <pre className="max-h-36 overflow-auto rounded bg-muted/55 p-2 font-mono text-[10.5px] leading-snug whitespace-pre-wrap break-words text-foreground/90">
            {node.source.slice(0, 520)}
          </pre>
        </div>
      )}

      {/* Footer affordance */}
      <div className="mt-2 flex items-center justify-between border-t border-border/45 pt-1.5 font-mono text-[9.5px] text-muted-foreground/75">
        <span>move away to dismiss</span>
        <span className="font-medium text-foreground/80">click to pin full modal ↗</span>
      </div>
    </div>,
    document.body,
  )
}
