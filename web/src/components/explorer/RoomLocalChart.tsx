// Room-scoped local topos chart (#topos/room/<id>): wired directly to GET /api/explorer/sheaf?days=<d>&room=<id>.
// Renders recursive room zoom with clickable ancestor breadcrumbs, explicit crossing-edge boundary stubs
// (stable IDs, each edge counted once), honest cutoff notice when server truncation reports cut, and 1-click
// Files / Open thread / Todos actions while keeping the surrounding Organigram toolbar & ActivePlacesStrip visible.
import { useMemo, useState } from "react"
import { ArrowLeft, ArrowUpRight, ChevronRight, FileText, Folder, FolderTree, Layers, ListTodo, RefreshCw, X } from "lucide-react"
import { openArtifact, useArtifactCatalog } from "@/components/ArtifactCard"
import { buildRoomChartLayout, type RoomChartNode, type RoomChartStub } from "@/components/explorer/room-chart-layout"
import { formatTruncationNotice, useSheaf } from "@/components/explorer/sheaf-layout"
import { quadPath } from "@/components/explorer/mesh-layout"
import { markerId, VisualGrammarDefs } from "@/components/explorer/VisualGrammarSvg"
import { closeAll } from "@/lib/modals"

type Selection =
  | { kind: "node"; node: RoomChartNode }
  | { kind: "stub"; stub: RoomChartStub }
  | null

const openThreadOrMain = (id: number) => {
  if (id === 1) closeAll()
  else openArtifact(id)
}

const fmtStubDirection = (inCount: number, outCount: number): string => {
  if (inCount > 0 && outCount > 0) return `← ${inCount}  → ${outCount}`
  if (inCount > 0) return `← ${inCount} in`
  if (outCount > 0) return `→ ${outCount} out`
  return "crossing"
}

