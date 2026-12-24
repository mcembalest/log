// Scheduler helpers: validated checkpoints, atomic staging-to-target publish,
// and queue/wasted-work/recovery metrics across worker runs.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { findValidatedCheckpoints } from "../server/runs.ts";

export const oneLine = (s: unknown, max = 300) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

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

export interface SchedulerMetrics {
	counts: { total: number; done: number; reused: number; waiting: number; queued: number; running: number; stopped: number; replaced: number; failed: number };
	queueMs: { total: number; max: number; avg: number; byId: Record<string, number> };
	wastedMs: { total: number; stopped: number; replaced: number; failed: number; byId: Record<string, number> };
	savedMs: number;
	recovery: { recoveredRuns: number; reapedProcesses: number; staleBlockedPublishes: number; deliveryRetries: number };
}

export const hashFile = (filePath: string): { sha256: string; size: number } | undefined => {
	try {
		const st = statSync(filePath);
		if (!st.isFile() || st.size === 0) return undefined;
		const sha256 = createHash("sha256").update(readFileSync(filePath)).digest("hex");
		return { sha256, size: st.size };
	} catch {
		return undefined;
	}
};

export const hashInputs = (inputs: string[] | undefined, cwd: string): string | null | undefined => {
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

export const publishFile = (from: string, to: string, id: string) => {
	mkdirSync(dirname(to), { recursive: true });
	const tmp = `${to}.tmp-${id}`;
	copyFileSync(from, tmp);
	renameSync(tmp, to);
};

export const discardStaged = (publish: PublishSpec | undefined) => {
	if (!publish) return;
	publish.blocked = true;
	try {
		if (publish.from !== publish.to) rmSync(publish.from, { force: true });
	} catch {}
};

export const findReusableCheckpoint = <T extends { id: string; cwd: string; wall?: number; checkpoint?: CheckpointSpec }>(
	job: T,
	home: string,
): { prior?: T; reason?: string } => {
	if (!job.checkpoint?.path) return {};
	const inputsHash = hashInputs(job.checkpoint.inputs, job.cwd);
	if (inputsHash === null) return { reason: "missing checkpoint input" };
	const candidates = findValidatedCheckpoints(job.checkpoint.path, inputsHash, home) as T[];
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

export const validateCheckpoint = (
	checkpoint: CheckpointSpec,
	cwd: string,
): { ok: true; summary: string } | { ok: false; error: string } => {
	const hashed = hashFile(checkpoint.path);
	const inputsHash = hashInputs(checkpoint.inputs, cwd);
	if (!hashed) return { ok: false, error: `checkpoint missing or empty: ${checkpoint.path}` };
	if (inputsHash === null) return { ok: false, error: "checkpoint input missing at validation" };
	Object.assign(checkpoint, {
		sha256: hashed.sha256,
		size: hashed.size,
		...(inputsHash ? { inputsHash } : {}),
		valid: true,
		validatedAt: Date.now(),
	});
	return { ok: true, summary: `${hashed.size}B sha256:${hashed.sha256.slice(0, 12)}` };
};

export function computeSchedulerMetrics(
	runs: Array<{
		id: string;
		runner?: string;
		outcome: string;
		set: number;
		start?: number;
		end?: number;
		queueMs?: number;
		wall?: number;
		wastedMs?: number;
		reusedFrom?: string;
		savedMs?: number;
		recovered?: boolean;
		deliveryAttempts?: number;
		events?: Array<{ kind: string }>;
	}>,
	now = Date.now(),
): SchedulerMetrics {
	const structured = runs.filter((r) => r.runner === "structured");
	const counts = { total: structured.length, done: 0, reused: 0, waiting: 0, queued: 0, running: 0, stopped: 0, replaced: 0, failed: 0 };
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

	for (const r of structured) {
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
		queueMs: { total: queueTotal, max: queueMax, avg: structured.length ? Math.round(queueTotal / structured.length) : 0, byId: queueById },
		wastedMs: { total: wastedTotal, stopped: wastedStopped, replaced: wastedReplaced, failed: wastedFailed, byId: wastedById },
		savedMs,
		recovery: { recoveredRuns, reapedProcesses, staleBlockedPublishes, deliveryRetries },
	};
}
