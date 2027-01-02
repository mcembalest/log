# Scoped local MCP

Log can serve MCP on loopback, separately from the web interface and embedded files. Use a local client for the first test. A device on a tailnet can reach private services that a vendor cloud cannot.

The listener is off by default. In an isolated Log home, set `LOG_MCP_PORT` to an unused port from 1024 through 65535. If `LOG_PLUGINS` lists plugins by name, include `scoped-mcp`. Restart Log. For example, port 4749 serves `POST http://127.0.0.1:4749/mcp`. An unauthorized request gets HTTP 401. Keep the listener local. Never proxy the web or ACP port.

Create `mcp-grants.json` in the Log home with mode `0600`. Start with one synthetic thread. Replace the example ID and placeholder digest before connecting.

```json
[
  { "app": "reader", "tier": "scoped", "threads": [2], "sha256": "<lowercase SHA-256 of encoded token>" }
]
```

Generate a separate random 32-byte token per app. Encode it as hex and hash that encoded string for the grant. Give the client only its own encoded token as a Bearer credential. Keep credentials out of chat, logs and source control. An app ID uses 1–64 lowercase letters, digits, hyphens or underscores. Keep it unique and stable. Replace the digest to rotate a credential or remove the grant to revoke access. Log checks authorization on each call and rechecks reads before returning.

Call `thread_tree` first and verify the granted IDs. Check that a different thread is denied. Use `thread_activity` for counts, `history_search` and `entry_read` for messages, and `artifact_versions` and `artifact_read` for versioned files. Stored roles describe provenance. Third-person entries include thread mail and attributed MCP follow-ups. They do not authenticate a human author.

## Grants and permissions

- **Scoped** is the default. `threads` accepts up to 200 explicit IDs or `"*"` for every live thread, including future ones. Explicit grants do not include descendants. Treat message text as sensitive. Archived reads require `archived` on both grant and request.
- **Observability** comes with wildcard thread access or `observe: true`. Scoped clients see granted threads. They need separate `usage`, `send` and `attach` permissions for those operations. Setting `control: true` does not confer owner privileges.
- **Owner** access uses `tier: "principal-admin"` on the private listener. It includes all threads, archives, spending, configuration, memory, Library, direct workers and controls. This tier can send messages and launch paid work even when scoped follow-ups are off. Never use it for a read-only integration. The OAuth gateway excludes owner controls.

## Read current thread state

Call `thread_tree` with `{"projection":"state"}` for the current granted tree. This requires thread observability. To focus the read, add `threads` with up to 200 live IDs. One ungranted or unlisted ID fails the request. Archived conversations remain available through the ordinary listing.

Each sample covers up to 200 threads in ascending ID order and 64 KiB of structured JSON. Pass a smaller `limit` if needed. Repeat the same call with `after` set to `sample.nextAfter` until absent. Pages are fresh reads. The sources can change between `sample.fromMs` and `sample.toMs` or between pages. Times are Unix milliseconds.

- `active` means a Pi run is present. Its `taskId` can change between generations. `queued` counts waiting inputs, including during active work. Without a run the state is `queued` or `idle`. Check `unknown` and `unavailable` before assuming a thread is free.
- `latest` identifies the newest owned entry by ID and commit sequence, including internal progress. Source time is optional. A watermark can advance without a visible reply. Keep Events cursors separate.
- `runs` reports up to two worker mirror rows, open work first. Their update times and supersession flags cannot establish process liveness. Check `moreRuns` per thread and `sample.runsTruncated` if the 4,096 newest matching rows by insertion could omit older work. Use `job_status` for more detail.
- The first unfiltered principal-admin state page includes `directJobs` for MCP agents submitted without a thread. It shows up to eight jobs, open work first, with the mirror status and admission, update and closure times where known. Use `job_receipt` by ID for details. A null summary means unavailable. Check `truncated` for overflow or an incomplete scan of recent unthreaded runs.
- Principal-admin clients can add `"todos":true` to include persisted Web obligations by owner, with child folding, separate someday counts and up to two priority IDs. This uses the shared Todo document without live worker enrichment. A null `sample.todosRevision` means the document or projection was unavailable, including lists over 5,000 items. No Todo text, worker commands or spending is included.

