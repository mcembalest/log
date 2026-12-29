// How a settled job reaches its owner. The sender picks it per job (RunRecord.notify), never a classifier:
//   "wake"    (default): the owner thread gets an EVENT and runs a turn. Without an owner, Workers or main does.
//   "passive" nobody's model runs, however the job ended. The record (jobs/<id>.json) and a blackboard receipt say so,
//             and the receipt marks an end that needs attention. The sender has to look.
//   "waiter"  a parked await_signal({kind:"job"}) is the notice; wake the owner only if it had none parked.
//   "fail"    a routine end (DONE, VERIFIED) leaves only the blackboard receipt. Any other end (FAILED, ASKING,
//             STOPPED, ...) wakes the owner like "wake": only what needs attention costs a turn.
// Every path signals the job's parked waiters. When the owner's own waiter took the news its script resumes, so it gets
// no second turn, whatever the intent. Another thread's waiter doesn't count for an owner.
//
// A retry of the same settle reuses durable waiter delivery evidence, the receipt, or the wake's requestId.
import { publish, query } from "../server/blackboard.ts";

export type JobNotify = "wake" | "passive" | "waiter" | "fail";
export const JOB_NOTIFY = ["wake", "passive", "waiter", "fail"] as const satisfies readonly JobNotify[];
export const parseNotify = (v: unknown): JobNotify | undefined => {
	if (v === undefined || v === null || v === "") return undefined;
	if (JOB_NOTIFY.includes(v as JobNotify)) return v as JobNotify;
	throw new Error(`notify must be one of ${JOB_NOTIFY.join(", ")} (got ${String(v)})`);
};

const ROUTINE_OUTCOMES = new Set(["DONE", "VERIFIED"]);

export type JobNoticeJob = { id: string; name: string; outcome: string; result?: string; end?: number; from?: string; todo?: string; notify?: JobNotify };

// `resumed`: the owner's parked waiter took this settle. `quiet` is the night-routine rule for jobs without an owner.
export const planJobNotice = (job: JobNoticeJob, o: { resumed: boolean; quiet: boolean }): "wake" | "receipt" => {
	if (job.notify === "passive" || o.resumed) return "receipt";
	if (job.notify === "fail") return ROUTINE_OUTCOMES.has(job.outcome) ? "receipt" : "wake";
	return !job.notify && !job.from && o.quiet && ROUTINE_OUTCOMES.has(job.outcome) ? "receipt" : "wake";
};

const receiptKey = (job: JobNoticeJob) => `${job.id}:${job.end ?? 0}`;
const receiptRow = (job: JobNoticeJob, home?: string) => query({ topic: "job", key: receiptKey(job), limit: 1 }, home)[0];

// One blackboard row per settle (job id + end), already plugged: readable state, addressed to nobody. Idempotent.
export const recordJobReceipt = (job: JobNoticeJob, line: string, home?: string) => {
	const had = receiptRow(job, home);
	if (had) return { row: had, created: false };
	const from = Number(job.from);
	const row = publish(
		{
			topic: "job",
			key: receiptKey(job),
			fromThread: Number.isFinite(from) ? from : 0,
			toThread: null,
			kind: "report",
			text: line,
			refs: [`jobs/${job.id}.json`, ...(job.todo ? [`todo:${job.todo}`] : [])],
			payload: { outcome: job.outcome, notify: job.notify ?? "wake", needsAttention: !ROUTINE_OUTCOMES.has(job.outcome) },
		},
		{ home, status: "plugged" },
	);
	return { row, created: true };
};

export type JobNoticeDeps = {
	home?: string;
	quiet: boolean;
	deliverJob: (id: string, p: { cel: string; outcome: string; result: string; at: number }) => Promise<{ results: { conversationId: number; result: string }[] }>;
	/** Starts the owner's turn. False when there is nobody it may wake: the receipt stands in. */
	wake: (text: string, requestId: string) => Promise<unknown>;
	clearJobDeliveries?: (id: string, at: number) => void;
};

// Signals the parked waiters, then either wakes or leaves a receipt. Safe to run again for the same settle.
export const noticeJob = async (job: JobNoticeJob, deps: JobNoticeDeps): Promise<"wake" | "receipt"> => {
	const line = `[job · ${new Date(job.end ?? Date.now()).toTimeString().slice(0, 5)} · ${job.name}${job.todo ? ` · todo ${job.todo}` : ""}] ${job.outcome}: ${job.result}`;
	const at = job.end ?? 0;
	const { results } = await deps.deliverJob(job.id, { cel: job.name, outcome: job.outcome, result: line, at });
	const finish = (outcome: "wake" | "receipt") => { deps.clearJobDeliveries?.(job.id, at); return outcome; };
	if (receiptRow(job, deps.home)) return finish("receipt");
	const resumed = results.some((r) => (r.result === "delivered" || r.result === "duplicate") && (!job.from || r.conversationId === Number(job.from)));
	if (planJobNotice(job, { resumed, quiet: deps.quiet }) === "wake" && (await deps.wake(line, `job:${receiptKey(job)}`)) !== false) return finish("wake");
	recordJobReceipt(job, line, deps.home);
	return finish("receipt");
};
