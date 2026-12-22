// Messages between threads as mail (docs/threads.md): a tell joins the receiver's current work when it is busy, and
// otherwise waits in its mailbox (log_state "mail", key = conversation id) until it next wakes for another reason (the user,
// a job note, its daily round, an urgent tell). Waking a thread to read a message it could read later was 58% of
// log-thread spend (11-27..12-05). The sender marks a tell `now` when it can't wait (the user is waiting on the answer).
// When a thread wakes, the first request of its run delivers the mailbox as one third-person message steered into
// that run, so the mail lands in the transcript (log.sqlite) where it was read.
import { appendFileSync } from "node:fs";
import { GenerationTask, hook } from "@earendil-works/pi-durable";
import { bradleyGate, type GateResult, makeLocalD1Classifier, markRead, publish, updateGate } from "../server/blackboard.ts";
import { del, entries, get, set } from "../server/state.ts";

const STORE = "mail";

export const mailbox = (cid: number | string, home?: string): any[] => get(STORE, String(cid), [], home);
export const post = (cid: number | string, letter: any, home?: string) => {
	let bbId = letter?.bbId;
	if (!bbId) {
		try {
			const row = publish(
				{
					topic: String(letter?.data?.topic ?? "mail"),
					fromThread: Number(letter?.data?.from ?? 0) || 0,
					toThread: Number(cid) || null,
					kind: (["ask", "report", "fyi", "fact"].includes(letter?.data?.kind) ? letter.data.kind : "fyi") as any,
					text: String(letter?.text ?? ""),
					refs: Array.isArray(letter?.data?.refs) ? letter.data.refs : [],
				},
				{ home, status: "open", now: letter?.at ?? Date.now() },
			);
			bbId = row.id;
		} catch {}
	}
	const entry = bbId ? { ...letter, bbId } : letter;
	set(STORE, String(cid), [...mailbox(cid, home), entry], home);
};
const take = (cid: number | string, home?: string): any[] => {
	const box = mailbox(cid, home);
	if (box.length) {
		del(STORE, String(cid), home);
		const ids = box.map((l: any) => l?.bbId).filter((id: unknown): id is number => typeof id === "number");
		if (ids.length) {
			try {
				markRead(ids, home);
			} catch {}
		}
	}
	return box;
};

// Layer 3 Bradley operad plug gate (●) over queued mailbox letters:
//   - explicit `ask` -> wake immediately (100% ask recall)
//   - all `fyi` -> plug into Layer 1 blackboard at $0 (rides next natural wake, never cold-wakes Layer 4)
//   - `report`/untagged -> Tier 3a local $0 d1-2B (if LOG_D1_URL) -> Tier 3b cloud gemini-decision-2 (pWake < 0.50 -> plug ●)
const triageMailbox = async (
	cid: string,
	box: any[],
	ageMs: number,
	classify?: (ctx: any, timeoutMs?: number) => Promise<any>,
	localClassify = makeLocalD1Classifier(),
	home?: string,
): Promise<GateResult> => {
	const hasAsk = box.some((l) => l.data?.kind === "ask");
	if (hasAsk) return { action: "wake", tier: "typed_ask", p: 1, cost: 0, ms: 0 };
	if (box.every((l) => l.data?.kind === "fyi")) return { action: "plug", tier: "typed_fyi", p: 0, cost: 0, ms: 0 };

	const combined = box.map((l) => `[${l.data?.kind ?? "untagged"} from ${l.data?.by ?? l.by ?? "?"}] ${String(l.text ?? "").slice(0, 1200)}`).join("\n\n");
	const cloudClassify = classify
		? async () => {
				const t0 = Date.now();
				const res = await classify(
					{
						state: {
							receiver_thread: Number(cid),
							waiting_hours: +(ageMs / 3_600_000).toFixed(2),
							letters: box.map((l) => ({ kind: l.data?.kind ?? "untagged", from: l.data?.by ?? l.by, text: String(l.text ?? "").slice(0, 1200) })),
						},
						questions: {
							needs_wake: {
								type: "bool",
								instructions:
									"Does this mailbox require waking an idle frontier LLM thread right now (ask, question, bug, blocker, conflict, or decision), or can it stay plugged in the SQLite blackboard until the next natural wake?",
								criteria: {
									true: "Contains an active ask, question, bug, blocker, conflict, or decision needed from the receiver.",
									false: "Routine FYI, completion report, status update, or passive context safe to plug in the blackboard.",
								},
							},
						},
					},
					2000,
				);
				const w = res?.answers?.needs_wake;
				if (w?.probability === undefined) return null;
				return {
					p: Number(w.probability),
					cost: Number(res.usage?.cost?.total ?? 0),
					ms: Date.now() - t0,
				};
			}
		: undefined;

	const gate = await bradleyGate(
		{ kind: "report", topic: "mail", text: combined },
		{ localClassify, cloudClassify, policy: { lo1: 0.25, hi1: 0.80, th2: 0.50, directAsk: true } },
	);
	try {
		if (home) {
			appendFileSync(
				`${home}/mail-triage.jsonl`,
				JSON.stringify({
					at: Date.now(),
					cid: Number(cid),
					count: box.length,
					ageH: +(ageMs / 3_600_000).toFixed(2),
					action: gate.action,
					tier: gate.tier,
					pWake: +gate.p.toFixed(3),
					cost: +gate.cost.toFixed(6),
				}) + "\n",
			);
		}
	} catch {}
	return gate;
};

