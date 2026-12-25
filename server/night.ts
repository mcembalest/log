// The night's fixed routine. At one local time (config `routine`, default 23:30) the server sets the routine's jobs
// as ordinary jobs, the way any thread would (startRun, with a brief and a todo); there is no AI planning step, no
// Tonight card, no hourly ticks and no morning note: a fixed
// routine, no card. The jobs are listed in ROUTINE below or in the config's `jobs`; their reports go to each todo's
// owner as usual. NIGHT.md keeps the rule for what may run unattended.
// When, whether, which jobs, on what and whose account: the config's nightly.* (config.ts). State:
// log_state "night-state": { last (the
// night's date, named by the routine's own date), runs: [{ night, at, name, todo, kind, set|error, id, dir }] }. It
// fires at most once a night; after downtime it runs once on the next start if the time passed unfired, never twice.
// The morning list of landed commits (Todos) carries one line per job from nightResults(since).
import { execFile } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { constants as fsc, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, type Stats, unlinkSync, writeFileSync } from "node:fs";
import { conf } from "./config.ts";
import { getDoc, setDoc } from "./state.ts";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { logHome, placePath, tilde as placeTilde } from "./places.ts";
import { resolveInstanceDir } from "./installation.ts";
import { type StartRunOptions, startRun } from "../workers/runner.ts";
import { git as sgit, readIn } from "../workers/safegit.ts";
import { memoryDb, readTopic, stringOf } from "../memory/memtable.ts";

export interface RoutineJob {
	name: string;
	brief?: string;
	cwd?: string;
	todo?: string;
	db?: boolean;
	note?: string;
	formula?: string;
	kind?: string;
	model?: string;
	account?: "ap" | "personal";
}
export interface NightConfig {
	routine: string;
	enabled: boolean;
	jobs: RoutineJob[];
}
export interface NightRunRecord {
	night: string;
	at: number;
	name: string;
	todo?: string;
	kind: string;
	dir?: string;
	dbError?: string;
	id?: string;
	error?: string;
}
interface NightState {
	last?: string;
	runs?: NightRunRecord[];
}
interface JobFileRecord {
	id?: string;
	closed?: unknown;
	outcome?: string;
	result?: unknown;
	usage?: { cost?: number };
	landed?: unknown;
	todo?: string;
	repo?: string;
	cwd?: string;
}
export interface DigestResult {
	text: string;
	ui?: Buffer;
}
export interface StartNightOptions {
	home: string;
	setJob?: (opts: StartRunOptions) => { id: string };
	now?: () => number;
	every?: number;
	repo?: string;
	digest?: (night: string, t: number) => DigestResult;
	snapshot?: (to: string) => unknown | Promise<unknown>;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? e));
const errCode = (e: unknown): string | undefined => (typeof (e as { code?: unknown } | null)?.code === "string" ? (e as { code: string }).code : undefined);

// The routine. A job with `brief` is set as `> Read /vetdb/brief.md and do it.` (or `formula`) in a cel beside
// `beside`. `todo` is the job's todo, whose owner hears its report.
//
// The night's folder (the class: the Mac never creates, renames or deletes by name inside a folder
// a container can write). A routine job's brief is a template in this repo (night/briefs/<x>.md: read-only to every
// container, changed only by a landed commit); the routine never reads ~/Workers/briefs, which the log shell writes.
// Before the job is set, the Mac makes its folder <log home>/vetdb/<night>/<job name> (fillNight) and fills it:
//   brief.md          the template with tonight's digest (digestOf: today's ~/Code/log commit subjects, today's
//                     decisions-history entries (the memory topic, memtable.ts; git read by safegit's git)
//   UI.md             a copy of ~/Artifacts/Log/UI.md (readIn: a regular file, every folder on its way a real one)
//   night-log.sqlite  `db: true` only: a consistent copy of log.sqlite (VACUUM INTO, read-only on the source)
// then sets it with `--task <that folder>/brief.md`. workers/contained mounts that one folder (never the night's, never
// vetdb) read-only at /vetdb when the record's brief is there and the folder's name is the record's name
// (workers/mountlist.ts lists it). No container can write <log home>/vetdb or any parent of it (the mount lint,
// workers/mountlint-check.ts), so the Mac's mkdir, writes and deletes there go only where it means them to. The files exist when the
// container starts: no waiting. The server removes a folder once its job's record closes (reapCopies, every check), and
// the next routine's start removes any left from an earlier night (sweepCopies); each by lstat, only the names the Mac
// writes, never through a link, one try per folder so one bad entry can't stop the routine.
// vet-memos is a data-repo job: its --cwd must be a subfolder of ~/Artifacts (jobs.ts dataCwd
// refuses the repo's top), has no worktree and doesn't land; the Mac commits its changes when it ends DONE. Its
// "job <id>: <cwd> (data-repo job)" line parses with jobIdOf like a worktree job's.
export const ROUTINE: RoutineJob[] = [
	{ name: "vet-code", brief: "night/briefs/vet-code.md", cwd: placeTilde("log"), todo: "vet-nightly-code", db: true, note: "the code and explainers part" },
	{ name: "vet-memos", brief: "night/briefs/vet-memos.md", cwd: "~/Artifacts/Log", todo: "vet-nightly-memos", note: "the memos part (a data-repo job on ~/Artifacts/Log)" },
];
export const COPY_NAME = "night-log.sqlite";

