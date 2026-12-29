// Zero-dependency Declarative Dragging (D2 / Dragology, Horowitz, Blinn & Heer, UIST 2026) engine.
// Model-driven dragging: elements declare reachable future semantic states (discrete via closest/between,
// continuous inverse-rendering via vary, or explicit dropTarget escape hatches). Speculative anchor extraction
// synthesizes floating previews, Voronoi/barycentric interpolation, snap hysteresis, and whenFar fallbacks.

export type Point = { readonly x: number; readonly y: number }

export type Rect = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type SpeculativeCandidate<S> = {
  readonly id: string
  readonly state: S
  /** Position of the dragged element in the speculatively rendered view for `state`. */
  readonly anchor: Point
  readonly label?: string
  readonly actionLabel?: string
  /** Optional bounding rect for dropTarget / overlay inspection. */
  readonly rect?: Rect
}

export type OverlayAnchor = {
  readonly id: string
  readonly anchor: Point
  readonly label?: string
  readonly actionLabel?: string
  readonly rect?: Rect
  readonly active: boolean
  readonly distance: number
  readonly weight?: number
}

export type DragOverlayData = {
  readonly kind: "closest" | "between" | "vary" | "dropTarget" | "fixed"
  readonly pointer: Point
  readonly anchors: readonly OverlayAnchor[]
  readonly activeId: string | null
  readonly gradient?: Point
  readonly residual?: number
  readonly isFar: boolean
}

export type DragFrame<S> = {
  readonly previewState: S
  readonly dropState: S
  readonly activeId: string | null
  readonly activeLabel?: string
  readonly actionLabel?: string
  /** When `.withFloating()` is active, CSS translation delta so the dragged item tracks the pointer. */
  readonly floatingOffset: Point | null
  /** Barycentric / segment interpolation weights (populated by `d.between`). */
  readonly weights?: ReadonlyArray<{ readonly id: string; readonly state: S; readonly weight: number }>
  readonly snapped: boolean
  readonly distance: number
  readonly isFar: boolean
  readonly params?: Readonly<Record<string, number>>
  readonly residual?: number
  readonly branchTransitionMs: number
  readonly dropTransitionMs: number
  readonly overlay: DragOverlayData
}

export type DragStartContext = {
  readonly pointer: Point
  readonly originAnchor: Point
  readonly grabOffset: Point
}

export type DragBehavior<S> = (pointer: Point) => DragFrame<S>

export type CompiledDrag<S> = {
  readonly evaluate: DragBehavior<S>
  readonly during?: (frame: DragFrame<S>) => void
  readonly onDrop?: (state: S, frame: DragFrame<S>) => void
  readonly branchTransitionMs: number
  readonly dropTransitionMs: number
}

type CompileContext = DragStartContext

export class DragSpec<S> {
  private readonly _compile: (ctx: CompileContext) => DragBehavior<S>
  private readonly _branchMs: number
  private readonly _dropMs: number
  private readonly _during?: (frame: DragFrame<S>) => void
  private readonly _onDrop?: (state: S, frame: DragFrame<S>) => void

  constructor(
    compile: (ctx: CompileContext) => DragBehavior<S>,
    opts?: {
      branchMs?: number
      dropMs?: number
      during?: (frame: DragFrame<S>) => void
      onDrop?: (state: S, frame: DragFrame<S>) => void
    },
  ) {
    this._compile = compile
    this._branchMs = opts?.branchMs ?? 150
    this._dropMs = opts?.dropMs ?? 180
    this._during = opts?.during
    this._onDrop = opts?.onDrop
  }

  compile(ctx: DragStartContext): CompiledDrag<S> {
    const base = this._compile(ctx)
    const branchMs = this._branchMs
    const dropMs = this._dropMs
    const evaluate: DragBehavior<S> = (pointer) => {
      const f = base(pointer)
      if (f.branchTransitionMs === branchMs && f.dropTransitionMs === dropMs) return f
      return { ...f, branchTransitionMs: branchMs, dropTransitionMs: dropMs }
    }
    return {
      evaluate,
      during: this._during,
      onDrop: this._onDrop,
      branchTransitionMs: branchMs,
      dropTransitionMs: dropMs,
    }
  }

