// Algebraic Layout IR & Calculus of Interfaces (Ding 2026 / Handwired):
// Compiles UI geometry into a straight-line DAG of weighted sums, products, ReLUs, and steps with
// zero branches or loops, evaluated by four interpreters over the same IR:
//   1. evalExact:      exact layout UI = f(config, W, H, scale)
//   2. evalInterval + proveInvariant: sound interval arithmetic with HC4 contractor & step case-splits
//   3. evalDual + findDiscontinuities: forward-mode autodiff (∂UI/∂prop) & exact jump/bend discovery
//   4. evalSmooth + evalSmoothDual + optimizeProps: C∞ sigmoid/softplus relaxation & gradient descent
import type { VisualDensity } from "@/lib/visual-tokens"

export type NodeId = number

export type LayoutNode =
  | { op: "input"; name: string }
  | { op: "const"; value: number }
  | { op: "lin"; terms: readonly (readonly [number, NodeId])[]; bias: number }
  | { op: "mul"; a: NodeId; b: NodeId }
  | { op: "relu"; x: NodeId }
  | { op: "step"; x: NodeId }

export type LayoutProgram<Out extends string = string> = {
  readonly nodes: readonly LayoutNode[]
  readonly labels: readonly (string | undefined)[]
  readonly outputs: Readonly<Record<Out, NodeId>>
}

export class LayoutBuilder {
  private nodes: LayoutNode[] = []
  private labels: (string | undefined)[] = []
  private inputs = new Map<string, NodeId>()

  private push(node: LayoutNode, label?: string): NodeId {
    const id = this.nodes.length
    this.nodes.push(node)
    this.labels.push(label)
    return id
  }

  input(name: string): NodeId {
    const prev = this.inputs.get(name)
    if (prev !== undefined) return prev
    const id = this.push({ op: "input", name }, name)
    this.inputs.set(name, id)
    return id
  }

  const(value: number, label?: string): NodeId {
    return this.push({ op: "const", value }, label)
  }

  lin(terms: readonly (readonly [number, NodeId])[], bias = 0, label?: string): NodeId {
    const merged = new Map<NodeId, number>()
    let b = bias
    const addTerm = (c: number, id: NodeId) => {
      if (c === 0) return
      const n = this.nodes[id]
      if (n.op === "const") {
        b += c * n.value
      } else if (n.op === "lin") {
        b += c * n.bias
        for (const [subC, subId] of n.terms) addTerm(c * subC, subId)
      } else {
        merged.set(id, (merged.get(id) ?? 0) + c)
      }
    }
    for (const [c, id] of terms) addTerm(c, id)
    const clean = [...merged.entries()].filter(([, c]) => Math.abs(c) > 1e-15).map(([id, c]) => [c, id] as const)
    if (clean.length === 0) return this.const(b, label)
    return this.push({ op: "lin", terms: clean, bias: b }, label)
  }

  add(a: NodeId, b: NodeId, label?: string): NodeId {
    return this.lin([[1, a], [1, b]], 0, label)
  }

  sub(a: NodeId, b: NodeId, label?: string): NodeId {
    return this.lin([[1, a], [-1, b]], 0, label)
  }

  scale(c: number, a: NodeId, bias = 0, label?: string): NodeId {
    return this.lin([[c, a]], bias, label)
  }

  mul(a: NodeId, b: NodeId, label?: string): NodeId {
    const na = this.nodes[a]
    const nb = this.nodes[b]
    if (na.op === "const") return this.scale(na.value, b, 0, label)
    if (nb.op === "const") return this.scale(nb.value, a, 0, label)
    return this.push({ op: "mul", a, b }, label)
  }

  relu(x: NodeId, label?: string): NodeId {
    return this.push({ op: "relu", x }, label)
  }

  step(x: NodeId, label?: string): NodeId {
    return this.push({ op: "step", x }, label)
  }

  min(a: NodeId, b: NodeId, label?: string): NodeId {
    const diff = this.sub(a, b)
    const excess = this.relu(diff, label ? `${label}:cap` : undefined)
    return this.sub(a, excess, label)
  }

  max(a: NodeId, b: NodeId, label?: string): NodeId {
    const diff = this.sub(b, a)
    const lift = this.relu(diff, label ? `${label}:floor` : undefined)
    return this.add(a, lift, label)
  }

  build<Out extends string>(outputs: Record<Out, NodeId>): LayoutProgram<Out> {
    return {
      nodes: [...this.nodes],
      labels: [...this.labels],
      outputs: { ...outputs },
    }
  }
}

export type Env = Readonly<Record<string, number>>
export type Interval = readonly [number, number]
export type Box = Readonly<Record<string, Interval>>
export type Dual = readonly [number, number]

// ---- 1. Exact Evaluator ----

