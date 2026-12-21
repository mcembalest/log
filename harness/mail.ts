// Messages between threads as mail (docs/threads.md): a tell joins the receiver's current work when it is busy, and
// otherwise waits in its mailbox (log_state "mail", key = conversation id) until it next wakes for another reason (the user,
// a job note, its daily round, an urgent tell). Waking a thread to read a message it could read later was 58% of
// log-thread spend (11-27..12-05). The sender marks a tell `now` when it can't wait (the user is waiting on the answer).
// When a thread wakes, the first request of its run delivers the mailbox as one third-person message steered into
// that run, so the mail lands in the transcript (log.sqlite) where it was read.
import { appendFileSync } from "node:fs";
import { GenerationTask, hook } from "@earendil-works/pi-durable";
import { del, entries, get, set } from "../server/state.ts";

const STORE = "mail";

export const mailbox = (cid, home) => get(STORE, String(cid), [], home);
export const post = (cid, letter, home) => set(STORE, String(cid), [...mailbox(cid, home), letter], home);
const take = (cid, home) => {
	const box = mailbox(cid, home);
	if (box.length) del(STORE, String(cid), home);
	return box;
};

// Conservative Bayes-safe triage of a mailbox past maxAge (6 h) and under fyiAge (24 h): if gemini-decision-2 is
// confident the messages are pure FYI/status updates that don't need an immediate frontier wake, defer until the
// thread's next natural wake (or fyiAge 24 h). Uncertain or actionable mail always delivers on schedule.
const triageMailbox = async (cid: string, box: any[], ageMs: number, classify: (ctx: any, timeoutMs?: number) => Promise<any>, home?: string) => {
	const res = await classify(
		{
			state: {
				receiver_thread: Number(cid),
				waiting_hours: +(ageMs / 3_600_000).toFixed(2),
				letters: box.map((l) => ({ kind: l.data?.kind ?? "untagged", from: l.data?.by ?? l.by, text: String(l.text ?? "").slice(0, 1200) })),
			},
			questions: {
				urgency: {
					type: "choice",
					instructions: "Should the receiving thread be woken right now for these queued inter-thread letters?",
					criteria: {
						act_now: "Contains an ask, question, bug, blocker, or action the thread should handle now.",
						wait_for_wake: "Moderately useful report or coordination that can wait unless stale.",
						pure_fyi: "Pure status note, acknowledgement, or passive FYI that does not warrant waking an idle thread.",
					},
				},
				needs_wake: {
					type: "bool",
					instructions: "Does this mailbox require waking an idle LLM thread right now rather than waiting for its next natural wake?",
					criteria: {
						true: "Contains an actionable request, error, or time-sensitive update.",
						false: "Safe to defer until the thread wakes naturally or its daily round.",
					},
				},
			},
		},
		2000,
	);
	if (!res?.answers) return { defer: false };
	const u = res.answers.urgency;
	const w = res.answers.needs_wake;
	const defer = u?.choice === "pure_fyi" && (u?.confidence ?? 0) >= 0.75 && (w?.probability ?? 1) < 0.35;
	try {
		if (home) {
			appendFileSync(
				`${home}/mail-triage.jsonl`,
				JSON.stringify({
					at: Date.now(),
					cid: Number(cid),
					count: box.length,
					ageH: +(ageMs / 3_600_000).toFixed(2),
					action: defer ? "defer" : "deliver",
					urgency: u?.choice,
					conf: u?.confidence !== undefined ? +u.confidence.toFixed(3) : undefined,
					pWake: w?.probability !== undefined ? +w.probability.toFixed(3) : undefined,
					cost: res.usage?.cost?.total ? +res.usage.cost.total.toFixed(6) : 0,
				}) + "\n",
			);
		}
	} catch {}
	return { defer };
};

// A mailbox no wake reaches would hold its letters forever (seen 12-06: AP's thread, which has no daily round, held a
// report for 24 h). So a letter older than maxAge is delivered with a wake of its own: mail bounds latency, not drops it.
// A box holding only fyi letters (or triaged as pure FYI by gemini-decision-2) waits fyiAge instead: 61% of the Log
// room's mail-woken spend went to turns that ended "·" (Usage mail-empty), and a daily round reads it within the day.
export const sweepMail = async ({ deliver, home, classify = undefined, maxAge = 6 * 3_600_000, fyiAge = 24 * 3_600_000, now = Date.now() }: any) => {
	for (const [cid, box] of entries(STORE, home)) {
		if (!Array.isArray(box) || !box.length) continue;
		const oldest = Math.min(...box.map((l) => l.at ?? now));
		const waitMs = now - oldest;
		const taggedFyi = box.every((l) => l.data?.kind === "fyi");
		const triagedFyi = box.at(-1)?.triagedFyi === box.length;
		const age = taggedFyi || triagedFyi ? fyiAge : maxAge;
		if (waitMs < age) continue;
		if (!taggedFyi && !triagedFyi && waitMs < fyiAge && classify) {
			const { defer } = await triageMailbox(cid, box, waitMs, classify, home);
			if (defer) {
				const latest = mailbox(cid, home);
				if (latest.length === box.length) {
					latest[latest.length - 1] = { ...latest[latest.length - 1], triagedFyi: latest.length };
					set(STORE, cid, latest, home);
				}
				continue;
			}
		}
		const got = take(cid, home);
		if (!got.length) continue;
		// Marked so the view can start this run lean (harness/view.ts ROUTINE): it wakes for mail alone, like a job note.
		Promise.resolve(deliver(cid, `[mail · waited over ${Math.round(age / 3_600_000)} h]\n${letters(got)}`, got)).catch((e) => {
			console.error(`log: old mail for ${cid} not delivered; back in its mailbox:`, e?.message ?? e);
			for (const l of got) post(cid, l, home);
		});
	}
};

// One message holding every letter, oldest first.
export const letters = (box) =>
	box.length === 1
		? box[0].text
		: `${box.length} messages from other threads, read now:\n\n${box.map((l, i) => `${i + 1}. ${l.text}`).join("\n\n")}`;

// deliver(cid, text, box): submits the mail into the thread's running work (a steer). home: log's folder.
export const mailHook = ({ deliver, home }) =>
	hook(GenerationTask, {
		beforeRequest: async (_request, api) => {
			const cid = api.conversationId;
			const box = take(cid, home);
			if (box.length)
				Promise.resolve(deliver(cid, letters(box), box)).catch((e) => {
					console.error(`log: mail for ${cid} not delivered; back in its mailbox:`, e?.message ?? e);
					for (const l of box) post(cid, l, home);
				});
			return undefined;
		},
	});

// Wiring for log.ts: the hook for the harness, and a 10-minute sweep for old mail once the harness is open.
export const mailer = ({ conversation, kind, home, ctx, classify = undefined }: any) => {
	const deliver = async (cid, text, box) =>
		(await conversation(Number(cid)))?.submit({ type: "input", content: text, entry: { kind, data: { text, at: Date.now(), by: "mail", letters: box.map((l) => l.data ?? { by: l.by, at: l.at }) } }, whenBusy: "steer" }, ctx);
	const sweep = () => {
		Promise.resolve(sweepMail({ deliver, home, classify })).catch((e) => console.log("log: mail sweep failed", e?.message ?? e));
	};
	return { hook: mailHook({ home, deliver }), start: () => setInterval(sweep, 600_000).unref() };
};