  /** Detaches the dragged element so it tracks the pointer directly while the rest of the view previews `previewState`. */
  withFloating(): DragSpec<S> {
    const inner = this._compile
    return new DragSpec<S>(
      (ctx) => {
        const behavior = inner(ctx)
        return (pointer) => {
          const frame = behavior(pointer)
          const floatingOffset: Point = {
            x: pointer.x - ctx.grabOffset.x - ctx.originAnchor.x,
            y: pointer.y - ctx.grabOffset.y - ctx.originAnchor.y,
          }
          return { ...frame, floatingOffset }
        }
      },
      { branchMs: this._branchMs, dropMs: this._dropMs, during: this._during, onDrop: this._onDrop },
    )
  }

  /** Uses this behavior unless pointer distance exceeds `gap` px, in which case switches to `fallback`. */
  whenFar(fallback: DragSpec<S>, opts: { gap: number }): DragSpec<S> {
    const gap = Math.max(0, opts.gap)
    const primaryCompile = this._compile
    const fallbackCompile = fallback._compile
    return new DragSpec<S>(
      (ctx) => {
        const primary = primaryCompile(ctx)
        const secondary = fallbackCompile(ctx)
        return (pointer) => {
          const pFrame = primary(pointer)
          if (pFrame.distance <= gap) return pFrame
          const fFrame = secondary(pointer)
          return {
            ...fFrame,
            floatingOffset: fFrame.floatingOffset ?? pFrame.floatingOffset,
            isFar: true,
            overlay: {
              ...fFrame.overlay,
              anchors: pFrame.overlay.anchors.map((a) => ({ ...a, active: false })),
              isFar: true,
            },
          }
        }
      },
      { branchMs: this._branchMs, dropMs: this._dropMs, during: this._during, onDrop: this._onDrop },
    )
  }

  /** Only marks `snapped: true` and adopts candidate dropState when within `radiusPx` of target anchor. */
  withSnapRadius(radiusPx: number, originState?: S): DragSpec<S> {
    const r = Math.max(0, radiusPx)
    const inner = this._compile
    return new DragSpec<S>(
      (ctx) => {
        const behavior = inner(ctx)
        const initial = originState !== undefined ? originState : behavior(ctx.pointer).dropState
        return (pointer) => {
          const f = behavior(pointer)
          if (f.distance <= r) return { ...f, snapped: true }
          return {
            ...f,
            snapped: false,
            dropState: initial,
            previewState: initial,
            activeId: null,
            overlay: {
              ...f.overlay,
              activeId: null,
              anchors: f.overlay.anchors.map((a) => ({ ...a, active: false })),
            },
          }
        }
      },
      { branchMs: this._branchMs, dropMs: this._dropMs, during: this._during, onDrop: this._onDrop },
    )
  }

  withBranchTransition(ms: number): DragSpec<S> {
    return new DragSpec<S>(this._compile, {
      branchMs: Math.max(0, ms),
      dropMs: this._dropMs,
      during: this._during,
      onDrop: this._onDrop,
    })
  }

  withDropTransition(ms: number): DragSpec<S> {
    return new DragSpec<S>(this._compile, {
      branchMs: this._branchMs,
      dropMs: Math.max(0, ms),
      during: this._during,
      onDrop: this._onDrop,
    })
  }

  during(fn: (frame: DragFrame<S>) => void): DragSpec<S> {
    const prev = this._during
    return new DragSpec<S>(this._compile, {
      branchMs: this._branchMs,
      dropMs: this._dropMs,
      during: prev ? (f) => { prev(f); fn(f) } : fn,
      onDrop: this._onDrop,
    })
  }

  onDrop(fn: (state: S, frame: DragFrame<S>) => void): DragSpec<S> {
    const prev = this._onDrop
    return new DragSpec<S>(this._compile, {
      branchMs: this._branchMs,
      dropMs: this._dropMs,
      during: this._during,
      onDrop: prev ? (s, f) => { prev(s, f); fn(s, f) } : fn,
    })
  }
}

// ---- Geometry Helpers ----

export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