export function evalNodesExact(prog: LayoutProgram, env: Env): number[] {
  const vals = new Array<number>(prog.nodes.length)
  for (let i = 0; i < prog.nodes.length; i++) {
    const n = prog.nodes[i]
    switch (n.op) {
      case "input":
        vals[i] = env[n.name] ?? 0
        break
      case "const":
        vals[i] = n.value
        break
      case "lin": {
        let s = n.bias
        for (const [c, id] of n.terms) s += c * vals[id]
        vals[i] = s
        break
      }
      case "mul":
        vals[i] = vals[n.a] * vals[n.b]
        break
      case "relu": {
        const v = vals[n.x]
        vals[i] = v > 0 ? v : 0
        break
      }
      case "step":
        vals[i] = vals[n.x] >= 0 ? 1 : 0
        break
    }
  }
  return vals
}

export function evalExact<Out extends string>(prog: LayoutProgram<Out>, env: Env): Record<Out, number> {
  const vals = evalNodesExact(prog, env)
  const out = {} as Record<Out, number>
  for (const k in prog.outputs) out[k] = vals[prog.outputs[k]]
  return out
}

// ---- 2. Interval Evaluator & Sound Branch-and-Bound Prover ----

function ivMul(a: Interval, b: Interval): Interval {
  const p1 = a[0] * b[0]
  const p2 = a[0] * b[1]
  const p3 = a[1] * b[0]
  const p4 = a[1] * b[1]
  return [Math.min(p1, p2, p3, p4), Math.max(p1, p2, p3, p4)]
}

function ivIntersect(a: Interval, b: Interval): Interval | null {
  const lo = Math.max(a[0], b[0])
  const hi = Math.min(a[1], b[1])
  return lo <= hi + 1e-12 ? [Math.min(lo, hi), Math.max(lo, hi)] : null
}

function evalIntervalsContracted(
  prog: LayoutProgram,
  box: Box,
  pins: ReadonlyMap<NodeId, 0 | 1>,
  reluPins: ReadonlyMap<NodeId, 0 | 1> = new Map(),
): Interval[] | null {
  const n = prog.nodes.length
  const iv = new Array<Interval>(n)

  const forward = (): boolean => {
    for (let i = 0; i < n; i++) {
      const node = prog.nodes[i]
      let next: Interval
      switch (node.op) {
        case "input":
          next = box[node.name] ?? [0, 0]
          break
        case "const":
          next = [node.value, node.value]
          break
        case "lin": {
          let lo = node.bias
          let hi = node.bias
          for (const [c, id] of node.terms) {
            const [a, b] = iv[id]
            if (c >= 0) {
              lo += c * a
              hi += c * b
            } else {
              lo += c * b
              hi += c * a
            }
          }
          next = [lo, hi]
          break
        }
        case "mul":
          next = ivMul(iv[node.a], iv[node.b])
          break
        case "relu": {
          const rpin = reluPins.get(i)
          const [a, b] = iv[node.x]
          if (rpin === 0) {
            const clamped = ivIntersect([a, b], [-Infinity, 0])
            if (!clamped) return false
            iv[node.x] = clamped
            next = [0, 0]
          } else if (rpin === 1) {
            const clamped = ivIntersect([a, b], [0, Infinity])
            if (!clamped) return false
            iv[node.x] = clamped
            next = clamped
          } else {
            next = [a > 0 ? a : 0, b > 0 ? b : 0]
          }
          break
        }
        case "step": {
          const pin = pins.get(i)
          const [a, b] = iv[node.x]
          if (pin === 0) {
            const clamped = ivIntersect([a, b], [-Infinity, 0])
            if (!clamped) return false
            iv[node.x] = clamped
            next = [0, 0]
          } else if (pin === 1) {
            const clamped = ivIntersect([a, b], [0, Infinity])
            if (!clamped) return false
            iv[node.x] = clamped
            next = [1, 1]
          } else {
            next = b < 0 ? [0, 0] : a >= 0 ? [1, 1] : [0, 1]
          }
          break
        }
      }
      if (iv[i]) {
        const tightened = ivIntersect(iv[i], next)
        if (!tightened) return false
        iv[i] = tightened
      } else {
        iv[i] = next
      }
    }
    return true
  }

  const backward = (): boolean => {
    for (let i = n - 1; i >= 0; i--) {
      const node = prog.nodes[i]
      const cur = iv[i]
      if (node.op === "lin") {
        // Sound HC4 contraction for each linear term x_k:
        //   c_k * x_k in cur - bias - sum_{j != k} c_j * x_j
        for (let k = 0; k < node.terms.length; k++) {
          const [ck, idk] = node.terms[k]
          let restLo = node.bias
          let restHi = node.bias
          for (let j = 0; j < node.terms.length; j++) {
            if (j === k) continue
            const [cj, idj] = node.terms[j]
            const [a, b] = iv[idj]
            if (cj >= 0) {
              restLo += cj * a
              restHi += cj * b
            } else {
              restLo += cj * b
              restHi += cj * a
            }
          }
          const numLo = cur[0] - restHi
          const numHi = cur[1] - restLo
          const bound: Interval = ck > 0 ? [numLo / ck, numHi / ck] : [numHi / ck, numLo / ck]
          const tightened = ivIntersect(iv[idk], bound)
          if (!tightened) return false
          iv[idk] = tightened
        }
      } else if (node.op === "mul") {
        const a = iv[node.a]
        const b = iv[node.b]
        if (b[0] > 0) {
          const q = [cur[0] / b[1], cur[1] / b[0]] as const
          const ta = ivIntersect(a, [Math.min(q[0], q[1]), Math.max(q[0], q[1])])
          if (!ta) return false
          iv[node.a] = ta
        }
        if (a[0] > 0) {
          const q = [cur[0] / a[1], cur[1] / a[0]] as const
          const tb = ivIntersect(b, [Math.min(q[0], q[1]), Math.max(q[0], q[1])])
          if (!tb) return false
          iv[node.b] = tb
        }
      } else if (node.op === "relu" && (cur[0] > 0 || reluPins.get(i) === 1)) {
        const tx = ivIntersect(iv[node.x], cur)
        if (!tx) return false
        iv[node.x] = tx
      }
    }
    return true
  }

  if (!forward()) return null
  if (pins.size > 0 || reluPins.size > 0) {
    for (let iter = 0; iter < 3; iter++) {
      if (!backward()) return null
      if (!forward()) return null
    }
  }
  return iv
}