## Control a thread

An owner app can call `thread_state` with a thread ID to inspect its active task, failed task and pending inputs without starting a turn. Read further queue pages with `offset` and the same `revision`.

Use `thread_control` with that revision, an exact task or submission ID, and a unique `nonce`. `stop` marks the named active task for abort; `retry` admits a continuation of a retryable failure only when its queue is empty. `cancel` removes an input still queued; `mode` chooses `steer` or `followUp` without replacing the submission. Explicit `followUp` holds the input against automatic promotion. A stale revision or target fails rather than affecting a successor. Replay the identical request with the same nonce after a lost response.

## Rename and move files and folders

An owner app can call `file_state` with a file or folder ID to read its kind, title, parent folder, version (files only) and `revision`. Main is the outermost folder and is not renamed or moved.

Use `file_update` with that revision, a unique `nonce` and one change: `rename` with a new `title`, or `move` with a new `parent` (Main or a folder, never the folder itself or one inside it). These are the same operations as Rename and Move in the Web view. The file or folder keeps its ID, thread, history and versions, and a file keeps its path on disk. A moved folder takes its contents with it. Nothing is deleted or archived, and no turn starts. The receipt includes the consumed `revision` and the resulting `nextRevision`; a no-op leaves them equal. A stale revision fails, as does a nonce reused with different arguments. Replay the identical request with the same nonce after a lost response. Scoped clients never see these tools.

## Organigram app

Set `LOG_MCP_APPS=1` to give an owner app a read-only Organigram as an MCP App. The `organigram_view` tool names `ui://log/organigram` in `_meta.ui.resourceUri`, and that resource is one self-contained `text/html;profile=mcp-app` document. Its CSP allows no connections, remote resources, frames or device permissions. The result uses the Web Organigram’s layout for the granted internal threads: Main chat, organs, folders and their structural links, with entry counts and a `revision`. It has no message text, devices, accounts, grants or mesh events. A host that renders apps shows it with pan, zoom, keyboard and tap selection. Refresh runs only when the person asks: the app calls `organigram_view` through the host with `since` and gets `unchanged: true` when nothing moved. It never messages the model or polls. The default result is scene-only for clients advertising MCP Apps. Otherwise it includes text and static SVG or PNG fallbacks when they fit a conservative 120 KB budget for duplicate representations. The interactive refresh uses `format: "scene"` to skip static rendering. For a separate static export, request `format: "svg"` or `format: "png"` without `since` (PNG needs `sharp`; otherwise SVG is returned). Large exports may exceed a client’s own result limit. Every resource read and call rechecks the grant, so a removed or downgraded grant fails the next refresh and clears the view. Scoped clients never see the tool or the resource.

## Usage by thread

Main, folder threads and file threads are direct targets. Use `thread_tree` to look up their IDs. Reading the conversation named Usage is separate from querying usage metrics.

To enable `usage_summary`, add a per-app `usage` array of IDs drawn from `threads`. It defaults to empty. Only the intersection of both grants and the current tree contributes, including to page limits and totals. Use `{}` for all eligible threads or `{"thread":2}` for one. Archived threads require both archive opt-ins. This read grants no right to send.

Each page covers up to 500 owned Pi entries, newest ID first. A fork does not count its parent's entries again. Set `window` to `{ "fromMs": 0, "toMs": 1000 }` for the first second of the Unix epoch. The lower bound is inclusive. Undated entries count only without a window. Keep the same filters and pass back `before` until absent, even after an empty page. Sum page totals over a stable grant. A single page describes only the entries it scanned.

Each row in `threads` includes timestamped user inputs (`said`), assistant rows (`turns`) and latest assistant timestamp (`lastAt`). The `edges` list counts mail between pairs of selected threads. No message bodies, job names, memory contents or credentials are returned.

Compare user and MCP message counts separately. Attribution follows stored roles and sender labels. Assistant calls include tool steps. Token totals cover complete input, output and cache reports. Compare `tokenReports` and `costReports` against `assistantCalls` for gaps. `recordedUsd` sums reported Pi costs and stays null when none are available. It excludes external worker ledgers and establishes neither payer nor invoiced spend.

