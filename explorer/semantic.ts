// GET /api/explorer/semantic?thread=ID: one thread's path through meaning, for the explorer's Meaning view.
// The work runs in a worker thread (./semantic-work.ts); this keeps the local
// embedding model up only while it is needed, caches each thread's result until a new turn arrives, and every 15
// minutes embeds new turns of the threads already seen, so a view opens on fresh data.
import { Worker } from "node:worker_threads";
import { spawn, execFile } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const PORT = 8091;
const LLAMA = "/opt/homebrew/bin/llama-server";
const ARGS = ["-hf", "nomic-ai/nomic-embed-text-v1.5-GGUF:Q8_0", "--embedding", "--pooling", "mean", "-np", "1", "-c", "8192", "-b", "8192", "-ub", "8192", "--port", String(PORT), "--host", "127.0.0.1"];
const IDLE = 10 * 60e3;
const KINDS = "('log.user','log.third','pi.assistant')";

let idleTimer: ReturnType<typeof setTimeout> | undefined;
const healthy = () => fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false);
async function server() {
	clearTimeout(idleTimer);
	if (!(await healthy())) {
		spawn(LLAMA, ARGS, { detached: true, stdio: "ignore" }).unref();
		for (let i = 0; i < 90 && !(await healthy()); i++) await new Promise((ok) => setTimeout(ok, 1000));
	}
}
const idle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => execFile("pkill", ["-f", `llama-server.*--port ${PORT}`], () => {}), IDLE); idleTimer.unref(); };

type ChartEntry = { last: number; data: any };
type SemanticJob = { done: number; total: number; promise: Promise<any> };
const cache = new Map<number, ChartEntry>(); // thread → { last, data }
// The last chart drawn for each thread is also kept on disk beside the store, so a restart answers at once (marked
// stale while the new turns are placed) instead of reading the thread from nothing.
const chartFile = (storePath: string, thread: number) => join(dirname(storePath), "semantic-charts", `${thread}.json`);
const kept = (storePath: string, thread: number): ChartEntry | undefined => {
	try { return JSON.parse(readFileSync(chartFile(storePath, thread), "utf8")); } catch { return undefined; }
};
const keep = (storePath: string, thread: number, entry: ChartEntry) => {
	try { mkdirSync(dirname(chartFile(storePath, thread)), { recursive: true }); writeFileSync(chartFile(storePath, thread), JSON.stringify(entry)); } catch {}
};
const running = new Map<number, SemanticJob>(); // thread → { done, total, promise }

function run({ dbPath, storePath, thread, compute }: { dbPath: string; storePath: string; thread: number; compute: boolean }): SemanticJob {
	const prev = running.get(thread);
	if (prev) return prev;
	const job = { done: 0, total: 0 } as SemanticJob;
	job.promise = new Promise((ok, fail) => {
		const w = new Worker(new URL("./semantic-work.ts", import.meta.url), { workerData: { dbPath, storePath, thread, port: PORT, compute } });
		w.on("message", async (m: any) => {
			if (m.type === "server") { await server(); w.postMessage("ready"); }
			else if (m.type === "progress") Object.assign(job, m);
			else if (m.type === "result") { if (compute) { const entry = { last: m.data.last, data: m.data }; cache.set(thread, entry); keep(storePath, thread, entry); } ok(m.data); }
		});
		w.on("error", fail);
		w.on("exit", () => { running.delete(thread); idle(); fail(new Error("semantic worker exited")); });
	});
	job.promise.catch((e: Error) => console.log("log: semantic", thread, e.message));
	running.set(thread, job);
	return job;
}

const lastTurn = (dbPath: string, thread: number) => {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try { return Number((db.prepare(`select max(id) m from entries where conversation_id = ? and json_extract(record,'$.kind') in ${KINDS}`).get(thread) as { m?: number } | undefined)?.m ?? 0); } finally { db.close(); }
};

export async function semantic({ dbPath, storePath, thread }: { dbPath: string; storePath: string; thread: number }) {
	let hit = cache.get(thread);
	if (!hit) { hit = kept(storePath, thread); if (hit) cache.set(thread, hit); }
	if (hit && !running.has(thread) && hit.last >= lastTurn(dbPath, thread)) return hit.data;
	// A chart already drawn answers at once, marked stale, while the new turns are placed behind it; the view asks
	// again for the fresh one.
	if (hit?.data) {
		if (!running.has(thread)) run({ dbPath, storePath, thread, compute: true });
		return { ...hit.data, stale: true };
	}
	const job = run({ dbPath, storePath, thread, compute: true });
	const done = await Promise.race([job.promise.catch(() => undefined), new Promise((ok) => setTimeout(ok, 4000))]);
	if (done) return done;
	return hit?.data ? { ...hit.data, embedding: { done: job.done, total: job.total } } : { thread, embedding: { done: job.done, total: job.total } };
}

// Keep the threads already seen up to date (embeddings only; the picture is computed when it is opened).
export function keepFresh({ dbPath, storePath }: { dbPath: string; storePath: string }) {
	setInterval(() => {
		if (!existsSync(storePath)) return;
		const db = new DatabaseSync(storePath, { readOnly: true });
		const threads = (db.prepare("select distinct thread from vec").all() as { thread: number }[]).map((r) => Number(r.thread));
		db.close();
		(async () => { for (const thread of threads) await run({ dbPath, storePath, thread, compute: false }).promise.catch(() => {}); })();
	}, 15 * 60e3).unref();
}
