# Log

<img alt="One person, multiple devices and AI clients reaching Log through the web and MCP. Main chat branches into nested folders and file threads, with shared worker sessions underneath and results returning to their threads." src="../web/src/components/teach/thread-map.svg">

## Introduction

Work on long-term goals in a consistent multi-threaded system with clients across devices and accounts.

## Connecting accounts and devices

The same Log can be accessed from different devices through its web interface, or by AI clients through MCP. Tailscale can connect devices privately to the Log host.

Models and harnesses determine how agents run; accounts and payers determine what access and billing are available. Automatic recovery checks the authorized route before switching.

With an owner grant, MCP clients can address threads and control workers directly. Scoped grants limit other clients to particular threads and actions.

## Connect a model account

In an empty chat, choose Claude (primary or personal) or ChatGPT. Open a second terminal in the Log folder on the host, using the same operating system account that runs Log. Follow the sign-in prompts. For Claude, run the command below.

```sh
bun scripts/login.ts anthropic
```

For the personal Claude slot, use `bun scripts/login.ts anthropic-personal`. For ChatGPT, use this command.

```sh
bun scripts/login.ts openai
```

Keep sign-in links and return URLs private. If a ChatGPT redirect on another device cannot reach 127.0.0.1:1455, paste the full return URL only into the waiting login prompt on the host.

Choose Check account. A new host starts with Opus selected. For ChatGPT, confirm the GPT option to set the thread default. You can also change the selection in System → Settings → Threads → Model and account. A reply confirms access and may count against your plan. Setup and status send no test message.

Run `bun scripts/host.ts status` in a second terminal to check the host, UI and selected model. If sign-in is missing, confirm that both commands use the same host account. The optional DuckDB CLI supports analytics in Code Mode. Install it on the host or set `LOG_DUCKDB_BIN` to an absolute executable path. Log stores its history in SQLite.

## Set up private access

If the host already has a private address, connect your device to the same tailnet and open the main HTTPS link provided by the owner. A localhost link points to the device itself.

To configure a new host, install [Tailscale](https://tailscale.com/download) on the host and the devices that should reach it. Join the same tailnet and enable [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates). DNS names appear in public certificate transparency logs; choose a non-sensitive hostname.

Before setting up Serve, restrict TCP 443 and 8443 on the host to trusted devices and operators. Anyone authorized to reach the web interface can read and act in Log. Confirm both ports are unused in `tailscale serve status` and `tailscale funnel status`. Use private Serve, not Funnel.

```sh
tailscale serve --bg --https=443 http://127.0.0.1:4747
tailscale serve --bg --https=8443 http://127.0.0.1:4748
tailscale serve status
```

Use the DNS name printed by Serve in `origins.json` inside Log’s state folder (by default `~/.log-server`). Preserve existing entries. The separate preview origin isolates active file content.

```json
{
  "web": ["https://log.example.ts.net"],
  "embed": "https://log.example.ts.net:8443"
}
```

Restart Log and open the main HTTPS address on an authorized device. Check `/api/origins` on that host for the separate preview URL ending in `:8443`, then open a file preview. The client needs neither Bun nor model credentials. For optional host supervision, run `bun scripts/host.ts service` and review its printed activation instructions.

The setup command installs the locked dependencies, builds the UI, preserves existing settings and runs Log in the foreground. Repeat setup can reuse a verified build on a clean checkout. Use `bun scripts/host.ts setup --offline` with a populated package cache. After a failed build, stop the host and run `bun scripts/host.ts install` to force a rebuild, then retry setup. Keep your state folder and credentials in place.

## Folders and threads

Main chat sits at the root of the folder tree.

Folders are recursive. A file lives in one folder and can be referenced from other folders.

A file’s location and its thread are independent. Log can store a file’s contents in its database or link the file to a text file on disk. Its thread follows the development of the file through its versions. Library files can be kept as reference material without a thread.

Threads can send messages to each other. A message can wake a thread or wait for its next turn.

## History and memory

Log accumulates context on disk. The history persists independently of the agent working with it: solid history, liquid agent.

Active context is short-term working memory; Memory is long-term memory and file curation on disk. Historical capture is passive and accurate; organizing what matters on disk is more active and selective.

The library keeps reference material available to the threads that need it.

## Code Mode

Code Mode makes code the connective tissue between an agent's thoughts. It keeps processing out of context until a model needs to make the next judgment itself.

A sequence of actions can involve a model, a machine, or both. Each step can scale in speed, spend and sophistication.

## Work and decisions

Todos track the work and decisions associated with threads. Every thread should be steered and reoriented towards the user’s goals, not towards maximizing engagement.

## Workers and the multiplexer

Workers can run in parallel or wait for the results of other workers. Their model, account and execution host can be chosen separately.

## Configuration and extensions

Log = f(config). A design system driven by centralized config includes colors, fonts, and ways of arranging things spatially.

Configuration defines how an instance runs, independently of its stored history. Plugins extend what Log can do; configuration determines which extensions are enabled.

## Running your own

| | |
| --- | --- |
| Web UI | `bun scripts/host.ts run` prints the local UI address; optional private Tailscale Serve, isolated preview port |
| Programmatic MCP | Optional loopback `:4749/mcp` ([Scoped MCP](scoped-mcp.md)), optional private gateway and edge ([Gateway](mcp-gateway.md), [tsnet edge](mcp-tsnet-edge.md)) |
| Web bundle | `cd web && bun run build` |
| Histories and state | Pi Durable in `LOG_HOME` (`log.sqlite` for Main, nested folders and versioned files with dedicated threads) |
| Time zone | `LOG_TZ` |
| Configuration | [`log.config.ts` / `config.json`](instances.md#declarative-config-configir-logconfigts-and-live-patches), [Keychain](../server/secrets.ts) |
| Workers | Rex multiplexer, Apple containers by default |
| Installation | [Quickstart](../README.md#quickstart), [Instances](instances.md) |

## Sources

- [Folders](../files/folders.ts), [Versioned files](../files/files.ts), [Disk-backed files](../files/filebacked.ts)
- [Mail](../harness/mail.ts), [Listeners](../server/listeners.ts), [Workers](../workers/runner.ts)
- [History](../memory/history.ts), [Context](../harness/view.ts), [Compaction](../harness/compaction.ts), [Memory](../memory/)
- [Code Mode](../harness/codemode.ts), [Sub-calls](../harness/llm-query.ts)
- [Models](../harness/models.ts), [Drivers](../harness/drivers.ts), [Activity](../server/activity.ts), [Plugins](../server/plugins.ts)
- [ConfigIR](../server/config-ir.ts), [Typed configuration](../server/define-log.ts), [Config API](../server/config-api.ts)
- [Todos](../todos/), [Usage](../usage/), [Specs](../specs/tla/)
