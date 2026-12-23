# log-server

A durable, multi-provider personal agent workspace backed by one SQLite file. Every chat message, tool trace, memory topic, persistent user preference, todo, artifact version, and usage record lives in one append-only database—served through a main chat, rooms, per-artifact threads, a live terminal grid, and an interactive React UI.

Built in TypeScript on [Bun](https://bun.sh), [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable), [chord](https://www.npmjs.com/package/@earendil-works/chord), React + Vite + [shadcn/ui](https://ui.shadcn.com), and optional [Rex](https://www.superlogical.com/rex/docs/what-is-rex) terminal workers. Full design notes: **[docs/Log.md](docs/Log.md)**.

---

## Architecture

```mermaid
flowchart LR
  UI["Web UI · Mobile · macOS Menu Bar<br/>(React 19 · Vite · xterm · KaTeX)"] <-->|HTTP / SSE| SRV["log.ts<br/>Durable Agent Server"]
  SRV <--> DB[("log.sqlite<br/>Append-Only Threads · Memory ·<br/>Preferences · Todos · Artifacts")]
  SRV <--> LLM["Multi-Provider Frontier LLMs<br/>Anthropic · Google · OpenAI<br/>(Prefix-Stable View · Auto-Failover)"]
  SRV <--> CM["Sandboxed Code Mode (QuickJS)<br/>DuckDB SQL · System One · System Two<br/>Live JS / SQL / Bash AST Wiring"]
  SRV <--> MAIL["Typed Mail Bus & Blackboard<br/>Verified Refs · System One Triage"]
  MAIL <--> ORG["Specialized Threads & Rooms<br/>Memory · Todos · Artifacts · Ref · Usage · UI"]
  SRV <--> REX["Rex Terminal Spreadsheet<br/>Contained Workers · Live Viewers"]
```

## Core Capabilities

| Subsystem | What it does | Entry points |
|---|---|---|
| **Durable SQLite & Lossless Context** | One append-only `log.sqlite` holds every thread. Prefix-stable per-call views preserve KV-cache hits while warm, collapse old tool outputs across idle boundaries into on-demand `tools.history` pointers, and compact without lossy model summaries (keeping pinned rules, exact user preferences, live keys, open todos, and verbatim user turns). Manual `handoff` starts a clean context on demand. | [harness/view.ts](harness/view.ts), [harness/compaction.ts](harness/compaction.ts), [harness/handoff.ts](harness/handoff.ts), [memory/history.ts](memory/history.ts) |
| **Hybrid Code Mode & Live AST Wiring** | Scripts execute in a QuickJS sandbox with native DuckDB SQL (`tools.sql`), cached TracePress trace analysis (`tools.tracepress` with `Noul`/`Choice` System One map + frontier reduce), `16×`-concurrent System One classifiers (`models.classify` across TypeSafe `jev`, Google `gemini-decision-2`, Cloudflare `@cf/cloudflare/clef-2`, and local Liquid `d1`), metered fresh-context System Two calls (`tools.llm_query`), loops, recursion, and conditional gates. Every block renders inline as a full-width JS AST dataflow diagram with nested relational-algebra SQL operator DAGs (`R`, `σ`, `π`, `γ`, `∪`, `⋈`, `τ`), decomposed shell loops/pipelines, and System One probability bars. | [harness/codemode.ts](harness/codemode.ts), [harness/sql.ts](harness/sql.ts), [harness/tracepress.ts](harness/tracepress.ts), [harness/llm-query.ts](harness/llm-query.ts), [web/src/lib/js-dataflow.ts](web/src/lib/js-dataflow.ts), [web/src/lib/bash-subcircuit.ts](web/src/lib/bash-subcircuit.ts) |
| **Multi-Provider Harness & Failover** | Runs across Anthropic, Google, and OpenAI behind one capability registry with automatic provider failover, automatic image fitting, lazy on-demand tool namespace docs (`describeNamespace`), and parked Code Mode VMs across approval gates. | [harness/harness.ts](harness/harness.ts), [harness/models.ts](harness/models.ts), [harness/failover.ts](harness/failover.ts) |
| **Semantic Recall & Typed Thread Mail** | Local embeddings retrieve candidate memory and past turns; a single shared-prefill System One gate drops irrelevant recall noise and triages inter-thread mail before waking idle threads. Messages carry `kind` (`ask`, `report`, `fyi`) and automatically verified `refs` (`commit:`, `entry:`, `todo:`, `path:`). | [memory/recall.ts](memory/recall.ts), [harness/mail.ts](harness/mail.ts), [harness/refs.ts](harness/refs.ts), [server/blackboard.ts](server/blackboard.ts) |
| **Artifacts, Rooms & Per-Thread UI** | Versioned HTML, React, Markdown, SVG, and file-backed artifacts organized in nested rooms, each with its own dedicated agent thread and customizable layout/theme/panels. | [artifacts/artifacts.ts](artifacts/artifacts.ts), [artifacts/rooms.ts](artifacts/rooms.ts), [artifacts/clothes.ts](artifacts/clothes.ts) |
| **Rex Terminal Grid, Usage & Formal Specs** | A 2D spreadsheet of live terminals (`rexcel`) driven by a single in-server Lua snapshot and zero-poll event stream, surfacing listening ports, native file/PDF viewers, and containerized git worktrees. Every Usage metric opens its underlying SQL query; 7 TLA+ specs plus a SQLite trace checker verify concurrency and lifecycle invariants. | [workers/sheet-snapshot.lua](workers/sheet-snapshot.lua), [workers/engine.lua](workers/engine.lua), [usage/views.sql](usage/views.sql), [specs/tla/](specs/tla/) |

---

## Interface

Screenshots rendered from the bundled standalone demo (`web/demo`) with synthetic data. Desktop uses a persistent left rail beside the active view; mobile adapts to a compact bottom bar.

<table>
  <tr>
    <td width="50%">
      <strong>Main thread &amp; live reasoning</strong><br/>
      Interleaved thinking toggle, tool traces, KaTeX math, Context inspector, and Raw log.<br/><br/>
      <img src="docs/shots/chat.png" alt="Main thread" />
    </td>
    <td width="50%">
      <strong>Code Mode AST wiring diagram</strong><br/>
      Side-by-side script + live dataflow circuit, byte-compression strip, SQL DAGs, and System One bars.<br/><br/>
      <img src="docs/shots/wiring.png" alt="Codemode wiring diagram" />
    </td>
  </tr>
  <tr>
    <td>
      <strong>Context sawtooth history</strong><br/>
      Per-call prompt composition, cache hit ratio, and compaction boundaries.<br/><br/>
      <img src="docs/shots/context.png" alt="Context bars" />
    </td>
    <td>
      <strong>Interactive token-share treemap</strong><br/>
      Every tile inspects the exact slice of context sent to the model.<br/><br/>
      <img src="docs/shots/context-map.png" alt="Context token map" />
    </td>
  </tr>
  <tr>
    <td>
      <strong>Rooms &amp; artifacts browser</strong><br/>
      Finder-style Columns and Grid views with inline previews and live thread badges.<br/><br/>
      <img src="docs/shots/artifacts.png" alt="Artifacts browser" />
    </td>
    <td>
      <strong>Artifact + dedicated thread</strong><br/>
      Versioned live preview paired side-by-side with its owning conversation.<br/><br/>
      <img src="docs/shots/artifact.png" alt="Artifact and thread" />
    </td>
  </tr>
  <tr>
    <td>
      <strong>Workers terminal spreadsheet</strong><br/>
      Addressable grid of live terminals (`cel(x.y)`), one job per cel, with inline approval cards.<br/><br/>
      <img src="docs/shots/sheet.png" alt="Workers sheet" />
    </td>
    <td>
      <strong>Shared todos &amp; decision gates</strong><br/>
      Grouped by owner with one-click approval cards and expandable detail.<br/><br/>
      <img src="docs/shots/todos.png" alt="Todos" />
    </td>
  </tr>
</table>

<details>
<summary><strong>Mobile view (390 px)</strong></summary>
<br/>
<img src="docs/shots/phone.png" width="320" alt="Mobile interface" />
</details>

---

## Repository Map

| Path | Responsibility |
|---|---|
| [log.ts](log.ts) | HTTP/SSE server, API routes, main chat, and harness wiring |
| [harness/](harness/) | Per-call views ([view.ts](harness/view.ts)), lossless compaction ([compaction.ts](harness/compaction.ts)), manual handoff ([handoff.ts](harness/handoff.ts)), mail & verified refs ([mail.ts](harness/mail.ts), [refs.ts](harness/refs.ts)), multi-provider adapters & failover ([models.ts](harness/models.ts), [failover.ts](harness/failover.ts)), System One classifiers ([google-decisions.ts](harness/google-decisions.ts)), sandboxed `codemode` ([codemode.ts](harness/codemode.ts)), System Two sub-calls ([llm-query.ts](harness/llm-query.ts)), DuckDB SQL ([sql.ts](harness/sql.ts)), and TracePress trace analysis ([tracepress.ts](harness/tracepress.ts)) |
| [memory/](memory/) | Append-only memory topics ([memtable.ts](memory/memtable.ts)), pinned core ([pins.ts](memory/pins.ts)), persistent preferences ([standing.ts](memory/standing.ts)), thread keys ([keys.ts](memory/keys.ts)), semantic recall ([recall.ts](memory/recall.ts)), verbatim history search ([history.ts](memory/history.ts)), and incident logging ([incident.ts](memory/incident.ts)) |
| [artifacts/](artifacts/) | Versioned artifacts & file-backed sync ([artifacts.ts](artifacts/artifacts.ts), [filebacked.ts](artifacts/filebacked.ts)), rooms ([rooms.ts](artifacts/rooms.ts)), tool surface ([tool.ts](artifacts/tool.ts)), per-thread UI/themes ([clothes.ts](artifacts/clothes.ts)), and rendering ([render.ts](artifacts/render.ts), [pdf.ts](artifacts/pdf.ts)) |
| [todos/](todos/) | Shared todo list, ownership, gates, cost caps, and weekly review ([todos.ts](todos/todos.ts), [owners.ts](todos/owners.ts)) |
| [ref/](ref/) | Reference library file viewer ([files.ts](ref/files.ts)), reading position sync ([reading.ts](ref/reading.ts)), and mentions ([mentions.ts](ref/mentions.ts)) |
| [usage/](usage/) | Named SQL views ([views.sql](usage/views.sql)), overview ([overview.ts](usage/overview.ts)), cost/compaction settings ([cost.ts](usage/cost.ts)), daily flow & reactions ([flow.ts](usage/flow.ts), [reactions.ts](usage/reactions.ts)), and UI telemetry ([use.ts](usage/use.ts)) |
| [workers/](workers/) & [rexcel](rexcel) | Terminal grid engine ([engine.lua](workers/engine.lua), [sheet-snapshot.lua](workers/sheet-snapshot.lua)), job lifecycle ([jobs.ts](workers/jobs.ts), [events.ts](workers/events.ts)), container runner ([contained](workers/contained)), git guardrails ([safegit.ts](workers/safegit.ts)), and [DESIGN.md](workers/DESIGN.md) |
| [server/](server/) | Instance config ([organs.ts](server/organs.ts), [places.ts](server/places.ts), [plugins.ts](server/plugins.ts)), key-value state ([state.ts](server/state.ts)), listeners ([listeners.ts](server/listeners.ts)), steering ([steer.ts](server/steer.ts)), health & watchdog ([heal.ts](server/heal.ts), [watchdog.ts](server/watchdog.ts)), Keychain secrets ([secrets.ts](server/secrets.ts)), and Web Push ([push.ts](server/push.ts)) |
| [explorer/](explorer/) | Interactive system explorer and semantic work atlas ([api.ts](explorer/api.ts), [atlas.ts](explorer/atlas.ts), [semantic.ts](explorer/semantic.ts)) |
| [web/](web/) | React 19 + Vite + Tailwind + shadcn/ui client ([App.tsx](web/src/App.tsx)), AST/SQL/bash/System One wiring ([Codemode.tsx](web/src/components/Codemode.tsx), [AstDataflowDiagram.tsx](web/src/components/AstDataflowDiagram.tsx), [js-dataflow.ts](web/src/lib/js-dataflow.ts), [bash-subcircuit.ts](web/src/lib/bash-subcircuit.ts), [SqlWiring.tsx](web/src/components/SqlWiring.tsx), [Sys1Wiring.tsx](web/src/components/Sys1Wiring.tsx)), QuickJump (`⌘K`), KaTeX, xterm cels, and standalone demo (`web/demo`) |
| [specs/tla/](specs/tla/) | TLA+ concurrency & lifecycle models ([TodoLifecycle.tla](specs/tla/TodoLifecycle.tla), [JobConform.tla](specs/tla/JobConform.tla), [LandLock.tla](specs/tla/LandLock.tla), [RecordRace.tla](specs/tla/RecordRace.tla)), runner ([run.sh](specs/tla/run.sh)), and SQLite trace checker ([todo-trace.ts](specs/tla/todo-trace.ts)) |
| [deadman/](deadman/) | Off-host Cloudflare Worker dead-man switch with Web Push alerts ([worker.ts](deadman/worker.ts)) |
| [app/](app/) | Lightweight macOS menu bar wrapper ([log.swift](app/log.swift), [build](app/build)) |
| [docs/Log.md](docs/Log.md) | Architecture design: principles, organs, protocols, seams, and open questions |

---

## Quickstart

Requires [Bun](https://bun.sh) (plus Node for Vite's production bundle) and at least one provider key in `~/.pi/agent/auth.json` (Anthropic, Google Gemini, or OpenAI).

```bash
bun install --frozen-lockfile
(cd web && bun install --frozen-lockfile && bun run build)
bun log.ts
```

Open `http://localhost:4747`. Workers ([workers/](workers/) and [rexcel](rexcel)) require [Rex](https://www.superlogical.com/rex/docs/what-is-rex) and macOS containers; without them, the chat, rooms, artifacts, memory, todos, usage, and web UI run standalone.

### Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `LOG_HOME` | platform state dir | Holds `log.sqlite`, `organs.json`, and optional `places.json` |
| `REXCEL_PORT` | `4747` | HTTP / SSE server port |
| `REXCEL_MODEL` | configured default | Override default model (`Opus`, `NeonApi`, `Neon`, `GPT`, or `<provider>/<modelId>`) |
| `LOG_TZ` | local timezone | Day boundary for usage and daily rounds |
| `LOG_VIEW` / `LOG_LEAN` | `all` | Toggle per-call view projection and lean routine wakes (`all`, `pilot`, `off`) |

### Verification

```bash
bun test harness/ memory/ server/ workers/   # Unit & integration test suites
(cd web && bun run build)                    # Strict frontend typecheck + bundle
(cd specs/tla && ./run.sh)                   # TLA+ model checks + SQLite trace check
```

---

## Export Note

Exported from a live personal instance through an allow-list and automated sanitizer that strips private integrations, history, credentials, and instance paths. Personal plugins (email, backups, publishing, voice) sit behind [server/plugins.ts](server/plugins.ts) and are omitted here.
