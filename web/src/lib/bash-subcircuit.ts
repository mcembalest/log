// Lightweight shell & embedded-heredoc AST decomposer for Codemode wiring diagrams.
// Expands opaque `tools.bash({ command })` calls into structured monoidal sub-circuit stages:
//   - `for x in a b c; do body; done` -> loop scope (↻ ×N) wired to body pipeline
//   - `cmd1 | cmd2 | cmd3`            -> typed pipe chain (grep/rg -> filter, awk/sed -> map, head/tail -> slice, sort/uniq -> sort, wc -> reduce)
//   - `cmd1 && cmd2`                  -> sequential effect/command stages
//   - `python3 - << 'EOF' ... EOF`    -> embedded Python loop/read/aggregate stages
import type { DataflowNodeKind, PureOpClass } from "@/lib/js-dataflow"

export type SubStage = {
  kind: DataflowNodeKind
  opClass: PureOpClass
  sym: string
  opLabel: string
  detail?: string
  source: string
  edgeKind?: "data" | "control" | "effect"
  edgeLabel?: string
}

/** Extract the raw command string from a runtime `call.args` or JS AST `tools.bash({ command: ... })` slice. */
export function extractBashCommand(argsOrSource: string): string | null {
  const s = argsOrSource.trim()
  if (!s) return null
  // Runtime call.args is often JSON `{"command":"..."}`
  if (s.startsWith("{")) {
    try {
      const parsed = JSON.parse(s) as { command?: unknown }
      if (typeof parsed.command === "string" && parsed.command.trim()) return parsed.command.trim()
    } catch {
      // fall through to JS source extraction
    }
  }
  // JS source literal: command: `...` or "..." or '...'
  const m = s.match(/command\s*:\s*(`([\s\S]*?)`|"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/)
  if (!m) return null
  const raw = m[2] ?? m[3] ?? m[4] ?? ""
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, "\\")
    .trim()
}

/** Quote-aware splitter for single-character (`|`, `;`) or two-character (`&&`) shell delimiters. */
function splitShell(src: string, delim: "|" | "&&" | ";"): string[] {
  const out: string[] = []
  let cur = ""
  let quote: "'" | '"' | null = null
  let parenDepth = 0
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    const next = src[i + 1]
    if (quote) {
      cur += ch
      if (ch === "\\" && quote === '"' && i + 1 < src.length) {
        cur += src[++i]
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === "\\" && i + 1 < src.length) {
      cur += ch + src[++i]
      continue
    }
    if (ch === "(") parenDepth++
    else if (ch === ")" && parenDepth > 0) parenDepth--

    if (parenDepth === 0) {
      if (delim === "&&" && ch === "&" && next === "&") {
        if (cur.trim()) out.push(cur.trim())
        cur = ""
        i++
        continue
      }
      if (delim === "|" && ch === "|" && next !== "|" && src[i - 1] !== "|") {
        if (cur.trim()) out.push(cur.trim())
        cur = ""
        continue
      }
      if (delim === ";" && ch === ";") {
        if (cur.trim()) out.push(cur.trim())
        cur = ""
        continue
      }
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const trunc = (s: string, max = 26) => {
  const clean = s.replace(/\s+/g, " ").trim()
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean
}

function classifyShellCmd(cmd: string): Omit<SubStage, "edgeKind" | "edgeLabel"> {
  const c = cmd.trim()
  const tokens = c.split(/\s+/)
  const bin = (tokens[0] || "").replace(/^.*\//, "")
  const rest = tokens.slice(1).join(" ")

  if (/^(grep|egrep|fgrep|rg|ag)$/.test(bin)) {
    const neg = /\s-v\b/.test(c)
    const patMatch = c.match(/['"]([^'"]{1,32})['"]/) || c.match(/(?:^|\s)([^-'"\s][^\s]{1,24})\s*$/)
    return {
      kind: "transform",
      opClass: "filter",
      sym: "∇",
      opLabel: neg ? `${bin} -v` : bin,
      detail: patMatch ? trunc(patMatch[1], 22) : trunc(rest, 22),
      source: c,
    }
  }
  if (/^(head|tail|sed|cut)$/.test(bin)) {
    const nMatch = c.match(/-n\s+(\d+)/)
    if (bin === "head" || bin === "tail") {
      return {
        kind: "transform",
        opClass: "slice",
        sym: "✂",
        opLabel: nMatch ? `${bin} -n ${nMatch[1]}` : bin,
        detail: undefined,
        source: c,
      }
    }
    return {
      kind: "transform",
      opClass: "map",
      sym: "↦",
      opLabel: bin,
      detail: trunc(rest, 22),
      source: c,
    }
  }
  if (/^(awk|jq|tr|xargs)$/.test(bin)) {
    return {
      kind: "transform",
      opClass: bin === "jq" ? "parse" : "map",
      sym: bin === "jq" ? "{}" : "↦",
      opLabel: bin,
      detail: trunc(rest, 24),
      source: c,
    }
  }
  if (/^(sort|uniq)$/.test(bin)) {
    return {
      kind: "transform",
      opClass: "sort",
      sym: "⇅",
      opLabel: bin,
      detail: rest ? trunc(rest, 18) : undefined,
      source: c,
    }
  }
  if (/^(wc)$/.test(bin)) {
    return {
      kind: "transform",
      opClass: "reduce",
      sym: "Σ",
      opLabel: "wc",
      detail: rest ? trunc(rest, 16) : undefined,
      source: c,
    }
  }
  // Named two-word CLIs (rex capture, git status, bun test, python3 bench/...)
  const sub = tokens[1] && !tokens[1].startsWith("-") ? `${bin} ${tokens[1]}` : bin
  const detailTokens = tokens[1] && !tokens[1].startsWith("-") ? tokens.slice(2).join(" ") : rest
  return {
    kind: "transform",
    opClass: "fn",
    sym: "◆",
    opLabel: trunc(sub, 20),
    detail: detailTokens ? trunc(detailTokens, 24) : undefined,
    source: c,
  }
}

/** Parse a `python3 - << 'EOF' ... EOF` embedded heredoc into concise AST sub-stages. */
function parsePythonHeredoc(cmd: string): SubStage[] | null {
  const m = cmd.match(/python3?[^\n]*<<\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?\s*\n([\s\S]*?)\n\1\b/)
  if (!m) return null
  const body = m[2]
  const stages: SubStage[] = []

  // Detect primary for-loops
  const forRe = /^\s*for\s+([A-Za-z0-9_,\s]+?)\s+in\s+(.+?):/gm
  const forMatches: Array<{ v: string; over: string; line: string }> = []
  let fm: RegExpExecArray | null
  while ((fm = forRe.exec(body)) !== null) {
    forMatches.push({ v: fm[1].trim(), over: fm[2].trim(), line: fm[0].trim() })
    if (forMatches.length >= 2) break
  }

  // Count list items if `for ... in [ ... ]:` spans multiple lines
  let itemCount: number | null = null
  const multiList = body.match(/for\s+[A-Za-z0-9_,\s]+?\s+in\s*\[\s*([\s\S]*?)\s*\]\s*:/)
  if (multiList) {
    const entries = multiList[1].split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
    if (entries.length >= 2) itemCount = entries.length
  }

  if (forMatches.length > 0) {
    const first = forMatches[0]
    const label = itemCount ? `py loop ×${itemCount}` : `py for ${trunc(first.v, 14)}`
    stages.push({
      kind: "loop",
      opClass: "loop",
      sym: "↻",
      opLabel: label,
      detail: itemCount ? `${first.v} (${itemCount} items)` : trunc(first.over, 24),
      source: first.line,
      edgeKind: "control",
    })
  }

  if (/\bjson\.load\b|\bopen\(/.test(body)) {
    stages.push({
      kind: "transform",
      opClass: "parse",
      sym: "{}",
      opLabel: /\bjson\.load\b/.test(body) ? "json.load" : "read",
      detail: "python3",
      source: "json.load(open(...))",
      edgeKind: "data",
    })
  }

  if (/\b(sum|defaultdict|Counter|groupby|sorted|mean|statistics)\b/.test(body)) {
    const ops: string[] = []
    if (/\bsum\(/.test(body)) ops.push("sum")
    if (/\bdefaultdict|Counter\b/.test(body)) ops.push("group")
    if (/\bsorted\(/.test(body)) ops.push("sort")
    stages.push({
      kind: "transform",
      opClass: "reduce",
      sym: "Σ",
      opLabel: ops.length ? ops.join("·") : "aggregate",
      detail: "python3",
      source: body.slice(0, 260),
      edgeKind: "data",
    })
  }

  if (/\burllib\.request|requests\./.test(body)) {
    stages.push({
      kind: "transform",
      opClass: "fn",
      sym: "◆",
      opLabel: "http",
      detail: "python3",
      source: "urllib / http",
      edgeKind: "data",
    })
  }

  return stages.length >= 2 ? stages : null
}

/** Parse a shell `for VAR in ITEMS; do BODY; done` loop into loop scope + body pipeline stages. */
function parseBashForLoop(cmd: string): SubStage[] | null {
  const m = cmd.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([^;]+);\s*do\s+([\s\S]+?);\s*done\s*$/)
  if (!m) return null
  const [, v, itemsRaw, body] = m
  const items = itemsRaw.trim().split(/\s+/).filter(Boolean)
  const stages: SubStage[] = [
    {
      kind: "loop",
      opClass: "loop",
      sym: "↻",
      opLabel: `for ${v} ×${items.length}`,
      detail: trunc(items.join(", "), 26),
      source: `for ${v} in ${itemsRaw.trim()}`,
      edgeKind: "control",
      edgeLabel: `×${items.length}`,
    },
  ]

  // Split body statements on `;`, skip pure header `echo` banners when substantive commands exist
  const bodyStmts = splitShell(body, ";")
  const substantive = bodyStmts.filter((st) => !/^echo\s+["'=]/.test(st.trim()))
  const toExpand = substantive.length > 0 ? substantive : bodyStmts

  for (const st of toExpand.slice(0, 2)) {
    const pipeParts = splitShell(st, "|")
    pipeParts.slice(0, 4).forEach((part, idx) => {
      const cls = classifyShellCmd(part)
      stages.push({
        ...cls,
        edgeKind: idx === 0 && stages.length === 1 ? "control" : "data",
        edgeLabel: idx === 0 && stages.length === 1 ? `$${v}` : "|",
      })
    })
  }
  return stages.length >= 2 ? stages : null
}

/**
 * Decompose a bash command into structured sub-circuit stages when it contains real control/dataflow
 * (a `for` loop, a `|` pipeline, an `&&` chain, or an embedded `python3` heredoc with loops/aggregations).
 * Returns null for simple single commands so flat commands stay compact.
 */
export function parseBashSubcircuit(cmd: string): SubStage[] | null {
  const trimmed = cmd.trim()
  if (!trimmed) return null

  // 1. Embedded Python heredoc
  const py = parsePythonHeredoc(trimmed)
  if (py) return py

  // 2. Shell `for ... in ...; do ...; done`
  const loop = parseBashForLoop(trimmed)
  if (loop) return loop

  // 3. `&&` chain (with optional pipes on last stage)
  const andParts = splitShell(trimmed, "&&")
  if (andParts.length >= 2) {
    const stages: SubStage[] = []
    for (const part of andParts.slice(0, 4)) {
      const pipes = splitShell(part, "|")
      if (pipes.length >= 2) {
        pipes.slice(0, 3).forEach((p, idx) => {
          stages.push({
            ...classifyShellCmd(p),
            edgeKind: idx === 0 ? "effect" : "data",
            edgeLabel: idx === 0 ? "&&" : "|",
          })
        })
      } else {
        stages.push({
          ...classifyShellCmd(part),
          edgeKind: "effect",
          edgeLabel: stages.length > 0 ? "&&" : undefined,
        })
      }
    }
    return stages.length >= 2 ? stages : null
  }

  // 4. Pipe chain `cmd1 | cmd2 | ...`
  const pipes = splitShell(trimmed, "|")
  if (pipes.length >= 2) {
    return pipes.slice(0, 5).map((p, idx) => ({
      ...classifyShellCmd(p),
      edgeKind: "data",
      edgeLabel: idx > 0 ? "|" : undefined,
    }))
  }

  return null
}
