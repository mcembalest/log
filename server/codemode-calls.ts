// Enriched codemode call telemetry for Log's inline wiring diagrams (web/src/components/Codemode.tsx).
// Reads nested pi.tool tasks (full untruncated args + live start/end), persistent out-of-context byte counts
// (codemode_bytes), and real relational-algebra SQL plans (codemode_sql_plans from tools.sql, with AST fallback for
// bash sqlite3/duckdb queries).
import { DatabaseSync } from "node:sqlite";
import { parseSqlToPlan, sqlTool, type SqlPlan } from "../harness/sql.ts";
export { sqlTool };

export type EffectClass = "read" | "write" | "model";

const READ_TOOLS = new Set(["read", "grep", "find", "ls", "history", "sql"]);
const MODEL_TOOLS = new Set(["classify", "generateImages", "models.classify", "models.generateImages"]);

const classifyEffect = (name: string, args: string): EffectClass => {
	const low = name.toLowerCase();
	if (MODEL_TOOLS.has(name) || low.includes("classify") || low.includes("generateimage")) return "model";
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
			"PRAGMA busy_timeout = 3000; CREATE TABLE IF NOT EXISTS codemode_bytes (call_id TEXT PRIMARY KEY, out_bytes INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS codemode_sql_plans (call_id TEXT PRIMARY KEY, plan_json TEXT NOT NULL)",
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
			const sizesByCall = new Map<string, number>();
			const plansByCall = new Map<string, SqlPlan>();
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
				calls = rawCalls.map((c) => {
					const t = times.get(`c${c.id}`);
					const fullArgs = t?.args ?? (typeof c.args === "string" ? c.args : JSON.stringify(c.args ?? {}));
					const outBytes = (t?.fullCallId ? sizesByCall.get(t.fullCallId) : undefined) ?? (t ? sizesByTask.get(t.taskId) : undefined) ?? 0;
					const sqlPlan = attachPlan(c.name, fullArgs, t?.fullCallId);
					return {
						...c,
						args: fullArgs.length > 1500 ? fullArgs.slice(0, 1500) : fullArgs,
						...(t?.start != null && { start: t.start }),
						...(t?.end != null && { end: t.end }),
						outputBytes: outBytes,
						effect: classifyEffect(c.name, fullArgs),
						...(sqlPlan && { sqlPlan }),
					};
				});
			} else if (times.size > 0) {
				calls = [...times.entries()]
					.sort((a, b) => a[1].taskId - b[1].taskId)
					.map(([key, t], idx) => {
						const numId = Number(key.replace(/^c/, "")) || idx + 1;
						const args = t.args ?? "{}";
						const outBytes = (t.fullCallId ? sizesByCall.get(t.fullCallId) : undefined) ?? sizesByTask.get(t.taskId) ?? 0;
						const name = t.name ?? "tool";
						const sqlPlan = attachPlan(name, args, t.fullCallId);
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
						};
					});
			}

			const inBytes = result ? byteLen((result.content ?? []).map((c: any) => (c.type === "text" ? c.text ?? "" : "")).join("")) : 0;
			const outBytes = (calls ?? []).reduce((s, c) => s + (c.outputBytes ?? 0), 0);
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
