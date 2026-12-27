# Nightly Vet — Code & Explainers (2026-12-26)

Todo: vet-nightly-code
Base commit: `e8d3d6d9` (branch `job/run-20261226-233015-23899d`)

## Fixes

| Place | What was wrong | Fix | Source | Commit |
|---|---|---|---|---|
| `web/src/components/teach/check.ts` (`NOT_DRAWN`) | `visual-tokens.ts` was not named in any teach picture/part or `NOT_DRAWN` | Added to `NOT_DRAWN` (shared root visual identity compiler) | `web/src/lib/visual-tokens.ts`, PR #40 (`f422027`) | pending (this commit) |
| `web/src/components/teach/check.ts` (`NOT_DRAWN`) | `model-catalog.ts` was not named in any teach picture/part or `NOT_DRAWN` | Added to `NOT_DRAWN` (shared `MODELS`/`WORKER_MODELS` declaration table) | `harness/model-catalog.ts` | pending (this commit) |
| `web/src/components/teach/check.ts` (`NOT_DRAWN`) | `mesh-stream.ts` was not named in any teach picture/part or `NOT_DRAWN` | Added to `NOT_DRAWN` (read-only Mesh SSE stream) | `server/mesh-stream.ts`, PR #32 (`db8a1f2`) | pending (this commit) |
| `web/src/components/teach/check.ts` (`NOT_DRAWN`) | `sql-plan.ts` was not named in any teach picture/part or `NOT_DRAWN` | Added to `NOT_DRAWN` (shared SQL→AST parser) | `web/src/lib/sql-plan.ts`, PR #35 (`abfdc03`) | pending (this commit) |

## For `vet-memos` and UI thread (25243): `/vetdb/UI.md` mismatches

- **Sidebar surface count (UI.md `### Adding a view & verifying`, "Systems", line 81):** still says `7eb9661` (#21) consolidated the sidebar into **four** surfaces (Todos, Library, System, Usage). Today's PR #27 (`34d4a96`) expanded it to **five** surfaces (**Topos**, Todos, Library, System, Usage) with live interactive Sheaf view, and PR #53 (`0df92f0`) made Topology the default diagram and renamed Sheaf → Timeline.
- **Ref → Library naming (UI.md `### Diagrams` item 1; `### Adding a view & verifying`, "Readers' notes"):** still says `Ref` in places, while PR #33/#41/#42/#43 renamed user-facing Ref labels to **Library** and moved the Library home to `~/.log-server/library` (with `~/Ref` alias fallback).
- **UI tab explainer (`web/src/components/teach/ui.tsx`):** matches the current code and `ce75181`; no edits needed.

## Three clients check (UI.md §Rules 8/9) on today's `web/src/` diff (`7eb9661..HEAD`)

- `alert(` / `confirm(` / `prompt(`: **0** added.
- `type="file"` inputs: **0** added.
- Hover-only controls: **0** added (new `group-hover:` rules are SVG highlight/underline feedback; `MoreMenu` uses `opacity-70`/`opacity-80` baseline, visible on touch).
- `localStorage` preview flags: `web/src/components/UiStudio.tsx` reads/writes `"pages"` and `"latent"` — both match `lib/preview.ts`'s `/?preview=` parser (`/^(-)?([a-z0-9.]+)(?::([a-z0-9]+))?$/i`). `web/src/lib/reading.ts` uses `localStorage` as a cache, not a preview flag.

## Database & memory facts (`/vetdb/night-log.sqlite`, read-only)

- Snapshot opened with `{ readOnly: true }`.
- Live memory topics (newest version per topic, `deleted = 0`): **23** topics, all **23** with cites (**164** total cites).
- Cite existence check: **164 / 164** cited entry IDs exist in `entries`; **0** missing or malformed cites.
- Full `entries` kind aggregation (`json_extract(record, '$.kind')`) timed out after 60 s on the 2.7 GB snapshot in-container and was skipped to avoid stalling the job.

## Checks & build status

- `node web/src/components/teach/check.ts --fix` (and re-run after edit): **0 `FAIL teach:`** module-coverage issues (`names: 191 checked`, `links: 13 checked against 10 lessons and 8 folded names`, `picture: 138 modules, 0 launchd jobs`, `specs: 2 TLA+ specs, 5 names drawn`). Remaining failures in script output are container-only absent paths/services (`~/Ref`, `~/Artifacts`, `log.sqlite`, `rex`, `localhost:4747`, and `elkjs` inside missing `web/node_modules`).
- `node --experimental-strip-types night/vet-check.ts`: **skipped** — `night/vet-check.ts` does not exist in this repo.
- `web/` build (`npm run build`): **skipped** — `web/node_modules` is not present in the container.

## Cost

Unmeasured in-container (no Rex/telemetry access inside the sandbox).
