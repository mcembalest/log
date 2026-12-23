// Enriched codemode call telemetry for Log's inline wiring diagrams (web/src/components/Codemode.tsx).
// Reads nested pi.tool tasks (full untruncated args + live start/end), persistent out-of-context byte counts
// (codemode_bytes), and real relational-algebra SQL plans (codemode_sql_plans from tools.sql, with AST fallback for
// bash sqlite3/duckdb queries).
import { DatabaseSync } from "node:sqlite";
import { parseSqlToPlan, sqlTool, type SqlPlan } from "../harness/sql.ts";
import { liveSys2Streams, type LiveSys2Stream } from "../harness/llm-query.ts";
import { tracepressTool } from "../harness/tracepress.ts";
export { sqlTool, tracepressTool };

export type EffectClass = "read" | "write" | "model";

const READ_TOOLS = new Set(["read", "grep", "find", "ls", "history", "sql"]);
const MODEL_TOOLS = new Set(["classify", "generateImages", "models.classify", "models.generateImages", "llm_query", "models.complete", "tracepress"]);

const classifyEffect = (name: string, args: string): EffectClass => {
	const low = name.toLowerCase();
	if (MODEL_TOOLS.has(name) || low.includes("classify") || low.includes("generateimage") || low === "llm_query" || low === "models.complete") return "model";
	if (READ_TOOLS.has(low)) return "read";
	if (low === "memory" || low === "standing" || low === "keys" || low === "artifact" || low === "todo") {
		if (/"(action|list|read|search)"\s*:\s*("?(list|read|search|true)"?)/i.test(args) || args.trim() === "{}") return "read";
	}
	return "write";
};

export const byteLen = (v: unknown): number => {
	if (v == null) return 0;
	if (typeof v === "string") return Buffer.byteLength(v, "utf8");
	try {
		return Buffer.byteLength(JSON.stringify(v), "utf8");
	} catch {
		return 0;
	}
};

// Calibrated BPE-like token estimator (word/number/code-punct chunks) for text payloads,
// with a 3.6 B/tok fallback when only a stored byte size is available.
export const estimateTokens = (text: string): number => {
	if (!text) return 0;
	const chunks = text.match(/[A-Za-z_][A-Za-z0-9_]*|[0-9]+|[^\sA-Za-z0-9_]+/g);
	if (!chunks) return Math.ceil(text.length / 4);
	let n = 0;
	for (const c of chunks) n += c.length <= 4 ? 1 : Math.ceil(c.length / 3.8);
	return Math.max(1, n);
};

export const bytesToTokens = (bytes: number): number => (bytes > 0 ? Math.max(1, Math.round(bytes / 3.6)) : 0);

// Extract compact System One (models.classify) metadata + calibrated answers from nested call args & document_revisions.
type Sys1CallInfo = {
	model: string;
	hasImages: boolean;
	imageCount: number;
	stateBytes: number;
	statePreview?: string;
	inputTokens?: number;
	costUsd?: number;
	questions: Record<string, { type: "choice" | "score" | "bool"; instructions?: string; labels?: string[] }>;
	answers?: Record<string, any>;
};

const isClassifyName = (name?: string) => !!name && (name === "pi.codemode.models.classify" || name === "models.classify" || name === "classify");

