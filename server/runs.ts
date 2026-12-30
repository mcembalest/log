// Runs: one row per piece of work in log.sqlite (docs/threads.md, "one record type, a run"). A worker job is a run
// today; a thread's turn joins it with the rebuild. The job record file stays the writer's truth until every reader
// moves here: jobs-store writes each record through to its row (record: the whole record as JSON).
//
//   runs(id, kind, thread, todo, place, status, started, ended, cost, result, checks, record, at, parent)
//   place: "container" | "mac"; checks: JSON list of the commits it landed or named; parent: the run it continued or
//   replaced. Every attempt stays a row, failed and replaced too: the archive a self-improving loop samples from
//   (Darwin Gödel Machine, arXiv 2505.22954, main 12-07). Nothing prunes it.
import { existsSync } from "node:fs";
import { stateDb } from "./state.ts";
import { logHome } from "./places.ts";

const ready = new Set<string>();
const db = (home: string) => {
	const d = stateDb(home);
	if (!ready.has(home)) {
		d.exec(`CREATE TABLE IF NOT EXISTS runs (
			id TEXT PRIMARY KEY, kind TEXT NOT NULL, thread TEXT, todo TEXT, place TEXT, status TEXT,
			started INTEGER, ended INTEGER, cost REAL, result TEXT, checks TEXT, record TEXT NOT NULL, at INTEGER NOT NULL)`);
		for (const col of ["parent", "depends_on", "stale_by"]) {
			if (!d.prepare("SELECT 1 FROM pragma_table_info('runs') WHERE name = ?").get(col)) {
				try {
					d.exec(`ALTER TABLE runs ADD COLUMN ${col} TEXT`);
				} catch (e: unknown) {
					if (!/duplicate column name/i.test(e instanceof Error ? e.message : String(e))) throw e;
				}
			}
		}
		ready.add(home);
	}
	return d;
};

// Health and job_status require the schema even before the first worker sweep.
export function ensureRuns(home: string) {
	db(home);
}

// Opt in once, before serving job polls. Separate Rex processes also write runs, including
// direct SQL claims and replacements. Capture only the status edge in the writer's transaction.
// The triggers persist across listener downtime. No backfill from mutable current state.
export function enableJobHistory(home: string) {
	const d = db(home);
	// Existing thread polls cover job_status. Without a thread only a direct agent
	// job eligible for job_receipt by ID may enter the owner's feed.
	const receipt = `NEW.kind IN ('run','job') AND NEW.status IS NOT NULL AND NEW.id IS NOT NULL
		AND CASE WHEN NEW.thread IS NOT NULL THEN
			CAST(NEW.thread AS INTEGER) BETWEEN 1 AND 9007199254740991 AND CAST(CAST(NEW.thread AS INTEGER) AS TEXT)=NEW.thread
		WHEN NEW.kind='run' AND json_valid(NEW.record) THEN
			json_extract(NEW.record,'$.runner')='structured' AND json_extract(NEW.record,'$.kind')='agent'
			AND substr(json_extract(NEW.record,'$.via'),1,4)='mcp:' ELSE 0 END
		BEGIN
			INSERT INTO run_status_changes(thread,seq,marker,job_id,status,at,owner_seq)
			SELECT coalesce(NEW.thread,''), coalesce(max(seq),0)+1, (random() & 4503599627370495)+1, NEW.id, NEW.status, NEW.at,
				(SELECT coalesce(max(owner_seq),0)+1 FROM run_status_changes)
			FROM run_status_changes WHERE thread=coalesce(NEW.thread,'');
		END;`;
	// Each thread owns its counter. A persisted random marker distinguishes a reused sequence after restore.
	// The empty key cannot be requested as a thread. Never expose owner_seq in a scoped page.
	d.exec("BEGIN IMMEDIATE");
	try {
		d.exec(`CREATE TABLE IF NOT EXISTS run_status_changes (
			thread TEXT NOT NULL, seq INTEGER NOT NULL, marker INTEGER NOT NULL,
			job_id TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL, owner_seq INTEGER,
			PRIMARY KEY(thread,seq)) WITHOUT ROWID`);
		// Old per-thread markers remain valid. Earlier changes have no recoverable
		// cross-thread order, so global history begins with the first new receipt.
		if (!d.prepare("SELECT 1 FROM pragma_table_info('run_status_changes') WHERE name='owner_seq'").get()) {
			d.exec(`ALTER TABLE run_status_changes ADD COLUMN owner_seq INTEGER;
				DROP TRIGGER IF EXISTS run_status_insert;
				DROP TRIGGER IF EXISTS run_status_update`);
		}
		d.exec(`CREATE UNIQUE INDEX IF NOT EXISTS run_status_order ON run_status_changes(owner_seq);
			CREATE TRIGGER IF NOT EXISTS run_status_insert AFTER INSERT ON runs WHEN ${receipt}
			CREATE TRIGGER IF NOT EXISTS run_status_update AFTER UPDATE OF status,thread,kind ON runs
			WHEN (OLD.status IS NOT NEW.status OR OLD.thread IS NOT NEW.thread OR OLD.kind NOT IN ('run','job'))
			AND ${receipt}`);
		d.exec("COMMIT");
	} catch (error) {
		d.exec("ROLLBACK");
		throw error;
	}
}

