// What log costs to run, and how to keep it down: when to compact (the band), prompt-cache retention, and daily usage
// snapshots. What a compaction keeps, and the hook that applies it, are compaction.ts. Kept apart from log.ts so it can
// be tested against a throwaway harness.
import { MODELS } from "../harness/models.ts";
import { conf } from "../server/config.ts";
import { append, lines } from "../server/state.ts";

export type UsageCost = {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	total?: number;
	totalFromProvider?: boolean;
};

export type ModelUsage = {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cacheWrite1h?: number;
	totalTokens?: number;
	cost?: UsageCost;
	quota?: string;
	[k: string]: unknown;
};

export type UsageModels = Record<string, ModelUsage>;
export type UsageSnapshot = { at: number; date: string; models: UsageModels };

// Every model call re-reads the whole context. The user chose 400k (the fix-log-band gate; 120k before): fewer
// compactions for about 2.5x the reread cost. Generation blocks to compact above contextWindow - reserveTokens (430k);
// a background compaction starts backgroundTokens below that (400k), so it usually finishes before anything waits; a
// compaction keeps about keepRecentTokens (20k, pi's default) of the newest context verbatim (compaction.ts).
const WINDOW = 1_000_000;
const BAND = { reserveTokens: WINDOW - conf("threads.compactAt") - 30_000, backgroundTokens: 30_000, keepRecentTokens: 20_000 };
// Where a background compaction starts.
export const COMPACT_AT = WINDOW - BAND.reserveTokens - BAND.backgroundTokens;
// Where generation stops to compact.
export const CONTEXT_LIMIT = WINDOW - BAND.reserveTokens;
// Every model threads can run on (MODELS), so a new version keeps the band: one left out gets pi-durable's default,
// which on a 1M window compacts only near 950k.
export const compaction = {
	modelOverrides: Object.fromEntries(
		[...Object.values(MODELS).map((m) => `${m.provider}/${m.modelId}`), "google/gemini-4-carbon", "google/gemini-4-helium"].map((k) => [k, BAND]),
	),
};
// Providers paid by a subscription's quota, not per token: their tokens are recorded like every
// model's, with cost 0, and usage reports mark them with `quota`.
export const QUOTA: Record<string, string> = { agy: "AI Pro subscription quota" };
const quotaOf = (key: string): string | undefined => QUOTA[String(key).split("/")[0]];
// Paid usage (a Neon API key) has a cost, so it is not labelled as free quota.
const marked = (models?: UsageModels): UsageModels =>
	Object.fromEntries(Object.entries(models ?? {}).map(([k, u]) => [k, quotaOf(k) && (u?.cost?.total ?? 0) === 0 ? { ...u, quota: quotaOf(k) } : u]));

// Prompt cache: "long" asks Anthropic for a 1h TTL (cache_control ttl "1h"). The user writes in bursts with 5-60 minute
// gaps; with the default 5 minutes every burst would start by rewriting the whole context.
export const stream = { cacheRetention: "long" as const };

// ---- Usage ----

// A snapshot is one line of log_state "usage" (state.ts): { at, date (local YYYY-MM-DD), models: { "provider/model": Usage } }, the
// lifetime totals at that moment.
const localDate = (at: number): string => {
	const d = new Date(at);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const snapshot = (models: UsageModels, at = Date.now()): UsageSnapshot => ({ at, date: localDate(at), models });

export const readSnapshots = (home?: string): UsageSnapshot[] => lines("usage", home) as UsageSnapshot[];
export const appendSnapshot = (home: string | undefined, models: UsageModels, at?: number): void => {
	append("usage", snapshot(models, at), home, at);
};

const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h", "totalTokens"] as const;
const COSTS = ["input", "output", "cacheRead", "cacheWrite", "total"] as const;
const minus = (a: ModelUsage = {}, b: ModelUsage = {}): ModelUsage & { cost: Record<string, number> } => {
	const out: ModelUsage & { cost: Record<string, number> } = { cost: {} };
	for (const f of FIELDS) if (a[f] !== undefined || b[f] !== undefined) out[f] = (a[f] ?? 0) - (b[f] ?? 0);
	out.cost = Object.fromEntries(COSTS.map((f) => [f, (a.cost?.[f] ?? 0) - (b.cost?.[f] ?? 0)]));
	return out;
};
const totalCost = (models?: UsageModels): number => Object.values(models ?? {}).reduce((s, u) => s + (u.cost?.total ?? 0), 0);

// Lifetime totals now, and what each day added: a day's last snapshot (today: the live totals) minus the day before's.
// The first day has nothing before it, so it shows no delta.
export const usageReport = (snapshots: UsageSnapshot[], current: UsageModels, at = Date.now()) => {
	const last = new Map<string, UsageSnapshot>();
	for (const s of [...snapshots, snapshot(current, at)]) last.set(s.date, s);
	const days = [...last.values()].sort((a, b) => a.at - b.at);
	const perDay = days.slice(1).map((day, i) => {
		const prev = days[i];
		const keys = new Set([...Object.keys(day.models), ...Object.keys(prev.models)]);
		const models: UsageModels = Object.fromEntries(
			[...keys].map((k): [string, ModelUsage & { cost: Record<string, number> }] => [k, minus(day.models[k], prev.models[k])]).filter(([, u]) => Boolean(u.cost.total || u.totalTokens)),
		);
		return { date: day.date, cost: totalCost(models), models: marked(models) };
	});
	return { at, lifetime: { cost: totalCost(current), models: marked(current) }, days: perDay };
};

// Append a snapshot at startup and then whenever the local date has changed since the last one (checked hourly).
export const recordUsageDaily = (home: string | undefined, read: () => Promise<UsageModels> | UsageModels) => {
	let lastDate: string | undefined;
	const tick = async () => {
		try {
			const models = await read();
			const at = Date.now();
			if (lastDate === localDate(at)) return;
			appendSnapshot(home, models, at);
			lastDate = localDate(at);
		} catch (e) {
			console.log("log: usage snapshot failed", e);
		}
	};
	void tick();
	return setInterval(tick, 3_600_000).unref();
};