const pad = (n: number): string => String(n).padStart(2, "0");
const dateOf = (t: number): string => {
	const d = new Date(t);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const hm = (s: unknown): number | undefined => {
	const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? ""));
	return m ? Number(m[1]) * 60 + Number(m[2]) : undefined;
};
const at = (date: string, min: number): number => {
	const [y, m, d] = date.split("-").map(Number);
	return new Date(y, m - 1, d, Math.floor(min / 60), min % 60).getTime();
};

// The night as the config has it: when, whether, which jobs, on what and whose account.
export const readConfig = (home?: string): NightConfig => ({
	routine: conf("nightly.time", home),
	enabled: conf("nightly.on", home),
	jobs: ROUTINE.filter((j) => conf("nightly.jobs", home).includes(j.name)).map((j) => ({ ...j, model: conf("nightly.model", home), account: conf("nightly.account", home) as "ap" | "personal" })),
});

// The night now belongs to: the date of the latest routine time that has come ("2030-01-02" from 23:30 that evening
// until 23:30 the next).
export const nightOf = (cfg: Pick<NightConfig, "routine">, now: number): string => {
	const today = dateOf(now);
	return now >= at(today, hm(cfg.routine) ?? 0) ? today : dateOf(at(today, 12 * 60) - 86_400_000);
};

const tilde = (p?: string): string => (p ?? "").replace(/^~(?=\/|$)/, process.env.HOME ?? "~");

// The job as startRun takes it. `dir`: its night folder (fillNight), whose brief.md it reads at /vetdb.
export const nightRun = (job: RoutineJob, dir?: string): StartRunOptions => {
	const base = job.formula ?? `Read /vetdb/${BRIEF_NAME} and do it${job.note ? ` (${job.note})` : ""}.`;
	const prompt = job.db ? `${base} The database part reads /vetdb/${COPY_NAME}, a read-only copy of log.sqlite the Mac made before your container started (a snapshot from the start of this night's routine): open it with { readOnly: true }. If it isn't there, skip the database part and say so. Raise a gate only for a finding you can't fix within NIGHT.md's auto rules, never just to run.` : base;
	return { prompt, name: job.name, account: job.account, model: job.model, ...(job.cwd && { cwd: tilde(job.cwd) }), ...(job.todo && { todo: job.todo }), ...(job.brief && { brief: join(dir ?? "", BRIEF_NAME) }) };
};
// A consistent copy of the live log.sqlite (VACUUM INTO, read-only on the source) at `to`, a new name in a folder only
// the Mac writes (fillNight's): VACUUM INTO refuses a file that is there.
export const snapshotDb = (from: string, to: string): string => {
	const db = new DatabaseSync(from, { readOnly: true });
	try {
		db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
	} finally {
		db.close();
	}
	return to;
};
// ---- The night's folder: <log home>/vetdb/<night>/<job name> (see the top) ----

