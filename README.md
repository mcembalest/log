# log-server

Log is a multithread system for personal work.

Each room and artifact has its own conversation, so you can pick up a project where you left off and threads can pass work to one another.

---

## Start

### Working on two things at once

You’re revising a draft when you decide to check its evidence. The artifact thread can keep editing while the room thread sends two checks to Workers. Each job reports to the thread that started it.

![Two threads work in parallel. The room checks sources and totals while an artifact thread edits the draft. Both return to Main.](web/src/components/teach/thread-map.svg)

You can work directly in any thread. Main can do the work itself, too. To run projects concurrently today, use separate threads or background jobs.

### Quickstart

```bash
git clone https://github.com/mcembalest/log-server.git
cd log-server && bun install && (cd web && bun install && bun run build)
bun log.ts                         # serves http://localhost:4747
bun scripts/build-docs.ts          # rebuild docs/index.html from code & docstrings
```

---

## How it works

Under the hood, Log is one SQLite file, one declarative `config.json`, and one TypeScript server built on [Bun](https://bun.sh), [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable), [chord](https://www.npmjs.com/package/@earendil-works/chord), and [React](https://react.dev).

### Workspace

<table>
  <tr>
    <td><img src="docs/shots/context.png" alt="Prefix-stable context inspector" width="100%"></td>
    <td><img src="docs/shots/chat.png" alt="Rooms and threads" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Prefix-stable context</b> — full prompt budget &amp; cache inspection</sub></td>
    <td align="center"><sub><b>Rooms &amp; threads</b> — nested workspaces with cascading activity mutes</sub></td>
  </tr>
  <tr>
    <td><img src="docs/shots/artifacts.png" alt="Versioned live artifacts" width="100%"></td>
    <td><img src="docs/shots/sheet.png" alt="Structured background jobs" width="100%"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Live artifacts</b> — React, HTML, Markdown, SVG &amp; code backed on disk</sub></td>
    <td align="center"><sub><b>Workers</b> — one program per job (Claude Code or pi, contained in Linux ARM64)</sub></td>
  </tr>
</table>

### Code Mode Circuits

One QuickJS script scans data in DuckDB, fans out parallel zero-output-token System One judgments, and escalates only uncertain items — keeping raw rows out of the model's context window.

<p align="center">
  <img src="docs/shots/wiring.png" alt="Code Mode wiring diagram: DuckDB join feeding parallel System One classifiers" width="100%">
</p>

```ts
const rows = await tools.sql({ query: "SELECT id, subject, body FROM emails WHERE unread = 1" });
const judged = await Promise.all(
  rows.map((r) => models.classify(sys1, { state: r, questions: { urgent: { type: "bool", instructions: "Needs action today?" } } })),
);
const uncertain = rows.filter((_, i) => judged[i].answers.urgent.probability > 0.2 && judged[i].answers.urgent.probability < 0.8);
return { total: rows.length, escalated: await Promise.all(uncertain.map((r) => tools.llm_query({ prompt: r.body }))) };
```

### Declarative Configuration (`Log = f(config)`)

Every runtime knob — models, workers, nightly jobs, plugins, budgets, and muted rooms — lives in one typed schema (`server/config.ts`) mirrored to `config.json` with immutable Nix-style generations and one-click rollback.

```json
{
  "threads.model": "NeonApi",
  "workers.model": "helium",
  "nightly.model": "helium",
  "activity.mutedRooms": [10, 24],
  "system.plugins": ["tweets", "sharing", "reading", "night", "voice"]
}
```

```bash
bun server/config.ts export          # inspect overrides
bun server/config.ts apply my.json   # validate atomically + add generation
bun server/config.ts rollback 5      # roll back to generation 5
```

---

## Reference

- **[Generated Docs Site (`docs/index.html`)](https://mcembalest.github.io/log-server/)** — auto-generated from code & docstrings (`bun scripts/build-docs.ts`): all 69 settings, module docstrings, global activity control, plugins, and worker containment.
- **[System Design (`docs/Log.md`)](docs/Log.md)** — rooms, organs, durable history, message bus, and worker model.