export function evalInterval<Out extends string>(prog: LayoutProgram<Out>, box: Box): Record<Out, Interval> {
  const iv = evalIntervalsContracted(prog, box, new Map())!
  const out = {} as Record<Out, Interval>
  for (const k in prog.outputs) out[k] = iv[prog.outputs[k]]
  return out
}

export type ProofResult = {
  readonly status: "proven" | "falsified" | "undecided"
  readonly minBound: number
  readonly maxBound: number
  readonly boxesChecked: number
  readonly stepSplits: number
  readonly counterexample?: { readonly env: Env; readonly value: number }
}

// Sound Comba-Stolfi Affine Arithmetic evaluator on a cell where step/relu signs are pinned:
// preserves exact linear correlations (e.g. W - W = 0, H - header - tabBar - content = 0)
// without interval dependency blowup. Returns sound [lo, hi] for targetId.
function evalAffineCell(
  prog: LayoutProgram,
  iv: readonly Interval[],
  pins: ReadonlyMap<NodeId, 0 | 1>,
  reluPins: ReadonlyMap<NodeId, 0 | 1>,
  targetId: NodeId,
): Interval {
  const inputIdx = new Map<NodeId, number>()
  for (let i = 0; i < prog.nodes.length; i++) {
    if (prog.nodes[i].op === "input") inputIdx.set(i, inputIdx.size)
  }
  const m = inputIdx.size
  // Each node is center + sum_j coeff[j] * eps_j + err * eps_err (all eps in [-1, 1])
  type Aff = { c: number; g: Float64Array; err: number }
  const forms = new Array<Aff>(prog.nodes.length)
  const rad = (a: Aff) => {
    let r = a.err
    for (let j = 0; j < m; j++) r += Math.abs(a.g[j])
    return r
  }
  const fromIv = ([lo, hi]: Interval): Aff => ({
    c: 0.5 * (lo + hi),
    g: new Float64Array(m),
    err: 0.5 * (hi - lo),
  })

  for (let i = 0; i < prog.nodes.length; i++) {
    const n = prog.nodes[i]
    switch (n.op) {
      case "input": {
        const [lo, hi] = iv[i]
        const g = new Float64Array(m)
        g[inputIdx.get(i)!] = 0.5 * (hi - lo)
        forms[i] = { c: 0.5 * (lo + hi), g, err: 0 }
        break
      }
      case "const":
        forms[i] = { c: n.value, g: new Float64Array(m), err: 0 }
        break
      case "lin": {
        let c = n.bias
        const g = new Float64Array(m)
        let err = 0
        for (const [w, id] of n.terms) {
          const f = forms[id]
          c += w * f.c
          err += Math.abs(w) * f.err
          for (let j = 0; j < m; j++) g[j] += w * f.g[j]
        }
        forms[i] = { c, g, err }
        break
      }
      case "mul": {
        const a = forms[n.a]
        const b = forms[n.b]
        const g = new Float64Array(m)
        for (let j = 0; j < m; j++) g[j] = a.c * b.g[j] + b.c * a.g[j]
        const err = Math.abs(a.c) * b.err + Math.abs(b.c) * a.err + rad(a) * rad(b)
        forms[i] = { c: a.c * b.c, g, err }
        break
      }
      case "relu": {
        const [xLo, xHi] = iv[n.x]
        const rp = reluPins.get(i)
        if (rp === 0 || xHi <= 0) forms[i] = { c: 0, g: new Float64Array(m), err: 0 }
        else if (rp === 1 || xLo >= 0) forms[i] = forms[n.x]
        else forms[i] = fromIv(iv[i])
        break
      }
      case "step": {
        const [xLo, xHi] = iv[n.x]
        const sp = pins.get(i)
        if (sp === 0 || xHi < 0) forms[i] = { c: 0, g: new Float64Array(m), err: 0 }
        else if (sp === 1 || xLo >= 0) forms[i] = { c: 1, g: new Float64Array(m), err: 0 }
        else forms[i] = fromIv(iv[i])
        break
      }
    }
  }
  const t = forms[targetId]
  const r = rad(t)
  let lo = t.c - r
  const hi = t.c + r

  // Sound Lagrange-multiplier (weak duality) tightening against active pinned half-spaces:
  // If s*u(x) >= 0 on this branch, then for any λ >= 0, t(x) >= t(x) - λ*s*u(x) everywhere on the branch.
  if (lo < 0) {
    const checkConstraint = (uNode: NodeId, sign: 1 | -1) => {
      const u = forms[uNode]
      let dot = 0
      let norm2 = 0
      for (let j = 0; j < m; j++) {
        const ug = sign * u.g[j]
        dot += t.g[j] * ug
        norm2 += ug * ug
      }
      if (norm2 <= 1e-18 || dot <= 0) return
      const lam = dot / norm2
      const c = t.c - lam * sign * u.c
      let rem = t.err + lam * u.err
      for (let j = 0; j < m; j++) rem += Math.abs(t.g[j] - lam * sign * u.g[j])
      if (c - rem > lo) lo = c - rem
    }
    for (const [stepId, val] of pins) {
      const xId = (prog.nodes[stepId] as { op: "step"; x: NodeId }).x
      checkConstraint(xId, val === 1 ? 1 : -1)
    }
    for (const [reluId, val] of reluPins) {
      const xId = (prog.nodes[reluId] as { op: "relu"; x: NodeId }).x
      checkConstraint(xId, val === 1 ? 1 : -1)
    }
  }
  return [lo, hi]
}

