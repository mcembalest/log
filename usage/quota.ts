// Quota state per provider, recorded as data only (the usage view comes later).
// - Anthropic: pi-ai's `onResponse` stream option gives each HTTP response's headers; the `anthropic-ratelimit-*` ones
//   (unified-* too, on subscription auth) become `quota.*` attributes on the request's telemetry span.
// - Gemini AI Pro (agy): an `Individual quota reached` / 429 answer, and each pro/key plan switch, is a row of
//   log_state "quota" (one record per line). agy.ts parses the text; this file appends and reports.
// - quotaReport() is GET /api/usage/quota: the latest state, the last exhaustion, and turns/tokens since the reset.
import { TZ } from "../server/organs.ts";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { append, lines } from "../server/state.ts";

const WEEK = 7 * 86_400_000;

// A quota.* attribute as quotaAttrs records it: a number when the header is numeric, else its text.
export type QuotaAttrs = Record<string, string | number>;
// The latest quota.* attributes read back from a span (as quotaAttrs recorded them: text or finite numbers) and the
// span's start.
export type QuotaState = { at?: number; [key: string]: string | number | undefined };
// A row of log_state "quota" (agy.ts): a plan switch or an exhaustion.
export type QuotaRow = { at: number; provider?: string; plan?: string; kind?: string; from?: string; to?: string; resetsAt?: number; raw?: string; backfill?: unknown };
// The pi.ai.request span attributes a quota tally reads.
type QuotaSpanAttrs = {
	provider?: string;
	model?: string;
	"response.model"?: string;
	responseModel?: string;
	"usage.input"?: number;
	"usage.cache_read"?: number;
	"usage.cache_write"?: number;
	"usage.output"?: number;
	"cost.total"?: number;
};
type Tally = { turns: number; tokens: { input: number; cacheRead: number; cacheWrite: number; output: number }; usd: number };

// anthropic-ratelimit-tokens-remaining -> quota.tokens.remaining; unified-5h-utilization -> quota.unified.5h.utilization.
// quota.status and quota.reset are the unified ones when present, else the requests'.
export const quotaAttrs = (headers: Record<string, unknown> = {}): QuotaAttrs => {
	const a: QuotaAttrs = {};
	for (const [k, v] of Object.entries(headers)) {
		const m = /^anthropic-ratelimit-(.+)$/i.exec(k);
		if (m) a[`quota.${m[1].toLowerCase().replaceAll("-", ".")}`] = v !== "" && Number.isFinite(Number(v)) ? Number(v) : String(v);
	}
	const pick = (name: string) => a[`quota.unified.${name}`] ?? a[`quota.requests.${name}`] ?? a[`quota.tokens.${name}`];
	for (const name of ["status", "reset"]) if (pick(name) !== undefined) a[`quota.${name}`] = pick(name);
	return a;
};

// Wrap models.streamSimple/stream so every Anthropic response's headers land on the request's span (options.telemetry).
// Installed before cuttable() so compaction's completeSimple goes through it too.
// What the wrapper reads of a stream call: the model's provider and the options' onResponse and telemetry span.
type QuotaResponse = { headers?: Record<string, string> } | undefined;
type QuotaStreamOptions = {
	onResponse?: (res: QuotaResponse, m: unknown) => unknown;
	telemetry?: { setAttributes?: (attrs: QuotaAttrs) => unknown };
	[k: string]: unknown;
};
type StreamFn = (model: { provider?: string } | undefined, context: unknown, options?: QuotaStreamOptions) => unknown;
type QuotaModels = { streamSimple?: unknown; stream?: unknown };
export const recordQuota = <M extends QuotaModels>(models: M, { onAttrs }: { onAttrs?: (attrs: QuotaAttrs) => void } = {}): M => {
	const slots: QuotaModels = models; // streamSimple / stream, replaced in place
	for (const fn of ["streamSimple", "stream"] as const) {
		const f = slots[fn];
		if (typeof f !== "function") continue;
		const inner: StreamFn = f.bind(models);
		const wrapped: StreamFn = (model, context, options = {}) => {
			if (model?.provider !== "anthropic") return inner(model, context, options);
			const prior = options.onResponse;
			const onResponse = async (res: QuotaResponse, m: unknown) => {
				try {
					const attrs = quotaAttrs(res?.headers);
					if (Object.keys(attrs).length) {
						options.telemetry?.setAttributes?.(attrs);
						onAttrs?.(attrs);
					}
				} catch {}
				return prior?.(res, m);
			};
			return inner(model, context, { ...options, onResponse });
		};
		slots[fn] = wrapped;
	}
	return models;
};

