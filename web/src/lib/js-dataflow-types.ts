// Shared AST dataflow graph types for Codemode wiring diagrams, and the pure Code Mode telemetry types
// (CodemodeCall, CodemodeSummary, Sys1 fan-out …) they reference. Pure TS: Bun and Node import it without React.
import type { LoopDeckInfo, MultiplicitySpec } from "./js-dataflow-runtime.ts"
import type { SqlPlan } from "./sql-plan.ts"

export type Sys1QuestionMeta = {
  type: "choice" | "score" | "bool"
  instructions?: string
  labels?: string[]
}

export type Sys1AnswerItem = {
  type: "choice" | "score" | "bool"
  choice?: string
  probability?: number
  score?: number
  confidence?: number
  probabilities?: Record<string, number>
}

export type Sys1CallInfo = {
  model: string
  hasImages: boolean
  imageCount: number
  stateBytes: number
  statePreview?: string
  inputTokens?: number
  costUsd?: number
  questions: Record<string, Sys1QuestionMeta>
  answers?: Record<string, Sys1AnswerItem>
}

export type Sys1HeadAgg = {
  id: string
  type: "choice" | "score" | "bool"
  instructions?: string
  labels: string[]
  answered: number
  // choice: count & mean prob per label
  counts: Record<string, number>
  meanProbs: Record<string, number>
  // bool: true count & mean P(true)
  trueCount: number
  meanBool: number
  // score: level histogram & mean score
  scoreCounts: number[]
  meanScore: number
  meanConf?: number
  uncertainCount: number
  uncertainSamples: { preview: string; summary: string }[]
}

export type Sys1FanoutItem = {
  id: number
  status: "running" | "parked" | "ok" | "error" | "cancelled"
  durationMs?: number
  start?: number
  end?: number
  outputBytes?: number
  sys1: Sys1CallInfo
}

export type Sys1Fanout = {
  model: string
  count: number
  okCount: number
  errCount: number
  runningCount: number
  concurrency: number
  totalInputTokens: number
  totalCostUsd: number
  totalImages: number
  totalStateBytes: number
  avgMs?: number
  p50Ms?: number
  p95Ms?: number
  routedAuto: number
  routedSys2: number
  overallConf?: number
  heads: Sys1HeadAgg[]
  items?: Sys1FanoutItem[]
}

export type EffectClass = "read" | "write" | "model"

export type Sys2CallInfo = {
  model: string
  promptBytes: number
  promptPreview?: string
  outputBytes?: number
  outputPreview?: string
  thinkingPreview?: string
  inputTokens?: number
  outputTokens?: number
  maxTokens?: number
  costUsd?: number
  stopReason?: string
  reasoning?: string
  json?: boolean
  streaming?: boolean
  liveChars?: number
  liveThinkingChars?: number
  liveTail?: string
  liveThinkingTail?: string
}

export type CodemodeCall = {
  id: number
  name: string
  args: string
  subject?: Record<string, unknown>
  status: "running" | "parked" | "ok" | "error" | "cancelled"
  durationMs?: number
  error?: string
  start?: number
  end?: number
  outputBytes?: number
  effect?: EffectClass
  sourceLine?: number
  sqlPlan?: SqlPlan
  sys1?: Sys1CallInfo
  sys1Fanout?: Sys1Fanout
  sys2?: Sys2CallInfo
}

export type CodemodeSummary = {
  outBytes: number
  inBytes: number
  ratio?: number
  outTokens?: number
  inTokens?: number
  savedTokens?: number
  tokenRatio?: number
  wallMs?: number
  t0?: number
  t1?: number
  reads: number
  writes: number
  models: number
  errors: number
  live?: boolean
  modelCostUsd?: number
  machineCostUsd?: number
  machineLabel?: string
}

export type CodemodeResultPayload = {
  isError: boolean
  durationMs?: number
  content: ({ type: "text"; text: string } | { type: "image"; src: string })[]
}

export type ToolPayload = {
  id?: string
  name?: string
  arguments: Record<string, unknown>
  calls?: CodemodeCall[]
  summary?: CodemodeSummary
  result?: CodemodeResultPayload
}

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
  | "branch"
  | "chow"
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
  /** Per-iteration binding labels (e.g. "$id=15", "$id=23", …) for hover/drill-in */
  iterLabels?: string[]
  /** Explicit body node IDs when parsed directly from a structured sub-circuit (e.g. bash loop) */
  explicitLoopBodyIds?: string[]
  /** Parsed relational-algebra SQL plan unpacked from bash/python/JS embedded SQL or static tools.sql */
  sqlPlan?: SqlPlan
  /** Live iteration/progress & 3D loop deck metadata for kind === "loop" nodes */
  loopProgress?: LoopProgress
  loopInfo?: LoopDeckInfo
  /** Compute multiplicity primitive (parallel / tensor / sequential / recursive / sparse); never "copy" */
  multiplicity?: MultiplicitySpec
  /** Wire-level copy spider when this node's output fans out to >= 2 consumers */
  copy?: Extract<MultiplicitySpec, { kind: "copy" }>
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
