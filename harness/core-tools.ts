// The native tools installed in Log's core extension. Construction only: no DB query or tool execution.
// The docs use this very same list with denied synthetic dependencies, never an installation.
import type { DatabaseSync } from "node:sqlite";
import { todoTool } from "../todos/todos.ts";
import { workerTool, type WorkerOptions } from "./worker.ts";
import { handoffTool } from "./handoff.ts";
import { historyTool } from "../memory/history.ts";
import { standingTool } from "../memory/standing.ts";
import { keysTool } from "../memory/keys.ts";
import { memoryTool } from "../memory/memtable.ts";
import { incidentTool } from "../memory/incident.ts";
import { sqlTool } from "./sql.ts";
import { tracepressTool } from "./tracepress.ts";

export function coreTools({ harness, home, keysDb, memDb, listenerTool, dbPath, recordPlan, worker = { live: () => false } }: {
	harness: () => any;
	home: string;
	keysDb: DatabaseSync;
	memDb: DatabaseSync;
	listenerTool: any;
	dbPath: string;
	worker?: WorkerOptions;
	recordPlan?: Parameters<typeof sqlTool>[0]["recordPlan"];
}) {
	return [
		todoTool, workerTool(home, worker), handoffTool(), historyTool({ harness }), standingTool({ harness, home }),
		keysTool({ db: keysDb }), memoryTool({ db: memDb }), incidentTool({ harness }),
		listenerTool, sqlTool({ defaultDb: dbPath, recordPlan }), tracepressTool(),
	];
}