## Optional follow-ups

For a read-only client use a scoped grant with an empty `send` list. Scoped follow-ups require `LOG_MCP_FOLLOW_UP=1` and a currently listed target in both `threads` and `send`. Owner clients can also request `steer`. Sending may start a paid turn.

`message_submit` takes thread, nonce (1–64 letters, digits, hyphens or underscores), kind (send, request or reply), text and, only for replies, replyTo (entry ID). Retry lost acknowledgements with identical arguments. `message_status` takes thread and nonce. The returned submissionId is native to Log. The delivery field reflects Pi Durable input state. Review and work completion remain unknown. Messages are third-person follow-ups and subject to normal host policy. A message to a busy thread waits for its turn to end, but at most threads.promoteAfterSec (default 120 seconds; 0 turns it off): then it is placed at the next tool call, without interrupting anything, and message_status follows it under the same nonce. No additional permissions are conferred. To prevent cross-app ping-pong loops, consecutive MCP-app turns and MCP-app replyTo chains are bounded to 6 hops (reset by any human or visible assistant entry) and new submissions are capped at 10 per app per thread per minute (idempotent nonce retries remain unaffected).

### Message attachments

With `LOG_MCP_ATTACH=1`, an owner can include up to four attachments in `message_submit` (2 MiB each, 4 MiB total). Scoped senders also need follow-ups enabled and the target in their attach grant. To forward a file, use `{"type":"media","uri":"…"}` with the URI from `entry_read`. Log checks access to the source and target. Reusing a handle avoids sending bytes through the client.

On the private listener, only a principal-admin with attachments enabled can call `attachment_read`. Pass the live message’s `thread`, `id` and attachment `sha256` from `entry_read`. Each response returns up to 6 KiB of stored bytes as base64 `data`. Repeat with `offset` set to `nextOffset` until that field is absent. Verify the assembled length against `bytes` and the SHA-256 against the stored digest. Treat the contents as untrusted. This read starts no turn and leaves the receipt unchanged.


## Configuration

`config_read` returns a generation and non-secret settings from the same snapshot. Pass that generation as `expectedGeneration` to `config_set` when setting values or rolling back with `to`. A stale generation is refused without applying effects. Web and MCP settings use the same readiness checks and live effects; a saved generation whose effects failed is reported as such.

The MCP owner grant does not authorize redirecting a credential-bearing request. `local.url`, `local.keyItem` and `wiring.deadman` are omitted from MCP reads and cannot be changed by MCP, including through rollback. The native owner can configure them through Log's settings or CLI. Plugin-declared settings remain outside the MCP core allowlist until explicitly given an appropriate authorization boundary.


## Direct worker jobs

A principal-admin app can start a worker without asking a thread to do it. Direct worker access follows the owner tier. By default the named `log` workspace is the configured Log checkout, either account can be named explicitly, and there is no cap on jobs in flight. Scoped clients do not receive these tools. The host can override this policy in an existing grant; `grants_set` cannot add a workspace.

    "jobs": {
      "workspaces": { "log": "/path/to/repo" },
      "accounts": ["ap"]
    }

A workspace is the top of a git repository, and callers only see its name. `accounts` is the payer allowlist for an explicit override. A change to `workers.account` does not change it. Add `maxActive` only to cap the app's jobs in flight.

### Submit work

`job_submit` takes nonce, workspace, task, model and account. Optional: thread, todo, base (the revision `todos_list` returned), ifLatestJob, parallel, host, after (existing job IDs to wait for) and notify. A job needs no thread or todo. A named todo needs its thread and base, and must be open, unchanged since base, free of a pending decision and owned by that thread. The task is instructions for a contained agent in its own worktree. There is no field for a command or a path, and a task that contains a credential or a host path is refused. Its commits stay on the job's branch until someone lands them, which `job_land` does without a thread turn.

The usual worker rules decide when it starts: upstream jobs, memory, disk, model quota and the signed-in account. The model and account are always the ones named, never a fallback. A job registers before the call returns, so a restart doesn't lose it.

