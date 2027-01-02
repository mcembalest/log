# Plugins

Log is a small Kernel with swappable Plugins. The Kernel (`log.ts` and `server/`) owns threads, config, auth, the HTTP server and the agent runtime. A plugin adds one optional capability, such as HTTP routes, a sidebar panel or agent tools, through one typed contract in `server/plugins.ts`. Public core never names a plugin, holds its secrets or reads its private config.

## The contract

```ts
import { defineServerPlugin } from "./server/plugins.ts";

export default defineServerPlugin({
	name: "notes",                 // the id (pluginId: trimmed, lower-cased) LOG_PLUGINS and system.plugins match
	kind: "local",                 // "standard": ships with public Log; "local": an instance's own plugin
	description: "Quick notes panel",
	version: "1.0.0",
	configSchema: {                // its own settings, in the shape of server/config.ts SCHEMA (SettingDef)
		"notes.max": { group: "system", type: "number", default: 50, min: 1, max: 500, label: "Notes kept", help: "How many notes the panel keeps." },
	},
	ui: { sidebarId: "notes", label: "Notes", hash: "#notes" },
	docThread: "notes",            // the thread (id or name) that documents and owns it
	routes: [{ method: "GET", path: "/api/notes" }], // the routes it answers (optional)
	setup: (ctx) => ({
		handle: (req, res, url, { json }) => url.pathname === "/api/notes" && (json(req, res, []), true),
		spaPaths: ["/notes"],
		ownAuth: [],
		extensions: [],
		stop: () => {},
	}),
});
```

Only `name` and `setup` are required, so older `{ name, required?, setup }` plugins keep working unchanged.

| Field | Meaning |
| --- | --- |
| `required` | A failed setup stops startup instead of being isolated. Keep it for plugins the instance cannot run without. |
| `kind`, `description`, `version` | Public metadata, also shown on the plugin's status. |
| `configSchema` | The plugin's own live settings (see below). Never a secret: a secret is named by its Keychain item, never held. |
| `ui` | Where the plugin appears: sidebar id, label and hash route. |
| `docThread` | The thread that documents the plugin and owns its changes. |
| `routes` | The routes its handler answers: `{ method?, path?, prefix? }` each, an exact `path` or a `prefix`, for one method or any (unset, `*` or `ANY`). `handle()` gives the plugin only requests one of them matches. Optional: a legacy plugin without it claims nothing and its handler is tried for every request, as before. |
| `operations` | Declared operations (pilot, see below): each binds one method to a canonical path and its aliases. `setup` returns one handler per declared id in `operations`. Optional. |

## Plugin settings

A plugin's `configSchema` settings are real config settings, not just documentation. At startup, before the config file is reconciled, `log.ts` registers every installed plugin's declarations (`declaredConfigSchemas()` in `server/plugins.ts`) with `registerPluginSchema()` in `server/config.ts`. Core config never names a plugin or its keys. Once registered, a plugin setting:

- is validated by `POST /api/config` exactly like a core setting (`set`, `replace` and rollback with `to`), against its own `type`, `min`/`max`, `options`, `match` and `problem`;
- is kept in the immutable config generations in `log.sqlite`, so going back to an older generation restores it too, and is mirrored to `config.json`, `GET /api/config/file` and `bun server/config.ts export`;
- appears in `GET /api/config`'s `settings` with its value, last change and a `plugin` field naming its owner, so the Plugins page (and the declared core `group`'s page) shows a live control for it;
- is read by the plugin with `pluginConf("notes.max", home)`, which returns the live value or the declared default.

Registration refuses what it can't keep safely, and reports it instead of throwing (`log.ts` logs each refusal):

- A path already in the core `SCHEMA`: the core setting wins and is never shadowed.
- A path that isn't dotted identifiers with at least two segments (such as `notes.max`), or that uses `__proto__`, `constructor` or `prototype`.
- A path another plugin already declared: the first plugin to declare it owns it. Registering the same plugin again replaces its own declarations.
- A declaration that doesn't fit `SettingDef`: an unknown `type` or `group`, no `label`, a number without `min ≤ max`, a choice or list without `options`, or a `default` its own declaration rejects.

The Plugins page shows a refused declaration read-only, marked "declared, not live". Settings register whether or not the plugin is turned on, so turning a plugin off never makes its saved overrides invalid. If a process starts without a plugin installed, its overrides are carried over unchanged, both in generations and in `config.json`.

`setup(ctx)` receives the Kernel's context (home, port, harness, `note`, `submitUser`, and so on) and may return:

- `handle`: an HTTP route handler. Return `true` once it has answered.
- `spaPaths`: paths that serve the web app's `index.html`.
- `ownAuth`: paths the plugin authenticates itself. For these exact paths, and only these, the plugin's `handle` runs before the Kernel's page-origin check (`frontDoor` in `server/origin.ts`), and no other plugin runs there.
- `extensions`: Pi Durable `Extension`s (tools, hooks, namespaces, prompt sections) installed in the agent runtime.
- `stop`: cleanup on shutdown.

## The registry

`createPluginRegistry()` collects plugins with `register` or `registerAll`, then `start(ctx)` runs each `setup`. It exposes:

