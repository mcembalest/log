// Run a named view from usage/views.sql over log.sqlite, read-only (numbers as views, records one query away).
// bun usage/view.ts <name> [--rows] [--day YYYY-MM-DD, default today] [--thread N] [--todo ID] [--from ms] [--to ms] [--json]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";
import { price } from "./claudecode.ts";
import { readJobs, inherit } from "./cost-items.ts";
import { isPiWorkerJob } from "./pi-jobs.ts";
import { dayStartMs, localDay } from "../server/organs.ts";
import { logHome } from "../server/home.ts";

const src = readFileSync(new URL("./views.sql", import.meta.url), "utf8");
export const views = {};
for (const block of src.split(/\n(?=-- @name )/).slice(1)) {
	const [head, ...rest] = block.split("\n");
	const name = head.match(/@name (\S+)/)[1], rows = head.match(/@rows (\S+)/)?.[1];
	views[name] = { rows, sql: rest.filter((l) => !l.startsWith("--")).join("\n").trim().replace(/;\s*$/, "") };
}
const expand = (sql) => sql.replace(/@([\w-]+)/g, (_, n) => expand(views[n].sql));

type FkitCallRaw = {
	at?: number | string;
	time?: string;
	fn?: string;
	status?: number;
	seconds?: number;
	usd?: number;
	reused?: boolean | number | string | null;
	reused_seconds?: number;
	reused_usd?: number;
	avoided_seconds?: number;
	saved_seconds?: number;
	avoided_usd?: number;
	saved_usd?: number;
	key?: string | null;
	thread?: number | string | null;
	job?: string | null;
	caller?: string | null;
	session?: string | null;
	claude_session?: string | null;
	cwd?: string | null;
	input_type?: string | null;
	returns?: string | null;
};

const parseFkitAt = (r: FkitCallRaw): number | null => {
	if (typeof r.at === "number" && Number.isFinite(r.at)) return r.at > 1e12 ? r.at : Math.round(r.at * 1000);
	const raw = typeof r.at === "string" ? r.at : r.time;
	if (!raw) return null;
	const ms = Date.parse(raw);
	return Number.isFinite(ms) ? ms : null;
};

const numOrNull = (v: unknown): number | null => {
	const n = Number(v);
	return v !== null && v !== undefined && v !== "" && Number.isFinite(n) ? n : null;
};