export function RoomLocalChart({
  roomId,
  days = 7,
  onExitRoom,
  onZoomRoom,
  onZoomTodosRoom,
  onOpenInFiles,
  onFlipToOwnerTodos,
}: {
  roomId: number
  days?: number
  onExitRoom: () => void
  onZoomRoom: (nextRoomId: number) => void
  onZoomTodosRoom?: (roomId: number) => void
  onOpenInFiles?: (targetId?: number) => void
  onFlipToOwnerTodos: (ownerId: number, label: string) => void
}) {
  const [nonce, setNonce] = useState(0)
  const [selection, setSelection] = useState<Selection>(null)
  const { data, loading, failed, notFound } = useSheaf(days, nonce, roomId)
  const { list: catalogList } = useArtifactCatalog()
  const primaryArtifact = useMemo(
    () =>
      catalogList
        .filter((a) => a.home === roomId)
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0],
    [catalogList, roomId],
  )

  const layout = useMemo(() => (data ? buildRoomChartLayout(data, roomId) : null), [data, roomId])
  const ancestors = data?.scope?.kind === "room" ? data.scope.ancestors : [{ id: 1, title: "Main" }, { id: roomId, title: layout?.title ?? `#${roomId}` }]
  const truncationNotice = formatTruncationNotice(data?.truncation, data?.now)

  const totalOpenTodos = useMemo(() => {
    if (!data) return 0
    return data.nodes.reduce((sum, n) => sum + n.openTodos, 0)
  }, [data])

  const selectedId = selection ? (selection.kind === "node" ? selection.node.id : selection.stub.stub.id) : null
  const isEdgeHighlighted = (fromId: number, toId: number) =>
    selectedId == null ? true : fromId === selectedId || toId === selectedId

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-local-chart={roomId} data-room-zoom={roomId}>
      {/* Breadcrumb + direct 1-click room actions + honest truncation badge */}
      <div className="mesh-zoom-bar flex-wrap gap-2" data-room-breadcrumb>
        <nav aria-label="Folder scope breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1">
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            onClick={onExitRoom}
            title="Back to full Log Organigram"
            data-breadcrumb-root
          >
            <ArrowLeft className="size-3" />
            <span>Main</span>
          </button>
          {ancestors
            .filter((a) => a.id !== 1)
            .map((anc, idx, arr) => {
              const isCurrent = idx === arr.length - 1 || anc.id === roomId
              return (
                <span key={anc.id} className="inline-flex min-w-0 items-center gap-1">
                  <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
                  {isCurrent ? (
                    <span className="truncate px-1 font-medium text-foreground" data-breadcrumb-current={anc.id}>
                      {anc.title}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="mesh-btn mesh-btn-outline"
                      onClick={() => {
                        setSelection(null)
                        onZoomRoom(anc.id)
                      }}
                      data-breadcrumb-ancestor={anc.id}
                    >
                      <span className="max-w-32 truncate">{anc.title}</span>
                    </button>
                  )}
                </span>
              )
            })}
          {layout && (
            <span className="ml-1.5 font-mono text-[11px] text-muted-foreground">
              {data?.scope?.kind === "room" ? `${data.scope.nodeCount} nodes` : `${layout.nodes.length} nodes`}
              {layout.stubs.length > 0 ? `  ${layout.stubs.length} external` : ""}
              {layout.uniqueCrossingEdgeCount > 0 ? `  ${layout.uniqueCrossingEdgeCount} crossing` : ""}
            </span>
          )}
        </nav>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {truncationNotice && (
            <span
              data-truncation-badge
              className="mesh-pill"
              data-tone="amber"
              title={`Server capped folder query at ${data?.truncation?.edgeLimit ?? 140} edges / ${data?.truncation?.workerLimit ?? 180} workers`}
            >
              {truncationNotice}
            </span>
          )}
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            onClick={() => setNonce((n) => n + 1)}
            title="Refresh folder activity"
            aria-label="Refresh folder activity"
          >
            <RefreshCw className="size-3" />
          </button>
          {onZoomTodosRoom ? (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => onZoomTodosRoom(roomId)}
              title="Open this folder's Goals & Kanban board"
              data-room-open-goals={roomId}
            >
              <ListTodo className="size-3" />
              <span>{totalOpenTodos > 0 ? `Folder Goals (${totalOpenTodos})` : "Folder Goals"}</span>
            </button>
          ) : (
            totalOpenTodos > 0 && (
              <button
                type="button"
                className="mesh-btn mesh-btn-outline"
                onClick={() => onFlipToOwnerTodos(roomId, layout?.title ?? `Folder #${roomId}`)}
                title="View open todos for this folder"
              >
                <ListTodo className="size-3" />
                <span>{totalOpenTodos}</span>
              </button>
            )
          )}
          {primaryArtifact && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => openArtifact(primaryArtifact.id)}
              title={`Open primary file ${primaryArtifact.title}`}
              data-room-open-artifact={primaryArtifact.id}
            >
              <FileText className="size-3" />
              <span className="max-w-28 truncate">{primaryArtifact.title}</span>
            </button>
          )}
          {onOpenInFiles && (
            <button
              type="button"
              className="mesh-btn mesh-btn-outline"
              onClick={() => onOpenInFiles(roomId)}
              title="Open this folder in Files"
              data-room-open-files={roomId}
            >
              <FolderTree className="size-3" />
              <span>Files</span>
            </button>
          )}
          <button
            type="button"
            className="mesh-btn mesh-btn-outline"
            onClick={() => openThreadOrMain(roomId)}
            title="Open folder thread"
            data-room-open-thread={roomId}
          >
            <span>Open thread</span>
            <ArrowUpRight className="size-3" />
          </button>
        </div>
      </div>

      {/* Main room chart stage */}
      {notFound ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center" data-room-not-found>
          <div className="text-sm font-medium text-foreground">Folder #{roomId} not found</div>
          <div className="max-w-sm text-xs text-muted-foreground">
            This folder is unavailable. Return to the full Organigram or choose another folder in Files.
          </div>
          <button type="button" className="mesh-btn mesh-btn-outline" onClick={onExitRoom}>
            <ArrowLeft className="size-3" />
            <span>Back to Organigram</span>
          </button>
        </div>
      ) : failed && !layout ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <div className="text-xs text-muted-foreground">Could not load folder #{roomId}.</div>
          <button type="button" className="mesh-btn mesh-btn-outline" onClick={() => setNonce((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : loading && !layout ? (
        <div className="flex flex-1 items-center justify-center p-8 text-xs text-muted-foreground">
          Loading folder #{roomId}…
        </div>
      ) : layout ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            className="min-h-0 flex-1 overflow-auto p-2 sm:p-4"
            onClick={() => setSelection(null)}
          >
            <svg
              viewBox={`0 0 ${layout.vbW} ${layout.vbH}`}
              preserveAspectRatio="xMidYMid meet"
              className="mx-auto block h-full max-h-[680px] w-full"
              role="img"
              aria-label={`${layout.title} folder activity`}
            >
              <VisualGrammarDefs prefix="room-vg" />
              {/* Exterior rail headers */}
              {layout.stubs.some((s) => s.side === "left") && (
                <text x={106} y={26} textAnchor="middle" className="mesh-zone-title">
                  EXTERNAL IN
                </text>
              )}
              {layout.stubs.some((s) => s.side === "right") && (
                <text x={layout.vbW - 106} y={26} textAnchor="middle" className="mesh-zone-title">
                  EXTERNAL OUT
                </text>
              )}

              {/* Room boundary membrane */}
              <rect
                x={layout.membrane.x}
                y={layout.membrane.y}
                width={layout.membrane.w}
                height={layout.membrane.h}
                rx={16}
                className="mesh-zone-fill"
              />
              <rect
                x={layout.membrane.x - 4}
                y={layout.membrane.y - 4}
                width={layout.membrane.w + 8}
                height={layout.membrane.h + 8}
                rx={19}
                className="mesh-zone-membrane"
              />
              <text
                x={layout.membrane.x + layout.membrane.w / 2}
                y={layout.membrane.y - 14}
                textAnchor="middle"
                className="mesh-zone-title"
              >
                {layout.title.toUpperCase()} SUBSITE
              </text>

              {/* Interior edges */}
              <g data-room-interior-edges>
                {layout.interiorBundles.map((b) => {
                  const emph = isEdgeHighlighted(b.fromId, b.toId)
                  return (
                    <path
                      key={b.id}
                      d={quadPath({ x: b.fromX, y: b.fromY }, { x: b.toX, y: b.toY }, b.bend)}
                      className="mesh-edge"
                      data-kind="mail"
                      data-dim={!emph}
                      data-emph={selectedId != null && emph}
                      strokeDasharray={b.settled ? undefined : "4 3"}
                    />
                  )
                })}
              </g>

              {/* Crossing edges across the room membrane (each edge ID counted once) */}
              <g data-room-crossing-edges>
                {layout.crossingBundles.map((b) => {
                  const emph = isEdgeHighlighted(b.fromId, b.toId)
                  const flowKind = b.crossing === "in" ? "request" : "support"
                  const mId = markerId("room-vg", flowKind)
                  return (
                    <path
                      key={b.id}
                      data-crossing-bundle={b.id}
                      data-crossing-count={b.count}
                      d={quadPath({ x: b.fromX, y: b.fromY }, { x: b.toX, y: b.toY }, b.bend)}
                      className={`mesh-edge mesh-edge--${flowKind}`}
                      data-kind={b.crossing === "in" ? "mcp" : "ask"}
                      data-flow={flowKind}
                      data-dim={!emph}
                      data-emph={selectedId != null && emph}
                      strokeDasharray={b.settled ? undefined : "5 3"}
                      markerEnd={mId ? `url(#${mId})` : undefined}
                    />
                  )
                })}
              </g>

              {/* Interior nodes (room hub, recursive child sub-rooms, direct threads) */}
              <g>
                {layout.nodes.map((nd) => {
                  const isSel = selection?.kind === "node" && selection.node.id === nd.id
                  if (nd.kind === "subroom") {
                    const w = nd.w ?? 156
                    const h = nd.h ?? 46
                    return (
                      <g
                        key={nd.id}
                        className="mesh-node"
                        data-zone="room"
                        data-room-subroom={nd.id}
                        data-selected={isSel}
                        tabIndex={0}
                        role="button"
                        aria-label={`Zoom into child folder ${nd.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setSelection(null)
                          onZoomRoom(nd.id)
                        }}
                      >
                        <rect
                          x={nd.x - w / 2}
                          y={nd.y - h / 2}
                          width={w}
                          height={h}
                          rx={8}
                          className="mesh-node-body"
                        />
                        <text x={nd.x} y={nd.y - 6} textAnchor="middle" dominantBaseline="central" className="mesh-node-label">
                          {nd.title}
                        </text>
                        <text x={nd.x} y={nd.y + 10} textAnchor="middle" dominantBaseline="central" className="mesh-node-sub">
                          {nd.descendantCount > 0 ? `${nd.descendantCount} inside  zoom →` : "open subfolder →"}
                        </text>
                        {nd.openTodos > 0 && (
                          <g className="mesh-ob-pip" data-tone="brand" transform={`translate(${nd.x + w / 2 - 4}, ${nd.y - h / 2 + 2})`}>
                            <circle r={9} className="mesh-ob-pip-bg" />
                            <text textAnchor="middle" dominantBaseline="central" className="mesh-ob-pip-text">
                              {nd.openTodos > 9 ? "9+" : nd.openTodos}
                            </text>
                          </g>
                        )}
                      </g>
                    )
                  }

                  return (
                    <g
                      key={nd.id}
                      className="mesh-node"
                      data-zone={nd.kind === "hub" ? "hub" : "organ"}
                      data-status={nd.state === "running" ? "active" : "idle"}
                      data-room-hub={nd.kind === "hub" ? nd.id : undefined}
                      data-room-thread={nd.kind === "thread" ? nd.id : undefined}
                      data-selected={isSel}
                      tabIndex={0}
                      role="button"
                      aria-label={`${nd.title} (${nd.kind})`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setSelection({ kind: "node", node: nd })
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        openThreadOrMain(nd.id)
                      }}
                    >
                      {nd.kind === "hub" && <circle cx={nd.x} cy={nd.y} r={nd.r + 4.5} className="mesh-node-ring" />}
                      <circle cx={nd.x} cy={nd.y} r={nd.r} className="mesh-node-body" />
                      <text x={nd.x} y={nd.y - 3} textAnchor="middle" dominantBaseline="central" className="mesh-node-label">
                        {nd.title}
                      </text>
                      <text x={nd.x} y={nd.y + 10} textAnchor="middle" dominantBaseline="central" className="mesh-node-badge">
                        {nd.turns > 0 ? `${nd.turns}t` : `#${nd.id}`}
                      </text>
                      {nd.openTodos > 0 && (
                        <g className="mesh-ob-pip" data-tone={nd.gates > 0 ? "amber" : "brand"} transform={`translate(${nd.x + nd.r * 0.72}, ${nd.y - nd.r * 0.72})`}>
                          <circle r={8.5} className="mesh-ob-pip-bg" />
                          <text textAnchor="middle" dominantBaseline="central" className="mesh-ob-pip-text">
                            {nd.openTodos > 9 ? "9+" : nd.openTodos}
                          </text>
                        </g>
                      )}
                    </g>
                  )
                })}
              </g>

              {/* Exterior boundary stubs (stable IDs, outside room membrane) */}
              <g data-room-boundary-stubs>
                {layout.stubs.map((placed) => {
                  const { stub } = placed
                  const isSel = selection?.kind === "stub" && selection.stub.stub.id === stub.id
                  const label = stub.title.length > 18 ? `${stub.title.slice(0, 17)}…` : stub.title
                  return (
                    <g
                      key={stub.id}
                      className="mesh-node"
                      data-zone="external"
                      data-status="readonly"
                      data-boundary-stub={stub.id}
                      data-selected={isSel}
                      tabIndex={0}
                      role="button"
                      aria-label={`External peer ${stub.title} (${fmtStubDirection(stub.inCount, stub.outCount)})`}
                      onClick={(e) => {
                        e.stopPropagation()
                        setSelection({ kind: "stub", stub: placed })
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        if (stub.room && stub.id !== 1) onZoomRoom(stub.id)
                        else openThreadOrMain(stub.id)
                      }}
                    >
                      <rect
                        x={placed.x - placed.w / 2}
                        y={placed.y - placed.h / 2}
                        width={placed.w}
                        height={placed.h}
                        rx={placed.h / 2}
                        className="mesh-node-body"
                      />
                      <text x={placed.x} y={placed.y - 6} textAnchor="middle" dominantBaseline="central" className="mesh-node-label">
                        {label}
                      </text>
                      <text x={placed.x} y={placed.y + 9} textAnchor="middle" dominantBaseline="central" className="mesh-node-sub">
                        {fmtStubDirection(stub.inCount, stub.outCount)}
                      </text>
                    </g>
                  )
                })}
              </g>
            </svg>
          </div>

          {/* Selection action strip for quick 1-click jumps from any clicked interior thread or boundary stub */}
          {selection && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-background/95 px-3 py-2 text-xs"
              data-room-selection-bar
            >
              {selection.kind === "node" ? (
                <>
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-foreground">{selection.node.title}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">#{selection.node.id}</span>
                    {selection.node.turns > 0 && (
                      <span className="mesh-pill">{selection.node.turns} turns</span>
                    )}
                    {selection.node.openTodos > 0 && (
                      <span className="mesh-pill" data-tone="accent">{selection.node.openTodos} open todos</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {selection.node.kind === "subroom" && (
                      <button type="button" className="mesh-btn mesh-btn-outline" onClick={() => onZoomRoom(selection.node.id)}>
                        <Layers className="size-3" />
                        <span>Open folder</span>
                      </button>
                    )}
                    {onOpenInFiles && (
                      <button type="button" className="mesh-btn mesh-btn-outline" onClick={() => onOpenInFiles(selection.node.id)}>
                        <FolderTree className="size-3" />
                        <span>Files</span>
                      </button>
                    )}
                    <button type="button" className="mesh-btn mesh-btn-outline" onClick={() => openThreadOrMain(selection.node.id)}>
                      <span>Open thread</span>
                      <ArrowUpRight className="size-3" />
                    </button>
                    <button type="button" className="mesh-btn" onClick={() => setSelection(null)} aria-label="Clear selection">
                      <X className="size-3.5" />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="mesh-pill">external stub</span>
                    <span className="truncate font-medium text-foreground">{selection.stub.stub.title}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {fmtStubDirection(selection.stub.stub.inCount, selection.stub.stub.outCount)}
                    </span>
                    {selection.stub.stub.roomTitle && selection.stub.stub.roomId !== selection.stub.stub.id && (
                      <span className="text-muted-foreground">in {selection.stub.stub.roomTitle}</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {selection.stub.stub.roomId !== 1 && selection.stub.stub.roomId !== roomId && (
                      <button
                        type="button"
                        className="mesh-btn mesh-btn-outline"
                        onClick={() => {
                          setSelection(null)
                          onZoomRoom(selection.stub.stub.roomId)
                        }}
                      >
                        <Folder className="size-3" />
                        <span>Zoom {selection.stub.stub.roomTitle}</span>
                      </button>
                    )}
                    {selection.stub.stub.id !== 1 && onOpenInFiles && (
                      <button type="button" className="mesh-btn mesh-btn-outline" onClick={() => onOpenInFiles(selection.stub.stub.id)}>
                        <FolderTree className="size-3" />
                        <span>Files</span>
                      </button>
                    )}
                    <button type="button" className="mesh-btn mesh-btn-outline" onClick={() => openThreadOrMain(selection.stub.stub.id)}>
                      <span>Open {selection.stub.stub.id === 1 ? "Main" : "thread"}</span>
                      <ArrowUpRight className="size-3" />
                    </button>
                    <button type="button" className="mesh-btn" onClick={() => setSelection(null)} aria-label="Clear selection">
                      <X className="size-3.5" />
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
