// Reusable SVG defs (arrowheads, open triangles, unattributed hatch pattern) and unified
// visual-grammar legend shared across OrganigramView and RoomLocalChart.
import type { EdgeKind } from "@/components/explorer/visual-grammar"

export function markerId(prefix: string, kind: EdgeKind): string | undefined {
  if (kind === "request") return `${prefix}-tri-request`
  if (kind === "support") return `${prefix}-tri-support-open`
  if (kind === "handoff" || kind === "context" || kind === "direct") return `${prefix}-tri-ink`
  if (kind === "scoped-send") return `${prefix}-tri-scope`
  if (kind === "scoped-read") return `${prefix}-tri-scope-sm`
  if (kind === "unconnected") return `${prefix}-dot-unconnected`
  return undefined
}

export function VisualGrammarDefs({ prefix }: { prefix: string }) {
  return (
    <defs>
      {/* Filled triangle — request */}
      <marker
        id={`${prefix}-tri-request`}
        viewBox="0 0 10 10"
        refX="8.5"
        refY="5"
        markerWidth="6.5"
        markerHeight="6.5"
        orient="auto-start-reverse"
        markerUnits="userSpaceOnUse"
      >
        <path d="M 0 1.2 L 9 5 L 0 8.8 Z" fill="var(--mesh-request, #c04a22)" />
      </marker>

      {/* Open triangle — support (distinct without color) */}
      <marker
        id={`${prefix}-tri-support-open`}
        viewBox="0 0 10 10"
        refX="8.5"
        refY="5"
        markerWidth="7"
        markerHeight="7"
        orient="auto-start-reverse"
        markerUnits="userSpaceOnUse"
      >
        <path
          d="M 1 1.4 L 8.6 5 L 1 8.6 Z"
          fill="var(--mesh-surface, var(--background, #ffffff))"
          stroke="var(--mesh-support, #0d6e66)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </marker>

      {/* Filled triangle — ink (direct, handoff, context) */}
      <marker
        id={`${prefix}-tri-ink`}
        viewBox="0 0 10 10"
        refX="8.5"
        refY="5"
        markerWidth="6.5"
        markerHeight="6.5"
        orient="auto-start-reverse"
        markerUnits="userSpaceOnUse"
      >
        <path d="M 0 1.2 L 9 5 L 0 8.8 Z" fill="var(--mesh-ink, var(--foreground, #24303a))" />
      </marker>

      {/* Filled triangle — scoped send */}
      <marker
        id={`${prefix}-tri-scope`}
        viewBox="0 0 10 10"
        refX="8.5"
        refY="5"
        markerWidth="6.5"
        markerHeight="6.5"
        orient="auto-start-reverse"
        markerUnits="userSpaceOnUse"
      >
        <path d="M 0 1.2 L 9 5 L 0 8.8 Z" fill="var(--mesh-scope, #2b5c8f)" />
      </marker>

      {/* Small triangle — scoped read */}
      <marker
        id={`${prefix}-tri-scope-sm`}
        viewBox="0 0 10 10"
        refX="7.5"
        refY="5"
        markerWidth="5.2"
        markerHeight="5.2"
        orient="auto-start-reverse"
        markerUnits="userSpaceOnUse"
      >
        <path d="M 1 2 L 8 5 L 1 8 Z" fill="var(--mesh-scope, #2b5c8f)" />
      </marker>

      {/* Hollow circle — unconnected stub (never touches gate) */}
      <marker
        id={`${prefix}-dot-unconnected`}
        viewBox="0 0 10 10"
        refX="5"
        refY="5"
        markerWidth="6"
        markerHeight="6"
        orient="auto"
        markerUnits="userSpaceOnUse"
      >
        <circle
          cx="5"
          cy="5"
          r="3.2"
          fill="var(--mesh-surface, var(--background, #ffffff))"
          stroke="var(--mesh-muted, #66707a)"
          strokeWidth="1.5"
        />
      </marker>

      {/* Hatched pattern — Unattributed principal activity bar */}
      <pattern
        id={`${prefix}-unattributed-hatch`}
        width="6"
        height="6"
        patternUnits="userSpaceOnUse"
        patternTransform="rotate(45)"
      >
        <rect width="6" height="6" fill="var(--mesh-surface, var(--background, #ffffff))" />
        <line
          x1="0"
          y1="0"
          x2="0"
          y2="6"
          stroke="var(--mesh-ink, var(--foreground, #24303a))"
          strokeWidth="2.2"
          strokeOpacity="0.72"
        />
      </pattern>
    </defs>
  )
}

interface SwatchDef {
  id: string
  label: string
  kind: EdgeKind | "declared"
}

