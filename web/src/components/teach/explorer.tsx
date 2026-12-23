// How Log works, the Explorer tab: one connected universe across five orthogonal lenses.
// Atlas: all of the user's work, spend, mail and accumulated knowledge by room and thread (components/explorer/Atlas).
// Pulse: the live system bus, replayable across the week with live moves in flight (components/explorer/Explorer).
// Worldline: every lane extended in time (24h or 7d), expandable down to model and tool calls (components/explorer/Worldline).
// Meaning: one thread's path through meaning, zooming into semantic regions (components/explorer/Meaning).
// Services: background daemons' last 24h heartbeat (components/services/Day).
import { useState } from "react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { ExplorerPicture } from "@/components/explorer/Explorer"
import { Atlas } from "@/components/explorer/Atlas"
import { Meaning } from "@/components/explorer/Meaning"
import { Worldline } from "@/components/explorer/Worldline"
import { ServicesDay, serviceUp, useServices } from "@/components/services/Day"
import { useView } from "@/lib/view"
import { cn } from "@/lib/utils"
import { Surface } from "./kit"

type Lens = "atlas" | "now" | "worldline" | "meaning" | "services"

function Services({ d }: { d?: ReturnType<typeof useServices> }) {
  return d ? <ServicesDay d={d} /> : <div className="h-64 animate-pulse rounded-md bg-muted/40" />
}

export default function ExplorerLesson() {
  const [saved, setWhen] = useView<string>("explorer.when", "atlas")
  const [span, setSpan] = useView<"day" | "week">("explorer.worldline.span", saved === "day" ? "day" : "week")
  const [focusThread, setFocusThread] = useState<string>()
  const [, setMeaningThread] = useView<string>("explorer.meaning.thread", "1")
  const svc = useServices()
  const anyDown = svc?.services?.some((s) => !serviceUp(s)) ?? false
  const when: Lens =
    saved === "now" || saved === "worldline" || saved === "meaning" || saved === "services"
      ? saved
      : saved === "day" || saved === "week"
        ? "worldline"
        : "atlas"

  const jumpWorldline = (threadId?: string, nextSpan?: "day" | "week") => {
    if (nextSpan) setSpan(nextSpan)
    if (threadId) setFocusThread(threadId)
    setWhen("worldline")
  }
  const jumpMeaning = (threadId: string) => {
    setMeaningThread(threadId)
    setWhen("meaning")
  }

  return (
    <Surface tab="explorer">
      <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={when} onValueChange={(v) => v && setWhen(v as Lens)} className="max-w-full self-start overflow-x-auto [&_button]:px-2.5 sm:[&_button]:px-3" data-explorer-when>
        <ToggleGroupItem value="atlas">Atlas</ToggleGroupItem>
        <ToggleGroupItem value="now">Pulse</ToggleGroupItem>
        <ToggleGroupItem value="worldline">Worldline</ToggleGroupItem>
        <ToggleGroupItem value="meaning">Meaning</ToggleGroupItem>
        <ToggleGroupItem value="services" className="gap-1.5">
          {svc && <span className={cn("size-1.5 rounded-full", anyDown ? "bg-destructive" : "bg-emerald-500")} />}
          Services
        </ToggleGroupItem>
      </ToggleGroup>
      {when === "atlas" ? (
        <Atlas
          onWorldline={(id) => jumpWorldline(String(id), "week")}
          onMeaning={(id) => jumpMeaning(String(id))}
          onServices={() => setWhen("services")}
        />
      ) : when === "now" ? (
        <ExplorerPicture onWorldline={(id) => jumpWorldline(id, "day")} />
      ) : when === "meaning" ? (
        <Meaning />
      ) : when === "services" ? (
        <Services d={svc} />
      ) : (
        <Worldline span={span} onSpan={setSpan} focus={focusThread} />
      )}
    </Surface>
  )
}
