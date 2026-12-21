// The Services tab: the background services as ELK draws them (./graphs.ts "services-in", "services-up"), then each
// one's last day, live (components/services/Day.tsx). Small dots on the edges into log.server are the last hour's
// requests it heard from that caller, replayed in a minute.
import { Diagram } from "./Diagram"
import { Surface } from "./kit"
import { ServicesDay, useServices } from "@/components/services/Day"

export default function ServicesLesson() {
  const d = useServices()
  const rates = Object.fromEntries(Object.entries(d?.requestsLastHour ?? {}).map(([who, n]) => [`${who}>log.server`, n]))
  return (
    <Surface tab="services">
      <Diagram id="services-in" rates={rates} />
      <Diagram id="services-up" rates={rates} />
      {d ? <ServicesDay d={d} /> : <div className="h-40 animate-pulse rounded-md bg-muted/40" />}
    </Surface>
  )
}