export function proveInvariant<Out extends string>(
  prog: LayoutProgram<Out>,
  box: Box,
  output: Out,
  opts: { tol?: number; maxBoxes?: number; minWidth?: number } = {},
): ProofResult {
  const tol = opts.tol ?? 1e-9
  const maxBoxes = opts.maxBoxes ?? 2000
  const minWidth = opts.minWidth ?? 1e-3
  const targetId = prog.outputs[output]
  const freeKeys = Object.keys(box).filter((k) => box[k][1] > box[k][0])

  type Task = { box: Box; pins: Map<NodeId, 0 | 1>; reluPins: Map<NodeId, 0 | 1> }
  const stack: Task[] = [{ box, pins: new Map(), reluPins: new Map() }]

  let boxesChecked = 0
  let stepSplits = 0
  let globalMin = Infinity
  let globalMax = -Infinity
  let undecided = false

  const midEnv = (b: Box): Env => {
    const e: Record<string, number> = {}
    for (const k in b) e[k] = 0.5 * (b[k][0] + b[k][1])
    return e
  }

  // Ancestor reachability from targetId so we only split step/relu nodes that actually affect `output`
  const relevant = new Set<NodeId>([targetId])
  for (let i = prog.nodes.length - 1; i >= 0; i--) {
    if (!relevant.has(i)) continue
    const n = prog.nodes[i]
    if (n.op === "lin") for (const [, id] of n.terms) relevant.add(id)
    else if (n.op === "mul") { relevant.add(n.a); relevant.add(n.b) }
    else if (n.op === "relu" || n.op === "step") relevant.add(n.x)
  }

  while (stack.length > 0 && boxesChecked < maxBoxes) {
    const { box: curBox, pins, reluPins } = stack.pop()!
    boxesChecked++

    const iv = evalIntervalsContracted(prog, curBox, pins, reluPins)
    if (!iv) continue // infeasible sub-region

    const aff = evalAffineCell(prog, iv, pins, reluPins, targetId)
    const lo = Math.max(iv[targetId][0], aff[0])
    const hi = Math.min(iv[targetId][1], aff[1])
    if (lo < globalMin) globalMin = lo
    if (hi > globalMax) globalMax = hi

    // Proven everywhere in this sub-region
    if (lo >= -tol) continue

    // Check midpoint with exact evaluator to catch genuine counterexamples immediately
    const mid = midEnv(curBox)
    const exactMid = evalNodesExact(prog, mid)[targetId]
    if (exactMid < -tol) {
      return {
        status: "falsified",
        minBound: Math.min(globalMin, exactMid),
        maxBound: Math.max(globalMax, exactMid),
        boxesChecked,
        stepSplits,
        counterexample: { env: mid, value: exactMid },
      }
    }

    // Soundly falsified over the entire sub-region
    if (hi < -tol) {
      return {
        status: "falsified",
        minBound: globalMin,
        maxBound: globalMax,
        boxesChecked,
        stepSplits,
        counterexample: { env: mid, value: exactMid },
      }
    }

    // First, case-split any active relevant straddling step(u) node so one-hot branches become exact
    let splitStep: NodeId | undefined
    for (let i = 0; i < prog.nodes.length; i++) {
      if (!relevant.has(i) || prog.nodes[i].op !== "step" || pins.has(i)) continue
      const [uLo, uHi] = iv[(prog.nodes[i] as { op: "step"; x: NodeId }).x]
      if (uLo < 0 && uHi >= 0) {
        splitStep = i
        break
      }
    }
    if (splitStep !== undefined) {
      stepSplits++
      const p0 = new Map(pins)
      p0.set(splitStep, 0)
      const p1 = new Map(pins)
      p1.set(splitStep, 1)
      stack.push({ box: curBox, pins: p1, reluPins: new Map(reluPins) }, { box: curBox, pins: p0, reluPins: new Map(reluPins) })
      continue
    }

    // Next, case-split any active relevant straddling relu(u) node so piecewise-linear caps become exact
    let splitRelu: NodeId | undefined
    for (let i = 0; i < prog.nodes.length; i++) {
      if (!relevant.has(i) || prog.nodes[i].op !== "relu" || reluPins.has(i)) continue
      const [uLo, uHi] = iv[(prog.nodes[i] as { op: "relu"; x: NodeId }).x]
      if (uLo < 0 && uHi > 0) {
        splitRelu = i
        break
      }
    }
    if (splitRelu !== undefined) {
      stepSplits++
      const r0 = new Map(reluPins)
      r0.set(splitRelu, 0)
      const r1 = new Map(reluPins)
      r1.set(splitRelu, 1)
      stack.push({ box: curBox, pins: new Map(pins), reluPins: r1 }, { box: curBox, pins: new Map(pins), reluPins: r0 })
      continue
    }

    // Otherwise bisect along the widest normalized free input dimension
    let bestKey: string | undefined
    let bestNorm = 0
    for (const k of freeKeys) {
      const span = curBox[k][1] - curBox[k][0]
      const origSpan = box[k][1] - box[k][0]
      const norm = origSpan > 0 ? span / origSpan : 0
      if (span > minWidth && norm > bestNorm) {
        bestNorm = norm
        bestKey = k
      }
    }
    if (!bestKey) {
      undecided = true
      continue
    }
    const [a, b] = curBox[bestKey]
    const m = 0.5 * (a + b)
    stack.push(
      { box: { ...curBox, [bestKey]: [m, b] }, pins: new Map(pins), reluPins: new Map(reluPins) },
      { box: { ...curBox, [bestKey]: [a, m] }, pins: new Map(pins), reluPins: new Map(reluPins) },
    )
  }

  if (stack.length > 0 || undecided) {
    return { status: "undecided", minBound: globalMin, maxBound: globalMax, boxesChecked, stepSplits }
  }
  return { status: "proven", minBound: globalMin, maxBound: globalMax, boxesChecked, stepSplits }
}

