// Worker process-group lifecycle cleanup and read-only detection of long-running PPID-1 orphan processes
// under the configured workers directory. Never kills processes during observation or health checks.
import { spawnSync } from "node:child_process";
import { existsSync, readlinkSync, realpathSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { placePath } from "../server/places.ts";

export const DEFAULT_REAP_GRACE_MS = 1_000;
export const DEFAULT_ORPHAN_MIN_AGE_MS = 10 * 60_000;
const DEFAULT_ORPHAN_MAX_ITEMS = 16;
const ORPHAN_CACHE_TTL_MS = 5_000;

export interface ReapOptions {
	graceMs?: number;
	pollMs?: number;
}

export interface ReapResult {
	signalled: boolean;
	escalated: boolean;
	remaining: boolean;
}

export interface GroupMember {
	pid: number;
	pgid: number;
	startedAt: number;
}

export interface OsProcess {
	pid: number;
	ppid: number;
	pgid: number;
	uid: number;
	ageMs: number;
	command: string;
	cwd?: string;
}

export interface WorkerOrphan {
	pid: number;
	ppid: number;
	pgid: number;
	ageMs: number;
	command: string;
	subdir: string | null;
	matchedBy: "cwd" | "command" | "both";
}

export interface OrphanReport {
	count: number;
	minAgeMs: number;
	orphans: WorkerOrphan[];
	truncated?: boolean;
	unavailable?: string;
}

export interface DetectOrphansOptions {
	workersRoot?: string;
	minAgeMs?: number;
	maxItems?: number;
	uid?: number;
	skipCache?: boolean;
	processes?: OsProcess[];
	launchdPids?: Set<number>;
	activePids?: Set<number>;
	activePgids?: Set<number>;
}

const SENSITIVE_RE = /secret|token|password|bearer|sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|@|[\r\n]/i;

const envMs = (name: string, fallback: number): number => {
	const raw = process.env[name];
	if (raw === undefined || raw.trim() === "") return fallback;
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
};

const sleepSync = (ms: number): void => {
	if (ms <= 0) return;
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const sleepAsync = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export const pgidAlive = (pgid?: number): boolean => {
	if (!pgid || !Number.isInteger(pgid) || pgid <= 1) return false;
	try {
		process.kill(-pgid, 0);
		return true;
	} catch (e: unknown) {
		return (e as NodeJS.ErrnoException)?.code === "EPERM";
	}
};

export async function reapProcessGroup(pgid: number, opts: ReapOptions = {}): Promise<ReapResult> {
	if (!Number.isInteger(pgid) || pgid <= 1 || pgid === process.pid) {
		return { signalled: false, escalated: false, remaining: false };
	}
	if (!pgidAlive(pgid)) return { signalled: false, escalated: false, remaining: false };

	const graceMs = Math.max(0, opts.graceMs ?? envMs("LOG_REAP_GRACE_MS", DEFAULT_REAP_GRACE_MS));
	const pollMs = Math.max(5, Math.min(100, opts.pollMs ?? 25));

	try {
		process.kill(-pgid, "SIGTERM");
	} catch {}

	const termDeadline = Date.now() + graceMs;
	while (Date.now() < termDeadline) {
		if (!pgidAlive(pgid)) return { signalled: true, escalated: false, remaining: false };
		await sleepAsync(pollMs);
	}
	if (!pgidAlive(pgid)) return { signalled: true, escalated: false, remaining: false };

	try {
		process.kill(-pgid, "SIGKILL");
	} catch {}

	const killDeadline = Date.now() + Math.min(500, Math.max(100, graceMs));
	while (Date.now() < killDeadline) {
		if (!pgidAlive(pgid)) return { signalled: true, escalated: true, remaining: false };
		await sleepAsync(pollMs);
	}
	return { signalled: true, escalated: true, remaining: pgidAlive(pgid) };
}

export function reapProcessGroupSync(pgid: number, opts: ReapOptions = {}): ReapResult {
	if (!Number.isInteger(pgid) || pgid <= 1 || pgid === process.pid) {
		return { signalled: false, escalated: false, remaining: false };
	}
	if (!pgidAlive(pgid)) return { signalled: false, escalated: false, remaining: false };

	const graceMs = Math.max(0, opts.graceMs ?? envMs("LOG_REAP_GRACE_MS", DEFAULT_REAP_GRACE_MS));
	const pollMs = Math.max(5, Math.min(100, opts.pollMs ?? 25));

	try {
		process.kill(-pgid, "SIGTERM");
	} catch {}

	const termDeadline = Date.now() + graceMs;
	while (Date.now() < termDeadline) {
		if (!pgidAlive(pgid)) return { signalled: true, escalated: false, remaining: false };
		sleepSync(pollMs);
	}
	if (!pgidAlive(pgid)) return { signalled: true, escalated: false, remaining: false };

	try {
		process.kill(-pgid, "SIGKILL");
	} catch {}

	const killDeadline = Date.now() + Math.min(500, Math.max(100, graceMs));
	while (Date.now() < killDeadline) {
		if (!pgidAlive(pgid)) return { signalled: true, escalated: true, remaining: false };
		sleepSync(pollMs);
	}
	return { signalled: true, escalated: true, remaining: pgidAlive(pgid) };
}

export function listProcessGroup(pgid: number): GroupMember[] {
	if (!Number.isInteger(pgid) || pgid <= 1) return [];
	const r = spawnSync("ps", ["-eo", "pid=,pgid=,lstart="], {
		encoding: "utf8",
		timeout: 2_000,
		maxBuffer: 4 << 20,
		env: { ...process.env, LC_ALL: "C" },
	});
	if (r.status !== 0 || !r.stdout) return [];
	const members: GroupMember[] = [];
	for (const line of r.stdout.split("\n")) {
		const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
		if (!m) continue;
		const pid = Number(m[1]);
		const group = Number(m[2]);
		if (group !== pgid) continue;
		const startedAt = Date.parse(m[3]);
		if (Number.isFinite(startedAt)) members.push({ pid, pgid: group, startedAt });
	}
	return members;
}

// Verify a surviving process group still belongs to the recorded job before signalling it (guards against PID reuse).
export function verifyOwnedProcessGroup(pgid: number, startedAt: number, opts?: { endedAt?: number }): boolean {
	if (!Number.isInteger(pgid) || pgid <= 1 || pgid === process.pid) return false;
	const members = listProcessGroup(pgid);
	if (!members.length) return false;
	if (members.some((m) => m.pid === process.pid)) return false;

	const leader = members.find((m) => m.pid === pgid);
	if (leader) {
		return Math.abs(leader.startedAt - startedAt) <= 5_000;
	}
	// Leader already exited while descendants remained in the same PGID.
	return members.every((m) => {
		if (m.startedAt < startedAt - 5_000) return false;
		if (opts?.endedAt !== undefined && m.startedAt > opts.endedAt + 5_000) return false;
		return true;
	});
}

// ---- Read-only orphan detection ----

export function parseEtimeMs(etime: string): number | undefined {
	const raw = etime.trim();
	const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(raw);
	if (!m) return undefined;
	const days = m[1] ? Number(m[1]) : 0;
	const hours = m[2] ? Number(m[2]) : 0;
	const mins = Number(m[3]);
	const secs = Number(m[4]);
	if (![days, hours, mins, secs].every((n) => Number.isFinite(n) && n >= 0)) return undefined;
	return ((days * 86_400 + hours * 3_600 + mins * 60 + secs) * 1_000);
}

export function parsePsOutput(stdout: string): OsProcess[] {
	const out: OsProcess[] = [];
	for (const line of stdout.split("\n")) {
		const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
		if (!m) continue;
		const pid = Number(m[1]);
		const ppid = Number(m[2]);
		const pgid = Number(m[3]);
		const uid = Number(m[4]);
		const ageMs = parseEtimeMs(m[5]);
		if (ageMs === undefined) continue;
		out.push({ pid, ppid, pgid, uid, ageMs, command: m[6].trim() });
	}
	return out;
}

export function parseLaunchctlList(stdout: string): Set<number> {
	const pids = new Set<number>();
	for (const line of stdout.split("\n")) {
		const tab = line.indexOf("\t");
		if (tab <= 0) continue;
		const first = line.slice(0, tab).trim();
		if (/^\d+$/.test(first)) pids.add(Number(first));
	}
	return pids;
}

export function parseLsofCwd(stdout: string): Map<number, string> {
	const cwds = new Map<number, string>();
	let currentPid: number | undefined;
	for (const line of stdout.split("\n")) {
		if (!line) continue;
		const tag = line[0];
		const val = line.slice(1);
		if (tag === "p") {
			const pid = Number(val);
			currentPid = Number.isInteger(pid) ? pid : undefined;
		} else if (tag === "n" && currentPid !== undefined && val) {
			cwds.set(currentPid, val);
		}
	}
	return cwds;
}

function readOsProcesses(): { procs: OsProcess[]; error?: string } {
	const r = spawnSync("ps", ["-ww", "-eo", "pid=,ppid=,pgid=,uid=,etime=,args="], {
		encoding: "utf8",
		timeout: 2_000,
		maxBuffer: 8 << 20,
		env: { ...process.env, LC_ALL: "C" },
	});
	if (r.status !== 0 || r.error) return { procs: [], error: "ps_failed" };
	return { procs: parsePsOutput(r.stdout ?? "") };
}

function readLaunchdPids(): Set<number> {
	if (process.platform !== "darwin") return new Set();
	const r = spawnSync("launchctl", ["list"], { encoding: "utf8", timeout: 1_500, maxBuffer: 2 << 20 });
	if (r.status !== 0 || !r.stdout) return new Set();
	return parseLaunchctlList(r.stdout);
}

function readProcessCwds(pids: number[]): Map<number, string> {
	const cwds = new Map<number, string>();
	if (!pids.length) return cwds;
	if (process.platform === "linux") {
		for (const pid of pids) {
			try {
				cwds.set(pid, readlinkSync(`/proc/${pid}/cwd`));
			} catch {}
		}
		return cwds;
	}
	if (process.platform === "darwin") {
		const r = spawnSync("lsof", ["-a", "-d", "cwd", "-Fn", "-p", pids.join(",")], {
			encoding: "utf8",
			timeout: 2_000,
			maxBuffer: 4 << 20,
		});
		if (r.stdout) {
			for (const [pid, dir] of parseLsofCwd(r.stdout)) cwds.set(pid, dir);
		}
	}
	return cwds;
}

// Read active job PIDs/PGIDs strictly read-only without initializing or touching log.sqlite.
function readActiveJobOwners(home: string, alivePids: Set<number>): { pids: Set<number>; pgids: Set<number> } {
	const pids = new Set<number>();
	const pgids = new Set<number>();
	const dbPath = join(home, "log.sqlite");
	if (!existsSync(dbPath)) return { pids, pgids };
	let db: DatabaseSync | undefined;
	try {
		db = new DatabaseSync(dbPath, { readOnly: true, timeout: 10 });
		const hasRuns = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='runs'").get();
		if (!hasRuns) return { pids, pgids };
		const rows = db
			.prepare("SELECT record FROM runs WHERE status IN ('running', 'queued') ORDER BY rowid DESC LIMIT 512")
			.all() as Array<{ record?: string }>;
		for (const row of rows) {
			if (typeof row.record !== "string") continue;
			try {
				const rec = JSON.parse(row.record) as { end?: number; pid?: number; child?: number; pgid?: number };
				if (rec.end !== undefined) continue;
				const runnerPid = typeof rec.pid === "number" && Number.isInteger(rec.pid) ? rec.pid : undefined;
				const childPid = typeof rec.child === "number" && Number.isInteger(rec.child) ? rec.child : undefined;
				const pgid = typeof rec.pgid === "number" && Number.isInteger(rec.pgid) ? rec.pgid : childPid;
				const runnerLive = runnerPid !== undefined ? alivePids.has(runnerPid) : false;
				const childLive = childPid !== undefined ? alivePids.has(childPid) : false;
				const pgidLive = pgid !== undefined ? alivePids.has(pgid) : false;
				// Treat as active when the runner is alive, or when no runner PID was recorded and its child/PGID is alive.
				if (!runnerLive && !(runnerPid === undefined && (childLive || pgidLive))) continue;
				if (runnerPid !== undefined) pids.add(runnerPid);
				if (childPid !== undefined) pids.add(childPid);
				if (pgid !== undefined) {
					pids.add(pgid);
					pgids.add(pgid);
				}
			} catch {}
		}
	} catch {
		return { pids, pgids };
	} finally {
		db?.close();
	}
	return { pids, pgids };
}

const sanitizeSegment = (raw: string | undefined): string | null => {
	if (!raw) return null;
	const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]+/g, "").trim();
	if (!cleaned || cleaned === "." || cleaned === ".." || SENSITIVE_RE.test(cleaned)) return null;
	return cleaned.slice(0, 48);
};