export const VETDB = "vetdb";
export const BRIEF_NAME = "brief.md";
export const UI_NAME = "UI.md";
// The only names the Mac writes in a job's night folder, and so the only ones it removes.
const MADE = new Set([BRIEF_NAME, UI_NAME, COPY_NAME]);
const NIGHT_RE = /^\d{4}-\d{2}-\d{2}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const TEMPLATE_RE = /^night\/briefs\/[A-Za-z0-9][\w.-]*\.md$/;
export const nightDir = (home: string, night: string, name: string): string => join(home, VETDB, night, name);
const lst = (p: string): Stats | undefined => {
	try {
		return lstatSync(p);
	} catch (e: unknown) {
		if (errCode(e) === "ENOENT") return undefined;
		throw e;
	}
};
const realDir = (s: Stats | undefined): boolean => !!s && s.isDirectory() && !s.isSymbolicLink();
// A folder of the Mac's: made here if missing (its parent must be one already), and a real folder, never a link.
const macDir = (p: string): void => {
	if (!lst(p)) mkdirSync(p, { mode: 0o755 });
	if (!realDir(lst(p))) throw new Error(`${p}: not a folder (a link or a file): not used`);
};
// A file the Mac writes: a new name, never through a link.
const writeNew = (p: string, data: string | Buffer): void => writeFileSync(p, data, { flag: (fsc.O_WRONLY | fsc.O_CREAT | fsc.O_EXCL | fsc.O_NOFOLLOW) as unknown as string, mode: 0o644 });
// Remove a job's night folder: by lstat, only regular files named in MADE, then the folder. Anything else (a link, a
// folder, another name) is left and named; the folder stays then. A link is never followed, the folder itself included.
export const removeMade = (dir: string): void => {
	const st = lst(dir);
	if (!st) return;
	if (!realDir(st)) throw new Error(`${dir}: ${st.isSymbolicLink() ? "a symlink" : "not a folder"}, not made by the Mac: left`);
	const left: string[] = [];
	for (const n of readdirSync(dir)) {
		const p = join(dir, n);
		const s = lst(p);
		if (s && MADE.has(n) && s.isFile()) unlinkSync(p);
		else if (s) left.push(n);
	}
	if (left.length) throw new Error(`${dir}: left ${left.join(", ")} (not made by the Mac)`);
	rmdirSync(dir);
};
// The brief template of a routine job: only night/briefs/<x>.md from the private instance (ops/night/briefs or night/briefs)
// or this repo (readIn: a regular file, no link).
export const templateOf = (job: Pick<RoutineJob, "brief">, repo: string): string => {
	if (!TEMPLATE_RE.test(String(job.brief ?? ""))) throw new Error(`its brief ${job.brief} is not a template in night/briefs/ (the routine reads no other)`);
	const inst = resolveInstanceDir(repo);
	for (const [base, rel] of [[inst, `ops/${job.brief}`], [inst, job.brief!], [repo, job.brief!]] as const) {
		const r = readIn(base, rel, { max: 1 << 20 });
		if ("buf" in r && r.buf) return r.buf.toString("utf8");
	}
	const r = readIn(repo, job.brief!, { max: 1 << 20 });
	throw new Error(`${job.brief}: ${("why" in r && r.why) || "not there"}`);
};
// Resolve the git checkout for nightly commit digests: an isolated release snapshot (~/.log/releases/<id>) has no .git,
// so fall back to the configured log repo (placePath("log")) when `repo` itself is not a git worktree.
export const gitRepoOf = (repo: string, home = homedir()): string => (existsSync(join(repo, ".git")) ? repo : placePath("log", home));

