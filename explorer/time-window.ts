// Shared time-window parsing, two-sided SQLite entry bracketing, global time bounds,
// adaptive SWR quantization, and activity density histograms for all Explorer views
// (Topos Timeline / Sheaf, Atlas, Explorer, and future Usage/Records scrubbers).
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;
export const DEFAULT_BUCKETS = 72;
export const MAX_BUCKETS = 240;

export interface TimeBounds {
	minAt: number;
	maxAt: number;
}

export type TimeWindowLod = "fine" | "medium" | "coarse";

export interface ActivityBucket {
	start: number;
	end: number;
	turns: number;
	edges: number;
	workers: number;
	total: number;
}

export interface TimeWindowSpec {
	since: number;
	until: number;
	days: number;
	explicit: boolean;
	spanMs: number;
	buckets: number;
	lod: TimeWindowLod;
	stepMs: number;
	cacheKey: string;
}

export interface TimeWindowSummary {
	bounds: TimeBounds;
	since: number;
	until: number;
	days: number;
	spanMs: number;
	buckets: number;
	lod: TimeWindowLod;
	histogram: ActivityBucket[];
}

export class TimeWindowError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TimeWindowError";
	}
}

export const lodForSpan = (spanMs: number): TimeWindowLod => {
	if (spanMs <= 6 * HOUR_MS) return "fine";
	if (spanMs <= 3 * DAY_MS) return "medium";
	return "coarse";
};

export const quantizeStepMs = (spanMs: number): number => {
	if (spanMs <= 6 * HOUR_MS) return 15_000;
	if (spanMs <= 48 * HOUR_MS) return 60_000;
	if (spanMs <= 14 * DAY_MS) return 300_000;
	return 900_000;
};

export interface ParseTimeWindowOpts {
	defaultDays?: number;
	maxDays?: number;
	minSpanMs?: number;
	defaultBuckets?: number;
	allowOpenUntil?: boolean;
	wallNow?: number;
}

export function parseTimeWindow(params: URLSearchParams, opts: ParseTimeWindowOpts = {}): TimeWindowSpec {
	const defaultDays = opts.defaultDays ?? 7;
	const maxDays = opts.maxDays ?? 90;
	const minSpanMs = opts.minSpanMs ?? 60_000;
	const defaultBuckets = opts.defaultBuckets ?? DEFAULT_BUCKETS;
	const wallNow = opts.wallNow ?? Date.now();

	const rawBuckets = params.get("buckets");
	let buckets = defaultBuckets;
	if (rawBuckets !== null && rawBuckets !== "") {
		const b = Number(rawBuckets);
		if (!Number.isInteger(b) || b < 1 || b > MAX_BUCKETS) {
			throw new TimeWindowError(`buckets: integer between 1 and ${MAX_BUCKETS}`);
		}
		buckets = b;
	}

	const rawSince = params.get("since");
	const rawUntil = params.get("until");
	const rawFrom = params.get("from");
	const rawTo = params.get("to");

	const hasSince = rawSince !== null && rawSince !== "";
	const hasUntil = rawUntil !== null && rawUntil !== "";
	const hasFrom = rawFrom !== null && rawFrom !== "";
	const hasTo = rawTo !== null && rawTo !== "";

	const startRaw = hasSince ? rawSince : hasFrom ? rawFrom : null;
	const endRaw = hasUntil ? rawUntil : hasTo ? rawTo : null;

	if (hasSince && hasFrom && Number(rawSince) !== Number(rawFrom)) {
		throw new TimeWindowError("since/from: conflicting start timestamps");
	}
	if (hasUntil && hasTo && Number(rawUntil) !== Number(rawTo)) {
		throw new TimeWindowError("until/to: conflicting end timestamps");
	}

	if (startRaw !== null || endRaw !== null) {
		const s = Number(startRaw ?? NaN);
		let u = endRaw !== null ? Number(endRaw) : opts.allowOpenUntil ? wallNow : NaN;
		if (!Number.isFinite(s) || !Number.isFinite(u) || s <= 0 || u <= s) {
			throw new TimeWindowError("since/until (or from/to): valid epoch ms with start < end");
		}
		const until = Math.min(wallNow, Math.round(u));
		const since = Math.min(until - minSpanMs, Math.round(s));
		if (until <= since) {
			throw new TimeWindowError("since/until (or from/to): valid epoch ms with start < end");
		}
		const spanMs = until - since;
		const days = Math.max(1 / 24, Number((spanMs / DAY_MS).toFixed(3)));
		const stepMs = quantizeStepMs(spanMs);
		const explicit = endRaw !== null;
		const qStart = Math.round(since / stepMs);
		const qEnd = explicit ? Math.round(until / stepMs) : "now";
		const bucketPart = buckets !== defaultBuckets ? `:b${buckets}` : "";
		return {
			since,
			until,
			days,
			explicit,
			spanMs,
			buckets,
			lod: lodForSpan(spanMs),
			stepMs,
			cacheKey: `w${stepMs}:${qStart}-${qEnd}${bucketPart}`,
		};
	}

	const rawDays = Number(params.get("days") ?? defaultDays);
	const days = Math.min(maxDays, Math.max(1, Number.isFinite(rawDays) && rawDays > 0 ? rawDays : defaultDays));
	const until = wallNow;
	const since = until - days * DAY_MS;
	const spanMs = until - since;
	const stepMs = quantizeStepMs(spanMs);
	const bucketPart = buckets !== defaultBuckets ? `:b${buckets}` : "";
	return {
		since,
		until,
		days,
		explicit: false,
		spanMs,
		buckets,
		lod: lodForSpan(spanMs),
		stepMs,
		cacheKey: `d${days}${bucketPart}`,
	};
}

