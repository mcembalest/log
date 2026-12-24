# log-server

Log is a multithread system for personal work.

Every room and artifact has its own conversation. Start in Main or go straight to the thread that has the context. Pick up one conversation while work continues in another.

![You can talk to Main, a room, or an artifact. Threads exchange messages and can run parallel jobs through Workers.](web/src/components/teach/thread-map.svg)

## How it works

**Threads coordinate by message.** Each keeps its own history. A thread can ask another what it learned, or send independent jobs to Workers and collect the results.

**Code Mode lets a model write a program that calls models.** A single script can query DuckDB, run fast judgments in parallel, and pass only uncertain cases to a stronger model. Its findings guide the next program.

**One TypeScript server, one SQLite database.** Inspect what a model saw, trace a job’s cost, restore an artifact, or roll back a configuration change.

[System design](docs/Log.md) · [Contributing](docs/CONTRIBUTING.md) · [Settings and modules](https://mcembalest.github.io/log-server/)

## Quickstart

Requires [Bun](https://bun.sh).

```sh
git clone https://github.com/mcembalest/log-server.git
cd log-server
bun install
(cd web && bun install && bun run build)
bun log.ts
```

Open [localhost:4747](http://localhost:4747).
