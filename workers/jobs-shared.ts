// Small helpers the other workers/jobs-*.mjs modules share: paths, git, the container CLI, Claude Code's trust file, a job's
// changed files. No module of jobs-*.mjs sits below this one (see jobs.ts for the layers).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { logHome, worktreeRoot } from "../server/places.ts";
import { basename, dirname, join } from "node:path";
import { changedPaths, dirtyAgainst, git as sgit, refSha, treeHashes } from "./safegit.ts";
import type { RunRecord } from "./runner.ts";

// ---- Job records, as the jobs-*.ts modules read and write them ----
// runner.ts writes a record's RunRecord fields; land, cleanup, tidy, revert and the watcher add the rest (see the head
// of jobs-store.ts). JobFields are every field these modules read, all optional: a JobLike is any record (or a test's
// partial one) with an id; a StoredJob is what the store reads back, a RunRecord with these fields typed.
export interface JobRun { start?: number; end?: number; outcome?: string; result?: string }
export interface JobEvent { at: number; kind: string; text?: string }
// A data-repo job's data (makeDataJob); reverting while a revert writes its files (revertData).
export interface JobData { repo: string; rel: string; cwd: string; ids?: string[]; base: string; files?: number; reverting?: number }
export interface JobLanded { commit?: string | null; onto?: string; count?: number; tip?: string; at?: number; left?: string; data?: boolean; files?: number; paths?: string[] }
export interface JobCleaned { at?: number; gone?: string[]; stayed?: string[]; branchInRepo?: boolean; noChanges?: boolean; gitDirWas?: string; worktreeGone?: boolean }
export interface JobTidied { at: number; worktree?: string; gitDir?: string; branch?: string; data?: string }
export interface JobReverted { commit: string | null; at: number; files: number; forced?: string[] }
export interface JobUsage { tokens?: number; cost?: number; confidence?: string; why?: string; sessions?: string[] }
export type JobFields = {
	name?: string;
	addr?: string;
	kind?: string;
	formula?: string;
	cwd?: string;
	brief?: string;
	briefCopy?: string;
	todo?: string;
	checks?: string;
	verdict?: unknown;
	model?: string;
	from?: string;
	outcome?: string;
	result?: string;
	waitedFrom?: string;
	set?: number;
	setBy?: string;
	start?: number;
	end?: number;
	closed?: number;
	closedBy?: string;
	block?: string;
	agentPid?: number;
	continues?: string;
	runs?: JobRun[];
	events?: JobEvent[];
	usage?: JobUsage;
	repo?: string;
	worktree?: string;
	branch?: string;
	base?: string;
	gitDir?: string;
	gitDirWas?: string;
	scratch?: string;
	contained?: { name?: string; image?: string; allow?: string[] };
	data?: JobData;
	landed?: JobLanded;
	cleaned?: JobCleaned;
	tidied?: JobTidied;
	reverted?: JobReverted;
	transcript?: string;
	commits?: string[];
	pr?: Record<string, unknown>;
};
export type JobLike = JobFields & { id: string };
export type StoredJob = Omit<RunRecord, "data" | "landed" | "usage"> & JobFields;
// What the store writes: any record (runner.ts's fields, and whatever else a record carries, pass through as they are).
export type JobWrite = (JobLike & Record<string, unknown>) | RunRecord;
// The store (jobs-store.ts openStore): one JSON file per record.
export interface JobStore {
	dir: string;
	read: (id: string) => StoredJob | undefined;
	all: () => StoredJob[];
	write: (job: JobWrite) => unknown;
	open: () => StoredJob[];
}
// A thrown value's code (an fs or child-process error's), and its code or else its message, as `e.code ?? e.message` read.
const prop = (e: unknown, k: string): unknown => (typeof e === "object" && e !== null ? Reflect.get(e, k) : undefined);
export const errCode = (e: unknown): unknown => prop(e, "code");
export const errWhy = (e: unknown): unknown => prop(e, "code") ?? prop(e, "message");
// A path that may be unset exists (existsSync of nothing is false); the first line of a result's err; a value one of some.
export const exists = (p: string | undefined) => !!p && existsSync(p);
export const firstLine = (err: string | undefined) => (err ?? "").split("\n")[0];
export const oneOf = (x: string | undefined, ...of: string[]) => x !== undefined && of.includes(x);
// A record's field that the code's path guarantees (a worktree job's repo and branch): a TypeError if it is missing, as
// git or a path function given nothing would have thrown.
export const must = <T>(v: T | undefined, what: string): T => {
	if (v === undefined) throw new TypeError(`the record has no ${what}`);
	return v;
};

export const tilde = (p: string) => (p.startsWith(`${homedir()}/`) ? `~${p.slice(homedir().length)}` : p);

