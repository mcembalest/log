// Compact 7-day Media watching and fkit reuse rollups for GET /api/usage/overview (usage/overview.ts).
import type { DatabaseSync } from "node:sqlite";
import { readFkitCalls } from "./view.ts";

export interface MediaWatchItem {
	target: string;
	kind: "video" | "audio";
	context: string | null;
	plays: number;
	completes: number;
	seeks: number;
	watchedSec: number;
	durSec: number | null;
	maxPct: number | null;
	lastAt: number;
}

export interface MediaWatchOverview {
	events: number;
	plays: number;
	completes: number;
	seeks: number;
	watchedSec: number;
	uniqueTargets: number;
	items: MediaWatchItem[];
}

export interface FkitReuseItem {
	fn: string;
	calls: number;
	hits: number;
	misses: number;
	hitRate: number;
	wallSec: number;
	avoidedSec: number;
	avoidedUsd: number;
	measuredAvoidedHits: number;
	estimatedAvoidedHits: number;
}

export interface FkitReuseOverview {
	calls: number;
	hits: number;
	misses: number;
	hitRate: number;
	wallSec: number;
	avoidedSec: number;
	avoidedUsd: number;
	measuredAvoidedHits: number;
	estimatedAvoidedHits: number;
	items: FkitReuseItem[];
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function summarizeMediaWatch(db: DatabaseSync, from: number, to: number, limit = 8): MediaWatchOverview {
	const rows = db
		.prepare(
			`SELECT
				cast(json_extract(value, '$.t') as integer) t,
				coalesce(json_extract(value, '$.media.kind'), 'video') kind,
				json_extract(value, '$.media.action') action,
				coalesce(json_extract(value, '$.target'), '(video)') target,
				json_extract(value, '$.id') context,
				coalesce(json_extract(value, '$.ms'), 0) ms,
				json_extract(value, '$.media.pos') pos,
				json_extract(value, '$.media.dur') dur
			FROM log_state
			WHERE store = 'use'
				AND json_extract(value, '$.ev') = 'media'
				AND cast(json_extract(value, '$.t') as integer) >= ?
				AND cast(json_extract(value, '$.t') as integer) < ?`,
		)
		.all(from, to) as Array<{
		t: number;
		kind: string;
		action: string | null;
		target: string;
		context: string | null;
		ms: number;
		pos: number | null;
		dur: number | null;
	}>;

	let plays = 0;
	let completes = 0;
	let seeks = 0;
	let watchedMs = 0;
	const byKey = new Map<
		string,
		{
			target: string;
			kind: "video" | "audio";
			context: string | null;
			plays: number;
			completes: number;
			seeks: number;
			watchedMs: number;
			durSec: number | null;
			maxPct: number | null;
			lastAt: number;
		}
	>();

	for (const r of rows) {
		const kind: "video" | "audio" = r.kind === "audio" ? "audio" : "video";
		const ms = Math.max(0, Number(r.ms ?? 0));
		const key = `${kind}\0${r.target}\0${r.context ?? ""}`;
		let item = byKey.get(key);
		if (!item) {
			item = { target: r.target, kind, context: r.context ?? null, plays: 0, completes: 0, seeks: 0, watchedMs: 0, durSec: null, maxPct: null, lastAt: 0 };
			byKey.set(key, item);
		}
		if (r.action === "play") {
			plays++;
			item.plays++;
		} else if (r.action === "ended") {
			completes++;
			item.completes++;
			item.maxPct = 100;
		} else if (r.action === "seek") {
			seeks++;
			item.seeks++;
		}
		watchedMs += ms;
		item.watchedMs += ms;
		if (typeof r.dur === "number" && r.dur > 0) {
			item.durSec = item.durSec === null ? r.dur : Math.max(item.durSec, r.dur);
			if (typeof r.pos === "number" && r.pos >= 0) {
				const pct = Math.min(100, (100 * r.pos) / r.dur);
				item.maxPct = item.maxPct === null ? pct : Math.max(item.maxPct, pct);
			}
		}
		if (r.t > item.lastAt) item.lastAt = r.t;
	}

	const items: MediaWatchItem[] = [...byKey.values()]
		.sort((a, b) => b.watchedMs - a.watchedMs || b.plays - a.plays || b.lastAt - a.lastAt)
		.slice(0, limit)
		.map((x) => ({
			target: x.target,
			kind: x.kind,
			context: x.context,
			plays: x.plays,
			completes: x.completes,
			seeks: x.seeks,
			watchedSec: r1(x.watchedMs / 1000),
			durSec: x.durSec !== null ? r1(x.durSec) : null,
			maxPct: x.maxPct !== null ? r1(x.maxPct) : null,
			lastAt: x.lastAt,
		}));

	return {
		events: rows.length,
		plays,
		completes,
		seeks,
		watchedSec: r1(watchedMs / 1000),
		uniqueTargets: byKey.size,
		items,
	};
}

export function summarizeFkitReuse(from: number, to: number, callsPath?: string, limit = 8): FkitReuseOverview {
	const rows = readFkitCalls(callsPath).filter((c) => c.at >= from && c.at < to);
	let hits = 0;
	let wallSec = 0;
	let avoidedSec = 0;
	let avoidedUsd = 0;
	let measuredAvoidedHits = 0;
	let estimatedAvoidedHits = 0;
	const byFn = new Map<
		string,
		{ fn: string; calls: number; hits: number; wallSec: number; avoidedSec: number; avoidedUsd: number; measuredAvoidedHits: number; estimatedAvoidedHits: number }
	>();

	for (const r of rows) {
		const isHit = r.reused === 1;
		const isMeasured = r.avoided_source === "explicit" || r.avoided_source === "key" || r.avoided_source === "row";
		const isEstimated = r.avoided_source === "fn_avg";
		if (isHit) hits++;
		wallSec += r.seconds;
		avoidedSec += r.avoided_seconds;
		avoidedUsd += r.avoided_usd;
		if (isMeasured) measuredAvoidedHits++;
		if (isEstimated) estimatedAvoidedHits++;

		let x = byFn.get(r.fn);
		if (!x) {
			x = { fn: r.fn, calls: 0, hits: 0, wallSec: 0, avoidedSec: 0, avoidedUsd: 0, measuredAvoidedHits: 0, estimatedAvoidedHits: 0 };
			byFn.set(r.fn, x);
		}
		x.calls++;
		if (isHit) x.hits++;
		x.wallSec += r.seconds;
		x.avoidedSec += r.avoided_seconds;
		x.avoidedUsd += r.avoided_usd;
		if (isMeasured) x.measuredAvoidedHits++;
		if (isEstimated) x.estimatedAvoidedHits++;
	}

	const calls = rows.length;
	const items: FkitReuseItem[] = [...byFn.values()]
		.sort((a, b) => b.avoidedUsd - a.avoidedUsd || b.avoidedSec - a.avoidedSec || b.hits - a.hits || b.calls - a.calls)
		.slice(0, limit)
		.map((x) => ({
			fn: x.fn,
			calls: x.calls,
			hits: x.hits,
			misses: x.calls - x.hits,
			hitRate: x.calls > 0 ? r4(x.hits / x.calls) : 0,
			wallSec: r1(x.wallSec),
			avoidedSec: r1(x.avoidedSec),
			avoidedUsd: r2(x.avoidedUsd),
			measuredAvoidedHits: x.measuredAvoidedHits,
			estimatedAvoidedHits: x.estimatedAvoidedHits,
		}));

	return {
		calls,
		hits,
		misses: calls - hits,
		hitRate: calls > 0 ? r4(hits / calls) : 0,
		wallSec: r1(wallSec),
		avoidedSec: r1(avoidedSec),
		avoidedUsd: r2(avoidedUsd),
		measuredAvoidedHits,
		estimatedAvoidedHits,
		items,
	};
}
