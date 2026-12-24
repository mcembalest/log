# Where a change belongs

Log owns the experience of working across threads. Main carries intent, rooms and artifacts keep context, and Workers execute jobs and bring evidence back.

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

## Change a dependency

Update the directly imported Pi packages together and commit the lockfile. Log carries one Pi Durable patch for per-script model concurrency. Keep the behavior covered by `harness/codemode.test.ts`. On each upgrade try the unpatched release first. Retire the patch when the same concurrency and budget tests pass. Send reusable fixes upstream with a standalone reproduction.

Edit the source behind the reference pages and regenerate them with `bun scripts/build-docs.ts`. The generated site should match the code under review.

## Personal installations

Shared files stay identical to a pinned public revision. Keep instance adapters in separate files. A private installation may add `installation/profile.json` for service and Keychain **names**, account identifiers and short prompt preferences. See `server/installation.ts` for the accepted fields. Keep actual credentials in the system credential store. Only the optional list of focus room names in `installation/ui.json` enters the client bundle.

For long work, submit a shell job with a stable `--key` per attempt. Chain reusable steps with `--after`. Direct video encodes and Blender renders share a CPU slot automatically. Mark opaque compute scripts with `--heavy` and use `--light` for a cheap exception. Heavy jobs receive a suggested thread count in `LOG_JOB_THREADS`. Tools with independent thread controls need that value passed explicitly. Inspect the host estimate at `/api/health` under `capacity`.

The public check script also uses Python 3 to start an empty installation on temporary loopback ports and verify chat, rooms and bounded media reads. Test macOS integration changes on a Mac before release.
