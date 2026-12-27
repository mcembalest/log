import type { DatabaseSync } from "node:sqlite";
import { threadTraffic } from "../explorer/traffic.ts";
import { MCP_BY } from "./mcp-mail.ts";

const counters = () => ({
	userMessages: 0, mcpMessages: 0, otherThirdPartyMessages: 0, assistantCalls: 0,
	tokenReports: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
	costReports: 0, recordedUsd: null as number | null,
});
const tokens = ["input", "output", "cacheRead", "cacheWrite"] as const;

// Use the same Pi entry fields as usage/overview.ts, without reading its global rollups.
// Bound the page *after* authorization. Count physically owned entries once, even for forks.
export function usageSummary(db: DatabaseSync, root: number, threads: number[],
	{ before, window }: { before?: number; window?: { fromMs: number; toMs: number } }) {
	if (!threads.length || (window && window.fromMs >= window.toMs)) throw Error("Unavailable");
	const limit = 500;
	const rows = db.prepare(`
		WITH page AS MATERIALIZED (
			SELECT id, conversation_id FROM entries
			WHERE conversation_id IN (${threads.map(() => "?").join(",")}) AND id < ?
			ORDER BY id DESC LIMIT ?
		)
		SELECT p.id, p.conversation_id AS thread, json_extract(e.record, '$.kind') AS kind,
			json_extract(e.record, '$.data.by') AS author,
			json_extract(e.record, '$.model[0].role') AS role,
			json_extract(e.record, '$.model[0].timestamp') AS modelAt,
			json_extract(e.record, '$.data.at') AS dataAt,
			e.record -> '$.model[0].usage' AS usage,
			coalesce(json_extract(e.record, '$.model[0].timestamp'), json_extract(e.record, '$.data.at'), json_extract(e.record, '$.at')) AS at
		FROM page p JOIN entries e ON e.id = p.id ORDER BY p.id DESC
	`).all(...threads, before ?? Number.MAX_SAFE_INTEGER, limit + 1);
	const more = rows.length > limit;
	if (more) rows.pop();
	const total = counters();
	const groups = new Map(threads.map(id => [id, counters()]));
	const traffic = threadTraffic(root, threads);
	const included = (at: unknown): at is number => typeof at === "number" && Number.isSafeInteger(at)
		&& (!window || (at >= window.fromMs && at < window.toMs));
	let entries = 0, undated = 0;
	let earliestMs: number | null = null, latestMs: number | null = null;
	for (const row of rows) {
		const to = Number(row.thread);
		if (row.role === "assistant" && included(row.modelAt)) traffic.assistant(to, row.modelAt);
		if (included(row.dataAt)) traffic.input(to, row.kind, row.author);
		if (typeof row.at === "number" && Number.isSafeInteger(row.at)) {
			if (!included(row.at)) continue;
			earliestMs = Math.min(earliestMs ?? row.at, row.at);
			latestMs = Math.max(latestMs ?? row.at, row.at);
		} else {
			undated++;
			if (window) continue;
		}
		entries++;
		const u = typeof row.usage === "string" ? JSON.parse(row.usage) : null;
		for (const c of [total, groups.get(to)!]) {
			if (row.kind === "log.user" || row.kind === "pi.user") c.userMessages++;
			if (row.kind === "log.third") {
				if (typeof row.author === "string" && MCP_BY.test(row.author)) c.mcpMessages++;
				else c.otherThirdPartyMessages++;
			}
			if (row.kind !== "pi.assistant") continue;
			c.assistantCalls++;
			if (tokens.every(k => Number.isSafeInteger(u?.[k]) && u[k] >= 0)) {
				c.tokenReports++;
				for (const k of tokens) c[k] += u[k];
			}
			const usd = u?.cost?.total;
			if (Number.isFinite(usd) && usd >= 0) {
				c.costReports++;
				c.recordedUsd = (c.recordedUsd ?? 0) + usd;
			}
		}
	}
	return {
		scanned: rows.length, entries, undated, earliestMs, latestMs, total,
		edges: [...traffic.edges.values()],
		threads: [...groups].map(([thread, counts]) => ({ thread, ...counts, ...traffic.threads.get(thread)! })),
		...(more && { before: rows.at(-1)!.id }),
	};
}
