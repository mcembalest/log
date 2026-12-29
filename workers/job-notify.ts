// How a settled job reaches its owner. The sender picks it per job (RunRecord.notify), never a classifier:
//   "wake"    (default, the old behaviour): the owner thread (or Workers, or main) gets an EVENT and runs a turn.
//   "passive" a routine DONE/VERIFIED leaves only the durable record (jobs/<id>.json) and a blackboard receipt.
//   "waiter"  a parked await_signal({kind:"job"}) is the notice; wake the thread only if no waiter took it.
// Whatever the intent, anything that wants judgment (asking, FAILED, stopped, replaced...) wakes: a passive job
// can't lose an ASK. A matching waiter is signalled by every path, once (its row is dropped on delivery).
import { publish, query } from "../server/blackboard.ts";

export type JobNotify = "wake" | "passive" | "waiter";
export const JOB_NOTIFY: readonly JobNotify[] = ["wake", "passive", "waiter"];
export const parseNotify = (v: unknown): JobNotify | undefined => {
	if (v === undefined || v === null || v === "") return undefined;
	if (JOB_NOTIFY.includes(v as JobNotify)) return v as JobNotify;
	throw new Error(`notify must be one of ${JOB_NOTIFY.join(", ")} (got ${String(v)})`);
};

const ROUTINE_OUTCOMES = new Set(["DONE", "VERIFIED"]);

export type JobNoticeJob = { id: string; name: string; outcome: string; result?: string; end?: number; from?: string; todo?: string; notify?: JobNotify };

// "wake" or "receipt". `quiet` is the legacy night-routine rule, kept as the default's only passive case.
export const planJobNotice = (job: JobNoticeJob, o: { waiters: number; quiet: boolean }): "wake" | "receipt" => {
	if (!ROUTINE_OUTCOMES.has(job.outcome)) return "wake";
	if (job.notify === "passive") return "receipt";
	if (job.notify === "waiter") return o.waiters > 0 ? "receipt" : "wake";
	return !job.from && o.quiet ? "receipt" : "wake";
};

// One blackboard row per settle (job id + end), already plugged: readable state, no thread woken. Idempotent.
export const recordJobReceipt = (job: JobNoticeJob, line: string, home?: string) => {
	const key = `${job.id}:${job.end ?? 0}`;
	const had = query({ topic: "job", key, limit: 1 }, home)[0];
	if (had) return { row: had, created: false };
	const from = Number(job.from);
	const row = publish(
		{ topic: "job", key, fromThread: Number.isFinite(from) ? from : 0, toThread: Number.isFinite(from) ? from : null, kind: "report", text: line, refs: [`jobs/${job.id}.json`, ...(job.todo ? [`todo:${job.todo}`] : [])], payload: { outcome: job.outcome, notify: job.notify ?? "wake" } },
		{ home, status: "plugged" },
	);
	return { row, created: true };
};

export type JobNoticeDeps = {
	home?: string;
	quiet: boolean;
	deliverJob: (id: string, p: { cel: string; outcome: string; result: string; at: number }) => Promise<{ delivered: number }>;
	wake: (text: string, requestId: string) => Promise<unknown>;
};

// Signals the matching waiters, then either wakes or leaves a receipt. Safe to run again for the same settle.
export const noticeJob = async (job: JobNoticeJob, deps: JobNoticeDeps): Promise<"wake" | "receipt"> => {
	const line = `[job · ${new Date(job.end ?? Date.now()).toTimeString().slice(0, 5)} · ${job.name}${job.todo ? ` · todo ${job.todo}` : ""}] ${job.outcome}: ${job.result}`;
	const sig = await deps.deliverJob(job.id, { cel: job.name, outcome: job.outcome, result: line, at: Date.now() }).catch(() => ({ delivered: 0 }));
	const plan = planJobNotice(job, { waiters: sig.delivered, quiet: deps.quiet });
	if (plan === "receipt") {
		recordJobReceipt(job, line, deps.home);
		return plan;
	}
	await deps.wake(line, `job:${job.id}:${job.end ?? 0}`);
	return plan;
};
