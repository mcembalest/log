// Fixed metadata projections for the native Code Mode tool. No paths or SQL from callers.
import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { readCongestion } from "../usage/congestion.ts";
import { detectWorkerOrphans, type DetectOrphansOptions } from "../workers/process-tree.ts";
import { readMailSummary } from "./mail-view.ts";
import { logHome, placePath, worktreeRoot } from "./places.ts";
import { visibleMessage } from "./mcp-mail.ts";

const MAX_EXPLICIT_IDS = 8;
const DEFAULT_THREADS = 6;
const DEFAULT_WORKERS = 6;
const MAX_CONGESTION_IDS = 8;
const MAX_BYTES = 4000;

const jobId = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,63}$/);
const args = z.strictObject({
	threads: z.union([z.boolean(), z.array(z.number().int().positive()).max(MAX_EXPLICIT_IDS)]).optional(),
	workers: z.union([z.boolean(), z.array(jobId).max(MAX_EXPLICIT_IDS)]).optional(),
	release: z.boolean().optional(), congestion: z.boolean().optional(), orphans: z.boolean().optional(),
	mail: z.boolean().optional(),
});
const sha = (v: unknown) => typeof v === "string" && /^[a-f0-9]{7,64}$/i.test(v) ? v : null;
const number = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const label = (v: unknown) => typeof v === "string" && !/secret|token|password|bearer|sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|@|[\r\n]/i.test(v) ? v.trim().slice(0, 48) || null : null;
const decode = (v: unknown) => typeof v === "string" ? JSON.parse(v) : null;
const cap = (field: string) => `CASE WHEN octet_length(${field}) <= 65536 THEN ${field} END`;

// No store initialization, symlinked job files, FIFOs, or unbounded JSON reads.
function file(path: string) {
	let fd: number | undefined;
	try {
		fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		const info = fstatSync(fd);
		if (!info.isFile() || info.size > 131072) return null;
		const buf = Buffer.alloc(info.size);
		if (readSync(fd, buf) !== info.size) return null;
		return JSON.parse(buf.toString());
	} catch { return null; }
	finally { if (fd !== undefined) closeSync(fd); }
}

type Note = (reason: string) => void;
function resolveThreadTitle(db: DatabaseSync, id: number, note?: Note): string | null {
	let title: string | null = id === 1 ? "Main" : null;
	try {
		// Same owner/kind convention as Usage resolveTitles, only the latest bounded base.
		const doc = db.prepare(`SELECT id FROM documents WHERE scope_kind='conversation' AND owner_id=?
			AND kind IN ('"rexcel.artifact"', '"rexcel.room"', 'rexcel.artifact', 'rexcel.room') ORDER BY id DESC LIMIT 1`).get(id);
		if (doc) {
			const rev = db.prepare(`SELECT CASE WHEN json_valid(content) THEN json_extract(content, '$.title') END AS title
				FROM document_revisions WHERE document_id=? AND kind='base' ORDER BY seq DESC LIMIT 1`).get(Number(doc.id));
			title = label(rev?.title);
		}
	} catch { note?.("title"); }
	return title;
}

