// Sub-panels for the unified Live Organigram:
// 1. OrganInspector: node inspector (McCallum real counts, VSM role, live scopes, obligations, thinking, traffic)
// 2. OrganigramMatrix: Obligations x Organs matrix drawer (rows = open todos/PRs, columns = owning organs)
// 3. LocalChartView: zoomable mereotopological local chart φ of any room/organ (reusing topos-layout.ts)
import { useMemo } from "react"
import { ArrowLeft, ArrowUpRight, FileText, Folder, FolderTree, Layers, ListTodo, X } from "lucide-react"
import { openArtifact, useArtifactCatalog } from "@/components/ArtifactCard"
import {
  formatTruthSummary,
  type MeshLink,
  type MeshNode,
  type MeshPacketKind,
} from "@/components/explorer/mesh-layout"
import type { SheafData } from "@/components/explorer/sheaf-layout"
import { curvePath, layoutTopos, veeHead } from "@/components/explorer/topos-layout"
import { openTodo } from "@/components/TodoModal"
import { closeAll, openModal } from "@/lib/modals"
import type { ObligationRow, ObligationTone, OwnerObligations } from "@/lib/obligations"

export interface InspectorHistoryItem {
  id: string
  dir: "in" | "out" | "think"
  kind: MeshPacketKind | "think"
  peer?: string
  headline?: string
  tool?: string
  text: string
  t: string
}

const kindTone = (kind: MeshPacketKind | "think"): "accent" | "alert" | "ink" => {
  if (kind === "mcp" || kind === "think") return "accent"
  if (kind === "ask" || kind === "worker") return "alert"
  return "ink"
}

const rowStateLabel = (row: ObligationRow): string => {
  if (row.gated) return "your move"
  if (row.deployGateCount > 0) return "deploy gate"
  if (row.overdue) return "overdue"
  if (row.prHoldCount > 0) return `${row.prHoldCount} PR hold`
  if (row.prs.length > 0) return `${row.prs.length} PR`
  if (row.running) return "running"
  return row.status
}

const openThreadId = (cid: number) => {
  if (cid === 1) closeAll()
  else openModal({ kind: "artifact", id: cid })
}

