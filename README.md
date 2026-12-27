# Log

Log is a multithread system for personal work.

> Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.

<picture>
  <source media="(max-width: 600px)" srcset="web/src/components/teach/thread-map-phone.svg">
  <img alt="One human across devices and accounts accessing Log via browser web UI over Tailscale private mesh and opt-in scoped MCP, where Pi Durable defines thread histories and Rex defines the work multiplex" src="web/src/components/teach/thread-map.svg">
</picture>

## How it works

> …rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread

> codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.

![Code Mode: thread model sends JavaScript into a sandbox; tool calls run outside thread context and return a compact summary](docs/codemode-map.svg)

- [Documentation](https://mcembalest.github.io/log/)
- [Code Mode diagrams](https://mcembalest.github.io/log/#codemode)
- [System map](https://mcembalest.github.io/log/#system-map)
- [System design](docs/Log.md)
- [Contributing](docs/CONTRIBUTING.md)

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
