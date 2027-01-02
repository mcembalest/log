// Job records: the one thing Rexcel leaves behind for log. log writes formulas (`rexcel set` / `rexcel rm`); Rexcel
// runs them and keeps one record per job; log reads the records. Nothing else crosses.
//
// This file is the barrel and the command line (the rexcel script's `bun jobs.ts SUBCOMMAND`); the code is in
// sibling modules, each importing only those above it:
//   jobs-shared.ts     paths, git, the container CLI, Claude Code's trust file, a data-repo job's changed files
//   jobs-store.ts      the records (their fields are described at its head): macros, briefs, store, guards, /api/jobs
//   jobs-usage.ts      tokens, cost and a job's result, from its Claude Code transcript
//   jobs-lifecycle.ts  containers, residue, job-end cleanup, tidy, the Job trailer, /api/why
//   jobs-worktree.ts   worktrees, landing, data-repo jobs
// Every import of jobs.ts (log.ts, events.ts, sheet.ts, the bench) keeps working: each symbol is re-exported here.
import { closeSync, constants as fsc, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { logHome } from "../server/places.ts";
import { basename, dirname, join } from "node:path";
import { at as field, realOr, short, tilde } from "./jobs-shared.ts";
import { briefsDir, openStore, readBrief, readRegular } from "./jobs-store.ts";
import { dataMounts, landJob, revertData } from "./jobs-worktree.ts";
import { jobsFile, tidyContainers, tidyWorktrees, toplevel, trailer, why } from "./jobs-lifecycle.ts";
export { FAIL, OK, TODO_SET_MS, briefCommit, describe, handleJobs, openStore, withJobTrailer } from "./jobs-store.ts";
export { PRICES, price, transcriptResult } from "./jobs-usage.ts";
export { dataCwd, dataFormula, heldDataDirs, landData, makeDataJob, makeWorktree, worktreeFormula } from "./jobs-worktree.ts";
export { cleanupJob, handleWhy, installHook } from "./jobs-lifecycle.ts";
export { CONTAINER, acquireDirLock, containerOf, dataChanged, removeContainer, runningContainers, scratchOf, trustWorktree, untrustWorktree, withLock } from "./jobs-shared.ts";

// ---- The command line: `rexcel land|revert|why|tidy`, and what workers/contained and the commit hook call ----
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
	const home = logHome();
	const [cmd, ...args] = process.argv.slice(2);
	const store = openStore(home);
	if (cmd === "land") {
		const id = (args[0] ?? "").replace(/^.*\//, "").replace(/\.json$/, "");
		const job = id && store.read(id);
		if (!job) {
			console.error(id ? `? no record ${id}` : "usage: rexcel land JOBID");
			process.exit(id ? 4 : 2);
		}
		const r = landJob(store, job);
		if (!r.ok) {
			console.error(`FAILED: not landed: ${r.reason}`);
			process.exit(1);
		}
		console.log(r.count ? `landed ${short(r.commit)} on ${r.onto} (${r.count} commit${r.count === 1 ? "" : "s"}${r.already ? ", earlier" : ""})` : `nothing to land; ${r.onto} at ${short(r.commit)}`);
	} else if (cmd === "revert") {
		// rexcel revert JOBID [--force]: a landed data-repo job's commit undone (revertData).
		const id = (args.find((a) => !a.startsWith("--")) ?? "").replace(/^.*\//, "").replace(/\.json$/, "");
		const job = id && store.read(id);
		if (!job) {
			console.error(id ? `? no record ${id}` : "usage: rexcel revert JOBID [--force]");
			process.exit(id ? 4 : 2);
		}
		const r = revertData(store, job, { force: args.includes("--force"), home });
		if (!r.ok) {
			console.error(`FAILED: not reverted: ${r.reason}`);
			process.exit(1);
		}
		console.log(r.already ? `reverted earlier${r.commit ? ` at ${short(r.commit)}` : ""}` : `reverted ${r.files.length} file${r.files.length === 1 ? "" : "s"}${r.commit ? ` at ${short(r.commit)}` : " (nothing to commit)"}`);
	} else if (cmd === "data-mounts") {
		// bun jobs.ts data-mounts JOB.json: workers/contained's mounts for a data-repo job, "MODE<TAB>SOURCE<TAB>TARGET"
		// lines (dataMounts), the log home the one whose jobs/ holds the record.
		let j: unknown;
		try {
			j = JSON.parse(readFileSync(args[0], "utf8"));
		} catch (e) {
			console.error(`? ${args[0]}: ${field(e, "message")}`);
			process.exit(2);
		}
		const m = dataMounts(j, homedir(), realOr(join(dirname(args[0]), "..")));
		if (!m.mounts) {
			console.error(`? ${m.why}`);
			process.exit(1);
		}
		for (const x of m.mounts) console.log(x.join("\t"));
	} else if (cmd === "tidy") {
		let macros = "";
		try {
			macros = readFileSync(join(home, "macros"), "utf8");
		} catch {}
		for (const j of tidyWorktrees(store, macros)) console.log(`${j.id}: worktree ${j.tidied.worktree}; branch ${j.branch} ${j.tidied.branch}`);
		for (const line of tidyContainers(store, home)) console.log(line.startsWith("nothing ") ? `? ${line}` : `removed ${line}`);
	} else if (cmd === "trailer") {
		// The prepare-commit-msg hook (hookText): never fails the commit.
		try {
			trailer(args[0], args[1]);
		} catch {}
	} else if (cmd === "why") {
		let repo = process.cwd();
		let json = false;
		const revs = [];
		for (let i = 0; i < args.length; i++)
			if (args[i] === "--repo") repo = args[++i];
			else if (args[i] === "--json") json = true;
			else revs.push(args[i]);
		if (revs.length !== 1) {
			console.error("usage: rexcel why COMMIT [--repo DIR] [--json]");
			process.exit(2);
		}
		if (!toplevel(repo)) repo = dirname(dirname(jobsFile)); // outside a repo: log's own
		const w = why(repo, revs[0]);
		if (json) console.log(JSON.stringify(w, null, 1));
		else if (w.error) console.error(`? ${w.error}`);
		else {
			const at = (t: number | undefined) => (t ? new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", hourCycle: "h23" }) : "");
			const all: ([string, string] | "" | false | undefined)[] = [
				["commit", `${short(w.commit)} ${w.subject}`],
				["repo", tilde(w.repo ?? "")],
				w.job && ["job", [w.job.id, w.job.name, w.job.cel && `cel(${w.job.cel})`, w.job.model, w.job.outcome, w.job.set && `set ${at(w.job.set)}`].filter(Boolean).join(" · ")],
				w.job?.result && ["result", w.job.result],
				w.brief && ["brief", tilde(w.brief)],
				w.todo && ["todo", w.todo],
				w.thread && ["thread", w.thread],
				w.job && ["transcript", w.transcript ? `${tilde(w.transcript)}${existsSync(w.transcript) ? "" : " (gone)"}` : "not found"],
				w.commits && w.commits.length > 1 && ["commits", w.commits.map(short).join(" ")],
				w.note && ["note", w.note],
			];
			for (const [k, v] of all.filter((r) => !!r)) console.log(`${k.padEnd(10)} ${v}`);
		}
		if (w.error) process.exit(1);
	} else if (cmd === "brief-copy") {
		// bun jobs.ts brief-copy BRIEF DIR: workers/contained's copy of a job's brief into the folder it mounts read-only:
		// a regular file of at most 1 MiB (readBrief for one in ~/Workers/briefs). Exit 1, saying why, when it can't.
		const [src, dir] = args;
		const r = !src ? { why: "no brief" } : dirname(src) === briefsDir() ? readBrief(src) : readRegular(src);
		if (r.bytes === undefined || !dir) {
			console.error(`brief not copied: ${r.why ?? "no folder"}`);
			process.exit(1);
		}
		const dst = join(dir, basename(src));
		rmSync(dst, { force: true });
		// Opened as writeFileSync with those numeric flags would open it (its options type takes only a string flag).
		const fd = openSync(dst, fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW, 0o644);
		try {
			writeFileSync(fd, r.bytes);
		} finally {
			closeSync(fd);
		}
	} else {
		console.error("usage: bun jobs.ts land ID | revert ID [--force] | tidy | why COMMIT [--repo DIR] [--json] | trailer MSGFILE [SOURCE] | data-mounts JOB.json | brief-copy BRIEF DIR");
		process.exit(2);
	}
}
