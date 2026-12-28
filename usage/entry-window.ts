import type { DatabaseSync } from "node:sqlite";
import { dayStartMs, localDay } from "../server/organs.ts";

// Entry IDs are append order, not event time. An import or a delayed timestamp
// can violate any fixed skew margin. Find the first possible member in ID order
// and leave the precise half-open predicate to the caller. No schema writes.
export function entryFloor(db: DatabaseSync, cutoff: number, schema: "main" | "l" = "main"): number {
	if (!Number.isFinite(cutoff)) return 0;
	const row = db.prepare(`SELECT id FROM ${schema}.entries
		WHERE json_extract(record, '$.model[0].timestamp') >= ?
		   OR json_extract(record, '$.data.at') >= ?
		ORDER BY id LIMIT 1`).get(cutoff, cutoff) as { id: number } | undefined;
	return row?.id ?? Number.MAX_SAFE_INTEGER;
}

// Use neighboring local midnights, including 23-hour and 25-hour days.
export const nextDayStart = (midnight: number) => dayStartMs(localDay(midnight + 36 * 3_600_000));
