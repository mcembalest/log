// Periodic fkit promotion pass: ranks unpromoted bash/codemode clusters from `fk scripts --json`
// by recurrence x wall-time x token-cost, keeping measured metrics distinct from unknowns and
// enforcing per-cluster dedup, cooldown, cap and stop conditions so recurring checks never loop.
//   bun usage/fkit-promote.ts [--input PATH | --stdin | --run-fk] [--min-count 3] [--limit 10] [--enrich] [--json]
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { logHome } from "../server/home.ts";

export type FkitClusterKind = "bash" | "codemode" | "cc" | "unknown";

export type FkitScriptCluster = {
	id: string;
	kind: FkitClusterKind;
	source: string | null;
	skeleton: string;
	sig: string | null;
	count: number;
	distinct: number | null;
	threads: number[];
	threadCount: number;
	entryIds: number[];
	toolUseIds: string[];
	wallSecs: number | null;
	usd: number | null;
	tokens: number | null;
	promoted: boolean;
	fn: string | null;
	sampleId: string | null;
	example: string | null;
};

export type PromotionCandidate = FkitScriptCluster & {
	wallStatus: "measured" | "unknown";
	usdStatus: "measured" | "unknown";
	score: number;
};

export type PromotionHistoryEntry = {
	id: string;
	lastNotifiedAt: number;
	count: number;
	wallSecs: number | null;
	usd: number | null;
};

export type PromotionAlertSelection = {
	emit: boolean;
	reason: "new_or_grown_candidates" | "no_new_evidence";
	selected: PromotionCandidate[];
	suppressed: Array<{ id: string; reason: "cooldown_unchanged" | "capped" }>;
	nextHistory: Record<string, PromotionHistoryEntry>;
};

const num = (v: unknown): number | null => {
	if (v === null || v === undefined || v === "") return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};

const hashSkeleton = (kind: string, skeleton: string): string =>
	createHash("sha256").update(`${kind}\0${skeleton}`).digest("hex").slice(0, 16);

const normalizeKind = (raw: unknown): FkitClusterKind => {
	const s = String(raw ?? "").trim().toLowerCase();
	if (s === "bash" || s === "shell" || s === "sh" || s === "log-bash" || s === "log-codemode-bash") return "bash";
	if (s === "codemode" || s === "js" || s === "ts" || s === "log-codemode") return "codemode";
	if (s === "cc" || s === "claude-code" || s === "claude_code") return "cc";
	return "unknown";
};

const parseIntList = (raw: unknown): number[] => {
	if (!Array.isArray(raw)) return [];
	const out = new Set<number>();
	for (const x of raw) {
		const n = Number(x);
		if (Number.isInteger(n) && n > 0) out.add(n);
	}
	return [...out].sort((a, b) => a - b);
};

const parseStringList = (raw: unknown): string[] => {
	if (!Array.isArray(raw)) return [];
	const out = new Set<string>();
	for (const x of raw) {
		if (typeof x === "string" && x.trim()) out.add(x.trim());
	}
	return [...out];
};