export function OrganInspector({
  node,
  bucket,
  history,
  links,
  canZoom,
  labelFor,
  onClose,
  onZoomIn,
  onFilterTodos,
  onOpenInFiles,
}: {
  node: MeshNode
  bucket?: OwnerObligations
  history: InspectorHistoryItem[]
  links: MeshLink[]
  canZoom: boolean
  labelFor: (id: string) => string
  onClose: () => void
  onZoomIn: (cid: number) => void
  onFilterTodos: (ownerId: number, label: string) => void
  onOpenInFiles?: (targetId: number) => void
}) {
  const { list, rooms } = useArtifactCatalog()
  const thoughts = history.filter((h) => h.dir === "think").slice(0, 6)
  const traffic = history.filter((h) => h.dir !== "think").slice(0, 12)
  const m = node.metrics
  const truthLinks = links.filter((l) => (l.from === node.id || l.to === node.id) && l.truths && (l.edgeCount ?? 0) > 0)
  const roomChildren = useMemo(() => {
    if (!node.cid || node.cid === 1) return []
    const subRooms = rooms
      .filter((r) => r.home === node.cid)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .map((r) => ({ id: r.id, title: r.title, kind: "room" as const }))
    const arts = list
      .filter((a) => a.home === node.cid)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .map((a) => ({ id: a.id, title: a.title, kind: "artifact" as const }))
    return [...subRooms, ...arts].slice(0, 10)
  }, [node.cid, list, rooms])

  return (
    <aside className="mesh-inspector" aria-label={`${node.label} inspector`} data-mesh-inspector>
      <div className="mesh-ins-head">
        <div className="min-w-0">
          <div className="mesh-ins-title">
            {node.label}
            {node.cid ? <span className="ml-1.5 font-mono text-xs text-muted-foreground">#{node.cid}</span> : null}
            {node.vsm ? <span className="ml-2 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">{node.vsm}</span> : null}
          </div>
          <div className="mesh-ins-sub">{node.role}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canZoom && node.cid && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => onZoomIn(node.cid!)}
              title="Zoom into local chart φ"
              data-zoom-phi
            >
              <Layers className="size-3" />
              <span>φ</span>
            </button>
          )}
          {node.cid && node.cid !== 1 && onOpenInFiles && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => onOpenInFiles(node.cid!)}
              title={`Open ${node.label} in Files`}
              data-inspector-files={node.cid}
            >
              <FolderTree className="size-3" />
              <span>Files</span>
            </button>
          )}
          {node.cid && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => openThreadId(node.cid!)}
              title="Open thread"
              data-inspector-open={node.cid}
            >
              <span>Open</span>
              <ArrowUpRight className="size-3" />
            </button>
          )}
          <button type="button" className="mesh-btn" onClick={onClose} aria-label="Close inspector">
            <X className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Scopes, boundary state, and McCallum real counts */}
      <div className="mesh-ins-scopes">
        {node.scopeRead && <span className="mesh-pill" data-tone={node.status === "active" ? "accent" : undefined}>{node.scopeRead}</span>}
        {node.scopeSend && <span className="mesh-pill">{node.scopeSend}</span>}
        {node.status === "historical" && <span className="mesh-pill">historical (no grant)</span>}
        {node.zone === "unconnected" && <span className="mesh-pill">unconnected</span>}
        {m && m.turns > 0 && <span className="mesh-pill">{m.turns} turns</span>}
        {m && m.childCount > 0 && <span className="mesh-pill">{m.childCount} threads</span>}
        {m && m.runningWorkers > 0 && <span className="mesh-pill" data-tone="accent">{m.runningWorkers} running</span>}
        {m && m.queuedMail > 0 && <span className="mesh-pill" data-tone="amber">{m.queuedMail} queued mail</span>}
        {bucket && bucket.openCount > 0 && node.cid && (
          <button
            type="button"
            className="mesh-pill cursor-pointer"
            data-tone={bucket.tone === "destructive" ? "alert" : bucket.tone === "amber" ? "amber" : "accent"}
            onClick={() => onFilterTodos(node.cid!, node.label)}
            data-flip-owner-todos={node.cid}
          >
            <ListTodo className="mr-1 size-3" />
            <span>{bucket.openCount} {bucket.openCount === 1 ? "todo" : "todos"}</span>
          </button>
        )}
      </div>

      <div className="mesh-ins-body">
        {roomChildren.length > 0 && (
          <div>
            <div className="mesh-sec-label">Places inside ({roomChildren.length})</div>
            <div className="flex flex-wrap gap-1.5">
              {roomChildren.map((child) => (
                <button
                  key={`${child.kind}-${child.id}`}
                  type="button"
                  data-inspector-child={child.id}
                  onClick={() => {
                    if (child.kind === "room" && onOpenInFiles) onOpenInFiles(child.id)
                    else openArtifact(child.id)
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border/80 bg-background/80 px-2 py-1 text-xs text-foreground transition-colors hover:border-foreground/45 hover:bg-muted"
                  title={child.kind === "room" ? `Open ${child.title} room in Files` : `Open ${child.title}`}
                >
                  {child.kind === "room" ? <Folder className="size-3 shrink-0 opacity-75" /> : <FileText className="size-3 shrink-0 opacity-75" />}
                  <span className="max-w-36 truncate">{child.title}</span>
                  <ArrowUpRight className="size-2.5 shrink-0 opacity-60" />
                </button>
              ))}
            </div>
          </div>
        )}

        {bucket && bucket.rows.length > 0 && (
          <div>
            <div className="mesh-sec-label">Obligations ({bucket.rows.length})</div>
            <div className="flex flex-col gap-1.5">
              {bucket.rows.slice(0, 6).map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => openTodo(row.id)}
                  className="mesh-card text-left hover:border-foreground/40"
                  data-kind={row.tone === "destructive" ? "ask" : undefined}
                >
                  <div className="mesh-card-meta">
                    <span className="mesh-card-tag" data-tone={row.tone === "destructive" ? "alert" : row.tone === "brand" ? "accent" : undefined}>
                      {row.id}
                    </span>
                    <span>{rowStateLabel(row)}</span>
                  </div>
                  {row.text}
                </button>
              ))}
            </div>
          </div>
        )}

        {truthLinks.length > 0 && (
          <div>
            <div className="mesh-sec-label">Delivery state (read ≠ incorporated)</div>
            <div className="flex flex-col gap-1.5">
              {truthLinks.slice(0, 5).map((lk) => {
                const peer = lk.from === node.id ? lk.to : lk.from
                return (
                  <div key={lk.id} className="mesh-card">
                    <div className="mesh-card-meta">
                      <span>{labelFor(peer)}</span>
                      <span>{lk.settled ? "settled" : "open"}</span>
                    </div>
                    <div className="font-mono text-[11px] text-muted-foreground">{formatTruthSummary(lk.truths!)}</div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {thoughts.length > 0 && (
          <div>
            <div className="mesh-sec-label">Thinking stream ({thoughts.length})</div>
            <div className="flex flex-col gap-2">
              {thoughts.map((th) => (
                <div key={th.id} className="mesh-card" data-kind="think">
                  <div className="mesh-card-meta">
                    <span className="mesh-card-tag" data-tone="accent">
                      {th.headline || "Thinking"}
                    </span>
                    <span>{th.tool ? `${th.tool}  ${th.t}` : th.t}</span>
                  </div>
                  {th.text}
                </div>
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="mesh-sec-label">Mesh traffic ({traffic.length})</div>
          {traffic.length > 0 ? (
            <div className="flex flex-col gap-2">
              {traffic.map((mItem) => (
                <div key={mItem.id} className="mesh-card" data-kind={mItem.kind}>
                  <div className="mesh-card-meta">
                    <span className="mesh-card-tag" data-tone={kindTone(mItem.kind)}>
                      {mItem.kind.toUpperCase()} {mItem.dir === "out" ? `→ ${labelFor(mItem.peer ?? "")}` : `← ${labelFor(mItem.peer ?? "")}`}
                    </span>
                    <span>{mItem.t}</span>
                  </div>
                  {mItem.text}
                </div>
              ))}
            </div>
          ) : (
            <div className="mesh-card text-muted-foreground">
              {node.zone === "unconnected"
                ? "Not connected to Log."
                : node.status === "historical"
                  ? "Historical provenance only (no active grant)."
                  : "Quiet in the current stream window."}
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}

export function OrganigramMatrix({
  rows,
  organs,
  onSelectOrgan,
  onFlipToOrganTodos,
  onClose,
}: {
  rows: ObligationRow[]
  organs: { id: number; label: string; count: number; tone: ObligationTone }[]
  onSelectOrgan: (id: string) => void
  onFlipToOrganTodos: (ownerId: number, label: string) => void
  onClose: () => void
}) {
  return (
    <section className="mesh-matrix" aria-label="Obligations matrix" data-mesh-matrix>
      <div className="mesh-ins-head">
        <div>
          <div className="mesh-ins-title">Obligations × Organs</div>
          <div className="mesh-ins-sub">{rows.length} open obligations across {organs.length} active organs</div>
        </div>
        <button type="button" className="mesh-btn" onClick={onClose} aria-label="Close matrix">
          <X className="size-3.5" />
        </button>
      </div>
      <div className="mesh-matrix-scroll">
        <table className="mesh-matrix-table">
          <thead>
            <tr>
              <th>Obligation</th>
              <th>State</th>
              {organs.map((o) => (
                <th key={o.id} className="mesh-matrix-cell">
                  <button
                    type="button"
                    className="cursor-pointer underline-offset-2 hover:underline"
                    onClick={() => onFlipToOrganTodos(o.id, o.label)}
                    title={`Flip to Todos filtered by ${o.label}`}
                  >
                    {o.label} ({o.count})
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <button
                    type="button"
                    onClick={() => openTodo(r.id)}
                    className="cursor-pointer text-left hover:underline"
                  >
                    <span className="mr-1.5 font-mono text-[10.5px] text-muted-foreground">{r.id}</span>
                    <span>{r.text}</span>
                  </button>
                </td>
                <td className="whitespace-nowrap font-mono text-[10.5px] text-muted-foreground">{rowStateLabel(r)}</td>
                {organs.map((o) => {
                  const hit = r.ownerId === o.id || r.roomId === o.id
                  return (
                    <td key={o.id} className="mesh-matrix-cell">
                      {hit ? (
                        <button
                          type="button"
                          onClick={() => onSelectOrgan(String(o.id))}
                          className="mesh-pill cursor-pointer"
                          data-tone={r.tone === "destructive" ? "alert" : r.tone === "amber" ? "amber" : "accent"}
                          title={`Focus ${o.label} on organigram`}
                        >
                          {r.gated ? "gate" : r.deployGateCount > 0 || r.prHoldCount > 0 ? "PR" : "●"}
                        </button>
                      ) : (
                        <span className="text-muted-foreground/30">—</span>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export function LocalChartView({
  sheaf,
  regionId,
  width,
  height,
  onBack,
}: {
  sheaf: SheafData
  regionId: number
  width: number
  height: number
  onBack: () => void
}) {
  const layout = useMemo(
    () => layoutTopos({ data: sheaf, width: Math.max(340, width), height: Math.max(280, height), scope: "all", selected: regionId }),
    [height, regionId, sheaf, width],
  )
  const chart = layout.chart
  const title = sheaf.nodes.find((n) => n.id === regionId)?.title ?? `#${regionId}`

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-local-chart={regionId}>
      <div className="mesh-zoom-bar">
        <div className="flex items-center gap-2">
          <button type="button" className="mesh-btn mesh-btn-outline" onClick={onBack}>
            <ArrowLeft className="size-3" />
            <span>Organigram</span>
          </button>
          <span className="font-medium">φ({title})</span>
          <span className="font-mono text-[11px] text-muted-foreground">
            {chart ? `${chart.points.length} threads` : "no sub-chart"}
          </span>
        </div>
        <button type="button" className="mesh-btn mesh-btn-outline" onClick={() => openThreadId(regionId)}>
          <span>Open thread</span>
          <ArrowUpRight className="size-3" />
        </button>
      </div>
      {chart ? (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <svg
            viewBox={`${chart.box.x - 16} ${chart.box.y - 16} ${chart.box.w + 32} ${chart.box.h + 32}`}
            className="mx-auto block h-full max-h-[620px] w-full"
          >
            <rect x={chart.box.x} y={chart.box.y} width={chart.box.w} height={chart.box.h} rx={10} className="mesh-zone-fill" />
            {chart.arrows.map((a) => (
              <g key={a.id}>
                <path
                  d={curvePath(a.curve)}
                  fill="none"
                  stroke={a.settled ? "var(--mesh-ink)" : "var(--mesh-accent)"}
                  strokeWidth={1.3}
                  strokeDasharray={a.settled ? undefined : "4 3"}
                />
                <path
                  d={veeHead(a.curve, 6)}
                  fill="none"
                  stroke={a.settled ? "var(--mesh-ink)" : "var(--mesh-accent)"}
                  strokeWidth={1.3}
                />
              </g>
            ))}
            {chart.points.map((pt) => (
              <g key={pt.id} className="mesh-node" tabIndex={0} role="button" onClick={() => openThreadId(pt.id)}>
                <circle cx={pt.x} cy={pt.y} r={7} className="mesh-node-body" />
                <text x={pt.x + 13} y={pt.y} dominantBaseline="central" className="mesh-node-label">
                  {pt.title}
                </text>
              </g>
            ))}
          </svg>
        </div>
      ) : (
        <div className="py-12 text-center text-xs text-muted-foreground">No child threads inside this node.</div>
      )}
    </div>
  )
}