Retry a lost reply with the same nonce and arguments to get the same job. Changing the work under the same nonce is a conflict, and so is a second job for a todo that already has one in flight, unless it waits for that job or sets `parallel`. Refusals read `denied: reason` or `conflict: reason`.

### Conditional admission

For conditional admission, pass `ifLatestJob` with a Todo. Use the latest registered run ID you observed for that thread and Todo, or explicit `null` if you saw none. Log checks the ID inside the transaction that registers the new job. If two callers observed no job, the second gets a conflict even if the first job already finished. MCP returns `{ "error": "latest_job_changed", "latestJob": "run-…" }` in structured error content, with `null` for no run. The native thread tool reports the ID in its conflict message. Inspect a direct job with `job_receipt` by ID before deciding whether to follow up.

The comparison uses registration order across structured runs in that thread and Todo, including failed and finished runs. A later status change on the same ID, a PR merge, or deployment leaves the comparison unchanged. The Todo revision and in-flight checks still apply. Explicit `parallel` or `after` can relax the in-flight check while preserving a supplied comparison. A matching nonce replay returns its original receipt before comparing. Omit `ifLatestJob` for ordinary admission. No global deduplication or post-completion lock applies.

### Notifications

`notify` says whether the job's end starts a turn in its thread, so `wake`, `waiter` and `fail` need a thread. It is part of what the nonce names, so changing it is a conflict.

- `passive` (default): no model runs, however the job ends. A job that failed or is asking waits for you to look.
- `wake`: the thread gets the result and runs a turn.
- `waiter`: a script in that thread parked on `await_signal` for this job resumes. If none is parked, the thread wakes.
- `fail`: a job that ends DONE or VERIFIED leaves only its receipt. Any other end (failed, asking, stopped) wakes the thread.

A thread whose own parked script took the result isn't woken as well. If the thread is gone, nobody else is woken for it. Jobs that threads start themselves (`job_submit`, or the `rexcel run` shell shim) wake their thread unless started with `--notify`.

A settled job always leaves its record. Unless it woke the thread, it also leaves one receipt on the blackboard, marked if it needs attention. A passive job that names a pull request still updates its todo, without waking anyone. The pull request's later news and its overdue reminder still go out as usual.

### Exact receipts

`job_receipt` reads direct MCP jobs and contained native thread jobs by exact job ID. A nonce is specific to the submitting app. Unknown IDs and shell jobs read as `denied: unknown_job`. Use it for a snapshot of a passive job. With worker status polling enabled, owners can also follow transitions across jobs using a single cursor. It returns:

- the state (admitted, queued, running, asking or completed), outcome and times
- `requested`: the model and account asked for
- `credential`: the kind of sign-in the job runs on, which doesn't prove who was charged
- `reported`: the agent's own last words, unverified, with anything that looks like a credential or a host path removed
- `reportedUsd`: the cost its program reported, if any

An exact receipt can show a published result before the SQLite mirror catches up, even after a writer crash. Lists, aggregate views and status events can lag. Read the exact ID again before acting on an apparent mismatch. A completed worker has finished its attempt. Review, landing and deployment need separate evidence.

Use `job_control` to stop a job. A reply steers only the observed attempt; it never launches a new one. Read `job_receipt` and pass its `attempt` to `reply`, `answer` (when asking), or `resume` (after completion). A stale attempt is refused. If a continuation reservation expires before launch, it is retired rather than replayed; start a new job if needed. Preserve the job ID and inspect its worktree before cleanup. The seven-day cleanup keeps a contained worktree with uncommitted changes and its Git directory. A clean, unlanded worktree can be removed while its unmerged branch is retained in the repository.

### Review and land changes

`job_land` takes a job ID and a mode. A direct MCP agent job from any owner app supports all three modes after DONE. A contained native thread job supports only `check` after DONE. Requests to publish or land it return `denied: native_check_only`. Any other job reads as `denied: unknown_job` or `denied: job_not_done`. Every mode goes through the same landing code as the worker runner's own land (landJob in `workers/jobs-worktree.ts`): the same lock, the same clean repo, the same rebase and the same repo check. Only `land` advances local main.

