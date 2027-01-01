// Workers. A job is one program that Rex starts, supervised by this file and written to one record. Nothing is typed into
// a terminal and no screen is read: the prompt goes in on stdin, and the outcome is the program's structured result and
// exit code.
//
//   startRun   writes the record (<home>/jobs/ID.json, and its row in log.sqlite's runs), then asks Rex for a window
//              in the `jobs` session running `runner.ts exec ID`.
//   execRun    is that window's program: it runs Claude or a command, prints readable lines, and settles the record.
//   sweepRuns  is the server's part: it tells the thread that set a job how it ended, and closes a job whose process died.
//
// A job settles DONE, VERIFIED, FAILED, stopped, or "asking": its last line was ASK:, the record stays open, and
// replyRun resumes the same conversation with the answer. A reply to a running job steers that attempt only; a job that
// ended goes on only by resumeRun, an explicit control.
import { parseNotify, type JobNotify } from "./job-notify.ts";
import { admissionBlockers, computeCommand, hostCapacity, shellEnvironment, workerPath } from "./capacity.ts";
import { currentInstallation } from "../server/installation.ts";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { conf } from "../server/config.ts";
import { geminiWorkerModelId, isGeminiWorkerModel, PERSONAL_CLAUDE_DIR, workerAccountConflict, workerSelection } from "../harness/drivers.ts";
import { GEMINI_4_HELIUM } from "../harness/google-decisions.ts";
import { logHome, worktreeRoot } from "../server/places.ts";
import { hasSecretSync, readSecretSync } from "../server/secrets.ts";
import { admitRunSteer, beginRunResume, commitRunContinuation, finishRunSettlement, claimPublish, claimWaiting, closeRunAttempt, listRuns, markRunStale, openRunAttempt, peekRunSteers, readRunAttemptGate, retireUnlaunchedResumes, putJobRun, readRun, registerWaiting, runStaleState, supersedeLane, takeAttemptSteers, unsettledRuns, waitingRuns, withdrawRunSteer, writeRunDelivery, writeRunProgress, type AdmitGuard, type QueuedRunSteer } from "../server/runs.ts";
import { cleanupJob, installHook, toplevel } from "./jobs-lifecycle.ts";
import { containerOf, trustWorktree } from "./jobs-shared.ts";
import { FAIL, OK, openStore as openJobs } from "./jobs-store.ts";
import { dataCwd, dataFormula, landData, makeDataJob, makeWorktree, worktreeFormula } from "./jobs-worktree.ts";
import { pgidAlive, reapProcessGroup, reapProcessGroupSync, verifyOwnedProcessGroup } from "./process-tree.ts";
import { watchJobEvents, type JobEventsWatcher } from "./rex-events.ts";
import { computeSchedulerMetrics, discardStaged, findReusableCheckpoint, oneLine, parseStreamLine, publishFile, validateCheckpoint, type CheckpointSpec, type PublishSpec, type SchedulerMetrics, type StreamEvent } from "./scheduler.ts";
import { ownerCongestionSignal } from "../usage/congestion.ts";
export { parseStreamLine };
export type { CheckpointSpec, PublishSpec, SchedulerMetrics, StreamEvent };

const SELF = fileURLToPath(import.meta.url);
const REX_SESSION = "jobs";
const TICK_MS = 3_000;
const CONNECTED_TICK_MS = 15_000;
const recordCheckMs = () => Number(process.env.LOG_RUN_RECORD_CHECK_MS) || 2_000; // how often a runner checks that its job's record is still there
const START_MS = 60_000; // a queued job whose window never ran it is failed after this
const RULES = "You are running unattended as a job: nobody sees questions as you go. End your last message with one line: DONE: and the result, FAILED: and why, or ASK: and the question if you need an answer before you can go on. If you open or update a PR, include its URL, head SHA, CI status, and Todo: <id> in DONE: (done building is not done integrating).";
// Worker Keychain item names, read at use time from the home's active installation profile (instance-config.ts), so a
// profile adopted live stays pending until restart here too, and a restart switches every runner path at once.
export const apKeyItem = (home?: string): string => currentInstallation(home).claudeWork; // a job's AP sign-in (container and Mac, decoupled from interactive ~/.claude)
export const personalKeyItem = (home?: string): string => currentInstallation(home).claudePersonal; // a contained job's own sign-in on the personal plan
export const apGeminiKeyItem = (home?: string): string => currentInstallation(home).geminiWork; // AP Tier 3 Gemini API key (covered by credits)
export const personalGeminiKeyItem = (home?: string): string => currentInstallation(home).geminiPersonal; // Personal Gemini API key
export const workerKeyItems = (home?: string) => ({ ap: apKeyItem(home), personal: personalKeyItem(home), apGemini: apGeminiKeyItem(home), personalGemini: personalGeminiKeyItem(home) });
const claudeKeyItem = (account: RunRecord["account"], home?: string): string => (accountOfJob(account) === "personal" ? personalKeyItem(home) : apKeyItem(home));
const geminiKeyItem = (account: RunRecord["account"], home?: string): string => (accountOfJob(account) === "personal" ? personalGeminiKeyItem(home) : apGeminiKeyItem(home));
// Which worker sign-ins exist (presence only; never reads a secret's value), for the model picker and readiness checks.
export const workerReadiness = (home?: string, has: (item: string) => boolean = hasKey) => {
	const k = workerKeyItems(home);
	return { workerReady: { ap: has(k.ap), personal: has(k.personal) }, geminiReady: { ap: has(k.apGemini), personal: has(k.personalGemini) } };
};
/** @deprecated boot-time snapshots for tests; runtime paths call the accessors above. */
export const AP_KEY_ITEM = apKeyItem();
/** @deprecated */ export const PERSONAL_KEY_ITEM = personalKeyItem();
/** @deprecated */ export const AP_GEMINI_KEY_ITEM = apGeminiKeyItem();
/** @deprecated */ export const PERSONAL_GEMINI_KEY_ITEM = personalGeminiKeyItem();
const PI_BIN = join(homedir(), ".local", "bin", "pi");
export const PI_MODELS_JSON = JSON.stringify({
	providers: {
		google: {
			models: [
				{
					id: GEMINI_4_HELIUM.id,
					name: GEMINI_4_HELIUM.name,
					api: GEMINI_4_HELIUM.api,
					reasoning: GEMINI_4_HELIUM.reasoning,
					input: GEMINI_4_HELIUM.input,
					cost: GEMINI_4_HELIUM.cost,
					contextWindow: GEMINI_4_HELIUM.contextWindow,
					maxTokens: GEMINI_4_HELIUM.maxTokens,
				},
			],
		},
	},
}, null, 2);
const ensurePiAgentDir = (home: string): string => {
	const dir = join(home, "pi-worker");
	mkdirSync(dir, { recursive: true });
	// Stored Pi auth takes precedence over the per-job environment key.
	const authPath = join(dir, "auth.json");
	if (existsSync(authPath)) {
		let empty = false;
		try {
			const stored = JSON.parse(readFileSync(authPath, "utf8"));
			empty = !!stored && typeof stored === "object" && !Array.isArray(stored) && !Object.keys(stored).length;
		} catch {}
		if (!empty) throw new Error("Shared Pi worker auth would override the selected account");
	}
	const p = join(dir, "models.json");
	if (!existsSync(p) || readFileSync(p, "utf8") !== PI_MODELS_JSON) writeFileSync(p, PI_MODELS_JSON);
	return dir;
};
const CONTAINED_BIN = join(dirname(fileURLToPath(import.meta.url)), "contained");
const CONTAINER_BIN = process.env.CONTAINER || join(process.env.HOME || "", ".local/container/bin/container");

export type RunKind = "agent" | "shell";

export interface RunProgress {
	turns: number;
	sessionId?: string;
	lastTool?: string;
	lastText?: string;
	tokens?: number;
	cost?: number;
}

export interface RunRecord {
	id: string;
	runner: "structured";
	kind: RunKind;
	name: string;
	cwd: string;
	prompt?: string;
	cmd?: string;
	formula?: string;
	model?: string;
	from?: string;
	notify?: JobNotify; // how its settle reaches the owner (job-notify.ts); absent = wake
	todo?: string;
	parent?: string;
	dependsOn?: string[];
	heavy?: boolean;
	requestKey?: string;
	requestDigest?: string; // the keyed request as sent; a launched job's cwd and prompt are no longer what was asked
	via?: string; // direct origin ("mcp:APP" or "thread:ID"); nonces are local to that origin
	workspace?: string; // the name a direct submission used for its folder
	lane?: string;
	supersedes?: string;
	replacedBy?: { job: string; at: number };
	stale?: { by?: string; at: number; reason: string };
	checkpoint?: CheckpointSpec;
	publish?: PublishSpec;
	reusedFrom?: string;
	savedMs?: number;
	account?: "ap" | "personal";
	host?: string; // pinned host identity; reply/open/exec fail closed on mismatch
	resume?: string; // the Claude session the next attempt continues
	block?: string; // the Rex block it runs in
	terminalAttempt?: number; // generation of an attempt that closed before its program started as well as normal terminal attempts
	told?: number; // the settle (its end) its thread was told of
	deliveryAttempts?: number;
	recovered?: boolean;
	outcome: string;
	set: number;
	start?: number;
	end?: number;
	queueMs?: number;
	wall?: number;
	wastedMs?: number;
	closed?: number;
	closedBy?: string;
	result?: string;
	pid?: number;
	child?: number; // the program's own process group leader, which outlives a runner that was killed outright
	pgid?: number; // explicit process group ID (= child for detached uncontained workers)
	logFile: string;
	progress: RunProgress;
	usage?: { tokens?: number; cost?: number; calls?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number; confidence?: string };
	repo?: string;
	worktree?: string;
	branch?: string;
	brief?: string;
	briefCopy?: string;
	base?: string;
	gitDir?: string;
	contained?: { name: string; image: string; allow?: string[] };
	data?: any;
	landed?: any;
	runs: Array<{ start: number; end?: number; outcome?: string; result?: string }>;
	events: Array<{ at: number; kind: string; text?: string }>;
}

