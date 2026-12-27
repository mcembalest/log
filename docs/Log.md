# Log

<picture>
  <source media="(max-width: 600px)" srcset="../web/src/components/teach/thread-map-phone.svg">
  <img alt="One human across devices and accounts accessing Log via browser web UI over Tailscale private mesh and opt-in scoped MCP, where Pi Durable defines thread histories and Rex defines the work multiplex" src="../web/src/components/teach/thread-map.svg">
</picture>

## Principles

> Ideally all organs would be designed with ‘orient, select, coordinate, adapt, record’…

## Rooms and threads

> …we have main chat corresponding to the overall “room” if you will, then all other rooms are implicitly inside this outer room

> …an artifact can only concretely exist in one room but its existence can be referenced in all rooms, and ownership can indeed be shared when necessary

[Rooms](../artifacts/rooms.ts) · [Artifacts](../artifacts/artifacts.ts) · [Files](../artifacts/filebacked.ts)

## How threads work together

> …an instance of third person is when you, log, reach into an artifact thread and drop a message from yourself.

[Mail](../harness/mail.ts) · [Listeners](../server/listeners.ts) · [Workers](../workers/runner.ts)

## History and context

> I am a massive believer in the value of context accumulation on disk

> Context should be short term active working memory understanding, and Memory long term memory and file curation on disk.

[History](../memory/history.ts) · [Context](../harness/view.ts) · [Compaction](../harness/compaction.ts) · [Memory](../memory/)

## Code Mode

> …the power of codemode is out of context processing for everything until a model needs to make the next judgment itself. If it already knows the known unknowns it can still express that in a block of code.

[Code Mode](../harness/codemode.ts) · [Sub-calls](../harness/llm-query.ts)

## Models and workers

> …the goal of a thread harness is to be the most efficient thing yet most observant and recollective. These goals are in tension and we must be cost conscious while realizing where investment produces insanely valuable compounding returns.

> …a very productive harmony should exist between rexcel as a worker substrate, artifacts as my products, and todos as the important high level tracking system, scheduling and overnight work should obviously exist in the interplay between these systems.

[Models](../harness/models.ts) · [Drivers](../harness/drivers.ts) · [Worker jobs](../workers/)

## Activity and plugins

> In general, when threads are proactive because they are just clearly reacting to context and suggesting work & ideas that clearly align with my goals, really anything that literally ‘aligns with my goals’ is in the spirit of goal orientation.

[Activity](../server/activity.ts) · [Plugins](../server/plugins.ts)

## Who decides

> Often i would prefer a bunch of ready-but-hidden-by-default extra detail and explanation for the choices that need my attention, i will often lack context

[Todos](../todos/) · [Usage](../usage/) · [Specs](../specs/tla/)

## Running your own

| | |
| --- | --- |
| Server | `bun log.ts` · [localhost:4747](http://localhost:4747) |
| Web | `cd web && bun run build` |
| State | `LOG_HOME` · `log.sqlite` · `organs.json` |
| Time zone | `LOG_TZ` |
| Configuration | [config.json](../server/config.ts) · [Keychain](../server/secrets.ts) |
| Workers | Rex · Apple containers |
| Installation | [Quickstart](../README.md#quickstart) · [Instances](instances.md) |
