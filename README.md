# Log

Log is a multithread system for personal work.

Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.

<img alt="One human across devices reaching Log through the web UI or authorized MCP clients; inside Log, Pi Durable defines chronological thread histories across Main, recursive directory-like rooms, and file-backed artifact threads paired with honed document versions while Rex runs parallel and chained workers operationally below threads alongside typed cross-thread mail" src="web/src/components/teach/thread-map.svg">

## How it works

Rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread.

Codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.

![Code Mode: thread model sends JavaScript into a sandbox; tool calls run outside thread context and return a compact summary](docs/codemode-map.svg)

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
