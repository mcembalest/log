# Log

Log is a multithread system for working with AI across devices and accounts. Threads can communicate while staying focused on their own goals.

<img alt="One person, multiple devices and AI clients reaching Log through the web and MCP. Main chat branches into nested rooms and artifact threads, with shared worker sessions underneath and results returning to their threads." src="web/src/components/teach/thread-map.svg">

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

Main chat is the starting point. Rooms can contain artifacts and other rooms. Each room and artifact has a durable thread.

![A room with nested rooms and an artifact thread. Code and diagrams show successive circuits developing four increasingly elaborate versions of the artifact.](docs/codemode-map.svg)

- [Documentation](https://mcembalest.github.io/log/)
- [System design](docs/Log.md)
- [Scoped MCP](docs/scoped-mcp.md)
