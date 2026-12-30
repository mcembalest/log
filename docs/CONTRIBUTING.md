# Where a change belongs

| Change | Home |
| --- | --- |
| Thread routing, context selection, memory, work scheduling, UI | Log, in this repository |
| A provider, model API, schema or sandbox issue independent of Log | The corresponding package in [Pi](https://github.com/earendil-works/pi/tree/main/packages) |
| Persistence, replay or harness behavior reproducible without Log | [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable), part of Pi |
| A workflow seen in [Pi Roam](https://pi.dev/roam) | Roam is a sibling application. Describe the behavior and test it against Log’s own needs. |
| Terminal sessions and process control | [Rex](https://www.superlogical.com/updates/rex-available-to-everyone) owns the terminal. Log owns job identity, admission, cancellation and result delivery. |

## Contribute

Shared changes start here. A private installation can pin a tested commit and add its own integrations downstream. Never merge a private branch into this repository.

Open a focused pull request with a reproduction and the smallest applicable test. Use synthetic conversations and a temporary Log home. Keep local accounts, credentials, transcripts and machine configuration outside the repository.

Run `bash scripts/check-public.sh` in a clean checkout with Bun and Node 24 or newer. It checks frozen installs, the server type baseline, generated docs, harness behavior, worker processes and the web build. Worker tests use isolated processes. Changes to the Rex adapter also need a smoke test with Rex installed.

Once a change is committed, `bash scripts/check-public.sh auto` runs only what its diff from `origin/main` needs and prints a landing receipt. [change-scope.ts](../scripts/change-scope.ts) decides, here and in CI:

| Scope | Diff | Checks |
| --- | --- | --- |
| `docs-prose` | README.md, markdown in `docs/`, and the generated files there | Docs, test inventory, docs tests |
| `docs-data` | The same plus edits to [capabilities-data.ts](../scripts/docs/capabilities-data.ts) or [publication-data.ts](../scripts/docs/publication-data.ts), which must stay data only: string literals, arrays, objects, `+` and vocabulary names | Those, a type check of the data inside the docs check, and the change-scope policy tests |
| `docs-diagram-asset` | `docs-prose` plus `thread-map.template.svg` or `thread-map.svg` | Those and the web build |
| `full` | Anything else, including the docs generator and checkers (`capabilities.ts`, `llms.ts`), docs data with the headline diagram, renames, deletions and any diff it can’t read | Everything |

## Change a dependency

Update the directly imported Pi packages together and commit the lockfile. Log carries one Pi Durable patch for per-script model concurrency. Keep the behavior covered by `harness/codemode.test.ts`. On each upgrade try the unpatched release first. Retire the patch when the same concurrency and budget tests pass. Send reusable fixes upstream with a standalone reproduction.

## Edit the docs

The module reference uses the stable compiler and React declarations pinned in `web/bun.lock`. Install them once with `(cd web && bun install --frozen-lockfile --ignore-scripts)` before using the docs commands. The public checks prepare this dependency on a clean checkout. Stage new production modules with Git before generating the reference. Edits to existing tracked sources are picked up directly.

For immediate review, run `bun run docs:build --preview` in your worktree. Open the returned `file:` URL or attach its `index.html` privately. Each run validates the current sources and saves a separate snapshot in a temporary directory. The JSON receipt includes start and ready times and the page’s SHA-256. Tracked files stay untouched.

For live editing, run `bun run docs:dev` and open [the preview](http://127.0.0.1:4173/#codemode). To use another port, set `DOCS_PORT`. Saving a source rebuilds the page and keeps your place. If a build fails, the preview shows the error over the last working page. Fix the source and save again.

| To change | Edit |
| --- | --- |
| Intro, setup commands and opening prose | [README.md](../README.md) |
| Guide prose and runtime table | [docs/Log.md](Log.md). Arrange author prose as ordinary paragraphs under its existing heading (no `> ` blockquote chrome). |
| Code Mode circuits and the docs’ figures | [pilot.ts](../scripts/docs/pilot.ts) (synthetic scripts, drawn by the app’s parser; the teach graphs come from [graphs.ts](../web/src/components/teach/graphs.ts)) |
| The introduction’s compact thread overview and the Code Mode guide’s detail | [codemode-map.ts](../scripts/docs/codemode-map.ts) (its scripts, versions and wires; the small diagram in its corner is the headline itself) |
| Page order, headings, captions and links | [build-docs.ts](../scripts/build-docs.ts) |
| Chapter order, figures, guide sections, links and [llms.txt](llms.txt) resources | [publication-data.ts](../scripts/docs/publication-data.ts) (an explicit allowlist of public markdown; its rules are in [llms.ts](../scripts/docs/llms.ts)) |
| The system map's capability rows | [capabilities-data.ts](../scripts/docs/capabilities-data.ts) (each row's sources and grounding tokens; [capabilities.ts](../scripts/docs/capabilities.ts) checks and renders them) |
| Search, navigation and styling | [client.js](../scripts/docs/client.js) and [style.css](../scripts/docs/style.css) |
| Colors and fonts, for the page and its pictures | [LOG_PUBLIC_SCHEME](../web/src/lib/visual-tokens.ts) via [theme.ts](../scripts/docs/theme.ts). |
| Code colors and icons | [highlight.ts](../scripts/docs/highlight.ts) (the colors are read from index.css) and [icons.ts](../scripts/docs/icons.ts) (Lucide) |
| The headline diagram | [thread-map.template.svg](../web/src/components/teach/thread-map.template.svg), which the build compiles to `thread-map.svg` |
| Settings, models and modules | [Config schema](../server/config.ts), [model catalog](../harness/model-catalog.ts), or the module’s declarations and JSDoc. [The compiler pass](../scripts/docs/module-reference.ts) builds the reference without executing the modules |

For a one-off build, run `bun run docs:build`. Commit the source edits and the generated files it reports (`docs/index.html`, `docs/codemode-map.svg`, `docs/thread-overview.svg`, `docs/llms.txt` and `thread-map.svg`) together. Run `bun run docs:check` with Bun and Node 24+ to check the generated files, quotes, anchors, figures and scripts without starting Log or installing packages.

## Personal installations

Keep this repository unmodified. Put personal configuration, plugins, and operational scripts in an external private instance folder (`LOG_INSTANCE`, default `$LOG_HOME/instance` = `~/.log-server/instance`; see [`docs/instances.md`](instances.md)):

- `profile.json`: service and Keychain **names**, account identifiers, and short prompt preferences (`server/installation.ts`). Keep actual credentials in the system credential store.
- `ui.json`: optional `{ "focusRooms": [...] }` served at runtime by `/api/config`, `/api/activity`, and `/api/explorer/threads` so `web/dist` stays generic.
- `plugins/personal.ts`: optional `createInstance(core)` entry registering personal plugins without editing the shared codebase.
- `bun scripts/deploy.ts` snapshots Log and `$LOG_INSTANCE` together into immutable `<LOG_HOME>/releases/<id>` directories so rollbacks (`deploy.ts rollback` / `sh scripts/recover.sh`) restore both atomically.

For long work, submit a shell job with a stable `--key` per attempt. Chain reusable steps with `--after`. Direct video encodes and Blender renders share a CPU slot automatically. Mark opaque compute scripts with `--heavy` and use `--light` for a cheap exception. Heavy jobs receive a suggested thread count in `LOG_JOB_THREADS`. Tools with independent thread controls need that value passed explicitly. Inspect the host estimate at `/api/health` under `capacity`.

The public check script also uses Python 3 to start an empty installation on temporary loopback ports and verify chat, rooms and bounded media reads. Test macOS integration changes on a Mac before release.
