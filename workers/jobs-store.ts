// Job records, one file each: <home>/jobs/<id>.json, replaced whole (write, then rename), with a row in log.sqlite's
// runs. runner.ts writes a job's record as it runs; its fields are RunRecord there. Land, cleanup and tidy add landed
// { commit, onto, count, at, tip }, cleaned { at, gone, stayed } and tidied. Records from (ids ending
// in a cel's address) also carry addr, runs of a cel, and a checker's verdict.
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { withJobTrailer } from "./container/trailer.mjs";
import { errWhy, short, tilde, type JobLike, type JobStore, type JobWrite, type StoredJob } from "./jobs-shared.ts";
import { byKey } from "../server/state.ts";
import { readUsage } from "./jobs-usage-schema.ts";
import { putJobRun } from "../server/runs.ts";
import { logHome } from "../server/places.ts";
export { withJobTrailer };

// ---- The macros file: the only registry ----

// The addresses a formula reads with -b (a checker reads its builder).
// "-b ADDR" only as a word of its own: a file name like notes-b.md is not a reference to cel ".".
export const refsOf = (formula: unknown) => [...String(formula).matchAll(/(?:^|\s)-b[\s=]*([01]*\.[01]*)/g)].map((m) => m[1]);
// The first *.md a formula names: its brief.
// A brief the formula names: a .md in a briefs/ folder or named BRIEF-*, not any .md it mentions (an output
// file like REPORT.md is no brief). Any other file is a brief only by --task.
export const briefIn = (formula: unknown) => [...String(formula).matchAll(/[A-Za-z0-9_./~-]+\.md/g)].map((m) => m[0]).find((p) => /(^|\/)briefs\/|(^|\/)BRIEF[-_][^/]*$/.test(p));
const expand = (p: string | undefined, cwd: string | undefined) => {
	if (!p) return undefined;
	if (p.startsWith("~/")) return join(homedir(), p.slice(2));
	if (p.startsWith("/")) return p;
	return cwd ? join(cwd, p) : p;
};
// The todo a brief names on a line of its own, "Todo: ID".
export const todoOf = (path: string) => {
	try {
		return readFileSync(path, "utf8").match(/^[ \t]*Todo:[ \t]*([A-Za-z0-9_.-]+)[ \t]*$/m)?.[1];
	} catch {
		return undefined;
	}
};
// ---- Briefs ----
// Briefs live in ~/Workers/briefs, which only threads on the Mac write (no container mounts it) and which is no git tree.
// A brief is copied into a job's branch at set time (briefCommit), so the job's own copy is the one it reads.
export const briefsDir = (h = homedir()) => join(h, "Workers", "briefs");
// The bytes of a regular file of at most 1 MiB (a symlink is not one). { bytes } | { why }.
export const BRIEF_MAX = 1 << 20;
export type FileBytes = { bytes: Buffer; why?: undefined } | { why: string; bytes?: undefined };
export const readRegular = (path: string): FileBytes => {
	try {
		const st = lstatSync(path);
		if (!st.isFile()) return { why: `${tilde(path)} is not a regular file` };
		if (st.size > BRIEF_MAX) return { why: `${tilde(path)} is over ${BRIEF_MAX} bytes` };
		return { bytes: readFileSync(path) };
	} catch (e) {
		return { why: `${tilde(path)}: ${errWhy(e)}` };
	}
};
// The bytes of a brief: directly in ~/Workers/briefs, a regular file, at most 1 MiB. { bytes } | { why }.
export const readBrief = (path: string, h = homedir()): FileBytes => {
	const dir = briefsDir(h);
	if (dirname(path) !== dir) return { why: `${tilde(path)} is not in ${tilde(dir)}` };
	return readRegular(path);
};
// A job's brief, for its worktree (makeWorktree): only one in ~/Workers/briefs. undefined (no brief there), { name,
// bytes } or { why } (one there that can't be read: the set is refused).
export type Brief = { name: string; bytes: Buffer };
export const briefFor = (job: JobLike): Brief | { why: string } | undefined => {
	if (!job.brief || dirname(job.brief) !== briefsDir()) return undefined;
	const r = readBrief(job.brief);
	return r.why !== undefined ? { why: r.why } : { name: basename(job.brief), bytes: r.bytes };
};
// The commit that puts a job's brief in its branch, as briefs/<name>, on top of base: made by the Mac at set time,
// before the worktree is checked out (so no git runs in the worktree, and none in a job's git dir once its container
// can write it), from objects alone: hash-object, mktree, commit-tree. run(args, input) is git in the repo (an
// uncontained job) or the job's own git dir (a contained one, still the Mac's). { sha } (base itself when the repo
// has those bytes there already) | { why }.
// What briefCommit runs git with: args, and stdin.
export type GitRun = (args: string[], input?: string | Buffer) => { ok: boolean; out: string; raw: string; err: string };
type TreeEntry = { mode: string; type: string; sha: string; name: string };
export const briefCommit = (run: GitRun, base: string, { name, bytes }: Brief, job: JobLike): { sha: string; same?: true; why?: undefined } | { why: string; sha?: undefined } => {
	const blob = run(["hash-object", "-w", "--no-filters", "--stdin"], bytes);
	if (!blob.ok) return { why: `hash-object: ${blob.err}` };
	const ls = (t: string): TreeEntry[] | null => {
		const r = run(["ls-tree", "-z", t]);
		if (!r.ok) return null;
		return r.raw
			.split("\0")
			.filter(Boolean)
			.map((l) => {
				const tab = l.indexOf("\t");
				const [mode, type, sha] = l.slice(0, tab).split(" ");
				return { mode, type, sha, name: l.slice(tab + 1) };
			});
	};
	const root = ls(`${base}^{tree}`);
	if (!root) return { why: `reading ${short(base)}'s tree failed` };
	const dir = root.find((e) => e.name === "briefs");
	if (dir && dir.type !== "tree") return { why: "briefs in the repo is not a folder" };
	const inside = dir ? ls(dir.sha) : [];
	if (!inside) return { why: "reading the repo's briefs/ failed" };
	const have = inside.find((e) => e.name === name);
	if (have && have.type !== "blob") return { why: `briefs/${name} in the repo is not a file` };
	if (have?.mode === "100644" && have.sha === blob.out) return { sha: base, same: true };
	const mk = (entries: TreeEntry[]) => run(["mktree", "-z"], entries.map((e) => `${e.mode} ${e.type} ${e.sha}\t${e.name}\0`).join(""));
	const sub = mk([...inside.filter((e) => e.name !== name), { mode: "100644", type: "blob", sha: blob.out, name }]);
	if (!sub.ok) return { why: `mktree: ${sub.err}` };
	const top = mk([...root.filter((e) => e.name !== "briefs"), { mode: "040000", type: "tree", sha: sub.out, name: "briefs" }]);
	if (!top.ok) return { why: `mktree: ${top.err}` };
	const msg = withJobTrailer(`brief: briefs/${name}, copied from ~/Workers/briefs at set time\n${job.todo ? `\nTodo: ${job.todo}\n` : ""}`, job.id);
	const c = run(["commit-tree", top.out, "-p", base, "-F", "-"], msg);
	if (!c.ok) return { why: `commit-tree: ${c.err}` };
	return { sha: c.out };
};
// A job's fields that follow from its formula (and the overrides `rexcel set` was given).
export const describe = (addr: string, formula: string, { cwd, name, brief, todo }: { cwd?: string; name?: string; brief?: string; todo?: string } = {}) => {
	const agent = formula.startsWith(">");
	const checks = refsOf(formula)[0];
	const path = expand(brief ?? briefIn(formula), cwd);
	const b = path && basename(path, ".md");
	return {
		formula,
		kind: agent ? "agent" : "shell",
		addr,
		...(cwd && { cwd }),
		...(path && { brief: path }),
		todo: todo ?? (path ? todoOf(path) : undefined),
		name: name ?? (b ? (agent && checks ? `${b}-check` : b) : `cel-${addr}`),
		...(checks && { checks }),
	};
};

