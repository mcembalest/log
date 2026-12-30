// Sub-panels for the unified Live Organigram:
// 1. OrganInspector: node inspector (McCallum real counts, VSM role, live scopes, declared device links, obligations, thinking, traffic)
// 2. OrganigramMatrix: Obligations x Organs matrix drawer (rows = open todos/PRs, columns = owning organs)
import { useMemo } from "react"
import { ArrowUpRight, FileText, Folder, FolderTree, GitPullRequest, Layers, ListTodo, MessageSquare, X } from "lucide-react"
import { openArtifact, useArtifactCatalog } from "@/components/ArtifactCard"
import { BrandMark } from "@/components/BrandMarks"
import {
  formatTruthSummary,
  type MeshLink,
  type MeshNode,
  type MeshPacketKind,
} from "@/components/explorer/mesh-layout"
import { openTodo } from "@/components/TodoModal"
import { closeAll, openModal } from "@/lib/modals"
import { Spark } from "@/components/explorer/ThreadLedger"
import { fmtCount, fmtUsd, useExplorerThreads } from "@/components/explorer/types"
import { partnersOf, spendOf, threadName } from "@/lib/thread-ledger"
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

const kindTone = (kind: MeshPacketKind | "think"): "accent" | "alert" | "ink" | "request" | "support" | "scope" => {
  if (kind === "think") return "accent"
  if (kind === "mcp") return "scope"
  if (kind === "ask" || kind === "worker") return "request"
  if (kind === "report") return "support"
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

// One thread's last 7 days: what it cost, what it did, who it talks to and what memory it is cited in.
function InspectorWeek({ id }: { id: number }) {
  const { data } = useExplorerThreads(7)
  const byId = useMemo(() => new Map(data?.threads.map((t) => [t.id, t])), [data])
  const partners = useMemo(() => partnersOf(data?.edges ?? [], id).filter((p) => byId.has(p.id)).slice(0, 5), [data, id, byId])
  const t = byId.get(id)
  if (!t || (!t.turns && !t.said && !t.jobs.n && !spendOf(t) && !partners.length && !t.knows.length)) return null
  const facts: [string, string, string][] = [
    ["Spend", fmtUsd(spendOf(t)), t.jobs.usd > 0 ? `${fmtUsd(t.jobs.usd)} on workers` : ""],
    ["Turns", fmtCount(t.turns), t.said ? `${fmtCount(t.said)} from you` : ""],
    ["Workers", fmtCount(t.jobs.n), ""],
  ]
  return (
    <div data-inspector-week={id}>
      <div className="mesh-sec-label">Last 7 days</div>
      <dl className="mesh-week">
        {facts.map(([label, value, note]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
            {note && <dd className="mesh-week-note">{note}</dd>}
          </div>
        ))}
      </dl>
      <Spark values={t.spark} className="mesh-week-spark" />
      {partners.length > 0 && (
        <table className="mesh-week-mail">
          <thead>
            <tr>
              <th>Talks to</th>
              <th>Sent</th>
              <th>Received</th>
            </tr>
          </thead>
          <tbody>
            {partners.map((p) => (
              <tr key={p.id}>
                <td>
                  <button type="button" onClick={() => openThreadId(p.id)}>
                    {threadName(byId.get(p.id)!)}
                  </button>
                </td>
                <td>{p.sent || "–"}</td>
                <td>{p.received || "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {t.knows.length > 0 && (
        <p className="mesh-week-knows">
          Cited in memory: {t.knows.slice(0, 6).join(", ")}
          {t.knows.length > 6 ? ` and ${t.knows.length - 6} more` : ""}
        </p>
      )}
    </div>
  )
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
  onZoomTodosRoom,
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
  onZoomTodosRoom?: (roomId: number) => void
  onFilterTodos: (ownerId: number, label: string) => void
  onOpenInFiles?: (targetId: number) => void
}) {
  const { list, rooms } = useArtifactCatalog()
  const thoughts = history.filter((h) => h.dir === "think").slice(0, 6)
  const traffic = history.filter((h) => h.dir !== "think").slice(0, 12)
  const m = node.metrics
  const truthLinks = links.filter((l) => (l.from === node.id || l.to === node.id) && l.truths && (l.edgeCount ?? 0) > 0)
  const declaredLinks = links.filter((l) => (l.from === node.id || l.to === node.id) && l.declared)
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
  const primaryArtifact = useMemo(
    () => roomChildren.find((c) => c.kind === "artifact"),
    [roomChildren],
  )
  const latestPr = useMemo(() => {
    for (const row of bucket?.rows ?? []) {
      const pr = row.prs[0]
      if (pr && pr.repo && pr.number) {
        return {
          repo: pr.repo,
          number: pr.number,
          url: `https://github.com/${pr.repo}/pull/${pr.number}`,
        }
      }
    }
    return undefined
  }, [bucket])

  return (
    <aside className="mesh-inspector" aria-label={`${node.label} inspector`} data-mesh-inspector>
      <div className="mesh-ins-head">
        <div className="min-w-0">
          <div className="mesh-ins-title inline-flex items-center gap-1.5">
            {node.brand && <BrandMark name={node.brand} size={18} />}
            {node.secondaryBrand && <BrandMark name={node.secondaryBrand} size={16} mono />}
            <span>{node.label}</span>
            {node.cid ? <span className="ml-1 font-mono text-xs text-muted-foreground">#{node.cid}</span> : null}
            {node.vsm ? <span className="ml-1.5 font-mono text-meta uppercase tracking-wider text-muted-foreground">{node.vsm}</span> : null}
          </div>
          <div className="mesh-ins-sub">{node.role}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canZoom && node.cid && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => onZoomIn(node.cid!)}
              title="Explore this folder"
              data-zoom-phi
            >
              <Layers className="size-3" />
              <span>Zoom</span>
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

      {/* Direct 1-click jump bar (Thread, Primary Artifact, Room Goals/Kanban, Files, Latest PR) */}
      {node.cid && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border/70 px-3 py-2" data-inspector-jumps={node.cid}>
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            onClick={() => openThreadId(node.cid!)}
            data-inspector-jump="thread"
          >
            <MessageSquare className="size-3" />
            <span>Thread</span>
          </button>
          {primaryArtifact && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => openArtifact(primaryArtifact.id)}
              title={`Open ${primaryArtifact.title}`}
              data-inspector-jump="artifact"
            >
              <FileText className="size-3" />
              <span className="max-w-28 truncate">{primaryArtifact.title}</span>
            </button>
          )}
          {node.room && onZoomTodosRoom ? (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => onZoomTodosRoom(node.cid!)}
              title={`Open ${node.label} Folder Goals & Kanban`}
              data-inspector-jump="room-todos"
            >
              <ListTodo className="size-3" />
              <span>Folder Goals</span>
            </button>
          ) : (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => onFilterTodos(node.cid!, node.label)}
              title={`Filter Todos to ${node.label}`}
              data-inspector-jump="owner-todos"
            >
              <ListTodo className="size-3" />
              <span>Goals</span>
            </button>
          )}
          {node.cid !== 1 && onOpenInFiles && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => onOpenInFiles(node.cid!)}
              data-inspector-jump="files"
            >
              <FolderTree className="size-3" />
              <span>Files</span>
            </button>
          )}
          {latestPr?.url && (
            <a
              href={latestPr.url}
              target="_blank"
              rel="noreferrer"
              className="mesh-btn mesh-btn-outline"
              data-inspector-jump="pr"
            >
              <GitPullRequest className="size-3" />
              <span>PR #{latestPr.number}</span>
              <ArrowUpRight className="size-3" />
            </a>
          )}
        </div>
      )}

      {/* Separate Read / Send scope rows (read != send) + config error surfacing */}
      {(node.scopeRead || node.scopeSend || node.configError) && (
        <div className="flex flex-col gap-1.5 border-b border-border/70 bg-muted/30 px-3 py-2 text-meta" data-inspector-grants>
          {node.configError && (
            <div className="rounded border border-destructive/40 bg-destructive/10 px-2 py-1 font-mono text-meta text-destructive" data-config-error>
              Config error: {node.configError}
            </div>
          )}
          {node.scopeRead && (
            <div className="flex items-center justify-between gap-2" data-grant-row="read">
              <span className="font-mono text-meta uppercase tracking-wider text-muted-foreground">Read grant</span>
              <span className="mesh-pill" data-tone="scope">{node.scopeRead}</span>
            </div>
          )}
          {node.scopeSend && (
            <div className="flex items-center justify-between gap-2" data-grant-row="send">
              <span className="font-mono text-meta uppercase tracking-wider text-muted-foreground">Send grant</span>
              <span className="mesh-pill" data-tone={node.configError ? "alert" : node.status === "active" ? "scope" : undefined}>
                {node.scopeSend}
              </span>
            </div>
          )}
          {node.clientId && (
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-meta uppercase tracking-wider text-muted-foreground">Grant ID</span>
              <span className="font-mono text-meta text-muted-foreground">{node.clientId}</span>
            </div>
          )}
        </div>
      )}

      {node.volume && (
        <div className="flex items-end justify-between gap-3 border-b border-border/70 px-3 py-2 text-xs" data-inspector-volume>
          <span>
            {fmtCount(node.volume.total)} messages sent
            <span className="block text-meta text-muted-foreground">{fmtCount(node.volume.days.reduce((a, b) => a + b, 0))} in the last 30 days</span>
          </span>
          <svg viewBox="0 0 120 24" className="h-6 w-30 shrink-0" aria-hidden="true">
            {node.volume.days.map((n, i) => {
              const h = n && Math.max(1, 23 * Math.sqrt(n / Math.max(...node.volume!.days)))
              return n ? <rect key={i} x={i * 4} y={24 - h} width={3.2} height={h} fill="var(--mesh-accent)" /> : null
            })}
          </svg>
        </div>
      )}
      {node.gathered && (
        <ul className="border-b border-border/70 px-1.5 py-1.5 text-xs" data-inspector-gathered>
          {node.gathered.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                disabled={t.deleted}
                onClick={() => openThreadId(t.id)}
                className="flex w-full items-center justify-between gap-3 rounded px-1.5 py-1 text-left enabled:cursor-pointer enabled:hover:bg-muted disabled:text-muted-foreground"
              >
                <span className="truncate">{t.title}{t.deleted ? " (deleted)" : ""}</span>
                <span className="shrink-0 font-mono text-meta text-muted-foreground">{fmtCount(t.total)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Boundary state and McCallum real counts */}
      <div className="mesh-ins-scopes">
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
        {node.cid ? <InspectorWeek id={node.cid} /> : null}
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
                  title={child.kind === "room" ? `Open ${child.title} folder in Files` : `Open ${child.title}`}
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

        {declaredLinks.length > 0 && (
          <div data-declared-links>
            <div className="mesh-sec-label">Declared device links ({declaredLinks.length})</div>
            <div className="mb-1.5 text-meta text-muted-foreground">
              Declared in mesh config — MCP traffic is attributed by grant app name, not originating device.
            </div>
            <div className="flex flex-col gap-1.5">
              {declaredLinks.map((lk) => {
                const peer = lk.from === node.id ? lk.to : lk.from
                return (
                  <div key={lk.id} className="mesh-card">
                    <div className="mesh-card-meta">
                      <span>{labelFor(peer)}</span>
                      <span className="mesh-pill">declared</span>
                    </div>
                  </div>
                )
              })}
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
                    <div className="font-mono text-meta text-muted-foreground">{formatTruthSummary(lk.truths!)}</div>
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
                    <span className="mr-1.5 font-mono text-meta text-muted-foreground">{r.id}</span>
                    <span>{r.text}</span>
                  </button>
                </td>
                <td className="whitespace-nowrap font-mono text-meta text-muted-foreground">{rowStateLabel(r)}</td>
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
