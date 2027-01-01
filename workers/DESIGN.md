# Workers

A job is one program Rex starts, with one record. Nothing is typed into a terminal and nothing is read off a screen.

1. `rexcel run '> prompt'` (or the window's bar, or the nightly routine) writes the job's record and opens a window in the
   Rex session `jobs` running `runner.ts exec JOB`.
2. That program runs Claude with the prompt on its stdin and its structured output back (`claude -p --output-format
   stream-json`), or a shell command. It writes the record as it goes: turns, tokens, cost, the last thing it did.
3. The last line says how it ended: `DONE:`, `FAILED:`, or `ASK:` with a question. Read the attempt with `rexcel status JOB`.
   `rexcel answer JOB 'text' --attempt N` answers that ASK in the same conversation.
   `rexcel reply JOB 'text' --attempt N` steers only that attempt; `rexcel resume JOB 'text' --attempt N` explicitly continues an ended job. `rexcel open JOB` puts that conversation in a terminal for the user (not for a contained job).
4. The server looks at open records every 3 seconds. It tells the thread that set the job how it ended, once, and
   starts the jobs that were waiting for it (`--after`). A job whose program died is closed FAILED.

The record is `~/.log/jobs/JOB.json` (`~/.rexcel` is the same folder), with a row in log.sqlite's `runs`; what it printed is
`JOB.log` beside it. Closing a job's window stops it. A Rex server restart ends the jobs that are running.

## Contained by default

A prompt runs in an Apple container (`contained`, container/README.md) that sees its own git worktree, a git dir of its
own and `/scratch`; `--uncontained` runs it on the Mac. The worktree is made when the job starts, so a job that waited
sees what landed meanwhile. `rexcel land JOB` rebases its commits onto main and moves main forward, one landing per repo
at a time. A conflict, or uncommitted changes to a file the job changed, refuses it. An owner MCP app lands a direct
job with `job_land` (docs/scoped-mcp.md): the same path, run dry to check or to open a pull request, never a second one. A job in `~/Artifacts` has no
worktree: the Mac commits what it changed when it ends, and `rexcel revert JOB` undoes that.

A job cleans up after itself when it closes: landed, everything; DONE and not landed, all but its worktree and git dir;
FAILED or stopped, all of it, its branch kept in the repo so good commits can still land. `rexcel tidy` takes what is
left after 7 days.

Every commit a job makes ends `Job: JOB` (a `prepare-commit-msg` hook), and `rexcel why COMMIT` goes from it to the job,
its todo, its thread and its transcript.

## Files

| | |
|---|---|
| `runner.ts` | starting, running, answering and stopping jobs; telling their threads |
| `jobs.ts` | `land`, `revert`, `why`, `tidy`, and what `contained` and the commit hook call |
| `jobs-store.ts`, `jobs-worktree.ts`, `jobs-lifecycle.ts`, `jobs-usage.ts`, `jobs-shared.ts` | records; worktrees and landing; cleanup; costs; helpers |
| `safegit.ts`, `mountlist.ts`, `contained`, `container/` | git that never trusts a container's files; what a container may see; the container |
| `sheet.ts`, `sheet-snapshot.lua`, `frames.lua`, `resize.lua` | the window's view of the user's own terminals (Rex session `rexcel`) and of the jobs |

## For the person looking

From the user: show, don't make them read; hidden by default, one glance then detail; each job plainly its own place; when he
must choose, a card they can answer with one tap; prefer what Rex already does over building our own.
