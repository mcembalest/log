// Report the live release, session status and event-loop delays on GET /api/health.
import type { ServerResponse } from "node:http";
import { health } from "./heal.ts";
import { hostCapacity } from "../workers/capacity.ts";
import { detectWorkerOrphans, type DetectOrphansOptions } from "../workers/process-tree.ts";
import { releaseIdentity } from "./release.ts";

// Record event-loop stalls without collecting request bodies, filenames or user identifiers.
let lastTick = performance.now();
const stalls = { count: 0, lastAt: 0, lastMs: 0, maxMs: 0 };
setInterval(() => {
	const now = performance.now();
	const lag = Math.round(now - lastTick - 250);
	lastTick = now;
	if (lag < 250) return;
	stalls.count++;
	stalls.lastAt = Date.now();
	stalls.lastMs = lag;
	stalls.maxMs = Math.max(lag, stalls.maxMs);
	if (lag >= 1000) console.warn(`log: event loop delayed ${lag} ms at ${new Date(stalls.lastAt).toISOString()}`);
}, 250).unref();

type HealthInput = Parameters<typeof health>[1] & {
	dir: string;
	home: string;
	build?: string;
	plugins: { failed(): unknown[]; names(): string[] };
	orphans?: DetectOrphansOptions;
};

export function serveHealth(res: ServerResponse, {dir, home, build, startedAt, failure, plugins, orphans}: HealthInput) {
	const release = releaseIdentity(dir, home, build);
	const headers = { "content-type": "application/json", "cache-control": "no-store" };
	if (release.metadataUnavailable) {
		res.writeHead(503, { ...headers, "retry-after": "1" });
		return res.end(JSON.stringify({ ok: false, pid: process.pid, release, stalls }));
	}
	const h = health(home, { startedAt, failure });
	const failed = plugins.failed();
	res.writeHead(h.ok ? 200 : 503, headers);
	return res.end(JSON.stringify({ ...h, release, stalls, capacity: hostCapacity(home), orphans: detectWorkerOrphans(home, orphans), plugins: plugins.names(), ...(failed.length ? { pluginsFailed: failed } : {}) }));
}
