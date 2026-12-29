// A harness over ACP (Agent Client Protocol: JSON-RPC 2.0 on stdio) for any agent CLI that speaks it — an
// agent CLI behind a Neon-style preset (see the presets beside this file), Claude Code's or Codex's ACP adapters, a test stub. Each CLI is a small preset
// (createAcpAdapter(preset, opts)); everything here is the protocol and Log's side of it (
// first written for Neon).
//
// The hook: the harness is a pi-ai provider installed in log's Models like the Anthropic one. pi-durable's generation
// task calls it for each model request exactly as it calls Anthropic, so the turn is a durable step: the answer is an
// ordinary pi.assistant entry (text, usage) and the view draws it the same way. pi-ai passes a provider only the
// conversation's session UUID, so the registry's beforeProviderRequest hook (harness.ts) tells it which thread it is
// serving (payload.thread); its afterResponse hook commits the CLI's own tool calls (run_command, read_file, ...) into
// log.sqlite as pi.assistant (toolCall) + pi.tool-result entries, so every action is durable.
//
// One session per active thread: spawn `<bin> <args>` lazily in the thread's own folder <log home>/<dirName>/<thread>/,
// keep it warm between turns (IDLE_MS), and resume across restarts or idle closes with `session/load`. The ACP session
// id is the answer's responseId, so it survives restarts, follows forks, and is gone after a reset or a compaction that
// replaced it (then the next turn starts a fresh `session/new` from the compaction text and kept messages).
//
// System instructions and prompt bounds:
// - On `session/new`, the folded system instructions go where the preset puts them (sessionNewMeta, e.g. a
//   `_meta` field); a CLI without such a slot gets them as a <system> block in the prompt.
// - On a resumed turn, only changed system sections (<thread folder>/system.json holds per-part digests) are sent as
//   `<system-update>`, usually none. Prompts stay within promptMax (opts; DEFAULT_PROMPT_MAX bytes of UTF-8, newest kept).
// - After Log compacts the thread, or once a session's last model call exceeded RESUME_MAX, the next turn starts a new
//   session from the compaction text (compaction.ts: todos, the user's verbatim messages, the history line) and kept
//   messages rather than resuming the oversized one.
//
// Tools:
// - Log's tools (preset.hostTools offered by the thread) are passed per session in `session/new` / `session/load` as
//   `mcpServers` (mcp-shim.ts against POST /api/mcp on log). A tools/call ends the current model response with a
//   toolCall, so pi-durable runs it as an ordinary ToolTask (same hooks, shell and logging as Opus).
// - The CLI's own tools run inside it. ACP streams each call's rawInput and rawOutput on `session/update`: each becomes
//   a live `log.harness.tool` span on the turn's trace (exact start and end, so the timeline shows tool time as tool
//   time, not model time) and paired entries in log.sqlite. Each call's start and end go to a spool in the thread's
//   folder (own.jsonl) as they happen, drained by the thread's next answer on any model, those cut off as interrupted.
//
// Cancellation and restarts: Stop/Steer (AbortSignal) sends `session/cancel` (the process is killed only if cancel
// hangs). A server restart mid-turn leaves turn.json in the thread's folder; the reopened run ends cleanly with a
// visible error without resending the turn, and the next message resumes the session via `session/load`. A cut turn's
// answer is left out of the context, so its message comes back with the next one: it is sent marked as stopped
// (CUT_MARKS, cut.json), never as a live request.
//
// Usage: `session/prompt`'s result.usage is the turn's (inputTokens excludes cachedReadTokens; outputTokens includes
// thoughtTokens), priced by preset.priceUsage. `usage_update.used`, the last model call's context occupancy, is stored
// as totalTokens so pi-durable's compaction check measures the real context size.
import { spawn } from "node:child_process";
import { conf } from "../server/config.ts";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createProvider } from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { ZERO } from "./harness.ts";
import { threadShellEnv } from "./prompt.ts";
import { extractToolOutput, CUT_MARKS, DEFAULT_PROMPT_MAX, RESUME_MAX, buildPrompt, bytes, contentText, resumePoint, strictSchema, systemDigests, systemOf, systemUpdate } from "./acp-prompt.ts";
export { extractToolOutput, CUT_MARKS, DEFAULT_PROMPT_MAX, RESUME_MAX, buildPrompt, renderMessage, resumePoint, strictSchema, systemDigests, systemOf, systemUpdate } from "./acp-prompt.ts";

// Log's MCP server as the CLI sees it (tool names mcp_<PLUGIN>_..., allow rules mcp(<PLUGIN>_<SERVER>/<tool>)).
export const PLUGIN = "log";
export const SERVER = "log";
export const allowOf = (tool: string) => `mcp(${PLUGIN}_${SERVER}/${tool})`;
export const ACP_CAPABILITIES = Object.freeze({ loop: "external" as const, ownsSession: true, caching: "implicit" as const, measuresModelCalls: false, nativeTools: true });
const SETTLE_MS = 40; // protocol invariant: MCP calls arriving together end one response together
const WATCH_MS = 30_000;
const CANCEL_KILL_MS = 3_000; // protocol invariant: if session/cancel doesn't settle a prompt promptly, recycle the process
const TERMINAL = new Set(["completed", "failed", "cancelled", "error"]);

const isObj = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const num = (...xs: unknown[]): number => (xs.find((x): x is number => Number.isFinite(x)) ?? 0);

// ---- Usage normalization ----

// ACP session/prompt result.usage (see the header). `cost(tokens)`, when given, prices it; else it costs $0.
export const usageOfAcp = (u: any, contextUsed = 0, cost?: (tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }) => any) => {
	if (!isObj(u)) return contextUsed > 0 ? { ...ZERO(), totalTokens: contextUsed } : undefined;
	const input = num(u.inputTokens, u.input_tokens, u.input);
	const cacheRead = num(u.cachedReadTokens, u.cache_read_tokens, u.cacheRead);
	const cacheWrite = num(u.cachedWriteTokens, u.cache_write_tokens, u.cacheWrite);
	const output = num(u.outputTokens, u.output_tokens, u.output);
	const reasoning = num(u.thoughtTokens, u.thinking_tokens, u.reasoning);
	const totalTokens = contextUsed > 0 ? contextUsed : num(u.totalTokens, u.total_tokens) || input + output + cacheRead + cacheWrite;
	return { ...ZERO(), input, output, cacheRead, cacheWrite, ...(reasoning ? { reasoning } : {}), totalTokens, cost: cost?.({ input, output, cacheRead, cacheWrite }) ?? ZERO().cost };
};