export const DAY = 86_400_000;

export const git = (cwd: string, args: string[], opts: Record<string, unknown> = {}) => sgit(cwd, args, { timeout: 60_000, ...opts });
export const short = (sha: string | null | undefined) => String(sha ?? "").slice(0, 8);

// Claude Code's trust, for the worktrees rexcel makes (log's call): a new worktree
// is a git folder Claude Code hasn't trusted (no inheritance from a trusted parent), so rexcel marks exactly that path
// trusted in ~/.claude.json (projects[<path>].hasTrustDialogAccepted) and removes the entry when the job lands or is
// tidied. No other project's entry is touched. Running Claude Code processes rewrite the file often: the write is a temp
// file in the same folder renamed over it, and rexcel set re-reads the entry just before starting the agent (jobs.ts
// trust again once if it's gone). The key is the real path, as rexcel untrusted resolves it.
export const claudeConfig = () => join(homedir(), ".claude.json");
// A path's real path, else the path as given (nothing given: nothing back, as realpathSync of nothing throws).
export function realOr(p: string): string;
export function realOr(p: string | undefined): string | undefined;
export function realOr(p: string | undefined) {
	if (p === undefined) return p;
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
}
// Claude Code's config, as far as trust reads it: projects by path.
type ClaudeConfig = { projects?: Record<string, { hasTrustDialogAccepted?: unknown } | undefined> };
const editClaudeConfig = (fn: (cfg: ClaudeConfig) => boolean, file = claudeConfig()): { ok: true; unchanged?: true; error?: undefined } | { error: string; ok?: undefined } => {
	let text;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return { error: `no ${file}` };
	}
	const cfg: unknown = JSON.parse(text);
	// Not an object: fn would throw reading its projects, so this does.
	if (typeof cfg !== "object" || cfg === null) throw new TypeError(`${file} is not a JSON object`);
	if (!fn(cfg)) return { ok: true, unchanged: true };
	const tmp = join(dirname(file), `.${basename(file)}.rexcel-${process.pid}-${Date.now()}`);
	writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: statSync(file).mode & 0o777 });
	renameSync(tmp, file);
	return { ok: true };
};
export const trustWorktree = (path: string, file = claudeConfig()) =>
	editClaudeConfig((cfg) => {
		const key = realOr(path);
		cfg.projects ??= {};
		if (cfg.projects[key]?.hasTrustDialogAccepted === true) return false;
		cfg.projects[key] = { ...(cfg.projects[key] ?? {}), hasTrustDialogAccepted: true };
		return true;
	}, file);
// Remove the entry for a worktree rexcel made (path is the job's worktree, which may already be gone).
export const untrustWorktree = (path: string, file = claudeConfig()) => {
	const root = worktreeRoot();
	const keys = [...new Set([path, realOr(path), join(realOr(root), basename(path))])];
	return editClaudeConfig((cfg) => {
		const projects = cfg.projects;
		const hit = keys.filter((k) => projects && k in projects);
		if (projects) for (const k of hit) delete projects[k];
		return hit.length > 0;
	}, file);
};

// A job's worktree (one whose branch is in the repo) against its branch's tip, fetched into a clean repo: worktreeDirty
// (no git runs in the worktree). Unreadable is dirty.
export const dirtyWorktree = (job: JobLike, tip?: string | null): unknown[] =>
	(job.repo ? dirtyAgainst(job.repo, job.worktree, tip ?? refSha(job.repo, `refs/heads/${job.branch}`, undefined)) : null) ?? ["(its files unreadable)"];

// A data-repo job's files changed under its --cwd since the set: { paths, left } | { why }.
export const dataChanged = (job: JobLike): { why: string } | { why?: undefined; paths: string[]; left: string[][]; expect: Map<string, string> } => {
	const data = must(job.data, "data");
	let base: unknown;
	try {
		base = JSON.parse(readFileSync(data.base, "utf8"));
	} catch (e) {
		return { why: `its set-time hashes ${tilde(data.base ?? "")} can't be read (${errWhy(e)})` };
	}
	const b = typeof base === "object" && base !== null ? base : {};
	const field = (k: string): unknown => Reflect.get(b, k);
	if (field("id") !== job.id || field("repo") !== data.repo || field("rel") !== data.rel) return { why: `${tilde(data.base)} is not this job's` };
	// Twice, the same both times, and no file that changed while it was read: a folder swapped (for a symlink, or aside)
	// mid-walk refuses rather than reading as files deleted. The commit then copies each path only as hashed (expect).
	const now = treeHashes(data.repo, data.rel);
	if (now.why !== undefined) return { why: `hashing ${tilde(data.cwd)} failed: ${now.why}` };
	const again = treeHashes(data.repo, data.rel);
	const key = (m: Map<string, string>) => [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1)).join("\n");
	if (again.why !== undefined || key(again.files) !== key(now.files)) return { why: `${tilde(data.cwd)} changed while it was hashed${again.why ? ` (${again.why})` : ""}` };
	const odd = [...now.files].filter(([, k]) => k === "?").map(([p]) => p);
	if (odd.length) return { why: `${odd.slice(0, 3).join(", ")}${odd.length > 3 ? ` and ${odd.length - 3} more` : ""} changed while read, or are not regular files` };
	const c = changedPaths(new Map(Object.entries(field("files") ?? {})), now.files);
	const paths: string[] = c.commit;
	const expect = new Map(paths.map((p): [string, string] => [p, now.files.get(p) ?? "-"]));
	return { paths, left: c.left, expect };
};