export const readFkitCalls = (filePath = process.env.FK_CALLS || join(homedir(), ".local/state/fkit/calls.jsonl")) => {
	if (!filePath || !existsSync(filePath)) return [];
	let text = "";
	try {
		text = readFileSync(filePath, "utf8");
	} catch {
		return [];
	}
	const parsed: Array<{
		line: number;
		at: number;
		fn: string;
		status: number;
		reused: number;
		seconds: number;
		usd: number;
		explicitAvoidedSecs: number | null;
		explicitAvoidedUsd: number | null;
		key: string | null;
		thread: number | null;
		job: string | null;
		caller: string | null;
		claude_session: string | null;
		cwd: string | null;
	}> = [];
	const byKey = new Map<string, { seconds: number; usd: number }>();
	const fnTotals = new Map<string, { seconds: number; usd: number; n: number }>();
	const lines = text.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i].trim();
		if (!raw) continue;
		let r: FkitCallRaw;
		try {
			r = JSON.parse(raw) as FkitCallRaw;
		} catch {
			continue;
		}
		if (!r || typeof r !== "object" || typeof r.fn !== "string" || !r.fn) continue;
		const at = parseFkitAt(r);
		if (at === null) continue;
		const reused = r.reused === true || r.reused === 1 || (typeof r.reused === "string" && r.reused.trim().length > 0) ? 1 : 0;
		const status = Number.isFinite(Number(r.status)) ? Number(r.status) : 0;
		const seconds = Math.max(0, numOrNull(r.seconds) ?? 0);
		const usd = Math.max(0, numOrNull(r.usd) ?? 0);
		const key = typeof r.key === "string" && r.key ? r.key : null;
		const explicitAvoidedSecs = numOrNull(r.reused_seconds ?? r.avoided_seconds ?? r.saved_seconds);
		const explicitAvoidedUsd = numOrNull(r.reused_usd ?? r.avoided_usd ?? r.saved_usd);
		const threadNum = numOrNull(r.thread);
		const thread = threadNum !== null && Number.isInteger(threadNum) && threadNum > 0 ? threadNum : null;
		const job = typeof r.job === "string" && r.job ? r.job : null;
		const caller = typeof r.caller === "string" && r.caller ? r.caller : null;
		const claude_session = typeof (r.claude_session ?? r.session) === "string" && (r.claude_session || r.session) ? String(r.claude_session || r.session) : null;
		const cwd = typeof r.cwd === "string" && r.cwd ? r.cwd : null;
		if (!reused && status === 0) {
			if (key && !byKey.has(key)) byKey.set(key, { seconds, usd });
			const cur = fnTotals.get(r.fn) ?? { seconds: 0, usd: 0, n: 0 };
			cur.seconds += seconds;
			cur.usd += usd;
			cur.n += 1;
			fnTotals.set(r.fn, cur);
		}
		parsed.push({ line: i + 1, at, fn: r.fn, status, reused, seconds, usd, explicitAvoidedSecs, explicitAvoidedUsd, key, thread, job, caller, claude_session, cwd });
	}
	return parsed.map((row) => {
		if (!row.reused) {
			return { ...row, avoided_seconds: 0, avoided_usd: 0, avoided_source: "none" as const };
		}
		const keyRef = row.key ? byKey.get(row.key) : undefined;
		const fnRef = fnTotals.get(row.fn);
		let avoided_seconds = 0;
		let avoided_usd = 0;
		let avoided_source: "explicit" | "key" | "row" | "fn_avg" | "none" = "none";
		if (row.explicitAvoidedSecs !== null || row.explicitAvoidedUsd !== null) {
			avoided_seconds = Math.max(0, row.explicitAvoidedSecs ?? 0);
			avoided_usd = Math.max(0, row.explicitAvoidedUsd ?? 0);
			avoided_source = "explicit";
		} else if (keyRef) {
			avoided_seconds = keyRef.seconds;
			avoided_usd = keyRef.usd;
			avoided_source = "key";
		} else if (row.seconds > 0 || row.usd > 0) {
			avoided_seconds = row.seconds;
			avoided_usd = row.usd;
			avoided_source = "row";
		} else if (fnRef && fnRef.n > 0) {
			avoided_seconds = fnRef.seconds / fnRef.n;
			avoided_usd = fnRef.usd / fnRef.n;
			avoided_source = "fn_avg";
		}
		return { ...row, avoided_seconds, avoided_usd, avoided_source };
	});
};