// Legacy stream-json usage parser (kept for recorded streams and tools reading old formats).
export const usageOf = (u: any) => {
	if (!isObj(u)) return undefined;
	const separate = Number.isFinite(u.cache_read_tokens) || Number.isFinite(u.cachedReadTokens);
	const cacheRead = num(u.cache_read_tokens, u.cachedReadTokens, u.cached_input_tokens, u.cache_read_input_tokens, u.cachedContentTokenCount, u.cached, u.cacheRead);
	const inputAll = num(u.input_tokens, u.inputTokens, u.prompt_tokens, u.promptTokenCount, u.input);
	const output = num(u.output_tokens, u.outputTokens, u.completion_tokens, u.candidatesTokenCount, u.output);
	const reasoning = num(u.thinking_tokens, u.thoughts_tokens, u.thoughtsTokenCount, u.thoughtTokens, u.reasoning_tokens, u.reasoning);
	const input = separate ? inputAll : Math.max(0, inputAll - cacheRead);
	const thoughtsApart = u.thinking_tokens !== undefined || u.thoughts_tokens !== undefined || u.thoughtsTokenCount !== undefined;
	const out = output + (thoughtsApart ? reasoning : 0);
	return { ...ZERO(), input, output: out, cacheRead, ...(reasoning ? { reasoning } : {}), totalTokens: num(u.total_tokens, u.totalTokens, u.totalTokenCount) || input + out + cacheRead };
};

// ---- Tool identification & output extraction (ACP session/update) ----

// Tools of Log's own MCP server are already recorded by pi-durable's ToolTask when the shim bridges them; everything
// else is the CLI's own (native) tool.
export const isHostMcpTool = (name: unknown, args?: any) => {
	const n = String(name ?? "");
	if (n.startsWith(`mcp_${PLUGIN}_`) || n.startsWith(`mcp_${PLUGIN}_${SERVER}_`)) return true;
	if (n === "call_mcp_tool") {
		const srv = String(args?.ServerName ?? "");
		return srv === PLUGIN || srv === `${PLUGIN}_${SERVER}`;
	}
	return false;
};
export const isLogMcpTool = isHostMcpTool;


// The turn's telemetry parent, made durable: a context extracted from the injected carrier starts spans on the turn's
// exact trace even after the generation phase that passed it has settled (a settled span's own startSpan goes inert).
export const captureTelemetry = (tel: any) => {
	if (!tel) return undefined;
	const carrier = tel.propagation?.inject?.(tel);
	return carrier ? tel.propagation.extract(carrier) : tel;
};

// ---- Persistent ACP client per thread ----

class AcpConn {
	bin: string; name: string; cwd: string; env: NodeJS.ProcessEnv; stderr = ""; toolsKey = ""; runKey = ""; id = 0;
	onPermission?: (params: any) => any; onUpdate?: (turn: Turn, update: any) => void; onExit?: (conn: AcpConn, info: any) => void;
	pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void; method: string }>();
	exited: any; sessionId?: string; config: Record<string, any> = {};
	idleTimer?: ReturnType<typeof setTimeout>; activeTurn?: Turn; promptPromise?: Promise<any>;
	proc: ReturnType<typeof spawn>;

	constructor({ bin, args, cwd, env, onPermission, onUpdate, onExit }: {
		bin: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv;
		onPermission?: (params: any) => any; onUpdate?: (turn: Turn, update: any) => void; onExit?: (conn: AcpConn, info: any) => void;
	}) {
		this.bin = bin;
		this.name = basename(bin);
		this.cwd = cwd;
		this.env = env;
		this.onPermission = onPermission;
		this.onUpdate = onUpdate;
		this.onExit = onExit;
		this.proc = spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
		let rest = "";
		this.proc.stdout!.setEncoding("utf8");
		this.proc.stdout!.on("data", (d: string) => {
			rest += d;
			let nl: number;
			while ((nl = rest.indexOf("\n")) >= 0) {
				const line = rest.slice(0, nl).trim();
				rest = rest.slice(nl + 1);
				if (line) this.handleLine(line);
			}
		});
		this.proc.stderr!.setEncoding("utf8");
		this.proc.stderr!.on("data", (d: string) => (this.stderr = (this.stderr + d).slice(-4000)));
		this.proc.on("error", (e) => {
			this.stderr += `\n${e.message}`;
			this.failAll({ code: -1, signal: null, spawnError: e.message });
		});
		this.proc.on("close", (code, signal) => {
			if (rest.trim()) this.handleLine(rest.trim());
			this.failAll({ code, signal });
		});
	}
	send(msg: unknown) {
		if (this.exited || this.proc.stdin!.destroyed) return false;
		try {
			this.proc.stdin!.write(`${JSON.stringify(msg)}\n`);
			return true;
		} catch {
			return false;
		}
	}
	call(method: string, params?: unknown): Promise<any> {
		if (this.exited) return Promise.reject(new Error(`${this.name} already exited (${this.exited.spawnError ?? this.exited.signal ?? this.exited.code})`));
		const id = ++this.id;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject, method });
			if (!this.send({ jsonrpc: "2.0", id, method, params })) {
				this.pending.delete(id);
				reject(new Error(`could not write to ${this.name}'s stdin`));
			}
		});
	}
	notify(method: string, params?: unknown) {
		this.send({ jsonrpc: "2.0", method, params });
	}
	handleLine(line: string) {
		let m: any;
		try {
			m = JSON.parse(line);
		} catch {
			return;
		}
		if (!isObj(m)) return;
		if (m.id !== undefined && m.method === undefined) {
			const p = this.pending.get(m.id);
			if (!p) return;
			this.pending.delete(m.id);
			if (m.error) p.reject(Object.assign(new Error(m.error.message ?? JSON.stringify(m.error)), { rpcError: m.error }));
			else p.resolve(m.result);
			return;
		}
		if (m.method === "session/request_permission") {
			const opts = Array.isArray(m.params?.options) ? m.params.options : [];
			const pick =
				this.onPermission?.(m.params) ??
				opts.find((o: any) => /allow/i.test(o.kind ?? "") && /once/i.test(o.kind ?? "")) ??
				opts.find((o: any) => /allow/i.test(o.kind ?? "")) ??
				opts[0];
			this.send({
				jsonrpc: "2.0",
				id: m.id,
				result: { outcome: pick ? { outcome: "selected", optionId: pick.optionId } : { outcome: "cancelled" } },
			});
			return;
		}
		if (m.method === "session/update") {
			// History replayed during session/load is ignored: activeTurn is set only while session/prompt runs.
			if (this.activeTurn && (!m.params?.sessionId || m.params.sessionId === this.sessionId)) {
				this.onUpdate?.(this.activeTurn, m.params?.update);
			}
			return;
		}
		if (m.id !== undefined && m.method) {
			this.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `unsupported client method: ${m.method}` } });
		}
	}
	failAll(info: any) {
		if (this.exited) return;
		this.exited = info;
		clearTimeout(this.idleTimer);
		const why = info.spawnError ? `could not start ${this.name} (${info.spawnError})` : `${this.name} exited (${info.signal ? `signal ${info.signal}` : `exit code ${info.code}`})`;
		const err = Object.assign(new Error(why), { exitInfo: info });
		for (const p of this.pending.values()) p.reject(err);
		this.pending.clear();
		this.onExit?.(this, info);
	}
	kill() {
		clearTimeout(this.idleTimer);
		if (!this.exited) {
			try {
				this.proc.stdin!.end();
			} catch {}
			try {
				this.proc.kill("SIGTERM");
			} catch {}
		}
	}
}

