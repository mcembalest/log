# Log

Log is a multithread system for personal work.

I factor my work into threads and rooms. Threads must be able to communicate and stay focused on their own goals.

Log should live primarily as a design rather than as a codebase.

<img alt="One human across personal devices reaching Log through the web UI over a private network or through authorized MCP clients; inside Log, chronological thread histories branch from Main into recursive directory-like rooms and file-backed artifact threads paired with honed artifact snapshots, connected by typed mail, while Rex runs single, parallel and dependent workers in a shared layer below the threads and returns each result to the thread that asked" src="web/src/components/teach/thread-map.svg">

## How it works

Rooms can contain artifacts. Each room and artifact has a durable thread.

![A closer look at one room, enlarged from the diagram above: its own thread, a smaller room inside it, and one artifact open with its thread beside its versions, each a richer form than the last, from v1, an outline, to v2 with its data, v3 charted and checked, and v4, complete; in the thread three short scripts, each beside its circuit, write one version each, from entries and files read in parallel, then every part classified with only the unsure few sent to a second model, then a recursive call with circuits inside circuits](docs/codemode-map.svg)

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