const executableName = (command: string): string => {
	const trimmed = command.trim();
	if (!trimmed) return "unknown";
	const first = trimmed.split(/\s+/)[0] ?? "";
	const base = basename(first).replace(/^-+/, "");
	return sanitizeSegment(base) ?? "unknown";
};

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeRoots = (workersRoot: string): string[] => {
	const raw = resolve(workersRoot).replace(/\/+$/, "");
	const set = new Set<string>([raw]);
	try {
		set.add(realpathSync(raw).replace(/\/+$/, ""));
	} catch {}
	return [...set].filter((p) => p.length > 1);
};

function matchWorkersRoot(
	proc: OsProcess,
	roots: string[],
): { matchedBy: "cwd" | "command" | "both"; subdir: string | null } | undefined {
	let cwdSubdir: string | null | undefined;
	let cmdSubdir: string | null | undefined;
	let matchedCwd = false;
	let matchedCmd = false;

	for (const root of roots) {
		const prefix = `${root}/`;
		if (proc.cwd && proc.cwd.startsWith(prefix)) {
			matchedCwd = true;
			const rel = proc.cwd.slice(prefix.length);
			cwdSubdir ??= sanitizeSegment(rel.split("/")[0]);
		}
		if (proc.command.includes(prefix)) {
			const re = new RegExp(`(?:^|[\\s=:'"])${escapeRegex(prefix)}([^\\s'":]+)`);
			const m = re.exec(proc.command);
			if (m) {
				matchedCmd = true;
				const rest = m[1];
				const seg = rest.includes("/") ? rest.split("/")[0] : undefined;
				cmdSubdir ??= sanitizeSegment(seg);
			}
		}
	}
	if (!matchedCwd && !matchedCmd) return undefined;
	const matchedBy = matchedCwd && matchedCmd ? "both" : matchedCwd ? "cwd" : "command";
	return { matchedBy, subdir: cwdSubdir ?? cmdSubdir ?? null };
}