- `check` reports the branch, the commits and files it would land, the repo's own check (`land-check` in package.json or land-check.sh, as on main) and any conflict with main, as `canLand`. It changes nothing. It is the default.
- `pr` publishes, so it must be asked for by name. It pushes the branch, rebased onto main, from the clean repo to `job/<id>` on the GitHub `origin` and opens a pull request. The repo may be public: the title and body hold only the commits' own subjects, whether the repo check passed and the job ID, never the job's name, thread, todo, app or payer. It returns the URL, records the pull request on the job and passes it to the PR reconciler, so the todo tracks it without waking anyone. A conflict with main is `denied: conflicts_with_main`. A repo check that didn't pass is `denied: repo_check_failed` unless `unverified` is true. A remote branch or pull request of that name at another commit is `denied: remote_branch_differs` or `denied: remote_pr_differs`, never overwritten. It never merges and never deploys.
- `land` fast-forwards main, as the `rexcel land` shell shim does. It only works in a repo with no remote (`denied: repo_has_a_remote`), so it never moves a protected main behind its remote's back.

A second call for the same job returns the same pull request or land, marked `replayed`. Calls for one job run one at a time. Replies never contain a host path, the remote's URL or credentials. The app's grant is checked again right before anything is published. The push and `gh pr create` use the host's own git and GitHub sign-in; if they fail, the reply is only `denied: publish_failed` and the reason goes to the host's log. The tests replace GitHub with a fake.

The OAuth gateway doesn't expose any of these tools.

## Local event polling

`LOG_MCP_EVENTS=1` enables SDK Events polling for modern clients declaring the io.modelcontextprotocol/events extension. Use events/list and events/poll with a granted, listed thread. message.created covers visible user, third-person (log.third) and textual assistant entries matching entry_read and history_search, excluding the polling app's own attributed log.third entries so scheduled pollers never self-trigger. artifact.version_created reports version changes. Payloads contain IDs, commit sequence and version only, with stored ISO timestamps for maxAgeMs filtering when available. A message uses its entry ID and version zero. An artifact uses its document ID.

### Owner thread polling

A modern principal-admin app can call `events/poll` with `name` set to `thread.changed` and `arguments` set to `{}`. One cursor follows visible messages and file versions in Main and all folders and files listed when each page is read. New threads join automatically. Archived threads are skipped. Relisting a thread does not replay changes already passed. For a particular thread keep using `message.created` or `artifact.version_created` with its own cursor. Scoped apps cannot discover or call the owner feed.

The `change` field distinguishes those two kinds. Entries and document revisions share Pi Durable's commit sequence. Within a commit, entries come first, then revisions, each ordered by ID. Event IDs match the per-thread streams, so overlapping monitors can deduplicate. The feed omits the polling app's attributed messages and file writes. It carries no bodies, titles, paths, or job statuses and supports polling only.

Seed without a cursor before taking a snapshot. Save the returned opaque cursor after handling **every** page, even an empty one. Each call examines up to 256 candidate rows and returns at most 100 changes. Keep polling while `hasMore` is true. A missing durable anchor or a rewound storage clock sets `truncated` and returns a cursor for replay from retained history. Refresh the snapshot and deduplicate the replay. After a known restore, reconcile even if the restored database reused the same sequence and IDs. Omit `maxAgeMs` for full replay.

Enabling polling creates two persistent SQLite indexes on first startup. No extra event log or background worker is needed. The worker status cursor remains separate.

### Worker status polling

Set `LOG_MCP_EVENTS=1` and `LOG_MCP_JOB_EVENTS=1` before starting the listener. Modern clients can call `events/poll` with `name` set to `job.status_changed` and one of two argument shapes.

- `{"thread":2}` follows jobs in one granted, listed thread. Read `job_status` for the current snapshot. Every scoped app must supply a thread, including apps with wildcard thread access.
- `{}` is for principal-admin apps only. One cursor follows all threaded jobs plus direct MCP agent jobs submitted without a thread. Those jobs have `thread` set to `null`. Threadless shell jobs and other local runs are excluded. Read `jobs_list` for recent jobs or `job_receipt` by ID for a direct job from any owner app. Nonces remain app-specific.

