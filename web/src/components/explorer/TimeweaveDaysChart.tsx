// SVG layers of the daily Timeweave. The static layers are memoized; only the overlays redraw while scrubbing.
import { memo, useMemo, type CSSProperties } from "react"
import {
  dayLeft,
  HEAD,
  namedRows,
  type DaysLayout,
} from "@/components/explorer/timeweave-days-layout"
import {
  fmtCount,
  linksInDays,
  linkTouches,
  sparkHeight,
  type Crossing,
  type DayGroup,
  type DayRow,
  type DaysModel,
  type RoomHue,
} from "@/components/explorer/timeweave-days"
import { trunc } from "@/components/explorer/sheaf-layout"
import { formatIsoDay, rawCountAt } from "@/components/explorer/timewire-model"

const r1 = (v: number) => Math.round(v * 10) / 10
const fit = (s: string, px: number) => trunc(s, Math.max(3, Math.floor(px / 5.7)))
const hueVars = (h: RoomHue) =>
  ({ "--room-light": `rgb(${h.light.join(" ")})`, "--room-dark": `rgb(${h.dark.join(" ")})` }) as CSSProperties
const baseline = (L: DaysLayout, row: number) => L.rowY[row] + L.rowH - (L.narrow ? 6 : 1)
const nameX = (L: DaysLayout) => L.roomW + (L.narrow ? 8 : 6)

// ---------- Margins: messages and jobs per day, and the day axis ----------

export const DaysHead = memo(function DaysHead({ m, L }: { m: DaysModel; L: DaysLayout }) {
  const yM = HEAD.barsTop + HEAD.barsH
  const yJ = HEAD.jobsTop + HEAD.jobsH
  const bar = Math.max(1, Math.min(7, L.dayW * 0.62))
  let messages = ""
  let jobs = ""
  let ticks = ""
  const labels: { x: number; text: string; soft: boolean }[] = []
  let labelEnd = -Infinity
  for (let i = m.range.d0; i <= m.range.d1; i++) {
    const x = dayLeft(L, m, i)
    const cx = r1(x + L.dayW / 2)
    if (m.dayTotals[i] > 0) messages += `M${cx} ${yM}v${-r1(Math.max(1, (m.dayTotals[i] / m.maxDayTotal) * HEAD.barsH))}`
    if (m.jobs[i] > 0) jobs += `M${cx} ${yJ}v${-r1(Math.max(1, (m.jobs[i] / m.maxJobs) * HEAD.jobsH))}`
    const [year, month, date] = m.days[i].split("-").map(Number)
    const monday = new Date(Date.UTC(year, month - 1, date)).getUTCDay() === 1
    const major = date === 1 || i === m.range.d0
    ticks += `M${r1(x)} ${major ? HEAD.axisY - 4 : HEAD.axisY}v${major ? 8 : monday ? 4 : 2}`
    if (!major && !monday) continue
    const text = major ? formatIsoDay(m.days[i]) : String(date)
    const width = text.length * 6 + 6
    const nextMonth = m.days.slice(i + 1, i + 1 + Math.ceil(width / L.dayW)).some((d) => d.endsWith("-01"))
    if (x < labelEnd || x + width > L.gx + L.gw + 20 || (nextMonth && !major)) continue
    labels.push({ x: r1(x), text, soft: !major })
    labelEnd = x + width
  }
  return (
    <>
      <path className="axis" d={`M${L.gx} ${yM + 0.5}h${L.gw}M${L.gx} ${yJ + 0.5}h${L.gw}M${L.gx} ${HEAD.axisY}h${L.gw}${ticks}`} />
      <path className="bars" strokeWidth={r1(bar)} strokeOpacity={0.8} d={messages} />
      <path className="bars" strokeWidth={r1(bar)} strokeOpacity={0.5} d={jobs} />
      <text x={L.gx - 8} y={HEAD.barsTop + 12} textAnchor="end">messages a day</text>
      <text className="soft" x={L.gx - 8} y={HEAD.barsTop + 25} textAnchor="end">most {fmtCount(m.maxDayTotal)}</text>
      <text x={L.gx - 8} y={yJ - 2} textAnchor="end">AI jobs a day</text>
      <text className="strong" x={L.totalX} y={HEAD.barsTop + 12} textAnchor="end">{fmtCount(m.total)}</text>
      <text className="soft" x={L.totalX} y={yJ - 2} textAnchor="end">{fmtCount(m.maxJobs)}</text>
      {labels.map((l) => (
        <text key={l.x} className={l.soft ? "soft" : undefined} x={l.x + 2} y={HEAD.axisY + 14}>{l.text}</text>
      ))}
    </>
  )
})