// params: thread, todo, job (ids), from/to (ms; override the day). Views read them as :thread, :todo, :job, :from, :to.
// A job's id in the name of its worktree: run-YYYYMMDD-HHMMSS-hex, or an older job's YYYYMMDD-HHMMSS-ADDR.
const JOB = /(run-\d{8}-\d{6}-[0-9a-f]+|\d{8}-\d{6}-[.\d]+)/;
// jobCost: {jobId: usd} from cost-items.ts (GET /api/cost/items .jobs), the pills' price: a record's cost less the calls
// another job's run owns when one Claude Code session served several jobs. Without it a job costs its record's usage.cost.
export const run = (name: string, { day = undefined as string | undefined, rows = false, home = logHome(), jobsHome = logHome(), fkitCallsPath = undefined as string | undefined, params = {} as Record<string, string | number | undefined>, jobCost = {} as Record<string, number>, ledger = {} as any, itemParts = [] as any[] } = {}) => {
	const v = views[rows ? views[name].rows ?? name : name];
	if (!v) throw new Error(`no view ${name}; have ${Object.keys(views).join(", ")}`);
	day ??= localDay(); // today, in the instance's zone
	// log.sqlite attached read-only (writes to it fail); the job records (~/.rexcel/jobs/*.json, outside log.sqlite) loaded
	// into a scratch in-memory table `jobs`, so one query can add up threads and jobs and list both.
	const db = new DatabaseSync(":memory:");
	try {
		db.exec(`ATTACH 'file:${home}/log.sqlite?mode=ro' AS l; CREATE TABLE jobs (id TEXT, at INTEGER, ended INTEGER, thread INTEGER, todo TEXT, brief TEXT, model TEXT, outcome TEXT, cost REAL, started INTEGER, sessions TEXT, account TEXT, harness TEXT)`);
		const ins = db.prepare("INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"), dir = `${jobsHome}/jobs`;
		// A continue job (no brief, no todo, same cel and Claude Code session as the job before it) takes that job's todo,
		// as cost-items.ts's inherit gives the pills.
		const runOf = new Map(); // session -> the job that ran in it (jobs with no worktree of their own to name them)
		for (const j of inherit(readJobs(dir))) {
			if (j.id.startsWith("run-")) for (const s of j.usage?.sessions ?? []) runOf.set(s, j.id);
			ins.run(j.id, +j.set || null, +j.end || null, +j.from || null, j.todo ?? null, j.name ?? j.brief ?? null, j.model ?? null, String(j.outcome ?? "?").split(/[ :]/)[0], jobCost[j.id] ?? j.usage?.cost ?? 0, +j.start || null, JSON.stringify(j.usage?.sessions ?? []), j.account ?? null, isPiWorkerJob(j) ? "pi" : "cc");
		}
		// Claude Code calls (log_state "cc-call": workers, the user's own sessions, checkers), priced by claudecode.ts's table into
		// a scratch `cc` table: the per-call record of worker spend, by when each call happened. A worker call's job is its
		// worktree's or container's name (…/log-YYYYMMDD-HHMMSS-ADDR → YYYYMMDD-HHMMSS-ADDR).
		// from/to: ms, or a local day (YYYY-MM-DD; to is exclusive, so a week is from=Mon&to=next Mon).
		const at = (x) => (/^\d{4}-\d\d-\d\d$/.test(x ?? "") ? dayStartMs(x) : Number(x) || undefined);
		const from = at(params.from) ?? dayStartMs(day), to = at(params.to) ?? (params.from ? Date.now() : from + 86_400_000);
		db.exec("CREATE TABLE cc (id TEXT, at INTEGER, model TEXT, cwd TEXT, session TEXT, job TEXT, cost REAL, wait INTEGER, in_tok INTEGER, out_tok INTEGER, account TEXT, account_source TEXT)");
		const cc = db.prepare("INSERT INTO cc VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
		for (const { key, value } of db.prepare("SELECT key, value FROM l.log_state WHERE store = 'cc-call' AND json_extract(value, '$.at') >= ? AND json_extract(value, '$.at') < ?").all(/^(days|lifetime)/.test(name) || /@(days|lifetime)/.test(views[name]?.sql ?? "") ? 0 : from - 30 * 86_400_000, to + 86_400_000)) {
			const c = JSON.parse(value);
			const t = c.tokens ?? {};
			const inTok = (Number(t.input) || 0) + (Number(t.cacheRead) || 0) + (Number(t.cacheWrite) || 0);
			const outTok = Number(t.output) || 0;
			cc.run(key, c.at, c.model ?? null, c.cwd ?? null, c.session ?? null, runOf.get(c.session) ?? c.cwd?.match(JOB)?.[1] ?? null, price(c.model, t) ?? 0, c.wait ?? null, inTok, outTok, c.account ?? null, c.accountSource ?? null);
		}
		// ledger: costhistory's lifetime per thread (GET /api/cost/daily .threads, every call telemetry and pi-durable's ledger
		// know of) and its warm-up pings per thread (.warm.threads), into scratch `ledger` (thread, usd, warm): what lifetime
		// adds on top of the entries.
		db.exec("CREATE TABLE ledger (thread INTEGER, usd REAL, warm REAL)");
		const li = db.prepare("INSERT INTO ledger VALUES (?,?,?)");
		for (const [t, usd] of Object.entries(ledger.threads ?? {})) li.run(Number(t) || null, usd, ledger.warm?.threads?.[t] ?? 0);
		// The same per local day (.days[].threads): `ledger_day` (start, thread, usd), costhistory's count of each thread's day.
		db.exec("CREATE TABLE ledger_day (start INTEGER, thread INTEGER, usd REAL)");
		const ld = db.prepare("INSERT INTO ledger_day VALUES (?,?,?)");
		for (const d of ledger.days ?? []) for (const [t, usd] of Object.entries(d.threads ?? {})) ld.run(d.start, Number(t) || null, usd);
		// The work laptop's Claude Code history (copied to ~/.log/ap-claude/projects, indexed by claudecode.ts into its own
		// ~/.log/ap-claude/log.sqlite, kept apart from Log's totals) attached read-only as `ap` when a view reads it.
		// Scratch `apcc` (id, at, model, session, cwd, cost), priced like `cc`.
		if (/\bapcc\b/.test(expand(v.sql))) {
			db.exec(`ATTACH 'file:${home}/ap-claude/log.sqlite?mode=ro' AS ap; CREATE TABLE apcc (id TEXT, at INTEGER, model TEXT, session TEXT, cwd TEXT, cost REAL)`);
			const ins = db.prepare("INSERT INTO apcc VALUES (?,?,?,?,?,?)");
			for (const { key, value } of db.prepare("SELECT key, value FROM ap.log_state WHERE store = 'cc-call'").all()) {
				const c = JSON.parse(value);
				ins.run(key, c.at, c.model ?? null, c.session ?? null, c.cwd ?? null, price(c.model, c.tokens ?? {}) ?? 0);
			}
		}
		// Tool calls, timed: telemetry.sqlite attached read-only as `t` (pi's and agy's tool spans, model requests), and Claude
		// Code's tool calls (log_state "cc-tool", claudecode.ts: the tool_use's time and its result's) paired into scratch
		// `cctool` (id, at, ended, name, what, job, cwd, sub, error), only when the view's SQL reads them.
		if (/t\.telemetry_spans|\bcctool\b/.test(expand(v.sql))) {
			db.exec(`ATTACH 'file:${home}/telemetry.sqlite?mode=ro' AS t`);
		}
		if (/\bcctool\b/.test(expand(v.sql))) {
			db.exec("CREATE TABLE cctool (id TEXT, at INTEGER, ended INTEGER, name TEXT, what TEXT, job TEXT, cwd TEXT, sub INTEGER, error INTEGER)");
			const ct = db.prepare("INSERT INTO cctool VALUES (?,?,?,?,?,?,?,?,?)");
			const q = db.prepare("SELECT u.key k, u.value uv, r.value rv FROM l.log_state u LEFT JOIN l.log_state r ON r.store = 'cc-tool' AND r.key = 'r:' || substr(u.key, 3) WHERE u.store = 'cc-tool' AND u.key LIKE 'u:%' AND json_extract(u.value, '$.at') >= ? AND json_extract(u.value, '$.at') < ?");
			for (const { k, uv, rv } of q.all(from, to)) {
				const u = JSON.parse(uv), r = rv ? JSON.parse(rv) : null;
				ct.run(k.slice(2), u.at, r?.at ?? null, u.name ?? null, u.what ?? null, u.cwd?.match(JOB)?.[1] ?? null, u.cwd ?? null, u.sub ? 1 : 0, r?.error ? 1 : 0);
			}
		}
		if (/\bfkit_calls\b/.test(expand(v.sql))) {
			db.exec("CREATE TABLE fkit_calls (id INTEGER, at INTEGER, fn TEXT, status INTEGER, reused INTEGER, seconds REAL, usd REAL, avoided_seconds REAL, avoided_usd REAL, avoided_source TEXT, call_key TEXT, thread INTEGER, job TEXT, caller TEXT, claude_session TEXT, cwd TEXT)");
			const fk = db.prepare("INSERT INTO fkit_calls VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
			for (const c of readFkitCalls(fkitCallsPath)) {
				fk.run(c.line, c.at, c.fn, c.status, c.reused, c.seconds, c.usd, c.avoided_seconds, c.avoided_usd, c.avoided_source, c.key, c.thread, c.job, c.caller, c.claude_session, c.cwd);
			}
		}
		if (/\bitem_parts\b/.test(expand(v.sql))) {
			db.exec("CREATE TABLE item_parts (kind TEXT, thread INTEGER, job TEXT, title TEXT, todo TEXT, week REAL, usd REAL, shared INTEGER)");
			const ins = db.prepare("INSERT INTO item_parts VALUES (?,?,?,?,?,?,?,?)");
			for (const p of itemParts as Array<{ kind?: string; id?: string | number; title?: string; name?: string; part?: string; todo?: string; week?: number; usd?: number; shared?: boolean }>) {
				ins.run(p.kind ?? null, p.kind === "thread" ? Number(p.id) || null : null, p.kind === "job" ? String(p.id ?? "") : null, p.title ?? p.name ?? p.part ?? null, p.todo ?? null, Number(p.week ?? 0), Number(p.usd ?? 0), p.shared ? 1 : null);
			}
		}
		const st = db.prepare(expand(v.sql));
		st.setAllowUnknownNamedParameters(true); // views over the list as it stands (todos) take no day
		return st.all({ from, to, thread: Number(params.thread) || null, todo: params.todo ?? null, job: params.job ?? null });
	} finally { db.close(); }
};

if (import.meta.url === `file://${process.argv[1]}`) {
	const a = process.argv.slice(2), opt = (f) => a.includes(f) ? a[a.indexOf(f) + 1] : undefined;
	const isItemView = /^(artifact-cost|room-cost|artifact-parts)$/.test(a[0] ?? "");
	const skipLedger = isItemView || /^(fkit-reuse|fkit-calls|media-watches|media-watch-summary)$/.test(a[0] ?? "");
	const itemId = opt("--thread");
	let itemParts: unknown[] = [];
	if (isItemView && itemId) {
		const res = await fetch(`http://localhost:4747/api/cost/items?explain=1&kind=${a[0] === "room-cost" ? "room" : "artifact"}&id=${encodeURIComponent(itemId)}`, { signal: AbortSignal.timeout(15000) });
		if (!res.ok) throw new Error(`cost items explain HTTP ${res.status}`);
		const d = await res.json();
		if (!Array.isArray(d?.parts)) throw new Error("cost items explain missing parts");
		itemParts = d.parts;
	}
	// The pills' job prices and costhistory's count, from the running server (skipped for views that don't read them).
	const ledger = skipLedger ? {} : await fetch("http://localhost:4747/api/cost/daily", { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => ({}));
	const jobCost = skipLedger ? {} : await fetch("http://localhost:4747/api/cost/items", { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).then((d) => d.jobs ?? {}).catch(() => ({}));
	if (a.includes("--api")) { // what GET /api/q/<name> serves: the number, its SQL, and with --rows the records behind it
		// Written with stdout.write and no process.exit(), which would cut a piped stdout at 64 KB.
		const day = opt("--day"), v = views[a[0]], params = Object.fromEntries(["thread", "todo", "job", "from", "to"].filter((k) => opt(`--${k}`)).map((k) => [k, opt(`--${k}`)]));
		const rows = (r) => ({ rows: r.slice(0, 500), ...(r.length > 500 && { more: r.length - 500 }) });
		process.stdout.write(JSON.stringify(!v ? { error: `no view ${a[0]}`, views: Object.keys(views) }
			: { name: a[0], day, value: run(a[0], { day, params, jobCost, ledger, itemParts }), sql: v.sql, rowsView: v.rows ?? a[0], rowsSql: views[v.rows ?? a[0]].sql, ...(a.includes("--rows") && rows(run(a[0], { day, rows: true, params, jobCost, ledger, itemParts }))) }) + "\n");
	} else {
		const params = Object.fromEntries(["thread", "todo", "job", "from", "to"].filter((k) => opt(`--${k}`)).map((k) => [k, opt(`--${k}`)]));
		const out = run(a[0], { day: opt("--day"), rows: a.includes("--rows"), params, jobCost, ledger, itemParts });
		if (a.includes("--json")) console.log(JSON.stringify(out));
		else console.table(out.slice(0, 40)), out.length > 40 && console.log(`… ${out.length} rows`);
	}
}
