// Rich structured inspectors for drilling into any Codemode circuit item inside a wide Modal:
// tool calls (bash, edit, read, write, sql, sys1, sys2, generic), pure JS AST ops/joins/gates,
// causal upstream/downstream links, script-in-context, and formatted return payloads + images.
import { useEffect, useMemo, useState } from "react"
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, Copy, ExternalLink, FileCode2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { openModal } from "@/lib/modals"
import { computeStepSpend, fmtBytes, fmtMs, fmtUsd, inferEffect, parseArgs, targetOf, typeTag, type CodemodeCall, type CodemodeSummary } from "@/components/CodemodeBox"
import { CodemodeScriptView, loadHljs } from "@/components/CodemodeScriptView"
import { CodemodeIterDeck, extractIterDeckItems } from "@/components/CodemodeIterDeck"
import type { SqlPlan, SqlPlanNode } from "@/components/SqlWiring"
import type { Sys1CallInfo, Sys1Fanout } from "@/components/Sys1Wiring"
import { parseBashSubcircuit } from "@/lib/bash-subcircuit"
import type { DataflowNode, JsDataflowGraph } from "@/lib/js-dataflow"

export type CodemodeResult = {
  isError: boolean
  durationMs?: number
  content: ({ type: "text"; text: string } | { type: "image"; src: string })[]
}

export type CodemodeInspectTarget =
  | { kind: "overview"; initialTab?: "circuit" | "code" | "calls" | "result" }
  /** A loop / compound sub-circuit / stage unpacked into its own stacked circuit layer */
  | { kind: "subgraph"; title: string; subtitle?: string; nodeIds: string[]; focusNodeId?: string }
  | { kind: "node"; nodeId: string; iterIndex?: number }
  | { kind: "call"; callId: number }
  | { kind: "return" }

function CodeHighlight({ code, language, label, maxHeight = "max-h-[420px]" }: { code: string; language: string; label?: string; maxHeight?: string }) {
  const [html, setHtml] = useState<string>()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let live = true
    setHtml(undefined)
    loadHljs().then((hljs) => {
      if (!live) return
      try { setHtml(hljs.highlight(code, { language, ignoreIllegals: true }).value) } catch { setHtml(undefined) }
    })
    return () => { live = false }
  }, [code, language])

  const onCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200) })
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border/60 bg-black/[0.03] dark:bg-white/[0.035]">
      <div className="flex items-center justify-between gap-2 border-b border-border/45 bg-background/60 px-3 py-1 font-mono text-[10.5px] text-muted-foreground">
        <span className="truncate">{label ?? language}</span>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex shrink-0 items-center gap-1 rounded border border-border/60 bg-background/80 px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {copied ? <Check className="size-2.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="size-2.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className={cn("overflow-auto", maxHeight)}>
        {html !== undefined ? (
          <pre className="hljs bg-transparent! p-3 font-mono text-[12px] leading-[1.6] whitespace-pre-wrap break-words" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <pre className="p-3 font-mono text-[12px] leading-[1.6] whitespace-pre-wrap break-words">{code}</pre>
        )}
      </div>
    </div>
  )
}

function InspectorSection({ label, meta, children }: { label: string; meta?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
        <span>{label}</span>
        {meta && <span className="font-mono text-[11px] font-normal tracking-normal normal-case">{meta}</span>}
      </div>
      {children}
    </section>
  )
}

function FilePathButton({ path, range }: { path: string; range?: string }) {
  const short = path.replace(/^\/Users\/[^/]+/, "~")
  return (
    <button
      type="button"
      onClick={() => openModal({ kind: "file", path })}
      className="group inline-flex max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 font-mono text-xs text-foreground transition-colors hover:border-brand/50 hover:bg-muted/80"
      title={`Open ${path} in file viewer`}
    >
      <FileCode2 className="size-3.5 shrink-0 text-muted-foreground group-hover:text-brand-text" />
      <span className="truncate">{short}</span>
      {range && <span className="shrink-0 text-[11px] text-muted-foreground">{range}</span>}
      <ExternalLink className="size-3 shrink-0 text-muted-foreground/70 group-hover:text-foreground" />
    </button>
  )
}

function flattenSqlNodes(root: SqlPlanNode, depth = 0, out: { node: SqlPlanNode; depth: number }[] = []) {
  out.push({ node: root, depth })
  for (const ch of root.children) flattenSqlNodes(ch, depth + 1, out)
  return out
}

