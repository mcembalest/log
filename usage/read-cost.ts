// Read-only cost inputs. Keep the parsed session cache in one reader, and leave
// accounting, alerts, acknowledgements and all database writes with the owner.
import { parentPort, Worker, workerData } from "node:worker_threads";
import type { readAll } from "./costhistory.ts";
import type { readJobs, jobCosts, readLog, createBriefReader } from "./cost-items.ts";

type Input = { dbPath: string; telemetryPath: string; jobsDir: string; claudeRoot: string };
export type Snapshot = { history: ReturnType<typeof readAll>; log: ReturnType<typeof readLog>; briefRefs: Map<string, number[]>; jobs: ReturnType<typeof readJobs>; jobCost: ReturnType<typeof jobCosts> };

if (parentPort && workerData?.logCostReader) {
	const port = parentPort;
	let briefs: ReturnType<typeof createBriefReader> | undefined;
	port.on("message", async (paths: Input) => {
		try {
			const { readAll } = await import("./costhistory.ts");
			const { readJobs, jobCosts, readLog, createBriefReader } = await import("./cost-items.ts");
			const jobs = readJobs(paths.jobsDir);
			const log = readLog(paths.dbPath);
			briefs ??= createBriefReader();
			port.postMessage({ history: readAll(paths), jobs, log, briefRefs: briefs(jobs, log), jobCost: jobCosts(jobs, paths) });
		} catch (e) {
			port.postMessage({ error: String(e) });
		}
	});
}

export function createCostReader(paths: Input) {
	let worker: Worker | undefined;
	let pending: Promise<Snapshot> | undefined;
	async function read(): Promise<Snapshot> {
		const w = worker ??= new Worker(new URL("./read-cost.ts", import.meta.url), { workerData: { logCostReader: true } });
		const { promise, resolve, reject } = Promise.withResolvers<Snapshot>();
		const exit = () => reject(new Error("Cost reader exited"));
		const receive = (result: Snapshot | { error: string }) => "error" in result ? reject(new Error(result.error)) : resolve(result);
		const timer = setTimeout(() => reject(new Error("Cost reader timed out")), 90_000);
		w.ref();
		w.once("message", receive);
		w.once("error", reject);
		w.once("exit", exit);
		try {
			w.postMessage(paths);
			return await promise;
		} catch (error) {
			worker = undefined;
			void w.terminate();
			throw error;
		} finally {
			clearTimeout(timer);
			w.off("message", receive);
			w.off("error", reject);
			w.off("exit", exit);
			w.unref();
		}
	}
	return () => pending ??= read().finally(() => { pending = undefined; });
}