// ---- 3. Forward-Mode Dual-Number Autodiff & Discontinuity Discovery ----

export function evalNodesDual(prog: LayoutProgram, env: Env, wrt: string): Dual[] {
  const vals = new Array<Dual>(prog.nodes.length)
  for (let i = 0; i < prog.nodes.length; i++) {
    const n = prog.nodes[i]
    switch (n.op) {
      case "input":
        vals[i] = [env[n.name] ?? 0, n.name === wrt ? 1 : 0]
        break
      case "const":
        vals[i] = [n.value, 0]
        break
      case "lin": {
        let v = n.bias
        let dv = 0
        for (const [c, id] of n.terms) {
          v += c * vals[id][0]
          dv += c * vals[id][1]
        }
        vals[i] = [v, dv]
        break
      }
      case "mul": {
        const [a, da] = vals[n.a]
        const [b, db] = vals[n.b]
        vals[i] = [a * b, da * b + a * db]
        break
      }
      case "relu": {
        const [v, dv] = vals[n.x]
        vals[i] = v > 0 ? [v, dv] : [0, 0]
        break
      }
      case "step":
        vals[i] = [vals[n.x][0] >= 0 ? 1 : 0, 0]
        break
    }
  }
  return vals
}

export function evalDual<Out extends string>(prog: LayoutProgram<Out>, env: Env, wrt: string): Record<Out, Dual> {
  const vals = evalNodesDual(prog, env, wrt)
  const out = {} as Record<Out, Dual>
  for (const k in prog.outputs) out[k] = vals[prog.outputs[k]]
  return out
}

export type Discontinuity = {
  readonly x: number
  readonly kind: "jump" | "bend"
  readonly node: string
  readonly delta: number
  readonly slopeBefore: number
  readonly slopeAfter: number
}