// parent: what the record continues, else what an earlier row's replacedBy names, kept once known.
const UPSERT = `INSERT INTO runs (id, kind, thread, todo, place, status, started, ended, cost, result, checks, record, at, parent, depends_on)
	VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
	ON CONFLICT(id) DO UPDATE SET kind = ?2, thread = ?3, todo = ?4, place = ?5, status = ?6, started = ?7, ended = ?8, cost = ?9,
		result = ?10, checks = ?11, record = ?12, at = ?13, parent = coalesce(?14, parent), depends_on = coalesce(?15, depends_on)`;
const CHILD = "UPDATE runs SET parent = coalesce(parent, ?1) WHERE id = ?2";
const row = (j: any) => [
	String(j.id),
	j.runner === "structured" ? "run" : "job",
	j.from == null ? null : String(j.from),
	j.todo ?? null,
	j.contained ? "container" : "mac",
	j.outcome ?? null,
	j.set ?? j.start ?? null,
	j.closed ?? null,
	typeof j.usage?.cost === "number" ? j.usage.cost : null,
	j.result ?? null,
	JSON.stringify([...new Set([j.landed?.commit, ...(j.commits ?? [])].filter(Boolean))]),
	JSON.stringify(j),
	Date.now(),
	j.parent ?? j.continues ?? null,
	Array.isArray(j.dependsOn) && j.dependsOn.length ? JSON.stringify(j.dependsOn) : null,
];
const link = (d: ReturnType<typeof stateDb>, j: any) => j.replacedBy?.job && d.prepare(CHILD).run(String(j.id), String(j.replacedBy.job));

// A job record's run row. Quiet where log.sqlite isn't (inside a container).
export const putJobRun = (job: any, home = logHome()): boolean => {
	if (!existsSync(`${home}/log.sqlite`)) return false;
	const d = db(home);
	d.prepare(UPSERT).run(...row(job));
	link(d, job);
	return true;
};
const parseRow = (r: any) => {
	if (!r) return undefined;
	let record: any;
	try {
		record = JSON.parse(r.record);
	} catch {}
	return {
		id: r.id,
		kind: r.kind,
		thread: r.thread ?? undefined,
		todo: r.todo ?? undefined,
		place: r.place ?? undefined,
		status: r.status ?? undefined,
		started: r.started ?? undefined,
		ended: r.ended ?? undefined,
		cost: r.cost ?? undefined,
		result: r.result ?? undefined,
		checks: r.checks ? JSON.parse(r.checks) : [],
		parent: r.parent ?? undefined,
		dependsOn: r.depends_on ? JSON.parse(r.depends_on) : [],
		at: r.at,
		record,
	};
};
export const readRun = (id: string, home = logHome()) => {
	if (!existsSync(`${home}/log.sqlite`)) return undefined;
	return parseRow(db(home).prepare("SELECT * FROM runs WHERE id = ?1").get(id));
};
export const listRuns = (home = logHome(), { limit = 50, kind, status }: { limit?: number; kind?: string; status?: string } = {}) => {
	if (!existsSync(`${home}/log.sqlite`)) return [];
	const where: string[] = [];
	const params: any[] = [];
	if (kind) {
		where.push(`kind = ?${params.length + 1}`);
		params.push(kind);
	}
	if (status) {
		where.push(`status = ?${params.length + 1}`);
		params.push(status);
	}
	const sql = `SELECT * FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY COALESCE(started, at) DESC LIMIT ?${params.length + 1}`;
	params.push(Math.max(1, Math.min(500, limit)));
	return db(home).prepare(sql).all(...params).map(parseRow).filter((x: ReturnType<typeof parseRow>): x is NonNullable<ReturnType<typeof parseRow>> => x !== undefined);
};

