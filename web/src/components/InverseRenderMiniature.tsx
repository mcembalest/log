// Direct-manipulation SVG layout miniature powered by Declarative Dragging (`d.vary`) × `evalSmoothDual(LOG_LAYOUT_IR)`.
// Dragging any geometric edge (rail border, chat column ceiling, Kanban lane divider, or board boundary) inverts
// `UI = f(config)` in sub-millisecond time while morphing the actual running Log UI synchronously.
import { useCallback, useMemo, useRef, useState } from "react"
import { Eye } from "lucide-react"
import { d, type Point } from "@/lib/declarative-drag"
import { useDeclarativeDrag } from "@/lib/use-declarative-drag"
import { LOG_LAYOUT_IR, evalExact, evalLogLayout, evalSmoothDual } from "@/lib/layout-calc"
import type { VisualLiveDraft } from "@/lib/visual"
import {
  VISUAL_GEOMETRY_BOUNDS,
  type VisualGeometry,
  type VisualIdentity,
} from "@/lib/visual-tokens"
import { cn } from "@/lib/utils"

type HandleKey = "railW" | "maxChatW" | "maxBoardW" | "minLaneW"

type MiniatureViewport = {
  readonly id: "phone" | "laptop" | "studio" | "live"
  readonly label: string
  readonly W: number
  readonly H: number
}

const SVG_W = 560
const SVG_H = 148
const PAD_X = 14
const PAD_Y = 18
const FRAME_W = SVG_W - PAD_X * 2
const FRAME_H = SVG_H - PAD_Y - 20

const BOUNDS_MAP: Record<HandleKey, readonly [number, number]> = {
  railW: VISUAL_GEOMETRY_BOUNDS.railW,
  maxChatW: VISUAL_GEOMETRY_BOUNDS.maxChatW,
  maxBoardW: VISUAL_GEOMETRY_BOUNDS.maxBoardW,
  minLaneW: VISUAL_GEOMETRY_BOUNDS.minLaneW,
}
const STEP_MAP: Record<HandleKey, number> = {
  railW: 4,
  maxChatW: 40,
  maxBoardW: 40,
  minLaneW: 8,
}
const HANDLE_LABELS: Record<HandleKey, string> = {
  railW: "Rail",
  maxChatW: "Chat ceiling",
  maxBoardW: "Board ceiling",
  minLaneW: "Min lane",
}