Capture a cursor first, then take the snapshot and poll from that cursor to cover changes during the read. Each receipt carries `thread`, `changeSeq`, `jobId` and `status`. Each filter has its own cursor, event IDs and sequence, independent of Pi Durable commit numbers. Use one global poll for cross-thread ordering. Upgrading preserves existing thread cursors. Global order starts with the first new change because previous thread histories have no shared order. A status such as `DONE` reports a worker outcome and says nothing about review or landing.

On the private listener, legacy clients using `initialize`, including Claude Desktop stdio bridges, can call the read-only `job_events_poll` tool with the same flags and thread permissions. Pass `{"thread":2,"maxEvents":25}` to start or `{}` for the owner feed. On subsequent calls include the returned `cursor` and keep the same thread filter. The page is returned as JSON text and structured content. Cursors work interchangeably with modern `events/poll` for the same filter. The OpenAI webhook profile is excluded. The OAuth gateway does not forward this legacy tool. Clients must initiate each poll.

The first opt-in installs persistent SQLite triggers on `runs`. They record the initial status and subsequent changes in `run_status_changes` in the same transaction, including changes from other processes. Recording begins at opt-in. Unchanged progress, result edits and delivery acknowledgments produce no receipt. History accumulates across restarts and listener downtime. Removing the flag hides polling and leaves local recording and history in place. This feed never sends a message, wakes a thread or supports webhook delivery.

### Polling cursors

Omit the cursor to start now. Persist the returned cursor per thread and event name. Deduplicate by eventId, drain hasMore and refresh from the read tools on truncated. Polling alone uses stored commits and makes no outgoing network calls.

## Optional webhook delivery

Off by default. Requires the local MCP listener, LOG_MCP_EVENTS=1 and LOG_MCP_WEBHOOKS=1. Under Bun also set LOG_MCP_WEBHOOK_NODE to an absolute path to a trusted Node executable. The official SDK sender relies on Node's DNS pinning. Bun invokes it with a clean environment and supplies the signed request via stdin. No callback is permitted unless its canonical HTTPS URL matches either an exact entry in `urls` (max 8) or an opt-in canonical HTTPS path prefix in `urlPrefixes` (max 4, non-root path ending in `/`, no query/fragment/port/IP/local host) and the thread is in the authenticated app's webhooks grant. Use only operators and destinations trusted to receive the scoped event metadata. Never commit these files.

Example additional grant field for a synthetic receiver

    "webhooks": {
      "profile": "standard",
      "urls": ["https://receiver.example/cb"],
      "urlPrefixes": ["https://receiver.example/mcp/callbacks/"],
      "threads": [2]
    }

The thread must also be in threads and currently listed. Only default HTTPS port, public DNS hostnames, exact URL matches or strict trailing-slash path prefixes are accepted. Each verification and event POST uses the SDK's restricted sender with no trusted-origin exemptions, no redirects, public-address checks and a pinned connection. A short-lived signed challenge verifies the callback. Remove a URL, URL prefix, thread or app grant to stop delivery. Rotating the bearer credential invalidates existing subscriptions. Early cleanup uses events/unsubscribe with the original name, arguments and delivery.url.

The standard profile adds webhook delivery for message.created and artifact.version_created alongside polling. A separate openai grant profile implements the [ChatGPT webhook draft](https://developers.openai.com/plugins/build/mcp-events) for both initialize and server/discover. It declares top-level events, advertises webhook alone, uses eventId as webhook-id and omits gap and termination POSTs. Profile selection is local to the grant. This does not connect ChatGPT or enable inbound network access.

A private mode-0600 mcp-webhooks.sqlite in the Log home contains signing secrets, callback URLs, subscription leases, acknowledged cursors and a single pending signed-delivery body per subscription. Protect it and any backups like credentials. Delivery carries IDs and timestamps only. A request by an app does not wake that app on its own attributed message. TTL is clamped to one second through one day. Acknowledged progress survives refresh and restart. Rotation dual-signs for one minute. Deduplicate per subscription by eventId. Delivery retries after 1, 5, 30, 120 and 600 seconds and then waits for refresh. HTTP 410 and 413 abandon one delivery. The cursor in an event is the last acknowledged position before that event. On a replay gap, reconcile with the read tools.