// Algebraically locates every step jump (f discontinuity) and ReLU bend (f' discontinuity)
// along a 1D slice wrt ∈ [lo, hi] without pixel-scanning the screen.
export function findDiscontinuities<Out extends string>(
  prog: LayoutProgram<Out>,
  env: Env,
  wrt: string,
  range: Interval,
  output: Out,
): Discontinuity[] {
  const baseBox: Record<string, Interval> = {}
  for (const k in env) baseBox[k] = [env[k], env[k]]
  const targetId = prog.outputs[output]
  const roots: { x: number; kind: "jump" | "bend"; node: string }[] = []

  for (let i = 0; i < prog.nodes.length; i++) {
    const n = prog.nodes[i]
    if (n.op !== "step" && n.op !== "relu") continue
    const inputId = n.x
    const kind: "jump" | "bend" = n.op === "step" ? "jump" : "bend"
    const stack: Interval[] = [range]
    while (stack.length > 0) {
      const [a, b] = stack.pop()!
      const iv = evalIntervalsContracted(prog, { ...baseBox, [wrt]: [a, b] }, new Map())
      if (!iv) continue
      const [uLo, uHi] = iv[inputId]
      if (uHi < 0 || uLo > 0) continue
      if (b - a <= 1e-5) {
        const x = 0.5 * (a + b)
        if (!roots.some((r) => r.kind === kind && Math.abs(r.x - x) < 1e-2)) {
          roots.push({ x, kind, node: prog.labels[i] ?? `node_${i}` })
        }
        continue
      }
      const m = 0.5 * (a + b)
      stack.push([m, b], [a, m])
    }
  }

  const eps = 1e-3
  const out: Discontinuity[] = []
  for (const r of roots.sort((a, b) => a.x - b.x)) {
    const xL = Math.max(range[0], r.x - eps)
    const xR = Math.min(range[1], r.x + eps)
    const dx = xR - xL
    const left = evalNodesDual(prog, { ...env, [wrt]: xL }, wrt)[targetId]
    const right = evalNodesDual(prog, { ...env, [wrt]: xR }, wrt)[targetId]
    // Subtract continuous linear drift so smooth points with nonzero slope never look like jumps
    const delta = right[0] - left[0] - 0.5 * (left[1] + right[1]) * dx
    const dSlope = right[1] - left[1]
    if (r.kind === "jump" && Math.abs(delta) < 1e-3) continue
    if (r.kind === "bend" && Math.abs(dSlope) < 1e-4) continue
    out.push({
      x: Math.round(r.x * 1000) / 1000,
      kind: r.kind,
      node: r.node,
      delta,
      slopeBefore: left[1],
      slopeAfter: right[1],
    })
  }
  return out
}

// ---- 4. Softened C∞ Evaluator (Sigmoid / Softplus) & Gradient Descent ----

function sigmoid(x: number, tau: number): number {
  const z = x / tau
  if (z >= 0) {
    const ez = Math.exp(-z)
    return 1 / (1 + ez)
  }
  const ez = Math.exp(z)
  return ez / (1 + ez)
}

function softplus(x: number, tau: number): number {
  const z = x / tau
  if (z > 40) return x
  if (z < -40) return 0
  return tau * (Math.max(z, 0) + Math.log1p(Math.exp(-Math.abs(z))))
}

export function evalSmooth<Out extends string>(prog: LayoutProgram<Out>, env: Env, tau: number): Record<Out, number> {
  const vals = new Array<number>(prog.nodes.length)
  for (let i = 0; i < prog.nodes.length; i++) {
    const n = prog.nodes[i]
    switch (n.op) {
      case "input":
        vals[i] = env[n.name] ?? 0
        break
      case "const":
        vals[i] = n.value
        break
      case "lin": {
        let s = n.bias
        for (const [c, id] of n.terms) s += c * vals[id]
        vals[i] = s
        break
      }
      case "mul":
        vals[i] = vals[n.a] * vals[n.b]
        break
      case "relu":
        vals[i] = softplus(vals[n.x], tau)
        break
      case "step":
        vals[i] = sigmoid(vals[n.x], tau)
        break
    }
  }
  const out = {} as Record<Out, number>
  for (const k in prog.outputs) out[k] = vals[prog.outputs[k]]
  return out
}

export function evalSmoothDual<Out extends string>(
  prog: LayoutProgram<Out>,
  env: Env,
  wrt: string,
  tau: number,
): Record<Out, Dual> {
  const vals = new Array<Dual>(prog.nodes.length)
  for (let i = 0; i < prog.nodes.length; i++) {
    const n = prog.nodes[i]
    switch (n.op) {
      case "input":
        vals[i] = [env[n.name] ?? 0, n.name === wrt ? 1 : 0]
        break
      case "const":
        vals[i] = [n.value, 0]
        break
      case "lin": {
        let v = n.bias
        let dv = 0
        for (const [c, id] of n.terms) {
          v += c * vals[id][0]
          dv += c * vals[id][1]
        }
        vals[i] = [v, dv]
        break
      }
      case "mul": {
        const [a, da] = vals[n.a]
        const [b, db] = vals[n.b]
        vals[i] = [a * b, da * b + a * db]
        break
      }
      case "relu": {
        const [v, dv] = vals[n.x]
        const s = sigmoid(v, tau)
        vals[i] = [softplus(v, tau), s * dv]
        break
      }
      case "step": {
        const [v, dv] = vals[n.x]
        const s = sigmoid(v, tau)
        vals[i] = [s, ((s * (1 - s)) / tau) * dv]
        break
      }
    }
  }
  const out = {} as Record<Out, Dual>
  for (const k in prog.outputs) out[k] = vals[prog.outputs[k]]
  return out
}