// Returns the row as given.
export const appendQuota = (home: string, row: QuotaRow): QuotaRow => {
	append("quota", row, home, Number.isFinite(row.at) ? row.at : Date.now());
	return row;
};
export const readQuota = (home: string) => lines("quota", home);

const SPANS = `SELECT started_us / 1000.0 AS at, attributes AS a FROM telemetry_spans WHERE name = 'pi.ai.request' AND started_us / 1000.0 >= ? ORDER BY started_us`;
// A turn is on the paid key by its own tag, not by the plan now: billed (cost > 0) or a model id ending "@key".
export const isKeyTurn = (a: QuotaSpanAttrs) => (a["cost.total"] ?? 0) > 0 || [a.model, a["response.model"], a.responseModel].some((m) => String(m ?? "").endsWith("@key"));
const sum = (acc: Tally, a: QuotaSpanAttrs) => {
	for (const [k, f] of [["input", "usage.input"], ["cacheRead", "usage.cache_read"], ["cacheWrite", "usage.cache_write"], ["output", "usage.output"]] as const) acc.tokens[k] += a[f] ?? 0;
	acc.usd += a["cost.total"] ?? 0;
	acc.turns++;
};

// The unified headers per window: utilization (0..1), status, reset (epoch s) for 5h, 7d and overage, the claim that
// decides the status, and whether overage is being used.
export const unifiedWindows = (q: QuotaState) => {
	const w = (k: string) => {
		const reset = q[`quota.unified.${k}.reset`];
		// Number(): what `reset * 1000` did to a text value anyway.
		return { utilization: q[`quota.unified.${k}.utilization`], status: q[`quota.unified.${k}.status`], resetsAt: reset !== undefined ? Number(reset) * 1000 : undefined };
	};
	return { windows: { "5h": w("5h"), "7d": w("7d"), overage: w("overage") }, representativeClaim: q["quota.unified.representative.claim"], overageInUse: String(q["quota.unified.overage.in.use"]) === "true" };
};

// One short live-state string per plan id, for the model control. Times are New York, "Fri 05:17".
const NY = (ms: number, withTime?: boolean) => {
	const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(ms).map((x) => [x.type, x.value]));
	return withTime ? `${p.weekday} ${p.hour}:${p.minute}` : p.weekday;
};
// What planStates reads of a quotaReport (or a test's stand-in). utilization and status are the recorded header values:
// numbers when the header was numeric, else its text.
export type QuotaWindow = { utilization?: number | string; status?: string | number; resetsAt?: number };
export type PlanReport = {
	anthropic?: { windows?: Record<string, QuotaWindow>; overageInUse?: boolean } | null;
	agy?: { lastExhaustion?: { resetsAt?: number } | null } | null;
};
export const planStates = (report: PlanReport | null | undefined, now = Date.now()) => {
	const anthropic: NonNullable<PlanReport["anthropic"]> = report?.anthropic ?? {};
	const { windows, overageInUse } = anthropic;
	let claude: string | undefined;
	if (windows) {
		const named = ["5h", "7d"].map((k) => ({ k, ...windows[k] })).filter((x) => x.utilization !== undefined || x.status);
		// Number(): what `* 100` and `> 0.8` do to a text value anyway.
		const pct = (x: QuotaWindow & { k: string }) => `${x.k} ${Math.round(Number(x.utilization ?? (x.status === "rejected" ? 1 : 0)) * 100)}%`;
		const rejected = named.find((x) => x.status === "rejected");
		if (rejected && !overageInUse) claude = `capped until ${rejected.resetsAt ? NY(rejected.resetsAt, true) : "reset"}`;
		else if (named.length) {
			const top = rejected ?? named.reduce((a, b) => ((b.utilization ?? 0) > (a.utilization ?? 0) ? b : a));
			claude = pct(top) + (rejected ? " · overage on" : "");
			if (Number(top.utilization ?? 0) > 0.8 && top.resetsAt) claude += ` · resets ${NY(top.resetsAt)}`;
		}
	}
	// (`undefined > now` was false: a missing reset reads as not capped.)
	const exAt = report?.agy?.lastExhaustion?.resetsAt;
	return {
		...(claude && { claude }),
		"ai-pro": exAt !== undefined && exAt > now ? `capped until ${NY(exAt, true)}` : "weekly cap",
		"api-key": "billed per token",
	};
};

