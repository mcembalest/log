// Direct contained workers for native threads and MCP apps. No additional thread turn to
// start a job. The caller selects how it reports completion (notify).
//
// Nothing here schedules or launches. startRun (workers/runner.ts) checks the host, the model's sign-in and who pays,
// and registers the job in log.sqlite's runs; the runner's own admission starts it when its upstream jobs, memory, disk
// and quota allow. A crash after the receipt loses nothing: the server's sweep starts any job still waiting.
//
// The authenticated owner tier gets direct worker access, using Log's configured source workspace.
// An explicit legacy jobs grant can narrow accounts/workspaces or add a concurrency cap.
// The caller names a workspace, never a path; states the model and who pays, so nothing falls back in silence; and
// gives instructions for a contained agent, never a command.
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { WORKER_MODELS } from "../harness/model-catalog.ts";
import { isGeminiWorkerModel } from "../harness/drivers.ts";
import type { TodoItem, TodosDoc } from "../todos/todos.ts";
import { toplevel } from "../workers/jobs-lifecycle.ts";
import { readJobFile } from "../workers/jobs-store.ts";
import { containerName } from "../workers/jobs-shared.ts";
import { dataCwd } from "../workers/jobs-worktree.ts";
import { JOB_NOTIFY } from "../workers/job-notify.ts";
import { kickSoon, startRun, waitingReason, type RunRecord } from "../workers/runner.ts";
import { findKeyedRun, readRun, readRunAttemptGate } from "./runs.ts";
import { placePath } from "./places.ts";

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const JOB_ID = /^run-\d{8}-\d{6}-[0-9a-f]{6}$/;
const account = z.enum(["ap", "personal"]);
const nonce = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const jobsGrant = z.strictObject({
	workspaces: z.record(z.string().regex(NAME), z.string().max(512).refine(isAbsolute)),
	/** Explicit, stable payer allowlist; a later preference change cannot expand authorization. */
	accounts: z.array(account).min(1),
	/** An optional cap on this app's jobs in flight. Without it, only the machine and the accounts limit them. */
	maxActive: z.int().min(1).optional(),
});
export type JobsGrant = z.infer<typeof jobsGrant>;

export const logWorkspace = () => process.env.LOG_REPO ?? placePath("log");

/** The owner's capabilities follow the owner tier, not the client name or a second opt-in.
 * The workspace is an installation-owned named place, never a caller-supplied path.
 * Payer choice remains explicit per job; the runner checks credentials, limits and containment. */
export function ownerJobsGrant(): JobsGrant {
	return { workspaces: { log: logWorkspace() }, accounts: ["ap", "personal"] };
}

export const jobSubmit = z.strictObject({
	nonce,
	/** Whose work this is. Without it the job belongs to the app alone. */
	thread: z.int().positive().optional(),
	/** The todo it serves, with the todos revision the caller read. */
	todo: z.string().min(1).max(80).optional(),
	base: z.int().nonnegative().optional(),
	ifLatestJob: z.string().regex(JOB_ID).nullable().optional().describe("Require this thread and Todo's latest registered run ID, or null for no prior run. Omit to skip the comparison."),
	/** Allow it beside other jobs of the same todo. */
	parallel: z.boolean().default(false),
	workspace: z.string().regex(NAME),
	task: z.string().trim().min(1).max(8000),
	model: z.enum(WORKER_MODELS.map((m) => m.id) as [string, ...string[]]),
	account,
	host: z.string().regex(/^[A-Za-z0-9.-]{1,128}$/).optional(),
	after: z.array(z.string().regex(JOB_ID)).max(8).optional(),
	/** Whether the job's end starts a turn in `thread` (workers/job-notify.ts). An app follows its own job, so nobody is woken unless it asks. */
	notify: z.enum(JOB_NOTIFY).default("passive"),
})
	.refine((a) => a.todo === undefined || (a.thread !== undefined && a.base !== undefined), "a todo needs its thread and base")
	.refine((a) => a.ifLatestJob === undefined || a.todo !== undefined, "ifLatestJob needs a todo")
	.refine((a) => a.notify === "passive" || a.thread !== undefined, "notify needs a thread");
export type JobSubmit = z.output<typeof jobSubmit>;
export const jobReceiptInput = z.strictObject({ nonce: nonce.optional(), id: z.string().regex(JOB_ID).optional() })
	.refine((a) => (a.nonce === undefined) !== (a.id === undefined));

const deny = (code: string): never => {
	throw new Error(`denied: ${code}`);
};

