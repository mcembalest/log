// Shell decomposer for Codemode wiring diagrams: turns one `tools.bash({ command })` script into stages.
//   - statements (newline, `;`) each get a branch, in order, and their printed output meets at ⊕ stdout
//   - silent statements (sleep, > /dev/null, X=...) sit on the trunk: what follows hangs below them
//   - `a | b` and `a && b` chain; for / while / if nest; python (-c or heredoc) opens into its own loops
import type { DataflowNodeKind, PureOpClass } from "@/lib/js-dataflow"

export type SubStage = {
  kind: DataflowNodeKind
  opClass: PureOpClass
  sym: string
  opLabel: string
  detail?: string
  source: string
  /** Shell variable this stage fills (X=$(...)) */
  varName?: string
  edgeKind?: "data" | "control" | "effect"
  edgeLabel?: string
  /** Stages feeding this one, by index; [] = the bash call itself */
  from: number[]
  /** The stage whose output is the call's result */
  isOut?: boolean
  /** Exact static iteration count for shell / python loops when statically known */
  staticIterations?: number
  /** Per-iteration binding labels (e.g. "$id=15", "$id=23", …) for hover/drill-in */
  iterLabels?: string[]
  /** Stage indices belonging directly to this loop's body */
  loopBodyIdxs?: number[]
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

const REDIRECT = /\s*(?:\d?>&\d|&?\d?>{1,2}\s*\/dev\/null)/g
const ENV_PREFIX = /^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'$]*)\s+)+(?=\S)/

type Part = { text: string; op: string }

/** Split at top level only: quotes, $(...), heredocs and for/while/if/case blocks stay whole. op is what came before the part. */
function splitShell(src: string, mode: "stmt" | "pipe"): Part[] {
  const out: Part[] = []
  let cur = ""
  let op = ""
  let quote = ""
  let parens = 0
  let blocks = 0
  let cmdPos = true
  let tags: string[] = []
  const cut = (next: string) => {
    if (cur.trim()) out.push({ text: cur.trim(), op })
    cur = ""
    op = next
    cmdPos = true
  }
  for (let i = 0; i < src.length; ) {
    const ch = src[i]
    if (ch === "\\" && quote !== "'") {
      cur += src.slice(i, i + 2)
      i += 2
      continue
    }
    if (quote) {
      if (ch === quote) quote = ""
      cur += ch
      i++
      continue
    }
    if (ch === "'" || ch === '"' || ch === "\x60") {
      quote = ch
      cur += ch
      cmdPos = false
      i++
      continue
    }
    if (ch === "#" && (i === 0 || /\s/.test(src[i - 1]))) {
      while (i < src.length && src[i] !== "\n") i++
      continue
    }
    const here = ch === "<" && src[i - 1] !== "<" ? src.slice(i).match(/^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/) : null
    if (here) {
      tags.push(here[2])
      cur += here[0]
      i += here[0].length
      continue
    }
    if (ch === "\n" && tags.length) {
      cur += ch
      i++
      while (tags.length && i < src.length) {
        const nl = src.indexOf("\n", i)
        const line = src.slice(i, nl < 0 ? src.length : nl)
        cur += line
        i += line.length
        if (line.trim() === tags[0]) tags.shift()
        if (tags.length && i < src.length) {
          cur += "\n"
          i++
        }
      }
      tags = []
      continue
    }
    if (ch === "(") parens++
    else if (ch === ")" && parens > 0) parens--
    const word = /[a-z]/.test(ch) && !/[\w$./-]/.test(src[i - 1] ?? " ") ? src.slice(i).match(/^[a-z]+(?![\w./=-])/)?.[0] : undefined
    if (word && cmdPos && !parens) {
      if (/^(for|while|until|if|case)$/.test(word)) blocks++
      else if (/^(done|fi|esac)$/.test(word)) blocks = Math.max(0, blocks - 1)
      cur += word
      i += word.length
      cmdPos = /^(do|then|else|elif|while|until|if)$/.test(word)
      continue
    }
    const two = src.slice(i, i + 2)
    const top = !parens && !blocks
    if (two === "&&" || two === "||") {
      if (top && mode === "stmt") cut(two)
      else {
        cur += two
        cmdPos = true
      }
      i += 2
      continue
    }
    if (ch === "|" || ch === ";" || ch === "\n" || (ch === "&" && src[i - 1] !== ">" && src[i + 1] !== ">")) {
      if (top && (ch === "|") === (mode === "pipe")) cut(ch)
      else {
        cur += ch
        cmdPos = true
      }
      i++
      continue
    }
    if (!/\s/.test(ch)) cmdPos = false
    cur += ch
    i++
  }
  cut("")
  return out
}

const trunc = (s: string, max = 26) => {
  const clean = s.replace(/\s+/g, " ").trim()
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean
}

type Op = Omit<SubStage, "edgeKind" | "edgeLabel" | "from" | "isOut">

function classifyShellCmd(cmd: string): Op {
  const c = cmd.replace(REDIRECT, "").replace(ENV_PREFIX, "").trim() || cmd.trim()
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

const MAX_STAGES = 18

/** Infer exact static iteration count & labels for a shell `for var in <rhs>` header. */
function parseShellForItems(varName: string, rhsRaw: string): { count: number; labels: string[]; preview: string } | null {
  const rhs = rhsRaw.trim()
  if (!rhs) return null
  // Numeric brace expansion: {1..9} or {0..10..2}
  const braceRange = rhs.match(/^\{(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?\}$/)
  if (braceRange) {
    const start = Number(braceRange[1])
    const end = Number(braceRange[2])
    const stepRaw = braceRange[3] !== undefined ? Number(braceRange[3]) : start <= end ? 1 : -1
    const step = stepRaw === 0 ? 1 : start <= end ? Math.abs(stepRaw) : -Math.abs(stepRaw)
    const count = Math.floor((end - start) / step) + 1
    if (count >= 1 && count <= 10000) {
      const sample: string[] = []
      for (let i = 0; i < Math.min(count, 40); i++) sample.push(`$${varName}=${start + i * step}`)
      return { count, labels: sample, preview: `${start}..${end}` }
    }
  }
  // Brace comma list: {a,b,c}
  const braceList = rhs.match(/^\{([^${}*?\x60\s]+)\}$/)
  if (braceList && braceList[1].includes(",")) {
    const items = braceList[1].split(",").filter(Boolean)
    if (items.length >= 1) {
      return { count: items.length, labels: items.slice(0, 40).map((x) => `$${varName}=${x}`), preview: items.join(", ") }
    }
  }
  // $(seq N) | $(seq A B) | $(seq A STEP B)
  const seqMatch = rhs.match(/^\$\(\s*seq\s+(-?\d+)(?:\s+(-?\d+))?(?:\s+(-?\d+))?\s*\)$/)
  if (seqMatch) {
    const a = Number(seqMatch[1])
    const b = seqMatch[2] !== undefined ? Number(seqMatch[2]) : undefined
    const c = seqMatch[3] !== undefined ? Number(seqMatch[3]) : undefined
    const start = b === undefined ? 1 : a
    const step = c === undefined ? 1 : b!
    const end = c === undefined ? (b === undefined ? a : b) : c
    if (step !== 0) {
      const count = Math.floor((end - start) / step) + 1
      if (count >= 1 && count <= 10000) {
        const sample: string[] = []
        for (let i = 0; i < Math.min(count, 40); i++) sample.push(`$${varName}=${start + i * step}`)
        return { count, labels: sample, preview: `seq ${start}..${end}` }
      }
    }
  }
  // Plain whitespace-separated literal list (no variable/glob/subshell expansion)
  if (!/[$*?\x60{]/.test(rhs)) {
    const items = rhs.split(/\s+/).filter(Boolean).map((x) => x.replace(/^(['"])(.*)\1$/, "$2"))
    if (items.length >= 1) {
      return { count: items.length, labels: items.slice(0, 40).map((x) => `$${varName}=${x}`), preview: items.join(", ") }
    }
  }
  return null
}

/** Infer exact static iteration count & labels for a Python `for var in <iter>:` header. */
function parsePythonIterCount(varName: string, iterRaw: string): { count: number; labels?: string[] } | null {
  const s = iterRaw.trim()
  const rangeM = s.match(/^range\(\s*(-?\d+)(?:\s*,\s*(-?\d+))?(?:\s*,\s*(-?\d+))?\s*\)$/)
  if (rangeM) {
    const a = Number(rangeM[1])
    const b = rangeM[2] !== undefined ? Number(rangeM[2]) : undefined
    const c = rangeM[3] !== undefined ? Number(rangeM[3]) : undefined
    const start = b === undefined ? 0 : a
    const end = b === undefined ? a : b
    const step = c ?? 1
    if (step !== 0) {
      const count = Math.max(0, Math.ceil((end - start) / step))
      if (count >= 1 && count <= 10000) {
        const labels: string[] = []
        for (let i = 0; i < Math.min(count, 40); i++) labels.push(`${varName}=${start + i * step}`)
        return { count, labels }
      }
    }
  }
  if ((s.startsWith("[") && s.endsWith("]")) || (s.startsWith("(") && s.endsWith(")"))) {
    const inner = s.slice(1, -1).trim()
    if (inner && !/[[\](){}]/.test(inner)) {
      const items = inner.split(",").map((x) => x.trim().replace(/^(['"])(.*)\1$/, "$2")).filter(Boolean)
      if (items.length >= 1) {
        return { count: items.length, labels: items.slice(0, 40).map((x) => `${varName}=${x}`) }
      }
    }
  }
  return null
}

/** Python source as ops in the order they appear: read, loop, filter, http, aggregate, print. */
function pythonOps(body: string): Op[] {
  const found: Array<{ at: number; op: Op }> = []
  const lineAt = (at: number) => {
    const s = body.lastIndexOf("\n", at) + 1
    const e = body.indexOf("\n", at)
    return body.slice(s, e < 0 ? body.length : e).trim()
  }
  const add = (at: number, op: Omit<Op, "source">) => found.push({ at, op: { ...op, source: lineAt(at) } })

  const read = body.match(/\bjson\.loads?\b|\bcsv\.\w*reader\b|\bopen\(|\.read_text\(/)
  if (read) add(read.index!, { kind: "transform", opClass: "parse", sym: "{}", opLabel: read[0].replace(/[(]|^\./g, ""), detail: "python" })
  const http = body.match(/\burllib\.request\.\w+\(|\brequests\.\w+\(|\burlopen\(/)
  if (http) add(http.index!, { kind: "transform", opClass: "fn", sym: "◆", opLabel: "http", detail: "python" })

  let loops = 0
  for (const m of body.matchAll(/(^|;)([ \t]*)for\s+([\w,\s()*]+?)\s+in\s+/gm)) {
    if (++loops > 3) break
    const at = m.index! + m[1].length + m[2].length
    // The iterable runs to the ":" outside any bracket or string
    let i = m.index! + m[0].length
    const start = i
    let depth = 0
    let q = ""
    for (; i < body.length; i++) {
      const c = body[i]
      if (q) {
        if (c === "\\") i++
        else if (c === q) q = ""
      } else if (c === "'" || c === '"') q = c
      else if ("([{".includes(c)) depth++
      else if (")]}".includes(c)) depth--
      else if (c === ":" && depth === 0) break
    }
    const iterExpr = body.slice(start, i)
    const pyIter = parsePythonIterCount(m[3].trim(), iterExpr)
    add(at, {
      kind: "loop",
      opClass: "loop",
      sym: "↻",
      opLabel: "for " + trunc(m[3], 14) + (pyIter ? " ×" + pyIter.count : ""),
      detail: "in " + trunc(iterExpr, 22),
      staticIterations: pyIter?.count,
      iterLabels: pyIter?.labels,
    })
    const rest = body.slice(i)
    const cond = rest.match(/^[ \t]*(?:if|elif)\s+([\s\S]+?):[ \t]*(?:\n|\S)/m)
    const nextLoop = rest.search(/^[ \t]*for\s/m)
    if (cond && (nextLoop < 0 || cond.index! < nextLoop)) {
      add(i + cond.index! + cond[0].search(/\S/), { kind: "transform", opClass: "filter", sym: "∇", opLabel: "if", detail: trunc(cond[1], 22) })
    }
  }
  const agg = [...body.matchAll(/\b(sum|sorted|Counter|defaultdict|groupby|mean|round)\(/g)]
  if (agg.length) {
    const names = [...new Set(agg.map((m) => m[1]))]
    const only = names.length === 1 && names[0] === "round"
    add(agg[0].index!, { kind: "transform", opClass: only ? "map" : "reduce", sym: only ? "↦" : "Σ", opLabel: names.slice(0, 3).join("·"), detail: trunc(lineAt(agg[0].index!), 24) })
  }
  const prints = [...body.matchAll(/\bprint\(/g)]
  if (prints.length && loops) {
    const at = prints[prints.length - 1].index!
    add(at, { kind: "transform", opClass: "fn", sym: "◆", opLabel: "print", detail: trunc(lineAt(at).replace(/^.*?print\(/, "").replace(/\)$/, ""), 24) })
  }
  const seen = new Set<string>()
  return found
    .sort((a, b) => a.at - b.at)
    .map((f) => f.op)
    .filter((o) => !seen.has(o.opLabel + o.source) && !!seen.add(o.opLabel + o.source))
}

function pythonBody(cmd: string): string | null {
  if (!/^(?:\S*\/)?(?:uv run\b.*?)?python[\d.]*\s/.test(cmd.replace(ENV_PREFIX, ""))) return null
  const here = cmd.match(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n\s*\2\s*$/)
  if (here) return here[3]
  return cmd.match(/\s-c\s+(['"])([\s\S]*)\1/)?.[2] ?? null
}

/** Commands that only set the scene and print nothing worth a node */
const SCENERY = /^(cd|export|set|true|:|unset|source|\.)(\s|$)/
const ASSIGN = /^([A-Za-z_]\w*)=(?:"?\$\(([\s\S]*)\)"?|\S*|"[^"]*"|'[^']*')$/
const SILENT = /^(sleep|mkdir|touch|rm|cp|mv|kill|wait)\b|(^|\s)(?:1|&)?>{1,2}\s*[^&\s]/
/** Stateful/mutating/build-test-deploy commands form strict sequential barriers — never parallel fan-out branches. */
const SEQUENTIAL_EFFECT =
  /^(?:git\s+(?:add|commit|push|pull|fetch|checkout|switch|merge|rebase|reset|stash|tag|rm|mv|cherry-pick|revert)\b|bun\s+(?:test|run|install|add|remove|build|scripts\/)\b|(?:npm|pnpm|yarn|uv|pip|brew|cargo|make|tectonic|launchctl)\b|rexcel\s+(?:set|rm|stop|land|revert)\b|rex\s+(?:block|send|new|kill|cp|do)\b|(?:rm|mv|cp|mkdir|chmod|chown|ln|touch|kill|pkill|tee)\b|sed\s+-i\b)/

/**
 * Decompose a bash script into stages with explicit inputs (`from`).
 * Returns null for a single plain command so flat calls stay compact.
 */
export function parseBashSubcircuit(cmd: string): SubStage[] | null {
  if (!cmd.trim()) return null
  const stages: SubStage[] = []
  let dropped = 0

  const push = (op: Op, from: number[], edgeKind: SubStage["edgeKind"], edgeLabel?: string): number[] => {
    if (stages.length >= MAX_STAGES) {
      dropped++
      return from
    }
    stages.push({ ...op, from, edgeKind, edgeLabel })
    return [stages.length - 1]
  }

  /** One command (possibly a compound one). Returns the stages that carry its output. */
  const command = (src: string, from: number[], kind: SubStage["edgeKind"], label?: string): number[] => {
    const loop = src.match(/^(for|while|until)\s+([\s\S]*?)(?:;|\n)\s*do\b([\s\S]*)\bdone\b[^\n]*$/)
    if (loop) {
      const it = loop[1] === "for" ? loop[2].match(/^(\w+)\s+in\s+([\s\S]*)$/) : null
      const parsed = it ? parseShellForItems(it[1], it[2]) : null
      const head = push(
        {
          kind: "loop",
          opClass: "loop",
          sym: "↻",
          opLabel: it ? "for " + it[1] + (parsed ? " ×" + parsed.count : "") : loop[1],
          detail: trunc(parsed ? parsed.preview : it ? "in " + it[2] : loop[2], 26),
          source: src,
          staticIterations: parsed?.count,
          iterLabels: parsed?.labels,
        },
        from,
        kind,
        label,
      )
      const bodyStart = stages.length
      const r = block(loop[3], head, it ? "$" + it[1] : undefined)
      if (head.length === 1 && stages.length > bodyStart) {
        const bodyIdxs: number[] = []
        for (let idx = bodyStart; idx < stages.length; idx++) bodyIdxs.push(idx)
        stages[head[0]].loopBodyIdxs = bodyIdxs
      }
      return r.outs.length ? r.outs : r.trunk
    }
    const cond = src.match(/^if\s+([\s\S]*?)(?:;|\n)\s*then\b([\s\S]*)\bfi\b[^\n]*$/)
    if (cond) {
      const head = push({ kind: "gate", opClass: "branch", sym: "◇", opLabel: "if", detail: trunc(cond[1], 24), source: src }, from, kind, label)
      const arms = /\b(if|elif)\b/.test(cond[2]) ? [cond[2]] : cond[2].split(/(?:^|[;\n])\s*else\b/)
      const outs = arms.slice(0, 2).flatMap((arm, i) => {
        const r = block(arm, head, i ? "F" : "T")
        return r.outs.length ? r.outs : r.trunk
      })
      return [...new Set(outs)]
    }
    const group = src.match(/^[({]([\s\S]*)[)}]\s*(?:\d?>&?\s*\S+\s*)*$/)
    if (group) {
      const r = block(group[1], from, label)
      return r.outs.length ? r.outs : r.trunk
    }
    const py = pythonBody(src)
    const ops = py ? pythonOps(py) : []
    if (ops.length) {
      return ops.reduce((prev, op, i) => push(op, prev, i ? "data" : kind, i ? undefined : label), from)
    }
    return push({ ...classifyShellCmd(src), source: src }, from, kind, label)
  }

  const pipeline = (src: string, from: number[], kind: SubStage["edgeKind"], label?: string): number[] =>
    splitShell(src, "pipe").reduce((prev, p, i) => command(p.text, prev, i ? "data" : kind, i ? "|" : label), from)

  /** A run of statements: silent & mutating/barrier commands extend the sequential trunk; independent read-only probes branch off it. */
  const block = (src: string, from: number[], firstLabel?: string): { outs: number[]; trunk: number[] } => {
    let trunk = from
    let last = from
    let outs: number[] = []
    let label = firstLabel
    let lastPrinted: number[] = []
    for (const { text, op } of splitShell(src, "stmt")) {
      if (SCENERY.test(text) || (op === "||" && /^(true|:|echo\b)/.test(text))) continue
      const banner = text.match(/^echo\s+["']?[=\-# ]*(.*?)[=\-# ]*["']?$/)
      if (banner) {
        if (!label && !/^\$|^$/.test(banner[1])) label = trunc(banner[1], 16)
        continue
      }
      const chained = (op === "&&" || op === "||") && last !== from
      const assign = text.match(ASSIGN)
      if (assign && !assign[2]) continue
      const clean = text.replace(ENV_PREFIX, "").replace(/'[^']*'|"[^"]*"/g, "''")
      const silent = !!assign || (SILENT.test(clean) && !/<</.test(text))
      const barrier = !assign && SEQUENTIAL_EFFECT.test(clean)
      const seq = chained || silent || barrier
      const before = stages.length
      const srcFrom = seq && last !== from ? last : trunk
      const end = pipeline(assign ? assign[2] : text, srcFrom, seq ? "effect" : "control", chained ? op : label)
      if (assign && end[0] >= before) stages[end[0]].varName = assign[1]
      label = undefined
      if (chained || barrier) outs = outs.filter((o) => !lastPrinted.includes(o))
      last = end
      if (silent || barrier) {
        trunk = end
        lastPrinted = barrier ? end : []
        if (barrier) outs = [...new Set([...outs.filter((o) => !srcFrom.includes(o)), ...end])]
      } else {
        outs = [...new Set([...outs.filter((o) => !srcFrom.includes(o)), ...end])]
        lastPrinted = end
      }
    }
    return { outs, trunk }
  }

  const { outs, trunk } = block(cmd, [])
  if (stages.length < 2) return null
  let result = outs.length ? outs : trunk
  if (result.length > 1 || dropped) {
    stages.push({
      kind: "transform",
      opClass: "gather",
      sym: "⊕",
      opLabel: "stdout",
      detail: dropped ? "+" + dropped + " more steps" : result.length + " outputs, in order",
      source: cmd,
      from: result,
      edgeKind: "data",
    })
    result = [stages.length - 1]
  }
  if (result.length) stages[result[0]].isOut = true
  return stages
}
