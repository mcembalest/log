# log-server

A personal log you talk to. One SQLite file holds every message, tool call, memory topic, standing ask, todo, artifact version, and usage record; an agent system reads and writes it through a main chat, rooms, per-artifact threads, and specialized organs.

TypeScript on [Bun](https://bun.sh), built on [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable) and [chord](https://www.npmjs.com/package/@earendil-works/chord), with a React + Vite + [shadcn/ui](https://ui.shadcn.com) interface and optional [Rex](https://www.superlogical.com/rex/docs/what-is-rex) terminal workers. Full architecture: **[docs/Log.md](docs/Log.md)**.

![Codemode Dual ASIC wiring diagram: DuckDB relational-algebra SQL DAG feeding 12 parallel System One classifiers](docs/shots/wiring.png)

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
- **Semantic recall + zero-output-token Decisions classifier ([memory/recall.ts](memory/recall.ts), [harness/google-decisions.ts](harness/google-decisions.ts)).** Local embeddings (`nomic-embed-text`) pull candidate memory paragraphs and past user messages; `gemini-decision-2` precision-filters them in a single prefill pass (0 output tokens) and also triages queued inter-thread mail before waking idle threads.
- **Typed inter-thread mail ([harness/mail.ts](harness/mail.ts), [harness/refs.ts](harness/refs.ts)).** Threads communicate via mailboxes delivered into the recipient's next wake (with 6 h / 24 h FYI sweep bounds, or `now: true` when urgent). Letters carry a `kind` (`ask`, `report`, `fyi`) and `refs` (`commit:`, `entry:`, `todo:`, `path:`) verified `✓`/`✗` on send.
- **Multi-provider harness, codemode, native DuckDB SQL & System One ASIC wiring ([harness/harness.ts](harness/harness.ts), [harness/models.ts](harness/models.ts), [harness/codemode.ts](harness/codemode.ts), [harness/sql.ts](harness/sql.ts)).** Runs Anthropic (Claude), Google (Gemini via direct `pi-ai` and Decisions API, or ACP), and OpenAI behind one capability registry, with a sandboxed JavaScript `codemode` runtime, an MCP tool bridge ([harness/mcp-shim.ts](harness/mcp-shim.ts)), native DuckDB SQL (`tools.sql` supporting Parquet/JSON/CSV, read-only SQLite federation, in-memory JS table injection, and zero-token Parquet/JSON exports), and calibrated System One classifiers (`models.classify`, zero output tokens). Every codemode step renders as a full-width monoidal string wiring diagram with nested relational-algebra SQL operator DAGs (`R`, `σ`, `π`, `γ`, `∪`, `⋈`, `τ`), row-weighted wires, scanned-byte telemetry, per-operator timings, and emerald System One fan-out/aggregation ASIC boxes (`⊗ ×N`, stacked choice posteriors, boolean probability gauges with Chow uncertainty alerts, and score histograms) ([web/src/components/Codemode.tsx](web/src/components/Codemode.tsx), [web/src/components/SqlWiring.tsx](web/src/components/SqlWiring.tsx), [web/src/components/Sys1Wiring.tsx](web/src/components/Sys1Wiring.tsx)).
- **Traceable Usage & TLA+ specs ([usage/views.sql](usage/views.sql), [specs/tla/](specs/tla/)).** Every number in the UI opens the SQL query and records behind it; daily automated reactions ([usage/reactions.ts](usage/reactions.ts)) track cost and latency thresholds; 7 TLA+ specs plus a real-history trace conformance checker ([specs/tla/todo-trace.ts](specs/tla/todo-trace.ts)) verify concurrency and lifecycle invariants.

## Interface

The screenshots below are from the bundled demo (`web/demo`) with made-up data. Desktop uses a left rail of first-class pages beside the chat; phone (`390 px`) uses a bottom tab bar.

**Codemode Dual ASIC Wiring.** Every sandboxed script renders inline as a monoidal string diagram with byte-compression strip, nested DuckDB relational-algebra operator DAGs (`R`, `σ`, `π`, `γ`, `⋈`, `τ`), and emerald System One (`models.classify`, zero output tokens) fan-out posteriors with Chow uncertainty counts.

![Codemode Dual ASIC wiring diagram](docs/shots/wiring.png)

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

**Phone.** The same UI at `390 px`, including swipeable planar SQL/System One wiring diagrams.

<img src="docs/shots/phone.png" width="300" alt="On a phone">

## Repository map

Click any folder or entry point to browse:

| Path | Role |
|---|---|
| [log.ts](log.ts) | HTTP/SSE server, main chat, API routes, and harness wiring |
| [harness/](harness/) | Per-call views ([view.ts](harness/view.ts)), lossless compaction ([compaction.ts](harness/compaction.ts)), manual context handoff ([handoff.ts](harness/handoff.ts)), mail ([mail.ts](harness/mail.ts)), checked refs ([refs.ts](harness/refs.ts)), multi-provider adapters ([models.ts](harness/models.ts), [acp.ts](harness/acp.ts)), Decisions classifier ([google-decisions.ts](harness/google-decisions.ts)), codemode ([codemode.ts](harness/codemode.ts)), native DuckDB SQL + profiling plans ([sql.ts](harness/sql.ts)), and live context breakdown ([context.ts](harness/context.ts)) |
| [memory/](memory/) | Append-only memory table ([memtable.ts](memory/memtable.ts)), pinned core ([pins.ts](memory/pins.ts)), standing asks ([standing.ts](memory/standing.ts)), thread keys ([keys.ts](memory/keys.ts)), semantic recall ([recall.ts](memory/recall.ts)), history search ([history.ts](memory/history.ts)), and incident logging ([incident.ts](memory/incident.ts)) |
| [artifacts/](artifacts/) | Versioned artifacts and file-backed sync ([artifacts.ts](artifacts/artifacts.ts), [filebacked.ts](artifacts/filebacked.ts)), rooms ([rooms.ts](artifacts/rooms.ts)), tool surface ([tool.ts](artifacts/tool.ts)), per-thread clothes/themes ([clothes.ts](artifacts/clothes.ts)), and PDF/HTML rendering ([render.ts](artifacts/render.ts), [pdf.ts](artifacts/pdf.ts)) |
| [todos/](todos/) | Shared todo list, ownership, gates, cost caps, and weekly review ([todos.ts](todos/todos.ts), [owners.ts](todos/owners.ts)) |
| [ref/](ref/) | Reference library file viewer ([files.ts](ref/files.ts)), cross-device reading position sync ([reading.ts](ref/reading.ts)), and mentions ([mentions.ts](ref/mentions.ts)) |
| [usage/](usage/) | Named SQL views ([views.sql](usage/views.sql)), fast Today cockpit & Health overview ([overview.ts](usage/overview.ts)), cost/compaction settings ([cost.ts](usage/cost.ts)), daily flow & automated reactions ([flow.ts](usage/flow.ts), [reactions.ts](usage/reactions.ts)), and UI interaction counts ([use.ts](usage/use.ts)) |
| [workers/](workers/) & [rexcel](rexcel) | Terminal grid engine ([engine.lua](workers/engine.lua)), job lifecycle & records ([jobs.ts](workers/jobs.ts), [events.ts](workers/events.ts)), container runner ([contained](workers/contained)), git guardrails ([safegit.ts](workers/safegit.ts)), and design notes ([DESIGN.md](workers/DESIGN.md)) |
| [server/](server/) | Instance config ([organs.ts](server/organs.ts), [places.ts](server/places.ts), [plugins.ts](server/plugins.ts)), key-value state ([state.ts](server/state.ts)), listeners & daily rounds ([listeners.ts](server/listeners.ts)), steering ([steer.ts](server/steer.ts)), health & watchdog ([heal.ts](server/heal.ts), [watchdog.ts](server/watchdog.ts)), Keychain secrets ([secrets.ts](server/secrets.ts)), and Web Push ([push.ts](server/push.ts)) |
| [explorer/](explorer/) | Backend for the interactive system explorer and semantic work map ([api.ts](explorer/api.ts), [atlas.ts](explorer/atlas.ts), [semantic.ts](explorer/semantic.ts)) |
| [web/](web/) | React 19 + Vite + Tailwind + shadcn/ui frontend ([App.tsx](web/src/App.tsx)), codemode, relational-algebra SQL & System One ASIC wiring diagrams ([Codemode.tsx](web/src/components/Codemode.tsx), [SqlWiring.tsx](web/src/components/SqlWiring.tsx), [Sys1Wiring.tsx](web/src/components/Sys1Wiring.tsx)), live artifact runtime, KaTeX math, ELK diagrams, xterm cels, and standalone demo (`web/demo`) |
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
bun test harness/view.test.ts harness/handoff.test.ts memory/history.test.ts
cd specs/tla && ./run.sh               # TLA+ model checks (everystate) + todo trace check
```

Workers ([workers/](workers/) and [rexcel](rexcel)) require [Rex](https://www.superlogical.com/rex/docs/what-is-rex) and macOS containers; without them, the main chat, rooms, artifacts, memory, todos, usage, and UI all run standalone.

## Note on this repository

This repository is exported from a live personal instance using an allow-list and automated sanitizer that strips private integrations, personal history, credentials, and instance paths. Personal plugins (email, backups, publishing, voice) sit behind [server/plugins.ts](server/plugins.ts) and are omitted here.
