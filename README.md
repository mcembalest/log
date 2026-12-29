# Log

Log is a multithread system for working with AI across devices and accounts.

<img alt="One person, multiple devices and AI clients reaching Log through the web and MCP. Main chat branches into nested folders and file threads, with shared worker sessions underneath and results returning to their threads." src="web/src/components/teach/thread-map.svg">

## Quickstart

Already running Log? Connect to its private network and open the host’s HTTPS address. You only install Log once.

For a new host, install [Git](https://git-scm.com/downloads) and [Bun](https://bun.sh/).

```sh
git clone https://github.com/mcembalest/log.git
cd log
bun scripts/host.ts install
bun scripts/host.ts configure
bun scripts/host.ts run
```

Open the address printed by the host. [Connect a model account](https://mcembalest.github.io/log/#connect-a-model-account) for replies and [connect your other devices](https://mcembalest.github.io/log/#set-up-private-access).

## How it works

Main chat is the starting point. Each folder and each file developed in Log has a durable thread. Threads can communicate while staying focused on their own goals.

Workers are different from threads, and both are driven by a model + harness + plan. A thread can delegate work without losing focus on its own goals. The multiplexer runs work across available machines, with results recorded against the originating work.

![A file develops across successive turns in its thread, with connections to neighboring threads and increasingly detailed versions.](docs/thread-overview.svg)

- [Documentation](https://mcembalest.github.io/log/)
- [System design](docs/Log.md)
- [MCP](docs/scoped-mcp.md)