// Tonight's digest for the briefs: the subjects of the log repo's commits since `since` (safegit's git, in the Mac's own
// checkout `repo`), the entries of the memory topic decisions-history dated `night` (each "- <date> …" line and the
// indented lines under it; memtable.ts, a row of log.sqlite), and the bytes of ~/Artifacts/Log/UI.md. ~/Artifacts is the
// log shell's to write: it is read by safegit readIn (every folder on the way a real one, the file opened O_NOFOLLOW,
// checked again after), so no link there makes the Mac copy another file into the job's folder. { text, ui } (ui
// undefined when unreadable).
export const digestOf = ({ repo, night, since, home = homedir(), mem = logHome() }: { repo: string; night: string; since: number; home?: string; mem?: string }): DigestResult => {
	const out = [`### Commits to ${placeTilde("log")} since ${new Date(since).toISOString().slice(0, 16)}Z`];
	const g = sgit(gitRepoOf(repo, home), ["log", `--since=${new Date(since).toISOString()}`, "--format=%h %s", "HEAD"], { timeout: 30_000 });
	out.push(...(g.ok ? (g.out ? g.out.split("\n").map((l) => `- ${l}`) : ["- none"]) : [`- (git log failed: ${g.err.split("\n")[0]})`]));
	out.push("", `### Decisions dated ${night} (the memory topic decisions-history)`);
	let d: { text?: unknown; why?: string } | undefined;
	try {
		d = readTopic(memoryDb(mem), "decisions-history") as { text?: unknown; why?: string } | undefined;
	} catch (e: unknown) {
		d = { why: errText(e) };
	}
	if (d?.text !== undefined) {
		const got: string[] = [];
		let on = false;
		for (const l of stringOf(d.text).split("\n")) {
			if (/^- /.test(l)) on = l.startsWith(`- ${night}`);
			else if (!/^\s+\S/.test(l)) on = false;
			if (on) got.push(l);
		}
		out.push(...(got.length ? got : ["- none"]));
	} else out.push(`- (not read: ${d?.why ?? "not there"})`);
	const u = readIn(placePath("artifacts", home), "Log/UI.md", { max: 8 << 20 });
	const uiBuf = "buf" in u ? u.buf : undefined;
	const uiWhy = "why" in u ? u.why : undefined;
	out.push("", `### The UI memo`, uiBuf ? `~/Artifacts/Log/UI.md as it was at the routine's start: /vetdb/${UI_NAME} (${uiBuf.length} bytes).` : `~/Artifacts/Log/UI.md was not copied (${uiWhy ?? "not there"}).`);
	return { text: out.join("\n"), ui: uiBuf };
};
// Make and fill a job's night folder before it is set (see the top). Resolves to { dir, dbError? }; throws when its
// brief can't be written (the job is then not set).
export const fillNight = async (
	home: string,
	night: string,
	job: RoutineJob,
	{ repo, digest, snapshot }: { repo: string; digest: DigestResult; snapshot: (to: string) => unknown | Promise<unknown> },
): Promise<{ dir: string; dbError?: string }> => {
	if (!NIGHT_RE.test(night) || !NAME_RE.test(String(job.name))) throw new Error(`no night folder for ${night}/${job.name}`);
	const brief = templateOf(job, repo);
	macDir(join(home, VETDB));
	macDir(join(home, VETDB, night));
	const dir = nightDir(home, night, job.name);
	removeMade(dir); // one from a routine that stopped before setting it
	mkdirSync(dir, { mode: 0o755 });
	writeNew(join(dir, BRIEF_NAME), brief.replaceAll("{{night}}", night).replaceAll("{{digest}}", digest.text));
	if (digest.ui) writeNew(join(dir, UI_NAME), digest.ui);
	const r: { dir: string; dbError?: string } = { dir };
	if (job.db)
		try {
			await snapshot(join(dir, COPY_NAME));
		} catch (e: unknown) {
			r.dbError = errText(e).slice(0, 200); // the job still runs; its formula skips the database part
		}
	return r;
};
// Walk <home>/vetdb/<night>/<name>, removing each folder `drop(night, name)` says, each in its own try. Returns the
// problems, one line each (never throws).
const walkNight = (home: string, drop: (night: string, name: string) => boolean): string[] => {
	const bad: string[] = [];
	const root = join(home, VETDB);
	let nights: string[] = [];
	try {
		const s = lst(root);
		if (!s) return bad;
		if (!realDir(s)) return [`${root}: not a folder: left`];
		nights = readdirSync(root);
	} catch (e: unknown) {
		return [`${root}: ${errCode(e) ?? errText(e)}`];
	}
	for (const night of nights) {
		const nd = join(root, night);
		try {
			if (!NIGHT_RE.test(night) || !realDir(lst(nd))) throw new Error(`${nd}: not a night folder the Mac made: left`);
			for (const name of readdirSync(nd))
				try {
					if (drop(night, name)) removeMade(join(nd, name));
				} catch (e: unknown) {
					bad.push(errText(e));
				}
			if (!readdirSync(nd).length) rmdirSync(nd);
		} catch (e: unknown) {
			bad.push(errText(e));
		}
	}
	return bad;
};
const runOf = (home: string, night: string, name: string): NightRunRecord | undefined => ((getDoc("night-state", {}, home) as NightState).runs ?? []).findLast((r) => r.night === night && r.name === name && r.dir);
const open = (home: string, id?: string): boolean => {
	const rec = id && /^[\w.+-]+$/.test(id) ? readJson<JobFileRecord | undefined>(`${home}/jobs/${id}.json`, undefined) : undefined;
	return !!rec && !rec.closed;
};
// The server's delete: a folder whose job's record is closed or gone, or whose job was not set. One with no run yet (the
// routine is filling it), or whose set printed no job id, stays (the next routine's sweep takes it).
export const reapCopies = (home: string): string[] =>
	walkNight(home, (night, name) => {
		const r = runOf(home, night, name);
		return !!r && (r.error ? true : r.id ? !open(home, r.id) : false);
	});
