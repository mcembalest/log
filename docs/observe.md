# Observe from Code Mode

Use `return await tools.observe({})` for a compact local snapshot. Select only the parts needed with `return await tools.observe({threads:[1], workers:["sample"], congestion:true})` or `return await tools.observe({release:true})`. Both SQL and bash must already be callable by this agent. No additional web endpoint, provider request or background task is involved.

- Threads and workers accept true for the latest two by conversation ID or insertion order, or up to four exact IDs. These are not rankings by activity. Thread state is the latest submission status. Title comes from a bounded base revision, so a later delta may have renamed it. Visible activity uses the same visibility filter as the message reader over the last 16 entries. Mail age uses typed asks only.
- Worker files are authoritative. A missing or oversized file can fall back to the run mirror. Existence is checked only directly under the configured worktree root. Unknown fields are null. A listed commit does not prove integration.
- Release reads the configured source repository and the local deploy layout. publishedKnown is the cached origin/main ref and can be stale. No fetch runs. staged requires a matching promotion lock and manifest less than 30 minutes into promotion. Standalone staging has no authoritative current pointer. Live and instance are manifest SHAs, not process-health claims. Restart candidates count queued or placed submissions and running rows. They omit PID and file-only checks. Always use the full deployment gate before a restart.
- Congestion uses the existing queue classification on the latest 512 inserted runs and up to 64 mailboxes. Large records are skipped. Review stays unknown. A partial snapshot can miss old blockers. Use the full congestion view before declaring a queue clear.
- Inspect partial for omitted sections, damaged records and sampling. The response is capped at 1,800 UTF-8 bytes, trimming workers then threads. Narrow the query to recover omitted rows. Reads across files, SQLite and Git are not an atomic transaction.

## Synthetic timing

On one laptop, 100 warm local reader calls after five warmups over 100 threads, 20,000 entries, 2,000 runs, 20 running jobs and 40 mailboxes took 27.0 ms p50 and 27.8 ms p95 including Git. A single thread and worker with congestion took 1.3 ms p50 and 1.5 ms p95. Full and targeted responses were 1,055 and 512 bytes respectively. The archive triggered the partial indicator. These timings exclude model execution and sandbox startup. They do not measure changes in production polling.