export function parseFkitScripts(input: unknown): FkitScriptCluster[] {
	const parsed = typeof input === "string" ? JSON.parse(input) : input;
	const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
	const items: unknown[] = Array.isArray(parsed)
		? parsed
		: Array.isArray(obj?.clusters)
			? obj.clusters
			: Array.isArray(obj?.patterns)
				? obj.patterns
				: Array.isArray(obj?.scripts)
					? obj.scripts
					: [];

	const byId = new Map<string, FkitScriptCluster>();
	for (const raw of items) {
		if (!raw || typeof raw !== "object") continue;
		const r = raw as Record<string, unknown>;
		const skeleton = String(r.skeleton ?? r.pattern ?? r.signature ?? r.command ?? "").trim();
		if (!skeleton) continue;
		const source = typeof r.source === "string" && r.source.trim() ? r.source.trim() : null;
		const kind = normalizeKind(r.kind ?? r.tool ?? source);
		const sig = typeof r.sig === "string" && r.sig.trim() ? r.sig.trim() : null;
		const id = typeof (r.id ?? r.hash) === "string" && String(r.id ?? r.hash).trim()
			? String(r.id ?? r.hash).trim()
			: hashSkeleton(`${kind}:${source ?? ""}`, skeleton);
		const entryIds = parseIntList(r.entry_ids ?? r.entryIds ?? r.entries);
		const toolUseIds = parseStringList(r.tool_use_ids ?? r.toolUseIds);
		const threads = Array.isArray(r.threads)
			? parseIntList(r.threads)
			: r.thread != null
				? parseIntList([r.thread])
				: [];
		const threadCountRaw = !Array.isArray(r.threads) ? num(r.threads ?? r.thread_count ?? r.threadCount) : null;
		const threadCount = Math.max(threads.length, Math.max(0, Math.round(threadCountRaw ?? 0)));
		const countRaw = num(r.count ?? r.runs ?? r.recurrence ?? r.n);
		const count = Math.max(0, Math.round(countRaw ?? (entryIds.length || toolUseIds.length || 0)));
		const distinctRaw = num(r.distinct);
		const distinct = distinctRaw !== null ? Math.max(0, Math.round(distinctRaw)) : null;
		const wallSecs = num(r.wall_secs ?? r.wallSecs ?? r.total_seconds ?? r.seconds ?? r.wall_s);
		const usd = num(r.usd ?? r.token_cost ?? r.tokenCost ?? r.cost_usd ?? r.costUsd);
		const inTok = num(r.input_tokens ?? r.inputTokens);
		const outTok = num(r.output_tokens ?? r.outputTokens);
		const tokens = num(r.tokens ?? r.total_tokens ?? r.totalTokens) ?? (inTok !== null || outTok !== null ? (inTok ?? 0) + (outTok ?? 0) : null);
		const fn = typeof r.fn === "string" && r.fn.trim() ? r.fn.trim() : null;
		const promoted = r.promoted === true || r.promoted === 1 || fn !== null;
		const sampleId = typeof (r.sample_id ?? r.sampleId) === "string" && String(r.sample_id ?? r.sampleId).trim()
			? String(r.sample_id ?? r.sampleId).trim()
			: null;
		const example = typeof (r.sample_cmd ?? r.example ?? r.sample) === "string" && String(r.sample_cmd ?? r.example ?? r.sample).trim()
			? String(r.sample_cmd ?? r.example ?? r.sample).trim()
			: null;

		const prev = byId.get(id);
		if (!prev) {
			byId.set(id, {
				id,
				kind,
				source,
				skeleton,
				sig,
				count,
				distinct,
				threads,
				threadCount,
				entryIds,
				toolUseIds,
				wallSecs: wallSecs !== null ? Math.max(0, wallSecs) : null,
				usd: usd !== null ? Math.max(0, usd) : null,
				tokens: tokens !== null ? Math.max(0, tokens) : null,
				promoted,
				fn,
				sampleId,
				example,
			});
		} else {
			prev.count += count;
			if (distinct !== null) prev.distinct = (prev.distinct ?? 0) + distinct;
			prev.threads = [...new Set([...prev.threads, ...threads])].sort((a, b) => a - b);
			prev.threadCount = Math.max(prev.threads.length, prev.threadCount, threadCount);
			prev.entryIds = [...new Set([...prev.entryIds, ...entryIds])].sort((a, b) => a - b);
			prev.toolUseIds = [...new Set([...prev.toolUseIds, ...toolUseIds])];
			if (wallSecs !== null) prev.wallSecs = (prev.wallSecs ?? 0) + Math.max(0, wallSecs);
			if (usd !== null) prev.usd = (prev.usd ?? 0) + Math.max(0, usd);
			if (tokens !== null) prev.tokens = (prev.tokens ?? 0) + Math.max(0, tokens);
			prev.promoted = prev.promoted || promoted;
			prev.fn = prev.fn ?? fn;
			prev.sampleId = prev.sampleId ?? sampleId;
			prev.example = prev.example ?? example;
		}
	}
	return [...byId.values()];
}

