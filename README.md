# Log

Work on long-term goals in a consistent multi-threaded system with clients across devices and accounts.

<img alt="One person, multiple devices and AI clients reaching Log through the web and MCP. Main chat branches into nested folders and file threads, with shared worker sessions underneath and results returning to their threads." src="web/src/components/teach/thread-map.svg">

## Quickstart

Install [Git](https://git-scm.com/downloads) and [Bun](https://bun.sh/).

```sh
git clone https://github.com/mcembalest/log.git
cd log
bun scripts/host.ts setup
```

Leave the terminal running. Open the printed link on this computer and [connect a model account](https://mcembalest.github.io/log/#connect-a-model-account). [Set up another device](https://mcembalest.github.io/log/#set-up-private-access).

## How it works

Each folder and each file developed in Log has a durable thread. Threads can communicate while staying focused on their own goals.

Workers are different from threads, and both are driven by a model + harness + plan. Pi Durable defines the thread histories and Rex multiplexes the work.

![A file develops across successive turns in its thread, with connections to neighboring threads and increasingly detailed versions.](docs/thread-overview.svg)

- [Documentation](https://mcembalest.github.io/log/)
- [System design](https://mcembalest.github.io/log/#system-map)
- [MCP](https://mcembalest.github.io/log/#mcp)
