// Line-numbered, syntax-highlighted JavaScript viewer for Codemode modals.
// Annotates lines that correspond to AST dataflow nodes (tool calls, pure ops, joins, gates, return),
// cross-highlights hovered nodes bidirectionally with the wiring diagram, and clicks through to drill-in modals.
import { useEffect, useMemo, useRef, useState } from "react"
import { Check, Copy, Maximize2, Minimize2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { fmtBytes, fmtMs, inferEffect } from "@/components/CodemodeBox"
import type { DataflowNode, JsDataflowGraph } from "@/lib/js-dataflow"

let hljsPromise: Promise<typeof import("highlight.js/lib/common").default> | undefined
export const loadHljs = () => (hljsPromise ??= import("highlight.js/lib/common").then((m) => m.default))

// Splits highlight.js HTML into self-contained per-line HTML strings by closing and reopening
// open <span ...> tags across line breaks (so multiline strings and comments highlight cleanly per row).
export function splitHighlightedLines(html: string): string[] {
  const rawLines = html.split("\n")
  const out: string[] = []
  const stack: string[] = []
  const tagRe = /<\/?span\b[^>]*>/g
  for (const line of rawLines) {
    const prefix = stack.join("")
    let m: RegExpExecArray | null
    tagRe.lastIndex = 0
    while ((m = tagRe.exec(line)) !== null) {
      if (m[0].startsWith("</")) stack.pop()
      else stack.push(m[0])
    }
    const suffix = "</span>".repeat(stack.length)
    out.push(prefix + line + suffix)
  }
  return out
}

export function useHighlightedLines(code: string, language = "javascript"): string[] | undefined {
  const [lines, setLines] = useState<string[]>()
  useEffect(() => {
    let live = true
    setLines(undefined)
    loadHljs().then((hljs) => {
      if (!live) return
      try {
        const html = hljs.highlight(code, { language, ignoreIllegals: true }).value
        setLines(splitHighlightedLines(html))
      } catch {
        setLines(undefined)
      }
    })
    return () => {
      live = false
    }
  }, [code, language])
  return lines
}

function nodePillMeta(n: DataflowNode): { label: string; tone: string } {
  if (n.kind === "tool" && n.call) {
    const eff = inferEffect(n.call)
    const bad = n.call.status === "error"
    const ms = n.call.durationMs ?? (n.call.start !== undefined && n.call.end !== undefined ? n.call.end - n.call.start : undefined)
    const bits = [
      n.call.name,
      n.batchCount && n.batchCount > 1 ? `×${n.batchCount}` : "",
      fmtMs(ms),
      n.call.outputBytes ? fmtBytes(n.call.outputBytes) : "",
    ].filter(Boolean)
    const glyph = bad ? "✕" : eff === "write" ? "●" : eff === "model" ? "◆" : "○"
    const tone = bad
      ? "border-red-500/45 bg-red-500/12 text-red-600 dark:text-red-400"
      : eff === "model"
        ? "border-emerald-500/45 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
        : eff === "write"
          ? "border-foreground/30 bg-foreground/8 text-foreground"
          : "border-border/80 bg-muted/70 text-muted-foreground"
    return { label: `${glyph} ${bits.join(" · ")}`, tone }
  }
  const bits = [n.sym, n.varName || n.opLabel, n.varName && n.opLabel && n.opLabel !== n.varName ? n.opLabel : ""].filter(Boolean)
  const tone =
    n.kind === "join" || n.kind === "gate"
      ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
      : n.kind === "loop"
        ? "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300"
        : "border-sky-500/35 bg-sky-500/8 text-sky-700 dark:text-sky-300"
  return { label: bits.join(" "), tone }
}

export function CodemodeScriptView({
  code,
  graph,
  focusLine,
  focusNodeId,
  hoveredNodeId,
  onHoverNode,
  onSelectNode,
  contextRadius,
  title,
  className,
}: {
  code: string
  graph?: JsDataflowGraph
  /** 1-based line number to highlight and scroll into view */
  focusLine?: number
  /** Specific node id currently inspected */
  focusNodeId?: string
  /** Externally hovered node id (e.g. from wiring diagram) */
  hoveredNodeId?: string | null
  onHoverNode?: (id: string | null) => void
  onSelectNode?: (node: DataflowNode) => void
  /** When set, shows focusLine +/- contextRadius lines with an inline toggle to expand the full script */
  contextRadius?: number
  title?: string
  className?: string
}) {
  const cleanCode = useMemo(() => code.replace(/\n$/, ""), [code])
  const rawLines = useMemo(() => cleanCode.split("\n"), [cleanCode])
  const hiLines = useHighlightedLines(cleanCode, "javascript")
  const [expanded, setExpanded] = useState(false)
  const [wrap, setWrap] = useState(true)
  const [copied, setCopied] = useState(false)
  const focusRowRef = useRef<HTMLDivElement>(null)

  // Map 1-based line numbers -> DataflowNodes defined/invoked on that line
  const nodesByLine = useMemo(() => {
    const map = new Map<number, DataflowNode[]>()
    if (!graph) return map
    for (const n of graph.nodes) {
      if (!n.line || n.line < 1) continue
      const list = map.get(n.line) ?? []
      list.push(n)
      map.set(n.line, list)
    }
    return map
  }, [graph])

  // Compute the line range covered by the focused or hovered node's source snippet
  const nodeLineRange = useMemo(() => {
    const map = new Map<string, [number, number]>()
    if (!graph) return map
    for (const n of graph.nodes) {
      if (!n.line || n.line < 1) continue
      const span = Math.max(1, (n.source?.split("\n").length ?? 1))
      map.set(n.id, [n.line, Math.min(rawLines.length, n.line + span - 1)])
    }
    return map
  }, [graph, rawLines.length])

  const activeRange = useMemo<[number, number] | null>(() => {
    const id = hoveredNodeId || focusNodeId
    if (id && nodeLineRange.has(id)) return nodeLineRange.get(id)!
    if (focusLine && focusLine >= 1) return [focusLine, focusLine]
    return null
  }, [hoveredNodeId, focusNodeId, nodeLineRange, focusLine])

  const isWindowed = contextRadius !== undefined && !expanded && focusLine !== undefined && rawLines.length > contextRadius * 2 + 4
  const startLine = isWindowed ? Math.max(1, focusLine - contextRadius) : 1
  const endLine = isWindowed ? Math.min(rawLines.length, (activeRange ? Math.max(focusLine, activeRange[1]) : focusLine) + contextRadius) : rawLines.length

  useEffect(() => {
    if (!focusLine) return
    focusRowRef.current?.scrollIntoView({ block: "center", behavior: "smooth" })
  }, [focusLine, expanded])

  const onCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
  }

  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-black/[0.025] dark:bg-white/[0.03]", className)}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-background/60 px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-foreground/85">{title ?? "script.js"}</span>
          <span className="tabular-nums text-muted-foreground/75">
            {isWindowed ? `L${startLine}–${endLine} of ${rawLines.length}` : `${rawLines.length} ${rawLines.length === 1 ? "line" : "lines"}`}
          </span>
          {focusLine !== undefined && focusLine > 0 && (
            <span className="rounded bg-emerald-500/12 px-1.5 py-px text-[10px] font-medium text-emerald-700 dark:text-emerald-300 tabular-nums">
              L{focusLine}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setWrap((w) => !w)}
            aria-pressed={wrap}
            className={cn(
              "inline-flex items-center rounded border px-2 py-0.5 text-[10px] transition-colors",
              wrap
                ? "border-foreground/25 bg-foreground/10 font-medium text-foreground"
                : "border-border/60 bg-background/80 text-muted-foreground hover:text-foreground",
            )}
            title="Toggle line wrap"
          >
            Wrap
          </button>
          {contextRadius !== undefined && rawLines.length > contextRadius * 2 + 4 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 rounded border border-border/60 bg-background/80 px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
            >
              {expanded ? <Minimize2 className="size-2.5" /> : <Maximize2 className="size-2.5" />}
              {expanded ? "Context" : `Full script (${rawLines.length}L)`}
            </button>
          )}
          <button
            type="button"
            onClick={onCopy}
            className="inline-flex items-center gap-1 rounded border border-border/60 bg-background/80 px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
            title="Copy full script"
          >
            {copied ? <Check className="size-2.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="size-2.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto font-mono text-[12px] leading-[1.65]">
        <div className={cn("py-1.5", wrap ? "w-full min-w-0" : "min-w-max")}>
          {isWindowed && startLine > 1 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="flex w-full items-center gap-3 px-3 py-1 text-left text-[10.5px] text-muted-foreground/70 transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <span className="w-8 shrink-0 text-right tabular-nums opacity-60">…</span>
              <span>{startLine - 1} earlier {startLine - 1 === 1 ? "line" : "lines"} hidden — click to show full script</span>
            </button>
          )}

          {rawLines.slice(startLine - 1, endLine).map((raw, idx) => {
            const ln = startLine + idx
            const lineNodes = nodesByLine.get(ln)
            const inHovered =
              hoveredNodeId != null &&
              nodeLineRange.has(hoveredNodeId) &&
              ln >= nodeLineRange.get(hoveredNodeId)![0] &&
              ln <= nodeLineRange.get(hoveredNodeId)![1]
            const inFocused =
              !inHovered &&
              focusLine != null &&
              ((focusNodeId && nodeLineRange.has(focusNodeId)
                ? ln >= nodeLineRange.get(focusNodeId)![0] && ln <= nodeLineRange.get(focusNodeId)![1]
                : ln === focusLine))
            const primary = lineNodes?.[0]
            const html = hiLines?.[ln - 1]

            return (
              <div
                key={ln}
                ref={ln === focusLine ? focusRowRef : undefined}
                onMouseEnter={primary && onHoverNode ? () => onHoverNode(primary.id) : undefined}
                onMouseLeave={primary && onHoverNode ? () => onHoverNode(null) : undefined}
                className={cn(
                  "group/line flex flex-wrap items-baseline gap-x-3 gap-y-1 border-l-2 border-transparent px-3 py-[1px] transition-colors",
                  inHovered && "border-l-cyan-500 bg-cyan-500/[0.09] dark:bg-cyan-400/[0.10]",
                  inFocused && "border-l-emerald-500 bg-emerald-500/[0.09] dark:bg-emerald-400/[0.10]",
                  !inHovered && !inFocused && lineNodes && "hover:bg-foreground/[0.035]",
                )}
              >
                <span
                  className={cn(
                    "w-8 shrink-0 select-none text-right text-[10.5px] tabular-nums",
                    inHovered || inFocused ? "font-semibold text-foreground/85" : "text-muted-foreground/45",
                  )}
                >
                  {ln}
                </span>

                <span className={cn("min-w-[min(18rem,calc(100%-3rem))] flex-1", wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre")}>
                  {html !== undefined ? (
                    <span className="hljs bg-transparent! p-0!" dangerouslySetInnerHTML={{ __html: html || "&nbsp;" }} />
                  ) : (
                    raw || " "
                  )}
                </span>

                {lineNodes && lineNodes.length > 0 && (
                  <span className="ml-auto flex flex-wrap items-center gap-1 pl-11 pr-1">
                    {lineNodes.map((n) => {
                      const pill = nodePillMeta(n)
                      const isHot = hoveredNodeId === n.id || focusNodeId === n.id
                      return (
                        <button
                          key={n.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onSelectNode?.(n)
                          }}
                          onMouseEnter={() => onHoverNode?.(n.id)}
                          onMouseLeave={() => onHoverNode?.(null)}
                          title={`Inspect ${n.varName || n.opLabel} (L${n.line})`}
                          className={cn(
                            "inline-flex items-center rounded border px-1.5 py-px font-mono text-[10px] leading-tight transition-all",
                            pill.tone,
                            onSelectNode && "cursor-pointer hover:brightness-110",
                            isHot && "ring-1 ring-cyan-500/70",
                          )}
                        >
                          {pill.label}
                        </button>
                      )
                    })}
                  </span>
                )}
              </div>
            )
          })}

          {isWindowed && endLine < rawLines.length && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="flex w-full items-center gap-3 px-3 py-1 text-left text-[10.5px] text-muted-foreground/70 transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <span className="w-8 shrink-0 text-right tabular-nums opacity-60">…</span>
              <span>{rawLines.length - endLine} later {rawLines.length - endLine === 1 ? "line" : "lines"} hidden — click to show full script</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