const SWATCHES: SwatchDef[] = [
  { id: "direct", label: "direct", kind: "direct" },
  { id: "read", label: "read", kind: "scoped-read" },
  { id: "send", label: "send", kind: "scoped-send" },
  { id: "unconnected", label: "unconnected", kind: "unconnected" },
  { id: "request", label: "request", kind: "request" },
  { id: "support", label: "support", kind: "support" },
  { id: "handoff", label: "handoff", kind: "handoff" },
  { id: "declared", label: "declared", kind: "declared" },
]

function LegendSwatch({ kind }: { kind: SwatchDef["kind"] }) {
  if (kind === "request") {
    return (
      <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="shrink-0">
        <circle cx="3" cy="5" r="2.2" fill="var(--mesh-request, #c04a22)" />
        <line x1="3" y1="5" x2="18" y2="5" stroke="var(--mesh-request, #c04a22)" strokeWidth="2.5" />
        <path d="M16.5 1.8 L23 5 L16.5 8.2 Z" fill="var(--mesh-request, #c04a22)" />
      </svg>
    )
  }
  if (kind === "support") {
    return (
      <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="shrink-0">
        <circle cx="3" cy="5" r="2.2" fill="var(--mesh-support, #0d6e66)" />
        <line x1="3" y1="5" x2="17" y2="5" stroke="var(--mesh-support, #0d6e66)" strokeWidth="2.5" />
        <path
          d="M16.5 1.8 L23 5 L16.5 8.2 Z"
          fill="var(--mesh-surface, var(--background, #ffffff))"
          stroke="var(--mesh-support, #0d6e66)"
          strokeWidth="1.4"
        />
      </svg>
    )
  }
  if (kind === "handoff") {
    return (
      <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="shrink-0">
        <line x1="1" y1="5" x2="18" y2="5" stroke="var(--mesh-ink, var(--foreground, #24303a))" strokeWidth="3.2" />
        <path
          d="M7 3.1 L9.5 5 L7 6.9 M12 3.1 L14.5 5 L12 6.9"
          fill="none"
          stroke="var(--mesh-surface, var(--background, #ffffff))"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
        <path d="M17 1.8 L23 5 L17 8.2 Z" fill="var(--mesh-ink, var(--foreground, #24303a))" />
      </svg>
    )
  }
  if (kind === "direct") {
    return (
      <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="shrink-0">
        <line x1="1" y1="5" x2="18" y2="5" stroke="var(--mesh-ink, var(--foreground, #24303a))" strokeWidth="2" />
        <path d="M17 2 L23 5 L17 8 Z" fill="var(--mesh-ink, var(--foreground, #24303a))" />
      </svg>
    )
  }
  if (kind === "scoped-read") {
    return (
      <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="shrink-0">
        <line x1="1" y1="5" x2="18" y2="5" stroke="var(--mesh-scope, #2b5c8f)" strokeWidth="1.75" strokeDasharray="4 3" />
        <path d="M18 2.6 L23 5 L18 7.4 Z" fill="var(--mesh-scope, #2b5c8f)" />
      </svg>
    )
  }
  if (kind === "scoped-send") {
    return (
      <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="shrink-0">
        <line x1="1" y1="5" x2="18" y2="5" stroke="var(--mesh-scope, #2b5c8f)" strokeWidth="2.1" />
        <path d="M17 2 L23 5 L17 8 Z" fill="var(--mesh-scope, #2b5c8f)" />
      </svg>
    )
  }
  if (kind === "unconnected") {
    return (
      <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="shrink-0">
        <line x1="1" y1="5" x2="17" y2="5" stroke="var(--mesh-muted, #66707a)" strokeWidth="1.6" strokeDasharray="2 4" />
        <circle cx="20" cy="5" r="2.6" fill="var(--mesh-surface, var(--background, #ffffff))" stroke="var(--mesh-muted, #66707a)" strokeWidth="1.4" />
      </svg>
    )
  }
  // declared (45% opacity + hollow start dot)
  return (
    <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden="true" className="shrink-0" opacity="0.55">
      <line x1="6" y1="5" x2="22" y2="5" stroke="var(--mesh-muted, #66707a)" strokeWidth="1.6" strokeDasharray="3 3" />
      <circle cx="4" cy="5" r="2.4" fill="var(--mesh-surface, var(--background, #ffffff))" stroke="var(--mesh-muted, #66707a)" strokeWidth="1.4" />
    </svg>
  )
}

/** Shared compact legend strip with zero middot chains and zero decorative emojis. */
export function VisualGrammarLegend({
  items,
  className = "",
}: {
  items?: SwatchDef["id"][]
  className?: string
}) {
  const list = items ? SWATCHES.filter((s) => items.includes(s.id)) : SWATCHES
  return (
    <div
      className={`flex flex-wrap items-center gap-x-3.5 gap-y-1 text-meta text-muted-foreground ${className}`}
      data-visual-grammar-legend
    >
      {list.map((s) => (
        <span key={s.id} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <LegendSwatch kind={s.kind} />
          <span>{s.label}</span>
        </span>
      ))}
    </div>
  )
}