/** What a direct submission (server/mcp-jobs.ts) must hold when it registers. Checked in the registering transaction, so
 * two requests at once can't both pass. */
export interface AdmitGuard {
	/** When set, no other job of this todo may be in flight, except the ones this job waits for. */
	todo?: string;
	/** Optional comparison independent of the in-flight exception for parallel and dependent work. */
	observed?: { thread: string; todo: string; id: string | null };
	except: string[];
	/** The submitting app, and how many jobs it may have in flight. No number, no cap. */
	via: string;
	maxActive?: number;
}
export class LatestJobConflict extends Error {
	readonly latestJob: string | null;
	constructor(id: string | null) {
		super(`conflict: latest job changed (latestJob=${id ?? "null"})`);
		this.latestJob = id;
	}
}
const IN_FLIGHT = "kind = 'run' AND status IN ('waiting','queued','running','asking')";
const checkAdmit = (d: ReturnType<typeof stateDb>, g: AdmitGuard) => {
	if (g.observed) {
		// Same transaction as registration, after nonce replay. UPSERT preserves insertion order
		// across settlement, retries of the same run and late updates to an older run.
		const { thread, todo, id } = g.observed;
		const latest = d.prepare("SELECT id FROM runs WHERE kind='run' AND thread=? AND todo=? ORDER BY rowid DESC LIMIT 1")
			.get(thread, todo) as { id: string } | undefined;
		if ((latest?.id ?? null) !== id) throw new LatestJobConflict(latest?.id ?? null);
	}
	const busy = g.todo === undefined ? undefined : (d.prepare(`SELECT id FROM runs WHERE ${IN_FLIGHT} AND todo = ? ORDER BY started`).all(g.todo) as { id: string }[])
		.find((r) => !g.except.includes(r.id));
	if (busy) throw new Error(`conflict: todo ${g.todo} already has job ${busy.id}`);
	if (g.maxActive === undefined) return;
	const { n } = d.prepare(`SELECT count(*) AS n FROM runs WHERE ${IN_FLIGHT} AND json_extract(record, '$.via') = ?`).get(g.via) as { n: number };
	if (n >= g.maxActive) throw new Error(`conflict: ${n} of this app's jobs are in flight (limit ${g.maxActive})`);
};

const KEYED = "SELECT record FROM runs WHERE kind = 'run' AND json_extract(record, '$.requestKey') = ?";
/** The job a key names, whichever thread asked. For keys that carry their own scope, as an MCP app's do. */
export const findKeyedRun = (key: string, home: string): unknown => {
	if (!existsSync(`${home}/log.sqlite`)) return undefined;
	const hit = db(home).prepare(`${KEYED} LIMIT 1`).get(key) as { record: string } | undefined;
	return hit && JSON.parse(hit.record);
};

// Serialize a keyed submission across independent Rex processes. The key belongs
// to the requesting thread (with a guard, to the app) and survives a lost response or a completed job.
export function registerWaiting<T extends { id: string; from?: string; requestKey?: string }>(
	job: T, save: (job: T) => unknown, home: string, guard?: AdmitGuard,
): T {
	const d = db(home);
	d.exec("BEGIN IMMEDIATE");
	try {
		const hit = job.requestKey && (guard
			? d.prepare(`${KEYED} LIMIT 1`).get(job.requestKey)
			: d.prepare(`${KEYED} AND thread IS ? LIMIT 1`).get(job.requestKey, job.from ?? null)) as { record: string } | undefined;
		if (!hit) {
			if (guard) checkAdmit(d, guard);
			save(job);
			if (!d.prepare("SELECT 1 FROM runs WHERE id = ?").get(job.id)) throw new Error("Job registration failed");
		}
		d.exec("COMMIT");
		return hit ? JSON.parse(hit.record) : job;
	} catch (error) {
		d.exec("ROLLBACK");
		throw error;
	}
}

// The oldest ready jobs are considered first. An unmet dependency holds no CPU slot.
export function waitingRuns(home: string): string[] {
	return db(home).prepare("SELECT id FROM runs WHERE kind='run' AND status='waiting' ORDER BY started, rowid").all().map((r: {id:string}) => r.id);
}

