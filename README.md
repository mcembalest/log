# Log

Log is a multithread system for personal work.

Browse your work like a filesystem rooted at Main. Open a conversation at any folder or file, even while work continues elsewhere.

![Main sits at the root of nested rooms and artifacts, each carrying its own conversation. Messages cross branches, and temporary workers branch from a conversation and return their results to it.](web/src/components/teach/thread-map.svg)

## How it works

**Threads persist. Workers come and go.** A thread can message another across rooms or send parallel jobs to workers. Results return to the thread that asked, even if you’ve switched devices.

**Code Mode lets a model write a program that calls models.** A single script can query DuckDB, run fast judgments in parallel, and pass only uncertain cases to a stronger model. Its findings guide the next program.

**One TypeScript server, one SQLite database.** Inspect what a model saw, trace a job’s cost, restore an artifact, or roll back a configuration change.

[System design](docs/Log.md) · [Contributing](docs/CONTRIBUTING.md) · [Settings and modules](https://mcembalest.github.io/log/)

## Quickstart

Requires [Bun](https://bun.sh).

```sh
git clone https://github.com/mcembalest/log.git
cd log
bun install
(cd web && bun install && bun run build)
bun log.ts
```

Open [localhost:4747](http://localhost:4747).