// Optional read-only enrichment from log.sqlite / telemetry.sqlite when blocks.py emits entryIds
// without pre-aggregated wall seconds or token USD. Preserves null when measurements are absent.
export function enrichClustersFromLog(
	clusters: FkitScriptCluster[],
	{ home = logHome() }: { home?: string } = {},
): FkitScriptCluster[] {
	const needEntries = clusters.some((c) => c.entryIds.length > 0 && (c.usd === null || c.tokens === null || c.threads.length === 0));
	const needTel = clusters.some((c) => c.entryIds.length > 0 && c.wallSecs === null);
	if (!needEntries && !needTel) return clusters;

	const logPath = join(home, "log.sqlite");
	const telPath = join(home, "telemetry.sqlite");
	const entryMeta = new Map<number, { thread: number | null; usd: number | null; tokens: number | null }>();
	const entryWall = new Map<number, number>();

	if (needEntries && existsSync(logPath)) {
		const allIds = [...new Set(clusters.flatMap((c) => c.entryIds))];
		if (allIds.length > 0) {
			const db = new DatabaseSync(logPath, { readOnly: true });
			try {
				const q = db.prepare(
					`WITH req AS (
						SELECT id, conversation_id, json_extract(record, '$.kind') kind, record
						FROM entries WHERE id IN (${allIds.map(() => "?").join(",")})
					),
					resolved AS (
						SELECT req.id orig_id, req.conversation_id thread,
							CASE WHEN req.kind = 'pi.tool-result' THEN (
								SELECT a.record FROM entries a
								WHERE a.conversation_id = req.conversation_id
									AND a.id < req.id
									AND json_extract(a.record, '$.kind') = 'pi.assistant'
								ORDER BY a.id DESC LIMIT 1
							) ELSE req.record END rec
						FROM req
					)
					SELECT orig_id id, thread,
						coalesce(json_extract(rec, '$.model[0].usage.cost.total'), json_extract(rec, '$.usage.cost.total')) usd,
						coalesce(json_extract(rec, '$.model[0].usage.input'), json_extract(rec, '$.usage.input')) in_tok,
						coalesce(json_extract(rec, '$.model[0].usage.output'), json_extract(rec, '$.usage.output')) out_tok,
						coalesce(json_extract(rec, '$.model[0].usage.cacheRead'), json_extract(rec, '$.usage.cacheRead')) cr_tok,
						coalesce(json_extract(rec, '$.model[0].usage.cacheWrite'), json_extract(rec, '$.usage.cacheWrite')) cw_tok
					FROM resolved`,
				);
				for (const r of q.all(...allIds) as Array<Record<string, unknown>>) {
					const id = Number(r.id);
					const thread = Number.isInteger(Number(r.thread)) && Number(r.thread) > 0 ? Number(r.thread) : null;
					const usd = num(r.usd);
					const tokParts = [num(r.in_tok), num(r.out_tok), num(r.cr_tok), num(r.cw_tok)].filter((x): x is number => x !== null);
					const tokens = tokParts.length > 0 ? tokParts.reduce((a, b) => a + b, 0) : null;
					entryMeta.set(id, { thread, usd, tokens });
				}
			} catch {
				// Best-effort read-only enrichment; leave unknowns untouched on schema mismatch.
			} finally {
				db.close();
			}
		}
	}

	if (needTel && existsSync(telPath)) {
		const allIds = [...new Set(clusters.flatMap((c) => c.entryIds))];
		if (allIds.length > 0) {
			const db = new DatabaseSync(telPath, { readOnly: true });
			try {
				const q = db.prepare(
					`SELECT cast(json_extract(attributes, '$."entry.id"') as integer) eid,
						sum(duration_us) / 1000000.0 secs
					FROM telemetry_spans
					WHERE name = 'pi.tool.execute'
						AND duration_us IS NOT NULL
						AND cast(json_extract(attributes, '$."entry.id"') as integer) IN (${allIds.map(() => "?").join(",")})
					GROUP BY eid`,
				);
				for (const r of q.all(...allIds) as Array<{ eid?: number; secs?: number }>) {
					const eid = Number(r.eid);
					const secs = num(r.secs);
					if (Number.isInteger(eid) && secs !== null && secs >= 0) entryWall.set(eid, secs);
				}
			} catch {
				// Leave wallSecs unknown when telemetry_spans lacks entry.id links.
			} finally {
				db.close();
			}
		}
	}

	return clusters.map((c) => {
		if (c.entryIds.length === 0) return c;
		let usd = c.usd;
		let tokens = c.tokens;
		let wallSecs = c.wallSecs;
		const threads = new Set(c.threads);

		if (usd === null || tokens === null || threads.size === 0) {
			let usdSum = 0;
			let usdSeen = false;
			let tokSum = 0;
			let tokSeen = false;
			for (const eid of c.entryIds) {
				const m = entryMeta.get(eid);
				if (!m) continue;
				if (m.thread !== null) threads.add(m.thread);
				if (m.usd !== null) {
					usdSum += m.usd;
					usdSeen = true;
				}
				if (m.tokens !== null) {
					tokSum += m.tokens;
					tokSeen = true;
				}
			}
			if (usd === null && usdSeen) usd = Math.round(usdSum * 1e6) / 1e6;
			if (tokens === null && tokSeen) tokens = tokSum;
		}
		if (wallSecs === null) {
			let wallSum = 0;
			let wallSeen = false;
			for (const eid of c.entryIds) {
				const s = entryWall.get(eid);
				if (s !== undefined) {
					wallSum += s;
					wallSeen = true;
				}
			}
			if (wallSeen) wallSecs = Math.round(wallSum * 100) / 100;
		}
		const sortedThreads = [...threads].sort((a, b) => a - b);
		return { ...c, threads: sortedThreads, threadCount: Math.max(c.threadCount, sortedThreads.length), wallSecs, usd, tokens };
	});
}

export function scorePromotionCandidate(c: FkitScriptCluster): PromotionCandidate {
	const threadCount = Math.max(c.threadCount, c.threads.length);
	const wall = c.wallSecs !== null ? Math.max(0, c.wallSecs) : 0;
	const usd = c.usd !== null ? Math.max(0, c.usd) : 0;
	const spreadBoost = 1 + 0.15 * Math.max(0, threadCount - 1);
	const score = Math.round(c.count * (1 + Math.log1p(wall)) * (1 + 4 * usd) * spreadBoost * 1000) / 1000;
	return {
		...c,
		threadCount,
		wallStatus: c.wallSecs !== null ? "measured" : "unknown",
		usdStatus: c.usd !== null ? "measured" : "unknown",
		score,
	};
}

