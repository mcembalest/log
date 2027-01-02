// log's telemetry: pi's own spans and metrics (pi-durable phases, pi-ai model calls, harness tool spans), stored by chord's
// SQLite recorder in $REXCEL_HOME/telemetry.sqlite. Attributes are IDs and numbers only, never prompt or answer text.
// What a span means depends on the harness that made it, asked through the seam (harness.ts: capabilitiesOf, billingOf).
// - traceFor(entryIds, at): the trace of one answer, as bars for the view's timeline (GET /api/trace).
// - rollup(now): cost, cache hit rate and time to first chunk, today / 7 / 30 days, per model, and per day.
import { DatabaseSync } from "node:sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { createSqliteTelemetry, type SqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import type { SqliteDatabase } from "@earendil-works/chord/sqlite";
import type { AttributeValue, StoredSpan } from "@earendil-works/pi-telemetry";
import type { HarnessCapabilities } from "../harness/harness.ts";

// What a harness says of itself (harness.ts's registry: capabilitiesOf), and how its calls are billed (billingOf).
type Caps = HarnessCapabilities & { id: string };
type Billing = { kind: string; label?: string };
// What billingOf is asked: the provider (a string, as the registry keys it), the model and the calls' cost.
type BillingQuery = { provider?: string; model?: string; cost: number };
// The seam as this file calls it. A provider comes from span attributes and may be missing.
type Seam = { capabilitiesOf: (providerId: string | undefined) => Caps; billingOf: (x: BillingQuery) => Billing | undefined; logDbPath?: string };
// openTelemetry's options: the registry's own signatures. capabilitiesOf is a method so the registry's (providerId:
// string) fits; it is asked with the span's provider as recorded, which may be missing (the registry then answers its
// pi-ai fallback).
type TelemetryOpts = {
	capabilitiesOf?(providerId: string | undefined): Partial<Caps> | undefined;
	billingOf?: (x: BillingQuery) => Billing | undefined;
	logDbPath?: string;
};
// The span attributes this file reads, with the types telemetry writes them with (pi-ai's request spans, pi-durable's
// phase and submit spans, harness tool spans); every other key as recorded.
type LogSpanAttrs = {
	provider?: string;
	model?: string;
	stop?: string;
	"usage.input"?: number;
	"usage.output"?: number;
	"usage.cache_read"?: number;
	"usage.cache_write"?: number;
	"cost.total"?: number;
	"task.name"?: string;
	"task.id"?: string;
	phase?: string;
	outcome?: string;
	resumed?: boolean;
	"tool.name"?: string;
	"tool.call_id"?: string;
	"conversation.id"?: string | number;
	[key: string]: AttributeValue | undefined;
};
// The typed view of a span's attributes (the one place a span's attributes are read).
const attrsOf = (s: StoredSpan) => (s.attributes ?? {}) as LogSpanAttrs;

const DAY = 86_400_000;
// Spans and metrics older than this go. The recorder deletes them in its flush transaction, so pruning needs no timer.
export const RETENTION_MS = 90 * DAY;

// A provider no adapter claims (historical rows, tests): a direct-API call that pi-durable loops over.
const DIRECT: Readonly<Caps> = Object.freeze({ id: "pi-ai", loop: "pi-durable", ownsSession: false, caching: "explicit", measuresModelCalls: true, nativeTools: false });
const METERED: Readonly<Billing> = Object.freeze({ kind: "metered" });

// opts: { capabilitiesOf(providerId), billingOf({ provider, model, cost }), logDbPath } (harness.ts's registry, and
// log.sqlite for traces recorded before harness tool spans existed).
export const openTelemetry = async (path: string, { capabilitiesOf, billingOf, logDbPath }: TelemetryOpts = {}) => {
	const db = await openNodeSqliteDatabase(path);
	const telemetry = await createSqliteTelemetry(db, { retentionMs: RETENTION_MS });
	const seam: Seam = {
		capabilitiesOf: (p) => ({ ...DIRECT, ...(capabilitiesOf?.(p) ?? {}) }),
		billingOf: (x) => billingOf?.(x) ?? METERED,
		logDbPath,
	};
	return {
		telemetry,
		traceFor: (ids: readonly number[], at: number | undefined) => traceFor(db, telemetry, ids, at, seam),
		rollup: (now?: number) => rollup(db, now, seam),
	};
};