function thread(db: DatabaseSync, id: number, now: number, note: Note) {
	if (!db.prepare("SELECT 1 FROM conversations WHERE id=?").get(id)) return { id, state: "unknown" };
	const read = (sql: string, ...values: (string | number)[]) => db.prepare(sql).get(...values);
	const title = resolveThreadTitle(db, id, note);
	let mail: number | null = null, oldestAskMs: number | null = null, lastVisibleAt: string | null = null;
	try {
		const row = read(`SELECT ${cap("value")} AS body FROM log_state WHERE store='mail' AND key=?`, String(id));
		const box = row ? decode(row.body) : [];
		if (!Array.isArray(box)) note("mail");
		else {
			mail = box.length;
			for (const l of box) if (l?.data?.kind === "ask") {
				const at = number(l.at) ?? number(l.data.at);
				if (at === null) note("askTime");
				else oldestAskMs = Math.max(oldestAskMs ?? 0, now - at);
			}
		}
	} catch { note("mail"); }
	for (const row of db.prepare(`SELECT id, ${cap("record")} AS body FROM entries WHERE conversation_id=? ORDER BY id DESC LIMIT 16`).all(id)) {
		try {
			if (!row.body) { note("activity"); break; }
			const msg = visibleMessage({ ...decode(row.body), id: row.id });
			if (msg) { lastVisibleAt = msg.at ?? null; break; }
		} catch { note("activity"); break; }
	}
	const status = read("SELECT status FROM submissions WHERE conversation_id=? ORDER BY id DESC LIMIT 1", id)?.status;
	const state = status === "placed" || status === "queued" || status === "unanswered" ? status : status === "done" ? "done" : "unknown";
	return { id, title, state, mail, oldestAskMs, lastVisibleAt };
}

function worker(db: DatabaseSync, id: string, home: string, now: number, note: Note) {
	if (!jobId.safeParse(id).success) { note("workerId"); return null; }
	const stored = file(join(home, "jobs", id + ".json"));
	const j = stored?.id === id ? stored : decode(db.prepare(`SELECT ${cap("record")} AS body FROM runs WHERE id=?`).get(id)?.body);
	if (!j || j.id !== id) { note("worker"); return { id, source: "unknown" }; }
	if (stored !== j) note("workerMirror");
	const at = number(j.set) ?? number(j.start);
	let worktreeExists: boolean | null = null;
	if (typeof j.worktree === "string" && dirname(resolve(j.worktree)) === resolve(worktreeRoot({ ...process.env, LOG_HOME: home }))) {
		try { worktreeExists = lstatSync(resolve(j.worktree)).isDirectory(); }
		catch (e: any) { if (e.code === "ENOENT") worktreeExists = false; }
	}
	return { id, source: stored === j ? "jobs" : "runs", owner: j.from === "main" ? 1 : number(Number(j.from)) || null,
		model: label(j.model), account: ["ap", "personal"].includes(j.account) ? j.account : null,
		outcome: label(j.outcome), commit: sha(j.landed?.commit) ?? sha(j.commits?.[0]), worktreeExists,
		cost: number(j.usage?.cost), ageMs: at === null ? null : Math.max(0, now - at) };
}

function release(home: string, repo: string, db: DatabaseSync | undefined, now: number, note: Note) {
	const git = (...argv: string[]) => {
		try { lstatSync(join(repo, ".git")); } catch { return null; }
		const r = spawnSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...argv],
			{ cwd: repo, encoding: "utf8", timeout: 200, maxBuffer: 16384, env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" } });
		return r.status === 0 ? r.stdout.trim() : null;
	};
	const head = sha(git("rev-parse", "--verify", "HEAD"));
	const publishedKnown = sha(git("rev-parse", "--verify", "refs/remotes/origin/main"));
	const status = git("status", "--porcelain", "--ignore-submodules=all", "--untracked-files=normal");
	const live = file(join(home, "live", "release.json"));
	const lock = file(join(home, "deploy.lock", "owner.json"));
	let staged: string | null = null;
	if (lock) {
		const candidate = typeof lock.releaseId === "string" && /^\d{8}-\d{6}-\d{3}-[a-f0-9]+$/.test(lock.releaseId)
			? file(join(home, "releases", lock.releaseId, "release.json")) : null;
		if (candidate && candidate.releaseId === lock.releaseId && candidate.sha === lock.sha && number(lock.startedAt) !== null &&
			now >= lock.startedAt && now - lock.startedAt < 1800000) staged = sha(lock.sha);
		if (!staged) note("stage");
	}
	let submissions: number | null = null, running: number | null = null;
	try {
		if (db) {
			submissions = db.prepare("SELECT id FROM submissions WHERE status IN ('queued','placed') LIMIT 101").all().length;
			if (submissions > 100) note("submissions");
			const runningRows = db.prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 101").all();
			if (runningRows.length > 100) note("restart");
			running = Math.min(runningRows.length, 100);
		}
	} catch { note("restart"); }
	return { head, publishedKnown, dirty: status === null ? null : !!status, staged, live: sha(live?.sha),
		instance: sha(live?.instanceSha), restartCandidates: { submissions, running, verified: false } };
}

