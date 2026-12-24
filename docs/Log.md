# Log

Log is a personal agent system for one person, the user. The user talks to one agent, the main chat. Behind it, long-lived threads each own one part of the work, talk to each other over a message bus, and hand long or parallel work to workers running in terminals. Everything that happens is kept as durable history in one SQLite file, and every view is drawn from that history.

This document is the design: the parts, how they talk, and the principles they answer to. It describes no particular instance. Which thread plays which part, where the files live and what the user is working on belong to each instance, in its own config and data.

## Principles

Every part justifies itself against five principles.

- **Orient.** Work is steered back to what the user wants, early and often, against the pull of busywork and clutter.
- **Select.** Each part keeps what serves that and lets the rest go: what to hold, what to show, what to drop.
- **Coordinate.** Parts that act at the same time do so by explicit protocols, small enough to model and check (TLA+ specs in `specs/tla/`).
- **Adapt.** Each part changes with use: the interface and the routines follow what the user actually does.
- **Record.** Nothing is lost. History is append-only, every version is kept, and every number can be traced to the records behind it.

## The whole

```
                 the user
                    │
               main chat (log)
                    │
     ┌──────────┬───┴──────┬───────────┐
    Ref      Memory      Todos     Artifacts      Usage and UI
     └──────────┴───┬──────┴───────────┘          cut across all
               message bus
                    │
                 Workers
```

The user is at the top, and the main chat is the outermost room. Four organs sit beneath it: **Ref** (what the work reads), **Memory** (durable facts that steer every thread), **Todos** (one list of what is being done and what waits on the user) and **Artifacts** (documents, each with its own thread). Each organ has a window in the view and an owner thread. **Usage** (cost and how the system is used) and **UI** (the view itself) cut across all of them. **Workers** sit below the bus and run jobs. A **Log** thread owns this design, and a **room** thread owns organization.

The roles are fixed by the design; the threads that play them are instance data. `organs.ts` reads `<log home>/organs.json`, a map from role (`log`, `workers`, `todos`, `artifacts`, `ref`, `usage`, `ui`, `memory`, `room`) to thread id. A role with no thread falls back to the main chat, so a fresh install runs with the main chat alone and grows organs as threads are made.

## Rooms and threads

A thread is a durable conversation with an agent. A room is a thread that holds artifacts and other rooms. Every thing has one home room, and the main chat is the outermost. An artifact (a page, document, diagram or file) has its own thread for iterating on it, and a file-backed artifact takes edits made outside as new versions.

A thread does its own work. The thread that holds the context edits, tests and commits its change as a small revertible commit, then restarts what the change needs. There are no written briefs, separate checkers or relay chains between threads. A worker is started only for long or parallel work, given the asking thread's own context.

## How the parts talk

- **Tell (typed mail).** `artifact tell` posts a third-person letter carrying a `kind` (`ask`, `report`, `fyi`) and checkable `refs` (`commit:`, `entry:`, `todo:`, `path:`, verified `✓`/`✗` on send). If the receiving thread is working it reads the letter now; otherwise it waits in a mailbox (`harness/mail.ts`) until the thread's next wake, bounded by a sweep (6 h for asks/reports, 24 h for FYI-only or classifier-deferred boxes; `now: true` wakes immediately when urgent).
- **Flag.** Something that needs the user's decision goes straight to the main chat, which makes it a gated todo. A flag about a todo owned by another thread goes straight to that owner. Design and UX changes are not flagged: they ship revertible.
- **Job notes.** Workers report as `[job · …]` notes, heard only for a report (done, failed, verified) or a decision (blocked, stopped, exited, lease expired). They go to the thread that set the job (and otherwise to the Workers thread).
- **Event notes.** Listeners (`listeners.ts`) watch outside sources, such as the software the user follows, and post `[event · …]` notes to an owner thread. A daily round checks each thread in code first and wakes it only when something is new, waiting in its mailbox, or open.
- **The latent channel.** Job notes, event notes and third-person messages reach the model unchanged but fold out of the user's view. A turn that answers only latent messages and has nothing for the user ends with `·`, and the view folds it away.

## Who decides

The agents settle routine technical work, tool choices, read-only work, reversible cleanup, and revertible design/UX changes on their own. The user decides data deletions, packages, spending, anything public, and anything that contradicts an earlier decision. Those reach the user as gates: a todo with a question, one button per choice, and a folded explanation of each option.

## The organs

**Ref.** Readings live as files under the Ref folder, and a catalog of them is a store in `log_state`. Software docs are refreshed by each folder's own `update.sh`, run by a listener. Reading positions are shared between devices (`reading.ts`).

**Memory.** Durable facts are rows in the `memory` table (`memtable.ts`), one row per version of a topic, each citing the history entries it rests on. Pinned topics enter every prompt. Each thread has a ledger of **standing asks**, holding only the user's exact words (`standing.ts`), and **keys**, the rules, paths and promises a thread records for itself (`keys.ts`). Pins, standing asks and keys reach every request and survive compaction.