// ---- The store ----

export const OK: ReadonlySet<string | undefined> = new Set(["DONE", "VERIFIED"]);
export const FAIL: ReadonlySet<string | undefined> = new Set(["FAILED", "lease expired", "exited", "ended", "closed"]);

// A record as read: any JSON object (runner.ts wrote it as a RunRecord); JSON that is no object is no record.
const isRecord = (v: unknown): v is StoredJob => typeof v === "object" && v !== null;
export const readJobFile = (home: string, id: string): StoredJob | undefined => {
	try {
		const j: unknown = JSON.parse(readFileSync(join(home, "jobs", `${id}.json`), "utf8"));
		if (!isRecord(j)) return undefined;
		if (j.usage !== undefined) j.usage = readUsage(j.usage);
		return j;
	} catch {
		return undefined;
	}
};

export const openStore = (home = logHome()): JobStore => {
	const dir = join(home, "jobs");
	mkdirSync(dir, { recursive: true });
	let cache: { key: string; jobs: StoredJob[] } = { key: "", jobs: [] };
	const file = (id: string) => join(dir, `${id}.json`);
	const read = (id: string) => readJobFile(home, id);
	// Every record, oldest first; cached until the folder changes (every write is a rename into it, which changes its
	// mtime) or this process writes one.
	let writes = 0;
	const all = () => {
		let key = "";
		try {
			key = `${statSync(dir).mtimeMs}:${writes}`;
		} catch {}
		if (key && key === cache.key) return cache.jobs;
		let names: string[] = [];
		try {
			names = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
		} catch {}
		const jobs = names.map((n) => read(n.slice(0, -5))).filter((j) => j !== undefined);
		cache = { key, jobs };
		return jobs;
	};
	const write = (job: JobWrite) => {
		writes++;
		const tmp = `${file(job.id)}.${process.pid}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(job, null, 1)}\n`);
		renameSync(tmp, file(job.id));
		try {
			putJobRun(job, home); // its run row in log.sqlite (server/runs.ts)
		} catch {}
		return job;
	};
	// Open: not closed yet (events.ts closes a job once, with closed: <time> and closedBy: <why>).
	return { dir, read, all, write, open: () => all().filter((j) => !j.closed) };
};