// Capacity and ownership change in the same SQLite statement. Queued includes
// the gap between claiming the job and its runner actually starting.
export function claimWaiting(id: string, heavy: boolean, home: string): boolean {
	return db(home).prepare(`UPDATE runs SET status='queued', at=? WHERE id=? AND status='waiting' AND stale_by IS NULL
		AND (?=0 OR NOT EXISTS (
			SELECT 1 FROM runs WHERE kind='run' AND status IN ('queued','running') AND json_extract(record,'$.heavy')=1
		))`).run(Date.now(), id, Number(heavy)).changes === 1;
}

// Monotonically mark a run stale in SQLite (survives concurrent progress writes from an in-flight runner).
export function markRunStale(id: string, by: string, home: string): boolean {
	if (!existsSync(`${home}/log.sqlite`)) return false;
	const d = db(home);
	return d.prepare("UPDATE runs SET stale_by = coalesce(stale_by, ?1) WHERE id = ?2").run(by, id).changes === 1;
}

// Atomically supersede earlier unsettled runs in the same (thread, lane) or explicitly named by `supersedes`.
export function supersedeLane(
	next: { id: string; from?: string; lane?: string; supersedes?: string },
	home: string,
): Array<{ id: string; status: string }> {
	if (!next.lane && !next.supersedes) return [];
	const d = db(home);
	d.exec("BEGIN IMMEDIATE");
	try {
		const hits = new Map<string, string>();
		if (next.supersedes && next.supersedes !== next.id) {
			const r = d
				.prepare("SELECT id, status FROM runs WHERE id = ?1 AND kind = 'run' AND status IN ('waiting','queued','running','asking')")
				.get(next.supersedes) as { id: string; status: string } | undefined;
			if (r) hits.set(r.id, r.status);
		}
		if (next.lane) {
			const rows = d
				.prepare(
					"SELECT id, status FROM runs WHERE kind = 'run' AND id <> ?1 AND thread IS ?2 AND json_extract(record, '$.lane') = ?3 AND status IN ('waiting','queued','running','asking')",
				)
				.all(next.id, next.from ?? null, next.lane) as Array<{ id: string; status: string }>;
			for (const r of rows) hits.set(r.id, r.status);
		}
		const out: Array<{ id: string; status: string }> = [];
		const now = Date.now();
		for (const [id, status] of hits) {
			d.prepare("UPDATE runs SET stale_by = coalesce(stale_by, ?1), at = ?2 WHERE id = ?3").run(next.id, now, id);
			if (status === "waiting") {
				d.prepare("UPDATE runs SET status = 'replaced', at = ?1 WHERE id = ?2 AND status = 'waiting'").run(now, id);
			}
			out.push({ id, status });
		}
		d.exec("COMMIT");
		return out;
	} catch (error) {
		d.exec("ROLLBACK");
		throw error;
	}
}

export function runStaleState(id: string, home: string): { stale: boolean; by?: string; outcome?: "replaced" | "stopped" } {
	if (!existsSync(`${home}/log.sqlite`)) return { stale: false };
	const r = db(home).prepare("SELECT status, stale_by FROM runs WHERE id = ?1").get(id) as { status?: string; stale_by?: string | null } | undefined;
	if (!r) return { stale: false };
	if (r.stale_by) {
		return { stale: true, by: r.stale_by, outcome: r.stale_by === "cancelled" ? "stopped" : "replaced" };
	}
	if (r.status === "stopped" || r.status === "replaced") {
		return { stale: true, outcome: r.status };
	}
	return { stale: false };
}

// Atomic pre-publish check: blocks stale or cancelled work before it writes a final output or settles DONE.
export function claimPublish(id: string, home: string): { ok: boolean; by?: string; outcome?: "replaced" | "stopped" } {
	if (!existsSync(`${home}/log.sqlite`)) return { ok: true };
	const d = db(home);
	d.exec("BEGIN IMMEDIATE");
	try {
		const r = d.prepare("SELECT status, stale_by FROM runs WHERE id = ?1").get(id) as { status?: string; stale_by?: string | null } | undefined;
		if (r?.stale_by) {
			d.exec("COMMIT");
			return { ok: false, by: r.stale_by, outcome: r.stale_by === "cancelled" ? "stopped" : "replaced" };
		}
		if (r?.status === "stopped" || r?.status === "replaced") {
			d.exec("COMMIT");
			return { ok: false, outcome: r.status };
		}
		d.exec("COMMIT");
		return { ok: true };
	} catch (error) {
		d.exec("ROLLBACK");
		throw error;
	}
}

