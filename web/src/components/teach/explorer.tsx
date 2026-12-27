import { ThreadMap } from "@/components/explorer/ThreadMap"
import { Now } from "@/components/explorer/Now"
import { CongestionQueues } from "@/components/CongestionQueues"
import { ServicesDay, useServices } from "@/components/services/Day"
import { useEffect, useRef, useState } from "react"
import { RefreshCw, Search, X } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Skeleton } from "@/components/ui/skeleton"
import { useExplorerThreads, useMoves, useShares } from "@/components/explorer/types"
import { UniverseView } from "@/components/explorer/UniverseView"
import { AlmanacView } from "@/components/explorer/AlmanacView"
import { TapeView } from "@/components/explorer/TapeView"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"
import { Surface } from "./kit"

function LiveServices() {
  const data = useServices()
  return data ? <ServicesDay d={data} /> : <p className="text-xs text-muted-foreground">Waiting for service activity…</p>
}

type Lens = "threads" | "universe" | "almanac" | "tape"
type Span = "1" | "7" | "30"

export default function ExplorerLesson() {
  const [savedLens, setLens] = useView<string>("explorer.lens", "threads")
  const [savedSpan, setSpan] = useView<string>("explorer.days", "7")
  const [query, setQuery] = useState("")
  const [topicFilter, setTopicFilter] = useState<string>()
  const [focusThread, setFocusThread] = useState<number>()
  const [servicesOpen, setServicesOpen] = useState(false)
  const [nonce, setNonce] = useState(0)
  const searchRef = useRef<HTMLInputElement>(null)

  const lens: Lens = savedLens === "almanac" || savedLens === "tape" || savedLens === "universe" ? savedLens : "threads"
  const span: Span = savedSpan === "1" || savedSpan === "30" ? savedSpan : "7"
  const days = Number(span)

  const { data: threadData, loading: threadsLoading, failed } = useExplorerThreads(days, nonce)
  const { data: moves, loading: movesLoading } = useMoves(days, nonce, lens !== "threads")
  const shares = useShares(nonce, lens === "threads")

  // Press "/" to focus Spotlight filter anywhere in Explorer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement | null)?.isContentEditable) return
      e.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const jumpTape = (threadId: number) => {
    setFocusThread(threadId)
    setLens("tape")
  }

  const refreshing = threadsLoading || movesLoading

  return (
    <Surface tab="explorer">
      <div className="flex flex-col gap-3" data-explorer>
        {/* Top unified control strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              value={lens}
              onValueChange={(v) => v && setLens(v as Lens)}
              className="[&_button]:h-8 [&_button]:px-3 [&_button]:text-xs"
              data-explorer-lens
            >
              <ToggleGroupItem value="threads">Threads</ToggleGroupItem>
              <ToggleGroupItem value="universe">Universe</ToggleGroupItem>
              <ToggleGroupItem value="almanac">Almanac</ToggleGroupItem>
              <ToggleGroupItem value="tape">Tape</ToggleGroupItem>
            </ToggleGroup>

            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={0}
              value={span}
              onValueChange={(v) => v && setSpan(v as Span)}
              className="[&_button]:h-8 [&_button]:px-2.5 [&_button]:font-mono [&_button]:text-xs"
              data-explorer-span
            >
              <ToggleGroupItem value="1">24h</ToggleGroupItem>
              <ToggleGroupItem value="7">7d</ToggleGroupItem>
              <ToggleGroupItem value="30">30d</ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div className="flex flex-1 items-center justify-end gap-1.5 sm:flex-initial">
            <div className="relative flex-1 sm:w-56 sm:flex-initial">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation()
                    if (query) setQuery("")
                    else searchRef.current?.blur()
                  }
                }}
                placeholder={lens === "threads" ? "Find a thread, job, todo or topic (/)" : "Filter threads, todos, memory (/)"}
                className="h-8 w-full rounded-md border bg-background pr-7 pl-8 text-xs outline-none placeholder:text-muted-foreground/70 focus:border-foreground/40"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear filter"
                  onClick={() => setQuery("")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setNonce((n) => n + 1)}
              title="Refresh live data"
              aria-label="Refresh live data"
              className="flex size-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
            </button>
          </div>
        </div>

        {/* Body */}
        {failed ? (
          <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
            Couldn't load Explorer data.
          </div>
        ) : !threadData ? (
          <div className="flex flex-col gap-3">
            <Skeleton className="h-14 w-full rounded-lg bg-muted/40" />
            <Skeleton className="h-[460px] w-full rounded-lg bg-muted/40" />
          </div>
        ) : lens === "threads" ? (
          <>
            <Now />
            <CongestionQueues surface="explorer" compact nonce={nonce} />
            <ThreadMap data={threadData} shares={shares} query={query} clearQuery={() => setQuery("")} onTape={jumpTape} />
            <details className="border-t pt-3" onToggle={e => setServicesOpen(e.currentTarget.open)}>
              <summary className="cursor-pointer text-sm">Your background services</summary>
              {servicesOpen && <LiveServices />}
            </details>
          </>
        ) : lens === "universe" ? (
          <UniverseView
            data={threadData}
            moves={moves}
            query={query}
            topicFilter={topicFilter}
            onTopicFilter={setTopicFilter}
            onJumpTape={jumpTape}
          />
        ) : lens === "almanac" ? (
          <AlmanacView
            data={threadData}
            moves={moves}
            query={query}
            topicFilter={topicFilter}
            onTopicFilter={setTopicFilter}
            onJumpTape={jumpTape}
          />
        ) : (
          <TapeView
            data={threadData}
            moves={moves}
            query={query}
            focusThread={focusThread}
            onClearFocus={() => setFocusThread(undefined)}
          />
        )}
      </div>
    </Surface>
  )
}
