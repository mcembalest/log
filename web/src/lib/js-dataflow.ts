// Zero-dependency JavaScript AST parser & dataflow circuit extractor for Codemode wiring diagrams.
// Parses an async codemode script body into a symmetric monoidal dataflow graph:
//   - effectful tool / SQL / Sys1 nodes (matched 1-to-1 with runtime CodemodeCall telemetry)
//   - pure JS transform nodes (matchAll, map, flatMap, filter, reduce, slice, split, sort, parse, fn)
//   - multi-input join / set-diff gates (in-degree >= 2: set diff \, intersect ∩, combine ⋈)
//   - conditional / Chow gates (if / ternary ◇) and loop scopes (for / while ↻)
//   - monoidal copy spiders (out-degree >= 2: Δ ×k) and return collector bundles.
import { collapseSys1Calls } from "@/components/Sys1Wiring"
import type { CodemodeCall } from "@/components/CodemodeBox"
import { extractBashCommand, parseBashSubcircuit } from "@/lib/bash-subcircuit"
import { attachLoopProgress, inferStaticLoopCount, type LoopDeckInfo } from "@/lib/js-dataflow-runtime"
import { parseScript, type Expr, type Pattern, type Stmt } from "@/lib/js-ast"
import {
  classifyPureExpr,
  cleanSnippet,
  collectFreeVars,
  detectCatalogLookup,
  detectPromiseAll,
  detectToolCall,
  findNestedToolCalls,
  trivialPassThrough,
} from "@/lib/js-dataflow-classify"

export type DataflowNodeKind = "tool" | "transform" | "join" | "gate" | "loop" | "bundle"

export type PureOpClass =
  | "regex"
  | "map"
  | "filter"
  | "reduce"
  | "slice"
  | "sort"
  | "parse"
  | "fn"
  | "diff"
  | "intersect"
  | "join"
  | "chow"
  | "branch"
  | "loop"
  | "scatter"
  | "gather"
  | "bundle"
  | "expr"

export type LoopProgress = {
  done: number
  running: number
  total: number
  ok: number
  err: number
  wallMs?: number
  ratePerSec?: number
}

export type DataflowNode = {
  id: string
  kind: DataflowNodeKind
  opClass: PureOpClass
  sym: string
  /** Bound variable / property name (e.g. "labels", "unusedBibs", "verifyHead") */
  varName?: string
  /** Short operation tag (e.g. "matchAll→map", "diff", "slice(0,3200)") */
  opLabel: string
  /** Concise operand/predicate detail (e.g. "/\\label\\{…\\}/g", "bibkeys \\ cites") */
  detail?: string
  /** Original JS source slice for click-to-inspect popover */
  source: string
  /** 1-based line number in script */
  line: number
  /** Tool name if kind === "tool" */
  toolName?: string
  /** Matched runtime CodemodeCall(s) if kind === "tool" */
  call?: CodemodeCall
  /** Count & individual calls when a map/loop AST node absorbed multiple homogeneous runtime calls */
  batchCount?: number
  batchBytes?: number
  batchMs?: number
  batchCalls?: CodemodeCall[]
  /** Visual 3D depth-stack iteration count K (when >= 2) & execution idiom */
  stackDepth?: number
  stackMode?: "parallel" | "sequential"
  /** Statically inferred loop iteration count from AST literal bounds */
  staticIterations?: number
  /** Live iteration/progress & 3D loop deck metadata for kind === "loop" nodes */
  loopProgress?: LoopProgress
  loopInfo?: LoopDeckInfo
  /** Promise.all / parallel batch group id */
  parallelGroup?: number
  /** True for projections created directly inside `return { key: expr }` */
  isReturnProj?: boolean
  /** Sequential effect order barrier index */
  orderGroup: number
}

export type DataflowEdge = {
  id: string
  from: string
  to: string
  kind: "data" | "control" | "effect"
  /** Variable or key label on this wire */
  label?: string
  /** Optional port index on multi-input targets */
  portIndex?: number
  /** True for Sys2 -> Sys1 refinement feedback edges */
  refinement?: boolean
}

export type ReturnEntry = {
  key?: string
  from: string
  prop?: string
}

export type JsDataflowGraph = {
  nodes: DataflowNode[]
  edges: DataflowEdge[]
  returns: ReturnEntry[]
  returnKeys: string[]
  /** Number of pure/join/gate/loop/bundle JS nodes (excludes bare tool nodes) */
  pureNodeCount: number
  /** Number of multi-input join/diff gates */
  joinCount: number
  /** Number of copy spiders (nodes with >= 2 outgoing data edges) */
  spiderCount: number
  /** True when the script has enough JS dataflow structure to warrant the full ASIC circuit view */
  rich: boolean
  /** Map from nodeId -> count of outgoing data edges (for copy spiders Δ ×k) */
  outDegree: Record<string, number>
  /** True if parsing succeeded cleanly */
  parsed: boolean
}