**Todos.** One shared list (`todos.ts`). Each todo has one owner thread, and only the owner gates it or sets its jobs. A user's tap stays pending until the owner handles it. A todo whose cost first reaches a threshold gets one "Still worth it?" gate (`cost-items.ts`). A weekly review asks keep, someday or drop. `specs/tla/TodoLifecycle.tla` models the lifecycle.

**Artifacts.** Each artifact is a durable document whose every version stays readable (`artifacts.ts`). In a markdown artifact, the user's own notes sit above `## Agent notes` and are guarded: a version that drops them is flagged. Changes are full rewrites, since history keeps every version. A stale update to a file-backed artifact is refused.

**Workers.** A job is one program Rex starts, with one record (`workers/runner.ts`). `rexcel run '> what to do' --cwd DIR` writes the record and opens the program in a window; it gives Claude Code the prompt, reads its structured output and keeps timing, outcome, tokens and cost on the record. Nothing is typed into a terminal or read off a screen. A job can wait for others, ask a question and go on after the answer, or be opened in a terminal by the user. Jobs run in a container on their own git worktree, and are landed by whoever set them. The spec `LandLock` covers landing.

**Usage.** Cost and use are views over `log.sqlite`, never separate tallies. Every number names a query (`usage/views.sql`, `GET /api/q/<name>`) whose rows are one tap away. Each model call's tokens and cost are on its history entry. `usage/flow.ts` draws the daily flow of messages between organs and trips notes only when something is off. `use.ts` counts what the user opens and taps, which backs proposals to change the view.

**UI.** One Vite + React app (`web/src`) reads each organ's API, with a side rail of first-class pages on desktop and a bottom tab bar on mobile. Every open view reloads after a rebuild (pausing while reading). Chat interleaves live thinking and tool steps (`Trace.tsx`) with KaTeX math; Artifacts includes a Finder-style Columns browser; Context shows Bars and an interactive token Map; Usage shows a Tufte Today cockpit and Health tab. Decisions show as one-tap cards, and each thread can dress its own view with panels of artifacts, cels or live views.

## History and context

All history is in one SQLite file, written through pi-durable: every message, tool call and event is an entry, and nothing is rewritten. One process writes it at a time (`heal.ts`).

Each model call reads a **view** of the record (`harness/view.ts`), not the raw growing transcript: the leading system message stays immutable for KV-cache stability, old tool outputs past a quantized boundary (frozen mid-turn) collapse to one-line pointers fetchable with `tools.history`, and routine wakes (daily rounds, job notes, swept mail) run *lean* with only rules and the current turn. Semantic recall (`memory/recall.ts`) embeds unpinned memory and past user messages locally and precision-filters candidates with a zero-output-token classifier (`harness/google-decisions.ts`) so relevant context rides along with each user message without mutating the cached system prompt.

Compaction is lossless by design: no model-written summary. When a conversation is compacted, it keeps the pinned topics, the standing ledger, live keys, open todos, the user's own messages verbatim and a recent raw tail, plus a pointer to search the rest of the history (`compaction.ts`, `history.ts`). It is judged by real incidents (a question asked again, work redone, a standing ask broken), each recorded as an entry (`incident.ts`), not by a score.

## Seams

- **Harness.** Log is not wired to one agent harness (`harness.ts`). Durable history is separate from the agent loop, and each harness declares its capabilities, so core code has no provider checks. Direct `pi-ai` adapters serve Anthropic, Google (including the Decisions classifier), OpenAI, TypeSafe, and Cloudflare Workers AI behind automatic failover (`models.ts`, `failover.ts`); an ACP adapter (`acp.ts`) serves ACP command-line agents; and Log's tools reach every harness through one MCP bridge (`mcp-shim.ts`) plus a JavaScript `codemode` sandbox (`codemode.ts`, `sql.ts`, `llm-query.ts`) that composes DuckDB SQL, concurrent System One classification, fresh-context System Two sub-calls, loops, and conditional gates inside one step.
- **Workers.** A prompt in, a job record out (above). Any runner that writes the record will do.
- **Plugins.** Integrations specific to a user (mail, scanning, publishing, backups, voice) sit behind `plugins.ts` and are not part of the core.
- **Places.** Where things live on disk is one list (`places.ts`): the state folder, Ref, Artifacts, Code and the workers' scratch folder, each relative to the home folder.

## Safety

Secrets live in the system keychain by name and are used only inline, never printed. Workers run contained by default. Every change an agent commits is small and revertible. A failed session exits so the service manager restarts it fresh, and a document that fails to load is set aside rather than taking the server down.

## Running your own

- **Instance config.** `LOG_HOME` (the state folder, holding `log.sqlite`), `organs.json` in it, and `LOG_TZ` for day boundaries (default: the machine's zone).
- **Server.** `bun log.ts` serves the API and the built view on port 4747. Build the view with `bun run build` in `web/`.
- **Workers.** Workers need Rex and Apple containers. Without them, threads still run and do their own work.

## Open questions

- **Orient has no measure.** Threads check their work against the user's goals and standing asks by judgement, but nothing measures whether a todo, artifact or job serves a goal, and none of them names one.
- **Specs cover the concurrent core only.** Todos and Workers have TLA+ specs; Memory, Artifacts and the message bus have none.
