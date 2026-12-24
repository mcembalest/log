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
// replyRun resumes the same conversation with the answer.
import { admissionBlockers, computeCommand, hostCapacity, shellEnvironment } from "./capacity.ts";
import { installation } from "../server/installation.ts";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { conf } from "../server/config.ts";
import { geminiWorkerModelId, isGeminiWorkerModel, PERSONAL_CLAUDE_DIR, workerSelection } from "../harness/drivers.ts";
import { logHome, worktreeRoot } from "../server/places.ts";
import { claimPublish, claimWaiting, findValidatedCheckpoints, listRuns, markRunStale, readRun, registerWaiting, runStaleState, supersedeLane, unsettledRuns, waitingRuns } from "../server/runs.ts";
import { cleanupJob, installHook, toplevel } from "./jobs-lifecycle.ts";
import { containerOf, trustWorktree } from "./jobs-shared.ts";
import { FAIL, OK, openStore as openJobs } from "./jobs-store.ts";
import { dataCwd, dataFormula, landData, makeDataJob, makeWorktree, worktreeFormula } from "./jobs-worktree.ts";

const SELF = fileURLToPath(import.meta.url);
const REX_SESSION = "jobs";
const TICK_MS = 3_000;
const START_MS = 60_000; // a queued job whose window never ran it is failed after this
const RULES = "You are running unattended as a job: nobody sees questions as you go. End your last message with one line: DONE: and the result, FAILED: and why, or ASK: and the question if you need an answer before you can go on.";
const AP_KEY_ITEM = installation.claudeWork; // a job's AP sign-in (container and Mac, decoupled from interactive ~/.claude)
export const PERSONAL_KEY_ITEM = installation.claudePersonal; // a contained job's own sign-in on the personal plan
export const AP_GEMINI_KEY_ITEM = installation.geminiWork; // AP Tier 3 Gemini API key (covered by credits)
export const PERSONAL_GEMINI_KEY_ITEM = installation.geminiPersonal; // Personal Gemini API key
export { AP_KEY_ITEM };
const PI_BIN = join(homedir(), ".local", "bin", "pi");
const PI_MODELS_JSON = JSON.stringify({
	providers: {
		google: {
			models: [
				{
					id: "gemini-4-helium",
					name: "Gemini 4 Helium",
					api: "google-generative-ai",
					reasoning: true,
					input: ["text", "image"],
					cost: { input: 0.5, output: 3, cacheRead: 0.05, cacheWrite: 0 },
					contextWindow: 1_048_576,
					maxTokens: 65_536,
				},
			],
		},
	},
}, null, 2);
const ensurePiAgentDir = (home: string): string => {
	const dir = join(home, "pi-worker");
	mkdirSync(dir, { recursive: true });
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

export interface CheckpointSpec {
	path: string;
	inputs?: string[];
	sha256?: string;
	size?: number;
	inputsHash?: string;
	valid?: boolean;
	validatedAt?: number;
}

export interface PublishSpec {
	from: string;
	to: string;
	publishedAt?: number;
	blocked?: boolean;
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
	todo?: string;
	parent?: string;
	dependsOn?: string[];
	heavy?: boolean;
	requestKey?: string;
	lane?: string;
	supersedes?: string;
	replacedBy?: { job: string; at: number };
	stale?: { by?: string; at: number; reason: string };
	checkpoint?: CheckpointSpec;
	publish?: PublishSpec;
	reusedFrom?: string;
	savedMs?: number;
	account?: "ap" | "personal";
	resume?: string; // the Claude session the next attempt continues
	block?: string; // the Rex block it runs in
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
	child?: number; // the program's own process group, which outlives a runner that was killed outright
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
	lane?: string;
	supersedes?: string;
	checkpoint?: { path: string; inputs?: string[] };
	publish?: { from: string; to: string };
	parent?: string;
	todo?: string;
	from?: string;
	allow?: string[];
	uncontained?: boolean;
	home?: string;
	image?: string;
	account?: "ap" | "personal"; // who pays; the contact card's choice when left out
	brief?: string; // a file the job reads, mounted read-only when it runs contained
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const oneLine = (s: unknown, max = 300) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export const makeRunId = (at = Date.now()): string => {
	const d = new Date(at);
	const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
	return `run-${stamp}-${randomBytes(3).toString("hex")}`;
};

export type StreamEvent =
	| { kind: "init"; sessionId?: string; model?: string }
	| { kind: "assistant"; tools: string[]; text?: string; tokens?: number }
	| { kind: "tool_result"; isError: boolean; preview: string }
	| { kind: "ignore" }
	| {
			kind: "result";
			subtype: string;
			isError: boolean;
			text: string;
			cost?: number;
			tokens?: number;
			input?: number;
			output?: number;
			cacheRead?: number;
			cacheWrite?: number;
			turns?: number;
			durationMs?: number;
			sessionId?: string;
			cumulativeCost?: boolean;
	  };

const sumUsage = (u: any) => {
	if (!u || typeof u !== "object") return undefined;
	const input = Number(u.input_tokens ?? 0);
	const output = Number(u.output_tokens ?? 0);
	const cacheRead = Number(u.cache_read_input_tokens ?? 0);
	const cacheWrite = Number(u.cache_creation_input_tokens ?? 0);
	const total = input + output + cacheRead + cacheWrite;
	return { input, output, cacheRead, cacheWrite, total };
};

export const parseStreamLine = (line: string): StreamEvent | undefined => {
	const trimmed = line.trim();
	if (!trimmed.startsWith("{")) return undefined;
	let msg: any;
	try {
		msg = JSON.parse(trimmed);
	} catch {
		return undefined;
	}
	if (!msg || typeof msg !== "object") return undefined;
	if (msg.type === "system" && msg.subtype === "init") {
		return { kind: "init", sessionId: msg.session_id, model: msg.model };
	}
	if (msg.type === "system" || msg.type === "rate_limit_event") {
		return { kind: "ignore" };
	}
	if (msg.type === "user") {
		const content = Array.isArray(msg.message?.content) ? msg.message.content : [];
		const tr = content.find((b: any) => b?.type === "tool_result");
		if (!tr) return { kind: "ignore" };
		const txt = typeof tr.content === "string" ? tr.content : JSON.stringify(tr.content ?? "");
		return { kind: "tool_result", isError: Boolean(tr.is_error), preview: oneLine(txt, 140) };
	}
	if (msg.type === "assistant") {
		const content = Array.isArray(msg.message?.content) ? msg.message.content : [];
		const tools: string[] = [];
		const texts: string[] = [];
		for (const block of content) {
			if (block?.type === "tool_use" && block.name) tools.push(String(block.name));
			else if (block?.type === "text" && block.text) texts.push(String(block.text));
		}
		const u = sumUsage(msg.message?.usage);
		return { kind: "assistant", tools, text: texts.join("\n").trim() || undefined, tokens: u?.total };
	}
	if (msg.type === "result") {
		const subtype = String(msg.subtype ?? (msg.is_error ? "error" : "success"));
		const u = sumUsage(msg.usage);
		return {
			kind: "result",
			subtype,
			isError: Boolean(msg.is_error || subtype !== "success"),
			text: typeof msg.result === "string" ? msg.result : "",
			cost: typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
			tokens: u?.total,
			input: u?.input,
			output: u?.output,
			cacheRead: u?.cacheRead,
			cacheWrite: u?.cacheWrite,
			turns: typeof msg.num_turns === "number" ? msg.num_turns : undefined,
			durationMs: typeof msg.duration_ms === "number" ? msg.duration_ms : undefined,
			sessionId: typeof msg.session_id === "string" ? msg.session_id : undefined,
		};
	}
	// pi --mode json NDJSON events (used by Gemini Helium/Neon workers).
	if (msg.type === "session" && typeof msg.id === "string") {
		return { kind: "init", sessionId: msg.id };
	}
	if (
		msg.type === "agent_start" ||
		msg.type === "agent_settled" ||
		msg.type === "turn_start" ||
		msg.type === "turn_end" ||
		msg.type === "message_start" ||
		msg.type === "message_update" ||
		msg.type === "tool_execution_start" ||
		msg.type === "tool_execution_update"
	) {
		return { kind: "ignore" };
	}
	if (msg.type === "tool_execution_end") {
		const txt = typeof msg.result === "string" ? msg.result : JSON.stringify(msg.result ?? msg.toolName ?? "");
		return { kind: "tool_result", isError: Boolean(msg.isError), preview: oneLine(txt, 140) };
	}
	if (msg.type === "message_end") {
		const m = msg.message;
		if (m?.role !== "assistant") return { kind: "ignore" };
		const content = Array.isArray(m.content) ? m.content : [];
		const tools: string[] = [];
		const texts: string[] = [];
		for (const block of content) {
			if ((block?.type === "toolCall" || block?.type === "tool_use") && block.name) tools.push(String(block.name));
			else if (block?.type === "text" && block.text) texts.push(String(block.text));
		}
		const u = m.usage;
		const tokens = u ? Number(u.totalTokens ?? Number(u.input ?? 0) + Number(u.output ?? 0) + Number(u.cacheRead ?? 0) + Number(u.cacheWrite ?? 0)) : undefined;
		return { kind: "assistant", tools, text: texts.join("\n").trim() || undefined, tokens };
	}
	if (msg.type === "agent_end" && Array.isArray(msg.messages)) {
		let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, tokens = 0, cost = 0, turns = 0, durationMs = 0;
		let last: any;
		for (const m of msg.messages) {
			if (m?.role !== "assistant") continue;
			last = m;
			turns += 1;
			const u = m.usage;
			if (u && typeof u === "object") {
				const i = Number(u.input ?? 0), o = Number(u.output ?? 0), cr = Number(u.cacheRead ?? 0), cw = Number(u.cacheWrite ?? 0);
				input += i;
				output += o;
				cacheRead += cr;
				cacheWrite += cw;
				tokens += Number(u.totalTokens ?? i + o + cr + cw);
				cost += Number(u.cost?.total ?? 0);
			}
			if (typeof m.durationMs === "number") durationMs += m.durationMs;
		}
		const content = Array.isArray(last?.content) ? last.content : [];
		const text = content.filter((b: any) => b?.type === "text" && b.text).map((b: any) => String(b.text)).join("\n").trim() || String(last?.errorMessage ?? "");
		const stop = String(last?.stopReason ?? "stop");
		const isError = stop === "error" || stop === "aborted" || Boolean(last?.errorMessage);
		return {
			kind: "result",
			subtype: isError ? (stop || "error") : "success",
			isError,
			text,
			cost,
			tokens,
			input,
			output,
			cacheRead,
			cacheWrite,
			turns,
			durationMs: durationMs || undefined,
			cumulativeCost: false,
		};
	}
	return undefined;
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

// A runner killed outright can't stop its program, which would go on working (and spending) with nobody listening. The
// group is ended only if it is still the one this attempt started: a pid can be reused.
const reapChild = (job: RunRecord) => {
	if (!job.child || !job.start) return;
	const r = spawnSync("ps", ["-o", "pgid=,lstart=", "-p", String(job.child)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
	const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(r.stdout ?? "");
	if (!m || Number(m[1]) !== job.child || Math.abs(Date.parse(m[2]) - job.start) > 5_000) return;
	try {
		process.kill(-job.child, "SIGTERM");
		event(job, "reaped", `its program (${job.child}) was still running`);
	} catch {}
};

// Checkpoint hashing & atomic staging publish helpers.
const hashFile = (filePath: string): { sha256: string; size: number } | undefined => {
	try {
		const st = statSync(filePath);
		if (!st.isFile() || st.size === 0) return undefined;
		const sha256 = createHash("sha256").update(readFileSync(filePath)).digest("hex");
		return { sha256, size: st.size };
	} catch {
		return undefined;
	}
};

const hashInputs = (inputs: string[] | undefined, cwd: string): string | null | undefined => {
	if (!inputs?.length) return undefined;
	const resolved = [...new Set(inputs.map((p) => resolve(cwd, p)))].sort();
	const h = createHash("sha256");
	for (const p of resolved) {
		try {
			const st = statSync(p);
			if (!st.isFile()) return null;
			h.update(`${p}\0${st.size}\0`);
			h.update(readFileSync(p));
			h.update("\0");
		} catch {
			return null;
		}
	}
	return h.digest("hex");
};

const publishFile = (from: string, to: string, id: string) => {
	mkdirSync(dirname(to), { recursive: true });
	const tmp = `${to}.tmp-${id}`;
	copyFileSync(from, tmp);
	renameSync(tmp, to);
};

const findReusableCheckpoint = (job: RunRecord, home: string): { prior?: RunRecord; reason?: string } => {
	if (!job.checkpoint?.path) return {};
	const inputsHash = hashInputs(job.checkpoint.inputs, job.cwd);
	if (inputsHash === null) return { reason: "missing checkpoint input" };
	const candidates = findValidatedCheckpoints(job.checkpoint.path, inputsHash, home) as RunRecord[];
	const current = hashFile(job.checkpoint.path);
	for (const prior of candidates) {
		const ck = prior.checkpoint;
		if (!ck?.valid || !ck.sha256) continue;
		if (inputsHash !== undefined && ck.inputsHash !== inputsHash) continue;
		if (inputsHash === undefined && ck.inputsHash !== undefined) continue;
		if (current && current.sha256 === ck.sha256 && current.size === ck.size) return { prior };
	}
	if (candidates.length || existsSync(job.checkpoint.path)) {
		return { reason: current ? "checkpoint digest mismatch or unvalidated file" : "checkpoint missing or empty" };
	}
	return {};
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
const settle = (store: Store, job: RunRecord, outcome: string, result: string, home: string) => {
	const now = Date.now();
	const wall = job.start ? Math.max(0, now - job.start) : 0;
	const queueMs = job.queueMs ?? (job.start ? Math.max(0, job.start - job.set) : job.reusedFrom ? 0 : Math.max(0, now - job.set));
	const wastedMs = outcome === "stopped" || outcome === "replaced" || outcome === "FAILED" ? wall : 0;
	Object.assign(job, { outcome, result: oneLine(result, 400), end: now, wall, queueMs, wastedMs, pid: undefined });
	const last = job.runs.at(-1);
	if (last && !last.end) Object.assign(last, { end: now, outcome, result: job.result });
	event(job, outcome === "asking" ? "asking" : "closed", `${outcome}: ${job.result}`);
	if (outcome !== "asking") Object.assign(job, { closed: now, closedBy: outcome });
	store.write(job);
	if (outcome === "asking") return job;
	if (job.data && outcome === "DONE" && !runStaleState(job.id, home).stale) (landData as any)(store, job, now, home); // its edits, committed by the Mac
	if (job.contained) cleanupJob(store as any, job, { at: now, home });
	kickDependents(home);
	return job;
};

// The window a job runs in. LOG_RUN_LAUNCH=direct (the tests) runs the same program with no Rex.
const openWindow = (label: string, cwd: string, cmd: string[]) => {
	const rex = (args: string[]) => execFileSync("rex", args, { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
	const name = label.replace(/[^\w .-]+/g, " ").trim().slice(0, 40) || "job";
	const inSession = () => rex(["window", "new", "-s", REX_SESSION, name, "--focus=false", "--cwd", cwd, "--", ...cmd]);
	try {
		return inSession();
	} catch (e: any) {
		if (!/not found/.test(String(e?.stderr ?? e))) throw e;
		return rex(["new", REX_SESSION, "--window", name, "--cwd", cwd, "--", ...cmd]);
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
const launch = (store: Store, job: RunRecord, home: string) => {
	job.outcome = "queued";
	const cmd = [process.execPath, SELF, "exec", job.id, "--home", home];
	try {
		if (job.contained && !job.worktree && !job.data) prepare(store, job, home);
		store.write(job);
		if (process.env.LOG_RUN_LAUNCH === "direct") spawn(cmd[0], cmd.slice(1), { detached: true, stdio: "ignore" }).unref();
		else openWindow(job.name, job.cwd, cmd);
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
	const cap = hostCapacity(home);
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
		if (admissionBlockers(job, cap).length) continue;
		if (!claimWaiting(id, !!job.heavy, home)) continue;
		event(job, "admitted");
		launch(store, job, home);
	}
};

// What a job runs: its program, its environment, and what goes in on stdin.
const commandOf = (store: Store, job: RunRecord, home: string): { bin: string; args: string[]; env: NodeJS.ProcessEnv; input?: string } => {
	if (job.kind === "shell") {
		const args = ["-c", job.cmd ?? ""];
		const env = shellEnvironment(process.env, job);
		return process.platform === "darwin"
			? { bin: "/usr/bin/nice", args: ["-n", "5", "sh", ...args], env }
			: { bin: "sh", args, env };
	}
	const modelId = job.model ?? conf("workers.model", home);
	const personal = job.account === "personal";
	if (isGeminiWorkerModel(modelId)) {
		const gModel = geminiWorkerModelId(modelId);
		const keyItem = personal ? PERSONAL_GEMINI_KEY_ITEM : AP_GEMINI_KEY_ITEM;
		const piArgs = ["--provider", "google", "--model", gModel, "--mode", "json", "--append-system-prompt", RULES, "-p", ...(job.resume ? ["--session", job.resume] : [])];
		if (job.contained) {
			return { bin: CONTAINED_BIN, args: [join(store.dir, `${job.id}.json`), "--pi", ...piArgs], env: { ...process.env, LOG_WORKER_KEY: keyItem }, input: job.prompt };
		}
		const agentDir = ensurePiAgentDir(home);
		const sessDir = join(home, "jobs", "pi-sessions", job.id);
		mkdirSync(sessDir, { recursive: true });
		const gKey = readKey(keyItem);
		return {
			bin: PI_BIN,
			args: ["--agent-dir", agentDir, "--session-dir", sessDir, ...piArgs],
			env: gKey ? { ...process.env, GEMINI_API_KEY: gKey } : process.env,
			input: job.prompt,
		};
	}
	const model = ["--model", modelId, "--append-system-prompt", RULES];
	const resume = job.resume ? ["--resume", job.resume] : [];
	if (job.contained) return { bin: CONTAINED_BIN, args: [join(store.dir, `${job.id}.json`), "--headless", ...model, ...resume], env: { ...process.env, LOG_WORKER_KEY: personal ? PERSONAL_KEY_ITEM : AP_KEY_ITEM }, input: job.prompt };
	const apToken = personal ? undefined : readKey(AP_KEY_ITEM);
	return {
		bin: "claude",
		args: ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "auto", ...model, ...resume],
		env: personal ? { ...process.env, CLAUDE_CONFIG_DIR: PERSONAL_CLAUDE_DIR } : apToken ? { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: apToken } : process.env,
		input: job.prompt,
	};
};

export const execRun = (id: string, home = logHome()): Promise<RunRecord> => {
	const store = openStore(home);
	const job = store.read(id);
	if (!job || job.outcome !== "queued") throw new Error(`${id} is ${job?.outcome ?? "not a job"}, not queued`);
	const say = (text: string) => {
		appendFileSync(job.logFile, `[${new Date().toISOString().slice(11, 19)}] ${text}\n`);
		console.log(text);
	};

	return new Promise((done) => {
		let ended = false;
		let childPid: number | undefined;
		const end = (outcome: string, result: string) => {
			if (ended) return;
			ended = true;
			say(`${outcome}: ${result}`);
			done(settle(store, job, outcome, result, home));
		};
		const stop = () => {
			if (job.contained) spawnSync(CONTAINER_BIN, ["rm", "-f", job.contained.name], { stdio: "ignore", timeout: 10_000 });
			if (childPid) {
				try {
					process.kill(-childPid, "SIGTERM");
				} catch {}
			}
			const st = runStaleState(job.id, home);
			if (job.publish) {
				job.publish.blocked = true;
				try {
					if (job.publish.from !== job.publish.to) rmSync(job.publish.from, { force: true });
				} catch {}
			}
			if (st.stale && st.outcome === "replaced") {
				const reason = `superseded by ${st.by ?? "newer job"}`;
				if (st.by && st.by !== "cancelled") job.replacedBy = { job: st.by, at: Date.now() };
				job.stale = { ...(st.by && st.by !== "cancelled" ? { by: st.by } : {}), at: Date.now(), reason };
				event(job, "stale-blocked", reason);
				end("replaced", reason);
			} else {
				end("stopped", "stopped before it finished");
			}
			process.exit(1);
		};
		// Install signal handlers BEFORE publishing running + pid so an immediate stopRun can never kill us unsettled.
		for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.once(sig, stop); // SIGHUP: its window was closed

		const start = Date.now();
		Object.assign(job, { outcome: "running", start, queueMs: Math.max(0, start - job.set), pid: process.pid, block: process.env.REX_BLOCK });
		job.runs.push({ start });
		event(job, "working");
		store.write(job);
		say(`${job.name} (${[job.kind === "shell" ? job.cmd : (job.model ?? conf("workers.model")), job.contained && "contained", job.cwd].filter(Boolean).join(", ")})`);

		const launch = () => {
			if (ended) return;
			const { bin, args, env, input } = commandOf(store, job, home);
			const child = spawn(bin, args, { cwd: job.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
			childPid = child.pid;
			job.child = child.pid;
			store.write(job);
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
				if (ev.kind === "init") job.progress.sessionId = ev.sessionId;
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
				} else if (ev.kind === "result") {
					result = ev;
					Object.assign(job.progress, { turns: ev.turns, cost: ev.cost, tokens: ev.tokens, sessionId: ev.sessionId ?? job.progress.sessionId });
					const u = job.usage;
					const plus = (k: "calls" | "tokens" | "cost" | "input" | "output" | "cacheRead" | "cacheWrite", v = 0) => (u?.[k] ?? 0) + v;
					// Claude's total_cost_usd covers the whole conversation, so a reply's replaces the sum; pi's agent_end is per-attempt.
					const cost = ev.cumulativeCost !== false && job.resume && ev.sessionId === job.resume ? (ev.cost ?? u?.cost ?? 0) : plus("cost", ev.cost);
					job.usage = { calls: plus("calls", ev.turns), tokens: plus("tokens", ev.tokens), cost, input: plus("input", ev.input), output: plus("output", ev.output), cacheRead: plus("cacheRead", ev.cacheRead), cacheWrite: plus("cacheWrite", ev.cacheWrite), confidence: "high" };
				} else return;
				store.write(job);
			};
			for (const stream of [child.stdout, child.stderr]) {
				let buf = "";
				stream.setEncoding("utf8");
				stream.on("data", (chunk: string) => {
					const lines = (buf + chunk).split("\n");
					buf = lines.pop()!;
					lines.forEach(onLine);
				});
				stream.on("end", () => buf && onLine(buf));
			}
			child.on("error", (e) => end("FAILED", `it didn't start: ${e.message}`));
			child.on("close", (code) => {
				const text = result?.text || lastText || tail;
				const v = extractVerdict(text, result?.isError || code !== 0, code ?? 1, { allowEmpty: job.kind === "shell" });
				const finish = () => {
					if (ended) return;
					const gate = claimPublish(job.id, home);
					if (!gate.ok) {
						if (job.publish) {
							job.publish.blocked = true;
							try {
								if (job.publish.from !== job.publish.to) rmSync(job.publish.from, { force: true });
							} catch {}
						}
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
							const hashed = hashFile(job.checkpoint.path);
							const inputsHash = hashInputs(job.checkpoint.inputs, job.cwd);
							if (!hashed) return end("FAILED", `checkpoint missing or empty: ${job.checkpoint.path}`);
							if (inputsHash === null) return end("FAILED", "checkpoint input missing at validation");
							Object.assign(job.checkpoint, {
								sha256: hashed.sha256,
								size: hashed.size,
								...(inputsHash ? { inputsHash } : {}),
								valid: true,
								validatedAt: Date.now(),
							});
							event(job, "checkpoint-valid", `${hashed.size}B sha256:${hashed.sha256.slice(0, 12)}`);
						}
					}
					end(v.outcome, v.result);
				};
				const pubDelayMs = Number(process.env.LOG_RUN_BEFORE_PUBLISH_SLEEP_MS) || 0;
				if (pubDelayMs > 0) setTimeout(finish, pubDelayMs);
				else finish();
			});
		};

		const delayMs = Number(process.env.LOG_RUN_BEFORE_SPAWN_SLEEP_MS) || 0;
		if (delayMs > 0) setTimeout(launch, delayMs);
		else launch();
	});
};

export const hasKey = (item: string) => spawnSync("security", ["find-generic-password", "-s", item], { stdio: "ignore" }).status === 0;
const readKey = (item: string): string | undefined => {
	const r = spawnSync("security", ["find-generic-password", "-s", item, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
	return r.status === 0 ? r.stdout.trim() || undefined : undefined;
};

export const startRun = (opts: StartRunOptions): RunRecord => {
	const home = opts.home ?? logHome();
	const store = openStore(home);
	const kind: RunKind = opts.kind ?? (opts.cmd && !opts.prompt ? "shell" : "agent");
	if ((opts.heavy || opts.requestKey !== undefined) && kind !== "shell") throw new Error("--heavy and --key apply to shell jobs");
	if (opts.requestKey !== undefined && !/^[a-zA-Z0-9_.:-]{1,128}$/.test(opts.requestKey)) throw new Error("Use a short --key with letters, digits, dots, hyphens, underscores or colons");
	const text = (kind === "agent" ? opts.prompt : opts.cmd)?.trim();
	if (!text) throw new Error(`a ${kind} job needs ${kind === "agent" ? "a prompt" : "a command"}`);
	const cwd = resolve(opts.cwd ?? process.cwd());
	if (!existsSync(cwd)) throw new Error(`no folder ${cwd}`);
	const worker = workerSelection(home);
	const now = Date.now();
	const id = makeRunId(now);
	const job: RunRecord = {
		id,
		runner: "structured",
		kind,
		name: opts.name?.trim() || oneLine(text, 40),
		cwd,
		...(kind === "agent" ? { prompt: text, formula: `> ${text}`, model: opts.model ?? worker.model, account: opts.account ?? worker.account } : { cmd: text, formula: text }),
		...(opts.brief && { brief: resolve(opts.brief) }),
		...(opts.from && { from: String(opts.from) }),
		...(opts.todo && { todo: opts.todo }),
		...(opts.parent && { parent: opts.parent }),
		...(kind === "shell" && (opts.heavy ?? computeCommand(text)) && { heavy: true }),
		...(opts.requestKey && { requestKey: opts.requestKey }),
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
	if (kind === "agent" && !opts.uncontained) {
		if (gemini) {
			const item = job.account === "personal" ? PERSONAL_GEMINI_KEY_ITEM : AP_GEMINI_KEY_ITEM;
			if (!hasKey(item)) throw new Error(`contained Gemini jobs need Keychain item ${item}`);
		} else {
			if (job.account === "personal" && !hasKey(PERSONAL_KEY_ITEM))
				throw new Error(`contained jobs aren't signed in to the personal plan yet (no Keychain item ${PERSONAL_KEY_ITEM}, from \`CLAUDE_CONFIG_DIR=~/.claude-personal claude setup-token\`); add --uncontained or --account ap`);
			if (job.account === "ap" && !hasKey(AP_KEY_ITEM))
				throw new Error(`contained jobs aren't signed in to the AP plan yet (no Keychain item ${AP_KEY_ITEM}, from \`claude setup-token\`); add --uncontained or --account personal`);
		}
		job.contained = { name: containerOf(job), image: opts.image ?? "log-worker", ...(opts.allow?.length && { allow: opts.allow }) };
	} else if (kind === "agent") {
		if (gemini) {
			const item = job.account === "personal" ? PERSONAL_GEMINI_KEY_ITEM : AP_GEMINI_KEY_ITEM;
			if (!hasKey(item)) throw new Error(`Gemini jobs need Keychain item ${item}`);
		} else if (job.account === "ap" && !hasKey(AP_KEY_ITEM)) {
			throw new Error(`uncontained AP jobs need Keychain item ${AP_KEY_ITEM} (from \`claude setup-token\`) so they don't bill your interactive ~/.claude sign-in`);
		}
		const repo = toplevel(cwd);
		if (repo) installHook(repo, home); // a commit it makes names its job
	}

	// Deduplicate keyed submissions first so replays never supersede or re-run existing work.
	let registeredId = id;
	const cap = hostCapacity(home);
	const blockers = admissionBlockers(job, cap);
	const needsQueue = Boolean(job.dependsOn || job.heavy || job.requestKey || job.checkpoint || blockers.length);
	if (job.requestKey) {
		job.outcome = "waiting";
		const registered = registerWaiting(job, store.write, home);
		if (registered.id !== id) {
			const spec = (r: RunRecord) =>
				JSON.stringify([r.cmd, r.cwd, r.brief, r.todo, r.heavy, r.lane, r.checkpoint?.path, r.publish?.to, [...(r.dependsOn ?? [])].sort()]);
			if (spec(registered) !== spec(job)) throw new Error(`Key ${job.requestKey} already names different work (${registered.id}). Use a new key for a new attempt.`);
			return store.read(registered.id) ?? registered;
		}
		registeredId = registered.id;
	}

	if (job.lane || job.supersedes) {
		for (const prev of supersedeLane(job, home)) {
			stopRun(prev.id, home, { outcome: "replaced", reason: `superseded by ${job.id}`, by: job.id });
		}
	}

	if (!needsQueue) return launch(store, job, home);
	if (!job.requestKey) {
		job.outcome = "waiting";
		registerWaiting(job, store.write, home);
	}
	kickDependents(home); // admits immediately if dependencies, checkpoints, CPU slot, and pressure allow
	return store.read(registeredId)!;
};

// An answer to a job that asked, or more work for one that ended: the same record and conversation, one more attempt.
export const replyRun = (id: string, text: string, home = logHome()): RunRecord => {
	const store = openStore(home);
	const job = store.read(id);
	if (!job?.progress?.sessionId) throw new Error(`${id} has no conversation to continue`);
	if (job.worktree && !existsSync(job.worktree)) throw new Error(`${id}'s worktree is gone (landed or cleaned up): start a new job`);
	if (!job.end) throw new Error(`${id} is ${job.outcome}`);
	Object.assign(job, { prompt: text, resume: job.progress.sessionId, end: undefined, closed: undefined, closedBy: undefined, result: undefined });
	event(job, "reply", oneLine(text));
	return launch(store, job, home);
};

// The user takes over: the job's conversation in an ordinary Claude or pi window. Its folder is trusted, since the job already ran there.
export const openRun = (id: string, home = logHome()) => {
	const job = openStore(home).read(id);
	if (!job?.progress?.sessionId || job.contained) throw new Error(`${id} has no conversation to open`);
	if (!job.end) throw new Error(`${id} is ${job.outcome}: rexcel stop it first`);
	const personal = job.account === "personal";
	if (isGeminiWorkerModel(job.model)) {
		const agentDir = ensurePiAgentDir(home);
		const sessDir = join(home, "jobs", "pi-sessions", job.id);
		const item = personal ? PERSONAL_GEMINI_KEY_ITEM : AP_GEMINI_KEY_ITEM;
		return openWindow(`${job.name} (open)`, job.cwd, [
			"sh",
			"-c",
			'GEMINI_API_KEY="$(security find-generic-password -s "$1" -w)" exec "$2" --agent-dir "$3" --session-dir "$4" --session "$5"',
			"_",
			item,
			PI_BIN,
			agentDir,
			sessDir,
			job.progress.sessionId,
		]);
	}
	trustWorktree(job.cwd, personal ? join(PERSONAL_CLAUDE_DIR, ".claude.json") : undefined);
	return openWindow(`${job.name} (open)`, job.cwd, ["env", ...(personal ? [`CLAUDE_CONFIG_DIR=${PERSONAL_CLAUDE_DIR}`] : []), "claude", "--no-chrome", "--resume", job.progress.sessionId]);
};

export const waitRun = async (id: string, home = logHome(), opts?: { timeoutMs?: number }): Promise<RunRecord> => {
	const store = openStore(home);
	const deadline = opts?.timeoutMs ? Date.now() + opts.timeoutMs : undefined;
	for (;;) {
		const job = store.read(id);
		if (!job) throw new Error(`no job ${id}`);
		if (job.end) return job;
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
		reapChild(job);
		if (job.publish) {
			job.publish.blocked = true;
			try {
				if (job.publish.from !== job.publish.to) rmSync(job.publish.from, { force: true });
			} catch {}
		}
		if (outcome === "replaced") {
			if (opts?.by) job.replacedBy = { job: opts.by, at: Date.now() };
			job.stale = { ...(opts?.by ? { by: opts.by } : {}), at: Date.now(), reason };
			event(job, "stale-blocked", reason);
		}
		return settle(store, job, outcome, reason, home);
	}
	try {
		process.kill(job.pid!, "SIGTERM"); // it settles its own record
		return job;
	} catch (e: unknown) {
		if ((e as NodeJS.ErrnoException)?.code !== "ESRCH") throw e;
		const fresh = store.read(id) ?? job;
		if (fresh.closed) return fresh;
		reapChild(fresh);
		if (fresh.publish) fresh.publish.blocked = true;
		if (outcome === "replaced") {
			if (opts?.by) fresh.replacedBy = { job: opts.by, at: Date.now() };
			fresh.stale = { ...(opts?.by ? { by: opts.by } : {}), at: Date.now(), reason };
			event(fresh, "stale-blocked", reason);
		}
		return settle(store, fresh, outcome, reason, home);
	}
};

// The server's tick. told is written only after `tell` succeeds, so a note missed by a crash or a restart is sent again.
export const sweepRuns = async (tell: (job: RunRecord) => Promise<unknown>, home = logHome()) => {
	const store = openStore(home);
	let firstError: unknown;
	for (const id of unsettledRuns(home)) {
		const job = store.read(id);
		if (!job) continue;
		if (job.outcome === "waiting") {
			// A claimant died between its SQLite reservation and writing the launch record.
			const row = readRun(id, home);
			if (row?.status === "queued" && Date.now() - row.at > START_MS) {
				job.recovered = true;
				event(job, "recovered", "launch interrupted before the program started");
				settle(store, job, "FAILED", "launch interrupted before the program started", home);
			}
		}
		if (!job.end && ((job.pid && !alive(job.pid)) || (job.outcome === "queued" && !job.pid && Date.now() - (job.events.at(-1)?.at ?? job.set) > START_MS))) {
			if (job.pid) reapChild(job);
			job.recovered = true;
			const why = job.pid ? "its process died without a result" : "its window never started it";
			event(job, "recovered", why);
			settle(store, job, "FAILED", why, home);
		}
		if (!job.end || job.told === job.end) continue;
		try {
			await tell(job);
			const fresh = store.read(id);
			if (fresh?.end === job.end) {
				const attempts = (fresh.deliveryAttempts ?? 0) + 1;
				if (attempts > 1) {
					fresh.recovered = true;
					event(fresh, "retried-delivery", `delivered on attempt ${attempts}`);
				}
				store.write({ ...fresh, deliveryAttempts: attempts, told: job.end });
			}
		} catch (error) {
			const fresh = store.read(id);
			if (fresh?.end === job.end) store.write({ ...fresh, deliveryAttempts: (fresh.deliveryAttempts ?? 0) + 1 });
			// Leave only this result unacknowledged. Other owners can still make progress.
			firstError ??= error;
		}
	}
	kickDependents(home);
	if (firstError) throw firstError;
};

export interface SchedulerMetrics {
	counts: { total: number; done: number; reused: number; waiting: number; queued: number; running: number; stopped: number; replaced: number; failed: number };
	queueMs: { total: number; max: number; avg: number; byId: Record<string, number> };
	wastedMs: { total: number; stopped: number; replaced: number; failed: number; byId: Record<string, number> };
	savedMs: number;
	recovery: { recoveredRuns: number; reapedProcesses: number; staleBlockedPublishes: number; deliveryRetries: number };
}

export function schedulerMetrics(home = logHome(), now = Date.now()): SchedulerMetrics {
	const runs = openStore(home).all().filter((r) => r.runner === "structured");
	const counts = { total: runs.length, done: 0, reused: 0, waiting: 0, queued: 0, running: 0, stopped: 0, replaced: 0, failed: 0 };
	const queueById: Record<string, number> = {};
	const wastedById: Record<string, number> = {};
	let queueTotal = 0;
	let queueMax = 0;
	let wastedStopped = 0;
	let wastedReplaced = 0;
	let wastedFailed = 0;
	let savedMs = 0;
	let recoveredRuns = 0;
	let reapedProcesses = 0;
	let staleBlockedPublishes = 0;
	let deliveryRetries = 0;

	for (const r of runs) {
		if (r.outcome === "DONE" || r.outcome === "VERIFIED") counts.done++;
		else if (r.outcome === "waiting") counts.waiting++;
		else if (r.outcome === "queued") counts.queued++;
		else if (r.outcome === "running") counts.running++;
		else if (r.outcome === "stopped") counts.stopped++;
		else if (r.outcome === "replaced") counts.replaced++;
		else if (r.outcome === "FAILED") counts.failed++;
		if (r.reusedFrom) counts.reused++;

		const q = r.queueMs ?? (r.start ? Math.max(0, r.start - r.set) : r.end ? Math.max(0, r.end - r.set) : Math.max(0, now - r.set));
		queueById[r.id] = q;
		queueTotal += q;
		if (q > queueMax) queueMax = q;

		const w = r.wastedMs ?? (r.outcome === "stopped" || r.outcome === "replaced" || r.outcome === "FAILED" ? (r.wall ?? 0) : 0);
		if (w > 0) wastedById[r.id] = w;
		if (r.outcome === "stopped") wastedStopped += w;
		else if (r.outcome === "replaced") wastedReplaced += w;
		else if (r.outcome === "FAILED") wastedFailed += w;

		savedMs += r.savedMs ?? 0;
		if (r.recovered) recoveredRuns++;
		for (const ev of r.events ?? []) {
			if (ev.kind === "reaped") reapedProcesses++;
			else if (ev.kind === "stale-blocked") staleBlockedPublishes++;
		}
		if ((r.deliveryAttempts ?? 0) > 1) deliveryRetries += (r.deliveryAttempts ?? 0) - 1;
	}

	const wastedTotal = wastedStopped + wastedReplaced + wastedFailed;
	return {
		counts,
		queueMs: { total: queueTotal, max: queueMax, avg: runs.length ? Math.round(queueTotal / runs.length) : 0, byId: queueById },
		wastedMs: { total: wastedTotal, stopped: wastedStopped, replaced: wastedReplaced, failed: wastedFailed, byId: wastedById },
		savedMs,
		recovery: { recoveredRuns, reapedProcesses, staleBlockedPublishes, deliveryRetries },
	};
}
export const startSweep = (tell: (job: RunRecord) => Promise<unknown>, home = logHome()) => {
	let busy = false;
	return setInterval(async () => {
		if (busy) return;
		busy = true;
		await sweepRuns(tell, home).catch((e) => console.log("log: jobs sweep failed", e?.message ?? e));
		busy = false;
	}, TICK_MS).unref();
};

if (import.meta.main) {
	const { values: f, positionals: pos } = parseArgs({
		args: process.argv.slice(2),
		allowPositionals: true,
		options: {
			home: { type: "string" }, name: { type: "string" }, cwd: { type: "string" }, model: { type: "string" }, todo: { type: "string" }, from: { type: "string" },
			heavy: { type: "boolean" }, light: { type: "boolean" }, key: { type: "string" }, lane: { type: "string" }, supersedes: { type: "string" },
			checkpoint: { type: "string" }, input: { type: "string", multiple: true }, "publish-from": { type: "string" }, "publish-to": { type: "string" },
			task: { type: "string" }, after: { type: "string", multiple: true }, allow: { type: "string", multiple: true }, account: { type: "string" }, uncontained: { type: "boolean" }, wait: { type: "boolean" },
		},
	});
	const home = f.home ?? logHome();
	const [cmd, a = "", b = ""] = pos;
	const show = (j: RunRecord) =>
		console.log(
			[
				j.id,
				j.outcome,
				j.name,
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
	try {
		if (cmd === "exec") await execRun(a, home);
		else if (cmd === "run") {
			const agent = a.startsWith(">");
			if (f.light && (agent || f.heavy)) throw Error("--light requires a shell job without --heavy");
			if (Boolean(f["publish-from"]) !== Boolean(f["publish-to"])) throw Error("--publish-from and --publish-to must be paired");
			const job = startRun({
				...(agent ? { prompt: a.slice(1).replace(/^\s*\/clear \|/, "") } : { cmd: a }),
				name: f.name,
				cwd: f.cwd,
				model: f.model,
				todo: f.todo,
				from: f.from ?? process.env.REXCEL_THREAD,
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
				brief: f.task,
				home,
			});
			show(f.wait ? await waitRun(job.id, home) : job);
		} else if (cmd === "reply") show(replyRun(a, b, home));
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
		else if (cmd === "list") for (const r of listRuns(home, { limit: Number(a) || 15 })) r.record && show(r.record);
		else throw new Error("usage: rexcel run '> prompt' | 'command' [--cwd DIR] [--model M] [--name N] [--todo ID] [--from THREAD] [--lane LANE] [--supersedes JOB] [--checkpoint PATH [--input PATH]...] [--publish-from SRC --publish-to DST] [--after JOB]... [--heavy|--light] [--key KEY] [--allow HOST]... [--task FILE] [--account ap|personal] [--uncontained] [--wait]; rexcel reply JOB TEXT; rexcel status|open|log|stop|land JOB; rexcel jobs [N]; rexcel metrics");
	} catch (e: any) {
		console.error(`? ${e?.message ?? e}`);
		process.exit(1);
	}
}