function defaultThreadIds(db: DatabaseSync, attentionIds: number[], note: Note): number[] {
	const existing = new Set(db.prepare("SELECT id FROM conversations").all().map(r => Number(r.id)));
	const priority: number[] = [];
	const seen = new Set<number>();
	const push = (id: number, target: number[]) => {
		if (!Number.isInteger(id) || id <= 0 || seen.has(id) || !existing.has(id)) return;
		seen.add(id);
		target.push(id);
	};
	for (const id of attentionIds) push(id, priority);
	try {
		for (const r of db.prepare("SELECT conversation_id AS id FROM submissions WHERE status IN ('placed','queued') ORDER BY id DESC LIMIT 16").all()) {
			push(Number(r.id), priority);
		}
	} catch {}
	if (priority.length > DEFAULT_THREADS) note("threads");
	const rest: number[] = [];
	try {
		for (const r of db.prepare("SELECT conversation_id AS id, MAX(id) AS last_id FROM submissions GROUP BY conversation_id ORDER BY last_id DESC LIMIT 16").all()) {
			push(Number(r.id), rest);
		}
	} catch {}
	if (priority.length + rest.length < DEFAULT_THREADS) {
		for (const r of db.prepare("SELECT id FROM conversations ORDER BY id DESC LIMIT 16").all()) {
			push(Number(r.id), rest);
		}
	}
	return [...priority, ...rest].slice(0, DEFAULT_THREADS);
}

function defaultWorkerIds(db: DatabaseSync, note: Note): string[] {
	const rows = db.prepare(`
		WITH recent AS (
			SELECT rowid AS rid, id, status FROM runs
			WHERE status IN ('running', 'waiting', 'queued', 'asking')
			UNION
			SELECT rowid AS rid, id, status FROM (
				SELECT rowid, id, status FROM runs ORDER BY rowid DESC LIMIT 12
			)
		)
		SELECT id,
			CASE
				WHEN status IN ('running', 'waiting', 'queued', 'asking') THEN 0
				WHEN status IN ('FAILED', 'error', 'timed out', 'lease expired') THEN 1
				ELSE 2
			END AS prio
		FROM recent
		ORDER BY prio ASC, rid DESC
		LIMIT ?
	`).all(DEFAULT_WORKERS + 1) as Array<{ id: string; prio: number }>;
	if (rows.length > DEFAULT_WORKERS && Number(rows[DEFAULT_WORKERS].prio) <= 1) note("workers");
	return rows.slice(0, DEFAULT_WORKERS).map(r => String(r.id));
}