export function optimizeProps<Out extends string>(
  prog: LayoutProgram<Out>,
  baseEnv: Env,
  bounds: Readonly<Record<string, Interval>>,
  objective: (vals: Record<Out, Dual>) => Dual,
  opts: { lr?: number; steps?: number; tau?: number } = {},
): { env: Record<string, number>; loss: number } {
  const lr = opts.lr ?? 0.5
  const steps = opts.steps ?? 80
  const tau = opts.tau ?? 4
  const env: Record<string, number> = { ...baseEnv }
  const keys = Object.keys(bounds)
  let loss = Infinity

  for (let step = 0; step < steps; step++) {
    const grads: Record<string, number> = {}
    for (const k of keys) {
      const dual = evalSmoothDual(prog, env, k, tau)
      const [l, dl] = objective(dual)
      loss = l
      grads[k] = dl
    }
    for (const k of keys) {
      const [lo, hi] = bounds[k]
      env[k] = Math.min(hi, Math.max(lo, env[k] - lr * grads[k]))
    }
  }
  return { env, loss }
}

// ---- Compiled Log Shell + TodosBoundaryBoard Geometry (UI = f(config, W, H, scale)) ----

export const LOG_GEOMETRY_DEFAULTS = {
  mobileMaxW: 640,
  shortMaxH: 500,
  railW: 76,
  headerH: 52,
  compactHeaderDelta: 12,
  tabBarH: 56,
  maxChatW: 1600,
  maxBoardW: 1440,
  minLaneW: 240,
  laneGap: 12,
  mobileTabPadTotal: 52,
  mobileNavPadTotal: 16,
} as const

export function densityLaneGap(density: VisualDensity): number {
  return density === "compact" ? 8 : density === "spacious" ? 16 : 12
}

export type LogLayoutOutput =
  | "isMobile"
  | "isShort"
  | "railW"
  | "headerH"
  | "tabBarH"
  | "contentW"
  | "contentH"
  | "chatInnerW"
  | "boardInnerW"
  | "cols"
  | "laneWidth"
  | "usedWidth"
  | "overflowSlack"
  | "verticalSlack"
  | "laneSlack"
  | "mobileTabW"
  | "mobileNavW"