export function pointToRectDist(p: Point, r: Rect): number {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.width))
  const dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.height))
  return Math.hypot(dx, dy)
}

export function rectCenter(r: Rect): Point {
  return { x: r.x + r.width * 0.5, y: r.y + r.height * 0.5 }
}

function candidateDist<S>(p: Point, c: SpeculativeCandidate<S>): number {
  return c.rect ? pointToRectDist(p, c.rect) : dist(p, c.anchor)
}

/**
 * Computes continuous convex interpolation weights across 1, 2, or 3+ speculative anchor points.
 * - 2 anchors: exact orthogonal projection `t ∈ [0, 1]` onto segment AB.
 * - 3+ anchors: tries exact barycentric coordinates inside triangles formed by the nearest anchors;
 *   if outside the convex hull, falls back to smooth inverse-distance weights over the 2 nearest anchors.
 */
export function computeBetweenWeights(anchors: readonly Point[], pointer: Point): number[] {
  const n = anchors.length
  if (n === 0) return []
  if (n === 1) return [1]

  if (n === 2) {
    const a = anchors[0]
    const b = anchors[1]
    const vx = b.x - a.x
    const vy = b.y - a.y
    const len2 = vx * vx + vy * vy
    if (len2 < 1e-9) return [1, 0]
    const t = Math.min(1, Math.max(0, ((pointer.x - a.x) * vx + (pointer.y - a.y) * vy) / len2))
    return [1 - t, t]
  }

  // Exact match check
  for (let i = 0; i < n; i++) {
    if (dist(anchors[i], pointer) < 1e-6) {
      return anchors.map((_, idx) => (idx === i ? 1 : 0))
    }
  }

  // Sort indices by distance to pointer and check containing triangles among closest 6 anchors
  const order = anchors
    .map((pt, idx) => ({ idx, d: dist(pt, pointer) }))
    .sort((u, v) => u.d - v.d)
  const cap = Math.min(order.length, 6)
  for (let i = 0; i < cap; i++) {
    for (let j = i + 1; j < cap; j++) {
      for (let k = j + 1; k < cap; k++) {
        const i0 = order[i].idx
        const i1 = order[j].idx
        const i2 = order[k].idx
        const a = anchors[i0]
        const b = anchors[i1]
        const c = anchors[i2]
        const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y)
        if (Math.abs(det) < 1e-6) continue
        const w0 = ((b.y - c.y) * (pointer.x - c.x) + (c.x - b.x) * (pointer.y - c.y)) / det
        const w1 = ((c.y - a.y) * (pointer.x - c.x) + (a.x - c.x) * (pointer.y - c.y)) / det
        const w2 = 1 - w0 - w1
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          const out = new Array<number>(n).fill(0)
          const c0 = Math.max(0, w0)
          const c1 = Math.max(0, w1)
          const c2 = Math.max(0, w2)
          const sum = c0 + c1 + c2 || 1
          out[i0] = c0 / sum
          out[i1] = c1 / sum
          out[i2] = c2 / sum
          return out
        }
      }
    }
  }

  // Outside hull: project onto closest segment among nearest 2 anchors
  const i0 = order[0].idx
  const i1 = order[1].idx
  const segW = computeBetweenWeights([anchors[i0], anchors[i1]], pointer)
  const out = new Array<number>(n).fill(0)
  out[i0] = segW[0]
  out[i1] = segW[1]
  return out
}

// ---- Inverse-Rendering Solver for d.vary ----

export type VarySpec<S, P extends Record<string, number>> = {
  readonly initial: P
  readonly bounds: Readonly<Record<keyof P, readonly [number, number]>>
  /** Optional quantization step per parameter (applied to dropState / previewState). */
  readonly step?: Readonly<Partial<Record<keyof P, number>>>
  /** Pure render anchor extractor: maps candidate params to the dragged element's rendered position. */
  readonly anchor: (params: P) => Point
  /**
   * Optional exact analytical/dual-number Jacobian: ∂anchor/∂param_k for each parameter.
   * When supplied (e.g. via `evalSmoothDual(LOG_LAYOUT_IR, ...)`), `d.vary` uses exact projected
   * Gauss-Newton / gradient steps instead of derivative-free pattern search.
   */
  readonly grad?: (params: P) => Readonly<Record<keyof P, Point>>
  /** Pure model builder from solved params. */
  readonly toState: (params: P) => S
  /** Optional feasibility constraint (e.g. interval-proof safety check). */
  readonly constraint?: (params: P) => boolean
  readonly maxIters?: number
  readonly label?: (params: P) => string
}