export function observe(
	input: unknown,
	{
		home = logHome(),
		repo = process.env.LOG_REPO ?? placePath("log"),
		now = Date.now(),
		orphans: orphanOpts,
		allowedThreads,
	}: {
		home?: string;
		repo?: string;
		now?: number;
		orphans?: DetectOrphansOptions;
		allowedThreads?: Iterable<number> | null;
	} = {},
) {
	const q = args.parse(input);
	const all = !Object.keys(q).length;
	const allowedSet = allowedThreads != null ? new Set(allowedThreads) : null;
	const notes = new Set<string>();
	const note = (s: string) => { notes.add(s); };
	const out: Record<string, any> = { at: now, source: "local" };
	let db: DatabaseSync | undefined;
	try {
		try { db = new DatabaseSync(join(home, "log.sqlite"), { readOnly: true, timeout: 10 }); }
		catch { note("database"); }
		const read = (key: string, fn: () => unknown) => {
			try { out[key] = fn(); } catch { note(key); out[key] = null; }
		};
		let congestionCache: ReturnType<typeof readCongestion> | null | undefined;
		const getCongestion = (reportPartial: boolean) => {
			if (congestionCache !== undefined) return congestionCache;
			if (!db || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('runs','log_state')").get()) {
				if (reportPartial) note("congestion");
				congestionCache = null;
				return null;
			}
			congestionCache = readCongestion({ home, now, onPartial: reportPartial ? () => note("congestion") : () => {} });
			return congestionCache;
		};
		if (all || q.threads) read("threads", () => {
			const rawIds = Array.isArray(q.threads) ? q.threads : (() => {
				const c = getCongestion(all || Boolean(q.congestion));
				const attention = c
					? c.owners
						.filter(o => o.state === "blocked" || o.handoffAsks.count > 0 || o.askingOpen.count > 0)
						.map(o => o.ownerId)
						.filter((id): id is number => typeof id === "number" && id > 0)
					: [];
				return defaultThreadIds(db!, attention, note);
			})();
			const ids = allowedSet ? rawIds.filter(id => allowedSet.has(id)) : rawIds;
			return ids.map(id => thread(db!, id, now, note));
		});
		if (all || q.workers) read("workers", () => {
			const ids = Array.isArray(q.workers) ? q.workers : defaultWorkerIds(db!, note);
			return ids.map(id => {
				try { return worker(db!, id, home, now, note); }
				catch { note("worker"); return { id, source: "unknown" }; }
			});
		});
		if (all || q.release) read("release", () => release(home, repo, db, now, note));
		if (all || q.congestion) read("congestion", () => {
			const c = getCongestion(true);
			if (!c) return null;
			const s = c.summary;
			const blockedAll = c.owners.filter(o => o.state === "blocked").map(o => o.ownerId ?? o.ownerKey);
			const askAll = c.owners.filter(o => o.handoffAsks.count > 0 || o.askingOpen.count > 0).map(o => o.ownerId ?? o.ownerKey);
			if (blockedAll.length > MAX_CONGESTION_IDS || askAll.length > MAX_CONGESTION_IDS) note("congestion");
			return { blockedOwners: s.blockedOwners, running: s.running, queued: s.queued, awaitingDelivery: s.awaitingDelivery,
				askingOpen: s.askingOpen, handoffAsks: s.handoffAsks, oldestHandoffAskMs: s.oldestHandoffAskMs, review: s.review,
				blockedIds: blockedAll.slice(0, MAX_CONGESTION_IDS), askIds: askAll.slice(0, MAX_CONGESTION_IDS) };
		});
		if (all || q.orphans) read("orphans", () => {
			const r = detectWorkerOrphans(home, { maxItems: 4, ...orphanOpts });
			if (r.unavailable || r.truncated) note("orphans");
			return { count: r.count, minAgeMs: r.minAgeMs, orphans: r.orphans, ...(r.unavailable ? { unavailable: r.unavailable } : {}) };
		});
		if (q.mail) read("mail", () => readMailSummary(db!, {
			now,
			allowedThreads: allowedSet,
			resolveTitle: (id) => resolveThreadTitle(db!, id),
			note,
		}));
	} finally { db?.close(); }
	out.partial = [...notes];
	for (const key of ["workers", "threads"]) {
		while (out[key]?.length && Buffer.byteLength(JSON.stringify(out)) > MAX_BYTES) {
			out[key].pop();
			if (!out.partial.includes(key)) out.partial.push(key);
		}
	}
	while (out.orphans?.orphans?.length && Buffer.byteLength(JSON.stringify(out)) > MAX_BYTES) {
		out.orphans.orphans.pop();
		if (!out.partial.includes("orphans")) out.partial.push("orphans");
	}
	while (out.mail?.mailboxes?.length && Buffer.byteLength(JSON.stringify(out)) > MAX_BYTES) {
		out.mail.mailboxes.pop();
		if (!out.partial.includes("mail")) out.partial.push("mail");
	}
	return out;
}