// A routine's start: every folder of an earlier night, unless its job is still open (reapCopies takes it when it closes).
export const sweepCopies = (home: string, tonight: string): string[] => walkNight(home, (night, name) => night < tonight && !open(home, runOf(home, night, name)?.id));
// ---- The morning's results ----

const readJson = <T>(file: string, fallback: T): T => {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as T;
	} catch {
		return fallback;
	}
};
const money = (n?: number): string => `$${(n ?? 0).toFixed(2)}`;

// One computed line per routine job run since `since` (ms): its result line and cost. For the morning list Todos
// delivers (card 3): `nightResults(since)` → ["vet-code: DONE, 3 fixes ($1.20)", …].
// An agent job's outcome, result and cost come from its own record in $REXCEL_HOME/jobs.
export const nightResults = (since = 0, home = logHome()): string[] => {
	const runs = (getDoc("night-state", {}, home) as NightState).runs ?? [];
	return runs
		.filter((r) => r.at >= since)
		.map((r) => {
			if (r.error) return `${r.name}: not set (${r.error})`;
			const j = r.id ? readJson<JobFileRecord | undefined>(`${home}/jobs/${r.id}.json`, undefined) : undefined;
			if (!j) return `${r.name}: no record`;
			const result = String(j.result ?? "").split("\n")[0].slice(0, 160);
			return `${r.name}: ${j.outcome}${result ? `, ${result}` : ""} (${money(j.usage?.cost)})`;
		});
};

// ---- Running it ----

// setJob, now, digest and snapshot are replaceable so a test can run a night without one.
export const startNight = ({
	home,
	setJob = (opts) => startRun({ ...opts, home }),
	now = Date.now,
	every = 20_000,
	repo = join(import.meta.dirname, ".."),
	digest = (night, t) => digestOf({ repo: gitRepoOf(repo), night, since: t - 86_400_000, mem: home }),
	snapshot = (to) => snapshotDb(`${home}/log.sqlite`, to),
}: StartNightOptions) => {
	const write = (s: NightState): void => setDoc("night-state", s, home);
	const said = new Set<string>(); // a problem the reap finds every check is said once
	const say = (what: string, bad: string[]): void => {
		for (const b of bad) if (!said.has(b)) said.add(b), console.log(`log: night ${what}:`, b);
	};
	let busy = false;
	const check = async (): Promise<void> => {
		say("reap", reapCopies(home)); // a closed job's night folder goes (the server's own delete, see the top)
		if (busy) return;
		try {
			const cfg = readConfig(home);
			const t = now();
			const D = nightOf(cfg, t);
			const s = getDoc("night-state", {}, home) as NightState;
			if (s.last === D) return;
			if (!cfg.enabled) return write({ ...s, last: D }); // a skipped night stays skipped when the routine is turned on again
			busy = true;
			const runs = (s.runs ?? []).slice(-60);
			write({ last: D, runs }); // before setting: a crash mid-routine never fires the night twice
			console.log(`log: night routine (${D}): ${cfg.jobs.map((j) => j.name).join(", ")}`);
			say("sweep", sweepCopies(home, D)); // fallback: folders left from an earlier night go
			let dg: DigestResult | undefined;
			for (const job of cfg.jobs) {
				const r: NightRunRecord = { night: D, at: now(), name: job.name, todo: job.todo, kind: job.kind ?? "agent" };
				let dir: string | undefined;
				try {
					if (job.db && !job.brief) throw new Error("db: true needs a brief template (the copy goes in its night folder)");
					if (job.brief) {
						// Its folder is made and filled before the set, so it is there when the container starts.
						dg ??= digest(D, t);
						const f = await fillNight(home, D, job, { repo, digest: dg, snapshot });
						dir = f.dir;
						r.dir = `${D}/${job.name}`;
						if (f.dbError) {
							r.dbError = f.dbError;
							console.log("log: night snapshot failed:", r.dbError);
						}
					}
					r.id = setJob(nightRun(job, dir)).id;
				} catch (e: unknown) {
					r.error = errText(e).slice(0, 200);
					console.log(`log: night ${job.name} not set:`, r.error);
					if (dir && !r.id)
						try {
							removeMade(dir);
						} catch (e2: unknown) {
							console.log("log: night:", errText(e2));
						}
				}
				runs.push(r);
				write({ last: D, runs: runs.slice(-60) });
			}
		} catch (e: unknown) {
			console.log("log: night check failed", e);
		} finally {
			busy = false;
		}
	};
	// A fresh install: the night in progress counts as fired, so the first start runs nothing stale.
	if (!getDoc("night-state", undefined, home)) write({ last: nightOf(readConfig(home), now()), runs: [] });
	check();
	return setInterval(check, every).unref();
};

