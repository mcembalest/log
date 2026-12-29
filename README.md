# Log

Log is a multithread system for personal work.

Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.

<img alt="One human across personal devices reaching Log through the web UI over a private network or through authorized MCP clients; inside Log, chronological thread histories branch from Main into recursive directory-like rooms and file-backed artifact threads paired with honed artifact snapshots, connected by typed mail, while Rex runs single, parallel and dependent workers in a shared layer below the threads and returns each result to the thread that asked" src="web/src/components/teach/thread-map.svg">

## How it works

Rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread.

Codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.

![A closer look at Main chat, enlarged from the diagram above: a question told in pictures (refunds are rising), then four short scripts, each beside its circuit, from one database query to files read in parallel, notes classified with only the unsure few escalated, and a recursive call with circuits inside circuits, down to the answer; along the way mail arrives from a Room thread and goes back to its mailbox, and one worker in the work multiplex below is started, steered and reports back](docs/codemode-map.svg)

- [Documentation](https://mcembalest.github.io/log/)
- [System design](docs/Log.md)
- [Scoped MCP](docs/scoped-mcp.md)

## Interfaces and substrate

Tailscale gives private network access. MCP gives authorized programmatic access to threads and tools. Pi Durable defines the thread histories. Rex defines the work multiplex.

Web and MCP are interfaces, not competing networks. Authenticated MCP travels over localhost or a separately authorized private network transport, while rooms nest like directories with dedicated threads, artifacts live as files with dedicated threads, and workers run operationally below threads.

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