// ============================================================================
// 4. Dataflow Graph Construction + Runtime Call Telemetry Binding
// ============================================================================

const normToolName = (name: string): string => {
  const low = name.toLowerCase()
  if (low.includes("classify") || low === "sys1") return "sys1"
  if (low.includes("llm_query") || low.includes("complete")) return "sys2"
  if (low.includes("generateimage")) return "generateimages"
  return low.replace(/^tools\.|^models\./, "")
}

/** Extract short literal tokens from an AST call's source to disambiguate multiple calls to the same tool */
function extractArgHints(srcSlice: string): string[] {
  const hints: string[] = []
  const re = /["'`]([^"'`\n]{3,140})["'`]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(srcSlice))) {
    const s = m[1].trim()
    if (s.length >= 3) {
      // Prefer filename tail if path
      const tail = s.includes("/") ? s.split("/").filter(Boolean).slice(-2).join("/") : s
      hints.push(tail.toLowerCase())
    }
  }
  return hints
}

export function buildJsDataflow(code: string, runtimeCalls: CodemodeCall[] = []): JsDataflowGraph {
  const collapsedRuntime = collapseSys1Calls(runtimeCalls)
  const { stmts, ok } = parseScript(code)

  const nodes: DataflowNode[] = []
  const edges: DataflowEdge[] = []
  const returns: ReturnEntry[] = []
  const returnKeys: string[] = []

  // varName -> producing node id
  const env = new Map<string, string>()
  // helper function names defined in script
  const helperFns = new Set<string>()
  // Track static/config objects & literal array lengths so loops referencing them know K
  const staticConsts = new Set<string>()
  const constArrayLens = new Map<string, number>()

  let seq = 0
  let pGroup = 0
  let orderGroup = 0
  const nextId = (prefix: string) => `${prefix}_${++seq}`

  const addEdge = (from: string, to: string, kind: DataflowEdge["kind"], label?: string, portIndex?: number) => {
    if (from === to) return
    // Deduplicate identical (from, to, kind)
    if (edges.some((e) => e.from === from && e.to === to && e.kind === kind)) return
    edges.push({ id: `e_${edges.length + 1}`, from, to, kind, label, portIndex })
  }

  const wireInputs = (targetId: string, varNames: string[], kind: DataflowEdge["kind"] = "data") => {
    const seen = new Set<string>()
    let port = 0
    for (const v of varNames) {
      const fromId = env.get(v)
      if (!fromId || seen.has(fromId)) continue
      seen.add(fromId)
      addEdge(fromId, targetId, kind, v, port++)
    }
  }

  // First pass: register helper function declarations
  for (const s of stmts) {
    if (s.type === "FuncDecl") helperFns.add(s.name)
    if (s.type === "VarDecl") {
      for (const d of s.decls) {
        if (d.pat.type === "Id" && d.init?.type === "Arrow") helperFns.add(d.pat.name)
      }
    }
  }

  // Track last effectful node(s) so side-effect statements without JS var wires keep causal order
  let lastEffectIds: string[] = []

  const bindPatternToNode = (pat: Pattern, nodeId: string) => {
    if (pat.type === "Id") {
      env.set(pat.name, nodeId)
    } else if (pat.type === "Arr") {
      for (const el of pat.elems) if (el) bindPatternToNode(el, nodeId)
    } else {
      for (const pr of pat.props) bindPatternToNode(pr.target, nodeId)
    }
  }

  const createToolNode = (
    tc: { toolName: string; callExpr: Expr },
    varName: string | undefined,
    parallelGroup?: number,
    extraInputVars?: string[],
    controlFrom?: { id: string; label?: string },
  ): DataflowNode => {
    const id = nextId("tool")
    const srcSlice = code.slice(tc.callExpr.start, tc.callExpr.end)
    const inputs = extraInputVars ?? collectFreeVars(tc.callExpr, env)
    const node: DataflowNode = {
      id,
      kind: "tool",
      opClass: "expr",
      sym: "○",
      varName,
      opLabel: tc.toolName,
      source: srcSlice,
      line: tc.callExpr.line,
      toolName: tc.toolName,
      parallelGroup,
      orderGroup,
    }
    nodes.push(node)
    if (controlFrom) addEdge(controlFrom.id, id, "control", controlFrom.label)
    if (inputs.length > 0) {
      wireInputs(id, inputs)
    } else if (lastEffectIds.length > 0 && !controlFrom) {
      // Maintain causal execution order from previous effect wave when there's no data wire
      for (const prev of lastEffectIds) addEdge(prev, id, "effect")
    }
    if (varName) env.set(varName, id)
    return node
  }

  const processStmts = (list: Stmt[], controlFrom?: { id: string; label?: string }) => {
    for (const s of list) {
      if (s.type === "FuncDecl") continue

      if (s.type === "VarDecl") {
        for (const d of s.decls) {
          if (!d.init) continue
          const init = d.init
          // Skip pure helper arrow definitions
          if (d.pat.type === "Id" && init.type === "Arrow") continue

          // Case 1: Promise.all([...]) or Promise.all(arr.map(...))
          const pa = detectPromiseAll(init)
          if (pa) {
            orderGroup++
            const pg = ++pGroup
            if (pa.kind === "array") {
              const patNames: (string | undefined)[] =
                d.pat.type === "Arr"
                  ? d.pat.elems.map((el) => (el && el.type === "Id" ? el.name : undefined))
                  : []
              const created: DataflowNode[] = []
              pa.items.forEach((item, idx) => {
                const vName = patNames[idx]
                const tc = detectToolCall(item)
                const cat = !tc ? detectCatalogLookup(item) : null
                if (tc) {
                  created.push(createToolNode(tc, vName, pg, undefined, controlFrom))
                } else if (cat) {
                  const id = nextId("op")
                  const node: DataflowNode = {
                    id,
                    kind: "transform",
                    opClass: "fn",
                    sym: "◆",
                    varName: vName,
                    opLabel: "models",
                    detail: cat.arg || cat.fn,
                    source: code.slice(item.start, item.end),
                    line: item.line,
                    parallelGroup: pg,
                    orderGroup,
                  }
                  nodes.push(node)
                  if (vName) env.set(vName, id)
                  created.push(node)
                } else {
                  const inputs = collectFreeVars(item, env)
                  const cl = classifyPureExpr(item, code, inputs, helperFns)
                  const id = nextId("op")
                  const node: DataflowNode = {
                    id,
                    kind: cl.kind,
                    opClass: cl.opClass,
                    sym: cl.sym,
                    varName: vName,
                    opLabel: cl.opLabel,
                    detail: cl.detail,
                    source: code.slice(item.start, item.end),
                    line: item.line,
                    parallelGroup: pg,
                    orderGroup,
                  }
                  nodes.push(node)
                  if (controlFrom) addEdge(controlFrom.id, id, "control", controlFrom.label)
                  wireInputs(id, inputs)
                  if (vName) env.set(vName, id)
                  created.push(node)
                }
              })
              // If bound to a single variable (not array-destructured), bind a gather node or first
              if (d.pat.type === "Id" && created.length > 0) {
                if (created.length === 1) {
                  env.set(d.pat.name, created[0].id)
                } else {
                  const gid = nextId("gather")
                  nodes.push({
                    id: gid,
                    kind: "bundle",
                    opClass: "bundle",
                    sym: "⊗",
                    varName: d.pat.name,
                    opLabel: `all ×${created.length}`,
                    source: code.slice(s.start, s.end),
                    line: s.line,
                    orderGroup,
                  })
                  created.forEach((c, idx) => addEdge(c.id, gid, "data", c.varName, idx))
                  env.set(d.pat.name, gid)
                }
              }
              const toolCreated = created.filter((c) => c.kind === "tool").map((c) => c.id)
              if (toolCreated.length) lastEffectIds = toolCreated
            } else {
              // Promise.all(arr.map(async (it) => ...)): explicit Scatter (⊗) -> parallel Sys1/Sys2/tool kernel -> Gather (⊕)
              const arrVars = collectFreeVars(pa.target, env)
              const arrLabel = cleanSnippet(code.slice(pa.target.start, pa.target.end), 20)
              const nestedTools = findNestedToolCalls(pa.arrow.body)
              const vName = d.pat.type === "Id" ? d.pat.name : undefined
              if (nestedTools.length > 0) {
                const scId = nextId("op")
                nodes.push({
                  id: scId,
                  kind: "transform",
                  opClass: "scatter",
                  sym: "⊗",
                  opLabel: "scatter",
                  detail: `${arrLabel}.map`,
                  source: code.slice(s.start, Math.min(s.end, s.start + 180)),
                  line: s.line,
                  orderGroup,
                })
                if (controlFrom) addEdge(controlFrom.id, scId, "control", controlFrom.label)
                wireInputs(scId, arrVars)
                orderGroup++
                const created: DataflowNode[] = []
                let prevId: string = scId
                for (let k = 0; k < nestedTools.length; k++) {
                  const nt = nestedTools[k]
                  const ownVars = collectFreeVars(nt.callExpr, env)
                  const node = createToolNode(nt, undefined, pg, ownVars, undefined)
                  addEdge(prevId, node.id, k === 0 ? "control" : "data", k === 0 ? "⊗" : undefined)
                  prevId = node.id
                  created.push(node)
                }
                orderGroup++
                const gaId = nextId("join")
                nodes.push({
                  id: gaId,
                  kind: "join",
                  opClass: "gather",
                  sym: "⊕",
                  varName: vName,
                  opLabel: "gather",
                  detail: `Promise.all(${arrLabel})`,
                  source: code.slice(s.start, Math.min(s.end, s.start + 180)),
                  line: s.line,
                  orderGroup,
                })
                addEdge(prevId, gaId, "data", "collect")
                if (vName) env.set(vName, gaId)
                else bindPatternToNode(d.pat, gaId)
                lastEffectIds = [gaId]
              } else {
                const bodyVars = collectFreeVars(pa.arrow, env)
                const allVars = Array.from(new Set([...arrVars, ...bodyVars]))
                // Pure parallel map
                const id = nextId("op")
                const node: DataflowNode = {
                  id,
                  kind: "transform",
                  opClass: "map",
                  sym: "↦",
                  varName: vName,
                  opLabel: "Promise.all(map)",
                  detail: arrVars[0],
                  source: code.slice(s.start, s.end),
                  line: s.line,
                  orderGroup,
                }
                nodes.push(node)
                if (controlFrom) addEdge(controlFrom.id, id, "control", controlFrom.label)
                wireInputs(id, allVars)
                bindPatternToNode(d.pat, id)
              }
            }
            continue
          }

          // Case 2: Direct tool / model call or local model catalog lookup
          const tc = detectToolCall(init)
          if (tc) {
            orderGroup++
            const vName = d.pat.type === "Id" ? d.pat.name : undefined
            const node = createToolNode(tc, vName, undefined, undefined, controlFrom)
            if (d.pat.type !== "Id") bindPatternToNode(d.pat, node.id)
            lastEffectIds = [node.id]
            continue
          }
          const cat = detectCatalogLookup(init)
          if (cat) {
            const vName = d.pat.type === "Id" ? d.pat.name : undefined
            const id = nextId("op")
            nodes.push({
              id,
              kind: "transform",
              opClass: "fn",
              sym: "◆",
              varName: vName,
              opLabel: "models",
              detail: cat.arg || cat.fn,
              source: code.slice(s.start, s.end),
              line: s.line,
              orderGroup,
            })
            bindPatternToNode(d.pat, id)
            continue
          }

          // Case 3: Pure JS expression referencing upstream dataflow variables
          const inputs = collectFreeVars(init, env)
          if (inputs.length > 0) {
            // If it's a trivial alias `const b = a`, just alias without cluttering!
            if (init.type === "Id" && env.has(init.name) && d.pat.type === "Id") {
              env.set(d.pat.name, env.get(init.name)!)
              continue
            }
            const cl = classifyPureExpr(init, code, inputs, helperFns)
            const vName = d.pat.type === "Id" ? d.pat.name : undefined
            const id = nextId(cl.kind === "join" ? "join" : cl.kind === "gate" ? "gate" : "op")
            const node: DataflowNode = {
              id,
              kind: cl.kind,
              opClass: cl.opClass,
              sym: cl.sym,
              varName: vName,
              opLabel: cl.opLabel,
              detail: cl.detail,
              source: code.slice(s.start, s.end),
              line: s.line,
              orderGroup,
            }
            nodes.push(node)
            if (controlFrom) addEdge(controlFrom.id, id, "control", controlFrom.label)
            wireInputs(id, inputs)
            bindPatternToNode(d.pat, id)
          } else if (d.pat.type === "Id") {
            staticConsts.add(d.pat.name)
            if (init.type === "Arr" && init.elems.length > 0) constArrayLens.set(d.pat.name, init.elems.length)
          }
        }
        continue
      }

      if (s.type === "If") {
        const testVars = collectFreeVars(s.test, env)
        const thenTools = findNestedToolCalls(s.cons)
        const altTools = s.alt ? findNestedToolCalls(s.alt) : []
        if (testVars.length > 0 || thenTools.length > 0 || altTools.length > 0) {
          const testSrc = cleanSnippet(code.slice(s.test.start, s.test.end), 28)
          const isChow = /\b(conf|prob|score|uncertain|threshold)\b|\bp\s*[<>]=?\s*0?\.\d/i.test(testSrc)
          const gid = nextId("gate")
          nodes.push({
            id: gid,
            kind: "gate",
            opClass: isChow ? "chow" : "branch",
            sym: "◇",
            opLabel: isChow ? "Chow gate" : "if",
            detail: testSrc,
            source: code.slice(s.start, Math.min(s.end, s.start + 220)),
            line: s.line,
            orderGroup,
          })
          if (controlFrom) addEdge(controlFrom.id, gid, "control", controlFrom.label)
          wireInputs(gid, testVars)
          if (!testVars.length && lastEffectIds.length && !controlFrom) {
            for (const prev of lastEffectIds) addEdge(prev, gid, "effect")
          }
          const hasAlt = !!(s.alt && s.alt.length > 0)
          processStmts(s.cons, { id: gid, label: hasAlt ? "T" : undefined })
          if (s.alt) processStmts(s.alt, { id: gid, label: "F" })
        }
        continue
      }

      if (s.type === "ForOf" || s.type === "For" || s.type === "While") {
        // Collect upstream variables read inside loop header + body (recursing into nested loops & gates), and outer arrays/vars gathered into
        const loopVars = new Set<string>()
        const mutatedOuter = new Set<string>()
        const headerExpr = s.type === "ForOf" ? s.right : s.test
        if (headerExpr) collectFreeVars(headerExpr, env).forEach((v) => loopVars.add(v))

        const scanBody = (ss: Stmt[]) => {
          for (const st of ss) {
            if (st.type === "ExprStmt") {
              const e = st.expr
              if (e.type === "Assign") {
                const rootId = e.left.type === "Id" ? e.left.name : e.left.type === "Member" && e.left.obj.type === "Id" ? e.left.obj.name : undefined
                if (rootId && (env.has(rootId) || staticConsts.has(rootId))) mutatedOuter.add(rootId)
                collectFreeVars(e.right, env).forEach((v) => loopVars.add(v))
              } else if (e.type === "Call" && e.callee.type === "Member" && e.callee.prop === "push" && e.callee.obj.type === "Id") {
                mutatedOuter.add(e.callee.obj.name)
                e.args.forEach((a) => collectFreeVars(a, env).forEach((v) => loopVars.add(v)))
              } else {
                collectFreeVars(e, env).forEach((v) => loopVars.add(v))
              }
            } else if (st.type === "VarDecl") {
              st.decls.forEach((d) => d.init && collectFreeVars(d.init, env).forEach((v) => loopVars.add(v)))
            } else if (st.type === "If") {
              collectFreeVars(st.test, env).forEach((v) => loopVars.add(v))
              scanBody(st.cons)
              if (st.alt) scanBody(st.alt)
            } else if (st.type === "ForOf" || st.type === "For" || st.type === "While") {
              if (st.type === "ForOf") collectFreeVars(st.right, env).forEach((v) => loopVars.add(v))
              else if (st.test) collectFreeVars(st.test, env).forEach((v) => loopVars.add(v))
              scanBody(st.body)
            } else if (st.type === "Try") {
              scanBody(st.block)
            } else if (st.type === "Block") {
              scanBody(st.body)
            }
          }
        }
        scanBody(s.body)
        const nestedTools = findNestedToolCalls(s.body)
        if (loopVars.size > 0 || nestedTools.length > 0 || mutatedOuter.size > 0) {
          const lid = nextId("loop")
          const targetVar = Array.from(mutatedOuter)[0]
          const hdr =
            s.type === "ForOf"
              ? `for (${s.leftName} of ${cleanSnippet(code.slice(s.right.start, s.right.end), 18)})`
              : s.type === "While"
                ? `while (${cleanSnippet(code.slice(s.test.start, s.test.end), 20)})`
                : s.test
                  ? `for (${cleanSnippet(code.slice(s.test.start, s.test.end), 20)})`
                  : "for loop"
          nodes.push({
            id: lid,
            kind: "loop",
            opClass: "loop",
            sym: "↻",
            varName: targetVar,
            opLabel: "loop",
            detail: hdr,
            source: code.slice(s.start, Math.min(s.end, s.start + 220)),
            line: s.line,
            staticIterations: inferStaticLoopCount(s, code, constArrayLens),
            orderGroup,
          })
          if (controlFrom) addEdge(controlFrom.id, lid, "control", controlFrom.label)
          wireInputs(lid, Array.from(loopVars))
          if (loopVars.size === 0 && lastEffectIds.length > 0 && !controlFrom) {
            for (const prev of lastEffectIds) addEdge(prev, lid, "effect")
          }
          // Recursively process loop body so nested loops, Promise.all scatter/gather, Chow gates, and Sys1/Sys2 harmony all appear!
          orderGroup++
          const beforeCount = nodes.length
          processStmts(s.body, { id: lid, label: "↻" })
          const bodyAdded = nodes.slice(beforeCount)
          const lastBodyId = bodyAdded.length ? bodyAdded[bodyAdded.length - 1].id : lid
          if (mutatedOuter.size > 0 && bodyAdded.length > 0) {
            orderGroup++
            for (const mv of mutatedOuter) {
              const gid = nextId("join")
              nodes.push({
                id: gid,
                kind: "join",
                opClass: "gather",
                sym: "⊕",
                varName: mv,
                opLabel: "gather",
                detail: `${mv}.push(…)`,
                source: code.slice(s.start, Math.min(s.end, s.start + 180)),
                line: s.line,
                orderGroup,
              })
              addEdge(lastBodyId, gid, "data", "collect")
              env.set(mv, gid)
            }
          } else {
            for (const mv of mutatedOuter) env.set(mv, lastBodyId)
          }
          lastEffectIds = [lastBodyId]
        }
        continue
      }

      if (s.type === "Try") {
        processStmts(s.block, controlFrom)
        continue
      }

      if (s.type === "Block") {
        processStmts(s.body, controlFrom)
        continue
      }

      if (s.type === "ExprStmt") {
        const e = s.expr
        // Direct top-level `await tools.bash(...)` / `await tools.write(...)`
        const tc = detectToolCall(e)
        if (tc) {
          orderGroup++
          const node = createToolNode(tc, undefined, undefined, undefined, controlFrom)
          lastEffectIds = [node.id]
          continue
        }
        // `await Promise.all([...])` as bare statement
        const pa = detectPromiseAll(e)
        if (pa && pa.kind === "array") {
          orderGroup++
          const pg = ++pGroup
          const created: string[] = []
          for (const item of pa.items) {
            const itc = detectToolCall(item)
            if (itc) created.push(createToolNode(itc, undefined, pg, undefined, controlFrom).id)
          }
          if (created.length) lastEffectIds = created
          continue
        }
        // Reassignment `x = expr`
        if (e.type === "Assign" && e.left.type === "Id") {
          const vName = e.left.name
          const atc = detectToolCall(e.right)
          if (atc) {
            orderGroup++
            const node = createToolNode(atc, vName, undefined, undefined, controlFrom)
            lastEffectIds = [node.id]
          } else {
            const inputs = collectFreeVars(e.right, env)
            if (inputs.length > 0) {
              const cl = classifyPureExpr(e.right, code, inputs, helperFns)
              const id = nextId("op")
              nodes.push({
                id,
                kind: cl.kind,
                opClass: cl.opClass,
                sym: cl.sym,
                varName: vName,
                opLabel: cl.opLabel,
                detail: cl.detail,
                source: code.slice(s.start, s.end),
                line: s.line,
                orderGroup,
              })
              if (controlFrom) addEdge(controlFrom.id, id, "control", controlFrom.label)
              wireInputs(id, inputs)
              env.set(vName, id)
            }
          }
        }
        continue
      }

      if (s.type === "Return" && s.arg) {
        const arg = s.arg
        // Direct `return await tools.foo(...)`
        const tc = detectToolCall(arg)
        if (tc) {
          orderGroup++
          const node = createToolNode(tc, undefined, undefined, undefined, controlFrom)
          returns.push({ from: node.id })
          lastEffectIds = [node.id]
          continue
        }
        // Object literal return `{ verifyHead: ver.slice(0, 3200), unusedBibs, ... }`
        if (arg.type === "Obj") {
          for (const pr of arg.props) {
            if (pr.spread) {
              const sv = collectFreeVars(pr.value, env)
              for (const v of sv) {
                const nid = env.get(v)
                if (nid) returns.push({ from: nid })
              }
              continue
            }
            returnKeys.push(pr.key)
            const pt = trivialPassThrough(pr.value, env)
            if (pt) {
              const nid = env.get(pt.varName)!
              returns.push({ key: pr.key, from: nid, prop: pt.prop })
              continue
            }
            // Nested object bundle (e.g. `proseStats: { totalMainWords, aiGlueWords, ... }`)
            if (pr.value.type === "Obj") {
              const inputs = collectFreeVars(pr.value, env)
              if (inputs.length > 0) {
                const bid = nextId("bundle")
                nodes.push({
                  id: bid,
                  kind: "bundle",
                  opClass: "bundle",
                  sym: "{}",
                  varName: pr.key,
                  opLabel: `{${pr.value.props.length} keys}`,
                  detail: pr.value.props
                    .slice(0, 3)
                    .map((p) => p.key)
                    .join(", "),
                  source: code.slice(pr.value.start, pr.value.end),
                  line: pr.value.line,
                  isReturnProj: true,
                  orderGroup,
                })
                if (controlFrom) addEdge(controlFrom.id, bid, "control", controlFrom.label)
                wireInputs(bid, inputs)
                returns.push({ key: pr.key, from: bid })
              }
              continue
            }
            // Projection / transform inline inside return object!
            const inputs = collectFreeVars(pr.value, env)
            if (inputs.length > 0) {
              const cl = classifyPureExpr(pr.value, code, inputs, helperFns)
              const pid = nextId("proj")
              nodes.push({
                id: pid,
                kind: cl.kind,
                opClass: cl.opClass,
                sym: cl.sym,
                varName: pr.key,
                opLabel: cl.opLabel,
                detail: cl.detail,
                source: `${pr.key}: ${code.slice(pr.value.start, pr.value.end)}`,
                line: pr.value.line,
                isReturnProj: true,
                orderGroup,
              })
              if (controlFrom) addEdge(controlFrom.id, pid, "control", controlFrom.label)
              wireInputs(pid, inputs)
              returns.push({ key: pr.key, from: pid })
            }
          }
          continue
        }
        // Single expression return (e.g. `return rows.rows.map(...)`)
        const pt = trivialPassThrough(arg, env)
        if (pt) {
          returns.push({ from: env.get(pt.varName)!, prop: pt.prop })
        } else {
          const inputs = collectFreeVars(arg, env)
          if (inputs.length > 0) {
            const cl = classifyPureExpr(arg, code, inputs, helperFns)
            const pid = nextId("proj")
            nodes.push({
              id: pid,
              kind: cl.kind,
              opClass: cl.opClass,
              sym: cl.sym,
              opLabel: cl.opLabel,
              detail: cl.detail,
              source: code.slice(arg.start, arg.end),
              line: arg.line,
              isReturnProj: true,
              orderGroup,
            })
            wireInputs(pid, inputs)
            returns.push({ from: pid })
          }
        }
      }
    }
  }

  processStmts(stmts)

  // ---- Match AST tool nodes to actual runtime CodemodeCall telemetry ----
  const claimed = new Set<number>()
  const astToolNodes = nodes.filter((n) => n.kind === "tool")

  // Pass 1: exact hint matching (path/query literals inside AST call vs runtime args/subject)
  for (const tn of astToolNodes) {
    const wantNorm = normToolName(tn.toolName || tn.opLabel)
    const hints = extractArgHints(tn.source)
    let bestIdx = -1
    let bestScore = -1
    collapsedRuntime.forEach((rc, idx) => {
      if (claimed.has(idx)) return
      if (normToolName(rc.name) !== wantNorm) return
      const haystack = `${rc.args} ${JSON.stringify(rc.subject ?? {})}`.toLowerCase()
      let score = 0
      for (const h of hints) {
        if (haystack.includes(h)) score += h.length
      }
      if (score > bestScore) {
        bestScore = score
        bestIdx = idx
      }
    })
    if (bestIdx >= 0 && bestScore > 0) {
      claimed.add(bestIdx)
      tn.call = collapsedRuntime[bestIdx]
    }
  }

  // Pass 0: Explicit runtime sourceLine attribution (exact 1:1 when present)
  for (const tn of astToolNodes) {
    if (tn.call) continue
    const wantNorm = normToolName(tn.toolName || tn.opLabel)
    const idx = collapsedRuntime.findIndex((rc, i) => !claimed.has(i) && rc.sourceLine === tn.line && normToolName(rc.name) === wantNorm)
    if (idx >= 0) {
      claimed.add(idx)
      tn.call = collapsedRuntime[idx]
    }
  }

  // Without literal evidence, never guess between repeated sites. Unmatched
  // runtime calls remain visible below, including their byte counts.
  const sites = new Map<string, number>()
  for (const tn of astToolNodes) {
    const name = normToolName(tn.toolName || tn.opLabel)
    sites.set(name, (sites.get(name) ?? 0) + 1)
  }
  for (const tn of astToolNodes) {
    if (tn.call) continue
    const wantNorm = normToolName(tn.toolName || tn.opLabel)
    if (sites.get(wantNorm) !== 1) continue
    const idx = collapsedRuntime.findIndex((rc, i) => !claimed.has(i) && normToolName(rc.name) === wantNorm)
    if (idx >= 0) {
      claimed.add(idx)
      tn.call = collapsedRuntime[idx]
    }
  }

  // Pass 3: If a parallel map/loop AST tool node matched 1 call and there are adjacent unclaimed calls of the same tool,
  // absorb them as a batch (by exact sourceLine first, or single-site match inside loop/parallelGroup).
  const batchMembers = new Map<string, CodemodeCall[]>()
  for (const tn of astToolNodes) {
    if (!tn.call || tn.call.sys1Fanout) continue
    const hasLoopParent = edges.some((e) => e.to === tn.id && nodes.find((n) => n.id === e.from)?.kind === "loop")
    if (!tn.parallelGroup && !hasLoopParent) continue
    const wantNorm = normToolName(tn.toolName || tn.opLabel)
    const singleSite = sites.get(wantNorm) === 1
    const extras: number[] = []
    collapsedRuntime.forEach((rc, idx) => {
      if (claimed.has(idx) || normToolName(rc.name) !== wantNorm) return
      if (rc.sourceLine === tn.line || (singleSite && (rc.sourceLine === undefined || rc.sourceLine === tn.line))) {
        extras.push(idx)
      }
    })
    if (extras.length > 0) {
      let bytes = tn.call.outputBytes ?? 0
      let minS = tn.call.start ?? Infinity
      let maxE = tn.call.end ?? -Infinity
      const group: CodemodeCall[] = [tn.call]
      for (const idx of extras) {
        claimed.add(idx)
        const rc = collapsedRuntime[idx]
        group.push(rc)
        bytes += rc.outputBytes ?? 0
        if (rc.start !== undefined && rc.start < minS) minS = rc.start
        if (rc.end !== undefined && rc.end > maxE) maxE = rc.end
      }
      batchMembers.set(tn.id, group)
      tn.batchCount = 1 + extras.length
      tn.batchBytes = bytes
      tn.batchMs = Number.isFinite(minS) && Number.isFinite(maxE) ? Math.max(0, maxE - minS) : tn.call.durationMs
    }
  }

  // Pass 4: Compute live iteration & progress metrics for every `loop` node across its transitive body subgraph!
  attachLoopProgress(nodes, edges, batchMembers)

  // Drop unmatched non-tool runtime helper calls like `models.getAvailableOfType` ONLY if they have no downstream consumers
  // (keep them if they wire into `cls` -> `models.classify`!)
  const unusedHelpers = new Set<string>()
  for (const n of nodes) {
    if (n.kind === "tool" && !n.call && n.toolName?.startsWith("models.get")) {
      const hasOut = edges.some((e) => e.from === n.id) || returns.some((r) => r.from === n.id)
      if (!hasOut) unusedHelpers.add(n.id)
    }
  }
  const finalNodes = unusedHelpers.size ? nodes.filter((n) => !unusedHelpers.has(n.id)) : nodes
  const finalNodeIds = new Set(finalNodes.map((n) => n.id))
  const finalEdges = unusedHelpers.size ? edges.filter((e) => finalNodeIds.has(e.from) && finalNodeIds.has(e.to)) : edges

  // Ensure any unclaimed runtime call (e.g. dynamic invocation) is still represented so telemetry is never dropped
  collapsedRuntime.forEach((rc, idx) => {
    if (claimed.has(idx)) return
    const id = nextId("rt")
    finalNodes.push({
      id,
      kind: "tool",
      opClass: "expr",
      sym: "○",
      opLabel: rc.name,
      source: rc.args,
      line: 1,
      toolName: rc.name,
      call: rc,
      orderGroup: ++orderGroup,
    })
  })

  // Expand structured `tools.bash` calls (for-loops, pipelines, && chains, python heredocs)
  // into nested monoidal sub-circuit stages, re-wiring downstream consumers to the final stage.
  const bashToExpand = finalNodes.filter((n) => n.kind === "tool" && normToolName(n.toolName || n.opLabel) === "bash")
  for (const bn of bashToExpand) {
    const cmd = extractBashCommand(bn.call?.args || "") || extractBashCommand(bn.source)
    if (!cmd) continue
    const stages = parseBashSubcircuit(cmd)
    if (!stages || stages.length < 2) continue
    const ids = stages.map(() => nextId("sh"))
    const outId = ids[Math.max(0, stages.findIndex((st) => st.isOut))]
    // Whatever consumed the call's result now reads the stage that carries it
    for (const e of finalEdges) if (e.from === bn.id) e.from = outId
    for (const r of returns) if (r.from === bn.id) r.from = outId
    stages.forEach((st, i) => {
      finalNodes.push({
        id: ids[i],
        kind: st.kind,
        opClass: st.opClass,
        sym: st.sym,
        varName: ids[i] === outId ? bn.varName : st.varName,
        opLabel: st.opLabel,
        detail: st.detail,
        source: st.source,
        line: bn.line,
        orderGroup: bn.orderGroup,
      })
      for (const from of st.from.length ? st.from.map((f) => ids[f]) : [bn.id]) {
        finalEdges.push({ id: `e_${finalEdges.length + 1}`, from, to: ids[i], kind: st.edgeKind ?? "data", label: st.edgeLabel })
      }
    })
  }

  // Compute outgoing data/return degree per node (for monoidal copy spiders Δ ×k)
  const outDegree: Record<string, number> = {}
  for (const e of finalEdges) {
    if (e.kind === "data") outDegree[e.from] = (outDegree[e.from] ?? 0) + 1
  }
  for (const r of returns) {
    outDegree[r.from] = (outDegree[r.from] ?? 0) + 1
  }

  const pureNodeCount = finalNodes.filter((n) => n.kind !== "tool").length
  const joinCount = finalNodes.filter((n) => n.kind === "join").length
  const spiderCount = Object.values(outDegree).filter((d) => d >= 2).length

  // Progressive discovery: only switch to the full ASIC circuit when the script has genuine JS dataflow
  // (pure transforms, multi-input joins, copy spiders, gates, loops, or return projections).
  const rich = ok && (pureNodeCount >= 1 || spiderCount >= 1)

  return {
    nodes: finalNodes,
    edges: finalEdges,
    returns,
    returnKeys,
    pureNodeCount,
    joinCount,
    spiderCount,
    rich,
    outDegree,
    parsed: ok,
  }
}