// Credentials and host paths never belong in a task: the job signs in from the host's Keychain and gets its folder from
// the workspace. This catches the accidental paste; containment is what limits the job.
const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY|\bsk-[A-Za-z0-9_-]{16,}|\bgh[opsur]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}|\bxox[abprs]-[\w-]{10,}|\beyJ[\w-]{10,}\.eyJ[\w-]{10,}|\bBearer\s+[\w.~+/-]{16,}|\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?[\w.~+/-]{12,}/i;
const HOST_ROOT = String.raw`(?:file:\/\/|~\/|\/(?:Users|home|root|private|tmp|etc|var|opt|Volumes|Library|System)\/)`;
const HOST_PATH = new RegExp(`(?:^|[\\s"'\`(=:<[])${HOST_ROOT}`, "m");

/** The same patterns, removed from what an agent wrote. A net for accidents, not a guarantee. */
export const redact = (s: string): string =>
	s
		.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted]")
		.replace(new RegExp(SECRET.source, "gi"), "[redacted]")
		.replace(new RegExp(`(?<![\\w.~/-])${HOST_ROOT}[^\\s"'\`)>\\],;]*`, "g"), "[host path]");

const viaOf = (app: string): string => `mcp:${app}`;
/** One key per app and nonce, whichever thread it names. */
export const jobKey = (app: string, n: string): string => requestKey(`mcp.${app}`, n);
const requestKey = (scope: string, n: string) => `${scope}.${createHash("sha256").update(n).digest("hex").slice(0, 32)}`;
// Like base, ifLatestJob conditions a new admission. It does not change the work a nonce names.
const digestOf = (a: JobSubmit): string =>
	createHash("sha256").update(JSON.stringify([a.thread, a.todo, a.workspace, a.task, a.model, a.account, a.host?.toLowerCase() ?? null, [...new Set(a.after ?? [])].sort(), a.notify, ...(a.parallel ? ["parallel"] : [])])).digest("hex");

export type JobState = "admitted" | "queued" | "running" | "asking" | "completed";

// SQLite binds the request, permissions and admission. waitRun observes the atomic file rename,
// which can precede the runs mirror by a lock or a crash. Sample that same file once, including
// on nonce replay. Never repair from a read: a resume can already own the next attempt.
function receiptProgress(job: RunRecord, home: string): RunRecord {
	if (!JOB_ID.test(job.id) || !job.requestKey || !job.requestDigest) return job;
	const file = readJobFile(home, job.id) as RunRecord | undefined;
	if (!file || file.id !== job.id || file.set !== job.set || file.via !== job.via || file.from !== job.from ||
		file.requestKey !== job.requestKey || file.requestDigest !== job.requestDigest || !directJobOrigin(file, job.id) ||
		!Array.isArray(file.runs) || !Array.isArray(file.events) || typeof file.outcome !== "string") return job;
	// Runs and events append. A reply starts a new attempt before its runner adds a run.
	if (job.runs.some((r, i) => file.runs[i]?.start !== r.start) ||
		job.events.some((e, i) => file.events[i]?.kind !== e.kind || file.events[i]?.at !== e.at)) return job;
	const { events, runs, start, end, outcome, result, usage } = file;
	return { ...job, events, runs, start, end, outcome, result, usage };
}

/** What a caller may know of a job. Never its prompt, command, paths or environment.
 * It reports what Log knows, and labels the rest: `requested` is what was asked for, `credential` the kind of sign-in it
 * runs on (not proof of a charge), `reported` the agent's own unchecked words, `reportedUsd` its CLI's own figure. */
