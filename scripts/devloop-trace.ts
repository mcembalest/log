// End-to-end dev-loop timing ledger (zero paid calls, local append-only JSONL under $LOG_HOME).
// Tracks: request -> admit -> first_edit -> preview -> check -> pr_open -> merge -> publish.
//
//   bun scripts/devloop-trace.ts mark <id> <stage> [--ts MS] [--label TEXT] [--meta JSON]
//   bun scripts/devloop-trace.ts report [id]
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { logHome } from "../server/home.ts";

export const DEVLOOP_STAGES = [
	"request",
	"admit",
	"first_edit",
	"preview",
	"check",
	"delivered",
	"pr_open",
	"merge",
	"publish",
] as const;

export type DevloopStage = (typeof DEVLOOP_STAGES)[number];

export interface DevloopEvent {
	id: string;
	stage: DevloopStage;
	ts: number;
	label?: string;
	meta?: Record<string, unknown>;
}

export interface DevloopSummary {
	id: string;
	label?: string;
	timestamps: Partial<Record<DevloopStage, number>>;
	/** From the latest `check`: its change scope (`scripts/change-scope.ts`) and how long the preview and check commands ran. */
	measured?: { scope?: string; previewMs?: number; checkMs?: number };
	deltasMs: {
		requestToAdmit?: number;
		admitToFirstEdit?: number;
		firstEditToPreview?: number;
		previewToCheck?: number;
		previewToDelivered?: number;
		checkToPrOpen?: number;
		admitToPreview?: number;
		admitToDelivered?: number;
		requestToPreview?: number;
		requestToDelivered?: number;
		requestToPrOpen?: number;
		prOpenToMerge?: number;
		mergeToPublish?: number;
		total?: number;
	};
}

export const defaultTraceFile = (home = logHome()): string => join(home, "devloop-traces.jsonl");

export const isDevloopStage = (s: string): s is DevloopStage =>
	(DEVLOOP_STAGES as readonly string[]).includes(s);

export const recordStage = (
	id: string,
	stage: DevloopStage,
	opts?: { ts?: number; label?: string; meta?: Record<string, unknown>; file?: string },
): DevloopEvent => {
	const file = opts?.file ?? defaultTraceFile();
	mkdirSync(dirname(file), { recursive: true });
	const ev: DevloopEvent = {
		id,
		stage,
		ts: opts?.ts ?? Date.now(),
		...(opts?.label ? { label: opts.label } : {}),
		...(opts?.meta ? { meta: opts.meta } : {}),
	};
	appendFileSync(file, JSON.stringify(ev) + "\n", "utf8");
	return ev;
};

export const readEvents = (file = defaultTraceFile()): DevloopEvent[] => {
	if (!existsSync(file)) return [];
	const out: DevloopEvent[] = [];
	for (const line of readFileSync(file, "utf8").split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try {
			const parsed = JSON.parse(trimmed) as Partial<DevloopEvent>;
			if (typeof parsed.id === "string" && typeof parsed.stage === "string" && isDevloopStage(parsed.stage) && typeof parsed.ts === "number") {
				out.push(parsed as DevloopEvent);
			}
		} catch {
			// Skip malformed trailing line.
		}
	}
	return out;
};

const diff = (a?: number, b?: number): number | undefined =>
	a !== undefined && b !== undefined ? Math.max(0, Math.round(b - a)) : undefined;