// opts: { home, telemetryPath?, now?, prices, since? (ms: local midnight, for `today`), claudeCode? (claudecode.ts calls since then) } (prices: agy.ts's NEON_KEY_PRICES, $ per million tokens).
export type QuotaReportOpts = {
	home: string;
	telemetryPath?: string;
	now?: number;
	prices: { input: number; output: number; cacheRead: number; cacheWrite: number };
	since?: number;
	claudeCode?: { tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }; cost?: number }[];
};
// The quota.* fields of a span's parsed attributes. quotaAttrs records only text or finite numbers, so the type check
// keeps every field it wrote.
const quotaFields = (attrs: Record<string, unknown>): Record<string, string | number> =>
	Object.fromEntries(Object.entries(attrs).filter((e): e is [string, string | number] => e[0].startsWith("quota.") && (typeof e[1] === "string" || typeof e[1] === "number")));
export const quotaReport = ({ home, telemetryPath = join(home, "telemetry.sqlite"), now = Date.now(), prices, since, claudeCode }: QuotaReportOpts) => {
	const rows: QuotaRow[] = readQuota(home);
	const exhausted = rows.filter((r) => r.kind === "exhausted").sort((a, b) => a.at - b.at);
	const last = exhausted.at(-1);
	const planRows = rows.filter((r) => r.kind === "plan").sort((a, b) => a.at - b.at);
	// The plan in force at a time: the latest switch before it ("pro" before any).
	const planNow = (at: number) => planRows.findLast((r) => r.at <= at)?.to ?? planRows[0]?.from ?? "pro";
	const anchor = last?.resetsAt ? last.resetsAt - WEEK : now - WEEK;
	const fresh = (): Tally => ({ turns: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, usd: 0 });
	const agy = { pro: fresh(), key: fresh() };
	const anthropic = fresh();
	const today = { anthropic: fresh(), claudeCode: fresh(), agyPro: fresh(), agyKey: fresh() };
	let latest: QuotaState | undefined;
	try {
		const db = new DatabaseSync(telemetryPath, { readOnly: true });
		try {
			for (const row of db.prepare(SPANS).all(Math.min(anchor, now - WEEK, since ?? Infinity))) {
				const r = row as { at: number; a: string | null };
				const a = JSON.parse(r.a ?? "{}") as QuotaSpanAttrs;
				const key = isKeyTurn(a);
				if (a.provider === "agy" || a.provider === "google") {
					const paid = a.provider === "google" || key;
					if (r.at >= anchor) sum(agy[paid ? "key" : "pro"], a);
					if (since !== undefined && r.at >= since) sum(today[paid ? "agyKey" : "agyPro"], a);
				} else if (a.provider === "anthropic") {
					if (r.at >= now - WEEK) sum(anthropic, a);
					if (since !== undefined && r.at >= since) sum(today.anthropic, a);
				}
			}
			// The headers sit on the span the request was made under (options.telemetry), whatever its name.
			const q = db.prepare(`SELECT started_us / 1000.0 AS at, attributes AS a FROM telemetry_spans WHERE attributes LIKE '%"quota.%' ORDER BY started_us DESC LIMIT 1`).get() as { at: number; a: string } | undefined;
			if (q) latest = { at: q.at, ...quotaFields(JSON.parse(q.a)) };
		} finally {
			db.close();
		}
	} catch {}
	for (const c of claudeCode ?? []) sum(today.claudeCode, { "usage.input": (c.tokens?.input ?? 0) + (c.tokens?.cacheWrite ?? 0), "usage.cache_read": c.tokens?.cacheRead, "usage.output": c.tokens?.output, "cost.total": c.cost });
	const windows = latest && unifiedWindows(latest);
	const equiv = (t: Tally["tokens"]) => (t.input * prices.input + t.output * prices.output + t.cacheRead * prices.cacheRead + t.cacheWrite * prices.cacheWrite) / 1e6;
	const lastExhaustion = last && { at: last.at, plan: last.plan, resetsAt: last.resetsAt, resetsInMs: last.resetsAt ? last.resetsAt - now : undefined, raw: last.raw, backfill: last.backfill };
	const report = {
		at: now,
		...(since !== undefined && { today: { since, ...today, agyPro: { ...today.agyPro, usd: 0, paidKeyEquivalentUsd: equiv(today.agyPro.tokens) } } }),
		anthropic: { latest, ...windows, last7d: anthropic },
		agy: {
			plan: planNow(now),
			latest: rows.at(-1),
			lastExhaustion,
			since: anchor,
			plans: { pro: { ...agy.pro, usd: 0, paidKeyEquivalentUsd: equiv(agy.pro.tokens) }, key: { ...agy.key, paidKeyEquivalentUsd: equiv(agy.key.tokens), billedUsd: agy.key.usd } },
		},
	};
	return { ...report, plans: planStates(report, now) };
};
