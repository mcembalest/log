# Log

<img alt="One human across personal devices reaching Log through the web UI over a private network or through authorized MCP clients; inside Log, chronological thread histories branch from Main into recursive directory-like rooms and file-backed artifact threads paired with honed artifact snapshots, connected by typed mail, while Rex runs single, parallel and dependent workers in a shared layer below the threads and returns each result to the thread that asked" src="../web/src/components/teach/thread-map.svg">

## Rooms and threads

Log turns a multi-device, multi-account reality into a multithread system.

Organs are designed to orient, select, coordinate, adapt, and record.

Main chat is the outer room. All other rooms are inside it.

Artifacts live in rooms as files live in directories; rooms nest recursively. The whole multithread system works as a filesystem or an interactive mereotopological explorer.

An artifact exists in one room, can be referenced in any room, and can share ownership when necessary.

Third-person mail is when Log reaches into an artifact thread and drops a message from itself.

## History and memory

Solid history, liquid agent. Log accumulates context on disk.

Active context is short-term working memory; Memory is long-term memory and file curation on disk.

Log’s historical capture is passive and accurate; organizing the stuff we care about on disk is more active and selective.

## Code Mode

Code Mode treats code as possible actions: connective tissue between an agent's thoughts, an upgrade over the context-heavy tool-use paradigm.

Code Mode keeps processing out of context until a model needs to make the next judgment itself. If it already knows the known unknowns, it can express them in code.

Each step in a sequence of actions, whether from a model or a machine or both, can scale its speed, spend and sophistication.

## Work and decisions

A thread harness aims to be efficient yet observant and recollective. These goals are in tension: stay cost-conscious while investing where returns compound.

Proactive threads react to context and suggest work that aligns with my goals.

Choices that need my attention should carry ready-but-hidden-by-default detail, since I often lack context.

Every thread should be steered and reoriented towards the user’s goals, not towards maximizing engagement. Goal orientation early and often.

## Configuration and extensions

Log = f(config). Proper, clean nixification reveals arbitrary rigid rules, hardcoded constants, and overfittings; the general shape of Log works regardless.

Log follows a plugin mindset with a Liquid UI.

Look and feel must never calcify.

A design system driven by centralized config includes colors, fonts, and ways of arranging things spatially.

Less is more when it comes to text and annotations shown by default: progressive discovery.

## Running your own

Tailscale gives private network access. MCP gives authorized programmatic access to threads and tools. Pi Durable defines multithread history. Rex defines the multiplexer.

| | |
| --- | --- |
| Web UI | `bun log.ts` on loopback [localhost:4747](http://localhost:4747) (isolated embed `:4748`), optional private Tailscale Serve |
| Programmatic MCP | Optional loopback `:4749/mcp` ([Scoped MCP](scoped-mcp.md)), optional private gateway and edge ([Gateway](mcp-gateway.md), [tsnet edge](mcp-tsnet-edge.md)) |
| Web bundle | `cd web && bun run build` |
| Histories and state | Pi Durable in `LOG_HOME` (`log.sqlite` for Main, recursive rooms with dedicated threads, and file-backed artifacts with dedicated threads), `organs.json` |
| Time zone | `LOG_TZ` |
| Configuration | [config.json](../server/config.ts), [Keychain](../server/secrets.ts) |
| Workers | Rex multiplexer below threads, Apple containers by default |
| Installation | [Quickstart](../README.md#quickstart), [Instances](instances.md) |

## Sources

- [Rooms](../artifacts/rooms.ts), [Artifacts](../artifacts/artifacts.ts), [Files](../artifacts/filebacked.ts)
- [Mail](../harness/mail.ts), [Listeners](../server/listeners.ts), [Workers](../workers/runner.ts)
- [History](../memory/history.ts), [Context](../harness/view.ts), [Compaction](../harness/compaction.ts), [Memory](../memory/)
- [Code Mode](../harness/codemode.ts), [Sub-calls](../harness/llm-query.ts)
- [Models](../harness/models.ts), [Drivers](../harness/drivers.ts), [Activity](../server/activity.ts), [Plugins](../server/plugins.ts)
- [Todos](../todos/), [Usage](../usage/), [Specs](../specs/tla/)