function clampParam(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

function snapParams<P extends Record<string, number>>(
  p: P,
  bounds: Readonly<Record<keyof P, readonly [number, number]>>,
  step?: Readonly<Partial<Record<keyof P, number>>>,
): P {
  const out = { ...p }
  for (const k of Object.keys(bounds) as (keyof P)[]) {
    const [lo, hi] = bounds[k]
    const s = step?.[k]
    const val = s && s > 0 ? Math.round(out[k] / s) * s : out[k]
    out[k] = clampParam(val, lo, hi) as P[keyof P]
  }
  return out
}

/**
 * Solves `min_p 0.5 * ||anchor(p) - target||^2` subject to `bounds` and optional `constraint(p)`.
 * Uses exact Jacobian Gauss-Newton when `grad` is given, or adaptive Hooke-Jeeves pattern search otherwise.
 */
export function solveInverseRender<S, P extends Record<string, number>>(
  spec: VarySpec<S, P>,
  start: P,
  target: Point,
): { params: P; anchor: Point; residual: number; gradient: Point } {
  const keys = Object.keys(spec.bounds) as (keyof P)[]
  const maxIters = spec.maxIters ?? (spec.grad ? 10 : 28)
  let cur: P = { ...start }
  let curPt = spec.anchor(cur)
  let curErr = dist(curPt, target)
  let lastGrad: Point = { x: 0, y: 0 }

  if (spec.grad) {
    // Exact Gauss-Newton / damped Newton steps using dual-number Jacobian J = ∂anchor/∂p
    for (let iter = 0; iter < maxIters; iter++) {
      if (curErr < 0.05) break
      const rx = curPt.x - target.x
      const ry = curPt.y - target.y
      const J = spec.grad(cur)

      let gxSum = 0
      let gySum = 0
      const delta = {} as Record<keyof P, number>
      let maxMove = 0

      for (const k of keys) {
        const jk = J[k]
        // 1D Gauss-Newton step along coordinate k: - (r · j_k) / (||j_k||^2 + lambda)
        const j2 = jk.x * jk.x + jk.y * jk.y
        const dot = rx * jk.x + ry * jk.y
        gxSum += jk.x
        gySum += jk.y
        if (j2 < 1e-9) {
          delta[k] = 0
        } else {
          // Divide by keys.length for clean multi-parameter damping without overshoot
          const dVal = -dot / (j2 * Math.max(1, keys.length * 0.75) + 1e-4)
          delta[k] = dVal
          maxMove = Math.max(maxMove, Math.abs(dVal))
        }
      }
      lastGrad = { x: gxSum, y: gySum }
      if (maxMove < 1e-4) break

      // Backtracking line search enforcing bounds + optional constraint
      let accepted = false
      let alpha = 1
      for (let ls = 0; ls < 6; ls++) {
        const cand = { ...cur }
        for (const k of keys) {
          const [lo, hi] = spec.bounds[k]
          cand[k] = clampParam(cur[k] + alpha * delta[k], lo, hi) as P[keyof P]
        }
        if (!spec.constraint || spec.constraint(cand)) {
          const pt = spec.anchor(cand)
          const err = dist(pt, target)
          if (err <= curErr + 1e-6) {
            cur = cand
            curPt = pt
            curErr = err
            accepted = true
            break
          }
        }
        alpha *= 0.5
      }
      if (!accepted) break
    }
  } else {
    // Derivative-free Hooke-Jeeves coordinate pattern search for arbitrary pure State -> View functions
    const radii = {} as Record<keyof P, number>
    for (const k of keys) {
      const [lo, hi] = spec.bounds[k]
      radii[k] = Math.max(1e-3, (hi - lo) * 0.22)
    }
    for (let iter = 0; iter < maxIters; iter++) {
      if (curErr < 0.1) break
      let improved = false
      for (const k of keys) {
        const [lo, hi] = spec.bounds[k]
        const h = radii[k]
        for (const sign of [1, -1]) {
          const cand = { ...cur }
          cand[k] = clampParam(cur[k] + sign * h, lo, hi) as P[keyof P]
          if (cand[k] === cur[k]) continue
          if (spec.constraint && !spec.constraint(cand)) continue
          const pt = spec.anchor(cand)
          const err = dist(pt, target)
          if (err + 1e-6 < curErr) {
            lastGrad = { x: (pt.x - curPt.x) / (sign * h), y: (pt.y - curPt.y) / (sign * h) }
            cur = cand
            curPt = pt
            curErr = err
            improved = true
            break
          }
        }
      }
      if (!improved) {
        let maxR = 0
        for (const k of keys) {
          radii[k] *= 0.5
          maxR = Math.max(maxR, radii[k])
        }
        if (maxR < 1e-3) break
      }
    }
  }

  return { params: cur, anchor: curPt, residual: curErr, gradient: lastGrad }
}

// ---- Core D2 Primitives (`d`) ----

export const d = {
  /** Identity behavior holding a single fixed state (useful as a `.whenFar` fallback). */
  fixed<S>(state: S, opts?: { id?: string; label?: string; anchor?: Point }): DragSpec<S> {
    return new DragSpec<S>((ctx) => {
      const anchor = opts?.anchor ?? ctx.originAnchor
      const id = opts?.id ?? "origin"
      return (pointer) => {
        const distance = dist(pointer, anchor)
        return {
          previewState: state,
          dropState: state,
          activeId: id,
          activeLabel: opts?.label,
          floatingOffset: null,
          snapped: false,
          distance,
          isFar: false,
          branchTransitionMs: 150,
          dropTransitionMs: 180,
          overlay: {
            kind: "fixed",
            pointer,
            anchors: [{ id, anchor, label: opts?.label, active: true, distance }],
            activeId: id,
            isFar: false,
          },
        }
      }
    })
  },

  /**
   * Model-driven discrete dragging: picks the candidate state whose speculatively rendered anchor
   * (or dropTarget rect) is closest to the pointer, with optional stickiness hysteresis.
   */
  closest<S>(
    candidates: readonly SpeculativeCandidate<S>[],
    opts?: { stickyPx?: number; initialId?: string },
  ): DragSpec<S> {
    const stickyPx = Math.max(0, opts?.stickyPx ?? 8)
    return new DragSpec<S>(() => {
      let currentId: string | null = opts?.initialId ?? null
      return (pointer) => {
        if (candidates.length === 0) {
          throw new Error("d.closest requires at least one speculative candidate state")
        }
        const scored = candidates.map((c) => ({ c, d: candidateDist(pointer, c) }))
        let best = scored[0]
        for (let i = 1; i < scored.length; i++) {
          if (scored[i].d < best.d) best = scored[i]
        }
        if (currentId !== null && stickyPx > 0) {
          const cur = scored.find((s) => s.c.id === currentId)
          if (cur && cur.d <= best.d + stickyPx) {
            best = cur
          }
        }
        currentId = best.c.id
        return {
          previewState: best.c.state,
          dropState: best.c.state,
          activeId: best.c.id,
          activeLabel: best.c.label,
          actionLabel: best.c.actionLabel,
          floatingOffset: null,
          snapped: true,
          distance: best.d,
          isFar: false,
          branchTransitionMs: 150,
          dropTransitionMs: 180,
          overlay: {
            kind: "closest",
            pointer,
            anchors: scored.map((s) => ({
              id: s.c.id,
              anchor: s.c.anchor,
              label: s.c.label,
              actionLabel: s.c.actionLabel,
              rect: s.c.rect,
              active: s.c.id === best.c.id,
              distance: s.d,
            })),
            activeId: best.c.id,
            isFar: false,
          },
        }
      }
    })
  },

  /**
   * Continuous interpolation between discrete states (segment projection for 2 states,
   * barycentric triangle interpolation for 3+ states). Optional `interpolate` turns weights into a live preview state.
   */
  between<S>(
    candidates: readonly SpeculativeCandidate<S>[],
    opts?: { interpolate?: (weights: ReadonlyArray<{ state: S; weight: number; id: string }>) => S },
  ): DragSpec<S> {
    return new DragSpec<S>(() => {
      const pts = candidates.map((c) => c.anchor)
      return (pointer) => {
        if (candidates.length === 0) {
          throw new Error("d.between requires at least one candidate state")
        }
        const rawW = computeBetweenWeights(pts, pointer)
        const weighted = candidates.map((c, i) => ({ id: c.id, state: c.state, weight: rawW[i] }))
        let bestIdx = 0
        for (let i = 1; i < rawW.length; i++) {
          if (rawW[i] > rawW[bestIdx]) bestIdx = i
        }
        const best = candidates[bestIdx]
        const previewState = opts?.interpolate ? opts.interpolate(weighted) : best.state
        // Interpolated anchor position
        let ix = 0
        let iy = 0
        for (let i = 0; i < candidates.length; i++) {
          ix += rawW[i] * candidates[i].anchor.x
          iy += rawW[i] * candidates[i].anchor.y
        }
        const distance = dist(pointer, { x: ix, y: iy })
        return {
          previewState,
          dropState: best.state,
          activeId: best.id,
          activeLabel: best.label,
          actionLabel: best.actionLabel,
          floatingOffset: null,
          weights: weighted,
          snapped: rawW[bestIdx] > 0.92,
          distance,
          isFar: false,
          branchTransitionMs: 0,
          dropTransitionMs: 180,
          overlay: {
            kind: "between",
            pointer,
            anchors: candidates.map((c, i) => ({
              id: c.id,
              anchor: c.anchor,
              label: c.label,
              actionLabel: c.actionLabel,
              rect: c.rect,
              active: i === bestIdx,
              distance: dist(pointer, c.anchor),
              weight: rawW[i],
            })),
            activeId: best.id,
            isFar: false,
          },
        }
      }
    })
  },

  /**
   * Continuous inverse-rendering primitive (`d.vary`): solves for model parameters `P` such that
   * the dragged element's rendered anchor tracks the pointer under bounds & optional constraints.
   */
  vary<S, P extends Record<string, number>>(spec: VarySpec<S, P>): DragSpec<S> {
    return new DragSpec<S>((ctx) => {
      let warmParams: P = { ...spec.initial }
      return (pointer) => {
        const target: Point = {
          x: pointer.x - ctx.grabOffset.x,
          y: pointer.y - ctx.grabOffset.y,
        }
        const solved = solveInverseRender(spec, warmParams, target)
        warmParams = solved.params
        const snapped = snapParams(solved.params, spec.bounds, spec.step)
        const useParams = !spec.constraint || spec.constraint(snapped) ? snapped : solved.params
        const state = spec.toState(useParams)
        const renderedAnchor = spec.anchor(useParams)
        const residual = dist(renderedAnchor, target)
        const label = spec.label ? spec.label(useParams) : undefined
        return {
          previewState: state,
          dropState: state,
          activeId: "vary",
          activeLabel: label,
          floatingOffset: null,
          snapped: true,
          distance: residual,
          isFar: false,
          params: useParams,
          residual,
          branchTransitionMs: 0,
          dropTransitionMs: 120,
          overlay: {
            kind: "vary",
            pointer: target,
            anchors: [{ id: "vary", anchor: renderedAnchor, label, active: true, distance: residual }],
            activeId: "vary",
            gradient: solved.gradient,
            residual,
            isFar: false,
          },
        }
      }
    })
  },

  /** Escape hatch for explicit non-repositional drop zones (e.g., trash/archive/pruned lane). */
  dropTarget<S>(opts: {
    id: string
    state: S
    rect: Rect
    label?: string
    actionLabel?: string
  }): SpeculativeCandidate<S> {
    return {
      id: opts.id,
      state: opts.state,
      anchor: rectCenter(opts.rect),
      rect: opts.rect,
      label: opts.label,
      actionLabel: opts.actionLabel,
    }
  },
}