export function resolveWindowRange({
	since: sinceArg,
	until: untilArg,
	days = 7,
	maxDays = 3650,
	minSpanMs = 60_000,
	wallNow = Date.now(),
}: {
	since?: number;
	until?: number;
	days?: number;
	maxDays?: number;
	minSpanMs?: number;
	wallNow?: number;
}): { since: number; now: number; days: number; explicit: boolean; spanMs: number; lod: TimeWindowLod } {
	const hasExplicitRange =
		typeof sinceArg === "number" &&
		typeof untilArg === "number" &&
		Number.isFinite(sinceArg) &&
		Number.isFinite(untilArg) &&
		untilArg > sinceArg;
	const hasOpenSince =
		!hasExplicitRange && typeof sinceArg === "number" && Number.isFinite(sinceArg) && sinceArg > 0 && sinceArg < wallNow;
	const now = hasExplicitRange ? Math.min(wallNow, Math.round(untilArg)) : wallNow;
	const since = hasExplicitRange
		? Math.max(now - maxDays * DAY_MS, Math.min(now - minSpanMs, Math.round(sinceArg)))
		: hasOpenSince
			? Math.max(now - maxDays * DAY_MS, Math.round(sinceArg))
			: now - days * DAY_MS;
	const spanMs = Math.max(1, now - since);
	const effectiveDays = hasExplicitRange || hasOpenSince ? Math.max(1 / 24, Number((spanMs / DAY_MS).toFixed(3))) : days;
	return {
		since,
		now,
		days: effectiveDays,
		explicit: hasExplicitRange,
		spanMs,
		lod: lodForSpan(spanMs),
	};
}

// Binary-search the first entry id whose timestamp >= targetMs (~18 lookups instead of a full-table JSON scan).
export function findFirstId(db: DatabaseSync, targetMs: number, pad = 1500): number {
	const bounds = db.prepare(`SELECT min(id) AS lo, max(id) AS hi FROM entries`).get() as { lo?: number; hi?: number } | undefined;
	let lo = Number(bounds?.lo ?? 1);
	let hi = Number(bounds?.hi ?? 0);
	if (!hi || lo > hi) return Number.MAX_SAFE_INTEGER;
	const probe = db.prepare(
		`SELECT id, coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) AS ts
		 FROM entries WHERE id >= ? AND coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) IS NOT NULL
		 ORDER BY id ASC LIMIT 1`,
	);
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		const row = probe.get(mid) as { id?: number; ts?: number } | undefined;
		if (!row || Number(row.ts ?? 0) >= targetMs) hi = mid;
		else lo = Math.max(mid + 1, Number(row.id) + 1);
	}
	return Math.max(1, lo - pad);
}

// Two-sided [firstId, lastId] bracket so historical windows never scan up to `now`.
export function bracketEntries(
	db: DatabaseSync,
	since: number,
	until: number,
	opts: { explicitUntil?: boolean; pad?: number } = {},
): { firstId: number; lastId: number } {
	const pad = opts.pad ?? 1500;
	const firstId = findFirstId(db, since, pad);
	if (!opts.explicitUntil) return { firstId, lastId: Number.MAX_SAFE_INTEGER };
	const upper = findFirstId(db, until + 60_000, 0);
	const lastId = upper === Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : upper + pad;
	return { firstId, lastId };
}

// O(1) indexed global time bounds across entries and runs (never scans full tables).
export function globalTimeBounds(db: DatabaseSync, fallbackNow = Date.now()): TimeBounds {
	let minAt = Infinity;
	let maxAt = -Infinity;
	try {
		const first = db
			.prepare(
				`SELECT coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) AS ts
				 FROM entries
				 WHERE coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) IS NOT NULL
				 ORDER BY id ASC LIMIT 1`,
			)
			.get() as { ts?: number } | undefined;
		const last = db
			.prepare(
				`SELECT coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) AS ts
				 FROM entries
				 WHERE coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) IS NOT NULL
				 ORDER BY id DESC LIMIT 1`,
			)
			.get() as { ts?: number } | undefined;
		if (typeof first?.ts === "number" && first.ts > 0) minAt = Math.min(minAt, first.ts);
		if (typeof last?.ts === "number" && last.ts > 0) maxAt = Math.max(maxAt, last.ts);
	} catch {
		// entries table absent in synthetic test DB
	}
	try {
		const runBounds = db
			.prepare(`SELECT min(started) AS lo, max(coalesce(ended, started)) AS hi FROM runs WHERE started > 0`)
			.get() as { lo?: number; hi?: number } | undefined;
		if (typeof runBounds?.lo === "number" && runBounds.lo > 0) minAt = Math.min(minAt, runBounds.lo);
		if (typeof runBounds?.hi === "number" && runBounds.hi > 0) maxAt = Math.max(maxAt, runBounds.hi);
	} catch {
		// runs table optional
	}
	if (!Number.isFinite(minAt) || !Number.isFinite(maxAt) || maxAt < minAt) {
		return { minAt: fallbackNow - DAY_MS, maxAt: fallbackNow };
	}
	return { minAt: Math.round(minAt), maxAt: Math.round(Math.max(maxAt, minAt + 1)) };
}

