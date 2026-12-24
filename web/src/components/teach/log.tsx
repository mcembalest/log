// General journeys shared by all installations.
import { useEffect, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import { Diagram } from "./Diagram"
import { Surface } from "./kit"

const JOURNEYS = [
  { id: "message", name: "A message", pic: <Diagram id="message" /> },
  { id: "job", name: "A job", pic: <Diagram id="job" /> },
  { id: "fact", name: "A fact", pic: <Diagram id="fact" /> },
  { id: "change", name: "A change to Log", pic: <Diagram id="change" /> },
  { id: "note", name: "A reader's note", pic: <Diagram id="note" /> },
]

// The journeys: wider than a phone, a grid; on a phone, one at a time across the full width (a narrower one would scroll
// inside itself to keep its type legible), swiped or picked by name from the row above, which follows the swipe.
function Journeys() {
  const row = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(0)
  useEffect(() => {
    const el = row.current
    if (!el) return
    const seen = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && setAt(Number((e.target as HTMLElement).dataset.i))), { root: el, threshold: 0.6 })
    el.querySelectorAll("[data-i]").forEach((s) => seen.observe(s))
    return () => seen.disconnect()
  }, [])
  const go = (i: number) => row.current?.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" })
  return (
    <div>
      <nav className="mb-3 flex flex-wrap gap-1 sm:hidden" aria-label="Journeys">
        {JOURNEYS.map((j, i) => (
          <button key={j.id} type="button" onClick={() => go(i)} aria-current={i === at || undefined} className={cn("shrink-0 rounded-full px-3 py-1 text-sm whitespace-nowrap transition-colors duration-200", i === at ? "bg-foreground text-background" : "text-muted-foreground")}>
            {j.name}
          </button>
        ))}
      </nav>
      <div ref={row} className="-mx-4 flex snap-x snap-mandatory gap-8 overflow-x-auto overscroll-x-contain px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-2 sm:gap-x-8 sm:gap-y-10 sm:overflow-visible sm:px-0 lg:grid-cols-3">
        {JOURNEYS.map((j, i) => (
          <section key={j.id} data-i={i} className="w-full min-w-0 shrink-0 snap-start sm:w-auto sm:shrink">
            <h3 className="mb-2 hidden text-sm font-medium tracking-wide text-muted-foreground uppercase sm:block">{j.name}</h3>
            {j.pic}
          </section>
        ))}
      </div>
    </div>
  )
}

export default function LogLesson() {
  return (
    <Surface tab="log">
      <Journeys />
      <section className="border-t pt-6" data-journey="whole">
        <h3 className="mb-2 text-sm font-medium tracking-wide text-muted-foreground uppercase">Organ connections</h3>
        <div className="max-w-[460px]">
          <Diagram id="log" />
        </div>
      </section>
    </Surface>
  )
}