function SqlPlanInspector({ plan }: { plan: SqlPlan }) {
  const rows = useMemo(() => flattenSqlNodes(plan.root), [plan.root])
  return (
    <div className="flex flex-col gap-3">
      <CodeHighlight code={plan.query} language="sql" label={`${plan.engine} · ${plan.source === "profile" ? "EXPLAIN ANALYZE" : "SQL AST"}`} />
      <div className="overflow-x-auto rounded-lg border border-border/60">
        <table className="w-full border-collapse font-mono text-xs">
          <thead>
            <tr className="border-b border-border/60 bg-muted/40 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <th className="px-3 py-1.5">Operator</th>
              <th className="px-3 py-1.5">Detail</th>
              <th className="px-3 py-1.5 text-right">Rows</th>
              <th className="px-3 py-1.5 text-right">Time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ node, depth }) => (
              <tr key={node.id} className="border-b border-border/35 last:border-b-0">
                <td className="px-3 py-1.5 whitespace-nowrap">
                  <span style={{ paddingLeft: depth * 14 }} className="inline-flex items-center gap-1.5">
                    <span className="inline-flex min-w-5 justify-center rounded bg-muted px-1 py-px text-[10.5px] font-semibold">
                      {node.sym}
                    </span>
                    <span className="font-medium text-foreground">{node.label}</span>
                  </span>
                </td>
                <td className="max-w-md px-3 py-1.5 text-muted-foreground break-words">{node.detail || "—"}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{node.rows ?? "—"}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-muted-foreground">{node.ms !== undefined ? fmtMs(node.ms) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Sys1SingleInspector({ sys1, args }: { sys1: Sys1CallInfo; args: Record<string, unknown> }) {
  const qIds = Object.keys(sys1.questions)
  const ctx = (args.context ?? {}) as Record<string, unknown>
  const stateJson = ctx.state ? JSON.stringify(ctx.state, null, 2) : undefined

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.04] px-3 py-2 font-mono text-xs">
        <span className="font-semibold text-emerald-700 dark:text-emerald-300">{sys1.model}</span>
        <span>{qIds.length} {qIds.length === 1 ? "question" : "questions"}</span>
        <span>state {fmtBytes(sys1.stateBytes)}</span>
        {sys1.imageCount > 0 && <span>{sys1.imageCount} {sys1.imageCount === 1 ? "image" : "images"}</span>}
        {sys1.inputTokens !== undefined && <span className="tabular-nums">{sys1.inputTokens.toLocaleString()} tok</span>}
        {sys1.costUsd !== undefined && <span className="tabular-nums">${sys1.costUsd.toFixed(5)}</span>}
      </div>

      <div className="flex flex-col gap-3">
        {qIds.map((qid) => {
          const q = sys1.questions[qid]
          const ans = sys1.answers?.[qid]
          const probs = ans?.probabilities
          return (
            <div key={qid} className="rounded-lg border border-border/60 bg-background/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                <div className="flex items-center gap-2 font-mono text-xs">
                  <span className="font-semibold text-foreground">{qid}</span>
                  <span className="rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">{q.type}</span>
                </div>
                {ans && (
                  <span className="font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
                    {ans.choice ?? (ans.score !== undefined ? `score ${ans.score}` : ans.probability !== undefined ? `P(true) ${(ans.probability * 100).toFixed(1)}%` : "—")}
                    {ans.confidence !== undefined && ` · ${(ans.confidence * 100).toFixed(0)}% conf`}
                  </span>
                )}
              </div>
              {q.instructions && <p className="mb-2 text-xs text-muted-foreground">{q.instructions}</p>}
              {probs && Object.keys(probs).length > 0 && (
                <div className="mt-1.5 flex flex-col gap-1.5">
                  {Object.entries(probs)
                    .sort((a, b) => b[1] - a[1])
                    .map(([label, p]) => {
                      const pct = Math.max(0, Math.min(100, p * 100))
                      const chosen = ans?.choice === label
                      return (
                        <div key={label} className="grid grid-cols-[minmax(80px,150px)_1fr_48px] items-center gap-2 font-mono text-[11px]">
                          <span className={cn("truncate", chosen ? "font-semibold text-foreground" : "text-muted-foreground")}>{label}</span>
                          <div className="h-2 overflow-hidden rounded-full bg-muted">
                            <div
                              className={cn("h-full rounded-full", chosen ? "bg-emerald-500" : "bg-foreground/30")}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="text-right tabular-nums text-muted-foreground">{pct.toFixed(1)}%</span>
                        </div>
                      )
                    })}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {stateJson && (
        <InspectorSection label="Input state" meta={fmtBytes(sys1.stateBytes)}>
          <CodeHighlight code={stateJson} language="json" label="state" maxHeight="max-h-72" />
        </InspectorSection>
      )}
    </div>
  )
}

function Sys1FanoutInspector({ fan }: { fan: Sys1Fanout }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.04] px-3 py-2 font-mono text-xs tabular-nums">
        <span className="font-semibold text-emerald-700 dark:text-emerald-300">{fan.model}</span>
        <span>×{fan.count} calls ({fan.okCount} ok{fan.errCount ? `, ${fan.errCount} err` : ""})</span>
        <span>concurrency {fan.concurrency}</span>
        {fan.p50Ms !== undefined && <span>p50 {fmtMs(fan.p50Ms)}</span>}
        {fan.p95Ms !== undefined && <span>p95 {fmtMs(fan.p95Ms)}</span>}
        {fan.totalInputTokens > 0 && <span>{fan.totalInputTokens.toLocaleString()} tok</span>}
        {fan.totalCostUsd > 0 && <span>${fan.totalCostUsd.toFixed(4)}</span>}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {fan.heads.map((h) => (
          <div key={h.id} className="rounded-lg border border-border/60 bg-background/60 p-3">
            <div className="flex items-center justify-between gap-2 pb-1">
              <div className="flex items-center gap-1.5 font-mono text-xs">
                <span className="font-semibold">{h.id}</span>
                <span className="rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground">{h.type}</span>
              </div>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {h.answered} answered{h.uncertainCount ? ` · ${h.uncertainCount} uncertain` : ""}
              </span>
            </div>
            {h.instructions && <p className="mb-2 text-xs text-muted-foreground">{h.instructions}</p>}
            {h.type === "choice" && (
              <div className="flex flex-col gap-1">
                {h.labels.map((lbl) => {
                  const cnt = h.counts[lbl] ?? 0
                  const frac = h.answered > 0 ? (cnt / h.answered) * 100 : 0
                  const meanP = h.meanProbs[lbl]
                  return (
                    <div key={lbl} className="grid grid-cols-[minmax(70px,130px)_1fr_76px] items-center gap-2 font-mono text-[11px]">
                      <span className="truncate text-foreground/85">{lbl}</span>
                      <div className="h-2 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-emerald-500/80" style={{ width: `${frac}%` }} />
                      </div>
                      <span className="text-right tabular-nums text-muted-foreground">
                        {cnt} ({meanP !== undefined ? `${(meanP * 100).toFixed(0)}%` : `${frac.toFixed(0)}%`})
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
            {h.type === "bool" && (
              <div className="font-mono text-xs tabular-nums">
                true: {h.trueCount}/{h.answered} · mean P(true): {(h.meanBool * 100).toFixed(1)}%
              </div>
            )}
            {h.type === "score" && (
              <div className="font-mono text-xs tabular-nums">
                mean score: {h.meanScore.toFixed(2)} · distribution: [{h.scoreCounts.join(", ")}]
              </div>
            )}
            {h.uncertainSamples.length > 0 && (
              <div className="mt-2 border-t border-border/40 pt-2">
                <div className="mb-1 font-mono text-[10px] uppercase tracking-wide text-amber-700 dark:text-amber-300">
                  Uncertain samples
                </div>
                <div className="flex flex-col gap-1 font-mono text-[11px] text-muted-foreground">
                  {h.uncertainSamples.slice(0, 4).map((s, i) => (
                    <div key={i} className="truncate">
                      <span className="text-foreground/85">{s.preview}</span> · {s.summary}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

// Best-effort extractor for partial JSON arguments truncated at 1500 chars by the server telemetry payload.
function parseArgsLenient(raw: string): Record<string, unknown> {
  const exact = parseArgs(raw)
  if (Object.keys(exact).length > 0) return exact
  const out: Record<string, unknown> = {}
  const unesc = (s: string) => s.replace(/\\([nrt"\\])/g, (_, c) => (c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c))
  const kvStr = /"([a-zA-Z0-9_]+)"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/g
  let m: RegExpExecArray | null
  while ((m = kvStr.exec(raw)) !== null) out[m[1]] = unesc(m[2])
  const kvNum = /"([a-zA-Z0-9_]+)"\s*:\s*(-?\d+(?:\.\d+)?|true|false)/g
  while ((m = kvNum.exec(raw)) !== null) {
    if (!(m[1] in out)) out[m[1]] = m[2] === "true" ? true : m[2] === "false" ? false : Number(m[2])
  }
  return out
}

function CallPayloadInspector({ call }: { call: CodemodeCall }) {
  const [showRaw, setShowRaw] = useState(false)
  const parsed = useMemo(() => parseArgsLenient(call.args), [call.args])
  const lowName = call.name.toLowerCase()

  const prettyRaw = useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(call.args), null, 2)
    } catch {
      return call.args
    }
  }, [call.args])

  // Detect embedded Python heredoc inside bash commands
  const bashCommand = lowName === "bash" && typeof parsed.command === "string" ? parsed.command : undefined
  const bashStages = useMemo(() => (bashCommand ? (parseBashSubcircuit(bashCommand) ?? []) : []), [bashCommand])
  const heredocMatch = useMemo(() => {
    if (!bashCommand) return null
    const m = bashCommand.match(/python3?[^\n]*<<\s*['"]?([A-Z0-9_]+)['"]?\n([\s\S]*?)\n\1(?:\s|$)/)
    return m ? { lang: "python", body: m[2] } : null
  }, [bashCommand])

  return (
    <div className="flex flex-col gap-4">
      {call.error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/[0.07] px-3.5 py-2.5 font-mono text-xs text-red-600 dark:text-red-400">
          {call.error}
        </div>
      )}

      {/* BASH */}
      {bashCommand && (
        <div className="flex flex-col gap-3">
          {(parsed.timeout !== undefined || parsed.cwd !== undefined) && (
            <div className="flex flex-wrap gap-2 font-mono text-[11px] text-muted-foreground">
              {parsed.timeout !== undefined && <span className="rounded bg-muted px-2 py-0.5">timeout {String(parsed.timeout)}s</span>}
              {typeof parsed.cwd === "string" && <span className="rounded bg-muted px-2 py-0.5">cwd {parsed.cwd}</span>}
            </div>
          )}
          <CodeHighlight code={bashCommand} language="bash" label="shell command" />
          {heredocMatch && (
            <InspectorSection label="Embedded Python heredoc">
              <CodeHighlight code={heredocMatch.body} language="python" label="python3" />
            </InspectorSection>
          )}
          {bashStages.length > 0 && (
            <InspectorSection label="Decomposed shell stages" meta={`${bashStages.length} stages`}>
              <div className="flex flex-col gap-1.5">
                {bashStages.map((st, idx) => (
                  <div key={idx} className="flex items-baseline gap-2 rounded-md border border-border/50 bg-muted/25 px-3 py-1.5 font-mono text-xs">
                    <span className="inline-flex min-w-5 justify-center rounded bg-muted px-1 py-px text-[10.5px] font-semibold">
                      {st.sym}
                    </span>
                    <span className="shrink-0 font-medium text-foreground">{st.opLabel}</span>
                    <span className="min-w-0 flex-1 break-all text-muted-foreground">{st.detail || st.source}</span>
                  </div>
                ))}
              </div>
            </InspectorSection>
          )}
        </div>
      )}

      {/* SQL */}
      {call.sqlPlan && <SqlPlanInspector plan={call.sqlPlan} />}

      {/* SYS1 */}
      {call.sys1Fanout && <Sys1FanoutInspector fan={call.sys1Fanout} />}
      {!call.sys1Fanout && call.sys1 && <Sys1SingleInspector sys1={call.sys1} args={parsed} />}

      {/* SYS2 */}
      {call.sys2 && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.04] px-3 py-2 font-mono text-xs tabular-nums">
            <span className="font-semibold text-emerald-700 dark:text-emerald-300">{call.sys2.model}</span>
            {call.sys2.reasoning && <span>reasoning: {call.sys2.reasoning}</span>}
            {call.sys2.json && <span>json</span>}
            {call.sys2.inputTokens !== undefined && <span>{call.sys2.inputTokens.toLocaleString()} in</span>}
            {call.sys2.outputTokens !== undefined && <span>{call.sys2.outputTokens.toLocaleString()} out</span>}
            {call.sys2.costUsd !== undefined && <span>${call.sys2.costUsd.toFixed(4)}</span>}
            {call.sys2.stopReason && <span className="text-muted-foreground">{call.sys2.stopReason}</span>}
          </div>
          {typeof parsed.system === "string" && parsed.system && (
            <InspectorSection label="System prompt">
              <CodeHighlight code={parsed.system} language="markdown" label="system" maxHeight="max-h-56" />
            </InspectorSection>
          )}
          {typeof parsed.prompt === "string" && parsed.prompt && (
            <InspectorSection label="Prompt" meta={fmtBytes(call.sys2.promptBytes)}>
              <CodeHighlight code={parsed.prompt} language="markdown" label="prompt" maxHeight="max-h-80" />
            </InspectorSection>
          )}
        </div>
      )}

      {/* EDIT */}
      {lowName === "edit" && typeof parsed.path === "string" && (
        <div className="flex flex-col gap-3">
          <div>
            <FilePathButton path={parsed.path} />
          </div>
          {Array.isArray(parsed.edits) &&
            (parsed.edits as { oldText?: string; newText?: string }[]).map((ed, idx) => (
              <div key={idx} className="overflow-hidden rounded-lg border border-border/60 font-mono text-xs">
                <div className="border-b border-border/50 bg-muted/35 px-3 py-1 text-[10.5px] text-muted-foreground">
                  Edit #{idx + 1}
                </div>
                {typeof ed.oldText === "string" && (
                  <pre className="overflow-x-auto border-b border-border/40 bg-red-500/[0.06] p-3 leading-relaxed whitespace-pre-wrap break-words text-red-700 dark:text-red-300">
                    {ed.oldText}
                  </pre>
                )}
                {typeof ed.newText === "string" && (
                  <pre className="overflow-x-auto bg-emerald-500/[0.06] p-3 leading-relaxed whitespace-pre-wrap break-words text-emerald-800 dark:text-emerald-300">
                    {ed.newText}
                  </pre>
                )}
              </div>
            ))}
        </div>
      )}

      {/* READ / WRITE */}
      {(lowName === "read" || lowName === "write") && typeof parsed.path === "string" && (
        <div className="flex flex-col gap-3">
          <div>
            <FilePathButton
              path={parsed.path}
              range={
                parsed.offset !== undefined || parsed.limit !== undefined
                  ? `L${parsed.offset ?? 1}${parsed.limit !== undefined ? ` +${parsed.limit}` : ""}`
                  : undefined
              }
            />
          </div>
          {lowName === "write" && typeof parsed.content === "string" && (
            <CodeHighlight code={parsed.content} language={guessLang(parsed.path)} label={parsed.path.split("/").pop()} />
          )}
        </div>
      )}

      {/* GENERIC / OTHER PARAMETERS */}
      {!bashCommand && !call.sqlPlan && !call.sys1 && !call.sys1Fanout && !call.sys2 && lowName !== "edit" && lowName !== "read" && lowName !== "write" && (
        <div className="flex flex-col gap-2">
          {Object.keys(parsed).length > 0 ? (
            <div className="grid gap-2">
              {Object.entries(parsed).map(([k, v]) => {
                const isStr = typeof v === "string"
                const multiline = isStr && (v.includes("\n") || v.length > 100)
                const isPath = isStr && (k === "path" || k === "out" || k === "file") && v.startsWith("/")
                const lang =
                  k === "script" && lowName === "tracepress"
                    ? "python"
                    : k === "query"
                      ? "sql"
                      : k === "command"
                        ? "bash"
                        : k === "code"
                          ? "javascript"
                          : "plaintext"
                return (
                  <div key={k} className="rounded-lg border border-border/55 bg-muted/20 p-2.5">
                    <div className="mb-1 font-mono text-[10.5px] font-medium text-muted-foreground">{k}</div>
                    {isPath ? (
                      <FilePathButton path={v} />
                    ) : isStr && !multiline ? (
                      <div className="font-mono text-xs break-all text-foreground">{v}</div>
                    ) : (
                      <CodeHighlight
                        code={isStr ? v : JSON.stringify(v, null, 2)}
                        language={isStr ? lang : "json"}
                        label={k}
                        maxHeight="max-h-72"
                      />
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <CodeHighlight code={prettyRaw} language="json" label="arguments" />
          )}
        </div>
      )}

      {/* Collapsible raw JSON toggle (always accessible) */}
      <div>
        <button
          type="button"
          onClick={() => setShowRaw((v) => !v)}
          className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {showRaw ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
          Raw arguments JSON
        </button>
        {showRaw && (
          <div className="mt-2">
            <CodeHighlight code={prettyRaw} language="json" label="raw arguments" maxHeight="max-h-72" />
          </div>
        )}
      </div>
    </div>
  )
}

function guessLang(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase()
  if (ext === "ts" || ext === "tsx") return "typescript"
  if (ext === "js" || ext === "jsx" || ext === "mjs") return "javascript"
  if (ext === "py") return "python"
  if (ext === "sql") return "sql"
  if (ext === "sh" || ext === "bash" || ext === "zsh") return "bash"
  if (ext === "json") return "json"
  if (ext === "md") return "markdown"
  if (ext === "css") return "css"
  if (ext === "html") return "xml"
  return "plaintext"
}

function ZoomImage({ src }: { src: string }) {
  const [zoomed, setZoomed] = useState(false)
  return (
    <div className={cn("w-fit max-w-full rounded-lg border border-border/60", zoomed && "max-h-[75vh] overflow-auto overscroll-contain")}>
      <img
        src={src}
        alt=""
        onClick={() => setZoomed((z) => !z)}
        title={zoomed ? "Fit" : "Full size"}
        className={cn("block rounded-lg", zoomed ? "max-w-none cursor-zoom-out" : "max-w-full cursor-zoom-in")}
      />
    </div>
  )
}

export function ReturnPayloadView({
  result,
  summary,
  calls,
  graph,
  onDrill,
}: {
  result?: CodemodeResult
  summary?: CodemodeSummary
  calls?: CodemodeCall[]
  graph?: JsDataflowGraph
  onDrill?: (target: CodemodeInspectTarget) => void
}) {
  const rawText = useMemo(
    () => result?.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n") ?? "",
    [result],
  )
  const images = useMemo(
    () => result?.content.flatMap((c) => (c.type === "image" ? [c.src] : [])) ?? [],
    [result],
  )

  // Extract formatted JSON payload if the codemode runner output wraps "Output:\n\n{...}"
  const { metaHeader, formattedBody, bodyLang, parsedObj } = useMemo(() => {
    const parseCandidate = (s: string) => {
      try {
        const val = JSON.parse(s)
        const obj = val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : undefined
        return { formatted: JSON.stringify(val, null, 2), obj }
      } catch {
        return null
      }
    }
    const outIdx = rawText.indexOf("Output:\n")
    if (outIdx >= 0) {
      let head = rawText.slice(0, outIdx).trim()
      let tail = rawText.slice(outIdx + "Output:\n".length).trim()
      const warnMatch = tail.match(/^(Warning:[^\n]+(?:\nTotal output lines:[^\n]+)?)\s*\n+([\s\S]*)$/)
      if (warnMatch) {
        head = [head, warnMatch[1]].filter(Boolean).join("\n")
        tail = warnMatch[2].trim()
      }
      if (tail.startsWith("{") || tail.startsWith("[")) {
        const hit = parseCandidate(tail)
        if (hit) return { metaHeader: head, formattedBody: hit.formatted, bodyLang: "json", parsedObj: hit.obj }
        return { metaHeader: head, formattedBody: tail, bodyLang: "json", parsedObj: undefined }
      }
      return { metaHeader: head, formattedBody: tail, bodyLang: "plaintext", parsedObj: undefined }
    }
    const trimmed = rawText.trim()
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      const hit = parseCandidate(trimmed)
      if (hit) return { metaHeader: "", formattedBody: hit.formatted, bodyLang: "json", parsedObj: hit.obj }
    }
    return { metaHeader: "", formattedBody: rawText, bodyLang: "plaintext", parsedObj: undefined }
  }, [rawText])

  const hasRichFields = useMemo(
    () => !!parsedObj && Object.values(parsedObj).some((v) => typeof v === "string" && (v.includes("\n") || v.length > 100)),
    [parsedObj],
  )
  const [viewMode, setViewMode] = useState<"fields" | "json">(() => (hasRichFields ? "fields" : "json"))
  useEffect(() => {
    setViewMode(hasRichFields ? "fields" : "json")
  }, [hasRichFields])

  const nodeById = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.id, n])), [graph])

  return (
    <div className="flex flex-col gap-5">
      {summary && (() => {
        const spend = computeStepSpend(summary, calls)
        return (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/[0.04] px-3.5 py-2.5 font-mono text-xs tabular-nums">
            <span className="font-semibold text-emerald-700 dark:text-emerald-300">
              {summary.outBytes > 0 ? `${fmtBytes(summary.outBytes)} in code` : "pure compute"}
            </span>
            <span className="text-muted-foreground">→</span>
            <span className="font-semibold text-foreground">{fmtBytes(summary.inBytes)} to root</span>
            <span className="text-[11px] text-muted-foreground">
              model {fmtUsd(spend.modelCostUsd)} · machine {fmtUsd(spend.machineCostUsd)} ({spend.machineLabel})
            </span>
            {summary.wallMs !== undefined && <span className="ml-auto text-muted-foreground">{fmtMs(summary.wallMs)}</span>}
          </div>
        )
      })()}

      {graph && graph.returns.length > 0 && onDrill && (
        <InspectorSection label="Returned bindings" meta={`${graph.returns.length} ${graph.returns.length === 1 ? "wire" : "wires"}`}>
          <div className="flex flex-wrap gap-1.5">
            {graph.returns.map((r, idx) => {
              const src = nodeById.get(r.from)
              if (!src) return null
              return (
                <button
                  key={`${r.from}_${idx}`}
                  type="button"
                  onClick={() => onDrill({ kind: "node", nodeId: src.id })}
                  className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 font-mono text-xs transition-colors hover:border-emerald-500/50 hover:bg-muted/80"
                >
                  <span className="text-muted-foreground">{r.key ? `${r.key}:` : "←"}</span>
                  <span className="font-medium text-foreground">{src.varName || src.opLabel}</span>
                  {r.prop && <span className="text-muted-foreground">.{r.prop}</span>}
                  <span className="text-[10px] text-muted-foreground">L{src.line}</span>
                </button>
              )
            })}
          </div>
        </InspectorSection>
      )}

      {!result && (
        <div className="rounded-lg border border-border/60 bg-muted/30 px-4 py-6 text-center font-mono text-xs text-muted-foreground animate-pulse">
          Script is still running…
        </div>
      )}

      {result && (
        <InspectorSection
          label={result.isError ? "Script error" : "Return output"}
          meta={
            <span className="inline-flex items-center gap-2">
              <span>
                {[
                  result.isError ? "error" : "ok",
                  result.durationMs !== undefined ? fmtMs(result.durationMs) : "",
                  rawText ? fmtBytes(rawText.length) : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {parsedObj && Object.keys(parsedObj).length > 0 && (
                <span className="inline-flex rounded border border-border/60 bg-muted/35 p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setViewMode("fields")}
                    className={cn(
                      "rounded px-1.5 py-px transition-colors",
                      viewMode === "fields" ? "bg-background font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    Fields
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("json")}
                    className={cn(
                      "rounded px-1.5 py-px transition-colors",
                      viewMode === "json" ? "bg-background font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    JSON
                  </button>
                </span>
              )}
            </span>
          }
        >
          {metaHeader && (
            <div className="rounded-md bg-muted/40 px-3 py-1.5 font-mono text-[11px] text-muted-foreground whitespace-pre-wrap">
              {metaHeader}
            </div>
          )}
          {parsedObj && viewMode === "fields" ? (
            <div className="flex flex-col gap-2.5">
              {Object.entries(parsedObj).map(([k, v]) => {
                const isStr = typeof v === "string"
                const multiline = isStr && (v.includes("\n") || v.length > 90)
                return (
                  <div key={k} className="rounded-lg border border-border/55 bg-background/60 p-3">
                    <div className="mb-1.5 flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="font-semibold text-foreground">{k}</span>
                      <span className="text-[10px] text-muted-foreground">
                        {isStr ? `${fmtBytes(v.length)} · ${v.split("\n").length}L` : typeof v}
                      </span>
                    </div>
                    {isStr && !multiline ? (
                      <div className="font-mono text-xs break-words text-foreground/90">{v}</div>
                    ) : isStr ? (
                      <CodeHighlight code={v} language="plaintext" label={k} maxHeight="max-h-72" />
                    ) : typeof v === "number" || typeof v === "boolean" || v === null ? (
                      <div className="font-mono text-xs text-emerald-700 dark:text-emerald-300">{String(v)}</div>
                    ) : (
                      <CodeHighlight code={JSON.stringify(v, null, 2)} language="json" label={k} maxHeight="max-h-72" />
                    )}
                  </div>
                )
              })}
            </div>
          ) : formattedBody ? (
            <CodeHighlight code={formattedBody} language={bodyLang} label={bodyLang === "json" ? "return value (formatted JSON)" : "output"} maxHeight="max-h-[58vh]" />
          ) : (
            !images.length && <div className="font-mono text-xs text-muted-foreground">No text output.</div>
          )}
          {images.length > 0 && (
            <div className="flex flex-col gap-3 pt-1">
              {images.map((src, i) => (
                <ZoomImage key={i} src={src} />
              ))}
            </div>
          )}
        </InspectorSection>
      )}
    </div>
  )
}

export function CodemodeNodeInspector({
  node,
  call,
  code,
  graph,
  summary,
  initialIter,
  onDrill,
}: {
  node?: DataflowNode
  call?: CodemodeCall
  code: string
  graph?: JsDataflowGraph
  summary?: CodemodeSummary
  initialIter?: number
  onDrill: (target: CodemodeInspectTarget) => void
}) {
  const iterItems = useMemo(() => extractIterDeckItems(node), [node])
  const [selectedK, setSelectedK] = useState<number | null>(() =>
    initialIter && iterItems.some((it) => it.k === initialIter) ? initialIter : null,
  )
  useEffect(() => {
    setSelectedK(initialIter && iterItems.some((it) => it.k === initialIter) ? initialIter : null)
  }, [node?.id, initialIter, iterItems])
  const activeIterCall = selectedK !== null ? iterItems.find((it) => it.k === selectedK)?.call : undefined
  const effectiveCall = activeIterCall ?? call ?? node?.call
  const eff = effectiveCall ? inferEffect(effectiveCall) : undefined
  const ms =
    effectiveCall?.durationMs ??
    (effectiveCall?.start !== undefined && effectiveCall?.end !== undefined ? effectiveCall.end - effectiveCall.start : undefined)
  const sharePct =
    ms !== undefined && summary?.wallMs && summary.wallMs > 0 ? Math.min(100, Math.round((ms / summary.wallMs) * 100)) : undefined
  const offsetStart =
    effectiveCall?.start !== undefined && summary?.t0 !== undefined ? Math.max(0, effectiveCall.start - summary.t0) : undefined

  // Upstream and downstream neighbors in the dataflow DAG
  const { upstream, downstream, feedsReturn } = useMemo(() => {
    if (!graph || !node) return { upstream: [] as { node: DataflowNode; label?: string }[], downstream: [] as { node: DataflowNode; label?: string }[], feedsReturn: [] as string[] }
    const byId = new Map(graph.nodes.map((n) => [n.id, n]))
    const up: { node: DataflowNode; label?: string }[] = []
    const down: { node: DataflowNode; label?: string }[] = []
    const seenUp = new Set<string>()
    const seenDown = new Set<string>()
    for (const e of graph.edges) {
      if (e.to === node.id && !seenUp.has(e.from)) {
        const src = byId.get(e.from)
        if (src) {
          seenUp.add(e.from)
          up.push({ node: src, label: e.label })
        }
      }
      if (e.from === node.id && !seenDown.has(e.to)) {
        const dst = byId.get(e.to)
        if (dst) {
          seenDown.add(e.to)
          down.push({ node: dst, label: e.label })
        }
      }
    }
    const retKeys = graph.returns.filter((r) => r.from === node.id).map((r) => (r.key ? `return.${r.key}` : "return"))
    return { upstream: up, downstream: down, feedsReturn: retKeys }
  }, [graph, node])

  const bad = effectiveCall?.status === "error"
  const running = effectiveCall?.status === "running" || effectiveCall?.status === "parked"

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-5 pt-5 pb-12 max-sm:px-3.5">
      {/* 1. Compact Tufte telemetry & identity strip */}
      <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/25 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
          {node && (
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-muted px-1.5 font-semibold text-foreground">
              {node.sym}
            </span>
          )}
          {effectiveCall && (
            <>
              <span className="font-semibold text-foreground">{effectiveCall.name}</span>
              <span className="rounded bg-muted px-1.5 py-px text-[10.5px] text-muted-foreground">{typeTag(effectiveCall)}</span>
              {eff && <span className="text-[11px] text-muted-foreground">{eff}</span>}
              <span
                className={cn(
                  "rounded px-1.5 py-px text-[10.5px] font-medium",
                  bad
                    ? "bg-red-500/15 text-red-600 dark:text-red-400"
                    : running
                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                      : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
                )}
              >
                {effectiveCall.status}
              </span>
            </>
          )}
          {!effectiveCall && node && (
            <>
              <span className="font-semibold text-foreground">{node.varName || node.opLabel}</span>
              <span className="rounded bg-muted px-1.5 py-px text-[10.5px] text-muted-foreground">{node.opLabel}</span>
              <span className="text-[11px] text-muted-foreground">{node.kind} · 0 ms (in-memory)</span>
            </>
          )}
          {node?.varName && effectiveCall && (
            <span className="rounded border border-border/60 bg-background/80 px-1.5 py-px text-[10.5px] text-foreground/85">
              const {node.varName}
            </span>
          )}
          <span className="ml-auto flex flex-wrap items-center gap-2.5 tabular-nums text-muted-foreground">
            {node?.line ? <span>L{node.line}</span> : null}
            {offsetStart !== undefined && <span>+{fmtMs(offsetStart)}</span>}
            {ms !== undefined && <span className="font-semibold text-foreground">{fmtMs(ms)}{sharePct !== undefined ? ` (${sharePct}%)` : ""}</span>}
            {effectiveCall?.outputBytes ? <span>{fmtBytes(effectiveCall.outputBytes)}</span> : null}
          </span>
        </div>

        {sharePct !== undefined && (
          <div className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
            <div
              className={cn("h-full rounded-full", bad ? "bg-red-500" : eff === "model" ? "bg-emerald-500" : "bg-foreground/70")}
              style={{ width: `${Math.max(2, sharePct)}%` }}
            />
          </div>
        )}

        {(node?.detail || (effectiveCall && targetOf(effectiveCall.args, effectiveCall.subject))) && (
          <div className="font-mono text-[11.5px] break-all text-muted-foreground">
            {effectiveCall ? targetOf(effectiveCall.args, effectiveCall.subject) : node?.detail}
          </div>
        )}
      </div>

      {/* 1b. Iteration Depth Inspector (k = 1..K) for stacked batches, Sys1 fan-outs, and loops */}
      {iterItems.length >= 2 && (
        <CodemodeIterDeck
          items={iterItems}
          selectedK={selectedK}
          onSelectK={setSelectedK}
          onSelectCall={(c) => onDrill({ kind: "call", callId: c.id })}
        />
      )}

      {/* 2. Causal Dataflow Neighborhood (click any upstream/downstream node to drill progressively) */}
      {(upstream.length > 0 || downstream.length > 0 || feedsReturn.length > 0) && (
        <InspectorSection label="Dataflow neighborhood" meta="click any connected node to drill in">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5 rounded-lg border border-border/55 bg-background/60 p-3">
              <div className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                <ArrowLeft className="size-3" />
                Inputs ({upstream.length})
              </div>
              {upstream.length === 0 ? (
                <span className="font-mono text-xs text-muted-foreground/70">script entry (root)</span>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {upstream.map(({ node: u, label }) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => onDrill({ kind: "node", nodeId: u.id })}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 font-mono text-xs transition-colors hover:border-cyan-500/55 hover:bg-muted/80"
                    >
                      <span className="text-muted-foreground">{u.sym}</span>
                      <span className="font-medium text-foreground">{u.varName || u.toolName || u.opLabel}</span>
                      {label && <span className="text-[10px] text-muted-foreground">({label})</span>}
                      <span className="text-[10px] text-muted-foreground/75">L{u.line}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1.5 rounded-lg border border-border/55 bg-background/60 p-3">
              <div className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                <ArrowRight className="size-3" />
                Consumers ({downstream.length + feedsReturn.length})
              </div>
              {downstream.length === 0 && feedsReturn.length === 0 ? (
                <span className="font-mono text-xs text-muted-foreground/70">terminal side-effect</span>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {downstream.map(({ node: d, label }) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => onDrill({ kind: "node", nodeId: d.id })}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2 py-1 font-mono text-xs transition-colors hover:border-cyan-500/55 hover:bg-muted/80"
                    >
                      <span className="text-muted-foreground">{d.sym}</span>
                      <span className="font-medium text-foreground">{d.varName || d.toolName || d.opLabel}</span>
                      {label && <span className="text-[10px] text-muted-foreground">({label})</span>}
                      <span className="text-[10px] text-muted-foreground/75">L{d.line}</span>
                    </button>
                  ))}
                  {feedsReturn.map((rk, i) => (
                    <button
                      key={`ret_${i}`}
                      type="button"
                      onClick={() => onDrill({ kind: "return" })}
                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/45 bg-emerald-500/10 px-2 py-1 font-mono text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 dark:text-emerald-300"
                    >
                      {rk}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </InspectorSection>
      )}

      {/* 3. Code in Script (always visible & expandable to full script) */}
      {code && (
        <InspectorSection label="Code in script" meta={node?.line ? `line ${node.line}` : undefined}>
          <CodemodeScriptView
            code={code}
            graph={graph}
            focusLine={node?.line}
            focusNodeId={node?.id}
            onSelectNode={(n) => onDrill({ kind: "node", nodeId: n.id })}
            contextRadius={7}
            className="max-h-[420px]"
          />
        </InspectorSection>
      )}

      {/* 4. Embedded SQL plan & isolated expression (for pure / unpacked AST nodes) */}
      {!effectiveCall && node?.sqlPlan && (
        <InspectorSection label="Embedded SQL plan" meta={node.sqlPlan.engine}>
          <SqlPlanInspector plan={node.sqlPlan} />
        </InspectorSection>
      )}
      {!effectiveCall && node?.source && (
        <InspectorSection label="Operation expression" meta={`${node.opClass} · ${node.opLabel}`}>
          <CodeHighlight
            code={node.source}
            language={node.sqlPlan ? "sql" : node.id.includes("_sub_") ? "python" : "javascript"}
            label={node.varName ? `${node.varName} = …` : node.opLabel}
          />
        </InspectorSection>
      )}

      {/* 5. Structured Tool Call Arguments & Decomposition */}
      {effectiveCall && (
        <InspectorSection label="Call details" meta={`#${effectiveCall.id} · ${effectiveCall.name}`}>
          <CallPayloadInspector call={effectiveCall} />
        </InspectorSection>
      )}
    </div>
  )
}