export function DaysHeadOverlay({ m, L, c }: { m: DaysModel; L: DaysLayout; c: Crossing }) {
  const x0 = dayLeft(L, m, c.d0)
  const x1 = dayLeft(L, m, c.d1 + 1)
  const mid = (x0 + x1) / 2
  const anchor = mid < L.gx + 26 ? "start" : mid > L.gx + L.gw - 26 ? "end" : "middle"
  return (
    <g pointerEvents="none">
      <rect className="wash" x={r1(x0)} y={HEAD.barsTop} width={r1(x1 - x0)} height={HEAD.height - HEAD.barsTop} />
      <text className="halo" x={r1(mid)} y={HEAD.barsTop - 2} textAnchor={anchor}>{fmtCount(c.dayTotal)}</text>
      <text className="halo" x={r1(mid)} y={HEAD.jobsTop + 6} textAnchor={anchor}>{fmtCount(c.jobs)}</text>
      <line className="thumb" x1={r1(x0 + 1.5)} x2={r1(Math.max(x0 + 1.5, x1 - 1.5))} y1={HEAD.axisY} y2={HEAD.axisY} />
    </g>
  )
}

// ---------- Rows ----------

function Spark({ row, m, L }: { row: DayRow; m: DaysModel; L: DaysLayout }) {
  const base = baseline(L, row.index)
  const first = Math.max(m.range.d0, row.thread.firstDay)
  const last = Math.min(m.range.d1, row.thread.lastDay)
  if (first > last) return null
  let d = `M${r1(dayLeft(L, m, first))} ${r1(base)}`
  for (let i = first; i <= last; i++)
    d += `L${r1(dayLeft(L, m, i) + L.dayW / 2)} ${r1(base - sparkHeight(rawCountAt(row.thread, i), m.maxDaily) * L.amp)}`
  d += `L${r1(dayLeft(L, m, last + 1))} ${r1(base)}`
  return (
    <g data-days-row={row.id}>
      <path className="under" d={`${d}Z`} />
      <path className="area" d={`${d}Z`} />
      <path className="ridge" d={d} />
    </g>
  )
}

function GroupLabel({ g, L }: { g: DayGroup; L: DaysLayout }) {
  const top = L.groupY.get(g) ?? 0
  const height = L.narrow ? 12 : Math.max(10, L.rowY[g.end] + L.rowH - top)
  const named = !L.narrow || L.headH.get(g)! > 0
  const markY = !L.narrow ? top : named ? top + 6 : baseline(L, g.start) - 10
  return (
    <>
      <rect className="room-mark" x={2} y={r1(markY)} width={3} height={r1(height)} />
      {named && (
        <text className="strong" x={9} y={r1(top + (L.narrow ? 16 : 9))}>
          {fit(g.hue.title, L.narrow ? L.gx + 60 : L.roomW - 12)}
          <title>{`${g.hue.title}: ${fmtCount(g.total)} messages`}</title>
        </text>
      )}
    </>
  )
}

export const DaysRows = memo(function DaysRows({ m, L }: { m: DaysModel; L: DaysLayout }) {
  const named = useMemo(() => namedRows(m, L), [m, L])
  return (
    <>
      {L.appsY !== null && <text className="soft" x={L.gx - 8} y={L.appsY + 9} textAnchor="end">MCP apps</text>}
      {m.groups.map((g) => (
        <g key={g.key} data-room-hue={g.key} style={hueVars(g.hue)}>
          <GroupLabel g={g} L={L} />
          {g.rows.map((r) => <Spark key={r.id} row={r} m={m} L={L} />)}
        </g>
      ))}
      {m.rows.filter((r) => named.has(r.index)).map((r) => (
        <g key={r.id}>
          <text x={nameX(L)} y={r1(baseline(L, r.index))}>
            {fit(r.title, L.gx - nameX(L) - 6)}
            <title>{r.title}</title>
          </text>
          <text className="soft" x={L.totalX} y={r1(baseline(L, r.index))} textAnchor="end">{fmtCount(r.total)}</text>
        </g>
      ))}
    </>
  )
})

