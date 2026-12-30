# Plugins

Log is a small Kernel with swappable Plugins. The Kernel (`log.ts` and `server/`) owns threads, config, auth, the HTTP server and the agent runtime. A plugin adds one optional capability, such as HTTP routes, a sidebar panel or agent tools, through one typed contract in `server/plugins.ts`. Public core never names a plugin, holds its secrets or reads its private config.

## The contract

```ts
import { defineServerPlugin } from "./server/plugins.ts";

export default defineServerPlugin({
	name: "notes",                 // the id LOG_PLUGINS and system.plugins match, case-insensitively
	kind: "local",                 // "standard": ships with public Log; "local": an instance's own plugin
	description: "Quick notes panel",
	version: "1.0.0",
	configSchema: {                // its own settings, in the shape of server/config.ts SCHEMA (SettingDef)
		"notes.max": { group: "system", type: "number", default: 50, min: 1, max: 500, label: "Notes kept", help: "How many notes the panel keeps." },
	},
	ui: { sidebarId: "notes", label: "Notes", hash: "#notes" },
	docThread: "notes",            // the thread (id or name) that documents and owns it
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
| `configSchema` | Declared settings. Never a secret: a secret is named by its Keychain item, never held. |
| `ui` | Where the plugin appears: sidebar id, label and hash route. |
| `docThread` | The thread that documents the plugin and owns its changes. |

`setup(ctx)` receives the Kernel's context (home, port, harness, `note`, `submitUser`, and so on) and may return:

- `handle`: an HTTP route handler. Return `true` once it has answered.
- `spaPaths`: paths that serve the web app's `index.html`.
- `ownAuth`: paths the plugin authenticates itself, checked before the Kernel's auth.
- `extensions`: Pi Durable `Extension`s (tools, hooks, namespaces, prompt sections) installed in the agent runtime.
- `stop`: cleanup on shutdown.

## The registry

`createPluginRegistry()` collects plugins with `register` or `registerAll`, then `start(ctx)` runs each `setup`. It exposes:

- `manifests()`: frozen public metadata for each enabled plugin (name, required, kind, description, version, ui, docThread and setting paths). It never includes handlers, context or secrets. `/api/config` returns it as `plugins`.
- `configSchemas()`: each enabled plugin's declared settings, by plugin name, as frozen JSON copies with validators removed. `/api/config` returns it as `pluginSchemas`.
- `status()` and `failed()`: whether each plugin started, with its error and extension names. `/api/health` reports these, and `/api/config` returns `status()` as `pluginStatuses`.

Each of the three is read separately on every `/api/config` request, so a registry that throws leaves out only its own part. The contact card's Plugins page (`web/src/components/settings/PluginsView.tsx`) lists them. An optional plugin named in `system.plugins`' options gets a switch. Each plugin opens to its declared settings: a live control when the core schema has the path, otherwise the declaration shown read-only. The activity snapshot (`/api/activity`) lists the registered plugins too, and falls back to the bundled options only when none are registered.
- `extensions()`, `names()`, `handle()`, `ownsAuth()`, `isSpaPath()` and `stop()`.

## Fault isolation

A plugin that throws in `setup` is recorded as failed and skipped, and the server keeps running. Set `required: true` to make the failure stop startup. A route handler that throws gets a `500` naming the plugin, and other routes keep working. An error in `stop` is logged and the rest still stop.

## Choosing plugins

`LOG_PLUGINS` overrides the config for a single run:

- unset: the `system.plugins` setting decides
- `""`, `all` or `*`: every registered plugin
- `none`, `0` or `off`: no plugins
- `a,b`: only the plugins named (a `*` in the list means all)

`system.plugins` is a list setting. Its default, or a list containing `*` or `all`, enables every registered plugin. A narrower list enables only the plugins it names.

## Keeping core public

Local plugins live outside the public tree (for example `plugins/personal.ts` in a private instance) and register through the same contract. Core code, docs and tests use placeholder names. Plugin config holds names and paths, never tokens. Secrets stay in the system keychain, and a plugin reads them at setup.