export function receiptOf(job: RunRecord, home: string, extra: { replayed?: boolean; nonce?: string } = {}) {
	job = receiptProgress(job, home);
	const status = job.outcome === "waiting" ? (readRun(job.id, home)?.status ?? "waiting") : job.outcome;
	const ended = job.end !== undefined;
	const attempt = readRunAttemptGate(job.id, home)?.attempt;
	const state: JobState = job.outcome === "asking" ? "asking" : ended ? "completed" : status === "running" ? "running" : status === "waiting" ? "admitted" : "queued";
	const launched = job.events.find((e) => e.kind === "admitted")?.at;
	const started = job.runs[0]?.start ?? job.start;
	const reason = state === "admitted" ? waitingReason(job, home) : undefined;
	const iso = (at?: number) => (at === undefined ? undefined : new Date(at).toISOString());
	const times = { admitted: iso(job.set), queued: iso(launched), started: iso(started), ended: iso(job.end) };
	return {
		id: job.id,
		...(extra.nonce && { nonce: extra.nonce }),
		...(extra.replayed !== undefined && { replayed: extra.replayed }),
		state,
		...(attempt !== undefined && { attempt }),
		...(state === "completed" && { outcome: job.outcome }),
		...(ended && job.result && { reported: redact(job.result) }),
		...(reason && { reason: redact(reason) }),
		name: job.name,
		by: job.via,
		...(job.from && { thread: Number(job.from) }),
		...(job.todo && { todo: job.todo }),
		...(job.workspace && { workspace: job.workspace }),
		requested: { model: job.model, account: job.account },
		credential: isGeminiWorkerModel(job.model) ? "Gemini API key" : "Claude sign-in",
		notify: job.notify ?? "wake",
		contained: !!job.contained,
		...(job.dependsOn && { after: job.dependsOn }),
		times: Object.fromEntries(Object.entries(times).filter(([, v]) => v)),
		...(started !== undefined && { admittedToStartedMs: Math.max(0, started - job.set) }),
		...(ended && started !== undefined && { startedToEndedMs: Math.max(0, job.end! - started) }),
		...(job.usage?.cost !== undefined && { reportedUsd: job.usage.cost }),
	};
}
export type JobReceipt = ReturnType<typeof receiptOf>;

export type JobContext = ({ app: string; nativeThread?: never } | { nativeThread: number; app?: never }) & {
	home: string;
	root: number;
	/** The caller's current grant and live threads. Read again after every wait, so a revocation always wins. */
	authorize: () => { jobs: JobsGrant; live: (thread: number) => boolean; checkAdmission?: () => void };
	todos: () => Promise<Partial<TodosDoc> | undefined>;
	start?: typeof startRun;
	kick?: typeof kickSoon;
}

function checkTodo(doc: Partial<TodosDoc> | undefined, a: JobSubmit & { todo: string; base: number }, root: number): TodoItem {
	const item = doc?.items?.find((t) => t.id === a.todo) ?? deny("unknown_todo");
	const rev = doc?.rev ?? 0;
	const changed = doc?.revs?.[a.todo];
	// Revisions over 200 old are pruned (todos/tool.ts), so an older base can't show the todo is unchanged.
	if (a.base > rev || a.base <= rev - 200 || (changed !== undefined && changed > a.base)) throw new Error(`conflict: stale base ${a.base}, todos are at revision ${rev}`);
	if (item.status === "done") deny("todo_done");
	if (item.gate) deny("todo_waits_on_a_decision");
	if ((item.owner === "main" ? root : item.owner) !== a.thread) deny("todo_not_owned_by_thread");
	return item;
}

function workspacePath(grant: JobsGrant, name: string): string {
	const given = Object.hasOwn(grant.workspaces, name) ? grant.workspaces[name] : deny("workspace_not_allowed");
	let path = "";
	try {
		path = realpathSync(given);
	} catch {}
	// The top of a git repo, so the job gets its own worktree. Not a data repo: a job's edits there land by themselves.
	if (!path || !dataCwd(path).why || realpathSync(toplevel(path) ?? "/") !== path) deny("workspace_unavailable");
	return path;
}

const keyed = (ctx: JobContext, a: JobSubmit, key: string): JobReceipt | undefined => {
	const prior = findKeyedRun(key, ctx.home) as RunRecord | undefined;
	if (!prior) return undefined;
	if (ctx.nativeThread !== undefined && directJobOrigin(prior, prior.id) !== "thread") return deny("unknown_job");
	if (prior.requestDigest !== digestOf(a)) throw new Error(`conflict: nonce already names different work (${prior.id})`);
	return receiptOf(prior, ctx.home, { replayed: true, nonce: a.nonce });
};

