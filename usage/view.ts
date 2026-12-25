// Run a named view from usage/views.sql over log.sqlite, read-only (numbers as views, records one query away).
// bun usage/view.ts <name> [--rows] [--day YYYY-MM-DD, default today] [--thread N] [--todo ID] [--from ms] [--to ms] [--json]
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { homedir } from "node:os";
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

// params: thread, todo, job (ids), from/to (ms; override the day). Views read them as :thread, :todo, :job, :from, :to.
// A job's id in the name of its worktree: run-YYYYMMDD-HHMMSS-hex, or an older job's YYYYMMDD-HHMMSS-ADDR.
const JOB = /(run-\d{8}-\d{6}-[0-9a-f]+|\d{8}-\d{6}-[.\d]+)/;
// jobCost: {jobId: usd} from cost-items.ts (GET /api/cost/items .jobs), the pills' price: a record's cost less the calls
// another job's run owns when one Claude Code session served several jobs. Without it a job costs its record's usage.cost.
export const run = (name: string, { day = undefined as string | undefined, rows = false, home = logHome(), jobsHome = logHome(), params = {} as Record<string, string | number | undefined>, jobCost = {} as Record<string, number>, ledger = {} as any, itemParts = [] as any[] } = {}) => {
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
		db.exec("CREATE TABLE cc (id TEXT, at INTEGER, model TEXT, cwd TEXT, session TEXT, job TEXT, cost REAL, wait INTEGER)");
		const cc = db.prepare("INSERT INTO cc VALUES (?,?,?,?,?,?,?,?)");
		for (const { key, value } of db.prepare("SELECT key, value FROM l.log_state WHERE store = 'cc-call' AND json_extract(value, '$.at') >= ? AND json_extract(value, '$.at') < ?").all(/^(days|lifetime)/.test(name) || /@(days|lifetime)/.test(views[name]?.sql ?? "") ? 0 : from - 30 * 86_400_000, to + 86_400_000)) {
			const c = JSON.parse(value);
			cc.run(key, c.at, c.model ?? null, c.cwd ?? null, c.session ?? null, runOf.get(c.session) ?? c.cwd?.match(JOB)?.[1] ?? null, price(c.model, c.tokens ?? {}) ?? 0, c.wait ?? null);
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
	const itemId = opt("--thread");
	let itemParts: unknown[] = [];
	if (isItemView && itemId) {
		const res = await fetch(`http://localhost:4747/api/cost/items?explain=1&kind=${a[0] === "room-cost" ? "room" : "artifact"}&id=${encodeURIComponent(itemId)}`, { signal: AbortSignal.timeout(15000) });
		if (!res.ok) throw new Error(`cost items explain HTTP ${res.status}`);
		const d = await res.json();
		if (!Array.isArray(d?.parts)) throw new Error("cost items explain missing parts");
		itemParts = d.parts;
	}
	// The pills' job prices and costhistory's count, from the running server (skipped for item views that only read item_parts).
	const ledger = isItemView ? {} : await fetch("http://localhost:4747/api/cost/daily", { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => ({}));
	const jobCost = isItemView ? {} : await fetch("http://localhost:4747/api/cost/items", { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).then((d) => d.jobs ?? {}).catch(() => ({}));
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
