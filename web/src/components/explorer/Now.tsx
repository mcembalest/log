import { useEffect, useState } from "react"
import { shownStates, type Sheet } from "@/components/cel"
import { Num } from "@/components/Num"
import { LIBRARY, openModal } from "@/lib/modals"

const today = () => new Date().toLocaleDateString("en-CA")
const q = (name: string, args = "") => json(`/api/q/${name}${args}`)
const json = (u: string) => fetch(u).then((r) => (r.ok ? r.json() : undefined)).catch(() => undefined)

// What's happening now, from the views Log already serves: decisions waiting on the user, workers running or stuck on them,
// today's spend, reader notes open on their shares, and Library's works still to fetch. The last answer is kept (on this
// device), so the line never shows a zero it hasn't read; each source paints as soon as it answers instead of waiting
// behind the slowest endpoint.
type NowData = { mine?: number; working?: number; needs?: number; usd?: number; notes?: number; behind?: number; ref?: number; fetch?: number }
const KEPT = "teach.now"
const kept = (): NowData => {
  try {
    return JSON.parse(localStorage.getItem(KEPT) ?? "{}")
  } catch {
    return {}
  }
}

function useNow() {
  const [now, setNow] = useState<NowData & { fresh?: boolean }>(kept)
  useEffect(() => {
    let live = true
    const patch = (delta: Partial<NowData>) => {
      if (!live) return
      setNow((was) => {
        const { fresh: _f, ...prev } = was
        const next: NowData = { ...prev, ...delta }
        try {
          localStorage.setItem(KEPT, JSON.stringify(next))
        } catch {}
        return { ...next, fresh: true }
      })
    }
    const load = () => {
      q("todo-counts").then((counts) => {
        if (!counts) return
        patch({ mine: counts.value?.find((r: { grp: string }) => r.grp === "mine")?.n ?? 0 })
      })
      json("/api/sheet").then((sheet) => {
        if (!sheet?.windows) return
        const states = shownStates(sheet as Sheet)
        patch({
          working: states.filter((s) => s === "working").length,
          needs: states.filter((s) => s === "needs").length,
        })
      })
      q("cost-today", `?day=${today()}`).then((cost) => {
        const usd = cost?.value?.[0]?.usd
        if (typeof usd === "number") patch({ usd })
      })
      json("/api/shares").then((shares) => {
        if (!Array.isArray(shares)) return
        const list = shares as { open?: number; live?: number; newest?: number }[]
        patch({
          notes: list.reduce((a, s) => a + (s.open ?? 0), 0),
          behind: list.filter((s) => (s.live ?? 0) < (s.newest ?? 0)).length,
        })
      })
      json("/api/ref/check").then((ref) => {
        if (typeof ref?.entries !== "number") return
        patch({ ref: ref.entries, fetch: ref.noFile })
      })
    }
    load()
    const t = setInterval(load, 30_000)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [])
  return now
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
// One item and the dot after it never part, so a line ends on a dot rather than starting with one.
const Item = ({ children }: { children: React.ReactNode }) => (
  <>
    <span className="inline-flex items-baseline">
      {children}
      <span className="text-muted-foreground">{"\u00a0·"}</span>
    </span>{" "}
  </>
)
const link = "inline underline decoration-muted-foreground/40 decoration-dotted underline-offset-4"

export function Now() {
  const n = useNow()
  const has = (v?: number) => v !== undefined
  return (
    <p className={`text-chat leading-relaxed text-balance transition-colors duration-500 ${n.fresh ? "" : "text-muted-foreground"}`} data-teach-now>
      Right now:{" "}
      <Item>
        <Num q="todo-counts" className="inline font-medium">
          {has(n.mine) ? `${plural(n.mine!, "decision")} wait${n.mine === 1 ? "s" : ""} on you` : "– decisions wait on you"}
        </Num>
      </Item>
      <Item>
        <button type="button" className={link} onClick={() => openModal({ kind: "sheet" })}>
          {has(n.working) ? `${plural(n.working!, "worker")} active${n.needs ? `, ${n.needs} stuck on you` : ""}` : "– workers active"}
        </button>
      </Item>
      {has(n.notes) && (
        <Item>
          <button type="button" className={link} onClick={() => openModal({ kind: "artifacts" })}>
            {plural(n.notes!, "reader note")} open{n.behind ? `, ${n.behind} ${n.behind === 1 ? "share" : "shares"} behind` : ""}
          </button>
        </Item>
      )}
      {has(n.ref) && (
        <Item>
          <button type="button" className={link} onClick={() => openModal({ kind: "file", path: LIBRARY })}>
            {n.ref} works in Library{n.fetch ? `, ${n.fetch} to fetch` : ""}
          </button>
        </Item>
      )}
      Log has spent{" "}
      <Num q="cost-today" day={today()} className="inline">
        {has(n.usd) ? `$${n.usd!.toFixed(2)}` : "$–"}
      </Num>{" "}
      today.
    </p>
  )
}