// Bounded delivery for actionable mail (maxAge = 6 h); Bradley-plugged fyi/reports stay in the Layer 1 blackboard
// and ride the thread's next natural wake (user message, ask, job note, daily round) with zero Layer 4 cold wake.
export const sweepMail = async ({ deliver, home, classify = undefined, localClassify = undefined, maxAge = 6 * 3_600_000, now = Date.now() }: any) => {
	for (const [cid, box] of entries(STORE, home)) {
		if (!Array.isArray(box) || !box.length) continue;
		const oldest = Math.min(...box.map((l) => l.at ?? now));
		const waitMs = now - oldest;
		if (waitMs < maxAge) continue;
		// Already plugged for this exact mailbox snapshot — wait for a new letter or natural wake.
		if (box.at(-1)?.plugged === box.length) continue;

		const gate = await triageMailbox(cid, box, waitMs, classify, localClassify ?? makeLocalD1Classifier(), home);
		const bbIds = box.map((l) => l?.bbId).filter((id): id is number => typeof id === "number");
		if (gate.action === "plug") {
			if (bbIds.length) {
				try {
					updateGate(bbIds, "plugged", gate, home);
				} catch {}
			}
			const latest = mailbox(cid, home);
			if (latest.length === box.length) {
				latest[latest.length - 1] = { ...latest[latest.length - 1], plugged: latest.length };
				set(STORE, cid, latest, home);
			}
			continue;
		}
		if (bbIds.length) {
			try {
				updateGate(bbIds, "woken", gate, home);
			} catch {}
		}
		const got = take(cid, home);
		if (!got.length) continue;
		Promise.resolve(deliver(cid, `[mail · waited over ${Math.round(maxAge / 3_600_000)} h]\n${letters(got)}`, got)).catch((e) => {
			console.error(`log: old mail for ${cid} not delivered; back in its mailbox:`, e?.message ?? e);
			for (const l of got) post(cid, l, home);
		});
	}
};

// One message holding every letter, oldest first.
export const letters = (box: any[]): string =>
	box.length === 1
		? box[0].text
		: `${box.length} messages from other threads, read now:\n\n${box.map((l: any, i: number) => `${i + 1}. ${l.text}`).join("\n\n")}`;

// deliver(cid, text, box): submits the mail into the thread's running work (a steer). home: log's folder.
export const mailHook = ({ deliver, home }: { deliver: (cid: number | string, text: string, box: any[]) => unknown; home?: string }) =>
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
	const deliver = async (cid: number | string, text: string, box: any[]) =>
		(await conversation(Number(cid)))?.submit({ type: "input", content: text, entry: { kind, data: { text, at: Date.now(), by: "mail", letters: box.map((l: any) => l.data ?? { by: l.by, at: l.at }) } }, whenBusy: "steer" }, ctx);
	const sweep = () => {
		Promise.resolve(sweepMail({ deliver, home, classify })).catch((e) => console.log("log: mail sweep failed", e?.message ?? e));
	};
	return { hook: mailHook({ home, deliver }), start: () => setInterval(sweep, 600_000).unref() };
};