const extractSys1Info = (fullArgs: string, outcomeJson?: any): Sys1CallInfo | undefined => {
	try {
		const a = JSON.parse(fullArgs);
		const ctx = a?.context;
		if (!ctx || typeof ctx !== "object" || !ctx.questions || typeof ctx.questions !== "object") return undefined;
		const model = typeof a?.model?.id === "string" ? a.model.id : typeof a?.model === "string" ? a.model : "classifier";
		const images = Array.isArray(ctx.images) ? ctx.images : [];
		const stateStr = JSON.stringify(ctx.state ?? {});
		let statePreview = "";
		if (ctx.state && typeof ctx.state === "object") {
			const prefKeys = ["subject", "title", "id", "name", "arch", "corpus", "text", "body"];
			for (const k of prefKeys) {
				if (typeof ctx.state[k] === "string" && ctx.state[k].trim()) {
					statePreview = ctx.state[k].trim().replace(/\s+/g, " ").slice(0, 48);
					break;
				}
			}
			if (!statePreview) statePreview = stateStr.slice(0, 48);
		}
		const questions: Sys1CallInfo["questions"] = {};
		for (const [qid, q] of Object.entries<any>(ctx.questions)) {
			if (!q || typeof q !== "object") continue;
			const qt = q.type === "choice" || q.type === "score" || q.type === "bool" ? q.type : "choice";
			const labels =
				qt === "choice" && q.criteria && typeof q.criteria === "object"
					? Object.keys(q.criteria)
					: qt === "score" && Array.isArray(q.criteria)
						? q.criteria.map(String)
						: undefined;
			questions[qid] = {
				type: qt,
				instructions: typeof q.instructions === "string" ? q.instructions : undefined,
				labels,
			};
		}
		const outObj = outcomeJson?.structuredOutput ?? outcomeJson?.result?.structuredOutput ?? outcomeJson;
		const answers = outObj?.answers && typeof outObj.answers === "object" ? outObj.answers : undefined;
		const usage = outObj?.usage ?? outcomeJson?.usage;
		const inputTokens = typeof usage?.input === "number" ? usage.input : typeof usage?.totalTokens === "number" ? usage.totalTokens : undefined;
		const costUsd = typeof usage?.cost?.total === "number" ? usage.cost.total : undefined;
		return {
			model,
			hasImages: images.length > 0,
			imageCount: images.length,
			stateBytes: Buffer.byteLength(stateStr, "utf8"),
			statePreview: statePreview || undefined,
			inputTokens,
			costUsd,
			questions,
			answers,
		};
	} catch {
		return undefined;
	}
};

export type Sys2CallInfo = {
	model: string;
	promptBytes: number;
	promptPreview?: string;
	outputBytes?: number;
	outputPreview?: string;
	thinkingPreview?: string;
	inputTokens?: number;
	outputTokens?: number;
	maxTokens?: number;
	costUsd?: number;
	stopReason?: string;
	reasoning?: string;
	json?: boolean;
	streaming?: boolean;
	liveChars?: number;
	liveThinkingChars?: number;
	liveTail?: string;
	liveThinkingTail?: string;
};

const isSys2Name = (name?: string) => !!name && (name === "llm_query" || name === "models.complete");

const extractSys2Info = (fullArgs: string, outcomeJson?: any, live?: LiveSys2Stream): Sys2CallInfo | undefined => {
	try {
		const a = JSON.parse(fullArgs);
		const prompt = typeof a?.prompt === "string" ? a.prompt : "";
		if (!prompt && !outcomeJson && !live) return undefined;
		const out = outcomeJson?.structuredOutput ?? outcomeJson;
		const model =
			live?.model ??
			(typeof out?.model === "string"
				? out.model
				: typeof a?.model === "string"
					? a.model
					: typeof a?.model?.id === "string"
						? `${a.model.provider ? `${a.model.provider}/` : ""}${a.model.id}`
						: "chat");
		const usage = out?.usage;
		const costUsd = typeof usage?.costUsd === "number" ? usage.costUsd : typeof usage?.cost?.total === "number" ? usage.cost.total : undefined;
		const outText = typeof out?.text === "string" ? out.text : undefined;
		const thinkText = typeof out?.thinking === "string" ? out.thinking : undefined;
		const maxTok = typeof out?.maxTokens === "number" ? out.maxTokens : typeof a?.maxTokens === "number" ? a.maxTokens : undefined;
		return {
			model,
			promptBytes: byteLen(prompt) + (typeof a?.system === "string" ? byteLen(a.system) : 0),
			...(prompt ? { promptPreview: prompt.trim().replace(/\s+/g, " ").slice(0, 140) } : {}),
			...(outText ? { outputBytes: byteLen(outText), outputPreview: outText.trim().slice(0, 480) } : {}),
			...(thinkText ? { thinkingPreview: thinkText.trim().slice(0, 360) } : {}),
			...(typeof usage?.input === "number" ? { inputTokens: usage.input } : {}),
			...(typeof usage?.output === "number" ? { outputTokens: usage.output } : {}),
			...(maxTok !== undefined ? { maxTokens: maxTok } : {}),
			...(costUsd !== undefined ? { costUsd } : {}),
			...(typeof out?.stopReason === "string" ? { stopReason: out.stopReason } : {}),
			...(typeof a?.reasoning === "string" ? { reasoning: a.reasoning } : {}),
			...(a?.json === true ? { json: true } : {}),
			...(live
				? {
						streaming: true,
						liveChars: live.chars,
						liveThinkingChars: live.thinkingChars,
						liveTail: live.tail,
						liveThinkingTail: live.thinkingTail,
					}
				: {}),
		};
	} catch {
		return undefined;
	}
};