- `manifests()`: frozen public metadata for each enabled plugin (name, required, kind, description, version, ui, docThread and setting paths). It never includes handlers, context or secrets. `/api/config` returns it as `plugins`.
- `configSchemas()`: each enabled plugin's declared settings, by plugin name, as frozen JSON copies with validators removed. `/api/config` returns it as `pluginSchemas`.
- `status()` and `failed()`: whether each plugin started, with its error and extension names. `failed()` also lists rejected registrations (below). `/api/health` reports these, and `/api/config` returns `status()` as `pluginStatuses`.
- `discovery()`: every plugin id once, with its `state`. The states are `active`, `failed`, `pending` (not started yet), `disabled`, `restart-required` (the live selection differs from the one this run started with, and the running set stays until a restart), `removed` (named by the selection but no longer registered) and `rejected`. Each entry also says whether the plugin is `running` and `selected`, and lists the setting paths config registered for it. `manifests()`, `configSchemas()` and `status()` describe exactly the plugins enabled at start; `names()` and dispatch describe exactly the running ones.

**One id, one plugin.** A plugin's id is `pluginId(name)`: the name trimmed and lower-cased, so `"Foo"`, `"foo"` and `" foo "` are one id. `register` admits only the first registration of an id. It rejects a later one at registration, before any `setup` runs, whether the first is enabled, disabled or fails. It also rejects an empty id, and a plugin that declares operations the Kernel did not admit. An id held by a Kernel-admitted operation instance is reserved for that instance, whatever the registration order. A rejected plugin is never set up and never appears in `manifests()` or `configSchemas()`. It appears only in `failed()` and `discovery()`. If it is `required`, `start` throws before any setup. `declaredConfigSchemas(list, operationPlugins)` applies the same rule, so config never registers one plugin's settings for an id while the registry runs another.

Each of the three is read separately on every `/api/config` request, so a registry that throws leaves out only its own part. The contact card's Plugins page (`web/src/components/settings/PluginsView.tsx`) lists them. An optional plugin named in `system.plugins`' options gets a switch. Each plugin opens to its declared settings: a live control for each registered setting, and a read-only declaration for any setting the config refused. The activity snapshot (`/api/activity`) lists the registered plugins too, and falls back to the bundled options only when none are registered.
- `handleOwnAuth()`: what `log.ts` calls before `frontDoor`. It runs only the plugin that declared the request's path in `ownAuth`, and returns false when none did.
- `handleOperation()`: what `log.ts` calls right after `frontDoor`, before any other route. It answers every request for a declared operation's path (see below) and returns false for any other path.
- `handle()`: what `log.ts` calls after the Kernel's own routes. It runs the started plugins in order until one answers: a plugin that declared `routes` only when one matches the request's method and path, a legacy plugin without `routes` for any request. Never for a declared operation's path.
- `operations()`, `extensions()`, `names()`, `ownsAuth()`, `isSpaPath()` and `stop()`.

`start` refuses a plugin whose claims collide with a plugin already started, and records the error on its status like a failed setup (a `required` plugin stops startup instead):

- an `ownAuth` path another plugin already owns, so each such path has exactly one owner;
- a `routes` entry that overlaps another plugin's (or another of its own): some request matches both. Methods overlap when either takes any method or both name the same one; paths when two exact paths are equal, one prefix starts with the other, or an exact path lies under a prefix. This is checked before `setup` runs.
- a route, `ownAuth` path or operation path on a Kernel route. `KERNEL_RESERVED_ROUTES` is the canonical boundary: one wildcard prefix per Kernel route family, so `/api/runs` reserves `/api/runs`, `/api/runs/start` and `/api/runs/<id>/log` alike. The families cover health, config and the contact card, auth, events and sessions, the queue, tools, todos, jobs, the sheet and runs, secrets, push, mesh, signals, providers, explorer, artifacts and rooms, files, uploads, `/media/` and `/assets/`. A test audits it against the Kernel's route sources and fails on any Kernel path outside it. Plugin-owned routes stay claimable;
- a `configSchema` key an earlier admitted plugin declared (on or off, started or not, as config decides), or an extension tool name another plugin's extensions provide;
- any ambiguity with a declared operation, described below.

## Declared operations (pilot)

A declared operation (`server/operations.ts`) is one declaration that drives both dispatch and the generated HTTP Reference. The Kernel explicitly admits the Library plugin instance to early dispatch; other plugins cannot claim that lane, even by reusing the name. The registry snapshots and freezes the declarations before any setup. It is data only: `{ id, method, path, aliases, query }`. It has no handler and no response schema. Only `library.provenance` (`library/operations.ts`) uses it so far. It serves `GET /api/library/provenance`, with the alias `/api/ref/provenance`, through one handler. Legacy routes stay as they were and are not indexed here.

