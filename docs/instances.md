# Private Instances & Isolated Releases

This repository (`mcembalest/log`) is the single shared codebase for Log. Personal configuration, plugins, and credentials stay completely outside the repository.

## State and instance directories

- **State folder (`LOG_HOME`):** defaults to `~/.log-server` (avoiding generic `~/.log` collisions on shared or fresh machines). Holds `log.sqlite`, `config.json`, `jobs/`, `media/`, `worktrees/`, `deps/`, and immutable `releases/`. Existing installations can point `LOG_HOME` at any directory explicitly.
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
    plugins/
      personal.ts           # exports createInstance(core) -> { personalPlugins, ... }
      backup.ts             # optional daily backup runner (invoked with LOG_CORE_DIR)
    ops/
      night/briefs/*.md     # optional nightly routine brief templates
```

## External plugin seam (`createInstance`)

When `<instance>/plugins/personal.ts` (or `<instance>/index.ts`) exports `createInstance(core)`, `server/optional.ts` passes the running release's own core modules (`places`, `integrations`, `state`, `secrets`, `safegit`, `night`, `reading`, `feedback`) into it. External plugins need no relative paths back into the core repo, avoid split-singleton imports across releases, and remain fault-isolated through `server/plugins.ts`.

## Releases and rollback

`bun scripts/deploy.ts` builds each release into an isolated `<LOG_HOME>/releases/<releaseId>` directory:

1. Archives the committed Log revision and snapshots `$LOG_INSTANCE` into `<release>/instance/` (recording both `sha` and `instanceSha` in `release.json`).
2. Reuses content-addressed dependency caches under `<LOG_HOME>/deps/<hash>` and builds isolated `web/dist` + `web/dist-runtime` assets.
3. Validates database schema compatibility and active settings generation.
4. Boots an isolated canary on ephemeral ports and verifies `/api/health` (`sha`, `instanceSha`, assets, observational `/api/config/file`, and any affected-behavior check).
5. Drains active conversations and worker jobs, swaps `<LOG_HOME>/live` atomically, restarts the service, and rolls back automatically if verification fails.

If Log itself is down, `sh scripts/recover.sh` restores `<LOG_HOME>/live-prev` (core + web + snapshotted instance together) using only POSIX shell and `curl`.

### Offline recovery drill

Run `node --test scripts/recovery.test.ts` with Node 24+ and the installed root dependencies. The drill uses disposable homes, an empty model registry and a fixed synthetic fixture. It accepts no backup or destination paths. It snapshots SQLite with committed WAL data, removes the fixture home, then checks database integrity, the original Pi submission receipt, retry and conflict behavior, attachment bytes, and agreement between a job file and its run. Missing or changed members and an existing destination must fail. The Node test inventory includes this drill.

This tests state recovery independently of release rollback. The fixture pauses side-file writes during capture and keeps expected hashes in memory. It does not exercise a private backup plugin, remote retention, decryption or production recovery times. Before claiming recoverability, the installation owner must also rehearse a real recovery point in isolation with trusted manifest verification, matching core and instance revisions, and all outbound work disabled. Record backup age and time to verified service, including any unreconciled jobs or callbacks.