export function rankPromotionCandidates(
	clusters: FkitScriptCluster[],
	{
		minCount = 3,
		minWallSecs = 0,
		minUsd = 0,
		limit = 10,
	}: { minCount?: number; minWallSecs?: number; minUsd?: number; limit?: number } = {},
): PromotionCandidate[] {
	return clusters
		.filter((c) => !c.promoted && !c.fn && c.count >= minCount)
		.map(scorePromotionCandidate)
		.filter((c) => (minWallSecs <= 0 || (c.wallSecs ?? 0) >= minWallSecs) && (minUsd <= 0 || (c.usd ?? 0) >= minUsd))
		.sort((a, b) => b.score - a.score || b.count - a.count || a.id.localeCompare(b.id))
		.slice(0, Math.max(0, limit));
}

// Per-cluster dedup, cooldown, cap, and stop condition so periodic checks never loop without new evidence.
export function selectPromotionAlerts(
	candidates: PromotionCandidate[],
	history: Record<string, PromotionHistoryEntry> = {},
	{
		now = Date.now(),
		cooldownMs = 7 * 86_400_000,
		growthFactor = 2,
		minDeltaUsd = 1.0,
		minDeltaWallSecs = 60,
		maxPerRun = 5,
	}: {
		now?: number;
		cooldownMs?: number;
		growthFactor?: number;
		minDeltaUsd?: number;
		minDeltaWallSecs?: number;
		maxPerRun?: number;
	} = {},
): PromotionAlertSelection {
	const selected: PromotionCandidate[] = [];
	const suppressed: Array<{ id: string; reason: "cooldown_unchanged" | "capped" }> = [];
	const nextHistory: Record<string, PromotionHistoryEntry> = { ...history };

	for (const c of candidates) {
		const prev = history[c.id];
		if (prev && now - prev.lastNotifiedAt < cooldownMs) {
			const grewCount = prev.count > 0 ? c.count >= prev.count * growthFactor : c.count > 0;
			const grewUsd = c.usd !== null && c.usd - (prev.usd ?? 0) >= minDeltaUsd;
			const grewWall = c.wallSecs !== null && c.wallSecs - (prev.wallSecs ?? 0) >= minDeltaWallSecs;
			if (!grewCount && !grewUsd && !grewWall) {
				suppressed.push({ id: c.id, reason: "cooldown_unchanged" });
				continue;
			}
		}
		if (selected.length >= maxPerRun) {
			suppressed.push({ id: c.id, reason: "capped" });
			continue;
		}
		selected.push(c);
		nextHistory[c.id] = {
			id: c.id,
			lastNotifiedAt: now,
			count: c.count,
			wallSecs: c.wallSecs,
			usd: c.usd,
		};
	}

	return {
		emit: selected.length > 0,
		reason: selected.length > 0 ? "new_or_grown_candidates" : "no_new_evidence",
		selected,
		suppressed,
		nextHistory,
	};
}

export function runFkScriptsJson({ fkBin = process.env.FK_BIN || "fk", args = ["scripts", "--json"] }: { fkBin?: string; args?: string[] } = {}): FkitScriptCluster[] {
	const out = execFileSync(fkBin, args, { encoding: "utf8", timeout: 30_000, maxBuffer: 32 << 20 });
	return parseFkitScripts(out);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const a = process.argv.slice(2);
	const opt = (flag: string) => (a.includes(flag) ? a[a.indexOf(flag) + 1] : undefined);
	const inputPath = opt("--input");
	const minCount = Number(opt("--min-count") ?? 3);
	const limit = Number(opt("--limit") ?? 10);
	const raw = a.includes("--run-fk")
		? runFkScriptsJson()
		: parseFkitScripts(readFileSync(inputPath && !a.includes("--stdin") ? inputPath : 0, "utf8"));
	const clusters = a.includes("--enrich") ? enrichClustersFromLog(raw) : raw;
	const ranked = rankPromotionCandidates(clusters, { minCount, limit });
	if (a.includes("--json")) {
		process.stdout.write(JSON.stringify({ candidates: ranked }, null, 2) + "\n");
	} else {
		console.table(
			ranked.map((c) => ({
				id: c.id,
				kind: c.kind,
				count: c.count,
				threads: c.threadCount,
				wall_s: c.wallSecs ?? "unknown",
				usd: c.usd !== null ? `$${c.usd.toFixed(4)}` : "unknown",
				score: c.score,
				skeleton: c.skeleton.slice(0, 64),
			})),
		);
	}
}
