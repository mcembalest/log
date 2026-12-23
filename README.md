# log-server

A personal log you talk to. One SQLite file holds every message, tool call, memory topic, standing ask, todo, artifact version, and usage record; an agent system reads and writes it through a main chat, rooms, per-artifact threads, and specialized organs.

TypeScript on [Bun](https://bun.sh), built on [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable) and [chord](https://www.npmjs.com/package/@earendil-works/chord), with a React + Vite + [shadcn/ui](https://ui.shadcn.com) interface and optional [Rex](https://www.superlogical.com/rex/docs/what-is-rex) terminal workers. Full architecture: **[docs/Log.md](docs/Log.md)**.

## Architecture at a glance

```
                         the user
                            │
                     main chat (log.ts)
                            │
          ┌───────────┬─────┴─────┬───────────┐
         Ref       Memory       Todos     Artifacts      Usage & UI
          └───────────┴─────┬─────┴───────────┘          cut across all
                    typed mail bus
                            │
                    Workers (Rex cels)
```

- **One durable record (`log.sqlite`).** Every thread is a durable `pi-durable` conversation in one SQLite database. Restarts resume mid-turn; history is append-only and never summarized away.
- **Context as a view, not an ever-growing transcript ([harness/view.ts](harness/view.ts)).** Before each model call, a prefix-stable view freezes the leading system prompt and standing asks between compactions, stays strictly append-only while a session is warm for near-100% KV-cache hits, collapses old tool outputs across cold idle boundaries into one-line pointers fetchable via `tools.history`, and runs routine wakes (daily rounds, job notes, mail sweeps) *lean*—rules and current turn only, without reloading the full transcript.
- **Lossless compaction + manual `handoff` ([harness/compaction.ts](harness/compaction.ts), [harness/handoff.ts](harness/handoff.ts), [memory/history.ts](memory/history.ts)).** No model-written summaries. Automatic compaction keeps pinned core rules, the thread's standing asks (exact user quotes), bounded live keys, open todos, verbatim user messages, and a recent raw tail; a model-only `handoff` tool (`pi.reset`) lets the user pivot cleanly to a fresh context on demand while keeping the full verbatim record searchable via `tools.history` (`query`, `tail`, `around`, `before`, `full`).
- **Lazy Code Mode namespaces ([artifacts/tool.ts](artifacts/tool.ts), [todos/todos.ts](todos/todos.ts)).** Detailed reference manuals (`log_artifacts`, `log_todos`) stay out of every turn's tool definitions and load on demand inside scripts via `describeNamespace(...)`, keeping the per-turn tool-definition floor lean.
- **Semantic recall + Companion Noul System One gate ([memory/recall.ts](memory/recall.ts), [harness/google-decisions.ts](harness/google-decisions.ts)).** Local embeddings (`nomic-embed-text`) pull candidate memory paragraphs and past user messages; a single shared-prefill System One call (with automatic multi-vendor failover across Google `gemini-decision-2`, Cloudflare `@cf/cloudflare/clef-2`, and TypeSafe `jev`) evaluates an explicit Companion Noul (`any_relevant`) alongside per-candidate relevance gates (0 output tokens) to drop irrelevant `<recall>` noise cleanly and triage inter-thread mail before waking idle threads.
- **Typed inter-thread mail & Layer-1 Blackboard ([harness/mail.ts](harness/mail.ts), [server/blackboard.ts](server/blackboard.ts), [harness/refs.ts](harness/refs.ts)).** Threads communicate via mailboxes and a Layer-1 SQLite blackboard with a 3-tier System One plug gate (plugging passive reports without waking idle threads). Letters carry a `kind` (`ask`, `report`, `fyi`) and `refs` (`commit:`, `entry:`, `todo:`, `path:`) verified `✓`/`✗` on send.
- **Multi-provider Pi 1.11 harness, hybrid `codemode` circuits, native DuckDB SQL & live JS AST wiring ([harness/harness.ts](harness/harness.ts), [harness/models.ts](harness/models.ts), [harness/failover.ts](harness/failover.ts), [harness/codemode.ts](harness/codemode.ts), [harness/llm-query.ts](harness/llm-query.ts), [harness/sql.ts](harness/sql.ts)).** Built on `pi-durable` / `pi-ai` / `chord` 1.11: supports Anthropic (`Opus 5.6`, `Fable 5.2`), Google (`Gemini 4 Neon`, `gemini-decision-2`), OpenAI, TypeSafe (`jev`), and Cloudflare Workers AI (`@cf/cloudflare/clef-2`, up to 32 images/request) behind one capability registry with automatic provider failover, `createNodePiImages` automatic image fitting, `onRunEnd` failure telemetry, and parked Code Mode (destroying idle QuickJS VMs across human approval gates/sleeps). Inside a single `codemode` block, scripts compose native DuckDB SQL (`tools.sql`), `16×`-concurrent System One calls (`models.classify`), metered fresh-context System Two sub-calls (`tools.llm_query` / `models.complete`), loops, recursion, and conditional gates, rendered inline as full-width JS AST dataflow wiring circuits with nested SQL operator DAGs (`R`, `σ`, `π`, `γ`, `∪`, `⋈`, `τ`), loop scopes (`↻`), branch gates (`◇`), and System One posterior bars ([web/src/components/Codemode.tsx](web/src/components/Codemode.tsx), [web/src/components/AstDataflowDiagram.tsx](web/src/components/AstDataflowDiagram.tsx), [web/src/components/SqlWiring.tsx](web/src/components/SqlWiring.tsx), [web/src/components/Sys1Wiring.tsx](web/src/components/Sys1Wiring.tsx)).
- **Native Rex 1-RPC workers, file/PDF viewers, push health & instant Sheet SSE ([workers/sheet-snapshot.lua](workers/sheet-snapshot.lua), [workers/sheet.ts](workers/sheet.ts), [server/rexhealth.ts](server/rexhealth.ts), [web/src/components/QuickJump.tsx](web/src/components/QuickJump.tsx)).** A single in-server Lua snapshot (`rex do`) replaces dozens of per-poll CLI calls, surfacing live listening TCP ports per cel, block flavor, open native file/PDF/image viewers (`rexcel open`), and the multi-host Rex fleet in a 2D spreadsheet canvas; server connectivity and instant `<200 ms` Sheet UI updates ride a single zero-poll `rex events --json` push stream, paired with a unified `⌘K` / mobile QuickJump switcher across systems, live cels + listening ports, `~/Ref` files, artifacts/rooms, and todos.
- **Traceable Usage, pinch-zoom Ref reader & TLA+ specs ([usage/views.sql](usage/views.sql), [web/src/components/ReaderZoom.tsx](web/src/components/ReaderZoom.tsx), [specs/tla/](specs/tla/)).** Every number in the UI opens the SQL query and records behind it; Ref PDFs, images, and docs support touch pinch, double-tap, and wheel zoom; daily automated reactions ([usage/reactions.ts](usage/reactions.ts)) track cost and latency thresholds; 7 TLA+ specs plus a trace conformance checker verify concurrency and lifecycle invariants.

## Interface

The screenshots below are from the bundled demo (`web/demo`) with made-up data. Desktop uses a left rail of first-class pages beside the chat; phone (`390 px`) uses a bottom tab bar.

**Threads.** Main chat with the side rail, live interleaved thinking and tool trace (`Thinking` toggle), KaTeX LaTeX rendering, `Context` inspector, and `Raw` log.

![Main thread](docs/shots/chat.png)

**Artifacts browser.** Rooms and documents in a macOS Finder-style Columns view (or Grid) with inline preview and thread status.

![Artifacts columns view](docs/shots/artifacts.png)

**Artifact + thread.** Any document, page, diagram, or file opens beside its own dedicated thread, with full version history and live preview.

![An artifact and its thread](docs/shots/artifact.png)

**Todos.** One shared list grouped by whose move it is. Decisions appear as one-click gate cards with folded explanations.

![Todos](docs/shots/todos.png)

**Workers.** A spreadsheet-addressed grid of live terminals (`cel(x.y)`), one job per cel, with inline approval cards when a worker pauses.

![Workers](docs/shots/sheet.png)

**Context.** Live breakdown of what a thread's model actually reads on each call — both sawtooth call history (`Bars`) and an interactive token-share treemap (`Map`) where every tile opens its exact text.

![Context bars and sawtooth history](docs/shots/context.png)

![Context interactive token map](docs/shots/context-map.png)

**Codemode execution view.** Sandboxed scripts render inline as monoidal string diagrams with byte-compression strips, nested DuckDB relational-algebra operator DAGs (`R`, `σ`, `π`, `γ`, `⋈`, `τ`), and parallel System One (`models.classify`) posterior bars.

![Codemode wiring diagram](docs/shots/wiring.png)

**Phone.** The same UI at `390 px`.

<img src="docs/shots/phone.png" width="300" alt="On a phone">

## Repository map

Click any folder or entry point to browse:

| Path | Role |
|---|---|
| [log.ts](log.ts) | HTTP/SSE server, main chat, API routes, and harness wiring |
| [harness/](harness/) | Per-call views ([view.ts](harness/view.ts)), lossless compaction ([compaction.ts](harness/compaction.ts)), manual context handoff ([handoff.ts](harness/handoff.ts)), mail ([mail.ts](harness/mail.ts)), checked refs ([refs.ts](harness/refs.ts)), multi-provider adapters & failover ([models.ts](harness/models.ts), [failover.ts](harness/failover.ts), [acp.ts](harness/acp.ts)), Decisions classifier ([google-decisions.ts](harness/google-decisions.ts)), codemode ([codemode.ts](harness/codemode.ts)), fresh-context System Two sub-calls ([llm-query.ts](harness/llm-query.ts)), native DuckDB SQL + profiling plans ([sql.ts](harness/sql.ts)), and live context breakdown ([context.ts](harness/context.ts)) |
| [memory/](memory/) | Append-only memory table ([memtable.ts](memory/memtable.ts)), pinned core ([pins.ts](memory/pins.ts)), standing asks ([standing.ts](memory/standing.ts)), thread keys ([keys.ts](memory/keys.ts)), semantic recall ([recall.ts](memory/recall.ts)), history search ([history.ts](memory/history.ts)), and incident logging ([incident.ts](memory/incident.ts)) |
| [artifacts/](artifacts/) | Versioned artifacts and file-backed sync ([artifacts.ts](artifacts/artifacts.ts), [filebacked.ts](artifacts/filebacked.ts)), rooms ([rooms.ts](artifacts/rooms.ts)), tool surface ([tool.ts](artifacts/tool.ts)), per-thread clothes/themes ([clothes.ts](artifacts/clothes.ts)), and PDF/HTML rendering ([render.ts](artifacts/render.ts), [pdf.ts](artifacts/pdf.ts)) |
| [todos/](todos/) | Shared todo list, ownership, gates, cost caps, and weekly review ([todos.ts](todos/todos.ts), [owners.ts](todos/owners.ts)) |
| [ref/](ref/) | Reference library file viewer ([files.ts](ref/files.ts)), cross-device reading position sync ([reading.ts](ref/reading.ts)), and mentions ([mentions.ts](ref/mentions.ts)) |
| [usage/](usage/) | Named SQL views ([views.sql](usage/views.sql)), fast Today cockpit & Health overview ([overview.ts](usage/overview.ts)), cost/compaction settings ([cost.ts](usage/cost.ts)), daily flow & automated reactions ([flow.ts](usage/flow.ts), [reactions.ts](usage/reactions.ts)), and UI interaction counts ([use.ts](usage/use.ts)) |
| [workers/](workers/) & [rexcel](rexcel) | Terminal grid engine ([engine.lua](workers/engine.lua)), job lifecycle & records ([jobs.ts](workers/jobs.ts), [events.ts](workers/events.ts)), container runner ([contained](workers/contained)), git guardrails ([safegit.ts](workers/safegit.ts)), and design notes ([DESIGN.md](workers/DESIGN.md)) |
| [server/](server/) | Instance config ([organs.ts](server/organs.ts), [places.ts](server/places.ts), [plugins.ts](server/plugins.ts)), key-value state ([state.ts](server/state.ts)), listeners & daily rounds ([listeners.ts](server/listeners.ts)), steering ([steer.ts](server/steer.ts)), health & watchdog ([heal.ts](server/heal.ts), [watchdog.ts](server/watchdog.ts)), Keychain secrets ([secrets.ts](server/secrets.ts)), and Web Push ([push.ts](server/push.ts)) |
| [explorer/](explorer/) | Backend for the interactive system explorer and semantic work map ([api.ts](explorer/api.ts), [atlas.ts](explorer/atlas.ts), [semantic.ts](explorer/semantic.ts)) |
| [web/](web/) | React 19 + Vite + Tailwind + shadcn/ui frontend ([App.tsx](web/src/App.tsx)), JS AST dataflow, relational-algebra SQL & System One wiring diagrams ([Codemode.tsx](web/src/components/Codemode.tsx), [AstDataflowDiagram.tsx](web/src/components/AstDataflowDiagram.tsx), [SqlWiring.tsx](web/src/components/SqlWiring.tsx), [Sys1Wiring.tsx](web/src/components/Sys1Wiring.tsx)), live artifact runtime, KaTeX math, ELK diagrams, xterm cels, and standalone demo (`web/demo`) |
| [specs/tla/](specs/tla/) | TLA+ models for todo lifecycles and worker coordination ([TodoLifecycle.tla](specs/tla/TodoLifecycle.tla), [JobConform.tla](specs/tla/JobConform.tla), [LandLock.tla](specs/tla/LandLock.tla), [RecordRace.tla](specs/tla/RecordRace.tla)), runner ([run.sh](specs/tla/run.sh)), and SQLite trace checker ([todo-trace.ts](specs/tla/todo-trace.ts)) |
| [deadman/](deadman/) | Off-host Cloudflare Worker dead-man switch with Web Push alerts ([worker.ts](deadman/worker.ts), [deploy.ts](deadman/deploy.ts)) |
| [app/](app/) | Lightweight macOS menu bar wrapper ([log.swift](app/log.swift), [build](app/build)) |
| [docs/Log.md](docs/Log.md) | System design: principles, organs, protocols, seams, and open questions |

## Running your own

Requires [Bun](https://bun.sh) (plus Node for Vite's build step) and at least one configured provider in `~/.pi/agent/auth.json` (Anthropic, OpenAI, or Google Gemini API key).

```bash
# Install dependencies and build the UI
bun install --frozen-lockfile
(cd web && bun install --frozen-lockfile && bun run build)

# Start the server (default http://localhost:4747)
bun log.ts
```

### Configuration

- **`LOG_HOME`**: state directory holding `log.sqlite`, `organs.json` (maps organ roles to thread ids; unmapped roles fall back to the main chat), and optional `places.json` overrides.
- **`REXCEL_PORT`**: HTTP port (default `4747`).
- **`REXCEL_MODEL`**: default model override (`Opus`, `NeonApi`, `Neon`, `GPT`, or `<provider>/<modelId>`).
- **`LOG_TZ`**: timezone for day boundaries (default: machine timezone).
- **`LOG_VIEW` / `LOG_LEAN`**: toggle per-call view projection and lean routine wakes (`all` default, `pilot`, or `off`).

### Tests and verification

```bash
bun test harness/ memory/ server/ workers/   # 61 unit & integration tests across 17 suites
(cd web && bun run build)                    # Frontend strict typecheck + production bundle
cd specs/tla && ./run.sh                     # TLA+ model checks (everystate) + todo trace check
```

Workers ([workers/](workers/) and [rexcel](rexcel)) require [Rex](https://www.superlogical.com/rex/docs/what-is-rex) and macOS containers; without them, the main chat, rooms, artifacts, memory, todos, usage, and UI all run standalone.

## Note on this repository

This repository is exported from a live personal instance using an allow-list and automated sanitizer that strips private integrations, personal history, credentials, and instance paths. Personal plugins (email, backups, publishing, voice) sit behind [server/plugins.ts](server/plugins.ts) and are omitted here.