// ---- Guarding a set (rexcel set) ----

// A todo already has a job: the latest record for `job`'s todo that holds its lease, or was set
// less than TODO_SET_MS before `now`. Two threads setting the job for one todo within minutes of each other is the
// collision this refuses; --replace overrides it. Not for a job with no todo, a checker (it shares its builder's brief,
// so its todo), or a record its setter ended on purpose (rexcel stop / rm).
// An open record blocks by its lease, never by its outcome's name. It holds the lease while its
// heartbeat (heartbeat(): the latest time anything was written of it) is under TODO_SET_MS old, or while its cel has a
// live agent (live: a run the watcher saw start and not end, or its container running). A record a
// rename left open "ended", with nothing alive behind it, refused every new job for its todo.
export const TODO_SET_MS = 10 * 60_000;
// ---- Stopping a job (rexcel stop) ----


// ---- Partial runs ----


// ---- Supervision over the records ----


// ---- Tokens and cost from Claude Code's sessions ----

// The table, the session reader and the file walk are claudecode.ts, shared with the Usage modal's Claude Code series.
// The engine's "waits" records (engine.lua waiting; log_state in log.sqlite): address -> { formula, on, since }.
export const readWaits = (home: string) => {
	try {
		return byKey("waits", home);
	} catch {
		return {};
	}
};
// A job's outcome as a list shows it: "waiting on ADDR" while the engine's "waits" has its formula waiting, else its outcome
// (a record still saying "waiting" after the wait ended shows what it goes back to).
export const shownOutcome = (job: JobLike, waits: Record<string, unknown> = {}) => {
	const w = !job.closed && job.addr !== undefined ? waits[job.addr] : undefined;
	const on = typeof w === "object" && w !== null ? Reflect.get(w, "on") : undefined;
	if (typeof w === "object" && w !== null && Reflect.get(w, "formula") === job.formula && typeof on === "string") return `waiting on ${on}`;
	if (job.outcome === "waiting") return job.waitedFrom ?? "queued";
	return job.outcome;
};

// ---- GET /api/jobs[?from=<ms>&to=<ms>] ----
// { jobs: records whose set/start falls in the window (default: all), newest first, without events; outcome as
// shownOutcome gives it, so a job the engine has waiting reads "waiting on ADDR" }.
export const handleJobs = (store: JobStore) => (req: IncomingMessage, res: ServerResponse, url: URL) => {
	if (url.pathname !== "/api/jobs" || req.method !== "GET") return false;
	const from = Number(url.searchParams.get("from")) || 0;
	const to = Number(url.searchParams.get("to")) || Infinity;
	const waits = readWaits(dirname(store.dir));
	const jobs = store
		.all()
		.filter((j) => {
			const at = j.start ?? j.set ?? 0;
			return at >= from && at <= to;
		})
		.map(({ events, ...j }) => ({ ...j, outcome: shownOutcome(j, waits), events: events?.length ?? 0 }))
		.reverse();
	res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ jobs }));
	return true;
};

// A checker reads another cel with -b, or its formula asks for VERIFIED:. It ends on VERIFIED:/FAILED:, never DONE:.
// Decided from the formula alone: a builder's brief may quote an earlier "VERIFIED: sha", so the brief is never read.
export const isChecker = (formula: string) => refsOf(formula).length > 0 || /VERIFIED:/.test(formula);