export interface StartRunOptions {
	kind?: RunKind;
	name?: string;
	cwd?: string;
	prompt?: string;
	cmd?: string;
	model?: string;
	dependsOn?: string[];
	heavy?: boolean;
	requestKey?: string;
	requestDigest?: string; // required with a key on an agent job
	via?: string;
	workspace?: string;
	admit?: AdmitGuard;
	defer?: boolean; // register it and return; kickSoon or the server's sweep starts it
	lane?: string;
	supersedes?: string;
	checkpoint?: { path: string; inputs?: string[] };
	publish?: { from: string; to: string };
	parent?: string;
	todo?: string;
	from?: string;
	notify?: JobNotify;
	allow?: string[];
	uncontained?: boolean;
	home?: string;
	image?: string;
	account?: "ap" | "personal"; // who pays; the contact card's choice when left out
	host?: string; // optional explicit host pin; defaults to currentHostId()
	brief?: string; // a file the job reads, mounted read-only when it runs contained
}

export const currentHostId = (env: NodeJS.ProcessEnv = process.env): string =>
	(env.LOG_HOST_ID?.trim() || hostname()).toLowerCase();

export const assertPinnedHost = (job: Pick<RunRecord, "id" | "host">, host = currentHostId()): void => {
	if (!job.host) return;
	const pinned = job.host.trim().toLowerCase();
	const current = host.trim().toLowerCase();
	if (pinned && pinned !== current) {
		throw new Error(`${job.id} is pinned to host ${pinned} (current host: ${current})`);
	}
};

const pad2 = (n: number) => String(n).padStart(2, "0");

export const makeRunId = (at = Date.now()): string => {
	const d = new Date(at);
	const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
	return `run-${stamp}-${randomBytes(3).toString("hex")}`;
};

export const extractVerdict = (
	text: string,
	isError: boolean,
	exitCode: number,
	opts: { allowEmpty?: boolean } = {},
): { outcome: string; result: string } => {
	const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
	for (let i = lines.length - 1; i >= 0; i--) {
		const m = lines[i].match(/^(DONE|VERIFIED|FAILED|ASK):(?:\s*(.*))?$/);
		if (!m) continue;
		const tag = m[1];
		if (tag === "ASK") return { outcome: "asking", result: oneLine(m[2], 400) };
		if (tag === "FAILED") return { outcome: "FAILED", result: oneLine(m[2] || "no reason given", 400) };
		if (!isError && exitCode === 0) return { outcome: tag, result: oneLine(m[2] || tag, 400) };
	}
	if (isError || exitCode !== 0) {
		return { outcome: "FAILED", result: oneLine(lines.at(-1) || `exited ${exitCode}`, 400) };
	}
	if (!lines.length && !opts.allowEmpty) {
		return { outcome: "FAILED", result: "empty agent result" };
	}
	return { outcome: "DONE", result: oneLine(lines.at(-1) || "DONE", 400) };
};

export type DepCheck = { state: "ready" } | { state: "wait"; waitingOn: string } | { state: "failed"; failedId: string; outcome: string };

const DEP_FAIL = new Set([...FAIL, "stopped", "removed", "replaced"]);

export const depState = (dependsOn: string[] | undefined, lookup: (id: string) => { outcome?: string; status?: string } | undefined): DepCheck => {
	if (!dependsOn?.length) return { state: "ready" };
	let waitingOn: string | undefined;
	for (const id of dependsOn) {
		const dep = lookup(id);
		const st = dep?.outcome ?? dep?.status;
		if (st && DEP_FAIL.has(st)) return { state: "failed", failedId: id, outcome: st };
		if (!st || !OK.has(st)) waitingOn ??= id;
	}
	return waitingOn ? { state: "wait", waitingOn } : { state: "ready" };
};

type Store = { dir: string; read: (id: string) => RunRecord | undefined; all: () => RunRecord[]; open: () => RunRecord[]; write: (job: RunRecord) => RunRecord };
const openStore = (home = logHome()): Store => (openJobs as (home: string) => any)(home);

const event = (job: RunRecord, kind: string, text?: string) => {
	job.events.push({ at: Date.now(), kind, ...(text ? { text } : {}) });
};

const lookupOutcome = (store: Store, home: string) => (id: string) => store.read(id) ?? readRun(id, home);

