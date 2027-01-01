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
	// Sort narrow keys before fetching records. Join the current gate in the same snapshot
	// so a concurrent resume cannot pair an old record with a later attempt.
	const sql = `SELECT r.*, g.value AS gate FROM (
		SELECT rowid AS seq, coalesce(started, at) AS recent FROM runs
		${where.length ? `WHERE ${where.join(" AND ")}` : ""}
		ORDER BY recent DESC, seq LIMIT ?${params.length + 1}
	) page JOIN runs r ON r.rowid = page.seq
	LEFT JOIN log_state g ON r.kind = 'run' AND g.store = ?${params.length + 2} AND g.key = r.id
	ORDER BY page.recent DESC, page.seq`;
	params.push(Math.max(1, Math.min(500, limit)), GATE_STORE);
	return db(home).prepare(sql).all(...params).map((raw: { gate: string | null }) => {
		const row = parseRow(raw)!;
		const gate = row.kind === "run" ? storedGate(parseState(raw.gate)) ?? legacyGate(row) : undefined;
		return { ...row, attempt: gate?.attempt };
	});
};

/** What a direct submission (workers/job-submit.ts) must hold when it registers. Checked in the registering transaction, so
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

// ---- Steers and the attempt gate ----
//
// A steer is text for the attempt a worker is running now. It is never a request to start work: only an explicit
// resume (or the answer to an ASK) starts a new attempt of an ended job. The gate (log_state "run_attempt", one per
// job) says which attempt may take steers:
//   pending N  the job is waiting or queued; steers for N fold into attempt N's prompt when its runner opens it
//   active N   runner pid is running attempt N; steers for N are consumed by that runner only
//   closed N   attempt N ended (settled, asking or stopped); every steer is refused, and only a resume moves it on
// Every transition, and every enqueue and consume, is one BEGIN IMMEDIATE transaction, so a steer either lands in an
// attempt that will still consume it or is refused with a receipt; a runner closing its attempt and a steer arriving
// can't both win.
export interface QueuedRunSteer {
	text: string;
	at: number;
	attempt?: number; // the attempt it was admitted to (absent: queued before the gate existed; never consumed)
	marker?: string; // lets the sender withdraw it if the runner turns out to be gone
}
export interface RunAttemptGate {
	state: "pending" | "active" | "closed";
	attempt: number;
	pid?: number;
	at: number;
	abandoned?: boolean; // reservation expired before launch; this generation is never reused
	settling?: string; // exclusive terminal writer, retained until cleanup finishes
}
export type SteerRefusal = "terminal" | "stale-attempt" | "no-gate" | "attempt-required" | "stale-job";
export type SteerAdmission =
	| { ok: true; state: "pending" | "active"; attempt: number; pid?: number; marker: string; queued: number }
	| { ok: false; reason: SteerRefusal; state?: RunAttemptGate["state"]; attempt?: number; outcome?: string };

const STEER_STORE = "run_steer";
const GATE_STORE = "run_attempt";
type Db = ReturnType<typeof db>;

const immediate = <T>(home: string, fn: (d: Db) => T): T => {
	const d = db(home);
	d.exec("BEGIN IMMEDIATE");
	try {
		const out = fn(d);
		d.exec("COMMIT");
		return out;
	} catch (error) {
		d.exec("ROLLBACK");
		throw error;
	}
};
const getState = (d: Db, store: string, id: string): unknown => {
	const row = d.prepare("SELECT value FROM log_state WHERE store = ?1 AND key = ?2").get(store, id) as { value?: string } | undefined;
	return parseState(row?.value);
};
const parseState = (value?: string | null): unknown => {
	if (!value) return undefined;
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
};
const putState = (d: Db, store: string, id: string, value: unknown, at: number) =>
	d
		.prepare("INSERT INTO log_state (store, key, value, at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(store, key) DO UPDATE SET value = excluded.value, at = excluded.at")
		.run(store, id, JSON.stringify(value), at);
const steersOf = (d: Db, id: string): QueuedRunSteer[] => {
	const v = getState(d, STEER_STORE, id);
	return Array.isArray(v) ? v : [];
};
const putSteers = (d: Db, id: string, items: QueuedRunSteer[], at: number) => {
	if (items.length) putState(d, STEER_STORE, id, items, at);
	else d.prepare("DELETE FROM log_state WHERE store = ?1 AND key = ?2").run(STEER_STORE, id);
};
const rowOf = (d: Db, id: string): { status?: string; record?: any; stale_by?: string } | undefined => {
	const r = d.prepare("SELECT status, record, stale_by FROM runs WHERE id = ?1").get(id) as { status?: string; record?: string; stale_by?: string } | undefined;
	if (!r) return undefined;
	let record: any;
	try {
		record = r.record ? JSON.parse(r.record) : undefined;
	} catch {}
	return { status: r.status, record, stale_by: r.stale_by };
};
// A job with no gate yet: one not started (pending its first attempt), one ended before gates existed (closed), or a
// runner from before gates (undefined: it can't be steered safely).
const gateOf = (d: Db, id: string): RunAttemptGate | undefined =>
	storedGate(getState(d, GATE_STORE, id)) ?? legacyGate(rowOf(d, id));
const storedGate = (value: unknown): RunAttemptGate | undefined => {
	const g = value as RunAttemptGate | undefined;
	if (g && (g.state === "pending" || g.state === "active" || g.state === "closed") && Number.isInteger(g.attempt)) return g;
};
const legacyGate = (row: ReturnType<typeof rowOf>): RunAttemptGate | undefined => {
	const rec = row?.record;
	if (!rec) return undefined;
	const n = Array.isArray(rec.runs) ? rec.runs.length : 0;
	if (rec.end !== undefined || rec.closed !== undefined) return { state: "closed", attempt: n, at: rec.end ?? rec.closed };
	if ((row.status === "waiting" || row.status === "queued") && !rec.pid) return { state: "pending", attempt: n + 1, at: rec.set ?? 0 };
	return undefined;
};
const outcomeOf = (d: Db, id: string): string | undefined => rowOf(d, id)?.status;

export function readRunAttemptGate(id: string, home = logHome()): RunAttemptGate | undefined {
	if (!existsSync(`${home}/log.sqlite`)) return undefined;
	return gateOf(db(home), id);
}

// Compare-and-swap enqueue: the steer is queued only if the job's gate is pending or active (and, when the sender
// names the attempt it saw, only for that attempt). Anything else is refused and nothing is queued.
export function admitRunSteer(id: string, text: string, home = logHome(), observed?: number): SteerAdmission {
	return immediate(home, (d) => {
		const gate = gateOf(d, id);
		if (!gate) return { ok: false, reason: "no-gate", outcome: outcomeOf(d, id) };
		const refuse = (reason: SteerRefusal): SteerAdmission => ({ ok: false, reason, state: gate.state, attempt: gate.attempt, outcome: outcomeOf(d, id) });
		if (gate.state === "closed") return refuse("terminal");
		if (observed === undefined) return refuse("attempt-required");
		if (observed !== gate.attempt) return refuse("stale-attempt");
		if (rowOf(d, id)?.stale_by) return refuse("stale-job");
		const at = Date.now();
		const marker = `${at.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
		const previous = steersOf(d, id);
		const existing = previous.find(s => s.attempt === observed && s.text === text);
		if (existing?.marker) return { ok: true, state: gate.state, attempt: gate.attempt, pid: gate.pid, marker: existing.marker, queued: previous.length };
		const items = [...previous, { text, at, attempt: gate.attempt, marker }];
		putSteers(d, id, items, at);
		if (!getState(d, GATE_STORE, id)) putState(d, GATE_STORE, id, gate, at);
		return { ok: true, state: gate.state as "pending" | "active", attempt: gate.attempt, ...(gate.pid && { pid: gate.pid }), marker, queued: items.length };
	});
}

// The sender's undo when the runner it signalled is gone: true when the steer was still queued (so never delivered).
export function withdrawRunSteer(id: string, marker: string, home = logHome()): boolean {
	return immediate(home, (d) => {
		const items = steersOf(d, id);
		const left = items.filter((s) => s.marker !== marker);
		if (left.length === items.length) return false;
		putSteers(d, id, left, Date.now());
		return true;
	});
}

export function peekRunSteers(id: string, home = logHome()): QueuedRunSteer[] {
	if (!existsSync(`${home}/log.sqlite`)) return [];
	return steersOf(db(home), id);
}

const split = (items: QueuedRunSteer[], attempt: number) => ({
	mine: items.filter((s) => s.attempt === attempt),
	other: items.filter((s) => s.attempt !== attempt),
});

// A runner starts attempt N: the gate goes active with its pid, and it takes the steers queued for N while it was
// pending. Steers for any other attempt are dropped (returned so the runner can record them).
export function openRunAttempt(id: string, attempt: number, pid: number, home = logHome()): { steers: QueuedRunSteer[]; dropped: QueuedRunSteer[] } {
	if (!existsSync(`${home}/log.sqlite`)) return { steers: [], dropped: [] };
	return immediate(home, (d) => {
		const at = Date.now();
		const gate = gateOf(d, id);
		const row = rowOf(d, id);
		if (!gate || gate.attempt !== attempt || gate.state !== "pending" || row?.stale_by || row?.status !== "queued" || row.record?.end !== undefined) throw Error("Attempt no longer queued");
		const { mine, other } = split(steersOf(d, id), attempt);
		putSteers(d, id, [], at);
		putState(d, GATE_STORE, id, { state: "active", attempt, pid, at } satisfies RunAttemptGate, at);
		return { steers: mine, dropped: other };
	});
}

// The runner of active attempt N takes its steers to restart the conversation with them; the gate moves to N+1 in the
// same transaction, so a steer that saw N after this is refused as stale. Nothing is taken unless the gate is still
// active at N for this pid.
export function takeAttemptSteers(id: string, attempt: number, pid: number, home = logHome()): QueuedRunSteer[] {
	if (!existsSync(`${home}/log.sqlite`)) return [];
	return immediate(home, (d) => {
		const gate = getState(d, GATE_STORE, id) as RunAttemptGate | undefined;
		if (gate?.state !== "active" || gate.attempt !== attempt || gate.pid !== pid) return [];
		const at = Date.now();
		const { mine, other } = split(steersOf(d, id), attempt);
		if (!mine.length) return [];
		putSteers(d, id, other, at);
		putState(d, GATE_STORE, id, { state: "active", attempt: attempt + 1, pid, at } satisfies RunAttemptGate, at);
		return mine;
	});
}

// Attempt N's program ended. With takePending, steers admitted to N before this moment are handed back (and the gate
// moves to N+1, still active): the runner must deliver them. Otherwise, or with none, the gate closes at N and any
// steer still queued is dropped and returned. After a close, admitRunSteer refuses every steer for this job.
export function closeRunAttempt(
	id: string,
	attempt: number,
	home = logHome(),
	opts: { takePending?: boolean; pid?: number; settlement?: string } = {},
): { closed: boolean; steers: QueuedRunSteer[]; dropped: QueuedRunSteer[]; stale?: true } {
	if (!existsSync(`${home}/log.sqlite`)) return { closed: true, steers: [], dropped: [] };
	return immediate(home, (d) => {
		const at = Date.now();
		const gate = getState(d, GATE_STORE, id) as RunAttemptGate | undefined;
		const items = steersOf(d, id);
		// A stale runner or sweeper can never overwrite a newer generation, or settle a live generation from a queued
		// snapshot with no pid. A pre-gate terminal or pending generation with no pid is allowed.
		if (gate && (gate.attempt !== attempt || gate.abandoned || gate.settling || (gate.pid !== undefined && (opts.settlement !== undefined || opts.pid !== undefined) && gate.pid !== opts.pid))) return { closed: true, stale: true, steers: [], dropped: [] };
		// A duplicate terminal writer must not begin cleanup again, even if the generation has not advanced.
		if (rowOf(d, id)?.record?.end !== undefined && (gate || opts.settlement)) return { closed: true, stale: true, steers: [], dropped: [] };
		if (opts.takePending && gate?.state === "active" && gate.attempt === attempt && (opts.pid === undefined || gate.pid === opts.pid)) {
			const { mine, other } = split(items, attempt);
			if (mine.length) {
				putSteers(d, id, other, at);
				putState(d, GATE_STORE, id, { state: "active", attempt: attempt + 1, pid: gate.pid, at } satisfies RunAttemptGate, at);
				return { closed: false, steers: mine, dropped: [] };
			}
		}
		putSteers(d, id, [], at);
		putState(d, GATE_STORE, id, { state: "closed", attempt, at, ...(gate?.pid && { pid: gate.pid }), ...(opts.settlement && { settling: opts.settlement }) } satisfies RunAttemptGate, at);
		return { closed: true, steers: [], dropped: items };
	});
}

// Progress is owned by the same generation and pid as steering. A delayed output callback cannot
// overwrite the terminal/cleanup writer or the next attempt's durable record.
export function writeRunProgress(id: string, attempt: number, pid: number, home: string, save: () => void): boolean {
	if (!existsSync(`${home}/log.sqlite`)) { save(); return true; }
	return immediate(home, d => {
		const g = getState(d, GATE_STORE, id) as RunAttemptGate | undefined;
		if (g?.state !== "active" || g.attempt !== attempt || g.pid !== pid || g.settling) return false;
		save();
		return true;
	});
}

// A delivery acknowledgement or legacy-row repair is a terminal-record write too. Never write it over
// an explicit continuation. Legacy jobs without a gate retain the existing terminal-row comparison.
export function writeRunDelivery(id: string, attempt: number, end: number, home: string, save: () => void): boolean {
	if (!existsSync(`${home}/log.sqlite`)) return false;
	return immediate(home, d => {
		const g = getState(d, GATE_STORE, id) as RunAttemptGate | undefined;
		if (g && (g.state !== "closed" || g.settling || g.attempt !== attempt || g.abandoned)) return false;
		const row = rowOf(d, id)?.record;
		// A legacy file rename can precede the SQL mirror; still permit repair when it has no newer attempt.
		if (row?.runs?.length > attempt || row?.end !== undefined && row.end !== end) return false;
		save();
		return true;
	});
}

// Release the settlement only after terminal record and any same-job cleanup are complete. While held,
 // a continuation, duplicate settle, or delayed close cannot claim the same job.
export function finishRunSettlement(id: string, attempt: number, token: string, home: string): boolean {
	if (!existsSync(`${home}/log.sqlite`)) return false;
	return immediate(home, d => {
		const g = getState(d, GATE_STORE, id) as RunAttemptGate | undefined;
		if (g?.state !== "closed" || g.attempt !== attempt || g.settling !== token) return false;
		const { settling: _settling, pid: _pid, ...closed } = g;
		putState(d, GATE_STORE, id, closed, Date.now());
		return true;
	});
}

// Commit a reserved continuation's queued file/row only while its reservation is still current.
// Once this commits, the normal queued-run sweep (rather than the retirement path) owns recovery.
export function commitRunContinuation(id: string, attempt: number, home: string, save: () => void): boolean {
	return immediate(home, d => {
		const g = getState(d, GATE_STORE, id) as RunAttemptGate | undefined;
		const r = rowOf(d, id);
		if (g?.state !== "pending" || g.attempt !== attempt || g.abandoned || r?.stale_by || r?.record?.end === undefined) return false;
		save();
		if (rowOf(d, id)?.record?.end !== undefined) throw Error("Continuation record did not queue");
		return true;
	});
}

// An explicit resume (or the answer to an ASK) of an ended job: allowed only from a closed gate, and only once per
// closed attempt (when the sender names the attempt it saw, only for that one): a second resume finds the gate
// pending or active and is refused as not-ended. The gate goes pending at N+1.
export function beginRunResume(
	id: string,
	home = logHome(),
	observed?: number,
	action: "answer" | "resume" = "resume",
): { ok: true; attempt: number } | { ok: false; reason: SteerRefusal | "not-ended" | "not-asking"; state?: RunAttemptGate["state"]; attempt?: number; outcome?: string } {
	return immediate(home, (d) => {
		const gate = gateOf(d, id);
		if (!gate) return { ok: false, reason: "no-gate", outcome: outcomeOf(d, id) };
		const base = { state: gate.state, attempt: gate.attempt, outcome: outcomeOf(d, id) };
		if (gate.state !== "closed" || gate.settling) return { ok: false, reason: "not-ended", ...base };
		if (gate.abandoned) return { ok: false, reason: "stale-job", ...base };
		if (observed === undefined) return { ok: false, reason: "attempt-required", ...base };
		if (observed !== gate.attempt) return { ok: false, reason: "stale-attempt", ...base };
		const row = rowOf(d, id);
		if (!row?.record || row.record.end === undefined || row.record.runs?.length !== gate.attempt) return { ok: false, reason: "not-ended", ...base };
		if (row.stale_by) return { ok: false, reason: "stale-job", ...base };
		if ((action === "answer") !== (row.status === "asking")) return { ok: false, reason: "not-asking", ...base };
		const at = Date.now();
		putSteers(d, id, [], at);
		putState(d, GATE_STORE, id, { state: "pending", attempt: gate.attempt + 1, at } satisfies RunAttemptGate, at);
		return { ok: true, attempt: gate.attempt + 1 };
	});
}

// A process can die after reserving a continuation but before writing the queued job. Retire the expired
// reservation, without replaying the prompt or reusing its generation. Only an explicit new job may follow.
// An ordinary queued/waiting row is handled by the normal sweep, not by this path.
export function retireUnlaunchedResumes(home: string, before: number): string[] {
	if (!existsSync(`${home}/log.sqlite`)) return [];
	const candidates = db(home).prepare(`SELECT s.key AS id FROM log_state s JOIN runs r ON r.id=s.key
		WHERE s.store=? AND s.at<? AND json_extract(s.value,'$.state')='pending'
		AND json_extract(r.record,'$.end') IS NOT NULL`);
	// An idle sweep needs no writer. A continuation may commit before we acquire the lock.
	if (!candidates.get(GATE_STORE, before)) return [];
	return immediate(home, d => {
		const rows = candidates.all(GATE_STORE, before) as { id: string }[];
		const retired: string[] = [];
		for (const {id} of rows) {
			const g = getState(d, GATE_STORE, id) as RunAttemptGate;
			const r = rowOf(d, id)?.record;
			if (g.state !== "pending" || !Array.isArray(r?.runs) || r.runs.length >= g.attempt) continue;
			const at = Date.now();
			putSteers(d, id, [], at);
			putState(d, GATE_STORE, id, { state: "closed", attempt: g.attempt, at, abandoned: true } satisfies RunAttemptGate, at);
			retired.push(id);
		}
		return retired;
	});
}

// The jobs the server's sweep looks at: not ended yet, or ended and its thread not told.
export const unsettledRuns = (home = logHome()): string[] =>
	db(home)
		.prepare("SELECT id FROM runs WHERE kind = 'run' AND status <> 'waiting' AND json_extract(record, '$.end') IS NOT json_extract(record, '$.told') OR kind = 'run' AND status IN ('queued', 'running') ORDER BY started")
		.all()
		.map((r: any) => r.id);
