import { useState, type CSSProperties } from "react"
import { Check, Copy, Layers } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  CompactTable,
  MetricStrip,
  PanelHeader,
  SplitSurface,
  StatusList,
  StatusRow,
  type CompactColumn,
  type StatusState,
} from "@/design-kit"
import { cn } from "@/lib/utils"

type SpecimenRow = {
  id: string
  primitive: string
  role: string
  tokens: number
  state: StatusState
  latencyMs: number
}

const SPECIMEN_ROWS: SpecimenRow[] = [
  { id: "metric-strip", primitive: "MetricStrip", role: "Tufte figure strip + sparkbars", tokens: 6, state: "done", latencyMs: 1.2 },
  { id: "status-row", primitive: "StatusRow", role: "State dot, progress hairline, action", tokens: 5, state: "running", latencyMs: 0.8 },
  { id: "compact-table", primitive: "CompactTable", role: "Sortable sticky tabular grid", tokens: 7, state: "done", latencyMs: 2.1 },
  { id: "split-surface", primitive: "SplitSurface", role: "@container responsive split pane", tokens: 4, state: "done", latencyMs: 0.5 },
  { id: "panel-header", primitive: "PanelHeader", role: "Title, meta, segmented tabs, actions", tokens: 5, state: "done", latencyMs: 0.9 },
]

const IMPORT_SNIPPET = `import { MetricStrip, StatusRow, CompactTable, SplitSurface, PanelHeader } from "@log/ui"`

// Explicit token overrides so the specimen frame can preview Light or Dark regardless of the host color scheme.
const LIGHT_TOKENS: CSSProperties = {
  colorScheme: "light",
  "--background": "oklch(1 0 0)",
  "--foreground": "oklch(0.145 0 0)",
  "--card": "oklch(1 0 0)",
  "--card-foreground": "oklch(0.145 0 0)",
  "--muted": "oklch(0.97 0 0)",
  "--muted-foreground": "oklch(0.535 0 0)",
  "--border": "oklch(0.922 0 0)",
  "--color-brand-text": "#006adc",
} as CSSProperties

const DARK_TOKENS: CSSProperties = {
  colorScheme: "dark",
  "--background": "oklch(0.145 0 0)",
  "--foreground": "oklch(0.985 0 0)",
  "--card": "oklch(0.205 0 0)",
  "--card-foreground": "oklch(0.985 0 0)",
  "--muted": "oklch(0.269 0 0)",
  "--muted-foreground": "oklch(0.708 0 0)",
  "--border": "oklch(1 0 0 / 10%)",
  "--color-brand-text": "#58a6ff",
} as CSSProperties

