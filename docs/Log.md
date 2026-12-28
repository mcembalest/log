# Log

<img alt="One human across devices entering Log through either the browser web UI over Tailscale (ts.net) or delegated ChatGPT and Claude clients via authorized scoped MCP; inside Log, Pi Durable owns the central Main chat and nested rooms containing artifact threads paired with honed document version sequences, while Rex executes parallel and chained-dependency workers across threads alongside typed request, support, and handoff mail" src="../web/src/components/teach/thread-map.svg">

## Rooms and threads

Ideally all organs would be designed with ‘orient, select, coordinate, adapt, record’.

We have main chat corresponding to the overall “room” if you will, then all other rooms are implicitly inside this outer room.

An artifact can only concretely exist in one room but its existence can be referenced in all rooms, and ownership can indeed be shared when necessary.

An instance of third person is when you, log, reach into an artifact thread and drop a message from yourself.

## History and memory

I am a massive believer in the value of context accumulation on disk.

Context should be short term active working memory understanding, and Memory long term memory and file curation on disk.

## Code Mode

The power of codemode is out of context processing for everything until a model needs to make the next judgment itself. If it already knows the known unknowns it can still express that in a block of code.

## Work and decisions

The goal of a thread harness is to be the most efficient thing yet most observant and recollective. These goals are in tension and we must be cost conscious while realizing where investment produces insanely valuable compounding returns.

In general, when threads are proactive because they are just clearly reacting to context and suggesting work & ideas that clearly align with my goals, really anything that literally ‘aligns with my goals’ is in the spirit of goal orientation.

Often i would prefer a bunch of ready-but-hidden-by-default extra detail and explanation for the choices that need my attention, i will often lack context.

## Running your own

| | |
| --- | --- |
| Server | `bun log.ts`, [localhost:4747](http://localhost:4747) |
| Web | `cd web && bun run build` |
| State | `LOG_HOME`, `log.sqlite`, `organs.json` |
| Time zone | `LOG_TZ` |
| Configuration | [config.json](../server/config.ts), [Keychain](../server/secrets.ts) |
| Workers | Rex, Apple containers |
| Installation | [Quickstart](../README.md#quickstart), [Instances](instances.md) |

## Sources

- [Rooms](../artifacts/rooms.ts), [Artifacts](../artifacts/artifacts.ts), [Files](../artifacts/filebacked.ts)
- [Mail](../harness/mail.ts), [Listeners](../server/listeners.ts), [Workers](../workers/runner.ts)
- [History](../memory/history.ts), [Context](../harness/view.ts), [Compaction](../harness/compaction.ts), [Memory](../memory/)
- [Code Mode](../harness/codemode.ts), [Sub-calls](../harness/llm-query.ts)
- [Models](../harness/models.ts), [Drivers](../harness/drivers.ts), [Activity](../server/activity.ts), [Plugins](../server/plugins.ts)
- [Todos](../todos/), [Usage](../usage/), [Specs](../specs/tla/)