function buildLogLayoutIR(legacyFixedBreakpoints: boolean): LayoutProgram<LogLayoutOutput> {
  const b = new LayoutBuilder()
  const W = b.input("W")
  const H = b.input("H")
  const scale = b.input("scale")
  const maxLanes = b.input("maxLanes")
  const minLaneW = b.input("minLaneW")
  const laneGap = b.input("laneGap")

  // Shell chrome (App.tsx: mobile.ts 640px, App.tsx 500px short landscape, w-19 = 76px rail)
  const isMobile = b.step(b.lin([[-1, W]], LOG_GEOMETRY_DEFAULTS.mobileMaxW), "mobile<=640")
  const isDesktop = b.lin([[-1, isMobile]], 1, "desktop")
  const isShort = b.step(b.lin([[-1, H]], LOG_GEOMETRY_DEFAULTS.shortMaxH), "short<=500")
  const notShort = b.lin([[-1, isShort]], 1)

  const railW = b.scale(LOG_GEOMETRY_DEFAULTS.railW, isDesktop, 0, "railW")
  const hasTabBar = b.mul(isMobile, notShort, "hasTabBar")
  const tabBarH = b.scale(LOG_GEOMETRY_DEFAULTS.tabBarH, hasTabBar, 0, "tabBarH")
  const headerH = b.lin([[-LOG_GEOMETRY_DEFAULTS.compactHeaderDelta, isShort]], LOG_GEOMETRY_DEFAULTS.headerH, "headerH")

  const contentW = b.sub(W, railW, "contentW")
  const contentH = b.lin([[1, H], [-1, headerH], [-1, tabBarH]], 0, "contentH")

  // Main chat column (App.tsx:410 max-w-400 px-4 sm:px-6 lg:px-10 xl:px-12)
  const sm = b.step(b.lin([[1, W]], -640), "sm>=640")
  const lg = b.step(b.lin([[1, W]], -1024), "lg>=1024")
  const xl = b.step(b.lin([[1, W]], -1280), "xl>=1280")
  const chatPadX = b.lin([[8, sm], [16, lg], [8, xl]], 16, "chatPadX")
  const chatColW = b.min(contentW, b.const(LOG_GEOMETRY_DEFAULTS.maxChatW), "chatColW")
  const chatInnerW = b.lin([[1, chatColW], [-2, chatPadX]], 0, "chatInnerW")

  // TodosBoundaryBoard container (ToposShell.tsx:269 max-w-[1440px], px-4 / sm:px-6)
  const boardPadX = b.lin([[8, isDesktop]], 16, "boardPadX")
  const boardAvail = b.lin([[1, contentW], [-2, boardPadX]], 0, "boardAvail")
  const boardInnerW = b.min(boardAvail, b.const(LOG_GEOMETRY_DEFAULTS.maxBoardW), "boardInnerW")

  // Required readable lane width scales continuously with root visual.scale
  const reqLaneW = b.mul(minLaneW, scale, "reqLaneW")
  // Scale binary feature gate to pixel-comparable slope so softened σ_τ stays crisp for discrete flags
  const allowFourth = b.step(b.lin([[100, maxLanes]], -350), "allowFourth")

  let e1: NodeId
  let e2: NodeId
  let e3: NodeId
  let e4: NodeId

  if (legacyFixedBreakpoints) {
    // Legacy Tailwind breakpoints: showFourthLane ? md:grid-cols-2 xl:grid-cols-4 : md:grid-cols-3
    const md = b.step(b.lin([[1, W]], -768), "legacyMd>=768")
    const notFourth = b.lin([[-1, allowFourth]], 1)
    const dMd = b.mul(isDesktop, md)
    const dXl = b.mul(isDesktop, xl)
    e4 = b.mul(dXl, allowFourth, "legacyE4")
    e3 = b.mul(dMd, notFourth, "legacyE3")
    e2 = b.mul(b.mul(dMd, allowFourth), b.lin([[-1, xl]], 1), "legacyE2")
    e1 = b.lin([[-1, e2], [-1, e3], [-1, e4]], 1, "legacyE1")
  } else {
    // Compiled algebraic step chain: column count derived directly from minLaneW * scale & laneGap
    const fit2 = b.step(b.lin([[1, boardInnerW], [-2, reqLaneW], [-1, laneGap]], 0), "cols>=2")
    const fit3 = b.step(b.lin([[1, boardInnerW], [-3, reqLaneW], [-2, laneGap]], 0), "cols>=3")
    const fit4Raw = b.step(b.lin([[1, boardInnerW], [-4, reqLaneW], [-3, laneGap]], 0), "cols>=4")
    const fit4 = b.mul(fit4Raw, allowFourth, "cols4Enabled")

    const d2 = b.mul(isDesktop, fit2)
    const d3 = b.mul(isDesktop, fit3)
    const d4 = b.mul(isDesktop, fit4)
    e1 = b.lin([[-1, d2]], 1, "e1")
    e2 = b.mul(d2, b.lin([[-1, d3]], 1), "e2")
    e3 = b.mul(d3, b.lin([[-1, d4]], 1), "e3")
    e4 = d4
  }

  const cols = b.lin([[1, e1], [2, e2], [3, e3], [4, e4]], 0, "cols")

  // Exact one-hot lane width (pure weighted sums + products, zero variable division)
  const w1 = boardInnerW
  const w2 = b.lin([[0.5, boardInnerW], [-0.5, laneGap]], 0)
  const w3 = b.lin([[1 / 3, boardInnerW], [-2 / 3, laneGap]], 0)
  const w4 = b.lin([[0.25, boardInnerW], [-0.75, laneGap]], 0)
  const laneWidth = b.lin(
    [[1, b.mul(e1, w1)], [1, b.mul(e2, w2)], [1, b.mul(e3, w3)], [1, b.mul(e4, w4)]],
    0,
    "laneWidth",
  )

  const gridSpan = b.lin(
    [
      [1, b.mul(e1, w1)],
      [1, b.mul(e2, b.lin([[2, w2], [1, laneGap]], 0))],
      [1, b.mul(e3, b.lin([[3, w3], [2, laneGap]], 0))],
      [1, b.mul(e4, b.lin([[4, w4], [3, laneGap]], 0))],
    ],
    0,
    "gridSpan",
  )
  const usedWidth = b.lin([[1, railW], [2, boardPadX], [1, gridSpan]], 0, "usedWidth")

  // Proof invariants (all >= 0 iff valid)
  const overflowSlack = b.sub(W, usedWidth, "overflowSlack")
  const verticalSlack = b.lin([[1, H], [-1, headerH], [-1, tabBarH], [-1, contentH]], 0, "verticalSlack")
  const laneSlack = b.sub(laneWidth, reqLaneW, "laneSlack")

  // Mobile tap widths (4 lane tabs in TodosBoundaryBoard, 5 items in bottom sidebar nav)
  const mobileTabW = b.lin([[0.25, W]], -LOG_GEOMETRY_DEFAULTS.mobileTabPadTotal / 4, "mobileTabW")
  const mobileNavW = b.lin([[0.2, W]], -LOG_GEOMETRY_DEFAULTS.mobileNavPadTotal / 5, "mobileNavW")

  return b.build({
    isMobile,
    isShort,
    railW,
    headerH,
    tabBarH,
    contentW,
    contentH,
    chatInnerW,
    boardInnerW,
    cols,
    laneWidth,
    usedWidth,
    overflowSlack,
    verticalSlack,
    laneSlack,
    mobileTabW,
    mobileNavW,
  })
}

export const LOG_LAYOUT_IR = buildLogLayoutIR(false)
export const LEGACY_TODOS_IR = buildLogLayoutIR(true)

export function evalLogLayout(opts: {
  W: number
  H: number
  scale?: number
  density?: VisualDensity
  showFourthLane?: boolean
  minLaneW?: number
}) {
  const laneGap = densityLaneGap(opts.density ?? "comfortable")
  const raw = evalExact(LOG_LAYOUT_IR, {
    W: opts.W,
    H: opts.H,
    scale: opts.scale ?? 1,
    maxLanes: opts.showFourthLane ? 4 : 3,
    minLaneW: opts.minLaneW ?? LOG_GEOMETRY_DEFAULTS.minLaneW,
    laneGap,
  })
  return {
    ...raw,
    cols: Math.max(1, Math.min(4, Math.round(raw.cols))) as 1 | 2 | 3 | 4,
    laneGap,
  }
}