export function DesignKitShowcase() {
  const [scheme, setScheme] = useState<"auto" | "light" | "dark">("auto")
  const [view, setView] = useState<"all" | "data" | "layout">("all")
  const [selected, setSelected] = useState<string>("metric-strip")
  const [ratio, setRatio] = useState<number>(0.58)
  const [copied, setCopied] = useState(false)
  const [drillNote, setDrillNote] = useState<string | null>(null)

  const columns: CompactColumn<SpecimenRow>[] = [
    {
      key: "primitive",
      label: "Primitive",
      sortable: true,
      sortValue: (r) => r.primitive,
      render: (r) => <span className="font-mono text-[11px] font-medium text-foreground">{r.primitive}</span>,
    },
    {
      key: "role",
      label: "Purpose",
      hideBelow: "sm",
      render: (r) => <span className="text-muted-foreground">{r.role}</span>,
    },
    {
      key: "tokens",
      label: "Tokens",
      align: "right",
      sortable: true,
      sortValue: (r) => r.tokens,
      render: (r) => r.tokens,
    },
    {
      key: "latencyMs",
      label: "Render",
      align: "right",
      sortable: true,
      sortValue: (r) => r.latencyMs,
      render: (r) => `${r.latencyMs.toFixed(1)} ms`,
    },
  ]

  const activeRow = SPECIMEN_ROWS.find((r) => r.id === selected) ?? SPECIMEN_ROWS[0]

  const copyImport = () => {
    navigator.clipboard?.writeText(IMPORT_SNIPPET).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }).catch(() => {})
  }

  return (
    <section className="flex flex-col gap-2.5" data-design-kit-showcase>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h2 className="text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase">
            Design Kit · @log/ui
          </h2>
          <span className="font-mono text-[11px] text-muted-foreground">5 composites · shared artifact runtime</span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-border/70 bg-muted/50 p-0.5 text-[11px]">
            {(["auto", "light", "dark"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setScheme(mode)}
                className={cn(
                  "rounded-md px-2 py-0.5 capitalize transition-colors",
                  scheme === mode ? "bg-background font-medium text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode}
              </button>
            ))}
          </div>
          <Button size="xs" variant="outline" onClick={copyImport} className="gap-1 font-mono text-[10px]">
            {copied ? <Check className="size-3 text-emerald-500" /> : <Copy className="size-3" />}
            {copied ? "Copied" : "@log/ui"}
          </Button>
        </div>
      </div>

      {/* Interactive specimen canvas */}
      <div
        style={scheme === "light" ? LIGHT_TOKENS : scheme === "dark" ? DARK_TOKENS : undefined}
        className={cn(
          "flex flex-col gap-4 rounded-xl border border-border/80 bg-background p-4 text-foreground transition-colors",
          scheme === "dark" && "dark",
        )}
      >
        <PanelHeader
          icon={<Layers className="size-4" />}
          title="Specimen Surface"
          meta="web/src/design-kit"
          tabs={[
            { id: "all", label: "All", count: 5 },
            { id: "data", label: "Data", count: 3 },
            { id: "layout", label: "Layout", count: 2 },
          ]}
          activeTab={view}
          onTabChange={(id) => setView(id as "all" | "data" | "layout")}
          actions={
            <Badge variant="outline" className="font-mono text-[10px] font-normal">
              {scheme}
            </Badge>
          }
        />

        {(view === "all" || view === "data") && (
          <div className="flex flex-col gap-3">
            <MetricStrip
              items={[
                {
                  id: "primitives",
                  label: "Composites",
                  value: "5",
                  hint: "re-exported in @log/ui",
                  onClick: () => setDrillNote("MetricStrip, StatusRow, CompactTable, SplitSurface, PanelHeader"),
                },
                {
                  id: "p95",
                  label: "Render p95",
                  value: "2.1 ms",
                  delta: "-18%",
                  tone: "up",
                  spark: [3.4, 3.1, 2.8, 2.5, 2.4, 2.1],
                  onClick: () => setDrillNote("CompactTable sort + render measured at 2.1 ms p95"),
                },
                {
                  id: "contrast",
                  label: "Token parity",
                  value: "AA+",
                  delta: "light + dark",
                  tone: "neutral",
                },
                {
                  id: "runtime",
                  label: "Artifact map",
                  value: "ui.js",
                  delta: "offline",
                  tone: "up",
                },
              ]}
            />
            {drillNote && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                <span className="truncate">{drillNote}</span>
                <button
                  type="button"
                  onClick={() => setDrillNote(null)}
                  className="shrink-0 text-foreground/70 hover:text-foreground"
                >
                  clear
                </button>
              </div>
            )}

            <CompactTable
              rows={SPECIMEN_ROWS}
              columns={columns}
              rowKey={(r) => r.id}
              initialSort={{ key: "latencyMs", dir: "asc" }}
              onRowClick={(r) => setSelected(r.id)}
            />
          </div>
        )}

        {(view === "all" || view === "layout") && (
          <SplitSurface
            ratio={ratio}
            stackBelow="md"
            primary={
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
                    StatusRow states
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground">selected: {activeRow.primitive}</span>
                </div>
                <StatusList>
                  <StatusRow label="Tokens synced" state="done" frac={1} meta="index.css + artifact runtime" metric="100%" />
                  <StatusRow label="Artifact bundle" state="running" frac={0.72} meta="dist-runtime/ui.js" metric="72%" />
                  <StatusRow label="Contrast check" state="warn" frac={0.85} meta="1 custom dress override" metric="4.6:1" />
                  <StatusRow label="Blocked gate" state="blocked" meta="awaiting deploy window" metric="hold" />
                  <StatusRow label="Idle slot" state="idle" meta="ready for mount" metric="—" />
                </StatusList>
              </div>
            }
            secondary={
              <div className="flex flex-col justify-between gap-3">
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
                    SplitSurface · @container
                  </span>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    Adapts to modal, drawer, and mobile container widths without viewport breakpoints. Ratio{" "}
                    <span className="font-mono text-foreground tabular-nums">
                      {Math.round(ratio * 100)}/{Math.round((1 - ratio) * 100)}
                    </span>
                    .
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[0.4, 0.58, 0.7].map((r) => (
                    <Button
                      key={r}
                      size="xs"
                      variant={ratio === r ? "default" : "outline"}
                      onClick={() => setRatio(r)}
                      className="font-mono text-[10px]"
                    >
                      {Math.round(r * 100)}/{Math.round((1 - r) * 100)}
                    </Button>
                  ))}
                </div>
                <div className="rounded-lg border border-border/70 bg-muted/40 px-2.5 py-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
                  {IMPORT_SNIPPET}
                </div>
              </div>
            }
          />
        )}
      </div>
    </section>
  )
}
