import type { DatabaseSync } from "node:sqlite";
import { atlasMailSource } from "../explorer/atlas-mail.ts";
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
	const nodes = new Map(threads.map(id => [id, { id, said: 0, turns: 0, lastAt: null as number | null }]));
	const edges = new Map<string, { from: number; to: number; n: number }>();
	const included = (at: unknown): at is number => typeof at === "number" && Number.isSafeInteger(at)
		&& (!window || (at >= window.fromMs && at < window.toMs));
	let entries = 0, undated = 0;
	let earliestMs: number | null = null, latestMs: number | null = null;
	for (const row of rows) {
		// Explorer counts timestamped assistant rows as turns and log.user rows as said.
		// Both mail endpoints must be authorized before an edge is created or counted.
		const to = Number(row.thread);
		const node = nodes.get(to)!;
		if (row.role === "assistant" && included(row.modelAt)) {
			node.turns++;
			node.lastAt = Math.max(node.lastAt ?? row.modelAt, row.modelAt);
		}
		if (row.kind === "log.user" && included(row.dataAt)) node.said++;
		if (row.kind === "log.third" && included(row.dataAt) && typeof row.author === "string") {
			const from = atlasMailSource(row.author, root);
			if (from !== undefined && from !== to && nodes.has(from)) {
				const key = from + ">" + to;
				const edge = edges.get(key) ?? { from, to, n: 0 };
				edge.n++;
				edges.set(key, edge);
			}
		}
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
		atlas: { threads: [...nodes.values()], edges: [...edges.values()] },
		threads: [...groups].map(([thread, counts]) => ({ thread, ...counts })),
		...(more && { before: rows.at(-1)!.id }),
	};
}
