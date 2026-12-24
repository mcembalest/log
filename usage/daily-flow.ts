import { execFile } from "node:child_process";
import { join } from "node:path";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { ConversationId, Harness, SubmissionDraft } from "@earendil-works/pi-durable";
import { localDay, MAIN, ORGANS } from "../server/organs.ts";
import { thirdInput } from "../artifacts/docs.ts";
import { get as getState } from "../server/state.ts";

// The daily flow reading (usage/flow.ts): from 06:00, once a day, a child stores the last 30 days
// (log_state "flow"), redraws ~/.log/media/log-flow-30d.png and prints the triggers that tripped; each is posted to the Usage
// thread as a third-person note. Nothing tripped, nothing posted. Plain code: it wakes the thread only on a trip.
const USAGE_THREAD = (ORGANS.usage ?? MAIN) as ConversationId;
let flowRunning = false;

export const startFlow = ({ dir, home, harness, ctx }: { dir: string; home: string; harness: Pick<Harness, "conversation">; ctx: ChordContext }): void => {
	const runFlow = (): void => {
		const day = localDay();
		if (flowRunning || new Date().getHours() < 6 || getState("flow", day, undefined, home)) return;
		flowRunning = true;
		execFile(process.execPath, [join(dir, "usage/flow.ts"), "--daily"], { timeout: 300_000, env: { ...process.env, LOG_HOME: home } }, async (e, out, err) => {
			flowRunning = false;
			if (e) return void console.log("log: flow reading failed", err.trim() || e.message);
			try {
				const last = out.trim().split("\n").at(-1) ?? "";
				const { notes } = JSON.parse(last) as { notes?: string[] };
				if (!notes?.length) return;
				const conv = await harness.conversation(USAGE_THREAD, ctx);
				if (!conv) throw new Error(`no thread ${USAGE_THREAD}`);
				for (const text of notes) await conv.submit({ ...(thirdInput(text, "Usage (flow)") as SubmissionDraft), whenBusy: "followUp" }, ctx);
			} catch (x: unknown) {
				console.log("log: flow notes failed", x instanceof Error ? x.message : String(x));
			}
		});
	};
	runFlow();
	setInterval(runFlow, 600_000).unref();
};