let orphanCache: { key: string; at: number; report: OrphanReport } | undefined;

export function detectWorkerOrphans(home: string, opts: DetectOrphansOptions = {}): OrphanReport {
	const workersRoot = opts.workersRoot ?? placePath("workers");
	const minAgeMs = Math.max(0, opts.minAgeMs ?? envMs("LOG_ORPHAN_MIN_AGE_MS", DEFAULT_ORPHAN_MIN_AGE_MS));
	const maxItems = Math.max(1, opts.maxItems ?? DEFAULT_ORPHAN_MAX_ITEMS);
	const canCache =
		!opts.skipCache &&
		opts.processes === undefined &&
		opts.launchdPids === undefined &&
		opts.activePids === undefined &&
		opts.activePgids === undefined &&
		opts.uid === undefined;
	const cacheKey = `${home}\0${workersRoot}\0${minAgeMs}\0${maxItems}`;
	if (canCache && orphanCache && orphanCache.key === cacheKey && Date.now() - orphanCache.at < ORPHAN_CACHE_TTL_MS) {
		return orphanCache.report;
	}

	if (opts.processes === undefined && !existsSync(workersRoot)) {
		const empty: OrphanReport = { count: 0, minAgeMs, orphans: [] };
		if (canCache) orphanCache = { key: cacheKey, at: Date.now(), report: empty };
		return empty;
	}

	const scanned = opts.processes !== undefined ? { procs: opts.processes } : readOsProcesses();
	if (scanned.error) {
		return { count: 0, minAgeMs, orphans: [], unavailable: scanned.error };
	}

	const procs = scanned.procs;
	const alivePids = new Set(procs.map((p) => p.pid));
	const targetUid = opts.uid ?? process.getuid?.();
	const launchdPids = opts.launchdPids ?? readLaunchdPids();
	const active =
		opts.activePids !== undefined || opts.activePgids !== undefined
			? { pids: opts.activePids ?? new Set<number>(), pgids: opts.activePgids ?? new Set<number>() }
			: readActiveJobOwners(home, alivePids);

	const candidates = procs.filter((p) => {
		if (p.ppid !== 1) return false;
		if (p.pid === process.pid) return false;
		if (targetUid !== undefined && p.uid !== targetUid) return false;
		if (p.ageMs < minAgeMs) return false;
		if (p.command.startsWith("/System/")) return false;
		if (launchdPids.has(p.pid)) return false;
		if (active.pids.has(p.pid) || active.pgids.has(p.pgid)) return false;
		return true;
	});

	if (!candidates.length) {
		const empty: OrphanReport = { count: 0, minAgeMs, orphans: [] };
		if (canCache) orphanCache = { key: cacheKey, at: Date.now(), report: empty };
		return empty;
	}

	const needCwd = candidates.filter((p) => p.cwd === undefined).map((p) => p.pid);
	const cwds = opts.processes === undefined ? readProcessCwds(needCwd) : new Map<number, string>();
	const roots = normalizeRoots(workersRoot);

	const matches: WorkerOrphan[] = [];
	for (const p of candidates) {
		const proc = p.cwd !== undefined ? p : { ...p, cwd: cwds.get(p.pid) };
		const hit = matchWorkersRoot(proc, roots);
		if (!hit) continue;
		matches.push({
			pid: proc.pid,
			ppid: proc.ppid,
			pgid: proc.pgid,
			ageMs: proc.ageMs,
			command: executableName(proc.command),
			subdir: hit.subdir,
			matchedBy: hit.matchedBy,
		});
	}

	matches.sort((a, b) => b.ageMs - a.ageMs || a.pid - b.pid);
	const truncated = matches.length > maxItems;
	const report: OrphanReport = {
		count: matches.length,
		minAgeMs,
		orphans: matches.slice(0, maxItems),
		...(truncated ? { truncated: true } : {}),
	};
	if (canCache) orphanCache = { key: cacheKey, at: Date.now(), report };
	return report;
}
