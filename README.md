# Log

Log is a multithread system for personal work.

Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.

<img alt="One human across devices accessing any Log thread via browser web UI over Tailscale private mesh (with Main carrying the highest volume) and explicitly authorized threads via opt-in scoped MCP, where Pi Durable owns thread histories, Rex executes the work multiplex, and Topos projects the same whole" src="web/src/components/teach/thread-map.svg">

## How it works

Rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread.

Codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.

![Code Mode: thread model sends JavaScript into a sandbox; tool calls run outside thread context and return a compact summary](docs/codemode-map.svg)

- [Documentation](https://mcembalest.github.io/log/)
- [System design](docs/Log.md)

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
