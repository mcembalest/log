# Log

Log is a multithread system for working with AI across devices and accounts.

<img alt="One person, multiple devices and AI clients reaching Log through the web and MCP. Main chat branches into nested folders and file threads, with shared worker sessions underneath and results returning to their threads." src="web/src/components/teach/thread-map.svg">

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

## How it works

Main chat is the starting point. Each folder and each file developed in Log has a durable thread. Threads can communicate while staying focused on their own goals.

Workers are different from threads, and both are driven by a model + harness + plan. A thread can delegate work without losing focus on its own goals. The multiplexer runs work across available machines, with results recorded against the originating work.

![A folder containing other folders and a file thread. Code and diagrams show successive circuits developing four increasingly elaborate versions of the file.](docs/codemode-map.svg)

- [Documentation](https://mcembalest.github.io/log/)
- [System design](docs/Log.md)
- [MCP](docs/scoped-mcp.md)
