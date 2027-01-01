# Private Instances & Isolated Releases

This repository (`mcembalest/log`) is the single shared codebase for Log. Personal configuration, plugins, and credentials stay completely outside the repository.

## Prebuilt setup

For a fresh checkout of a published [immutable web release](https://github.com/mcembalest/log/releases), use the checkout command in its release notes, then:

```sh
bun scripts/host.ts setup --prebuilt
```

Setup installs the locked dependencies and verifies the release's exact Git commit, Bun version, lockfiles, asset digest and both UI trees. If verification fails or no matching release exists, it builds locally. Existing hosts and customized checkouts continue to use the normal setup and release commands.

## State and instance directories

- **State folder (`LOG_HOME`):** defaults to `~/.log-server` (avoiding generic `~/.log` collisions on shared or fresh machines). Holds `log.sqlite`, `config.json` (or an authored `log.config.ts`, see below), `jobs/`, `media/`, `worktrees/`, `deps/`, and immutable `releases/`. Existing installations can point `LOG_HOME` at any directory explicitly.
- **Private instance folder (`LOG_INSTANCE`):** defaults to `$LOG_HOME/instance` (`~/.log-server/instance` on fresh installs). Optional — Log boots cleanly without one.

```text
~/.log-server/
  log.sqlite
  config.json
  releases/<releaseId>/     # immutable core + web/dist + snapshotted instance/
  live -> releases/<id>
  live-prev -> releases/<prev>
  instance/                 # optional private git repo (never committed to Log)
    profile.json            # service prefix, Keychain item names, short prompt prefs
    ui.json                 # { "focusRooms": [...] } served at runtime (never baked into web/dist)
    schemes.json            # optional private color schemes, { "schemes": [...], "defaultPreset"? }
    mesh.json               # optional Mesh display topology, { "accounts": [...], "devices": [...] }
    plugins/
      personal.ts           # exports createInstance(core) -> { personalPlugins, ... }
      backup.ts             # optional daily backup runner (invoked with LOG_CORE_DIR)
    ops/
      night/briefs/*.md     # optional nightly routine brief templates
```

## Declarative config: `ConfigIR`, `log.config.ts` and live patches

Every declarative source compiles through one pipeline, `compileConfigIR()` in `server/config-ir.ts`, into a versioned envelope:

```json
{ "version": 1, "sourceKind": "ts", "values": { "threads.model": "NeonApi" }, "plugins": [], "constraints": [] }
```

Values may be nested by group (`{ "visual": { "preset": "studio" } }`) or flat dot paths. Each key and value is checked against `SCHEMA`, defaults drop out, plugin defaults sit under the config's own values, and built-in invariants (distinct ports, `local.maxTokens` within `local.context`, disjoint work and personal routing) run with any named `constraints` on the effective config. A JSON constraint is `{ "name", "when"?, "assert": [{ "path", "op", "value" }] }`, where `value` may be `{ "ref": "other.path" }`.

The config file is `$LOG_CONFIG`, else `<home>/log.config.ts` when it exists, else `<home>/config.json`. `log.config.ts` is plain TypeScript with no dependencies, typed from `SCHEMA` by `server/define-log.ts`:

```ts
import { defineLog } from "./live/server/define-log.ts";

export default defineLog({
	visual: { preset: "studio", scale: 0.9 },
	threads: { model: "NeonApi", compactAt: 300_000 },
	constraints: [{ name: "few-gates", check: (c) => c["limits.gates"] <= 10 }],
});
```

On a deployed host, `"./live/server/define-log.ts"` follows the current release; bake writes it by default when that file exists. From a checkout, import `server/define-log.ts` by its absolute path. Never import from `releases/<id>/`, which is pruned.

The file may also export `config`, or a zero-argument factory. It is imported fresh whenever its bytes change. `composeConfigs(base, plugin, local)` layers configs deterministically, and `definePlugin()` declares a reusable layer.

**Two layers.** Effective state is the authored source plus the live generations in `log.sqlite`. With `log.config.ts` (or a JSON `ConfigIR` envelope) active, edits from the app or `POST /api/config` record generations as usual and never rewrite the file. Reconciling the file at startup, or with `POST /api/config/reconcile` or `POST /api/config/file`, applies only the keys its author changed since it was last adopted, so live edits to other keys survive restarts. `{ "reset": true }` replaces the live config with the file. `GET /api/config` (`ir`) and `GET /api/config/file` (`$ir`) show the source kind, IR version, path, constraint results against the live config, `authoredOverrides`, and `driftedFromAuthored` with the drift itself. `POST /api/config/bake` folds live edits back into clean `log.config.ts` source, grouped by schema group with defaults omitted. `{ "dryRun": true }` previews it. Bake writes atomically, refuses when the result would break its own constraints, and keeps declarative constraints. If the source cannot load, is invalid, or includes TypeScript `check` functions that would be lost, the preview returns `ok: false` and a write returns HTTP 409 without changing the file. Review `dropped` for named checks and fold edits into that source manually. A plain flat `config.json` keeps its old behavior: it is mirrored on every edit and reconciled whole.

**CUE and Nix.** Any tool that prints the same JSON goes through the same compiler. Point `LOG_CONFIG` at the output, or write it to `config.json`:

```sh
cue export log.cue --out json > ~/.log-server/config.json
nix eval --json .#logConfig > ~/.log-server/config.json
```

### Instance settings in `log.config.ts`

The non-secret side-files `profile.json`, `ui.json`, `schemes.json` and `mesh.json` can instead be declared in the config source under `instance`:

```ts
export default defineLog({
	threads: { model: "NeonApi" },
	instance: {
		profile: { workDomain: "example.org", preamble: "You are the user's Log." },
		ui: { focusRooms: ["12"] },
		schemes: { schemes: [{ id: "night-desk", base: "studio", label: "Night desk" }], defaultPreset: "night-desk" },
		mesh: { accounts: [{ id: "laptop-app", label: "Laptop", kind: "mcp" }], devices: [] },
	},
});
```

Each section uses the same rules as its file: `profile` takes only the allowlisted installation fields as non-empty strings, `ui.focusRooms` is a list of strings, `schemes` is a list or `{ schemes?, defaultPreset? }` sanitized like `schemes.json`, and `mesh` keeps display metadata only. Declared in the config source, every section is strict: unknown sections or fields, wrong shapes, and in `mesh` any account or device that is not an object, lacks `id` or `label`, has an unknown `kind` or field, repeats an `id`, or has a link without a `to` or with a `kind` other than `device`, `pwa` or `direct` make the config invalid. The legacy `mesh.json` stays tolerant so existing files keep working: it drops malformed entries instead. The section never enters `values` or the live generations. Bake copies it through unchanged, and a JSON `ConfigIR` envelope from CUE or Nix may carry the same `instance` object.

Precedence is per field: the adopted `log.config.ts` section first, then the side-file, then the built-in default. A field left out falls back to its file. `null` means "not declared here": `instance: null`, a section set to `null` (`ui: null`) or a field set to `null` (`legacyName: null`, `accounts: null`) falls back to its side-file and then the default, and when config layers are composed it also clears what a lower layer declared. A declared empty list, such as `devices: []` above or `focusRooms: []`, shows none even when the side-file has entries.

Reading, compiling, showing (`GET /api/config`, `GET /api/config/file`) or dry-running a bake of the config source never changes what runs. The section is adopted as one immutable snapshot only when a reconcile succeeds: at startup, on `POST /api/config/file` or `POST /api/config/reconcile`, or by a written bake. If the file is invalid, it reports its errors and the adopted snapshot stays exactly as it was. The adopted snapshot is stored in `log.sqlite` (`log_state` store `config-instance`) as two snapshots: `active`, what runs now, and `desired`, what was last adopted. Every fresh process, including the server, CLIs, `scripts/deploy.ts`, the watchdog and workers, reads `active` synchronously on boot without evaluating `log.config.ts`. A home with no adopted snapshot uses the side-files and defaults.

`ui`, `schemes` and `mesh` apply live. `profile` needs a restart because it names the launch identity and the Keychain items that pay for and sign in to models. A live reconcile that changes `profile` records the new value only in `desired`. The running server, and every worker or CLI started after it, keep the `active` profile and report it as pending. The next startup reconcile promotes the desired profile into `active`, so the restarted server and every later process switch at the same time. This also happens when the file is invalid at that restart, because the desired profile compiled cleanly when it was adopted. Worker readiness and key selection in `workers/runner.ts` use `apKeyItem(home)`, `personalKeyItem(home)`, `apGeminiKeyItem(home)` and `personalGeminiKeyItem(home)`. Code reads payer and credential names when it uses them, through `currentInstallation()` and the `installation` view in `server/installation.ts`, and `googleKeyItem()` and the other item helpers in `harness/models.ts`. It does not copy them into constants at import.

`GET /api/config` (`ir.instance`) describes the running snapshot. For each section it shows whether the value comes from `log.config`, the side-file, both, or the default, with field names only. It also reports `applies` (`live` or `restart`), `pendingRestart` when an adopted `profile` change is waiting for a restart, and `pendingFile` when the config file has a valid edit that is not adopted yet. `mcp-grants.json` stays a separate file because it holds token hashes, and no secret or token may appear in a config source.

## External plugin seam (`createInstance`)

When `<instance>/plugins/personal.ts` (or `<instance>/index.ts`) exports `createInstance(core)`, `server/optional.ts` passes the running release's own core modules (`places`, `integrations`, `state`, `secrets`, `safegit`, `night`, `reading`, `feedback`) into it. External plugins need no relative paths back into the core repo, avoid split-singleton imports across releases, and remain fault-isolated through `server/plugins.ts`.

### Plugin selection

`LOG_PLUGINS` overrides `system.plugins` at startup. Use a comma-separated list of names, `all` for every registered plugin or `off` to disable them. An empty environment value selects all. Without the override, selecting the full settings list also admits additional registered names. A narrower list filters by name. The `scoped-mcp` listener also requires `LOG_MCP_PORT`.

Only load trusted code. Setup receives the host context, including its token. A required plugin that fails setup stops startup. Other setup failures appear in plugin status. For requests, the first handler that returns true takes responsibility for the response.

## Releases and rollback

`bun scripts/deploy.ts` builds each release into an isolated `<LOG_HOME>/releases/<releaseId>` directory:

1. Archives the committed Log revision and snapshots `$LOG_INSTANCE` into `<release>/instance/` (recording both `sha` and `instanceSha` in `release.json`).
2. Reuses content-addressed dependency caches under `<LOG_HOME>/deps/<hash>` and builds isolated `web/dist` + `web/dist-runtime` assets.
3. Validates database schema compatibility and active settings generation.
4. Boots an isolated canary on ephemeral ports and verifies `/api/health` (`sha`, `instanceSha`, assets, observational `/api/config/file`, and any affected-behavior check).
5. Gives active conversation turns a grace period without waiting for worker jobs, swaps `<LOG_HOME>/live` atomically, restarts the service, and rolls back automatically if verification fails.

If Log itself is down, `sh scripts/recover.sh` restores `<LOG_HOME>/live-prev` (core + web + snapshotted instance together) using only POSIX shell and `curl`.

### Reverting to a release that predates ConfigIR

Older releases treat `config.json` as a complete replacement at startup. When both `log.config.ts` and the old JSON file remain in the default home, that replacement can silently undo live edits. The current deploy and recovery scripts refuse this switch, including automatic fallback and recovery with `--force`. They also refuse a legacy target when `LOG_CONFIG` selects a script.

Prefer a release with ConfigIR support. For a required downgrade using the default paths, stop the host, back up the full home including SQLite and both sources, verify the current generation, and set aside the legacy JSON outside its original path. With that file absent the previous release initializes it from the active generation. Use the updated recovery script. Running an old script or starting an old checkout directly bypasses this check.

### Offline recovery drill

Run `node --test scripts/recovery.test.ts` with Node 24+ and the installed root dependencies. The drill uses disposable homes, an empty model registry and a fixed synthetic fixture. It accepts no backup or destination paths. It snapshots SQLite with committed WAL data, removes the fixture home, then checks database integrity, the original Pi submission receipt, retry and conflict behavior, attachment bytes, and agreement between a job file and its run. Missing or changed members and an existing destination must fail. The Node test inventory includes this drill.

This tests state recovery independently of release rollback. The fixture pauses side-file writes during capture and keeps expected hashes in memory. It does not exercise a private backup plugin, remote retention, decryption or production recovery times. Before claiming recoverability, the installation owner must also rehearse a real recovery point in isolation with trusted manifest verification, matching core and instance revisions, and all outbound work disabled. Record backup age and time to verified service, including any unreconciled jobs or callbacks.