// A JSON column, typed at this boundary as telemetry writes it (T); null, or unreadable JSON, is the fallback.
const parse = <T,>(s: string | null, fallback: T): T => {
	try {
		return (JSON.parse(String(s)) as T | null) ?? fallback; // String(): JSON.parse converts its argument anyway
	} catch {
		return fallback;
	}
};
const isModel = (s: StoredSpan) => s.name === "pi.ai.request" || s.name === "pi.ai.poll";

// The provider most of the trace's model calls went to.
const primaryOf = (spans: readonly StoredSpan[]) => {
	const n = new Map<string | undefined, number>();
	for (const s of spans) if (isModel(s)) n.set(attrsOf(s).provider, (n.get(attrsOf(s).provider) ?? 0) + 1);
	return [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
};

// The trace(s) holding these transcript entries: a committed entry is an event (pi.durable.entry, entry.id) on the
// span that wrote it. Spans have no index on events, so the search stays within 6h of the answer's time.
const traceFor = async (db: SqliteDatabase, telemetry: SqliteTelemetry, ids: readonly number[], at: number | undefined, seam: Seam) => {
	const around = typeof at === "number" && Number.isFinite(at) ? [at - 6 * 3_600_000, at + 6 * 3_600_000] : [0, Number.MAX_SAFE_INTEGER];
	const traceIds = new Set<string>();
	for (const id of new Set(ids)) {
		const row = await db.get<{ trace: string }>(
			`SELECT s.trace_id AS trace FROM telemetry_spans s, json_each(s.events) e
			 WHERE s.started_us BETWEEN ? * 1000 AND ? * 1000 AND json_extract(e.value, '$.name') = 'pi.durable.entry'
			   AND json_extract(e.value, '$.attributes."entry.id"') = ? LIMIT 1`,
			around[0],
			around[1],
			id,
		);
		if (row) traceIds.add(row.trace);
	}
	const spans: StoredSpan[] = [];
	for (const t of traceIds) spans.push(...((await telemetry.getTrace(t))?.spans ?? []));
	if (!spans.length) return undefined;
	let historical: ToolBar[] = [];
	if (seam.logDbPath && seam.capabilitiesOf(primaryOf(spans)).nativeTools && !spans.some((s) => s.name === "log.harness.tool"))
		historical = historicalNative(seam.logDbPath, spans, ids);
	return bars(spans, { ...seam, historical });
};

// A trace recorded before harnesses wrote log.harness.tool spans: its native tool calls are in log.sqlite only, as
// pi.tool-result entries (timestamp = end, durationMs) of the trace's conversation that no pi.tool span ran.
type ToolResultRow = { callId: string | null; name: string | null; ts: number; dur: number | null; err: number | null };
export const historicalNative = (logDbPath: string, spans: readonly StoredSpan[], ids: readonly number[] = []): ToolBar[] => {
	const start = Math.min(...spans.map((s) => s.startedMs));
	const end = Math.max(...spans.map((s) => s.endedMs));
	const ran = new Set<string | null | undefined>(spans.flatMap((s) => (s.name === "pi.durable.phase" && attrsOf(s)["task.name"] === "pi.tool" ? [attrsOf(s)["tool.call_id"]] : [])));
	let db: DatabaseSync | undefined;
	try {
		db = new DatabaseSync(logDbPath, { readOnly: true });
		const submit = spans.find((s) => s.name === "pi.durable.submit" && attrsOf(s)["conversation.id"] !== undefined);
		let cid = submit && attrsOf(submit)["conversation.id"];
		if (cid === undefined && ids.length) cid = (db.prepare("SELECT conversation_id AS c FROM entries WHERE id = ?").get(ids[0]) as { c: number } | undefined)?.c;
		if (cid === undefined) return [];
		const rows = db
			.prepare(
				`SELECT json_extract(record,'$.model[0].toolCallId') AS callId, json_extract(record,'$.model[0].toolName') AS name,
				        json_extract(record,'$.model[0].timestamp') AS ts, json_extract(record,'$.model[0].durationMs') AS dur,
				        json_extract(record,'$.model[0].isError') AS err
				 FROM entries WHERE conversation_id = ? AND json_extract(record,'$.kind') = 'pi.tool-result'
				   AND json_extract(record,'$.model[0].timestamp') BETWEEN ? AND ?`,
			)
			.all(Number(cid), start - 1000, end + 1000) as ToolResultRow[];
		return rows
			.filter((r) => !ran.has(r.callId))
			.map((r): ToolBar => ({
				kind: "tool",
				label: String(r.name ?? "tool"),
				start: Math.max(start, r.ts - (r.dur ?? 0)),
				end: Math.min(end, r.ts),
				callId: r.callId,
				source: "native",
				outcome: r.err ? "error" : "done",
				error: r.err ? true : undefined,
			}))
			.filter((b) => b.end >= b.start);
	} catch {
		return [];
	} finally {
		db?.close();
	}
};

type Interval = [number, number];
// Sorted, merged [start, end] intervals.
const union = (xs: readonly Interval[]) => {
	const out: Interval[] = [];
	for (const [s, e] of [...xs].sort((a, b) => a[0] - b[0])) {
		const last = out.at(-1);
		if (last && s <= last[1]) last[1] = Math.max(last[1], e);
		else out.push([s, e]);
	}
	return out;
};
// [start, end] minus the merged intervals `cut`, slivers of 1 ms or less dropped.
const carve = (start: number, end: number, cut: readonly Interval[]) => {
	const out: Interval[] = [];
	let at = start;
	for (const [s, e] of cut) {
		if (e <= at || s >= end) continue;
		if (s > at) out.push([at, s]);
		at = Math.max(at, e);
	}
	if (end > at) out.push([at, end]);
	return out.filter(([s, e]) => e - s > 1);
};

// What the timeline draws: model calls, tool calls (one bar per tool task, from its first phase to its last; a codemode
// script's calls are marked nested; a harness's own tools from their log.harness.tool spans) and other tasks' phases
// (compaction, ...). The generation task's own phases are bookkeeping of a few ms around the model calls, left out.
// When the harness runs its own loop, one model span covers everything it did between Log's tool calls, its own tools
// included, so its bar is carved around them: model time is model time.
// opts: { capabilitiesOf, billingOf, historical (native tool bars from log.sqlite) }.
// The bars. Fields are as recorded (a span's attribute, or undefined where it had none).
type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
type ModelCall = {
	kind: "model"; label: string; provider: string | undefined; start: number; end: number; firstChunkMs: number | undefined;
	tokens: Tokens; cost: number | undefined; stop: string | undefined; error: true | undefined;
};
export type ToolBar = {
	kind: "tool"; label: string; start: number; end: number; callId: string | null | undefined; source?: "native" | "mcp" | "host";
	nested?: boolean; outcome: string | undefined; error?: true | undefined; resumed?: true;
};
type PhaseBar = { kind: "phase"; label: string; start: number; end: number; outcome: string | undefined };
type BarsOpts = { capabilitiesOf?: Seam["capabilitiesOf"]; billingOf?: Seam["billingOf"]; historical?: readonly ToolBar[] };
export const bars = (spans: readonly StoredSpan[], { capabilitiesOf = () => DIRECT, billingOf = () => METERED, historical = [] }: BarsOpts = {}) => {
	const models: ModelCall[] = [];
	const tools = new Map<string | undefined, ToolBar>();
	const native: ToolBar[] = [];
	const phases: PhaseBar[] = [];
	for (const s of spans) {
		const a = attrsOf(s);
		if (isModel(s)) {
			const first = s.events.find((e) => e.name === "pi.ai.first_chunk");
			models.push({
				kind: "model",
				label: String(a.model ?? "model"),
				provider: a.provider,
				start: s.startedMs,
				end: s.endedMs,
				firstChunkMs: first?.timeMs,
				tokens: { input: a["usage.input"] ?? 0, output: a["usage.output"] ?? 0, cacheRead: a["usage.cache_read"] ?? 0, cacheWrite: a["usage.cache_write"] ?? 0 },
				cost: a["cost.total"],
				stop: a.stop,
				error: s.status?.status === "error" || undefined,
			});
		} else if (s.name === "log.harness.tool") {
			native.push({
				kind: "tool",
				label: String(a["tool.name"] ?? "tool"),
				start: s.startedMs,
				end: s.endedMs,
				callId: a["tool.call_id"],
				source: "native",
				outcome: a.outcome,
				error: s.status?.status === "error" || undefined,
			});
		} else if (s.name === "pi.durable.phase" && a["task.name"] === "pi.tool") {
			const key = a["task.id"];
			const t = tools.get(key);
			const callId = a["tool.call_id"];
			if (!t) tools.set(key, { kind: "tool", label: String(a["tool.name"] ?? "tool"), start: s.startedMs, end: s.endedMs, callId, nested: typeof callId === "string" && callId.includes("/"), outcome: a.outcome });
			else {
				t.start = Math.min(t.start, s.startedMs);
				t.end = Math.max(t.end, s.endedMs);
				t.label = a["tool.name"] ? String(a["tool.name"]) : t.label;
				t.outcome = a.outcome ?? t.outcome;
			}
			const bar = tools.get(key);
			if (a.resumed && bar) bar.resumed = true; // set just above, so always there
		} else if (s.name === "pi.durable.phase" && a["task.name"] !== "pi.generation") {
			phases.push({ kind: "phase", label: `${a["task.name"]} · ${a.phase}`, start: s.startedMs, end: s.endedMs, outcome: a.outcome });
		}
	}
	native.push(...historical);

	const primary = primaryOf(spans);
	const caps = capabilitiesOf(primary);
	const sum = <T,>(xs: readonly T[], f: (x: T) => number | undefined) => xs.reduce((n, x) => n + (f(x) ?? 0), 0);
	const totalCost = sum(models, (m) => m.cost);
	const billing = billingOf({ provider: primary, model: models.find((m) => m.provider === primary)?.label, cost: totalCost }) ?? METERED;
	const metered = billing.kind === "metered";
	for (const t of tools.values()) t.source = caps.loop === "external" ? "mcp" : "host";

	// Usage of one model call, as its (last) bar carries it.
	const usage = (m: ModelCall) => {
		const prompt = m.tokens.input + m.tokens.cacheRead + m.tokens.cacheWrite;
		return { tokens: m.tokens, ...(prompt > 0 ? { cacheShare: m.tokens.cacheRead / prompt } : {}), ...(metered && m.cost !== undefined ? { cost: m.cost } : {}) };
	};
	const hasUsage = (m: ModelCall) => m.tokens.input + m.tokens.output + m.tokens.cacheRead + m.tokens.cacheWrite > 0 || (m.cost ?? 0) > 0;
	const cut = union(native.map((b): Interval => [b.start, b.end]));
	type ModelBar = Omit<ModelCall, "provider" | "tokens" | "cost"> & { tokens?: Tokens; cacheShare?: number; cost?: number };
	const modelBars: ModelBar[] = [];
	for (const m of models) {
		const { provider, tokens: _t, cost: _c, ...bar } = m;
		const segs = capabilitiesOf(provider).loop === "external" ? carve(m.start, m.end, cut) : [[m.start, m.end] satisfies Interval];
		if (!segs.length) {
			// Wholly inside native tools: a 1 ms marker at its end keeps its usage on the timeline.
			if (hasUsage(m)) modelBars.push({ ...bar, start: m.end - 1, end: m.end, firstChunkMs: undefined, ...usage(m) });
			continue;
		}
		segs.forEach(([start, end], i) => {
			const last = i === segs.length - 1;
			modelBars.push({ ...bar, start, end, ...(i > 0 ? { firstChunkMs: undefined } : {}), ...(last ? usage(m) : { stop: undefined }) });
		});
	}

	const out = [...modelBars, ...tools.values(), ...native, ...phases].sort((x, y) => x.start - y.start);
	const start = Math.min(...spans.map((s) => s.startedMs));
	const end = Math.max(...spans.map((s) => s.endedMs));
	const read = sum(models, (m) => m.tokens.cacheRead);
	const allPrompt = sum(models, (m) => m.tokens.input + m.tokens.cacheRead + m.tokens.cacheWrite);
	return {
		start,
		end,
		harness: {
			id: caps.id,
			loop: caps.loop,
			caching: caps.caching,
			measuresModelCalls: caps.measuresModelCalls,
			nativeTools: caps.nativeTools,
			billing: billing.kind,
			...(billing.label ? { billingLabel: billing.label } : {}),
		},
		bars: out.map((b) => ({ ...b, start: b.start - start, end: b.end - start })),
		totals: {
			...(metered ? { cost: totalCost } : {}),
			output: sum(models, (m) => m.tokens.output),
			...(allPrompt > 0 ? { cacheShare: read / allPrompt } : {}),
			...(caps.measuresModelCalls ? { models: models.length } : {}),
			tools: tools.size + native.length,
		},
	};
};

// ---- Roll-ups ----

const localDate = (at: number) => {
	const d = new Date(at);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const median = (xs: readonly number[]) => {
	if (!xs.length) return undefined;
	const s = [...xs].sort((a, b) => a - b);
	const m = s.length >> 1;
	return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const startOfDay = (at: number) => {
	const d = new Date(at);
	d.setHours(0, 0, 0, 0);
	return d.getTime();
};

// One row per model call of the last 30 days: when, model, tokens, cost, time to first chunk, and what its harness
// says of it. An external-loop harness's span that only handed Log a tool call (no tokens, no cost) is a bridge hop,
// not a model call, and is left out.
type CallRow = { at: number; a: string | null; e: string | null };
// An event as the events column stores it (older rows wrote time_ms).
type StoredEvent = { name?: string; time_ms?: number; timeMs?: number };
type Call = {
	at: number; model: string; cost: number; input: number; cacheRead: number; cacheWrite: number; output: number;
	firstChunkMs: number | undefined; explicit: boolean; metered: boolean;
};
const calls = async (db: SqliteDatabase, since: number, seam: Omit<Seam, "logDbPath"> = { capabilitiesOf: () => DIRECT, billingOf: () => METERED }): Promise<Call[]> =>
	(
		await db.all<CallRow>(
			`SELECT started_us / 1000.0 AS at, attributes AS a, events AS e FROM telemetry_spans
			 WHERE name = 'pi.ai.request' AND started_us >= ? * 1000 ORDER BY started_us`,
			since,
		)
	).flatMap((r) => {
		const a = parse<LogSpanAttrs>(r.a, {});
		const first = parse<StoredEvent[]>(r.e, []).find((e) => e.name === "pi.ai.first_chunk");
		const row = {
			at: r.at,
			model: `${a.provider ?? "?"}/${a.model ?? "?"}`,
			cost: a["cost.total"] ?? 0,
			input: a["usage.input"] ?? 0,
			cacheRead: a["usage.cache_read"] ?? 0,
			cacheWrite: a["usage.cache_write"] ?? 0,
			output: a["usage.output"] ?? 0,
			firstChunkMs: first?.time_ms ?? first?.timeMs,
		};
		const caps = seam.capabilitiesOf(a.provider);
		if (caps.loop === "external" && a.stop === "toolUse" && !row.input && !row.output && !row.cacheRead && !row.cacheWrite && !row.cost) return [];
		const billing = seam.billingOf({ provider: a.provider, model: a.model, cost: row.cost }) ?? METERED;
		return [{ ...row, explicit: caps.caching === "explicit", metered: billing.kind === "metered" }];
	});

const summarize = (rows: readonly Call[]) => {
	const prompt = (rs: readonly Call[]) => rs.reduce((n, r) => n + r.input + r.cacheRead + r.cacheWrite, 0);
	const rate = (rs: readonly Call[]) => (prompt(rs) ? rs.reduce((n, r) => n + r.cacheRead, 0) / prompt(rs) : undefined);
	return {
		calls: rows.length,
		cost: rows.reduce((n, r) => n + r.cost, 0),
		meteredCost: rows.reduce((n, r) => n + (r.metered === false ? 0 : r.cost), 0),
		cacheRate: rate(rows),
		// Only harnesses that place cache breakpoints (Anthropic) can drop their hit rate; implicit caches set their own.
		explicitCacheRate: rate(rows.filter((r) => r.explicit !== false)),
		firstChunkMs: median(rows.flatMap((r) => (r.firstChunkMs === undefined ? [] : [r.firstChunkMs]))),
		output: rows.reduce((n, r) => n + r.output, 0),
	};
};
const withModels = (rows: readonly Call[]) => {
	const by = new Map<string, Call[]>();
	for (const r of rows) by.set(r.model, [...(by.get(r.model) ?? []), r]);
	return { ...summarize(rows), models: Object.fromEntries([...by].map(([m, rs]) => [m, summarize(rs)])) };
};

export const rollup = async (db: SqliteDatabase, now = Date.now(), seam?: Seam) => {
	const today = startOfDay(now);
	const since = today - 29 * DAY;
	const rows = await calls(db, since, seam);
	const days: ({ date: string } & ReturnType<typeof summarize>)[] = [];
	for (let t = since; t <= today; t = startOfDay(t + DAY + 3_600_000)) {
		const end = startOfDay(t + DAY + 3_600_000); // DST-safe next midnight
		const day = rows.filter((r) => r.at >= t && r.at < end);
		days.push({ date: localDate(t), ...summarize(day) });
	}
	const first = rows[0]?.at;
	return {
		at: now,
		since: first, // telemetry began here (or 90 days back); windows before it are partial
		windows: {
			today: withModels(rows.filter((r) => r.at >= today)),
			d7: withModels(rows.filter((r) => r.at >= today - 6 * DAY)),
			d30: withModels(rows),
		},
		days,
	};
};