export function InverseRenderMiniature({
  identity,
  liveViewport,
  onPatchLive,
}: {
  identity: VisualIdentity
  liveViewport: readonly [number, number]
  onPatchLive: (delta: VisualLiveDraft) => void
}) {
  const [vpId, setVpId] = useState<MiniatureViewport["id"]>("laptop")
  const [showOverlay, setShowOverlay] = useState(false)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const drag = useDeclarativeDrag<Partial<VisualGeometry>, { handle: HandleKey; label: string }>()

  const viewports: readonly MiniatureViewport[] = useMemo(
    () => [
      { id: "phone", label: "390", W: 390, H: 844 },
      { id: "laptop", label: "1440", W: 1440, H: 900 },
      { id: "studio", label: "2560", W: 2560, H: 1440 },
      { id: "live", label: `Live ${liveViewport[0]}`, W: Math.max(360, liveViewport[0]), H: Math.max(480, liveViewport[1]) },
    ],
    [liveViewport],
  )
  const activeVp = viewports.find((v) => v.id === vpId) ?? viewports[1]

  const currentLayout = useMemo(
    () => evalLogLayout({ W: activeVp.W, H: activeVp.H, scale: identity.scale, geometry: identity.geometry }),
    [activeVp.W, activeVp.H, identity.scale, identity.geometry],
  )

  const sx = FRAME_W / activeVp.W
  const toSvgX = useCallback((worldX: number) => PAD_X + worldX * sx, [sx])

  const startHandleDrag = useCallback(
    (handle: HandleKey, e: React.PointerEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const svgEl = svgRef.current
      if (!svgEl) return
      // Freeze the SVG bounding rect for the duration of the drag so live-morphing the host sidebar/modal
      // never shifts the pointer coordinate frame mid-drag.
      const frozenRect = svgEl.getBoundingClientRect()
      if (frozenRect.width <= 0 || frozenRect.height <= 0) return
      const frozenToSvg = (client: Point): Point => ({
        x: ((client.x - frozenRect.left) / frozenRect.width) * SVG_W,
        y: ((client.y - frozenRect.top) / frozenRect.height) * SVG_H,
      })

      const W = activeVp.W
      const H = activeVp.H
      const baseGeom = identity.geometry
      const baseScale = identity.scale

      const evalAt = (g: VisualGeometry) =>
        evalExact(LOG_LAYOUT_IR, { W, H, scale: baseScale, maxLanes: 4, ...g })
      const dualAt = (g: VisualGeometry, wrt: HandleKey) =>
        evalSmoothDual(LOG_LAYOUT_IR, { W, H, scale: baseScale, maxLanes: 4, ...g }, wrt, 2)

      const baseEv = evalAt(baseGeom)
      const boardLeft0 = baseEv.railW + (baseEv.contentW - baseEv.boardInnerW) * 0.5

      const makeAnchor = (g: VisualGeometry): Point => {
        const ev = evalAt(g)
        const contentX = ev.railW
        if (handle === "railW") return { x: toSvgX(ev.railW), y: PAD_Y + FRAME_H * 0.5 }
        if (handle === "maxChatW") {
          return { x: toSvgX(contentX + ev.contentW * 0.5 + ev.chatInnerW * 0.5), y: PAD_Y + 26 }
        }
        if (handle === "maxBoardW") {
          return { x: toSvgX(contentX + ev.contentW * 0.5 + ev.boardInnerW * 0.5), y: PAD_Y + 86 }
        }
        // minLaneW: direct threshold handle at boardLeft + minLaneW * scale so dragging crosses 4↔3↔2↔1 wraps smoothly
        return { x: toSvgX(boardLeft0 + g.minLaneW * baseScale), y: PAD_Y + 86 }
      }

      const makeGrad = (g: VisualGeometry): Point => {
        const du = dualAt(g, handle)
        if (handle === "railW") return { x: du.railW[1] * sx, y: 0 }
        if (handle === "maxChatW") {
          const dWorld = du.railW[1] + 0.5 * du.contentW[1] + 0.5 * du.chatInnerW[1]
          // Outside the viewport ceiling plateau chatInnerW is capped; supply the active slope (0.5) so pulling left un-clamps cleanly.
          return { x: (Math.abs(dWorld) > 0.05 ? dWorld : 0.5) * sx, y: 0 }
        }
        if (handle === "maxBoardW") {
          const dWorld = du.railW[1] + 0.5 * du.contentW[1] + 0.5 * du.boardInnerW[1]
          return { x: (Math.abs(dWorld) > 0.05 ? dWorld : 0.5) * sx, y: 0 }
        }
        return { x: baseScale * sx, y: 0 }
      }

      // If maxChatW or maxBoardW starts above the viewport's active cap (plateau), start the inverse solver at
      // the active visible width so dragging left immediately narrows the column without a dead zone.
      let initialVal = baseGeom[handle]
      if (handle === "maxChatW" && baseGeom.maxChatW > baseEv.chatInnerW + 20) {
        initialVal = Math.max(BOUNDS_MAP.maxChatW[0], Math.round(baseEv.chatInnerW / 40) * 40)
      } else if (handle === "maxBoardW" && baseGeom.maxBoardW > baseEv.boardInnerW + 20) {
        initialVal = Math.max(BOUNDS_MAP.maxBoardW[0], Math.round(baseEv.boardInnerW / 40) * 40)
      }

      const origin = makeAnchor({ ...baseGeom, [handle]: initialVal })
      const varySpec = d
        .vary<Partial<VisualGeometry>, { v: number }>({
          initial: { v: initialVal },
          bounds: { v: BOUNDS_MAP[handle] },
          step: { v: STEP_MAP[handle] },
          anchor: (p) => makeAnchor({ ...baseGeom, [handle]: p.v }),
          grad: (p) => ({ v: makeGrad({ ...baseGeom, [handle]: p.v }) }),
          toState: (p) => ({ [handle]: p.v }),
          label: (p) => `${HANDLE_LABELS[handle]} ${Math.round(p.v)}px`,
        })
        .during((frame) => {
          onPatchLive({ geometry: frame.previewState })
        })

      drag.startDrag({
        event: e,
        meta: { handle, label: HANDLE_LABELS[handle] },
        originAnchor: origin,
        spec: varySpec,
        toSpace: frozenToSvg,
        thresholdPx: 0,
      })
    },
    [activeVp.W, activeVp.H, identity.geometry, identity.scale, sx, toSvgX, drag, onPatchLive],
  )

  const isMobileVp = currentLayout.isMobile
  const railWpx = currentLayout.railW * sx
  const contentXpx = PAD_X + railWpx
  const contentWpx = currentLayout.contentW * sx
  const chatWpx = Math.max(12, currentLayout.chatInnerW * sx)
  const chatXpx = contentXpx + (contentWpx - chatWpx) * 0.5
  const boardWpx = Math.max(12, currentLayout.boardInnerW * sx)
  const boardXpx = contentXpx + (contentWpx - boardWpx) * 0.5
  const cols = Math.max(1, Math.min(4, Math.round(currentLayout.cols)))
  const laneWpx = Math.max(8, currentLayout.laneWidth * sx)
  const minLaneXpx = boardXpx + Math.min(boardWpx - 4, identity.geometry.minLaneW * identity.scale * sx)
  const gapPx = Math.max(1, currentLayout.laneGap * sx)
  const activeHandle = drag.session?.meta.handle ?? null

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[10px] font-medium tracking-wide text-foreground uppercase">
            Direct Inverse-Render
          </span>
          <span className="font-mono text-[10px] text-muted-foreground">
            drag handles to invert UI = f(config)
          </span>
        </div>
        <div className="flex items-center gap-1">
          {viewports.map((vp) => (
            <button
              key={vp.id}
              type="button"
              onClick={() => setVpId(vp.id)}
              data-miniature-vp={vp.id}
              className={cn(
                "rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums transition-colors",
                vpId === vp.id
                  ? "border-foreground bg-foreground text-background"
                  : "border-border/70 text-muted-foreground hover:text-foreground",
              )}
            >
              {vp.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setShowOverlay((v) => !v)}
            title="Toggle Declarative Dragging (D2) overlay"
            data-d2-overlay-toggle
            className={cn(
              "ml-1 inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-colors",
              showOverlay
                ? "border-brand bg-brand/15 text-foreground"
                : "border-border/70 text-muted-foreground hover:text-foreground",
            )}
          >
            <Eye className="size-3" />
            D2
          </button>
        </div>
      </div>

      <div className="relative overflow-hidden rounded-md border border-border/70 bg-muted/20">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className="block h-auto w-full touch-none select-none"
          data-d2-miniature
        >
          <rect
            x={PAD_X}
            y={PAD_Y}
            width={FRAME_W}
            height={FRAME_H}
            rx={Math.min(6, identity.radius * 0.7)}
            className="fill-background stroke-border"
            strokeWidth={1}
          />

          <text x={PAD_X} y={11} className="fill-muted-foreground font-mono text-[9px]">
            {activeVp.W}×{activeVp.H}px
          </text>
          <text x={PAD_X + FRAME_W} y={11} textAnchor="end" className="fill-muted-foreground font-mono text-[9px]">
            {drag.session?.frame.activeLabel
              ? `${drag.session.frame.activeLabel} (Δ ${(drag.session.frame.residual ?? 0).toFixed(1)}px)`
              : `rail ${Math.round(currentLayout.railW)}px   chat ${Math.round(currentLayout.chatInnerW)}px   ${cols} lanes × ${Math.round(currentLayout.laneWidth)}px`}
          </text>

          {!isMobileVp && (
            <g>
              <rect
                x={PAD_X}
                y={PAD_Y}
                width={railWpx}
                height={FRAME_H}
                rx={Math.min(4, identity.radius * 0.5)}
                className={cn(
                  "fill-muted/75 stroke-border transition-colors",
                  activeHandle === "railW" && "fill-brand/15 stroke-brand",
                )}
                strokeWidth={1}
              />
              <text
                x={PAD_X + railWpx * 0.5}
                y={PAD_Y + FRAME_H * 0.5 + 3}
                textAnchor="middle"
                className="pointer-events-none fill-muted-foreground font-mono text-[8px]"
              >
                {Math.round(currentLayout.railW)}
              </text>
              <g
                role="slider"
                aria-label="Drag rail width"
                data-d2-handle="railW"
                onPointerDown={(e) => startHandleDrag("railW", e)}
                className="cursor-ew-resize"
              >
                <rect x={PAD_X + railWpx - 6} y={PAD_Y} width={12} height={FRAME_H} fill="transparent" />
                <line
                  x1={PAD_X + railWpx}
                  y1={PAD_Y + 6}
                  x2={PAD_X + railWpx}
                  y2={PAD_Y + FRAME_H - 6}
                  strokeWidth={activeHandle === "railW" ? 3 : 2}
                  className={activeHandle === "railW" ? "stroke-brand" : "stroke-foreground/55 hover:stroke-brand"}
                />
                <circle
                  cx={PAD_X + railWpx}
                  cy={PAD_Y + FRAME_H * 0.5}
                  r={activeHandle === "railW" ? 4.5 : 3.2}
                  className={activeHandle === "railW" ? "fill-brand stroke-background" : "fill-foreground stroke-background"}
                  strokeWidth={1}
                />
              </g>
            </g>
          )}

          <g>
            <rect
              x={chatXpx}
              y={PAD_Y + 8}
              width={chatWpx}
              height={34}
              rx={Math.min(5, identity.radius * 0.6)}
              className={cn(
                "fill-brand/10 stroke-brand/60",
                activeHandle === "maxChatW" && "fill-brand/20 stroke-brand",
              )}
              strokeWidth={1}
            />
            <text
              x={chatXpx + chatWpx * 0.5}
              y={PAD_Y + 28}
              textAnchor="middle"
              className="pointer-events-none fill-foreground font-mono text-[9px]"
            >
              chat {Math.round(currentLayout.chatInnerW)}px
            </text>
            {!isMobileVp && (
              <g
                role="slider"
                aria-label="Drag max chat width"
                data-d2-handle="maxChatW"
                onPointerDown={(e) => startHandleDrag("maxChatW", e)}
                className="cursor-ew-resize"
              >
                <rect x={chatXpx + chatWpx - 7} y={PAD_Y + 6} width={14} height={38} fill="transparent" />
                <line
                  x1={chatXpx + chatWpx}
                  y1={PAD_Y + 12}
                  x2={chatXpx + chatWpx}
                  y2={PAD_Y + 38}
                  strokeWidth={activeHandle === "maxChatW" ? 3 : 2}
                  className="stroke-brand"
                />
                <circle
                  cx={chatXpx + chatWpx}
                  cy={PAD_Y + 25}
                  r={activeHandle === "maxChatW" ? 4.5 : 3.2}
                  className="fill-brand stroke-background"
                  strokeWidth={1}
                />
              </g>
            )}
          </g>

          <g>
            <rect
              x={boardXpx}
              y={PAD_Y + 50}
              width={boardWpx}
              height={FRAME_H - 58}
              rx={Math.min(5, identity.radius * 0.6)}
              className={cn(
                "fill-muted/35 stroke-border/90",
                activeHandle === "maxBoardW" && "stroke-brand",
              )}
              strokeDasharray="3 2"
              strokeWidth={1}
            />
            {Array.from({ length: cols }).map((_, i) => {
              const lx = boardXpx + i * (laneWpx + gapPx)
              return (
                <g key={i}>
                  <rect
                    x={lx + 1}
                    y={PAD_Y + 55}
                    width={Math.max(6, laneWpx - 2)}
                    height={FRAME_H - 68}
                    rx={Math.min(4, identity.radius * 0.5)}
                    className={cn(
                      "fill-background stroke-border",
                      activeHandle === "minLaneW" && i === 0 && "stroke-brand",
                    )}
                    strokeWidth={1}
                  />
                  {laneWpx > 34 && (
                    <text
                      x={lx + laneWpx * 0.5}
                      y={PAD_Y + 84}
                      textAnchor="middle"
                      className="pointer-events-none fill-muted-foreground font-mono text-[8.5px]"
                    >
                      {Math.round(currentLayout.laneWidth)}px
                    </text>
                  )}
                </g>
              )
            })}

            {!isMobileVp && (
              <g
                role="slider"
                aria-label="Drag min lane width"
                data-d2-handle="minLaneW"
                onPointerDown={(e) => startHandleDrag("minLaneW", e)}
                className="cursor-ew-resize"
              >
                <rect x={minLaneXpx - 7} y={PAD_Y + 54} width={14} height={FRAME_H - 66} fill="transparent" />
                <line
                  x1={minLaneXpx}
                  y1={PAD_Y + 58}
                  x2={minLaneXpx}
                  y2={PAD_Y + FRAME_H - 16}
                  strokeWidth={activeHandle === "minLaneW" ? 3 : 2}
                  strokeDasharray={activeHandle === "minLaneW" ? undefined : "3 2"}
                  className={activeHandle === "minLaneW" ? "stroke-brand" : "stroke-foreground/65 hover:stroke-brand"}
                />
                <circle
                  cx={minLaneXpx}
                  cy={PAD_Y + 84}
                  r={activeHandle === "minLaneW" ? 4.5 : 3.2}
                  className={activeHandle === "minLaneW" ? "fill-brand stroke-background" : "fill-foreground stroke-background"}
                  strokeWidth={1}
                />
              </g>
            )}

            {!isMobileVp && (
              <g
                role="slider"
                aria-label="Drag max board width"
                data-d2-handle="maxBoardW"
                onPointerDown={(e) => startHandleDrag("maxBoardW", e)}
                className="cursor-ew-resize"
              >
                <rect x={boardXpx + boardWpx - 7} y={PAD_Y + 50} width={14} height={FRAME_H - 58} fill="transparent" />
                <line
                  x1={boardXpx + boardWpx}
                  y1={PAD_Y + 54}
                  x2={boardXpx + boardWpx}
                  y2={PAD_Y + FRAME_H - 12}
                  strokeWidth={activeHandle === "maxBoardW" ? 3 : 2}
                  className={activeHandle === "maxBoardW" ? "stroke-brand" : "stroke-foreground/60 hover:stroke-brand"}
                />
                <circle
                  cx={boardXpx + boardWpx}
                  cy={PAD_Y + 84}
                  r={activeHandle === "maxBoardW" ? 4.5 : 3.2}
                  className={activeHandle === "maxBoardW" ? "fill-brand stroke-background" : "fill-foreground stroke-background"}
                  strokeWidth={1}
                />
              </g>
            )}
          </g>

          {showOverlay && (
            <g className="pointer-events-none" data-d2-overlay-svg>
              {!isMobileVp && (
                <>
                  <line
                    x1={toSvgX(VISUAL_GEOMETRY_BOUNDS.railW[0])}
                    y1={PAD_Y}
                    x2={toSvgX(VISUAL_GEOMETRY_BOUNDS.railW[1])}
                    y2={PAD_Y}
                    strokeWidth={2}
                    className="stroke-brand/70"
                  />
                  <text x={PAD_X + 2} y={SVG_H - 5} className="fill-brand font-mono text-[8.5px]">
                    d.vary handles: rail [{VISUAL_GEOMETRY_BOUNDS.railW[0]}–{VISUAL_GEOMETRY_BOUNDS.railW[1]}px], chat ceiling, lane width, board ceiling
                  </text>
                </>
              )}
              {drag.session && (
                <>
                  <circle
                    cx={drag.session.frame.overlay.pointer.x}
                    cy={drag.session.frame.overlay.pointer.y}
                    r={5}
                    fill="none"
                    strokeWidth={1.5}
                    className="stroke-brand"
                  />
                  {drag.session.frame.overlay.anchors.map((a) => (
                    <line
                      key={a.id}
                      x1={a.anchor.x}
                      y1={a.anchor.y}
                      x2={drag.session!.frame.overlay.pointer.x}
                      y2={drag.session!.frame.overlay.pointer.y}
                      strokeDasharray="2 2"
                      strokeWidth={1.2}
                      className="stroke-brand"
                    />
                  ))}
                </>
              )}
            </g>
          )}

          {!showOverlay && (
            <text x={PAD_X} y={SVG_H - 5} className="fill-muted-foreground font-mono text-[8.5px]">
              {isMobileVp
                ? "Mobile layout (<640px): single-column chat + tabbed Kanban"
                : "Drag handles: rail edge, chat edge, lane divider, board edge"}
            </text>
          )}
        </svg>
      </div>
    </div>
  )
}
