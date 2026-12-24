# log-server

**One SQLite file. One declarative config. One TypeScript server.**

A durable, multi-provider personal agent workspace built on [Bun](https://bun.sh), [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable), [chord](https://www.npmjs.com/package/@earendil-works/chord), and React + [shadcn/ui](https://ui.shadcn.com). Every conversation, tool trace, memory version, preference, todo, artifact, and cost record lives in one append-only database—served through a main chat, nested rooms, per-artifact threads, a contact card that controls every setting, and optional contained workers. Full design: **[docs/Log.md](docs/Log.md)**.

![Code Mode circuit: DuckDB relational algebra plan, parallel System One probability bars, and artifact update rendered live from one script](docs/shots/wiring.png)
*One Code Mode action: DuckDB joins two Parquet tables (`4.2 MB → 128 B`), fans out 12 parallel System One judgments, and updates an artifact—rendered inline from the live AST, SQL operator plan, and model probabilities.*

---

## Simple underneath

- **One append-only database (`log.sqlite`):** every thread, tool call, memory revision, persistent preference, todo, artifact version, and usage row lives in one SQLite file. Nothing is silently overwritten; conversations outlive every window and restart.
- **One declarative config (`config.json`):** Log is a function of a single typed schema ([server/config.ts](server/config.ts)). Every setting—models, accounts, failover order, codemode budgets, plugins, folders, ports, and organ roles—is one line in the schema, mirrored to `$LOG_HOME/config.json` and tracked as immutable generations with one-click rollback.
- **One server, any provider:** runs across Anthropic, Google Gemini, OpenAI, and local OpenAI-compatible endpoints behind one capability registry ([harness/harness.ts](harness/harness.ts)) with automatic circuit-breaker failover ([harness/failover.ts](harness/failover.ts)).
- **One program per job:** long or parallel work runs via `rexcel run` ([workers/runner.ts](workers/runner.ts))—each job is one program with one structured record, running Claude Code in an isolated container on its own git worktree and landed explicitly. No terminal scraping, no middleware relays.

---

## What makes it different

### Code Mode circuits
Instead of pushing megabytes of raw tool output through a model's context window turn by turn, an agent writes one JavaScript script inside a QuickJS sandbox ([harness/codemode.ts](harness/codemode.ts)) that composes:

- **DuckDB SQL** (`tools.sql`) with live relational-algebra plans (`R`, `σ`, `π`, `γ`, `⋈`, `τ`).
- **System One classifiers** (`models.classify`)—single-prefill, zero-output-token typed evaluators (`bool`, `choice`, `score`) faster than an LLM, returning calibrated probability distributions in parallel across TypeSafe, Google, Cloudflare, and local backends.
- **Fresh-context System Two sub-calls** (`tools.llm_query` / `models.complete`)—metered, spend-capped, and optionally recursive to arbitrary depth, keeping bulk reasoning out of the parent context.
- **Standard code**—loops, branches, joins, and ordinary tool calls.

Every script automatically parses into an inline dataflow circuit ([web/src/lib/js-dataflow.ts](web/src/lib/js-dataflow.ts)) with nested SQL DAGs, decomposed shell pipelines, byte-compression ratios, and System One probability bars.

### Lossless, cache-preserving context
Warm turns stay strictly append-only so prompt caches stay hot ([harness/view.ts](harness/view.ts)). Across idle gaps, older tool outputs collapse into compact one-line pointers searchable via `tools.history`. Compaction never asks a model to summarize—it keeps pinned memory, exact user preferences, live keys, open todos, and verbatim user messages ([harness/compaction.ts](harness/compaction.ts)).

<table>
  <tr>
    <td width="50%">
      <strong>Context sawtooth &amp; cache composition</strong><br/>
      Live prompt breakdown, compaction ceiling, and per-call history.<br/><br/>
      <img src="docs/shots/context.png" alt="Context sawtooth history" />
    </td>
    <td width="50%">
      <strong>Interactive token treemap</strong><br/>
      Every tile opens the exact slice of context sent to the model.<br/><br/>
      <img src="docs/shots/context-map.png" alt="Context token treemap" />
    </td>
  </tr>
</table>

### Rooms, artifacts &amp; per-thread UI
Versioned HTML, React, Markdown, SVG, and file-backed artifacts live inside nested rooms ([artifacts/](artifacts/)). Every artifact owns a durable thread and can customize its own panels, layout, and theme ([artifacts/clothes.ts](artifacts/clothes.ts)).

<table>
  <tr>
    <td width="50%">
      <strong>Rooms &amp; artifacts</strong><br/>
      Column and grid views with inline previews and active thread badges.<br/><br/>
      <img src="docs/shots/artifacts.png" alt="Rooms and artifacts browser" />
    </td>
    <td width="50%">
      <strong>Artifact beside its thread</strong><br/>
      Live preview paired directly with its owning conversation.<br/><br/>
      <img src="docs/shots/artifact.png" alt="Artifact and thread view" />
    </td>
  </tr>
  <tr>
    <td>
      <strong>Shared todos &amp; decision gates</strong><br/>
      One shared list across threads, with one-tap approval cards.<br/><br/>
      <img src="docs/shots/todos.png" alt="Todos and decision gates" />
    </td>
    <td>
      <strong>Workers &amp; live terminals</strong><br/>
      Contained jobs and live Rex terminals side by side.<br/><br/>
      <img src="docs/shots/sheet.png" alt="Workers terminal view" />
    </td>
  </tr>
</table>

<details>
<summary><strong>Main chat &amp; mobile view (390 px)</strong></summary>
<br/>
<table>
  <tr>
    <td width="65%"><img src="docs/shots/chat.png" alt="Main chat view" /></td>
    <td width="35%"><img src="docs/shots/phone.png" alt="Mobile view" /></td>
  </tr>
</table>
</details>

### Typed thread mail, verifiable usage &amp; TLA+ specs
- **Typed mail ([harness/mail.ts](harness/mail.ts), [harness/refs.ts](harness/refs.ts)):** threads exchange `ask`, `report`, and `fyi` messages carrying refs (`commit:`, `entry:`, `todo:`, `path:`) verified automatically on send, triaged by System One before waking idle threads.
- **Provenance on every number ([usage/views.sql](usage/views.sql)):** every cost and token figure in Usage opens the exact SQL query and underlying rows.
- **Formal models ([specs/tla/](specs/tla/)):** TLA+ specifications (`TodoLifecycle`, `LandLock`, `MailDelivery`) paired with a SQLite trace checker.

---

## Repository Map

| Path | Responsibility |
|---|---|
| [log.ts](log.ts) | HTTP/SSE server, routes, main thread, and harness wiring |
| [server/](server/) | Declarative config &amp; generations ([config.ts](server/config.ts), [config-api.ts](server/config-api.ts)), state, plugins, places, organs, listeners, health, secrets, push |
| [harness/](harness/) | Prefix-stable views, lossless compaction, handoff, multi-provider adapters &amp; failover, QuickJS `codemode`, DuckDB SQL, System One, recursive `llm_query`, TracePress, mail &amp; refs |
| [memory/](memory/) | Versioned memory topics, pinned core, standing preferences, thread keys, semantic recall, verbatim history search |
| [artifacts/](artifacts/) | Versioned &amp; file-backed artifacts, nested rooms, per-thread UI (`clothes.ts`), PDF &amp; frame rendering |
| [todos/](todos/) | Shared todo list, ownership, decision gates, cost caps, weekly review |
| [workers/](workers/) &amp; [rexcel](rexcel) | Contained &amp; local jobs ([runner.ts](workers/runner.ts)), landing, git guardrails, live terminal view, [DESIGN.md](workers/DESIGN.md) |
| [usage/](usage/) &amp; [explorer/](explorer/) | Named SQL views, overview, flow, reactions, system explorer &amp; semantic atlas |
| [web/](web/) &amp; [app/](app/) | React 19 + Vite + shadcn/ui client, AST/SQL/bash/Sys1 circuit renderer, standalone demo (`web/demo`), macOS menu bar wrapper |
| [specs/tla/](specs/tla/) &amp; [deadman/](deadman/) | TLA+ concurrency specs, SQLite trace checker, off-host Cloudflare dead-man Worker |

---

## Quickstart

Requires [Bun](https://bun.sh) (plus Node for Vite's production build) and at least one provider sign-in or API key in `~/.pi/agent/auth.json` (Anthropic, Google Gemini, or OpenAI).

```bash
bun install --frozen-lockfile
(cd web && bun install --frozen-lockfile && bun run build)
bun log.ts
```

Open `http://localhost:4747`. Click the avatar at the top to open the contact card and control every setting, or manage the declarative config directly:

```bash
bun server/config.ts export                 # print active overrides as JSON
bun server/config.ts apply my-config.json   # validate & switch atomically
bun server/config.ts rollback 2             # roll back to an earlier generation
```

Workers ([workers/](workers/) and [rexcel](rexcel)) require [Rex](https://www.superlogical.com/rex/docs/what-is-rex) and macOS containers; without them, chat, rooms, artifacts, memory, todos, usage, and the web UI run standalone.

### Environment

| Variable | Default | Purpose |
|---|---|---|
| `LOG_HOME` | platform state dir | Holds `log.sqlite` and `config.json` |
| `LOG_CONFIG` | `$LOG_HOME/config.json` | Point Log at any declarative config file |
| `REXCEL_PORT` | `4747` (or `system.port`) | Override HTTP / SSE server port |

### Verification

```bash
bun test harness/ memory/ server/ workers/   # Unit & integration tests
(cd web && bun run build)                    # Strict frontend typecheck + bundle
(cd specs/tla && ./run.sh)                   # TLA+ model checks + SQLite trace check
```

---

## Export Note

Exported from a live personal instance through an allow-list and automated sanitizer that strips private integrations, history, credentials, and instance paths. Personal plugins live behind [server/plugins.ts](server/plugins.ts) and are omitted here.
