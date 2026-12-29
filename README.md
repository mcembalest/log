# Log

Log is a multithread system for personal work.

I factor my work into threads and rooms. Threads must be able to communicate and stay focused on their own goals.

<img alt="One human across personal devices reaching Log through the web UI over a private network or through authorized MCP clients; inside Log, chronological thread histories branch from Main into recursive directory-like rooms and file-backed artifact threads paired with honed artifact snapshots, connected by typed mail, while Rex runs single, parallel and dependent workers in a shared layer below the threads and returns each result to the thread that asked" src="web/src/components/teach/thread-map.svg">

## How it works

Rooms can contain artifacts. Each room and artifact has a durable thread.

![A closer look at Main chat, enlarged from the diagram above: one message answered in four short scripts, each beside its circuit, from a SQL query over the log to files read in parallel, records classified with only the unsure few escalated, and a recursive call with circuits inside circuits; along the way mail arrives from a Room thread and goes back to its mailbox, and one worker in the multiplexer below is started, steered and reports back](docs/codemode-map.svg)

- [Documentation](https://mcembalest.github.io/log/)
- [System design](docs/Log.md)
- [Scoped MCP](docs/scoped-mcp.md)

## Interfaces and substrate

Tailscale gives private network access. MCP gives authorized programmatic access to threads and tools. Pi Durable defines multithread history. Rex defines the multiplexer.

Web and MCP are interfaces, not competing networks. Authenticated MCP runs over localhost or a private network transport. Artifacts live in rooms as files live in directories; rooms are recursive as directories are, and workers run below threads.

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