// Extract an inline SQL statement from a bash sqlite3/duckdb command for fallback relational-algebra wiring.
const extractBashSql = (args: string): SqlPlan | undefined => {
	try {
		const o = JSON.parse(args);
		const cmd = typeof o?.command === "string" ? o.command : "";
		if (!cmd || !/\b(sqlite3|duckdb)\b/i.test(cmd)) return undefined;
		const engine: "duckdb" | "sqlite" = /\bduckdb\b/i.test(cmd) ? "duckdb" : "sqlite";
		const m = /\b(?:sqlite3|duckdb)[^"'`\n]*(?:"([^"]+)"|'([^']+)')/i.exec(cmd);
		const sql = (m?.[1] || m?.[2] || "").trim();
		if (!sql || !/\bselect\b/i.test(sql)) return undefined;
		return parseSqlToPlan(sql, engine);
	} catch {
		return undefined;
	}
};

export const createCodemodeMeterStore = (dbPath: string) => {
	let wdb: DatabaseSync | undefined;
	const ensure = () => {
		if (wdb) return wdb;
		wdb = new DatabaseSync(dbPath);
		wdb.exec(
			"PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS codemode_bytes (call_id TEXT PRIMARY KEY, out_bytes INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS codemode_sql_plans (call_id TEXT PRIMARY KEY, plan_json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS codemode_sys1_results (call_id TEXT PRIMARY KEY, result_json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS codemode_sys2_results (call_id TEXT PRIMARY KEY, result_json TEXT NOT NULL)",
		);
		return wdb;
	};
	return (nestedCallId: string, outBytes: number) => {
		try {
			if (!nestedCallId || outBytes <= 0) return;
			ensure().prepare("INSERT OR REPLACE INTO codemode_bytes (call_id, out_bytes) VALUES (?, ?)").run(nestedCallId, outBytes);
		} catch {}
	};
};

export const createSys1ResultStore = (dbPath: string) => {
	let wdb: DatabaseSync | undefined;
	const ensure = () => {
		if (wdb) return wdb;
		wdb = new DatabaseSync(dbPath);
		wdb.exec(
			"PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS codemode_sys1_results (call_id TEXT PRIMARY KEY, result_json TEXT NOT NULL)",
		);
		return wdb;
	};
	return (nestedCallId: string, result: unknown) => {
		try {
			if (!nestedCallId || !result) return;
			ensure()
				.prepare("INSERT OR REPLACE INTO codemode_sys1_results (call_id, result_json) VALUES (?, ?)")
				.run(nestedCallId, JSON.stringify(result));
		} catch {}
	};
};

export const createSys2ResultStore = (dbPath: string) => {
	let wdb: DatabaseSync | undefined;
	const ensure = () => {
		if (wdb) return wdb;
		wdb = new DatabaseSync(dbPath);
		wdb.exec(
			"PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS codemode_sys2_results (call_id TEXT PRIMARY KEY, result_json TEXT NOT NULL)",
		);
		return wdb;
	};
	return (nestedCallId: string, result: unknown) => {
		try {
			if (!nestedCallId || !result) return;
			const r = result as Record<string, any>;
			const compact = {
				model: r.model,
				stopReason: r.stopReason,
				usage: r.usage,
				text: typeof r.text === "string" ? r.text.slice(0, 1200) : undefined,
			};
			ensure()
				.prepare("INSERT OR REPLACE INTO codemode_sys2_results (call_id, result_json) VALUES (?, ?)")
				.run(nestedCallId, JSON.stringify(compact));
		} catch {}
	};
};

export const createSqlPlanStore = (dbPath: string) => {
	let wdb: DatabaseSync | undefined;
	const ensure = () => {
		if (wdb) return wdb;
		wdb = new DatabaseSync(dbPath);
		wdb.exec("PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS codemode_sql_plans (call_id TEXT PRIMARY KEY, plan_json TEXT NOT NULL)");
		return wdb;
	};
	return (nestedCallId: string, plan: SqlPlan) => {
		try {
			if (!nestedCallId || !plan) return;
			ensure()
				.prepare("INSERT OR REPLACE INTO codemode_sql_plans (call_id, plan_json) VALUES (?, ?)")
				.run(nestedCallId, JSON.stringify(plan));
		} catch {}
	};
};

export const createCodemodeInspector = (dbPath: string) => {
	let db: DatabaseSync | undefined;
	const open = () => (db ??= new DatabaseSync(dbPath, { readOnly: true }));

	return (callId: string, result: any, resultTaskId?: number, callEntryId?: number) => {
		try {
			const d = open();
			let parentId = Number.isInteger(resultTaskId) ? resultTaskId! : undefined;
			if (parentId === undefined) {
				const minId = Number.isInteger(callEntryId) ? Math.max(0, callEntryId! - 5) : 0;
				const row = d
					.prepare(
						"SELECT id FROM tasks WHERE id >= ? AND kind = 'pi.tool' AND json_extract(record, '$.input.callId') = ? ORDER BY id DESC LIMIT 1",
					)
					.get(minId, callId) as { id?: number } | undefined;
				if (row?.id) parentId = row.id;
			}

			const times = new Map<
				string,
				{ taskId: number; fullCallId?: string; name?: string; args?: string; start?: number; end?: number; status?: string }
			>();
			const sizesByTask = new Map<number, number>();
			const docsByTask = new Map<number, any>();
			const sizesByCall = new Map<string, number>();
			const plansByCall = new Map<string, SqlPlan>();
			const sys1ByCall = new Map<string, any>();
			const sys2ByCall = new Map<string, any>();
			let scriptStart: number | undefined;
			let scriptEnd: number | undefined;

			try {
				const bRows = d
					.prepare("SELECT call_id, out_bytes FROM codemode_bytes WHERE call_id LIKE ?")
					.all(`${callId}/%`) as { call_id: string; out_bytes: number }[];
				for (const br of bRows) sizesByCall.set(br.call_id, br.out_bytes);
			} catch {}

			try {
				const pRows = d
					.prepare("SELECT call_id, plan_json FROM codemode_sql_plans WHERE call_id LIKE ?")
					.all(`${callId}/%`) as { call_id: string; plan_json: string }[];
				for (const pr of pRows) {
					try {
						plansByCall.set(pr.call_id, JSON.parse(pr.plan_json));
					} catch {}
				}
			} catch {}

			try {
				const sRows = d
					.prepare("SELECT call_id, result_json FROM codemode_sys1_results WHERE call_id LIKE ?")
					.all(`${callId}/%`) as { call_id: string; result_json: string }[];
				for (const sr of sRows) {
					try {
						sys1ByCall.set(sr.call_id, JSON.parse(sr.result_json));
					} catch {}
				}
			} catch {}

			try {
				const s2Rows = d
					.prepare("SELECT call_id, result_json FROM codemode_sys2_results WHERE call_id LIKE ?")
					.all(`${callId}/%`) as { call_id: string; result_json: string }[];
				for (const sr of s2Rows) {
					try {
						sys2ByCall.set(sr.call_id, JSON.parse(sr.result_json));
					} catch {}
				}
			} catch {}

			if (parentId !== undefined) {
				const pRow = d
					.prepare("SELECT json_extract(record, '$.startedAt') AS s, json_extract(record, '$.endedAt') AS e FROM tasks WHERE id = ?")
					.get(parentId) as { s?: number; e?: number } | undefined;
				if (pRow?.s != null) scriptStart = pRow.s;
				if (pRow?.e != null) scriptEnd = pRow.e;

				const rows = d
					.prepare(
						`SELECT id AS taskId,
						        json_extract(record, '$.input.key') AS key,
						        json_extract(record, '$.input.call.id') AS fullCallId,
						        json_extract(record, '$.input.call.name') AS name,
						        json_extract(record, '$.input.call.arguments') AS args,
						        json_extract(record, '$.startedAt') AS start,
						        json_extract(record, '$.endedAt') AS end,
						        json_extract(record, '$.state.status') AS st,
						        json_extract(record, '$.state.outcome.status') AS outSt
						 FROM tasks
						 WHERE id > ? AND json_extract(record, '$.input.kind') = 'nested' AND json_extract(record, '$.input.parent') = ?
						 ORDER BY id ASC`,
					)
					.all(parentId, parentId) as any[];
				for (const r of rows) {
					const status =
						r.st === "terminal"
							? r.outSt === "completed"
								? "ok"
								: r.outSt === "cancelled"
									? "cancelled"
									: "error"
							: r.st === "sleeping" || r.st === "waiting"
								? "parked"
								: "running";
					times.set(String(r.key), {
						taskId: r.taskId,
						fullCallId: r.fullCallId ?? `${callId}/${r.key}`,
						name: r.name,
						args: typeof r.args === "string" ? r.args : r.args ? JSON.stringify(r.args) : "{}",
						start: r.start ?? undefined,
						end: r.end ?? undefined,
						status,
					});
				}

				const docRows = d
					.prepare(
						`SELECT r.content AS content, length(r.content) AS len
						 FROM documents doc
						 JOIN document_revisions r ON r.document_id = doc.id
						 WHERE doc.owner_id = ? AND doc.kind = 'pi.tool.nested-call' AND r.seq > 0`,
					)
					.all(parentId) as { content: string; len: number }[];
				for (const dr of docRows) {
					const m = /"taskId":(\d+)/.exec(dr.content);
					if (m) {
						const tid = Number(m[1]);
						sizesByTask.set(tid, Math.max(sizesByTask.get(tid) ?? 0, Math.max(0, dr.len - 48)));
						if (dr.content.includes('"answers"') || dr.content.includes('"structuredOutput"')) {
							try {
								const parsed = JSON.parse(dr.content);
								if (parsed?.outcome || parsed?.structuredOutput || parsed?.answers) {
									docsByTask.set(tid, parsed.outcome ?? parsed);
								}
							} catch {}
						}
					}
				}
			}

			const attachPlan = (name: string, fullArgs: string, fullCallId?: string): SqlPlan | undefined => {
				if (fullCallId && plansByCall.has(fullCallId)) return plansByCall.get(fullCallId);
				if (name === "sql") {
					try {
						const q = JSON.parse(fullArgs)?.query;
						if (typeof q === "string") return parseSqlToPlan(q, "duckdb");
					} catch {}
				}
				if (name === "bash") return extractBashSql(fullArgs);
				return undefined;
			};

			const rawCalls: any[] | undefined = Array.isArray(result?.details?.calls) ? result.details.calls : undefined;
			let calls: any[] | undefined;

			if (rawCalls) {
				const seenKeys = new Set<string>();
				calls = rawCalls.map((c) => {
					const key = `c${c.id}`;
					seenKeys.add(key);
					const t = times.get(key);
					const fullArgs = t?.args ?? (typeof c.args === "string" ? c.args : JSON.stringify(c.args ?? {}));
					const outBytes = (t?.fullCallId ? sizesByCall.get(t.fullCallId) : undefined) ?? (t ? sizesByTask.get(t.taskId) : undefined) ?? 0;
					const sqlPlan = attachPlan(c.name, fullArgs, t?.fullCallId);
					const sys1Out = (t?.fullCallId ? sys1ByCall.get(t.fullCallId) : undefined) ?? (t ? docsByTask.get(t.taskId) : undefined);
					const sys1 = isClassifyName(t?.name ?? c.name) ? extractSys1Info(fullArgs, sys1Out) : undefined;
					const sys2Out = (t?.fullCallId ? sys2ByCall.get(t.fullCallId) : undefined) ?? (t ? docsByTask.get(t.taskId) : undefined);
					const sys2Live = t?.fullCallId ? liveSys2Streams.get(t.fullCallId) : t ? liveSys2Streams.get(`task:${t.taskId}`) : undefined;
					const sys2 = isSys2Name(t?.name ?? c.name) ? extractSys2Info(fullArgs, sys2Out, sys2Live) : undefined;
					return {
						...c,
						args: fullArgs.length > 1500 ? fullArgs.slice(0, 1500) : fullArgs,
						...(t?.start != null && { start: t.start }),
						...(t?.end != null && { end: t.end }),
						outputBytes: outBytes,
						effect: classifyEffect(c.name, fullArgs),
						...(sqlPlan && { sqlPlan }),
						...(sys1 && { sys1 }),
						...(sys2 && { sys2 }),
					};
				});
				// Include nested tasks started via CodemodeGlobal (e.g. models.complete -> executeTool("llm_query"))
				let nextId = calls.reduce((m, c) => Math.max(m, Number(c.id) || 0), 0);
				for (const [key, t] of [...times.entries()].sort((a, b) => a[1].taskId - b[1].taskId)) {
					if (seenKeys.has(key)) continue;
					const name = t.name ?? "tool";
					const args = t.args ?? "{}";
					const outBytes = (t.fullCallId ? sizesByCall.get(t.fullCallId) : undefined) ?? sizesByTask.get(t.taskId) ?? 0;
					const sqlPlan = attachPlan(name, args, t.fullCallId);
					const sys1Out = (t.fullCallId ? sys1ByCall.get(t.fullCallId) : undefined) ?? docsByTask.get(t.taskId);
					const sys1 = isClassifyName(name) ? extractSys1Info(args, sys1Out) : undefined;
					const sys2Out = (t.fullCallId ? sys2ByCall.get(t.fullCallId) : undefined) ?? docsByTask.get(t.taskId);
					const sys2Live = t.fullCallId ? liveSys2Streams.get(t.fullCallId) : liveSys2Streams.get(`task:${t.taskId}`);
					const sys2 = isSys2Name(name) ? extractSys2Info(args, sys2Out, sys2Live) : undefined;
					calls.push({
						id: ++nextId,
						name,
						args: args.length > 1500 ? args.slice(0, 1500) : args,
						status: t.status ?? "ok",
						...(t.start != null && { start: t.start }),
						...(t.end != null && { end: t.end }),
						...(t.start != null && t.end != null && { durationMs: t.end - t.start }),
						outputBytes: outBytes,
						effect: classifyEffect(name, args),
						...(sqlPlan && { sqlPlan }),
						...(sys1 && { sys1 }),
						...(sys2 && { sys2 }),
					});
				}
			} else if (times.size > 0) {
				calls = [...times.entries()]
					.sort((a, b) => a[1].taskId - b[1].taskId)
					.map(([key, t], idx) => {
						const numId = Number(key.replace(/^c/, "")) || idx + 1;
						const args = t.args ?? "{}";
						const outBytes = (t.fullCallId ? sizesByCall.get(t.fullCallId) : undefined) ?? sizesByTask.get(t.taskId) ?? 0;
						const name = t.name ?? "tool";
						const sqlPlan = attachPlan(name, args, t.fullCallId);
						const sys1Out = (t.fullCallId ? sys1ByCall.get(t.fullCallId) : undefined) ?? docsByTask.get(t.taskId);
						const sys1 = isClassifyName(name) ? extractSys1Info(args, sys1Out) : undefined;
						const sys2Out = (t.fullCallId ? sys2ByCall.get(t.fullCallId) : undefined) ?? docsByTask.get(t.taskId);
						const sys2Live = t.fullCallId ? liveSys2Streams.get(t.fullCallId) : liveSys2Streams.get(`task:${t.taskId}`);
						const sys2 = isSys2Name(name) ? extractSys2Info(args, sys2Out, sys2Live) : undefined;
						return {
							id: numId,
							name,
							args: args.length > 1500 ? args.slice(0, 1500) : args,
							status: t.status ?? "running",
							...(t.start != null && { start: t.start }),
							...(t.end != null && { end: t.end }),
							...(t.start != null && t.end != null && { durationMs: t.end - t.start }),
							outputBytes: outBytes,
							effect: classifyEffect(name, args),
							...(sqlPlan && { sqlPlan }),
							...(sys1 && { sys1 }),
							...(sys2 && { sys2 }),
						};
					});
			}

			const inText = result ? (result.content ?? []).map((c: any) => (c.type === "text" ? c.text ?? "" : "")).join("") : "";
			const inBytes = byteLen(inText);
			const outBytes = (calls ?? []).reduce((s, c) => s + (c.outputBytes ?? 0), 0);
			const inTokens = inText ? estimateTokens(inText) : 0;
			const outTokens = (calls ?? []).reduce((s, c) => {
				const exact = (c.sys2?.outputTokens ?? 0) + (c.sys2?.inputTokens ?? 0) + (c.sys1?.inputTokens ?? 0);
				return s + Math.max(exact, bytesToTokens(c.outputBytes ?? 0));
			}, 0);
			const savedTokens = Math.max(0, outTokens - inTokens);
			const tokenRatio = inTokens > 0 && outTokens > 0 ? Math.round((outTokens / inTokens) * 10) / 10 : undefined;
			const starts = (calls ?? []).map((c) => c.start).filter((x): x is number => x != null);
			const ends = (calls ?? []).map((c) => c.end).filter((x): x is number => x != null);
			const t0 = scriptStart ?? (starts.length ? Math.min(...starts) : undefined);
			const t1 = scriptEnd ?? (ends.length ? Math.max(...ends) : undefined);
			const wallMs = result?.durationMs ?? (t0 != null && t1 != null ? Math.max(0, t1 - t0) : undefined);

			const summary = calls
				? {
						outBytes,
						inBytes,
						ratio: inBytes > 0 && outBytes > 0 ? Math.round((outBytes / inBytes) * 10) / 10 : undefined,
						outTokens,
						inTokens,
						savedTokens,
						tokenRatio,
						wallMs,
						t0,
						t1,
						reads: calls.filter((c) => c.effect === "read").length,
						writes: calls.filter((c) => c.effect === "write").length,
						models: calls.filter((c) => c.effect === "model").length,
						errors: calls.filter((c) => c.status === "error").length,
						live: !result,
					}
				: undefined;

			return { ...(calls && { calls }), ...(summary && { summary }) };
		} catch {
			return {};
		}
	};
};
