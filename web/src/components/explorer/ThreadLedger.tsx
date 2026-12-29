// The thread ledger, a drawer over the Organigram: every active thread in one sortable table, or who sent mail to whom.
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { X } from "lucide-react"
import { Num } from "@/components/Num"
import { fmtCount, fmtRel, fmtUsd, openThread, useExplorerThreads } from "@/components/explorer/types"
import { d } from "@/lib/declarative-drag"
import { ledgerRows, messageGrid, movedTo, spendOf, threadName, withPlacedOrder, type LedgerSort, type MessageGrid } from "@/lib/thread-ledger"
import { useDeclarativeDrag } from "@/lib/use-declarative-drag"
import { useView } from "@/lib/view"

const SPANS = [1, 7, 30] as const
const COLUMNS: { id: LedgerSort; label: string; wide?: boolean }[] = [
  { id: "turns", label: "Turns" },
  { id: "spend", label: "Spend" },
  { id: "said", label: "From you", wide: true },
  { id: "todos", label: "Todos", wide: true },
  { id: "recent", label: "Latest" },
]

export function Spark({ values, className }: { values: number[]; className?: string }) {
  if (values.length < 2) return null
  const peak = Math.max(1, ...values)
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 100},${(15 - (v / peak) * 14).toFixed(1)}`).join(" ")
  return (
    <svg viewBox="0 0 100 16" preserveAspectRatio="none" className={className} aria-hidden>
      <polyline points={points} fill="none" stroke="var(--mesh-scope)" strokeWidth={1.25} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

// Sender × receiver. Drag a thread's name to re-sort by hand: its row and column move together (d.closest over the slots).
function MailGrid({ grid, name, onPick }: { grid: MessageGrid; name: (id: number) => string; onPick: (id: number) => void }) {
  const [placed, setPlaced] = useView<number[]>("topos.ledger.order", [])
  const drag = useDeclarativeDrag<number[], number>()
  const body = useRef<HTMLTableSectionElement>(null)
  const justDragged = useRef(false)
  const rest = useMemo(() => withPlacedOrder(grid.ids, Array.isArray(placed) ? placed : []), [grid, placed])
  const ids = drag.session?.frame.previewState ?? rest
  const held = drag.session?.meta

  const startDrag = (e: ReactPointerEvent, id: number) => {
    const rows = [...(body.current?.rows ?? [])]
    const from = rest.indexOf(id)
    if (e.button !== 0 || from < 0 || rows.length !== rest.length) return
    // Slots are measured against the table body, so scrolling mid-drag keeps them true.
    const top = () => body.current?.getBoundingClientRect().top ?? 0
    const anchors = rows.map((row) => ({ x: 0, y: row.offsetTop - rows[0].offsetTop + row.offsetHeight / 2 }))
    drag.startDrag({
      event: e,
      meta: id,
      originAnchor: anchors[from],
      toSpace: (p) => ({ x: 0, y: p.y - top() }),
      spec: d.closest<number[]>(
        anchors.map((anchor, slot) => ({ id: String(slot), anchor, state: movedTo(rest, id, slot) })),
        { stickyPx: 4, initialId: String(from) },
      ),
      onCommit: (next) => {
        justDragged.current = true
        window.setTimeout(() => (justDragged.current = false), 0)
        if (next.join() !== rest.join()) setPlaced(next)
      },
    })
  }

  return (
    <>
      <table className="mesh-matrix-table mesh-mail-grid" data-dragging={held != null || undefined}>
        <thead>
          <tr>
            <th>From / to</th>
            {ids.map((id) => (
              <th key={id} scope="col" title={name(id)} data-held={id === held || undefined}>
                <span>{name(id)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody ref={body}>
          {ids.map((from) => (
            <tr key={from} data-mail-row={from} data-held={from === held || undefined}>
              <th scope="row">
                <button
                  type="button"
                  title={`${name(from)}: drag to reorder`}
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
                  onPointerDown={(e) => startDrag(e, from)}
                  onClick={() => {
                    if (!justDragged.current) onPick(from)
                  }}
                  onKeyDown={(e) => {
                    if (!e.shiftKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return
                    e.preventDefault()
                    setPlaced(movedTo(rest, from, rest.indexOf(from) + (e.key === "ArrowUp" ? -1 : 1)))
                  }}
                >
                  {name(from)}
                </button>
              </th>
              {ids.map((to) => {
                const n = grid.count(from, to)
                return (
                  <td
                    key={to}
                    data-self={from === to || undefined}
                    data-held={to === held || undefined}
                    title={n ? `${name(from)} → ${name(to)}: ${n}` : undefined}
                    style={n ? { background: `color-mix(in oklab, var(--mesh-accent) ${Math.round(8 + 42 * Math.sqrt(n / grid.max))}%, transparent)` } : undefined}
                  >
                    {n || ""}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {rest.join() !== grid.ids.join() && (
        <button type="button" className="mesh-btn mesh-btn-outline mesh-mail-reset" onClick={() => setPlaced([])}>
          Group by who talks most
        </button>
      )}
    </>
  )
}

export function ThreadLedger({ onSelect, onClose }: { onSelect: (id: number) => boolean; onClose: () => void }) {
  const [view, setView] = useView<string>("topos.ledger.view", "threads")
  const [sort, setSort] = useView<LedgerSort>("topos.ledger.sort", "turns")
  const [savedDays, setDays] = useView<number>("topos.ledger.days", 7)
  const days = SPANS.find((d) => d === savedDays) ?? 7
  const [query, setQuery] = useState("")
  const { data, failed } = useExplorerThreads(days)
  const mail = view === "mail"
  const column = COLUMNS.find((c) => c.id === sort)?.id ?? "turns"
  const rows = useMemo(() => (data ? ledgerRows(data, column, query) : []), [data, column, query])
  const grid = useMemo(() => messageGrid(data?.edges ?? []), [data])
  const names = useMemo(() => new Map(data?.threads.map((t) => [t.id, threadName(t)])), [data])
  const name = (id: number) => names.get(id) ?? `#${id}`
  const pick = (id: number) => {
    if (!onSelect(id)) openThread(id)
  }
  const now = data?.now ?? Date.now()

  return (
    <section className="mesh-matrix mesh-ledger" aria-label="Thread ledger" data-mesh-ledger>
      <div className="mesh-ledger-head">
        <div className="mesh-seg" role="group" aria-label="Ledger view">
          <button type="button" className="mesh-btn" data-active={!mail} aria-pressed={!mail} onClick={() => setView("threads")}>
            Threads
          </button>
          <button type="button" className="mesh-btn" data-active={mail} aria-pressed={mail} onClick={() => setView("mail")}>
            Who talks to whom
          </button>
        </div>
        <div className="mesh-seg" role="group" aria-label="Period">
          {SPANS.map((d) => (
            <button key={d} type="button" className="mesh-btn" data-active={days === d} aria-pressed={days === d} onClick={() => setDays(d)}>
              {d === 1 ? "24h" : `${d}d`}
            </button>
          ))}
        </div>
        {!mail && (
          <input
            className="mesh-ledger-find"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !query) return
              e.stopPropagation()
              setQuery("")
            }}
            placeholder="Find a thread, todo or topic"
            aria-label="Find a thread, todo or topic"
          />
        )}
        <button type="button" className="mesh-btn ml-auto" onClick={onClose} aria-label="Close thread ledger">
          <X className="size-3.5" />
        </button>
      </div>

      <div className="mesh-matrix-scroll">
        {!data ? (
          <p className="mesh-ledger-note">{failed ? "Couldn't load the threads. Close this and try again." : "Loading threads…"}</p>
        ) : mail ? (
          grid.ids.length === 0 ? (
            <p className="mesh-ledger-note">No thread sent another one mail in this period.</p>
          ) : (
            <>
              <p className="mesh-ledger-note">
                Each row is a sender, each column a receiver. {grid.shown} of {grid.total} messages are between these {grid.ids.length} threads. Drag a name to reorder.
              </p>
              <MailGrid grid={grid} name={name} onPick={pick} />
            </>
          )
        ) : rows.length === 0 ? (
          <p className="mesh-ledger-note">{query ? "No thread matches." : "No thread was active in this period."}</p>
        ) : (
          <table className="mesh-matrix-table mesh-ledger-table">
            <thead>
              <tr>
                <th>Thread</th>
                {COLUMNS.map((c) => (
                  <th key={c.id} className={c.wide ? "mesh-wide" : undefined} aria-sort={column === c.id ? "descending" : undefined}>
                    <button type="button" data-active={column === c.id} onClick={() => setSort(c.id)}>
                      {c.label}
                    </button>
                  </th>
                ))}
                <th className="mesh-wide">Activity</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ thread: t, crumb }) => (
                <tr key={t.id} data-ledger-row={t.id}>
                  <td>
                    <button type="button" onClick={() => pick(t.id)} className="mesh-ledger-name">
                      <span>{threadName(t)}</span>
                      {crumb && <span className="mesh-ledger-crumb">{crumb}</span>}
                    </button>
                  </td>
                  <td>{t.turns ? fmtCount(t.turns) : "–"}</td>
                  <td>
                    {t.usd > 0 && !t.jobs.usd ? (
                      <Num q="thread-cost-window" args={{ thread: t.id, from: data.since, to: now }}>
                        {fmtUsd(spendOf(t))}
                      </Num>
                    ) : spendOf(t) > 0 ? (
                      fmtUsd(spendOf(t))
                    ) : (
                      "–"
                    )}
                  </td>
                  <td className="mesh-wide">{t.said || "–"}</td>
                  <td className="mesh-wide">{t.todos.length || "–"}</td>
                  <td>{fmtRel(t.lastAt, now)}</td>
                  <td className="mesh-wide">
                    <Spark values={t.spark} className="mesh-ledger-spark" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}