// ---- Turns ----

class Turn {
	thread!: string; dir!: string; nonce!: string; tools!: any[]; run!: any;
	oneshot?: boolean; given?: Record<string, string>; runEntry?: any; asked?: number[]; telemetry?: any;
	modelId?: string; resume?: string; conn?: AcpConn; conversation?: string; remembered?: boolean;
	startedAt = Date.now(); context = 0; // latest usage_update.used
	buffer: any[] = []; // normalized chunks/events for the current response
	calls: any[] = []; // MCP calls from the shim: { id, name, args, resolve }
	waiting = new Map<string, (res: any) => void>(); // toolCall id -> MCP resolve awaiting pi-durable's ToolTask result
	activeOwn = new Map<string, any>(); // ACP toolCallId -> { id, name, args, startedAt, spanRef?, finishSpan? }
	listener?: () => void; done?: any; resultUsage?: any;
	produced = false; texted = false; worked = false; cancelled = false;

	constructor(p: Record<string, any>) {
		Object.assign(this, p);
	}
	push(ev?: any) {
		if (ev) this.buffer.push(ev);
		this.listener?.();
	}
}

// preset: { id, providerId, providerName, label, api, model (pi-ai model definition), alias?, capabilities?,
//   hostTools, dirName, legacyEnv?, authName?, shim?, mcpConfigFile?(home),
//   resolveRun(home, env) -> { bin, args?, modelId, configOptions?, meta? },
//   sessionNewMeta?(systemAppend, run) -> session/new _meta, priceUsage?(rawUsage, contextUsed, run) -> usage,
//   billing?(info, home) -> { kind, label? }, describe?(model, home), canResume?(known, run), saveKnown?(base, run) }
// opts: { home, bin?, mcpUrl?, mcpTokenFile?, node?, shim?, idleMs?, log?, isRunning?(thread), env?, onPermission?, promptMax? }.
// The payload from onPayload carries `thread` and `run` (pi.live's run.first, harness.ts), which a Turn keeps.
export const createAcpAdapter = (
	preset: any,
	{ home, bin, mcpUrl, mcpTokenFile, node, shim, idleMs, log = (s: string) => console.log(s), isRunning, env = process.env, onPermission, promptMax = DEFAULT_PROMPT_MAX }: Record<string, any> = {},
) => {
	const { id: harnessId, providerId, label = preset.id, api } = preset;
	const capabilities = { ...ACP_CAPABILITIES, ...preset.capabilities };
	const hostTools: string[] = preset.hostTools ?? [];
	const self: string = providerId;
	const model = { ...preset.model, api, provider: providerId };
	const turns = new Map<string, Turn>();
	const sessions = new Map<string, AcpConn>(); // thread -> warm AcpConn
	const threadTools = new Map<string, any[]>(); // thread -> latest tool definitions for tools/list
	const baseDir = join(home, preset.dirName ?? String(harnessId).replace(/[^\w.-]/g, "_"));
	const threadDir = (thread: string | number) => join(baseDir, String(thread).replace(/[^\w.-]/g, "_"));
	const marker = (thread: string | number) => join(threadDir(thread), "turn.json");
	const givenFile = (thread: string | number) => join(threadDir(thread), "system.json");
	const spoolFile = (thread: string | number) => join(threadDir(thread), "own.jsonl");
	// cut.json: { [timestamp]: "stopped" | "restart" } of user messages whose turn was cut (R2), newest CUT_KEEP kept.
	const cutFile = (thread: string | number) => join(threadDir(thread), "cut.json");
	const CUT_KEEP = 200;
	const readCut = (thread: string | number): Record<string, string> => {
		try {
			const c = JSON.parse(readFileSync(cutFile(thread), "utf8"));
			return isObj(c) ? c : {};
		} catch {
			return {};
		}
	};
	const markCut = (thread: string | number, asked: number[] | undefined, why: string) => {
		if (!asked?.length) return;
		try {
			const c = readCut(thread);
			for (const ts of asked) c[ts] ??= why;
			const kept = Object.entries(c).sort(([a], [b]) => Number(a) - Number(b)).slice(-CUT_KEEP);
			writeFileSync(cutFile(thread), JSON.stringify(Object.fromEntries(kept)));
		} catch {}
	};
	const known = (thread: string | number, conversation: string) => {
		try {
			const g = JSON.parse(readFileSync(givenFile(thread), "utf8"));
			return g.conversation === conversation ? g : undefined;
		} catch {
			return undefined;
		}
	};
	const givenTo = (thread: string | number, conversation: string): Record<string, string> | undefined => {
		const g = known(thread, conversation);
		return g?.parts && typeof g.parts === "object" ? g.parts : undefined;
	};
	const clearMarker = (thread: string | number) => {
		try {
			rmSync(marker(thread), { force: true });
		} catch {}
	};
	const resolveRun = () => {
		const r = preset.resolveRun(home, env);
		return { args: ["acp"], configOptions: {}, meta: {}, ...r, bin: bin ?? r.bin };
	};
	const runKey = (run: any) => JSON.stringify([run.bin, run.args]);
	const priceUsage = (raw: any, contextUsed: number, run: any) => (preset.priceUsage ? preset.priceUsage(raw, contextUsed, run) : usageOfAcp(raw, contextUsed));

	// The MCP server entry for session/new and session/load. Both env sets when the preset keeps legacy names.
	const mcpEnv = (thread: string | number, base: Record<string, any>) => {
		const e: Record<string, any> = { LOG_MCP_HARNESS: harnessId, LOG_MCP_HOME: baseDir, ...base, LOG_MCP_THREAD: String(thread), LOG_MCP_TURN: "" };
		if (preset.legacyEnv) {
			for (const k of ["URL", "TOKEN_FILE", "HOME", "THREAD", "TURN"]) if (e[`LOG_MCP_${k}`] !== undefined) e[`LOG_AGY_${k}`] ??= e[`LOG_MCP_${k}`];
		}
		return e;
	};
	const mcpServersFor = (thread: string | number, tools: string[]) => {
		if (!tools.length) return [];
		let command = node ?? process.execPath;
		let args = [shim ?? preset.shim ?? join(import.meta.dirname, "mcp-shim.ts")];
		let base: Record<string, any> = {};
		if (mcpUrl && mcpTokenFile) base = { LOG_MCP_URL: mcpUrl, LOG_MCP_TOKEN_FILE: mcpTokenFile };
		else if (preset.mcpConfigFile) {
			try {
				const cfg = JSON.parse(readFileSync(preset.mcpConfigFile(home), "utf8"))?.mcpServers?.[SERVER];
				if (cfg?.command) command = cfg.command;
				if (Array.isArray(cfg?.args)) args = cfg.args;
				if (isObj(cfg?.env)) base = { ...cfg.env };
			} catch {}
		}
		const e = mcpEnv(thread, base);
		return [{ name: PLUGIN, command, args, env: Object.entries(e).map(([k, v]) => ({ name: k, value: String(v) })) }];
	};

	// ---- Native tool spans ----

	const openSpan = (turn: Turn, rec: any) => {
		if (!turn.telemetry || rec.spanRef) return;
		void turn.telemetry
			.startSpan(
				{ name: "log.harness.tool", attributes: { "harness.id": harnessId, "tool.name": rec.name, "tool.call_id": rec.id, "tool.source": "native" } },
				(span: any) => {
					rec.spanRef = span;
					return new Promise((r) => (rec.finishSpan = r));
				},
			)
			.catch(() => {});
	};
	const closeSpan = (rec: any, isError: boolean) => {
		if (!rec.spanRef || rec.spanClosed) return;
		rec.spanClosed = true;
		rec.spanRef.setAttributes({ outcome: isError ? "error" : "done", ...(rec.name ? { "tool.name": rec.name } : {}) });
		if (isError) rec.spanRef.setStatus({ status: "error", error: { name: "tool_error", message: `${rec.name || "tool"} failed` } });
		rec.finishSpan?.();
	};
	const newOwn = (turn: Turn, name: string, args: any) => {
		const rec: any = { id: `${self}_${randomBytes(6).toString("hex")}`, name, args, startedAt: Date.now() };
		openSpan(turn, rec);
		spool(turn, { k: "start", id: rec.id, name, args, startedAt: rec.startedAt });
		return rec;
	};

	// The native-tool spool: { k: "start", id, name, args, startedAt } when a call starts, { k: "end", id, name, args,
	// output, isError, startedAt, endedAt, durationMs } when it ends. Durable at once; afterResponse drains it.
	const spool = (turn: Turn, rec: any) => {
		if (turn.oneshot) return;
		try {
			appendFileSync(spoolFile(turn.thread), `${JSON.stringify(rec)}\n`);
		} catch (e: unknown) {
			log(`log: ${label} (thread ${turn.thread}): native tool not spooled (${e instanceof Error ? e.message : e})`);
		}
	};
	const spoolEnd = (turn: Turn, rec: any, output: string, isError: boolean, endedAt = Date.now()) =>
		spool(turn, { k: "end", id: rec.id, name: rec.name, args: rec.args, output, isError, startedAt: rec.startedAt, endedAt, durationMs: Math.max(0, endedAt - rec.startedAt) });

	// A response ending in an error or abort: the calls still running are recorded as interrupted.
	const stashOwnTools = (turn: Turn, { flushIncomplete = false } = {}) => {
		if (!flushIncomplete || !turn.activeOwn.size) return;
		const now = Date.now();
		for (const rec of turn.activeOwn.values()) {
			closeSpan(rec, true);
			spoolEnd(turn, rec, "(interrupted before completion)", true, now);
		}
		turn.activeOwn.clear();
	};

	// The finished calls in the spool, in the order they ended. A started call with no end is still running when its
	// thread's live turn has it; otherwise its turn was cut (a restart) and it is recorded as interrupted.
	const drainOwnTools = (thread: string | number) => {
		const file = spoolFile(thread);
		let text: string;
		try {
			text = readFileSync(file, "utf8");
		} catch {
			return [];
		}
		const recs: any[] = text.split("\n").flatMap((l) => {
			try {
				return l.trim() ? [JSON.parse(l)] : [];
			} catch {
				return [];
			}
		});
		const ended = new Set(recs.filter((r) => r.k === "end").map((r) => r.id));
		const running = new Set([...(turns.get(String(thread))?.activeOwn.values() ?? [])].map((r) => r.id));
		const out = recs.filter((r) => r.k === "end").map(({ k, ...t }) => t);
		const keep: any[] = [];
		const now = Date.now();
		for (const r of recs) {
			if (r.k !== "start" || ended.has(r.id)) continue;
			if (running.has(r.id)) keep.push(r);
			else out.push({ id: r.id, name: r.name, args: r.args, output: "(interrupted before completion: its turn was cut off)", isError: true, startedAt: r.startedAt, endedAt: now, durationMs: Math.max(0, now - r.startedAt) });
		}
		try {
			if (keep.length) writeFileSync(file, keep.map((r) => `${JSON.stringify(r)}\n`).join(""));
			else rmSync(file, { force: true });
		} catch {}
		return out;
	};

	const dropSession = (thread: string, conn?: AcpConn) => {
		if (!conn) return;
		clearTimeout(conn.idleTimer);
		if (sessions.get(thread) === conn) sessions.delete(thread);
		conn.kill();
	};

	const armIdle = (thread: string, conn?: AcpConn) => {
		clearTimeout(conn?.idleTimer);
		const waitMs = idleMs ?? conf("threads.acpIdleMin", home) * 60_000;
		if (waitMs <= 0 || !conn || conn.exited) return;
		conn.idleTimer = setTimeout(() => {
			if (conn.activeTurn || sessions.get(thread) !== conn) return;
			const sid = conn.sessionId;
			sessions.delete(thread);
			if (sid) conn.call("session/close", { sessionId: sid }).catch(() => {}).finally(() => conn.kill());
			else conn.kill();
		}, waitMs);
		conn.idleTimer.unref?.();
	};

	const end = (turn: Turn, why: string, { killConn = false } = {}) => {
		if (turns.get(turn.thread) === turn) turns.delete(turn.thread);
		if (!turn.oneshot) clearMarker(turn.thread);
		for (const rec of turn.activeOwn.values()) closeSpan(rec, true);
		for (const c of turn.calls) c.resolve({ isError: true, content: [{ type: "text", text: `${label}'s turn ended (${why})` }] });
		for (const r of turn.waiting.values()) r({ isError: true, content: [{ type: "text", text: `${label}'s turn ended (${why})` }] });
		turn.calls = [];
		turn.waiting.clear();
		const conn = turn.conn;
		if (conn) {
			if (conn.activeTurn === turn) conn.activeTurn = undefined;
			if (turn.oneshot) {
				const sid = conn.sessionId;
				if (sid && !conn.exited) conn.call("session/close", { sessionId: sid }).catch(() => {}).finally(() => conn.kill());
				else conn.kill();
			} else if (killConn || conn.exited) {
				dropSession(turn.thread, conn);
			} else {
				armIdle(turn.thread, conn);
			}
		}
	};

	// Stop/steer of a turn: session/cancel, and the process is recycled only if that prompt is still unsettled after
	// CANCEL_KILL_MS. By then the next turn (a steer starts one at once) may have its own prompt pending on this warm
	// conn, and that one must not be killed.
	const cancelTurn = (turn: Turn, why: string) => {
		turn.cancelled = true;
		if (!turn.oneshot) markCut(turn.thread, turn.asked, "stopped");
		const conn = turn.conn;
		if (conn && !conn.exited && conn.sessionId) {
			conn.notify("session/cancel", { sessionId: conn.sessionId });
			const cancelled = conn.promptPromise;
			const killer = setTimeout(() => {
				if (cancelled && conn.promptPromise === cancelled) dropSession(turn.thread, conn);
			}, CANCEL_KILL_MS);
			killer.unref?.();
		}
		end(turn, why);
	};

	const handleUpdate = (turn: Turn, u: any) => {
		if (!isObj(u)) return;
		const kind = u.sessionUpdate;
		if (kind === "agent_message_chunk") {
			const text = typeof u.content?.text === "string" ? u.content.text : "";
			if (text) turn.push({ kind: "text", text });
		} else if (kind === "agent_thought_chunk") {
			const text = typeof u.content?.text === "string" ? u.content.text : "";
			if (text) turn.push({ kind: "thinking", text });
		} else if (kind === "usage_update") {
			if (Number.isFinite(u.used) && u.used > 0) turn.context = u.used;
		} else if (kind === "tool_call") {
			const name = String(u.name ?? "");
			const args = isObj(u.rawInput) ? u.rawInput : isObj(u.args) ? u.args : {};
			turn.worked = true;
			if (!isHostMcpTool(name, args) && u.toolCallId && !turn.activeOwn.has(u.toolCallId)) turn.activeOwn.set(u.toolCallId, newOwn(turn, name, args));
		} else if (kind === "tool_call_update") {
			const name = String(u.name ?? "");
			const args = isObj(u.rawInput) ? u.rawInput : isObj(u.args) ? u.args : {};
			if (isHostMcpTool(name, args)) return;
			const status = String(u.status ?? "");
			let rec = u.toolCallId ? turn.activeOwn.get(u.toolCallId) : undefined;
			if (!rec && u.toolCallId && name) {
				rec = newOwn(turn, name, args);
				turn.activeOwn.set(u.toolCallId, rec);
			}
			if (rec && Object.keys(args).length) rec.args = args;
			if (rec && TERMINAL.has(status)) {
				turn.activeOwn.delete(u.toolCallId);
				const output = extractToolOutput(u);
				const exitCode = isObj(u.rawOutput) && typeof u.rawOutput.exit_code === "number" ? u.rawOutput.exit_code : undefined;
				const isError = status !== "completed" || (exitCode !== undefined && exitCode !== 0) || u.rawOutput?.isError === true;
				closeSpan(rec, isError);
				spoolEnd(turn, rec, output, isError);
			}
		}
	};

	const spawnConn = (thread: string, dir: string, run: any) => {
		const childEnv: NodeJS.ProcessEnv = { ...env, ...threadShellEnv({ conversationId: thread, baseEnv: env }), LOG_MCP_THREAD: String(thread), LOG_MCP_HARNESS: harnessId };
		delete childEnv.LOG_MCP_TURN;
		if (preset.legacyEnv) {
			childEnv.LOG_AGY_THREAD = String(thread);
			delete childEnv.LOG_AGY_TURN;
		}
		return new AcpConn({
			bin: run.bin,
			args: run.args,
			cwd: dir,
			env: childEnv,
			onPermission,
			onUpdate: handleUpdate,
			onExit: (c, info) => {
				if (sessions.get(thread) === c) sessions.delete(thread);
				const t = c.activeTurn;
				if (t && !t.done) {
					t.done = { ok: false, exitInfo: info, stderr: c.stderr };
					t.push();
				}
			},
		});
	};

	// The preset's session config (e.g. model, then thought_level): each option is set when it differs from the last.
	const ensureConfig = async (conn: AcpConn, options?: Record<string, any>) => {
		for (const [configId, value] of Object.entries(options ?? {})) {
			if (value === undefined || conn.config[configId] === value) continue;
			await conn.call("session/set_config_option", { sessionId: conn.sessionId, configId, value }).catch(() => {});
			conn.config[configId] = value;
		}
	};

	// Start or reuse an ACP session for `turn`, then send `session/prompt`.
	const runPrompt = async (turn: Turn, { prompt, resume, systemAppend, tools }: { prompt: string; resume?: string; systemAppend?: string; tools: string[] }) => {
		const run = turn.run;
		turn.modelId = run.modelId ?? model.id;
		turn.resume = resume;
		const toolsKey = [...tools].sort().join(",");
		const mcpServers = mcpServersFor(turn.thread, tools);
		let conn = !turn.oneshot ? sessions.get(turn.thread) : undefined;
		const canReuse = conn && !conn.exited && resume && conn.sessionId === resume && conn.toolsKey === toolsKey && conn.runKey === runKey(run);
		try {
			if (canReuse && conn) {
				clearTimeout(conn.idleTimer);
				if (conn.promptPromise) {
					const settled = await Promise.race([
						conn.promptPromise.then(() => true, () => true),
						new Promise((r) => setTimeout(() => r(false), CANCEL_KILL_MS)),
					]);
					if (!settled || conn.exited) {
						dropSession(turn.thread, conn);
						conn = undefined;
					}
				}
			}
			if (canReuse && conn && !conn.exited) {
				turn.conn = conn;
				turn.conversation = conn.sessionId;
				await ensureConfig(conn, run.configOptions);
			} else {
				if (conn && !turn.oneshot) dropSession(turn.thread, conn);
				conn = spawnConn(turn.thread, turn.dir, run);
				conn.runKey = runKey(run);
				turn.conn = conn;
				if (!turn.oneshot) sessions.set(turn.thread, conn);
				await conn.call("initialize", {
					protocolVersion: 1,
					clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
					clientInfo: { name: "log", version: "1.0.0" },
				});
				if (resume) {
					await conn.call("session/load", { sessionId: resume, cwd: turn.dir, mcpServers });
					conn.sessionId = resume;
				} else {
					const meta = systemAppend && preset.sessionNewMeta ? preset.sessionNewMeta(systemAppend, run) : undefined;
					const created = await conn.call("session/new", { cwd: turn.dir, mcpServers, ...(meta ? { _meta: meta } : {}) });
					conn.sessionId = created?.sessionId;
					if (!conn.sessionId) throw new Error(`${conn.name} session/new returned no sessionId`);
				}
				conn.toolsKey = toolsKey;
				turn.conversation = conn.sessionId;
				await ensureConfig(conn, run.configOptions);
			}
			if (turn.cancelled) return;
			// activeTurn only after session/load has finished, so replayed history is never emitted.
			conn.activeTurn = turn;
			const p = conn.call("session/prompt", { sessionId: conn.sessionId, prompt: [{ type: "text", text: prompt }] });
			conn.promptPromise = p;
			let res: any;
			try {
				res = await p;
			} finally {
				if (conn.promptPromise === p) conn.promptPromise = undefined;
			}
			if (turn.cancelled) return;
			if (res?.usage) turn.resultUsage = priceUsage(res.usage, turn.context, run);
			else if (turn.context > 0) turn.resultUsage = usageOfAcp(undefined, turn.context);
			const sr = String(res?.stopReason ?? "end_turn");
			if (sr === "cancelled") turn.done = { ok: false, cancelled: true, error: "Request was aborted" };
			else if (sr === "end_turn" || sr === "max_tokens" || sr === "stop") turn.done = { ok: true, stopReason: sr === "max_tokens" ? "length" : "stop" };
			else turn.done = { ok: false, error: `${conn.name} ended with stopReason ${sr}` };
			turn.push();
		} catch (e: any) {
			if (turn.cancelled || turn.done) return;
			turn.done = { ok: false, error: e?.message ?? String(e), exitInfo: e?.exitInfo, stderr: conn?.stderr ?? "" };
			turn.push();
		}
	};

	// Read the turn's updates into one assistant response until an MCP tool call, end_turn, error, or abort.
	const respond = (turn: Turn, out: any, signal?: AbortSignal, retryFresh?: () => void) => {
		const message: any = { role: "assistant", content: [], api, provider: providerId, model: model.id, responseModel: turn.modelId, usage: ZERO(), stopReason: "stop", timestamp: Date.now() };
		if (turn.conversation && !turn.oneshot) message.responseId = turn.conversation;
		let started = false;
		let textIndex = -1;
		let settle: ReturnType<typeof setTimeout> | undefined;
		const start = () => {
			if (!started) out.push({ type: "start", partial: message }), (started = true);
		};
		const remember = () => {
			if (turn.oneshot || !turn.worked || !turn.conversation || !turn.given || turn.remembered) return;
			turn.remembered = true;
			try {
				const startedAt = known(turn.thread, turn.conversation)?.startedAt ?? turn.startedAt;
				const base = { conversation: turn.conversation, startedAt, parts: turn.given };
				writeFileSync(givenFile(turn.thread), JSON.stringify(preset.saveKnown ? preset.saveKnown(base, turn.run) : base));
			} catch {}
		};
		const takeUsage = (final: boolean) => {
			if (final && turn.resultUsage) message.usage = turn.resultUsage;
			else if (turn.context > 0) message.usage = { ...ZERO(), totalTokens: turn.context };
		};
		const finish = (stopReason: string, errorMessage?: string) => {
			turn.listener = undefined;
			signal?.removeEventListener("abort", onAbort);
			clearTimeout(settle);
			stashOwnTools(turn, { flushIncomplete: stopReason === "error" || stopReason === "aborted" });
			start();
			endThink();
			if (textIndex >= 0) out.push({ type: "text_end", contentIndex: textIndex, content: message.content[textIndex].text, partial: message });
			message.stopReason = stopReason;
			message.responseModel = turn.modelId;
			takeUsage(stopReason === "stop" || stopReason === "length");
			remember();
			if (turn.conversation && !turn.oneshot) message.responseId = turn.conversation;
			if (errorMessage) message.errorMessage = errorMessage;
			if (stopReason === "error" || stopReason === "aborted") out.push({ type: "error", reason: stopReason, error: message });
			else out.push({ type: "done", reason: stopReason, message });
			out.end(message);
		};
		const onAbort = () => {
			cancelTurn(turn, "stopped");
			finish("aborted", "Request was aborted");
		};
		const giveCalls = () => {
			start();
			const calls = turn.calls.splice(0);
			endThink();
			if (textIndex >= 0) out.push({ type: "text_end", contentIndex: textIndex, content: message.content[textIndex].text, partial: message }), (textIndex = -1);
			for (const c of calls) {
				const block = { type: "toolCall", id: c.id, name: c.name, arguments: c.args };
				message.content.push(block);
				const i = message.content.length - 1;
				out.push({ type: "toolcall_start", contentIndex: i, partial: message });
				out.push({ type: "toolcall_end", contentIndex: i, toolCall: block, partial: message });
				turn.waiting.set(c.id, c.resolve);
			}
			turn.produced = true;
			turn.worked = true;
			drain();
			if (textIndex >= 0) out.push({ type: "text_end", contentIndex: textIndex, content: message.content[textIndex].text, partial: message }), (textIndex = -1);
			turn.listener = undefined;
			signal?.removeEventListener("abort", onAbort);
			message.responseModel = turn.modelId;
			takeUsage(false);
			remember();
			if (turn.conversation && !turn.oneshot) message.responseId = turn.conversation;
			message.stopReason = "toolUse";
			out.push({ type: "done", reason: "toolUse", message });
			out.end(message);
		};
		// Thinking (agent_thought_chunk) streams into its own block; text or a tool call after it closes the block.
		let thinkIndex = -1;
		const blocks: any[] = message.content;
		const endThink = () => {
			if (thinkIndex < 0) return;
			out.push({ type: "thinking_end", contentIndex: thinkIndex, content: blocks[thinkIndex].thinking, partial: message });
			thinkIndex = -1;
		};
		const think = (text: string) => {
			start();
			if (textIndex >= 0) out.push({ type: "text_end", contentIndex: textIndex, content: blocks[textIndex].text, partial: message }), (textIndex = -1);
			if (thinkIndex < 0) {
				blocks.push({ type: "thinking", thinking: "" });
				thinkIndex = blocks.length - 1;
				out.push({ type: "thinking_start", contentIndex: thinkIndex, partial: message });
			}
			blocks[thinkIndex].thinking += text;
			out.push({ type: "thinking_delta", contentIndex: thinkIndex, delta: text, partial: message });
		};
		const say = (text: string) => {
			start();
			endThink();
			turn.produced = true;
			turn.worked = true;
			turn.texted = true;
			if (textIndex < 0) {
				message.content.push({ type: "text", text: "" });
				textIndex = message.content.length - 1;
				out.push({ type: "text_start", contentIndex: textIndex, partial: message });
			}
			message.content[textIndex].text += text;
			out.push({ type: "text_delta", contentIndex: textIndex, delta: text, partial: message });
		};
		const drain = () => {
			while (turn.buffer.length) {
				const ev = turn.buffer.shift();
				if (ev.kind === "text" && ev.text) say(ev.text);
				else if (ev.kind === "thinking" && ev.text) think(ev.text);
			}
		};
		const step = () => {
			drain();
			if (turn.calls.length) {
				clearTimeout(settle);
				settle = setTimeout(giveCalls, SETTLE_MS);
				return;
			}
			if (!turn.done) return;
			const d = turn.done;
			if (d.ok) {
				turn.worked = true;
				end(turn, "done");
				return finish(d.stopReason ?? "stop");
			}
			// A resumed session the CLI no longer has: retry once as a fresh session from the rebuilt context.
			if (turn.resume && !turn.produced && !turn.worked && retryFresh) {
				end(turn, "resume-failed", { killConn: true });
				turn.listener = undefined;
				signal?.removeEventListener("abort", onAbort);
				log(`log: ${label} (thread ${turn.thread}) could not resume ${turn.resume}; starting from a rebuilt context`);
				return retryFresh();
			}
			end(turn, "failed", { killConn: !d.cancelled });
			if (d.cancelled) return finish("aborted", "Request was aborted");
			const exitInfo = d.exitInfo;
			const proc = turn.conn?.name ?? basename(turn.run.bin);
			const why = exitInfo?.spawnError
				? `could not start ${proc} (${exitInfo.spawnError})`
				: exitInfo
					? `${proc} exited before finishing its turn (${exitInfo.signal ? `signal ${exitInfo.signal}` : `exit code ${exitInfo.code}`})`
					: (d.error ?? `${proc} turn failed`);
			const stderr = d.stderr?.trim();
			log(`log: ${label} (thread ${turn.thread}): ${why}${stderr ? `; stderr: ${stderr.split("\n").slice(-3).join(" | ")}` : ""}`);
			finish("error", `${label}: ${why}`);
		};
		if (signal?.aborted) return onAbort();
		signal?.addEventListener("abort", onAbort, { once: true });
		turn.listener = step;
		step();
	};

	const errorOut = (out: any, text: string) => {
		const m: any = { role: "assistant", content: [], api, provider: providerId, model: model.id, usage: ZERO(), stopReason: "error", errorMessage: text, timestamp: Date.now() };
		out.push({ type: "error", reason: "error", error: m });
		out.end(m);
	};

	const stream = (requestModel: any, context: any, options: any = {}) => {
		const out = createAssistantMessageEventStream();
		(async () => {
			const payload = await options.onPayload?.({ provider: providerId, model: requestModel.id }, requestModel);
			const thread = payload && typeof payload === "object" && payload.thread !== undefined ? String(payload.thread) : undefined;
			const runEntry = payload && typeof payload === "object" ? payload.run : undefined;
			const messages: any[] = context.messages;
			const telemetry = captureTelemetry(options.telemetry);
			let live = thread !== undefined ? turns.get(thread) : undefined;
			// A turn left waiting on Log's tools by a run that was stopped (pi never calls the provider again for it) is
			// never continued by a new run: that would fold the new message into the stopped prompt. Stop means stop.
			if (live && runEntry !== undefined && live.runEntry !== undefined && runEntry !== live.runEntry) {
				log(`log: ${label} (thread ${thread}): a new run found the turn of a stopped one; ending it`);
				markCut(thread!, live.asked, "stopped");
				end(live, "stopped", { killConn: true });
				live = undefined;
			}
			if (live) {
				live.runEntry ??= runEntry;
				if (telemetry) live.telemetry = telemetry;
				const lastAssistant = messages.findLastIndex((m) => m.role === "assistant");
				const after = messages.slice(lastAssistant + 1);
				const steer = after.filter((m) => m.role === "user").map((m) => contentText(m.content)).join("\n\n");
				const results = after.filter((m) => m.role === "toolResult" && live!.waiting.has(m.toolCallId));
				results.forEach((r, i) => {
					const answer = live!.waiting.get(r.toolCallId);
					live!.waiting.delete(r.toolCallId);
					const content = (r.content ?? []).map((b: any) => (b.type === "image" ? { type: "image", data: b.data, mimeType: b.mimeType } : { type: "text", text: b.text ?? "" }));
					if (steer && i === results.length - 1) content.push({ type: "text", text: `\n\n[The user, while this ran:]\n${steer}` });
					answer?.({ isError: !!r.isError, content });
				});
				return respond(live, out, options.signal);
			}
			const run = resolveRun();
			const dir = thread !== undefined ? threadDir(thread) : join(baseDir, "oneshot");
			mkdirSync(dir, { recursive: true });
			if (thread !== undefined && existsSync(marker(thread))) {
				let was: Record<string, any> = {};
				try {
					was = JSON.parse(readFileSync(marker(thread), "utf8"));
				} catch {}
				clearMarker(thread);
				markCut(thread, was.asked, "restart");
				const proc = basename(run.bin);
				const how = was.pid && was.pid !== process.pid ? "the server restarted" : `${proc} went away`;
				log(`log: ${label} (thread ${thread}): turn cut off (${how}); ended with an error`);
				return errorOut(out, `${label}: this turn was cut off because ${how} mid-turn (${proc} stopped). Nothing more will come from it; send a message to go on.`);
			}
			const sys = systemOf(messages);
			const offered = new Set(sys.tools.map((t) => t.name));
			const tools = thread === undefined ? [] : hostTools.filter((t) => offered.has(t));
			const toolDefs = sys.tools.filter((t) => tools.includes(t.name));
			if (thread !== undefined) threadTools.set(thread, toolDefs);
			let point = thread === undefined ? undefined : resumePoint(messages, (conversation) => known(thread, conversation)?.startedAt, self);
			// e.g. a conversation begun under another plan lives in another wrapper's home: start a new one.
			if (point && preset.canResume && !preset.canResume(known(thread!, point.conversation), run)) point = undefined;
			const given = systemDigests(sys.parts);
			const metaSystem = !!preset.sessionNewMeta;
			// What this turn asks: the user messages after the last answer. Marked as stopped if the turn is cut (R2).
			const asked = messages.slice(messages.findLastIndex((m) => m.role === "assistant") + 1).filter((m) => m.role === "user" && Number.isFinite(m.timestamp)).map((m) => m.timestamp);
			const cut = thread === undefined ? {} : readCut(thread);
			const freshPrompt = () => buildPrompt({ system: metaSystem ? "" : sys.text, update: metaSystem, messages, resumed: false, self, max: promptMax, cut });
			const newTurn = () => {
				const t = new Turn({ thread: thread ?? "oneshot", oneshot: thread === undefined, dir, nonce: randomBytes(12).toString("hex"), tools: toolDefs, given, run, runEntry, asked, telemetry });
				if (thread !== undefined) {
					turns.set(thread, t);
					writeFileSync(marker(thread), JSON.stringify({ pid: process.pid, at: Date.now(), asked }));
				}
				return t;
			};
			const turn = newTurn();
			const fresh = () => {
				const t2 = newTurn();
				respond(t2, out, options.signal);
				runPrompt(t2, { prompt: freshPrompt(), systemAppend: sys.text, tools });
			};
			if (point) {
				const had = givenTo(thread!, point.conversation);
				const system = had ? systemUpdate(sys.parts, had) : sys.text;
				respond(turn, out, options.signal, fresh);
				runPrompt(turn, { prompt: buildPrompt({ system, update: !!had, messages: point.after, resumed: true, self, max: promptMax, cut }), resume: point.conversation, tools });
			} else {
				respond(turn, out, options.signal);
				runPrompt(turn, { prompt: freshPrompt(), systemAppend: sys.text, tools });
			}
		})().catch((e: any) => errorOut(out, `${label}: ${e?.message ?? e}`));
		return out;
	};

	const provider = createProvider({
		id: providerId,
		name: preset.providerName ?? label,
		auth: { apiKey: { name: preset.authName ?? `${label} sign-in`, resolve: async () => ({ auth: {} }) } },
		models: [model],
		api: { stream, streamSimple: stream },
	});

	// An MCP request from the shim (POST /api/mcp): { harness?, thread, turn?, method, params }.
	const mcp = async ({ thread, turn: nonce, method, params }: Record<string, any> = {}) => {
		const key = String(thread);
		const turn = turns.get(key);
		if (method === "tools/list") {
			const list = turn?.tools ?? threadTools.get(key) ?? [];
			return { tools: list.map((t) => ({ name: t.name, description: t.description, inputSchema: strictSchema(t.parameters ?? { type: "object" }) })) };
		}
		if (method !== "tools/call") return { error: `unknown method ${method}` };
		if (!turn || (nonce && nonce !== turn.nonce)) return { isError: true, content: [{ type: "text", text: `No ${label} turn is running in this thread.` }] };
		const name = String(params?.name ?? "");
		if (!turn.tools.some((t) => t.name === name)) return { isError: true, content: [{ type: "text", text: `Tool ${name} is not available in this thread.` }] };
		return new Promise((resolve) => {
			turn.calls.push({ id: `${self}_${randomBytes(6).toString("hex")}`, name, args: params?.arguments ?? {}, resolve });
			turn.listener?.();
		});
	};

	// A turn left waiting on a tool after its run ended (Stop, a reset): stop it.
	const watch = isRunning
		? setInterval(async () => {
				for (const turn of [...turns.values()]) {
					if (turn.listener || turn.waiting.size === 0) continue;
					const running = await Promise.resolve(isRunning(turn.thread)).catch(() => true);
					if (!running) {
						log(`log: ${label} (thread ${turn.thread}): its run ended while it waited on a tool; stopping it`);
						end(turn, "the run ended", { killConn: true });
					}
				}
			}, WATCH_MS)
		: undefined;
	watch?.unref?.();
	const killAll = () => {
		for (const c of sessions.values()) c.kill();
		for (const t of turns.values()) t.conn?.kill();
	};
	process.on("exit", killAll);
	const close = () => {
		clearInterval(watch);
		process.off("exit", killAll);
		for (const t of [...turns.values()]) end(t, "closed", { killConn: true });
		for (const c of [...sessions.values()]) c.kill();
		sessions.clear();
	};
	return {
		id: harnessId,
		providerId,
		provider,
		model,
		models: [{ alias: preset.alias ?? label, provider: providerId, modelId: model.id }],
		capabilities,
		billing: (info?: any) => preset.billing?.(info, home) ?? { kind: "metered" },
		describe: (m?: any) => preset.describe?.(m, home) ?? `Model: ${label} (${m?.modelId ?? model.id}), run through an ACP agent CLI.`,
		midTurn: (thread: string | number) => turns.has(String(thread)),
		// Stop pressed (its run already aborted): a turn streaming now is ended by its signal; one waiting on Log's tools
		// between responses is not, so it is ended and the CLI cancelled here.
		stop: (thread: string | number) => {
			const t = turns.get(String(thread));
			if (!t || t.listener) return;
			log(`log: ${label} (thread ${t.thread}): stopped while it waited on a tool; cancelling it`);
			cancelTurn(t, "stopped");
		},
		mcp,
		drainOwnTools,
		modelId: model.id, api,
		turns,
		sessions,
		threadDir,
		close,
	};
};