export interface ActivityEvent {
	at: number;
	kind: "turn" | "edge" | "worker";
}

export function buildActivityHistogram(
	events: Iterable<ActivityEvent>,
	since: number,
	until: number,
	buckets = DEFAULT_BUCKETS,
): ActivityBucket[] {
	const count = Math.min(MAX_BUCKETS, Math.max(1, Math.round(buckets)));
	const span = Math.max(1, until - since);
	const width = span / count;
	const out: ActivityBucket[] = Array.from({ length: count }, (_, i) => ({
		start: Math.round(since + i * width),
		end: Math.round(i === count - 1 ? until : since + (i + 1) * width),
		turns: 0,
		edges: 0,
		workers: 0,
		total: 0,
	}));
	for (const ev of events) {
		if (!Number.isFinite(ev.at) || ev.at < since || ev.at > until) continue;
		const idx = Math.min(count - 1, Math.max(0, Math.floor(((ev.at - since) / span) * count)));
		const bin = out[idx];
		if (ev.kind === "turn") bin.turns++;
		else if (ev.kind === "edge") bin.edges++;
		else bin.workers++;
		bin.total++;
	}
	return out;
}

// Fast standalone time-window + density histogram query (GET /api/explorer/window).
export function queryTimeWindow({
	dbPath,
	since: sinceArg,
	until: untilArg,
	days = 7,
	buckets = DEFAULT_BUCKETS,
	threads,
}: {
	dbPath: string;
	since?: number;
	until?: number;
	days?: number;
	buckets?: number;
	threads?: Iterable<number>;
}): TimeWindowSummary {
	const resolved = resolveWindowRange({ since: sinceArg, until: untilArg, days });
	const { since, now: until, explicit, spanMs, lod } = resolved;
	const threadList = threads ? [...new Set([...threads].filter((n) => Number.isInteger(n) && n > 0))] : null;
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const bounds = globalTimeBounds(db, until);
		const { firstId, lastId } = bracketEntries(db, since, until, { explicitUntil: explicit });
		const events: ActivityEvent[] = [];
		const all = (sql: string, ...args: SQLInputValue[]) => {
			try {
				return db.prepare(sql).all(...args) as Record<string, unknown>[];
			} catch (e: unknown) {
				if (/no such table/i.test(e instanceof Error ? e.message : String(e))) return [];
				throw e;
			}
		};
		const threadClause = threadList && threadList.length > 0 ? ` AND conversation_id IN (${threadList.map(() => "?").join(",")})` : "";
		const threadArgs: SQLInputValue[] = threadList && threadList.length > 0 ? threadList : [];
		if (firstId <= lastId && firstId !== Number.MAX_SAFE_INTEGER) {
			for (const r of all(
				`SELECT json_extract(record, '$.kind') AS kind,
				        coalesce(json_extract(record, '$.data.at'), json_extract(record, '$.model[0].timestamp')) AS ts,
				        json_extract(record, '$.model[0].role') AS role
				 FROM entries
				 WHERE id >= ? AND id <= ?${threadClause}
				   AND (
				     json_extract(record, '$.kind') IN ('log.user', 'log.third', 'log.event')
				     OR json_extract(record, '$.model[0].role') = 'assistant'
				   )`,
				firstId,
				lastId,
				...threadArgs,
			)) {
				const ts = Number(r.ts ?? 0);
				if (ts < since || ts > until) continue;
				const kind = String(r.kind ?? "");
				if (kind === "log.third") events.push({ at: ts, kind: "edge" });
				else events.push({ at: ts, kind: "turn" });
			}
		}
		const runThreadClause = threadList && threadList.length > 0 ? ` AND CAST(thread AS INTEGER) IN (${threadList.map(() => "?").join(",")})` : "";
		for (const r of all(
			`SELECT started FROM runs
			 WHERE kind IN ('job', 'run') AND thread IS NOT NULL${runThreadClause}
			   AND started >= ? AND started <= ?`,
			...threadArgs,
			since,
			until,
		)) {
			const ts = Number(r.started ?? 0);
			if (ts >= since && ts <= until) events.push({ at: ts, kind: "worker" });
		}
		const bucketCount = Math.min(MAX_BUCKETS, Math.max(1, Math.round(buckets)));
		return {
			bounds,
			since,
			until,
			days: resolved.days,
			spanMs,
			buckets: bucketCount,
			lod,
			histogram: buildActivityHistogram(events, since, until, bucketCount),
		};
	} finally {
		db.close();
	}
}
