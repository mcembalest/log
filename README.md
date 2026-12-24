# log-server

Log is a multithread system for personal work.

Main is the outermost room. Inside it, rooms hold other rooms and artifacts. Each has its own thread you can open directly, even while work continues elsewhere.

![Main is the outermost room. Rooms hold other rooms and artifacts. Each has its own thread. A message bus connects threads to each other and to workers that return results.](web/src/components/teach/thread-map.svg)

## How it works

**Threads persist. Workers come and go.** A thread can message another across rooms or send parallel jobs to workers. Results return to the thread that asked, even if you’ve switched devices.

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