// A row too close to its neighbours to carry a name gets one while it is hovered or chosen.
function RowName({ row, L, named }: { row: DayRow; L: DaysLayout; named: Set<number> }) {
  const y = r1(baseline(L, row.index))
  // Blank the whole name of any neighbour this one would cut through.
  const covered = [y, ...[...named].map((i) => r1(baseline(L, i))).filter((o) => o !== y && Math.abs(o - y) < 11)]
  return (
    <>
      {covered.map((o) => (
        <g key={o}>
          <rect className="name-back" x={nameX(L) - 2} y={o - 9} width={L.gx - nameX(L)} height={12} />
          <rect className="name-back" x={L.gx + L.gw + 2} y={o - 9} width={L.railX - L.gx - L.gw - 2} height={12} />
        </g>
      ))}
      <text className="strong" x={nameX(L)} y={y}>{fit(row.title, L.gx - nameX(L) - 6)}</text>
      <text className="strong" x={L.totalX} y={y} textAnchor="end">{fmtCount(row.total)}</text>
    </>
  )
}

/** Who wrote to whom on the chosen days: faint for every thread listed, dark where it touches the chosen threads. */
function Weft({ m, L, c }: { m: DaysModel; L: DaysLayout; c: Crossing }) {
  const byDay = new Map<number, ReturnType<typeof linksInDays>>()
  for (const l of linksInDays(m, c.d0, c.d1)) {
    if (l.to === null || (l.from === null && l.app === null)) continue
    byDay.set(l.day, [...(byDay.get(l.day) ?? []), l])
  }
  let faint = ""
  let dark = ""
  let ends = ""
  let touching = 0
  for (const [day, links] of byDay) {
    links.forEach((l, k) => {
      const x = r1(dayLeft(L, m, day) + L.dayW * (0.12 + (0.76 * (k + 0.5)) / links.length))
      const from = r1(l.from !== null ? baseline(L, l.from) : (L.appsY ?? 0) + 11)
      const to = r1(baseline(L, l.to!))
      if (linkTouches(l, c.r0, c.r1)) {
        touching += 1
        dark += `M${x} ${from}V${to}`
        ends += `M${x} ${to}m-1.7 0a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0 -3.4 0`
      } else faint += `M${x} ${from}V${to}`
    })
  }
  // Many lines in a narrow window would merge into a block, so they thin out as they crowd.
  const room = ((c.d1 - c.d0 + 1) * L.dayW) / Math.max(1, touching)
  const strength = Math.max(0.22, Math.min(0.8, room / 5))
  return (
    <g data-days-weft data-links={touching}>
      <path className="weft" d={faint} />
      <path className="weft-on" strokeOpacity={strength} d={dark} />
      <path className="weft-end" d={ends} />
    </g>
  )
}

export function DaysRowsOverlay({ m, L, c, hovered }: { m: DaysModel; L: DaysLayout; c: Crossing; hovered: number | null }) {
  const named = useMemo(() => namedRows(m, L), [m, L])
  const x0 = r1(dayLeft(L, m, c.d0))
  const x1 = r1(dayLeft(L, m, c.d1 + 1))
  const y0 = r1(L.rowY[c.r0])
  const y1 = r1(L.rowY[c.r1] + L.rowH)
  const value = fmtCount(c.messages)
  const right = x1 + 6 + value.length * 7 < L.gx + L.gw
  const hover = hovered !== null && !(c.nRows === 1 && hovered === c.r0) ? m.rows[hovered] : undefined
  return (
    <g pointerEvents="none">
      <rect className="wash" x={x0} y={0} width={r1(x1 - x0)} height={L.bodyH} />
      <rect className="wash" x={L.gx} y={y0} width={r1(L.gw)} height={r1(y1 - y0)} />
      <Weft m={m} L={L} c={c} />
      <rect className="cross" x={x0 + 0.5} y={y0 + 0.5} width={Math.max(1, r1(x1 - x0 - 1))} height={Math.max(1, r1(y1 - y0 - 1))} />
      {hover && <RowName row={hover} L={L} named={named} />}
      {c.nRows === 1 && <RowName row={m.rows[c.r0]} L={L} named={named} />}
      <text
        className="halo"
        data-days-crossing
        x={right ? x1 + 5 : x0 - 5}
        y={r1(Math.max(10, (y0 + y1) / 2 + 4))}
        textAnchor={right ? "start" : "end"}
      >
        {value}
      </text>
    </g>
  )
}