- **Declaration.** `defineOperation` freezes a valid declaration and throws on anything else. The id is dotted lowercase. The method is `GET`, since the pilot admits reads only. Paths are exact `/api` paths: no placeholders, trailing slash, dot segments or encoding, and none declared twice. Query keys are plain names; secret-like names are refused.
- **Fail closed at start.** `start` refuses a plugin when any of these holds:
  - a path it declares is already declared by another operation, whether in the same plugin or an earlier one;
  - a `routes` claim, its own or another plugin's, names that exact path with any method;
  - a claimed `prefix` covers one of its paths;
  - a path is another plugin's `ownAuth`;
  - it binds no handler for a declared id, or binds one for an id it didn't declare.

  The check runs in either start order. A later plugin that claims a route, prefix or `ownAuth` over a started operation is refused instead.
- **Precedence.** Dispatch is by exact path, and `log.ts` calls `handleOperation` right after `frontDoor` and before every legacy matcher. The owner answers every method on its paths: the declared one runs the handler, and any other gets `405` with `Allow`. A handler that declines or throws gets `500`. So no legacy catchall, plugin `handle` or static fallback ever sees an operation's path. Near misses such as `/api/ref/provenance/` are not owned and fall through as before.
- **Auth.** Operations run after `frontDoor`, like every plugin route. An operation path is never an `ownAuth` path.
- **Reference.** The docs build (`scripts/docs/http-operations.ts`) emits one route index row per path, with the declared query keys. It reads the declaration twice, as the evaluated module and as the tracked source text parsed as a pure literal. The two must agree. An indexed legacy guard on the same exact path fails the build as a duplicate.
- **Off.** With the declaring plugin off, neither path is registered by it; both return 404 unless an existing legacy route handles them. Kernel routes such as `/media/*`, `/api/file` and `/api/dir` are unaffected.

## Fault isolation

A plugin that throws in `setup` is recorded as failed and skipped, and the server keeps running. Set `required: true` to make the failure stop startup. A route handler that throws gets a `500` naming the plugin, and other routes keep working. An error in `stop` is logged and the rest still stop.

## Choosing plugins

`LOG_PLUGINS` overrides the config for a single run:

- unset: the `system.plugins` setting decides
- `""`, `all` or `*`: every registered plugin
- `none`, `0` or `off`: no plugins
- `a,b`: only the plugins named (a `*` in the list means all)

`system.plugins` is a list setting. Its default, or a list containing `*` or `all`, enables every registered plugin. A narrower list enables only the plugins it names.

## Bundled standard plugins

Four plugins ship with public Log as `kind: "standard"` and register through the same contract:

- `custodian` (`server/custodian-plugin.ts`): serves `GET /api/custodian` (host vitals and recent reaper receipts) after the page-origin check, and declares four hot-apply settings on the System page: `custodian.shedLoadRatio`, `custodian.criticalLoadRatio` and `custodian.minFreeDiskGb` (read live through `liveThresholds()` in `server/custodian.ts`, which falls back to its defaults when they're unset), and `custodian.scheduledTidy`, the operator's opt-in to scheduled deletion. That last one is off by default, and while it's off the custodian only reports stale worktrees and contained folders. When it's on, the watchdog runs the audited tidy at most once a day, and only while Log is healthy and the host is nominal. The tidy keeps its dirty, live and ownership checks, and every run writes an audit receipt. Scratch is only ever reported.
- `scoped-mcp` (`server/scoped-mcp.ts`): the scoped local MCP server for external AI clients, started only when `LOG_MCP_PORT` is set.
- `usage` (`server/usage-plugin.ts`): the Usage and Cost views' routes, all after the page-origin check: `GET /api/usage` and `/api/usage/overview`, `/api/usage/routing-shadow`, `/api/usage/congestion` (503 when congestion can't be read) and `/api/usage/quota`; `GET /api/q/<name>`, a saved query run through `usage/view.ts` and its cache (the name, day and passed filters are validated first); `/api/cost/*` (the Cost explorer, `usage/costhistory.ts`); `POST /api/use` (how the view is used); and the OTLP receiver `POST /v1/logs`, `/v1/metrics` and `/v1/traces`. `log.ts` hands it typed callbacks over its own data, so the plugin is tested without booting the server. The cost gate keeps reading the same cost view in `log.ts`.
- `library` (`server/library-plugin.ts`): the Library's catalog and provenance, after the page-origin check: `GET /api/mentions` (a `routes` claim) and the declared operation `library.provenance`, `GET /api/library/provenance` with the alias `/api/ref/provenance` (`library/provenance.ts`). The handlers are built on the first request for one of them. It registers after local plugins. File transport is not part of it: `/media/*` (chat attachments), `/api/file` and `/api/dir` are the Kernel's (`library/files.ts`, served from `log.ts`), so they keep working with `library` off.

`usage` and `library` declare their `routes`, and `library` also declares its operation. Neither declares `ownAuth`.

All four follow `LOG_PLUGINS` and `system.plugins` like any other plugin, so a narrowed list turns them off. Turning `usage` off turns off the Usage and Cost views' routes; turning `library` off turns off mentions and provenance, while chat attachments and file reads keep working.

## Keeping core public

Local plugins live outside the public tree (for example `plugins/personal.ts` in a private instance) and register through the same contract. Core code, docs and tests use placeholder names. Plugin config holds names and paths, never tokens. Secrets stay in the system keychain, and a plugin reads them at setup.