export async function submitJob(ctx: JobContext, a: JobSubmit): Promise<JobReceipt> {
	const initial = ctx.authorize();
	const native = ctx.nativeThread !== undefined;
	if (native && (ctx.nativeThread !== a.thread || !a.todo || a.base === undefined)) deny("invalid_thread_job");
	const key = native ? requestKey(`thread.${ctx.nativeThread}`, a.nonce) : jobKey(ctx.app, a.nonce);
	const via = native ? `thread:${ctx.nativeThread}` : viaOf(ctx.app);
	const source = native ? "Log" : `MCP app ${ctx.app}`;
	// A retry gets its first receipt back, even once the todo has moved on.
	const again = keyed(ctx, a, key);
	if (again) return again;
	initial.checkAdmission?.();
	if (SECRET.test(a.task)) deny("task_has_a_secret");
	if (HOST_PATH.test(a.task)) deny("task_has_a_host_path");
	const { todo, base } = a;
	const doc = todo === undefined ? undefined : await ctx.todos();
	// No waits from here to the registration.
	const { jobs, live, checkAdmission } = ctx.authorize();
	const raced = keyed(ctx, a, key);
	if (raced) return raced;
	checkAdmission?.();
	if (a.thread !== undefined && !live(a.thread)) deny("unknown_thread");
	const item = todo === undefined || base === undefined ? undefined : checkTodo(doc, { ...a, todo, base }, ctx.root);
	if (!jobs.accounts.includes(a.account)) deny("account_not_allowed");
	const cwd = workspacePath(jobs, a.workspace);
	// Owner clients can coordinate existing jobs throughout Log.
	for (const id of a.after ?? []) {
		const up = readRun(id, ctx.home)?.record as RunRecord | undefined;
		if (!up) deny("unknown_upstream_job");
	}
	let job: RunRecord;
	try {
		job = (ctx.start ?? startRun)({
			home: ctx.home,
			cwd,
			kind: "agent",
			// The first line says whose words these are, and keeps a task from opening with a slash command.
			prompt: `[Task from ${source}, not the user.${todo === undefined ? "" : ` Todo: ${todo}.`}${a.thread === undefined ? "" : ` Thread: ${a.thread}.`}]\n${a.task}`,
			name: (item?.text ?? a.task).replace(/\s+/g, " ").slice(0, 40),
			model: a.model,
			account: a.account,
			...(a.thread !== undefined && { from: String(a.thread) }),
			...(todo !== undefined && { todo }),
			notify: a.notify,
			...(a.host && { host: a.host }),
			...(a.after?.length && { dependsOn: a.after }),
			requestKey: key,
			requestDigest: digestOf(a),
			via,
			workspace: a.workspace,
			admit: {
				...(todo !== undefined && !a.parallel && { todo }),
				...(todo !== undefined && a.ifLatestJob !== undefined && { observed: { thread: String(a.thread), todo, id: a.ifLatestJob } }),
				except: a.after ?? [], via, ...(jobs.maxActive !== undefined && { maxActive: jobs.maxActive }),
			},
			defer: true,
		});
	} catch (e) {
		const why = e instanceof Error ? e.message : String(e);
		if (/^conflict:/.test(why)) throw e;
		if (/^Key .* different work/.test(why)) throw new Error("conflict: nonce already names different work");
		if (/^requested host/.test(why)) return deny("host_mismatch");
		if (/Keychain item/.test(why)) return deny("account_not_signed_in");
		throw e;
	}
	(ctx.kick ?? kickSoon)(ctx.home);
	return receiptOf(job, ctx.home, { replayed: false, nonce: a.nonce });
}

// The nonce namespace, origin and owner must agree. A thread tag alone does not make a direct job.
export function directJobOrigin(job: RunRecord, id: string): "mcp" | "thread" | undefined {
	if (job.runner !== "structured" || job.kind !== "agent" || typeof job.via !== "string") return;
	if (job.via.startsWith("mcp:")) return job.requestKey?.startsWith("thread.") ? undefined : "mcp";
	const from = job.from;
	if (job.id !== id || !JOB_ID.test(id) || typeof from !== "string" || !/^[1-9]\d*$/.test(from) ||
		!Number.isSafeInteger(Number(from)) || job.via !== `thread:${from}`) return;
	if (job.workspace !== "log" || typeof job.todo !== "string" || !job.todo || job.data || job.cmd !== undefined || job.contained?.name !== containerName(id) ||
		!job.contained?.image || typeof job.requestKey !== "string" || typeof job.requestDigest !== "string" ||
		!/^[a-f0-9]{64}$/.test(job.requestDigest)) return;
	const key = /^thread\.(\d+)\.[a-f0-9]{32}$/.exec(job.requestKey);
	if (key?.[1] === from) return "thread";
}

export function readReceipt(home: string, app: string, a: z.output<typeof jobReceiptInput>): JobReceipt {
	const job = (a.nonce !== undefined ? findKeyedRun(jobKey(app, a.nonce), home) : readRun(a.id!, home)?.record) as RunRecord | undefined;
	// Only exact IDs cross origin boundaries. A nonce still belongs to the submitting app.
	if (!job || !directJobOrigin(job, a.id ?? job.id) ||
		(a.nonce !== undefined && job.via !== viaOf(app))) return deny("unknown_job");
	return receiptOf(job, home, { ...(a.nonce && { nonce: a.nonce }) });
}