// A contained job is a worktree job whose agent runs in an Apple container (workers/contained; image log-worker, built by
// workers/container/build.sh) named containerName(id), on a network of the same name, both labelled log.job=<id>, with
// a scratch folder <home>/contained/<id>. The record keeps contained { name, image }. The container goes when the job
// ends (events.ts, on close: cleanupJob), when it lands, and with `rexcel tidy` (tidyContainers: every log.job container
// or network whose job is closed, not running and held by no open record, and those jobs' scratch folders).
export const CONTAINER = process.env.CONTAINER || join(homedir(), ".local/container/bin/container");
// Runs of anything not a letter or digit become one "-", none at the end: Apple container refuses a name ending in "-"
// (cel(.) gives "…-."), so "20300102-140500-." is log-20300102-140500 and "…-1.000" stays log-…-1-000.
export const containerName = (id: unknown) => `log-${String(id).replace(/[^A-Za-z0-9]+/g, "-").replace(/-+$/, "")}`;
export const ctr = (args: string[]) => {
	if (!existsSync(CONTAINER)) return { ok: false, out: "", err: "no container CLI" };
	const r = spawnSync(CONTAINER, args, { encoding: "utf8", timeout: 60_000 });
	return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
// Stop and delete a job's container, then its network: { container, network } (true if it was there and went).
export const removeContainer = (job: JobLike) => {
	const name = job.contained?.name ?? containerName(job.id);
	const c = ctr(["rm", "-f", name]);
	const n = ctr(["network", "rm", name]);
	return { container: c.ok, network: n.ok };
};
// The CLI's JSON list, [] when there is no CLI (no container can exist), or null when the CLI is there but its listing
// failed or wasn't JSON (unknown: never read as "none running").
export const listJsonOrNull = (args: string[]): unknown[] | null => {
	if (!existsSync(CONTAINER)) return [];
	const r = ctr(args);
	try {
		const v = r.ok ? JSON.parse(r.out || "[]") : null;
		return Array.isArray(v) ? v : null;
	} catch {
		return null;
	}
};
export const listJson = (args: string[]) => listJsonOrNull(args) ?? [];
// The containers that are running now, by name and by their log.job label (container ls; empty without the CLI), or
// null when the listing failed: then nothing is known to be stopped. Nothing removes one of these.
// A field of a listed container or network (the CLI's JSON: nothing is assumed of its shape), by its path.
export const at = (v: unknown, ...path: string[]): unknown => path.reduce<unknown>((o, k) => (typeof o === "object" && o !== null ? Reflect.get(o, k) : undefined), v);
export const isRunning = (c: unknown) => [at(c, "status"), at(c, "state"), at(c, "status", "state")].some((x) => String(x ?? "").toLowerCase() === "running");
export const runningOf = (list: unknown[] | null) =>
	list && new Set(list.filter(isRunning).flatMap((c) => [at(c, "configuration", "id"), at(c, "id"), at(c, "configuration", "labels", "log.job"), at(c, "configuration", "labels", "log.job") && containerName(at(c, "configuration", "labels", "log.job"))]).filter(Boolean));
export const runningContainers = () => runningOf(listJsonOrNull(["ls", "-a", "--format", "json"]));

export const scratchOf = (job: JobLike, home = logHome()) => job.scratch ?? join(home, "contained", String(job.id));
export const containerOf = (job: JobLike) => job.contained?.name ?? containerName(job.id);


// ---- Directory locks (mkdir), shared by a repo's landings and cleanups (withLock) and a data-repo job's land ----
// Found by model checking (specs/tla): a lock is a folder made by mkdir, holding an "owner" file
// with its holder's token. A waiter that finds it gone between its mkdir and its stat (the holder just let go) tries
// mkdir again, never removes anything; a lock older than staleMs is broken by one breaker at a time, which checks again
// that it is the stale one it saw and renames it aside (breakStale); its holder
// removes it at the end only if the owner file still holds its token (someone broke it meanwhile: theirs now).
// acquireDirLock: { ok: true, token, release } | { ok: false, busy, reason }. waitMs: how long to keep trying (sleepMs
// apart); tries: mkdir attempts per round.
export const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const lockToken = () => `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const ownerOf = (dir: string) => {
	try {
		return readFileSync(join(dir, "owner"), "utf8");
	} catch {
		return undefined;
	}
};
// Break a stale lock (st: the stat that found it stale): true if this call took it away. One breaker at a time (a
// "<lock>.breaking" folder, itself stale after BREAK_STALE_MS), which stats the lock again under it: the one it saw
// stale, still stale, or nothing is done (a faster breaker took it and made a fresh one: eight processes racing for a
// stale lock showed two holders without this). Then it goes aside by one rename, checked to be that one, and is removed.
const BREAK_STALE_MS = 30_000;
const sameDir = (a: Stats, b: Stats) => a.ino === b.ino && a.dev === b.dev;
const breakStale = (lock: string, st: Stats, staleMs: number) => {
	const guard = `${lock}.breaking`;
	try {
		mkdirSync(guard);
	} catch (e) {
		try {
			if (errCode(e) === "EEXIST" && Date.now() - statSync(guard).mtimeMs > BREAK_STALE_MS) rmSync(guard, { recursive: true, force: true }); // a breaker died
		} catch {}
		return false;
	}
	try {
		let now: Stats;
		try {
			now = statSync(lock);
		} catch {
			return false;
		}
		if (!sameDir(now, st) || Date.now() - now.mtimeMs < staleMs) return false;
		const aside = `${lock}.stale.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
		try {
			renameSync(lock, aside);
		} catch {
			return false; // its holder let it go just now
		}
		let moved: Stats | undefined;
		try {
			moved = statSync(aside);
		} catch {}
		if (moved && (!sameDir(moved, st) || Date.now() - moved.mtimeMs < staleMs)) {
			// Not the stale one (its holder let it go and another made one, between the stat and the rename): back it goes.
			try {
				renameSync(aside, lock);
			} catch {} // another waiter already made a new lock: that one stays, and aside is left alone
			return false;
		}
		rmSync(aside, { recursive: true, force: true });
		return true;
	} finally {
		rmSync(guard, { recursive: true, force: true });
	}
};
export type DirLock = { ok: true; token: string; release: () => void; busy?: undefined; reason?: undefined } | { ok: false; busy?: true; reason: string };
export type DirLockOptions = { staleMs?: number; waitMs?: number; sleepMs?: number; tries?: number };
export const acquireDirLock = (lock: string, { staleMs = 600_000, waitMs = 0, sleepMs = 500, tries = 5 }: DirLockOptions = {}): DirLock => {
	const until = Date.now() + waitMs;
	for (;;) {
		let busy = false;
		for (let i = 0; i < tries && !busy; i++) {
			try {
				mkdirSync(lock);
			} catch (e) {
				if (errCode(e) !== "EEXIST") return { ok: false, reason: `${lock}: ${errWhy(e)}` };
				let st: Stats;
				try {
					st = statSync(lock);
				} catch (e2) {
					if (errCode(e2) === "ENOENT") continue; // let go just now: mkdir again, never rm
					return { ok: false, reason: `${lock}: ${errWhy(e2)}` };
				}
				if (Date.now() - st.mtimeMs < staleMs) busy = true;
				else breakStale(lock, st, staleMs);
				continue;
			}
			const token = lockToken();
			try {
				writeFileSync(join(lock, "owner"), token, { flag: "wx" });
			} catch {
				continue; // not ours after all (a broken lock put back over it): never removed here
			}
			const release = () => {
				if (ownerOf(lock) === token) rmSync(lock, { recursive: true, force: true });
			};
			return { ok: true, token, release };
		}
		if (Date.now() >= until) return { ok: false, busy: true, reason: `another holds ${lock}` };
		sleepSync(sleepMs);
	}
};
// A lock in the repo's .git (shared by its worktrees): one landing at a time per repo, and a job-end cleanup never
// removes a worktree or git dir mid-land (cleanupJob); a lock older than 10 min is stale.
export const repoLockPath = (repo: string) => join(sgit(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).out || join(repo, ".git"), "rexcel-land.lock");
export const withLock = <T>(repo: string, fn: () => T, { waitMs = 120_000, ...opts }: DirLockOptions = {}): T | { ok: false; busy: boolean; reason: string } => {
	const lock = repoLockPath(repo);
	const l = acquireDirLock(lock, { waitMs, ...opts });
	if (!l.ok) return { ok: false, busy: !!l.busy, reason: l.busy ? `another landing holds ${lock}` : l.reason };
	try {
		return fn();
	} finally {
		l.release();
	}
};