// `bun night.ts [home]` prints the routine and tonight's time, then the last results.
if (import.meta.url === `file://${process.argv[1]}`) {
	const home = process.argv[2] ?? logHome();
	const cfg = readConfig(home);
	const D = nightOf(cfg, Date.now());
	console.log(`routine at ${cfg.routine} (night ${D}):`);
	for (const j of cfg.jobs) console.log(`- ${j.name}:`, nightRun(j, j.brief ? nightDir(home, D, j.name) : undefined));
	console.log(nightResults(0, home).join("\n"));
}

// Resolve the web build directory for a landed night job, or undefined when the job wasn't on the log repo.
export const webBuildDirFor = (job: Pick<JobFileRecord, "repo" | "cwd"> | undefined, home = homedir()): string | undefined => {
	const raw = String(job?.repo ?? job?.cwd ?? "").trim();
	if (!raw) return undefined;
	const target = resolve(raw.startsWith("~/") ? join(home, raw.slice(2)) : raw);
	const logRepo = resolve(placePath("log", home));
	if (target !== logRepo) return undefined;
	const webDir = join(logRepo, "web");
	return existsSync(join(webDir, "package.json")) ? webDir : undefined;
};

// The night's jobs land themselves once DONE (Workers landed them by hand each morning): `rexcel land`, then the web
// build when the job was on the log repo. log.ts calls it a minute after the DONE, once the record has closed.
export const landRoutine = (job: JobFileRecord | undefined, home = logHome(), jobs: RoutineJob[] = ROUTINE): boolean => {
	if (!job?.id || job.landed || !jobs.some((r) => r.todo === job.todo)) return false;
	const id = job.id;
	const env = { ...process.env, REXCEL_HOME: home, LOG_HOME: home, PATH: `${homedir()}/.bun/bin:${process.env.PATH}` };
	setTimeout(() => {
		execFile("rexcel", ["land", id], { env, timeout: 300_000 }, (e, out, err) => {
			console.log(`night: land ${id}: ${String(e ? err || out || e.message : out).trim().split("\n")[0]}`);
			const webDir = !e ? webBuildDirFor(job) : undefined;
			if (webDir)
				execFile("bun", ["run", "build"], { cwd: webDir, env, timeout: 300_000 }, (b) => b && console.log(`night: web build after ${id} failed`, b.message));
		});
	}, 60_000).unref();
	return true;
};
// A night job's DONE note needs nobody (it lands itself; the morning list carries it): no Workers wake for it.
export const quietNight = (job: JobFileRecord | undefined, jobs: RoutineJob[] = ROUTINE): boolean => job?.outcome === "DONE" && jobs.some((r) => r.todo === job.todo);