const alive = (pid?: number) => {
	if (!pid) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

// A runner killed outright can't stop its program, which would go on working (and spending) with nobody listening.
// Reap the whole process group only if it still belongs to this attempt (guards against PID reuse).
const reapChild = async (job: RunRecord) => {
	const pgid = job.pgid ?? job.child;
	if (!pgid || !job.start || job.contained) return;
	if (!verifyOwnedProcessGroup(pgid, job.start, { endedAt: job.end })) return;
	const r = await reapProcessGroup(pgid);
	if (r.signalled) event(job, "reaped", `its program (${pgid}) was still running${r.escalated ? " (SIGKILL)" : ""}`);
};

const reapChildSync = (job: RunRecord) => {
	const pgid = job.pgid ?? job.child;
	if (!pgid || !job.start || job.contained) return;
	if (!verifyOwnedProcessGroup(pgid, job.start, { endedAt: job.end })) return;
	const r = reapProcessGroupSync(pgid);
	if (r.signalled) event(job, "reaped", `its program (${pgid}) was still running${r.escalated ? " (SIGKILL)" : ""}`);
};

const reuseCheckpoint = (store: Store, job: RunRecord, prior: RunRecord, home: string): RunRecord => {
	const now = Date.now();
	const ck = prior.checkpoint!;
	job.reusedFrom = prior.id;
	job.savedMs = prior.wall ?? 0;
	job.queueMs = 0;
	job.checkpoint = {
		...job.checkpoint!,
		sha256: ck.sha256,
		size: ck.size,
		...(ck.inputsHash ? { inputsHash: ck.inputsHash } : {}),
		valid: true,
		validatedAt: now,
	};
	if (job.publish) {
		const src = existsSync(job.publish.from) ? job.publish.from : job.checkpoint.path;
		if (existsSync(src)) {
			publishFile(src, job.publish.to, job.id);
			job.publish.publishedAt = now;
			event(job, "published", job.publish.to);
		}
	}
	event(job, "reused", `reused validated checkpoint from ${prior.id}`);
	return settle(store, job, "DONE", `reused validated checkpoint from ${prior.id}`, home);
};

// Ends the current attempt. Every outcome but "asking" closes the record, cleans up after it and lets its dependents go.
const settle = (store: Store, job: RunRecord, outcome: string, result: string, home: string, afterClaim?: () => void) => {
	const lastAttempt = (job.outcome === "queued" || job.outcome === "waiting") && !job.pid && !job.end ? job.runs.length + 1 : job.runs.length;
	const token = `${process.pid}:${Date.now()}:${Math.random()}`;
	const sealed = closeRunAttempt(job.id, lastAttempt, home, { pid: job.pid, settlement: token });
	if (sealed.stale) {
		const fresh = store.read(job.id);
		if (!fresh) throw Error("Stale settlement; job record unavailable");
		return fresh;
	}
	afterClaim?.();
	const now = Date.now();
	const wall = job.start ? Math.max(0, now - job.start) : 0;
	const queueMs = job.queueMs ?? (job.start ? Math.max(0, job.start - job.set) : job.reusedFrom ? 0 : Math.max(0, now - job.set));
	const wastedMs = outcome === "stopped" || outcome === "replaced" || outcome === "FAILED" ? wall : 0;
	Object.assign(job, { terminalAttempt: lastAttempt, outcome, result: oneLine(result, 400), end: now, wall, queueMs, wastedMs, pid: undefined });
	const last = job.runs.at(-1);
	if (last && !last.end) Object.assign(last, { end: now, outcome, result: job.result });
	// The attempt is over: from here every steer is refused, and only a resume (or the answer to an ASK) starts another.
	if (sealed.dropped.length) event(job, "steer-dropped", `${sealed.dropped.length} undelivered steer(s) refused at close of attempt ${job.runs.length}`);
	event(job, outcome === "asking" ? "asking" : "closed", `${outcome}: ${job.result}`);
	if (outcome !== "asking") Object.assign(job, { closed: now, closedBy: outcome });
	store.write(job);
	if (outcome === "asking") { finishRunSettlement(job.id, lastAttempt, token, home); return job; }
	try {
		if (job.data && outcome === "DONE" && !runStaleState(job.id, home).stale) (landData as any)(store, job, now, home); // its edits, committed by the Mac
		if (job.contained) cleanupJob(store as any, job, { at: now, home });
	} finally { finishRunSettlement(job.id, lastAttempt, token, home); }
	kickDependents(home);
	return job;
};

const rexExec = (args: string[]) => {
	const rexEnv = { ...process.env, PATH: workerPath(process.env.PATH) };
	return execFileSync("rex", args, { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"], env: rexEnv }).trim();
};
const cleanRexLabel = (label: string) => label.replace(/[^\w .-]+/g, " ").trim().slice(0, 40) || "job";

export const detachedBlockRequest = (
	label: string,
	cwd: string,
	cmd: string[],
	opts?: { idempotencyKey?: string },
) => ({
	flavor: "com.superlogical.terminal.shell",
	label: cleanRexLabel(label),
	...(opts?.idempotencyKey ? { idempotency_key: opts.idempotencyKey.slice(0, 128) } : {}),
	options: {
		shell: "none",
		login: false,
		cwd,
		exit: { on_completion: true, quick_exit_threshold_ms: 0 },
		command: cmd,
	},
});

// The window an agent job runs in. LOG_RUN_LAUNCH=direct (the tests) runs the same program with no Rex.
const openWindow = (label: string, cwd: string, cmd: string[], opts?: { direct?: boolean }) => {
	const name = cleanRexLabel(label);
	const shellFlag = opts?.direct ? ["--shell=none"] : [];
	const inSession = () => rexExec(["window", "new", "-s", REX_SESSION, name, "--focus=false", ...shellFlag, "--cwd", cwd, "--", ...cmd]);
	try {
		return inSession();
	} catch (e: any) {
		if (!/not found/.test(String(e?.stderr ?? e))) throw e;
		return rexExec(["new", REX_SESSION, "--window", name, ...shellFlag, "--cwd", cwd, "--", ...cmd]);
	}
};
// Detached block for shell jobs: zero window churn, same rex events / OSC 7501 / capture lifecycle.
const openDetachedBlock = (label: string, cwd: string, cmd: string[], opts?: { idempotencyKey?: string }) => {
	const req = detachedBlockRequest(label, cwd, cmd, opts);
	try {
		return rexExec(["api", "call", "-s", REX_SESSION, "session.new_block", JSON.stringify(req)]);
	} catch (e: any) {
		if (!/not found/.test(String(e?.stderr ?? e))) throw e;
		return openWindow(label, cwd, cmd, { direct: true });
	}
};
// A contained job's own copy of what it works on, made when it starts, so one that waited sees what landed meanwhile.
const prepare = (store: Store, job: RunRecord, home: string) => {
	const data: any = dataCwd(job.cwd);
	const made: any = data && !data.why ? makeDataJob(job, { home }) : makeWorktree(job, worktreeRoot(), { contained: true, home, store } as any);
	if (made.error) throw new Error(made.error);
	if (made.data) job.data = made.data;
	else Object.assign(job, { repo: made.repo, worktree: made.worktree, branch: made.branch, base: made.base, gitDir: made.gitDir, briefCopy: made.briefCopy, cwd: made.worktree });
	// What the agent must know about where it runs.
	job.prompt = job.data ? dataFormula(job.formula, job) : worktreeFormula(job.formula, job);
};
export const launchCommand = (jobId: string, home: string, env: NodeJS.ProcessEnv = process.env, attempt?: number): string[] => [
	"env",
	`LOG_HOME=${home}`,
	`REXCEL_HOME=${home}`,
	...(env.LOG_INSTANCE ? [`LOG_INSTANCE=${env.LOG_INSTANCE}`] : []),
	process.execPath,
	SELF,
	"exec",
	jobId,
	...(attempt === undefined ? [] : ["--attempt", String(attempt)]),
	"--home",
	home,
];
const launch = (store: Store, job: RunRecord, home: string, reserved?: number) => {
	job.outcome = "queued";
	const attempt = job.runs.length + 1;
	if (reserved !== undefined && (reserved !== attempt || !commitRunContinuation(job.id, reserved, home, () => store.write(job)))) throw Error("Continuation reservation expired before launch");
	const cmd = [process.execPath, SELF, "exec", job.id, "--attempt", String(attempt), "--home", home];
	try {
		if (reserved === undefined) {
			if (job.contained && !job.worktree && !job.data) prepare(store, job, home);
			store.write(job);
		}
		if (process.env.LOG_RUN_LAUNCH === "direct") {
			spawn(cmd[0], cmd.slice(1), { detached: true, stdio: "ignore", env: { ...process.env, LOG_HOME: home, REXCEL_HOME: home } }).unref();
		} else if (job.kind === "shell") {
			openDetachedBlock(job.name, job.cwd, launchCommand(job.id, home, process.env, attempt), { idempotencyKey: `${job.id}:run-${job.runs.length}` });
		} else {
			openWindow(job.name, job.cwd, launchCommand(job.id, home, process.env, attempt), { direct: true });
		}
	} catch (e: any) {
		settle(store, job, "FAILED", `it didn't start: ${oneLine(e?.stderr || e?.message || e)}`, home);
	}
	return job;
};

export function waitingReason(job: RunRecord, home: string): string | undefined {
	if (job.outcome !== "waiting") return;
	const dep = depState(job.dependsOn, lookupOutcome(openStore(home), home));
	if (dep.state === "wait") return `Waiting for ${dep.waitingOn}`;
	if (dep.state === "failed") return `Blocked by ${dep.failedId}`;
	const blockers = admissionBlockers(job, hostCapacity(home));
	if (blockers.length) return blockers[0];
	return job.heavy ? "Waiting for CPU capacity" : "Waiting to launch";
}

// Starts every waiting job whose upstream jobs are done and admission pressure allows it.
// The claim lets one process start it when several look at once.
export const kickDependents = (home = logHome()) => {
	const store = openStore(home);
	// Only runnable jobs need capacity. Share one sample within this pass, never across passes.
	let cap: ReturnType<typeof hostCapacity> | undefined;
	for (const id of waitingRuns(home)) {
		const job = store.read(id);
		if (!job || job.outcome !== "waiting") continue;
		const stale = runStaleState(id, home);
		if (stale.stale) {
			if (stale.by && stale.by !== "cancelled") job.replacedBy = { job: stale.by, at: Date.now() };
			settle(store, job, stale.outcome ?? "replaced", stale.by && stale.by !== "cancelled" ? `superseded by ${stale.by}` : "stopped before it finished", home);
			continue;
		}
		const dep = depState(job.dependsOn, lookupOutcome(store, home));
		if (dep.state === "wait") continue;
		if (dep.state === "failed") {
			if (!claimWaiting(id, false, home)) continue;
			settle(store, job, "FAILED", `blocked by upstream ${dep.failedId} (${dep.outcome})`, home);
			continue;
		}
		if (job.checkpoint) {
			const ck = findReusableCheckpoint(job, home);
			if (ck.prior) {
				if (!claimWaiting(id, false, home)) continue;
				reuseCheckpoint(store, job, ck.prior, home);
				continue;
			}
			if (ck.reason && !job.events.some((e) => e.kind === "checkpoint-invalid")) {
				event(job, "checkpoint-invalid", ck.reason);
				store.write(job);
			}
		}
		cap ??= hostCapacity(home);
		if (admissionBlockers(job, cap).length) continue;
		if (!claimWaiting(id, !!job.heavy, home)) continue;
		event(job, "admitted");
		launch(store, job, home);
	}
};

// The same from a process of its own: making a worktree and a window takes a while, and the server answers meanwhile.
// If it never runs, the server's next sweep does the work.
export const kickSoon = (home = logHome()) => {
	spawn(process.execPath, [SELF, "kick", "--home", home], { detached: true, stdio: "ignore", env: { ...process.env, LOG_HOME: home, REXCEL_HOME: home } })
		.on("error", () => {})
		.unref();
};

const accountOfJob = (account: RunRecord["account"]) => {
	if (account !== "ap" && account !== "personal") throw new Error("Worker account must be ap or personal");
	return account;
};

// Agent launches and interactive resumes must not inherit a competing provider login.
const ambientAuth = [
	"CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
	"ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_OAUTH_TOKEN",
	"ANTHROPIC_FEDERATION_RULE_ID", "ANTHROPIC_IDENTITY_TOKEN_FILE", "ANTHROPIC_ORGANIZATION_ID",
	"ANTHROPIC_SERVICE_ACCOUNT_ID", "ANTHROPIC_WORKSPACE_ID",
	"CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
	"GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_GENAI_USE_VERTEXAI",
];
const clearAuth = `unset ${ambientAuth.join(" ")};`;
const requireKey = 't="$(security find-generic-password -s "$1" -w 2>/dev/null)" && [ -n "$t" ] || { echo "Missing selected worker credential" >&2; exit 1; };';

// What a job runs: its program, its environment, and what goes in on stdin.
const commandOf = (store: Store, job: RunRecord, home: string): { bin: string; args: string[]; env: NodeJS.ProcessEnv; input?: string } => {
	const baseEnv: NodeJS.ProcessEnv = { ...process.env, PATH: workerPath(process.env.PATH), LOG_HOME: home, REXCEL_HOME: home, REXCEL_JOB: job.id };
	if (job.from) baseEnv.REXCEL_THREAD = job.from;
	else delete baseEnv.REXCEL_THREAD;
	if (job.kind === "shell") {
		const args = ["-c", job.cmd ?? ""];
		const env = shellEnvironment(baseEnv, job);
		return process.platform === "darwin"
			? { bin: "/usr/bin/nice", args: ["-n", "5", "sh", ...args], env }
			: { bin: "sh", args, env };
	}
	for (const name of ambientAuth) delete baseEnv[name];
	for (const name of Object.keys(baseEnv)) if (name.startsWith("LOG_SECRET_")) delete baseEnv[name];
	const modelId = job.model ?? conf("workers.model", home);
	const personal = accountOfJob(job.account) === "personal";
	if (isGeminiWorkerModel(modelId)) {
		const gModel = geminiWorkerModelId(modelId);
		const keyItem = personal ? personalGeminiKeyItem(home) : apGeminiKeyItem(home);
		const piArgs = ["--provider", "google", "--model", gModel, "--mode", "json", "--append-system-prompt", RULES, "-p", ...(job.resume ? ["--session", job.resume] : [])];
		if (job.contained) {
			return { bin: CONTAINED_BIN, args: [join(store.dir, `${job.id}.json`), "--pi", ...piArgs], env: { ...baseEnv, LOG_WORKER_KEY: keyItem }, input: job.prompt };
		}
		const agentDir = ensurePiAgentDir(home);
		const sessDir = join(home, "jobs", "pi-sessions", job.id);
		mkdirSync(sessDir, { recursive: true });
		const gKey = readKey(keyItem);
		if (!gKey) throw new Error("Missing selected Gemini worker credential");
		return {
			bin: PI_BIN,
			args: ["--agent-dir", agentDir, "--session-dir", sessDir, ...piArgs],
			env: { ...baseEnv, GEMINI_API_KEY: gKey },
			input: job.prompt,
		};
	}
	const conflict = workerAccountConflict(accountOfJob(job.account), !job.contained);
	if (conflict) throw new Error(conflict);
	const model = ["--model", modelId, "--append-system-prompt", RULES];
	const resume = job.resume ? ["--resume", job.resume] : [];
	if (job.contained) return { bin: CONTAINED_BIN, args: [join(store.dir, `${job.id}.json`), "--headless", ...model, ...resume], env: { ...baseEnv, LOG_WORKER_KEY: personal ? personalKeyItem(home) : apKeyItem(home) }, input: job.prompt };
	if (personal) baseEnv.CLAUDE_CONFIG_DIR = PERSONAL_CLAUDE_DIR;
	else {
		const token = readKey(apKeyItem(home));
		if (!token) throw new Error("Missing selected AP Claude worker credential");
		baseEnv.CLAUDE_CODE_OAUTH_TOKEN = token;
	}
	return {
		bin: "claude",
		args: ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "auto", ...model, ...resume],
		env: baseEnv,
		input: job.prompt,
	};
};

// Rex Program Status Protocol (OSC 7501): report structured job status to the hosting Rex terminal window so tabs,
// the session picker, and `com.superlogical.terminal.program_status` reflect live worker state without screen-scraping.
export type Osc7501State = "idle" | "working" | "done" | "blocked" | "error" | "clear";
export interface Osc7501Options {
	state: Osc7501State;
	app?: string;
	title?: string;
	msg?: string;
	kind?: "permission" | "question" | "auth";
	progress?: number;
	id?: string;
}
const cleanOscText = (s: string, maxBytes: number): string => {
	// Strip ASCII & C1 control characters (OSC 7501 forbids U+0000–U+001F, U+007F–U+009F) and bound UTF-8 byte length.
	let out = s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();
	while (Buffer.byteLength(out, "utf8") > maxBytes) out = out.slice(0, -1);
	return out;
};
export const formatOsc7501 = (opts: Osc7501Options): string => {
	const pairs = [`state=${opts.state}`];
	if (opts.id && /^[A-Za-z0-9_.+-]{1,32}(\/[A-Za-z0-9_.+-]{1,32}){0,7}$/.test(opts.id) && opts.id.length <= 128) pairs.push(`id=${opts.id}`);
	if (opts.state === "blocked" && opts.kind) pairs.push(`kind=${opts.kind}`);
	if ((opts.state === "working" || opts.state === "blocked") && typeof opts.progress === "number" && Number.isFinite(opts.progress)) {
		pairs.push(`progress=${Math.max(0, Math.min(100, Math.round(opts.progress)))}`);
	}
	const app = opts.app ?? "rexcel";
	if (opts.state !== "clear" && /^[A-Za-z0-9_.+-]{1,32}$/.test(app)) pairs.push(`app=${app}`);
	if (opts.state !== "clear" && opts.title) {
		const t = cleanOscText(opts.title, 180);
		if (t) pairs.push(`title=${Buffer.from(t, "utf8").toString("base64")}`);
	}
	if (opts.state !== "clear" && opts.msg) {
		const m = cleanOscText(opts.msg, 400);
		if (m) pairs.push(`msg=${Buffer.from(m, "utf8").toString("base64")}`);
	}
	return `\x1b]7501;${pairs.join(":")}\x1b\\`;
};
const emitRexStatus = (opts: Osc7501Options) => {
	if (!process.stdout.isTTY && !process.env.REX_BLOCK) return;
	try {
		process.stdout.write(formatOsc7501(opts));
	} catch {}
};

export const execRun = (id: string, home = logHome(), expectedAttempt?: number): Promise<RunRecord> => {
	const store = openStore(home);
	const job = store.read(id);
	if (!job || job.outcome !== "queued") throw new Error(`${id} is ${job?.outcome ?? "not a job"}, not queued`);
	if (expectedAttempt === undefined && job.runs.length > 0 || expectedAttempt !== undefined && expectedAttempt !== job.runs.length + 1) throw Error("Stale launch generation");
	assertPinnedHost(job);
	if (!job.host) job.host = currentHostId();
	const say = (text: string) => {
		appendFileSync(job.logFile, `[${new Date().toISOString().slice(11, 19)}] ${text}\n`);
		console.log(text);
	};

	// Rejects when the record can't be settled (its home was deleted, the store failed), so the process always exits
	// and the sweep can close the job. A throw left in a callback would keep Bun alive, spinning on the pending await.
	let recordWatch: ReturnType<typeof setInterval> | undefined;
	return new Promise<RunRecord>((done, fail) => {
		let ended = false;
		let stopping = false;
		let steering = false;
		let attempt = job.runs.length + 1; // the attempt this runner is in; the gate (server/runs.ts) agrees
		const saveProgress = () => writeRunProgress(id, attempt, process.pid, home, () => store.write(job));
		// A previous runner must not remove a container or staged output now owned by another attempt.
		const ownsResources = () => {
			const gate = readRunAttemptGate(id, home);
			return !gate || gate.attempt === attempt && !gate.settling && !gate.abandoned && (gate.pid === undefined || gate.pid === process.pid);
		};
		let childClosed = false;
		let childPid: number | undefined;
		let exitReapTimer: ReturnType<typeof setTimeout> | undefined;
		const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
		const end = (outcome: string, result: string) => {
			if (ended) return;
			ended = true;
			if (exitReapTimer) clearTimeout(exitReapTimer);
			for (const sig of signals) process.off(sig, stop);
			process.off("SIGUSR1", onSteer);
			let settled: RunRecord;
			try {
				settled = settle(store, job, outcome, result, home);
				if (settled === job) say(`${outcome}: ${result}`);
			} catch (error) {
				return fail(error);
			}
			if (settled !== job) return done(settled); // a newer generation owns the record; do not emit terminal status
			if (outcome === "DONE" || outcome === "VERIFIED") emitRexStatus({ state: "done", title: job.name, msg: result });
			else if (outcome === "FAILED") emitRexStatus({ state: "error", title: job.name, msg: result });
			else if (outcome === "asking") emitRexStatus({ state: "done", title: job.name, msg: `ASK: ${result}` });
			else emitRexStatus({ state: "clear" });
			done(settled);
		};
		const reapGroup = async (pgid: number, why: string) => {
			const r = await reapProcessGroup(pgid);
			if (r.signalled) event(job, "reaped", `${why}: process group ${pgid}${r.escalated ? " (SIGKILL)" : ""}`);
		};
		const resumeSteered = (steerText: string) => {
			const now = Date.now();
			const last = job.runs.at(-1);
			if (last && !last.end) Object.assign(last, { end: now, outcome: "steered", result: oneLine(steerText, 200) });
			job.prompt = steerText;
			job.resume = job.progress.sessionId;
			job.runs.push({ start: now });
			event(job, "steered", oneLine(steerText));
			say(`steered: ${oneLine(steerText)}`);
			if (!saveProgress()) return fail(Error("Stale runner generation"));
			emitRexStatus({ state: "working", title: job.name, msg: `steered: ${oneLine(steerText, 80)}` });
			childClosed = false;
			launch();
		};
		const joinSteers = (steers: QueuedRunSteer[]) => steers.map((s) => s.text).join("\n\n");
		const onSteer = () => {
			if (ended || stopping || steering || job.kind !== "agent" || !ownsResources()) return;
			if (!job.progress.sessionId) return; // wait until init gives us the sessionId, then apply immediately
			if (!peekRunSteers(job.id, home).some((s) => s.attempt === attempt)) return;
			steering = true;
			if (exitReapTimer) clearTimeout(exitReapTimer);
			void (async () => {
				try {
					if (job.contained) spawnSync(CONTAINER_BIN, ["rm", "-f", job.contained.name], { stdio: "ignore", timeout: 10_000 });
					if (childPid) await reapGroup(childPid, "steered");
					if (ended || stopping) return;
					// Consumed only while the gate is still active at this attempt for this runner; it moves on in the same step.
					const steers = takeAttemptSteers(job.id, attempt, process.pid, home);
					// The attempt's program is already gone; with nothing to resume it with, settle rather than wait forever.
					if (!steers.length) return end("FAILED", `attempt ${attempt} was interrupted for a steer its gate no longer held`);
					attempt += 1;
					steering = false;
					resumeSteered(joinSteers(steers));
				} finally {
					steering = false;
				}
			})().catch(fail);
		};
		const stop = () => {
			if (stopping || ended || !ownsResources()) return;
			stopping = true;
			if (exitReapTimer) clearTimeout(exitReapTimer);
			void (async () => {
				try {
					// The program goes first: nothing below may leave it running.
					if (job.contained) spawnSync(CONTAINER_BIN, ["rm", "-f", job.contained.name], { stdio: "ignore", timeout: 10_000 });
					if (childPid) await reapGroup(childPid, "stopped");
					const st = runStaleState(job.id, home);
					if (ownsResources()) discardStaged(job.publish);
					if (st.stale && st.outcome === "replaced") {
						const reason = `superseded by ${st.by ?? "newer job"}`;
						if (st.by && st.by !== "cancelled") job.replacedBy = { job: st.by, at: Date.now() };
						job.stale = { ...(st.by && st.by !== "cancelled" ? { by: st.by } : {}), at: Date.now(), reason };
						event(job, "stale-blocked", reason);
						end("replaced", reason);
					} else {
						end("stopped", "stopped before it finished");
					}
				} catch (error) {
					console.error(`? ${error instanceof Error ? error.message : error}`);
				} finally {
					process.exit(1);
				}
			})();
		};
		// Gives up on a job that can't be recorded any more: stops its program, then rejects.
		const abandon = (error: unknown) => {
			if (stopping || ended) return;
			if (!ownsResources()) { ended = true; return fail(error); }
			stopping = true;
			if (exitReapTimer) clearTimeout(exitReapTimer);
			void (async () => {
				try {
					if (job.contained) spawnSync(CONTAINER_BIN, ["rm", "-f", job.contained.name], { stdio: "ignore", timeout: 10_000 });
					if (childPid) await reapGroup(childPid, "abandoned");
					if (ownsResources()) discardStaged(job.publish);
				} finally {
					ended = true;
					for (const sig of signals) process.off(sig, stop);
					process.off("SIGUSR1", onSteer);
					fail(error);
				}
			})().catch(() => {});
		};
		// Install signal handlers BEFORE publishing running + pid so an immediate stopRun or steer can never be missed.
		for (const sig of signals) process.on(sig, stop); // SIGHUP: its window was closed
		process.on("SIGUSR1", onSteer);

		// Open this attempt (steers for it may now be queued and signalled) and fold in the ones queued while it was
		// pending. The signal handler is already installed, so a steer admitted from here on is never missed.
		let opened: ReturnType<typeof openRunAttempt>;
		try { opened = openRunAttempt(job.id, attempt, process.pid, home); } catch (error) {
			for (const sig of signals) process.off(sig, stop);
			process.off("SIGUSR1", onSteer);
			return fail(error);
		}
		if (opened.dropped.length) event(job, "steer-dropped", `${opened.dropped.length} steer(s) for another attempt refused at start of attempt ${attempt}`);
		if (job.kind === "agent" && opened.steers.length) {
			const steerText = joinSteers(opened.steers);
			job.prompt = job.prompt ? `${job.prompt}\n\n[Steer]\n${steerText}` : steerText;
			event(job, "steered", oneLine(steerText));
		}

		const start = Date.now();
		const queueMs = job.queueMs ?? Math.max(0, start - job.set);
		Object.assign(job, { outcome: "running", start, queueMs, pid: process.pid, block: process.env.REX_BLOCK });
		job.runs.push({ start });
		event(job, "working");
		if (!saveProgress()) return fail(Error("Stale runner generation"));
		const summary = [job.kind === "shell" ? job.cmd : (job.model ?? conf("workers.model")), job.contained && "contained", job.cwd].filter(Boolean).join(", ");
		say(`${job.name} (${summary})`);

		// A quiet program can run for days without the runner writing anything, so look for the record too. Nothing removes
		// a live job's record, and a save replaces it in one rename, so two misses in a row mean it was deleted.
		let misses = 0;
		recordWatch = setInterval(() => {
			try {
				statSync(join(store.dir, `${job.id}.json`));
				misses = 0;
			} catch (error) {
				misses = (error as NodeJS.ErrnoException).code === "ENOENT" ? misses + 1 : 0;
			}
			if (misses >= 2) abandon(new Error(`${job.id}'s record is gone`));
		}, recordCheckMs());
		emitRexStatus({ state: "working", title: job.name, msg: summary });

		const launch = () => {
			if (ended || stopping) return;
			if (!writeRunProgress(id, attempt, process.pid, home, () => {})) return fail(Error("Stale runner generation"));
			let command: ReturnType<typeof commandOf>;
			try {
				command = commandOf(store, job, home);
			} catch (error) {
				return end("FAILED", error instanceof Error ? error.message : "Worker command unavailable");
			}
			const { bin, args, env, input } = command;
			const child = spawn(bin, args, { cwd: job.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
			childPid = child.pid;
			job.child = child.pid;
			job.pgid = child.pid;
			try {
				if (!saveProgress()) { child.on("error", () => {}); return fail(Error("Stale runner generation")); }
			} catch (error) {
				child.on("error", () => {});
				return abandon(error);
			}
			child.stdin.on("error", () => {});
			child.stdin.end(input === undefined ? "" : `${input}\n`);

			let result: Extract<StreamEvent, { kind: "result" }> | undefined;
			let lastText = "";
			let tail = "";
			const onLine = (line: string) => {
				const ev = job.kind === "agent" ? parseStreamLine(line) : undefined;
				if (!ev) {
					if (!line.trim()) return;
					tail = `${tail}${line}\n`.slice(-32_000);
					return say(line);
				}
				if (ev.kind === "init") {
					job.progress.sessionId = ev.sessionId;
					if (!saveProgress()) return;
					if (peekRunSteers(job.id, home).length) onSteer();
					return;
				}
				else if (ev.kind === "tool_result") return ev.isError ? say(`  error: ${ev.preview}`) : undefined;
				else if (ev.kind === "assistant") {
					job.progress.turns += 1;
					job.progress.tokens = (job.progress.tokens ?? 0) + (ev.tokens ?? 0);
					if (ev.tools.length) {
						job.progress.lastTool = ev.tools.at(-1);
						say(`· ${ev.tools.join(", ")}`);
					}
					if (ev.text) {
						lastText = ev.text;
						job.progress.lastText = oneLine(ev.text, 200);
						say(ev.text);
					}
					emitRexStatus({
						state: "working",
						title: job.name,
						msg: [`turn ${job.progress.turns}`, job.progress.lastTool, job.progress.lastText].filter(Boolean).join(" · "),
					});
				} else if (ev.kind === "result") {
					result = ev;
					Object.assign(job.progress, { turns: ev.turns, cost: ev.cost, tokens: ev.tokens, sessionId: ev.sessionId ?? job.progress.sessionId });
					const u = job.usage;
					const plus = (k: "calls" | "tokens" | "cost" | "input" | "output" | "cacheRead" | "cacheWrite", v = 0) => (u?.[k] ?? 0) + v;
					// Claude's total_cost_usd covers the whole conversation, so a reply's replaces the sum; pi's agent_end is per-attempt.
					const cost = ev.cumulativeCost !== false && job.resume && ev.sessionId === job.resume ? (ev.cost ?? u?.cost ?? 0) : plus("cost", ev.cost);
					job.usage = { calls: plus("calls", ev.turns), tokens: plus("tokens", ev.tokens), cost, input: plus("input", ev.input), output: plus("output", ev.output), cacheRead: plus("cacheRead", ev.cacheRead), cacheWrite: plus("cacheWrite", ev.cacheWrite), confidence: "high" };
				} else return;
				saveProgress();
			};
			// A throw here would break the stream, and "close" would never come. The final record holds the progress anyway.
			const readLine = (line: string) => {
				try {
					onLine(line);
				} catch (error) {
					console.error(`? ${error instanceof Error ? error.message : error}`);
				}
			};
			for (const stream of [child.stdout, child.stderr]) {
				let buf = "";
				stream.setEncoding("utf8");
				stream.on("data", (chunk: string) => {
					const lines = (buf + chunk).split("\n");
					buf = lines.pop()!;
					lines.forEach(readLine);
				});
				stream.on("end", () => buf && readLine(buf));
			}
			child.on("error", (e) => {
				if (!stopping && !steering) end("FAILED", `it didn't start: ${e.message}`);
			});
			child.on("exit", () => {
				if (job.contained || !childPid || childClosed || ended || stopping || steering) return;
				// If a backgrounded descendant holds stdout/stderr open after the leader exited, reap the process group
				// after a brief drain window so buffered output flushes without hanging or stranding PPID-1 orphans.
				exitReapTimer = setTimeout(() => {
					if (childClosed || ended || stopping || steering || !childPid) return;
					if (pgidAlive(childPid)) void reapGroup(childPid, "leader exited with surviving children");
				}, 100);
				exitReapTimer.unref();
			});
			child.on("close", (code) => {
				childClosed = true;
				if (exitReapTimer) clearTimeout(exitReapTimer);
				if (ended || stopping || steering) return;
				const text = result?.text || lastText || tail;
				const v = extractVerdict(text, result?.isError || code !== 0, code ?? 1, { allowEmpty: job.kind === "shell" });
				const finish = () => {
					void (async () => {
						if (ended || stopping || steering) return;
						if (!job.contained && childPid && pgidAlive(childPid)) {
							await reapGroup(childPid, "exited with surviving children");
						}
						if (ended || stopping || steering) return;
						// One step decides: a steer admitted to this attempt before now is delivered (the conversation goes on
						// as attempt+1), or the gate closes and every later steer is refused. Never both, never neither.
						const canResume = job.kind === "agent" && !!job.progress.sessionId && !runStaleState(job.id, home).stale;
						const close = closeRunAttempt(job.id, attempt, home, { takePending: canResume, pid: process.pid });
						if (close.stale) {
							ended = true;
							for (const sig of signals) process.off(sig, stop);
							process.off("SIGUSR1", onSteer);
							return done(store.read(job.id) ?? job);
						}
						if (!close.closed) {
							attempt += 1;
							resumeSteered(joinSteers(close.steers));
							return;
						}
						if (close.dropped.length) event(job, "steer-dropped", `${close.dropped.length} undelivered steer(s) refused at close of attempt ${attempt}`);
						const gate = claimPublish(job.id, home);
						if (!gate.ok) {
							discardStaged(job.publish);
							const staleOutcome = gate.outcome ?? "stopped";
							const reason = staleOutcome === "replaced" ? `superseded by ${gate.by ?? "newer job"} before publish` : "cancelled before publish";
							if (gate.by && gate.by !== "cancelled") job.replacedBy = { job: gate.by, at: Date.now() };
							job.stale = { ...(gate.by && gate.by !== "cancelled" ? { by: gate.by } : {}), at: Date.now(), reason };
							event(job, "stale-blocked", reason);
							return end(staleOutcome, reason);
						}
						if (v.outcome === "DONE" || v.outcome === "VERIFIED") {
							if (job.publish) {
								if (!existsSync(job.publish.from)) return end("FAILED", `missing staged publish output ${job.publish.from}`);
								publishFile(job.publish.from, job.publish.to, job.id);
								job.publish.publishedAt = Date.now();
								event(job, "published", job.publish.to);
							}
							if (job.checkpoint) {
								const ck = validateCheckpoint(job.checkpoint, job.cwd);
								if (!ck.ok) return end("FAILED", ck.error);
								event(job, "checkpoint-valid", ck.summary);
							}
						}
						end(v.outcome, v.result);
					})().catch(fail);
				};
				const pubDelayMs = Number(process.env.LOG_RUN_BEFORE_PUBLISH_SLEEP_MS) || 0;
				if (pubDelayMs > 0) setTimeout(finish, pubDelayMs);
				else finish();
			});
		};

		const delayMs = Number(process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS) || 0;
		if (delayMs > 0) setTimeout(launch, delayMs);
		else launch();
	}).finally(() => clearInterval(recordWatch));
};

export const hasKey = (item: string) => hasSecretSync(item);
const readKey = (item: string): string | undefined => readSecretSync(item);

export const startRun = (opts: StartRunOptions): RunRecord => {
	const home = opts.home ?? logHome();
	const store = openStore(home);
	const kind: RunKind = opts.kind ?? (opts.cmd && !opts.prompt ? "shell" : "agent");
	if ((opts.heavy || (opts.requestKey !== undefined && !opts.requestDigest)) && kind !== "shell") throw new Error("--heavy and --key apply to shell jobs");
	if (opts.defer && !opts.requestKey) throw new Error("a deferred job needs a key");
	if (opts.requestKey !== undefined && !/^[a-zA-Z0-9_.:-]{1,128}$/.test(opts.requestKey)) throw new Error("Use a short --key with letters, digits, dots, hyphens, underscores or colons");
	const text = (kind === "agent" ? opts.prompt : opts.cmd)?.trim();
	if (!text) throw new Error(`a ${kind} job needs ${kind === "agent" ? "a prompt" : "a command"}`);
	const cwd = resolve(opts.cwd ?? process.cwd());
	if (!existsSync(cwd)) throw new Error(`no folder ${cwd}`);
	const currentHost = currentHostId();
	const pinnedHost = opts.host?.trim().toLowerCase() || currentHost;
	if (pinnedHost !== currentHost) throw new Error(`requested host ${pinnedHost}, but current host is ${currentHost}`);
	const worker = workerSelection(home);
	const now = Date.now();
	const id = makeRunId(now);
	const job: RunRecord = {
		id,
		runner: "structured",
		kind,
		name: opts.name?.trim() || oneLine(text, 40),
		cwd,
		host: pinnedHost,
		...(kind === "agent" ? { prompt: text, formula: `> ${text}`, model: opts.model ?? worker.model, account: accountOfJob(opts.account ?? worker.account) } : { cmd: text, formula: text }),
		...(opts.brief && { brief: resolve(opts.brief) }),
		...(opts.from && { from: String(opts.from) }),
		...(opts.notify && { notify: parseNotify(opts.notify) }),
		...(opts.todo && { todo: opts.todo }),
		...(opts.parent && { parent: opts.parent }),
		...(kind === "shell" && (opts.heavy ?? computeCommand(text)) && { heavy: true }),
		...(opts.requestKey && { requestKey: opts.requestKey }),
		...(opts.requestDigest && { requestDigest: opts.requestDigest }),
		...(opts.via && { via: opts.via }),
		...(opts.workspace && { workspace: opts.workspace }),
		...(opts.lane && { lane: opts.lane.trim() }),
		...(opts.supersedes && { supersedes: opts.supersedes }),
		...(opts.checkpoint && {
			checkpoint: {
				path: resolve(cwd, opts.checkpoint.path),
				...(opts.checkpoint.inputs?.length && { inputs: opts.checkpoint.inputs.map((p) => resolve(cwd, p)) }),
			},
		}),
		...(opts.publish && { publish: { from: resolve(cwd, opts.publish.from), to: resolve(cwd, opts.publish.to) } }),
		...(opts.dependsOn?.length && { dependsOn: [...new Set(opts.dependsOn)] }),
		outcome: "queued",
		set: now,
		logFile: join(store.dir, `${id}.log`),
		progress: { turns: 0 },
		runs: [],
		events: [],
	};

	const gemini = kind === "agent" && isGeminiWorkerModel(job.model);
	if (kind === "agent" && !gemini) {
		const conflict = workerAccountConflict(accountOfJob(job.account), !!opts.uncontained);
		if (conflict) throw new Error(conflict);
	}
	if (kind === "agent" && !opts.uncontained) {
		if (gemini) {
			const item = geminiKeyItem(job.account, home);
			if (!hasKey(item)) throw new Error(`contained Gemini jobs need Keychain item ${item}`);
		} else {
			if (job.account === "personal" && !hasKey(personalKeyItem(home)))
				throw new Error(`contained jobs aren't signed in to the personal plan yet (no Keychain item ${personalKeyItem(home)}, from \`CLAUDE_CONFIG_DIR=~/.claude-personal claude setup-token\`); add --uncontained or --account ap`);
			if (job.account === "ap" && !hasKey(apKeyItem(home)))
				throw new Error(`contained jobs aren't signed in to the AP plan yet (no Keychain item ${apKeyItem(home)}, from \`claude setup-token\`); add --uncontained or --account personal`);
		}
		job.contained = { name: containerOf(job), image: opts.image ?? "log-worker", ...(opts.allow?.length && { allow: opts.allow }) };
	} else if (kind === "agent") {
		if (gemini) {
			const item = geminiKeyItem(job.account, home);
			if (!hasKey(item)) throw new Error(`Gemini jobs need Keychain item ${item}`);
		} else if (job.account === "ap" && !hasKey(apKeyItem(home))) {
			throw new Error(`uncontained AP jobs need Keychain item ${apKeyItem(home)} (from \`claude setup-token\`) so they don't bill your interactive ~/.claude sign-in`);
		}
		const repo = toplevel(cwd);
		if (repo) installHook(repo, home); // a commit it makes names its job
	}

	// Deduplicate keyed submissions first so replays never supersede or re-run existing work.
	let registeredId = id;
	// Jobs already destined for the queue are checked at admission, after deduplication.
	const needsQueue = Boolean(job.dependsOn || job.heavy || job.requestKey || job.checkpoint || admissionBlockers(job, hostCapacity(home)).length);
	if (job.requestKey) {
		job.outcome = "waiting";
		const registered = registerWaiting(job, store.write, home, opts.admit);
		if (registered.id !== id) {
			const spec = (r: RunRecord) =>
				JSON.stringify([r.cmd, r.cwd, r.brief, r.todo, r.heavy, r.lane, r.checkpoint?.path, r.publish?.to, [...(r.dependsOn ?? [])].sort(), r.notify ?? "wake"]);
			const same = job.requestDigest || registered.requestDigest ? job.requestDigest === registered.requestDigest : spec(registered) === spec(job);
			if (!same) throw new Error(`Key ${job.requestKey} already names different work (${registered.id}). Use a new key for a new attempt.`);
			return store.read(registered.id) ?? registered;
		}
		registeredId = registered.id;
	}

	if (job.lane || job.supersedes) {
		for (const prev of supersedeLane(job, home)) {
			stopRun(prev.id, home, { outcome: "replaced", reason: `superseded by ${job.id}`, by: job.id });
		}
	}

	if (opts.defer) return store.read(registeredId) ?? job;
	if (!needsQueue) return launch(store, job, home);
	if (!job.requestKey) {
		job.outcome = "waiting";
		registerWaiting(job, store.write, home);
	}
	kickDependents(home); // admits immediately if dependencies, checkpoints, CPU slot, and pressure allow
	return store.read(registeredId)!;
};

// What a refused reply, steer or resume reports: exactly why, what the job's gate said, and that nothing was queued or
// started. The message carries the receipt as JSON so a caller that only sees stderr (rexcel, MCP job_control) has it.
export interface ReplyReceipt {
	id: string;
	action: "steer" | "resume" | "answer";
	reason: "terminal" | "stale-attempt" | "no-gate" | "not-ended" | "not-asking" | "attempt-required" | "stale-job" | "runner-gone";
	state?: "pending" | "active" | "closed";
	attempt?: number;
	observed?: number;
	outcome?: string;
	queued: false;
	launched: false;
	delivered?: "unknown";
}
export class ReplyRefused extends Error {
	readonly receipt: ReplyReceipt;
	constructor(receipt: ReplyReceipt) {
		super(`reply refused: ${JSON.stringify(receipt)}${receipt.reason === "terminal" ? `; read job status; use explicit answer or resume with --attempt ${receipt.attempt}` : receipt.reason === "attempt-required" ? "; read job status and supply --attempt N" : receipt.reason === "stale-job" ? "; the attempt cannot be continued; start a new job if needed" : ""}`);
		this.receipt = receipt;
		this.name = "ReplyRefused";
	}
}
const refused = (r: Omit<ReplyReceipt, "queued" | "launched">): never => {
	throw new ReplyRefused({ ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined)), queued: false, launched: false } as ReplyReceipt);
};

const checkConversation = (id: string, host: string | undefined, home: string) => {
	const store = openStore(home);
	const job = store.read(id);
	if (!job) throw new Error(`no job ${id}`);
	assertPinnedHost(job, host);
	if (job.kind !== "agent") throw new Error(`${id} has no conversation to continue`);
	if (job.worktree && !existsSync(job.worktree)) throw new Error(`${id}'s worktree is gone (landed or cleaned up): start a new job`);
	return { store, job };
};

// Explicit control: more work for a job that ended, in the same record and conversation (also how an ASK is answered).
// Only from a closed attempt, once: the gate goes pending at the next attempt in the same step, so a replayed resume
// (or one naming an attempt it didn't see) is refused, not launched twice.
const continueRun = (id: string, text: string, home: string, opts: { host?: string; attempt?: number } | undefined, action: "answer" | "resume"): RunRecord => {
	const cleanText = text.trim();
	if (!cleanText) throw new Error("resume needs non-empty text");
	const { store, job } = checkConversation(id, opts?.host, home);
	if (!job.progress?.sessionId) throw new Error(`${id} has no conversation to continue`);
	const gate = beginRunResume(id, home, opts?.attempt, action);
	if (!gate.ok) return refused({ id, action, reason: gate.reason, state: gate.state, attempt: gate.attempt, observed: opts?.attempt, outcome: gate.outcome });
	const target = store.read(id) ?? job;
	Object.assign(target, { prompt: cleanText, resume: target.progress.sessionId, terminalAttempt: undefined, end: undefined, closed: undefined, closedBy: undefined, result: undefined });
	event(target, action, oneLine(cleanText));
	return launch(store, target, home, gate.attempt);
};

export const resumeRun = (id: string, text: string, home = logHome(), opts?: { host?: string; attempt?: number }) => continueRun(id, text, home, opts, "resume");
export const answerRun = (id: string, text: string, home = logHome(), opts?: { host?: string; attempt?: number }) => continueRun(id, text, home, opts, "answer");

// A reply is strictly a steer for an observed active or queued attempt. A steer is queued
// only by compare-and-swap on the job's attempt gate (pending or active, and the attempt the sender saw if it names
// one), then the runner is signalled. It never starts work: a steer for a job that ended, or whose runner is gone, is
// refused with a receipt. Warm callers that only know `reply` (MCP job_control, the sheet) get the same checks.
export const replyRun = (id: string, text: string, home = logHome(), opts?: { host?: string; attempt?: number }): RunRecord => {
	const cleanText = text.trim();
	if (!cleanText) throw new Error("reply needs non-empty text");
	const { store, job } = checkConversation(id, opts?.host, home);

	const r = admitRunSteer(id, cleanText, home, opts?.attempt);
	if (!r.ok) return refused({ id, action: "steer", reason: r.reason, state: r.state, attempt: r.attempt, observed: opts?.attempt, outcome: r.outcome });
	if (r.state === "pending") return store.read(id) ?? job; // folded into that attempt's prompt when its runner opens it
	const gone = () => {
		const withdrawn = withdrawRunSteer(id, r.marker, home);
		return refused({ id, action: "steer", reason: "runner-gone", state: "active", attempt: r.attempt, observed: opts?.attempt, outcome: store.read(id)?.outcome, ...(!withdrawn && { delivered: "unknown" as const }) });
	};
	if (!r.pid) return gone();
	try {
		process.kill(r.pid, "SIGUSR1");
	} catch (e: unknown) {
		if ((e as NodeJS.ErrnoException)?.code !== "ESRCH") { withdrawRunSteer(id, r.marker, home); throw e; }
		return gone(); // never a resume: the sweep settles a job whose runner died
	}
	return store.read(id) ?? job;
};

// The user takes over: the job's conversation in an ordinary Claude or pi window. Its folder is trusted, since the job already ran there.
export const openRun = (id: string, home = logHome(), opts?: { host?: string }) => {
	const job = openStore(home).read(id);
	if (!job?.progress?.sessionId || job.contained) throw new Error(`${id} has no conversation to open`);
	assertPinnedHost(job, opts?.host);
	if (!job.end) throw new Error(`${id} is ${job.outcome}: rexcel stop it first`);
	const personal = accountOfJob(job.account) === "personal";
	if (isGeminiWorkerModel(job.model)) {
		const agentDir = ensurePiAgentDir(home);
		const sessDir = join(home, "jobs", "pi-sessions", job.id);
		const item = personal ? personalGeminiKeyItem(home) : apGeminiKeyItem(home);
		return openWindow(`${job.name} (open)`, job.cwd, [
			"sh",
			"-c",
			`${clearAuth} ${requireKey} export GEMINI_API_KEY="$t"; unset t; exec "$2" --provider google --model "$6" --agent-dir "$3" --session-dir "$4" --session "$5"`,
			"_",
			item,
			PI_BIN,
			agentDir,
			sessDir,
			job.progress.sessionId,
			geminiWorkerModelId(job.model!),
		]);
	}
	const conflict = workerAccountConflict(accountOfJob(job.account), true);
	if (conflict) throw new Error(conflict);
	trustWorktree(job.cwd, personal ? join(PERSONAL_CLAUDE_DIR, ".claude.json") : undefined);
	return openWindow(`${job.name} (open)`, job.cwd, claudeOpenCommand(job.account, job.progress.sessionId, "claude", home));
};

// The command that resumes a Claude job's conversation interactively, on the plan that paid for it. Personal: its own
// config dir. AP: the job's Keychain token, read by the window's own shell into CLAUDE_CODE_OAUTH_TOKEN, so the secret
// is never in argv or on disk and the conversation doesn't fall through to whoever ~/.claude is signed in as.
export const CLAUDE_OPEN_SCRIPT =
	`${clearAuth} ${requireKey} export CLAUDE_CODE_OAUTH_TOKEN="$t"; unset t; exec "$2" --no-chrome --resume "$3"`;
export const claudeOpenCommand = (account: RunRecord["account"], sessionId: string, bin = "claude", home?: string): string[] =>
	accountOfJob(account) === "personal"
		? ["sh", "-c", `${clearAuth} export CLAUDE_CONFIG_DIR="$1"; exec "$2" --no-chrome --resume "$3"`, "_", PERSONAL_CLAUDE_DIR, bin, sessionId]
		: ["sh", "-c", CLAUDE_OPEN_SCRIPT, "_", claudeKeyItem(account, home), bin, sessionId];

export const waitRun = async (id: string, home = logHome(), opts?: { timeoutMs?: number }): Promise<RunRecord> => {
	const store = openStore(home);
	const deadline = opts?.timeoutMs ? Date.now() + opts.timeoutMs : undefined;
	for (;;) {
		const job = store.read(id);
		if (!job) throw new Error(`no job ${id}`);
		if (job.end && !readRunAttemptGate(id, home)?.settling) return job;
		if (job.pid && !alive(job.pid)) {
			await new Promise((r) => setTimeout(r, 150));
			const fresh = store.read(id);
			if (fresh?.end) return fresh;
			throw new Error(`waitRun: ${id} runner pid ${job.pid} died without settling`);
		}
		if (deadline !== undefined && Date.now() >= deadline) {
			throw new Error(`waitRun timed out after ${opts!.timeoutMs} ms (${id} is ${job.outcome})`);
		}
		await new Promise((r) => setTimeout(r, 100));
	}
};

export const stopRun = (
	id: string,
	home = logHome(),
	opts?: { outcome?: "stopped" | "replaced"; reason?: string; by?: string },
): RunRecord => {
	const store = openStore(home);
	const job = store.read(id);
	if (!job) throw new Error(`no job ${id}`);
	if (job.closed) return job;
	const outcome = opts?.outcome ?? "stopped";
	const reason = opts?.reason ?? "stopped before it finished";
	markRunStale(id, opts?.by ?? "cancelled", home);
	if (!alive(job.pid)) {
		if (outcome === "replaced") {
			if (opts?.by) job.replacedBy = { job: opts.by, at: Date.now() };
			job.stale = { ...(opts?.by ? { by: opts.by } : {}), at: Date.now(), reason };
			event(job, "stale-blocked", reason);
		}
		return settle(store, job, outcome, reason, home, () => { reapChildSync(job); discardStaged(job.publish); });
	}
	try {
		process.kill(job.pid!, "SIGTERM"); // it settles its own record
		return job;
	} catch (e: unknown) {
		if ((e as NodeJS.ErrnoException)?.code !== "ESRCH") throw e;
		const fresh = store.read(id) ?? job;
		if (fresh.closed) return fresh;
		if (outcome === "replaced") {
			if (opts?.by) fresh.replacedBy = { job: opts.by, at: Date.now() };
			fresh.stale = { ...(opts?.by ? { by: opts.by } : {}), at: Date.now(), reason };
			event(fresh, "stale-blocked", reason);
		}
		return settle(store, fresh, outcome, reason, home, () => { reapChildSync(fresh); if (fresh.publish) fresh.publish.blocked = true; });
	}
};

// The server's tick. told is written only after `tell` succeeds, so a note missed by a crash or a restart is sent again.
export const sweepRuns = async (tell: (job: RunRecord) => Promise<unknown>, home = logHome()) => {
	retireUnlaunchedResumes(home, Date.now() - START_MS);
	const store = openStore(home);
	let firstError: unknown;
	for (const id of unsettledRuns(home)) {
		const job = store.read(id);
		if (!job) continue;
		const gate = readRunAttemptGate(id, home);
		const observedAttempt = job.end !== undefined ? job.terminalAttempt ?? job.runs?.length ?? 0 : (job.runs?.length ?? 0) + (job.outcome === "queued" || job.outcome === "waiting" ? 1 : 0);
		if (gate && (gate.settling || gate.abandoned || gate.attempt !== observedAttempt)) continue;
		if (job.outcome === "waiting") {
			// A claimant died between its SQLite reservation and writing the launch record.
			const row = readRun(id, home);
			if (row?.status === "queued" && Date.now() - row.at > START_MS) {
				job.recovered = true;
				event(job, "recovered", "launch interrupted before the program started");
				if (settle(store, job, "FAILED", "launch interrupted before the program started", home) !== job) continue;
			}
		}
		if (!job.end && ((job.pid && !alive(job.pid)) || (job.outcome === "queued" && !job.pid && Date.now() - (job.events.at(-1)?.at ?? job.set) > START_MS))) {
			if (job.pid) await reapChild(job);
			job.recovered = true;
			const why = job.pid ? "its process died without a result" : "its window never started it";
			event(job, "recovered", why);
			if (settle(store, job, "FAILED", why, home) !== job) continue;
		}
		if (job.end && job.told === job.end) {
			// Self-heal stale SQLite runs rows when jobs/<id>.json already recorded delivery.
			try {
				writeRunDelivery(job.id, job.terminalAttempt ?? job.runs?.length ?? 0, job.end!, home, () => { putJobRun(job, home); });
			} catch {}
			continue;
		}
		if (!job.end) continue;
		const terminalAttempt = job.terminalAttempt ?? job.runs?.length ?? 0;
		const current = readRunAttemptGate(id, home);
		if (current && (current.attempt !== terminalAttempt || current.state !== "closed" || current.settling || current.abandoned)) continue;
		try {
			await tell(job);
			const fresh = store.read(id);
			if (fresh?.end === job.end) {
				const attempts = (fresh.deliveryAttempts ?? 0) + 1;
				if (attempts > 1) {
					fresh.recovered = true;
					event(fresh, "retried-delivery", `delivered on attempt ${attempts}`);
				}
				writeRunDelivery(id, terminalAttempt, job.end, home, () => store.write({ ...fresh, deliveryAttempts: attempts, told: job.end }));
			}
		} catch (error) {
			const fresh = store.read(id);
			if (fresh?.end === job.end) writeRunDelivery(id, terminalAttempt, job.end, home, () => store.write({ ...fresh, deliveryAttempts: (fresh.deliveryAttempts ?? 0) + 1 }));
			// Leave only this result unacknowledged. Other owners can still make progress.
			firstError ??= error;
		}
	}
	kickDependents(home);
	if (firstError) throw firstError;
};

export const schedulerMetrics = (home = logHome(), now = Date.now()): SchedulerMetrics => computeSchedulerMetrics(openStore(home).all(), now);
export type StartSweepOptions = {
	events?: boolean;
	fallbackTickMs?: number;
	connectedTickMs?: number;
	watchEvents?: (onWake: () => void) => JobEventsWatcher;
	sweep?: (tell: (job: RunRecord) => Promise<unknown>, home: string) => Promise<void>;
};

export const startSweep = (tell: (job: RunRecord) => Promise<unknown>, home = logHome(), opts: StartSweepOptions = {}) => {
	const fallbackMs = opts.fallbackTickMs ?? TICK_MS;
	const connectedMs = opts.connectedTickMs ?? CONNECTED_TICK_MS;
	const doSweep = opts.sweep ?? sweepRuns;
	let stopped = false;
	let busy = false;
	let pending = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const run = async () => {
		if (stopped) return;
		if (busy) {
			pending = true;
			return;
		}
		busy = true;
		try {
			do {
				pending = false;
				await doSweep(tell, home).catch((e) => console.log("log: jobs sweep failed", e?.message ?? e));
			} while (pending && !stopped);
		} finally {
			busy = false;
		}
	};

	const useEvents = opts.events ?? process.env.LOG_RUN_LAUNCH !== "direct";
	const watcher: JobEventsWatcher | undefined = useEvents
		? (opts.watchEvents ?? ((onWake) => watchJobEvents(onWake, { session: REX_SESSION })))(() => void run())
		: undefined;

	const scheduleNext = () => {
		if (stopped) return;
		const delay = watcher?.connected() ? connectedMs : fallbackMs;
		timer = setTimeout(() => {
			timer = undefined;
			void run().finally(scheduleNext);
		}, delay);
		timer.unref?.();
	};
	scheduleNext();

	return {
		stop: () => {
			if (stopped) return;
			stopped = true;
			if (timer) {
				clearTimeout(timer);
				timer = undefined;
			}
			watcher?.close();
		},
	};
};

if (import.meta.main) {
	const { values: f, positionals: pos } = parseArgs({
		args: process.argv.slice(2),
		allowPositionals: true,
		options: {
			home: { type: "string" }, name: { type: "string" }, cwd: { type: "string" }, model: { type: "string" }, todo: { type: "string" }, from: { type: "string" },
			heavy: { type: "boolean" }, light: { type: "boolean" }, key: { type: "string" }, lane: { type: "string" }, supersedes: { type: "string" },
			checkpoint: { type: "string" }, input: { type: "string", multiple: true }, "publish-from": { type: "string" }, "publish-to": { type: "string" },
			task: { type: "string" }, after: { type: "string", multiple: true }, allow: { type: "string", multiple: true }, account: { type: "string" }, host: { type: "string" }, notify: { type: "string" }, uncontained: { type: "boolean" }, wait: { type: "boolean" }, attempt: { type: "string" },
		},
	});
	const home = f.home ?? logHome();
	const [cmd, a = "", b = ""] = pos;
	const show = (j: RunRecord, listed?: { attempt?: number }) => {
		const attempt = listed ? listed.attempt : readRunAttemptGate(j.id, home)?.attempt;
		console.log(
			[
				j.id,
				j.outcome,
				j.name,
				attempt !== undefined && `attempt=${attempt}`,
				j.heavy && "CPU",
				j.lane && `lane=${j.lane}`,
				j.from && `thread=${j.from}`,
				j.requestKey && `key=${j.requestKey}`,
				j.reusedFrom && `reused=${j.reusedFrom}`,
				j.queueMs !== undefined && `queue=${j.queueMs}ms`,
				j.wastedMs ? `wasted=${j.wastedMs}ms` : "",
				j.usage?.cost ? `$${j.usage.cost.toFixed(2)}` : "",
				j.result ?? "",
			]
				.filter(Boolean)
				.join("  "),
		);
	};
	try {
		if (cmd === "exec") {
			await execRun(a, home, f.attempt === undefined ? undefined : Number(f.attempt));
			process.exit(0);
		}
		else if (cmd === "kick") kickDependents(home);
		else if (cmd === "run") {
			const agent = a.startsWith(">");
			if (f.light && (agent || f.heavy)) throw Error("--light requires a shell job without --heavy");
			if (Boolean(f["publish-from"]) !== Boolean(f["publish-to"])) throw Error("--publish-from and --publish-to must be paired");
			const owner = f.from ?? process.env.REXCEL_THREAD;
			let preSignal: string | null = null;
			if (owner) {
				try {
					preSignal = ownerCongestionSignal(owner, { home }).signal;
				} catch {}
			}
			const job = startRun({
				...(agent ? { prompt: a.slice(1).replace(/^\s*\/clear \|/, "") } : { cmd: a }),
				name: f.name,
				cwd: f.cwd,
				model: f.model,
				todo: f.todo,
				from: owner,
				notify: parseNotify(f.notify),
				heavy: f.light ? false : f.heavy,
				requestKey: f.key,
				lane: f.lane,
				supersedes: f.supersedes,
				...(f.checkpoint && { checkpoint: { path: f.checkpoint, ...(f.input?.length && { inputs: f.input }) } }),
				...(f["publish-from"] && f["publish-to"] && { publish: { from: f["publish-from"], to: f["publish-to"] } }),
				dependsOn: f.after,
				allow: f.allow,
				uncontained: f.uncontained,
				account: f.account as "ap" | "personal" | undefined,
				host: f.host,
				brief: f.task,
				home,
			});
			show(f.wait ? await waitRun(job.id, home) : job);
			if (preSignal) console.error(preSignal);
		} else if (cmd === "reply" || cmd === "resume" || cmd === "answer") {
			const attempt = f.attempt === undefined ? undefined : Number(f.attempt);
			if (attempt !== undefined && !Number.isInteger(attempt)) throw new Error("--attempt takes an attempt number");
			show((cmd === "reply" ? replyRun : cmd === "answer" ? answerRun : resumeRun)(a, b, home, { attempt }));
		}
		else if (cmd === "open") console.log(openRun(a, home));
		else if (cmd === "stop") show(stopRun(a, home));
		else if (cmd === "log") process.stdout.write(readFileSync(join(home, "jobs", `${a}.log`), "utf8"));
		else if (cmd === "status") {
			const row = readRun(a, home);
			if (!row?.record) throw new Error(`no job ${a}`);
			const job: RunRecord = row.record;
			show(job);
			const reason = waitingReason(job, home);
			if (reason) console.log(reason);
		} else if (cmd === "metrics") console.log(JSON.stringify(schedulerMetrics(home), null, 2));
		else if (cmd === "list") {
			for (const r of listRuns(home, { limit: Number(a) || 15 })) r.record && show(r.record, r.kind === "run" ? r : undefined);
			const owner = f.from ?? process.env.REXCEL_THREAD;
			if (owner) {
				try {
					const sig = ownerCongestionSignal(owner, { home }).signal;
					if (sig) console.error(sig);
				} catch {}
			}
		}
		else throw new Error("usage: rexcel run '> prompt' | 'command' [--cwd DIR] [--model M] [--name N] [--todo ID] [--from THREAD] [--lane LANE] [--supersedes JOB] [--checkpoint PATH [--input PATH]...] [--publish-from SRC --publish-to DST] [--after JOB]... [--heavy|--light] [--key KEY] [--allow HOST]... [--task FILE] [--account ap|personal] [--notify wake|passive|waiter|fail] [--uncontained] [--wait]; rexcel reply JOB TEXT --attempt N (steer that attempt); rexcel answer JOB TEXT --attempt N (answer that ASK); rexcel resume JOB TEXT --attempt N (more work for an ended job); rexcel status|open|log|stop|land JOB; rexcel jobs [N]; rexcel metrics");
	} catch (e: any) {
		console.error(`? ${e?.message ?? e}`);
		process.exit(1);
	}
}