export const summarizeTrace = (events: DevloopEvent[], id: string): DevloopSummary => {
	const timestamps: Partial<Record<DevloopStage, number>> = {};
	let label: string | undefined;
	const keepEarliest = new Set<DevloopStage>(["request", "admit", "first_edit", "preview", "delivered"]);
	for (const ev of events) {
		if (ev.id !== id) continue;
		if (ev.label && !label) label = ev.label;
		// Keep earliest timestamp for request, admit, first_edit, first preview, and first visible delivery;
		// keep latest for downstream completion/release stages (check, pr_open, merge, publish).
		if (keepEarliest.has(ev.stage)) {
			if (timestamps[ev.stage] === undefined || ev.ts < timestamps[ev.stage]!) timestamps[ev.stage] = ev.ts;
		} else {
			if (timestamps[ev.stage] === undefined || ev.ts > timestamps[ev.stage]!) timestamps[ev.stage] = ev.ts;
		}
	}
	const check = events.findLast((ev) => ev.id === id && ev.stage === "check" && ev.ts === timestamps.check)?.meta;
	const measured = {
		...(typeof check?.scope === "string" ? { scope: check.scope } : {}),
		...(typeof check?.previewMs === "number" ? { previewMs: check.previewMs } : {}),
		...(typeof check?.checkMs === "number" ? { checkMs: check.checkMs } : {}),
	};
	// Never substitute `admit` for `request`: request-anchored metrics stay undefined when `request` is missing.
	const req = timestamps.request;
	const end =
		timestamps.publish ??
		timestamps.merge ??
		timestamps.pr_open ??
		timestamps.delivered ??
		timestamps.check ??
		timestamps.preview;
	return {
		id,
		...(label ? { label } : {}),
		timestamps,
		...(Object.keys(measured).length ? { measured } : {}),
		deltasMs: {
			requestToAdmit: diff(req, timestamps.admit),
			admitToFirstEdit: diff(timestamps.admit, timestamps.first_edit),
			firstEditToPreview: diff(timestamps.first_edit, timestamps.preview),
			previewToCheck: diff(timestamps.preview, timestamps.check),
			previewToDelivered: diff(timestamps.preview, timestamps.delivered),
			checkToPrOpen: diff(timestamps.check, timestamps.pr_open),
			admitToPreview: diff(timestamps.admit, timestamps.preview),
			admitToDelivered: diff(timestamps.admit, timestamps.delivered),
			requestToPreview: diff(req, timestamps.preview),
			requestToDelivered: diff(req, timestamps.delivered),
			requestToPrOpen: diff(req, timestamps.pr_open),
			prOpenToMerge: diff(timestamps.pr_open, timestamps.merge),
			mergeToPublish: diff(timestamps.merge, timestamps.publish),
			total: diff(req, end),
		},
	};
};

export const formatDuration = (ms?: number): string => {
	if (ms === undefined) return "-";
	if (ms < 1000) return `${ms}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	const mins = Math.floor(ms / 60_000);
	const secs = ((ms % 60_000) / 1000).toFixed(0).padStart(2, "0");
	return `${mins}m${secs}s`;
};

export const formatSummaryLine = (s: DevloopSummary): string => {
	const d = s.deltasMs;
	return [
		`${s.id}${s.label ? ` (${s.label})` : ""}:`,
		`admit=${formatDuration(d.requestToAdmit)}`,
		`edit=${formatDuration(d.admitToFirstEdit)}`,
		`preview=${formatDuration(d.requestToPreview)}`,
		`delivered=${formatDuration(d.requestToDelivered)}`,
		`check=${formatDuration(d.previewToCheck)}`,
		`pr=${formatDuration(d.requestToPrOpen)}`,
		`merge=${formatDuration(d.prOpenToMerge)}`,
		`publish=${formatDuration(d.mergeToPublish)}`,
		`total=${formatDuration(d.total)}`,
		...(s.measured?.scope ? [`scope=${s.measured.scope}`] : []),
		...(s.measured?.previewMs !== undefined ? [`preview-run=${formatDuration(s.measured.previewMs)}`] : []),
		...(s.measured?.checkMs !== undefined ? [`check-run=${formatDuration(s.measured.checkMs)}`] : []),
	].join(" ");
};

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const args = process.argv.slice(2);
	const cmd = args[0];
	const getFlag = (name: string): string | undefined => {
		const i = args.indexOf(name);
		return i >= 0 ? args[i + 1] : undefined;
	};
	const file = getFlag("--file") ?? defaultTraceFile();

	if (cmd === "mark") {
		const id = args[1];
		const stage = args[2];
		if (!id || !stage || !isDevloopStage(stage)) {
			console.error(`Usage: bun scripts/devloop-trace.ts mark <id> <${DEVLOOP_STAGES.join("|")}> [--ts MS] [--label TEXT] [--meta JSON]`);
			process.exit(2);
		}
		const tsRaw = getFlag("--ts");
		const ts = tsRaw ? Number(tsRaw) : undefined;
		const label = getFlag("--label");
		const metaRaw = getFlag("--meta");
		const meta = metaRaw ? (JSON.parse(metaRaw) as Record<string, unknown>) : undefined;
		const ev = recordStage(id, stage, { ts, label, meta, file });
		console.log(`devloop-trace: ${ev.id} ${ev.stage} @ ${new Date(ev.ts).toISOString()}`);
		process.exit(0);
	}

	if (cmd === "report") {
		const targetId = args[1] && !args[1].startsWith("--") ? args[1] : undefined;
		const events = readEvents(file);
		const ids = targetId ? [targetId] : [...new Set(events.map((e) => e.id))];
		if (ids.length === 0) {
			console.log("devloop-trace: no traces recorded yet");
			process.exit(0);
		}
		for (const id of ids) {
			console.log(formatSummaryLine(summarizeTrace(events, id)));
		}
		process.exit(0);
	}

	console.error("Usage: bun scripts/devloop-trace.ts <mark|report> ...");
	process.exit(2);
}