export function findValidatedCheckpoints(checkpointPath: string, inputsHash: string | undefined, home: string): any[] {
	if (!existsSync(`${home}/log.sqlite`)) return [];
	const rows = db(home)
		.prepare(
			`SELECT record FROM runs
			 WHERE kind = 'run' AND status IN ('DONE', 'VERIFIED')
			   AND json_extract(record, '$.checkpoint.path') = ?1
			   AND json_extract(record, '$.checkpoint.valid') = 1
			   AND (?2 IS NULL OR json_extract(record, '$.checkpoint.inputsHash') = ?2)
			 ORDER BY COALESCE(ended, at) DESC LIMIT 5`,
		)
		.all(checkpointPath, inputsHash ?? null) as Array<{ record: string }>;
	return rows.flatMap((r) => {
		try {
			return [JSON.parse(r.record)];
		} catch {
			return [];
		}
	});
}

// Shared lifecycle predicate for runs still in flight or awaiting delivery/reply:
// waiting/queued/running, open asking jobs, or finished runs not yet told to their owner (excluding replaced).
export const ACTIVE_RUN_WHERE = `kind = 'run' AND coalesce(status, '') <> 'replaced' AND (
	status IN ('waiting', 'queued', 'running')
	OR (status = 'asking' AND json_extract(record, '$.closed') IS NULL)
	OR (json_extract(record, '$.end') IS NOT NULL AND json_extract(record, '$.end') IS NOT json_extract(record, '$.told'))
)`;

export interface QueuedRunSteer {
	text: string;
	at: number;
}

const STEER_STORE = "run_steer";

// Atomically append a mid-flight steer message for a running/queued worker (survives concurrent store.write(job)).
export function queueRunSteer(id: string, text: string, home = logHome()): { count: number; at: number } {
	const d = db(home);
	const at = Date.now();
	d.exec("BEGIN IMMEDIATE");
	try {
		const row = d
			.prepare("SELECT value FROM log_state WHERE store = ?1 AND key = ?2")
			.get(STEER_STORE, id) as { value?: string } | undefined;
		let items: QueuedRunSteer[] = [];
		if (row?.value) {
			try {
				const parsed = JSON.parse(row.value);
				if (Array.isArray(parsed)) items = parsed;
			} catch {}
		}
		items.push({ text, at });
		d.prepare(
			"INSERT INTO log_state (store, key, value, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(store, key) DO UPDATE SET value = excluded.value, at = excluded.at",
		).run(STEER_STORE, id, JSON.stringify(items), at);
		d.exec("COMMIT");
		return { count: items.length, at };
	} catch (error) {
		d.exec("ROLLBACK");
		throw error;
	}
}

export function peekRunSteers(id: string, home = logHome()): QueuedRunSteer[] {
	if (!existsSync(`${home}/log.sqlite`)) return [];
	const row = db(home)
		.prepare("SELECT value FROM log_state WHERE store = ?1 AND key = ?2")
		.get(STEER_STORE, id) as { value?: string } | undefined;
	if (!row?.value) return [];
	try {
		const parsed = JSON.parse(row.value);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

export function takeRunSteers(id: string, home = logHome()): QueuedRunSteer[] {
	if (!existsSync(`${home}/log.sqlite`)) return [];
	const d = db(home);
	d.exec("BEGIN IMMEDIATE");
	try {
		const row = d
			.prepare("SELECT value FROM log_state WHERE store = ?1 AND key = ?2")
			.get(STEER_STORE, id) as { value?: string } | undefined;
		let items: QueuedRunSteer[] = [];
		if (row?.value) {
			try {
				const parsed = JSON.parse(row.value);
				if (Array.isArray(parsed)) items = parsed;
			} catch {}
			d.prepare("DELETE FROM log_state WHERE store = ?1 AND key = ?2").run(STEER_STORE, id);
		}
		d.exec("COMMIT");
		return items;
	} catch (error) {
		d.exec("ROLLBACK");
		throw error;
	}
}

// The jobs the server's sweep looks at: not ended yet, or ended and its thread not told.
export const unsettledRuns = (home = logHome()): string[] =>
	db(home)
		.prepare("SELECT id FROM runs WHERE kind = 'run' AND status <> 'waiting' AND json_extract(record, '$.end') IS NOT json_extract(record, '$.told') OR kind = 'run' AND status IN ('queued', 'running') ORDER BY started")
		.all()
		.map((r: any) => r.id);
