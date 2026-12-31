// Device custodian: host vitals, pressure zones, a reaper for verified Log test-runner orphans, worktree and contained-dir
// hygiene counts, and an opt-in daily tidy that only calls jobs-lifecycle.ts's audited tidyWorktrees and tidyContainers.
// Scratch matches are observations only. A temp name and mtime prove neither ownership nor inactivity.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { cpus, freemem, loadavg, tmpdir, totalmem } from "node:os";
import { join, resolve, sep } from "node:path";
import { parsePsOutput } from "../workers/process-tree.ts";
import { pluginConf } from "./config.ts";

export type Pressure = "nominal" | "elevated" | "shedding" | "critical";

export interface HostStats {
	cpus: number;
	load1: number;
	load5: number;
	load15: number;
	loadPerCore: number;
	freeMemBytes: number;
	totalMemBytes: number;
	diskFreeBytes: number;
	diskTotalBytes: number;
}

export interface OrphanCandidate {
	pid: number;
	home: string;
	reason: "home-missing" | "home-stale";
	ageMs?: number;
}

export interface ScratchCandidate {
	path: string;
	kind: "duckdb-temp" | "log-sql";
	ageMs: number;
}

/** Top-level entries of a folder (symlinks not counted), and how many are older than TIDY_AFTER by mtime. */
export interface DirHygiene { count: number; staleCount: number }

export interface HostVitals {
	at: string;
	host: HostStats;
	pressure: Pressure;
	orphans: OrphanCandidate[];
	scratchSpills: ScratchCandidate[];
	/** <home>/worktrees and <home>/contained (zeros without a home). */
	worktrees: DirHygiene;
	contained: DirHygiene;
}

export interface CustodianReceipt {
	at: string;
	dryRun: boolean;
	reapedPids: number[];
	skippedPids: number[];
	/** Historical receipts can contain removals. New runs always return an empty array. */
	removedSpills: string[];
	errors: string[];
	/** Report-only scratch candidates in either mode. No deletion is scheduled. */
	pendingSpills?: string[];
	/** Set when the daily tidy ran (its timestamp is the cooldown's clock), with what each pass removed. */
	tidyRan?: boolean;
	tidiedWorktrees?: number;
	tidiedContainers?: number;
	/** Why a requested tidy didn't run (dry run, not opted in, host not nominal, no home). Never makes a receipt worth writing alone. */
	tidySkipped?: string;
	/** Audit: the pressure zone verified right before a tidy ran, and that the operator opt-in was on. */
	tidyPressure?: Pressure;
	tidyOptIn?: true;
}

export interface PressureThresholds {
	/** loadPerCore at or above which each zone begins. */
	load: { elevated: number; shedding: number; critical: number };
	/** Free-disk fraction at or below which each zone begins. */
	diskFree: { elevated: number; shedding: number; critical: number };
	/** Absolute free-disk floor in bytes: below it the host is at least shedding, whatever the fraction. 0/unset: none. */
	minFreeDiskBytes?: number;
}

export const DEFAULT_SHED_LOAD_RATIO = 1.5;
export const DEFAULT_CRITICAL_LOAD_RATIO = 3;
/** 0: no absolute floor; only the free-disk fractions apply. */
export const DEFAULT_MIN_FREE_DISK_GB = 0;
const GIB = 2 ** 30;

export const DEFAULT_THRESHOLDS: PressureThresholds = {
	load: { elevated: 0.75, shedding: DEFAULT_SHED_LOAD_RATIO, critical: DEFAULT_CRITICAL_LOAD_RATIO },
	diskFree: { elevated: 0.15, shedding: 0.08, critical: 0.03 },
};

/** The plugin settings (custodian-plugin.ts configSchema) the live thresholds read. */
export const CUSTODIAN_SETTINGS = {
	shedLoadRatio: "custodian.shedLoadRatio",
	criticalLoadRatio: "custodian.criticalLoadRatio",
	minFreeDiskGb: "custodian.minFreeDiskGb",
	scheduledTidy: "custodian.scheduledTidy",
} as const;

/**
 * The operator's explicit opt-in to scheduled deletion (custodian.scheduledTidy). Default off: anything but a live,
 * registered `true` (unset, unregistered in this process, unreadable) is off, and the custodian stays report-only.
 */
export function scheduledTidyAllowed(home?: string): boolean {
	try { return pluginConf<boolean>(CUSTODIAN_SETTINGS.scheduledTidy, home) === true; } catch { return false; }
}

/**
 * Whether the scheduler (watchdog.ts) should ask for the audited tidy now: only with the operator opt-in, Log
 * answering its health check, a verified healthy (nominal) host, stale candidates present and the 24h cooldown passed.
 * Otherwise the stale counts stay what they are in the vitals: a report.
 */
export function scheduledTidyWanted(vitals: Pick<HostVitals, "pressure" | "worktrees" | "contained"> | undefined, gate: { optIn: boolean; healthOk: boolean; due: () => boolean }): boolean {
	if (!gate.optIn || !gate.healthOk || !vitals || vitals.pressure !== "nominal") return false;
	if (vitals.worktrees.staleCount + vitals.contained.staleCount <= 0) return false;
	return gate.due();
}

/**
 * The thresholds now: DEFAULT_THRESHOLDS overlaid with the custodian plugin's live settings (config.ts pluginConf).
 * Outside server boot (no plugin schema registered), or when a read fails, exactly DEFAULT_THRESHOLDS. The zones stay
 * ordered: elevated never above shedding, critical never below it.
 */
export function liveThresholds(home?: string): PressureThresholds {
	const num = (p: string): number | undefined => {
		try {
			const v = pluginConf<number>(p, home);
			return typeof v === "number" && Number.isFinite(v) ? v : undefined;
		} catch { return undefined; }
	};
	const shed = num(CUSTODIAN_SETTINGS.shedLoadRatio), crit = num(CUSTODIAN_SETTINGS.criticalLoadRatio), gb = num(CUSTODIAN_SETTINGS.minFreeDiskGb);
	if (shed === undefined && crit === undefined && gb === undefined) return DEFAULT_THRESHOLDS;
	const shedding = shed ?? DEFAULT_SHED_LOAD_RATIO;
	const critical = Math.max(shedding, crit ?? DEFAULT_CRITICAL_LOAD_RATIO);
	return {
		load: { elevated: Math.min(DEFAULT_THRESHOLDS.load.elevated, shedding), shedding, critical },
		diskFree: { ...DEFAULT_THRESHOLDS.diskFree },
		...(gb !== undefined && gb > 0 ? { minFreeDiskBytes: gb * GIB } : {}),
	};
}
export const DEFAULT_ORPHAN_MAX_AGE_MS = 2 * 60 * 60_000;
export const DEFAULT_SCRATCH_TTL_MS = 60 * 60_000;
export const RECEIPTS_FILE = "custodian-receipts.jsonl";
/** The same age limit as workers/jobs-lifecycle.ts TIDY_AFTER (custodian.test.ts holds them equal). */
export const TIDY_AFTER = 7 * 24 * 60 * 60_000;
export const TIDY_COOLDOWN_MS = 24 * 60 * 60_000;
const RECEIPTS_MAX = 500, RECEIPTS_KEEP = 250;
const ZONES: Pressure[] = ["nominal", "elevated", "shedding", "critical"];

// ---- Pressure ----

export function classifyPressure(v: Pick<HostStats, "loadPerCore" | "diskFreeBytes" | "diskTotalBytes">, t: PressureThresholds = liveThresholds()): Pressure {
	const byLoad = v.loadPerCore >= t.load.critical ? 3 : v.loadPerCore >= t.load.shedding ? 2 : v.loadPerCore >= t.load.elevated ? 1 : 0;
	let byDisk = 0;
	if (v.diskTotalBytes > 0) {
		const free = v.diskFreeBytes / v.diskTotalBytes;
		byDisk = free <= t.diskFree.critical ? 3 : free <= t.diskFree.shedding ? 2 : free <= t.diskFree.elevated ? 1 : 0;
		if (t.minFreeDiskBytes && v.diskFreeBytes < t.minFreeDiskBytes) byDisk = Math.max(byDisk, 2);
	}
	return ZONES[Math.max(byLoad, byDisk)];
}

// ---- Temp roots ----

/** The system temp roots: os.tmpdir() (and its realpath) plus the standard prefixes. */
export function defaultTempRoots(): string[] {
	const roots = new Set<string>([resolve(tmpdir()), "/tmp", "/private/tmp", "/var/tmp", "/private/var/tmp", "/var/folders", "/private/var/folders"]);
	try { roots.add(realpathSync(tmpdir())); } catch {}
	return [...roots];
}

/** True only when p is strictly below one of the roots (never the root itself). */
export function insideTempRoot(p: string, roots: string[]): boolean {
	if (!p.startsWith("/")) return false;
	const abs = resolve(p);
	return roots.some((r) => {
		const root = resolve(r);
		return abs !== root && abs.startsWith(root.endsWith(sep) ? root : root + sep);
	});
}

// ---- Orphans ----

export interface PsRow { pid: number; ppid: number; command: string; ageMs?: number }

const RUNNER_EXEC = /(?:^|[\s/])workers\/runner\.ts\s+exec(?:\s|$)/;

export function parseHomeArg(command: string): string | undefined {
	const m = /(?:^|\s)--home(?:=|\s+)(\S+)/.exec(command);
	return m?.[1];
}

/**
 * Pure core: which rows are Log test-runner orphans. A row matches only when ALL hold: ppid === 1; the command is
 * `workers/runner.ts exec`; its `--home` is strictly inside a temp root and isn't the live home; and that home is
 * missing or its mtime is older than maxAgeMs.
 */
export function findLogTestOrphans(
	psRows: PsRow[],
	existsSyncFn: (p: string) => boolean,
	statSyncFn: (p: string) => { mtimeMs: number },
	nowMs: number,
	tempRoots: string[],
	opts: { maxAgeMs?: number; liveHome?: string } = {},
): OrphanCandidate[] {
	const maxAgeMs = opts.maxAgeMs ?? DEFAULT_ORPHAN_MAX_AGE_MS;
	const live = opts.liveHome ? resolve(opts.liveHome) : undefined;
	const out: OrphanCandidate[] = [];
	for (const row of psRows) {
		if (row.ppid !== 1 || !Number.isInteger(row.pid) || row.pid <= 1) continue;
		if (!RUNNER_EXEC.test(row.command)) continue;
		const home = parseHomeArg(row.command);
		if (!home || !insideTempRoot(home, tempRoots)) continue;
		const abs = resolve(home);
		if (live && (abs === live || live.startsWith(abs + sep))) continue;
		let reason: OrphanCandidate["reason"] | undefined;
		try {
			if (!existsSyncFn(abs)) reason = "home-missing";
			else if (nowMs - statSyncFn(abs).mtimeMs > maxAgeMs) reason = "home-stale";
		} catch { continue; }
		if (reason) out.push({ pid: row.pid, home: abs, reason, ...(row.ageMs !== undefined ? { ageMs: row.ageMs } : {}) });
	}
	return out;
}

/** The real `ps` adapter: every process with ppid, command and age (empty when ps isn't available). */
export function listProcesses(): PsRow[] {
	const r = spawnSync("ps", ["-ww", "-eo", "pid=,ppid=,pgid=,uid=,etime=,args="], { encoding: "utf8", timeout: 3_000, maxBuffer: 8 << 20, env: { ...process.env, LC_ALL: "C" } });
	if (r.status !== 0 || r.error) return [];
	return parsePsOutput(r.stdout ?? "").map(({ pid, ppid, command, ageMs }) => ({ pid, ppid, command, ageMs }));
}

// ---- Scratch spills ----

export interface ScratchFs {
	readdirSync: (p: string) => string[];
	lstatSync: (p: string) => { mtimeMs: number; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean };
}
const realScratchFs: ScratchFs = { readdirSync: (p) => readdirSync(p), lstatSync: (p) => lstatSync(p) };

/** Top-level `duckdb_temp_*` files and `log-sql-*` directories in tmpRoot older than ttlMs. Symlinks are never followed. */
export function findScratchSpills(tmpRoot: string, nowMs: number, ttlMs = DEFAULT_SCRATCH_TTL_MS, fs: ScratchFs = realScratchFs): ScratchCandidate[] {
	let names: string[];
	try { names = fs.readdirSync(tmpRoot); } catch { return []; }
	const out: ScratchCandidate[] = [];
	for (const name of names) {
		const kind = name.startsWith("duckdb_temp_") ? "duckdb-temp" : name.startsWith("log-sql-") ? "log-sql" : undefined;
		if (!kind || name.includes("/") || name.includes(sep)) continue;
		const path = join(tmpRoot, name);
		try {
			const st = fs.lstatSync(path);
			if (st.isSymbolicLink()) continue;
			if (kind === "duckdb-temp" ? !st.isFile() : !st.isDirectory()) continue;
			const ageMs = nowMs - st.mtimeMs;
			if (ageMs > ttlMs) out.push({ path, kind, ageMs });
		} catch {}
	}
	return out;
}

// ---- Worktree and contained-dir hygiene ----

/** Counts dir's top-level entries and the stale ones. Read-only: lstat only, symlinks skipped, a missing dir is zeros. */
export function observeDir(dir: string, nowMs: number, staleAfterMs = TIDY_AFTER, fs: ScratchFs = realScratchFs): DirHygiene {
	let names: string[];
	try { names = fs.readdirSync(dir); } catch { return { count: 0, staleCount: 0 }; }
	let count = 0, staleCount = 0;
	for (const name of names) {
		if (!name || name.includes("/") || name.includes(sep)) continue;
		try {
			const st = fs.lstatSync(join(dir, name));
			if (st.isSymbolicLink()) continue;
			count++;
			if (nowMs - st.mtimeMs > staleAfterMs) staleCount++;
		} catch {}
	}
	return { count, staleCount };
}

export function observeHygiene(home: string, nowMs: number, fs: ScratchFs = realScratchFs): Pick<HostVitals, "worktrees" | "contained"> {
	return { worktrees: observeDir(join(home, "worktrees"), nowMs, TIDY_AFTER, fs), contained: observeDir(join(home, "contained"), nowMs, TIDY_AFTER, fs) };
}

/** When the daily tidy last ran, from receipts (ignoring ones dated more than a minute ahead), or undefined. */
export function lastTidyAt(receipts: CustodianReceipt[], nowMs: number): number | undefined {
	let last: number | undefined;
	for (const r of receipts) {
		const at = Date.parse(r.at);
		if (r.tidyRan && Number.isFinite(at) && at <= nowMs + 60_000 && (last === undefined || at > last)) last = at;
	}
	return last;
}

/** Whether TIDY_COOLDOWN_MS has passed since the last tidy recorded in <home>/custodian-receipts.jsonl. */
export function tidyDue(home: string, nowMs: number, receipts: CustodianReceipt[] = readCustodianReceipts(home, RECEIPTS_KEEP)): boolean {
	const last = lastTidyAt(receipts, nowMs);
	return last === undefined || nowMs - last >= TIDY_COOLDOWN_MS;
}

export type TidyRunner = (home: string, now: number) => Promise<{ worktrees: number; containers: number; errors: string[] }>;

/**
 * `rexcel tidy` in process: jobs-lifecycle.ts's tidyWorktrees then tidyContainers on <home>'s job store, each isolated
 * so one failing still lets the other run. Loaded lazily so the scheduler's pressure checks don't pull in the job code.
 */
export const realTidy: TidyRunner = async (home, now) => {
	const errors: string[] = [];
	let worktrees = 0, containers = 0;
	const fail = (e: unknown) => ({ worktrees, containers, errors: [`tidy: ${(e as Error).message}`] });
	const loaded = await Promise.all([import("../workers/jobs-lifecycle.ts"), import("../workers/jobs-store.ts")]).catch((e: unknown) => ({ failed: e }));
	if ("failed" in loaded) return fail(loaded.failed);
	const [lib, storeLib] = loaded;
	let store: ReturnType<typeof storeLib.openStore>;
	try { store = storeLib.openStore(home); } catch (e) { return fail(e); }
	let macros = "";
	try { macros = readFileSync(join(home, "macros"), "utf8"); } catch {}
	try { worktrees = lib.tidyWorktrees(store, macros, now).length; } catch (e) { errors.push(`tidyWorktrees: ${(e as Error).message}`); }
	try { containers = lib.tidyContainers(store, home, now).filter((l: string) => !l.startsWith("nothing ")).length; } catch (e) { errors.push(`tidyContainers: ${(e as Error).message}`); }
	return { worktrees, containers, errors };
};

// ---- Vitals ----

function disk(path: string): { diskFreeBytes: number; diskTotalBytes: number } {
	try {
		const s = statfsSync(path);
		return { diskFreeBytes: s.bavail * s.bsize, diskTotalBytes: s.blocks * s.bsize };
	} catch { return { diskFreeBytes: 0, diskTotalBytes: 0 }; }
}

export function sampleHostVitals(opts: { home?: string; maxAgeMs?: number; scratchTtlMs?: number; now?: number; thresholds?: PressureThresholds } = {}): HostVitals {
	const now = opts.now ?? Date.now();
	const { host, pressure } = samplePressure({ home: opts.home, thresholds: opts.thresholds });
	return {
		at: new Date(now).toISOString(),
		host,
		pressure,
		orphans: findLogTestOrphans(listProcesses(), existsSync, statSync, now, defaultTempRoots(), { maxAgeMs: opts.maxAgeMs, liveHome: opts.home }),
		scratchSpills: findScratchSpills(tmpdir(), now, opts.scratchTtlMs),
		...(opts.home ? observeHygiene(opts.home, now) : { worktrees: { count: 0, staleCount: 0 }, contained: { count: 0, staleCount: 0 } }),
	};
}

// ---- Reaping ----

export interface ReapDeps {
	listProcesses: () => PsRow[];
	exists: (p: string) => boolean;
	stat: (p: string) => { mtimeMs: number };
	kill: (pid: number, signal: NodeJS.Signals | 0) => void;
	sleep: (ms: number) => Promise<void>;
	now: () => number;
	tempRoots: string[];
	tmpRoot: string;
	scratchFs: ScratchFs;
	/** The host's pressure zone, read only when a tidy is requested. */
	pressure: () => Pressure;
	/** The operator opt-in to deletion (custodian.scheduledTidy), read only when a tidy is requested. */
	tidyOptIn: () => boolean;
	tidy: TidyRunner;
}

const realDeps = (): ReapDeps => ({
	listProcesses,
	exists: existsSync,
	stat: statSync,
	kill: (pid, sig) => { process.kill(pid, sig); },
	sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
	now: Date.now,
	tempRoots: defaultTempRoots(),
	tmpRoot: tmpdir(),
	scratchFs: realScratchFs,
	pressure: () => samplePressure().pressure,
	tidyOptIn: () => scheduledTidyAllowed(),
	tidy: realTidy,
});

const alive = (kill: ReapDeps["kill"], pid: number): boolean => {
	try { kill(pid, 0); return true; } catch { return false; }
};

/**
 * Report scratch candidates and, unless dryRun (the default), reap verified orphans. Each orphan is checked against a
 * fresh process list right before it's signalled: SIGTERM, then up to graceMs of polling, then SIGKILL. When `home`
 * is given and the receipt records anything, it is appended to <home>/custodian-receipts.jsonl.
 * With `tidy` and a home, it also runs the daily tidy (deps.tidy) when TIDY_COOLDOWN_MS has passed since the last one,
 * only with the operator opt-in (custodian.scheduledTidy, default off) and a host verified nominal right before it,
 * never on a dry run. The tidy itself keeps jobs-lifecycle.ts's dirty/live/ownership checks. Tidy failures land in
 * receipt.errors; they never throw.
 */
export async function reapCustodian(opts: { dryRun?: boolean; maxAgeMs?: number; home?: string; scratchTtlMs?: number; graceMs?: number; tidy?: boolean; deps?: Partial<ReapDeps> } = {}): Promise<CustodianReceipt> {
	const d: ReapDeps = { ...realDeps(), ...(opts.home ? { pressure: () => samplePressure({ home: opts.home }).pressure, tidyOptIn: () => scheduledTidyAllowed(opts.home) } : {}), ...opts.deps };
	const dryRun = opts.dryRun ?? true;
	const graceMs = opts.graceMs ?? 2_000;
	const find = (): OrphanCandidate[] => findLogTestOrphans(d.listProcesses(), d.exists, d.stat, d.now(), d.tempRoots, { maxAgeMs: opts.maxAgeMs, liveHome: opts.home });
	const receipt: CustodianReceipt = { at: new Date(d.now()).toISOString(), dryRun, reapedPids: [], skippedPids: [], removedSpills: [], errors: [] };
	const orphans = find();
	const spills = findScratchSpills(d.tmpRoot, d.now(), opts.scratchTtlMs, d.scratchFs);
	if (spills.length) receipt.pendingSpills = spills.map((s) => s.path);
	if (dryRun) {
		receipt.skippedPids = orphans.map((o) => o.pid);
	} else {
		const still = new Set(orphans.length ? find().map((o) => o.pid) : []);
		for (const o of orphans) {
			if (!still.has(o.pid)) { receipt.skippedPids.push(o.pid); continue; }
			try {
				d.kill(o.pid, "SIGTERM");
				for (let waited = 0; waited < graceMs && alive(d.kill, o.pid); waited += 100) await d.sleep(100);
				if (alive(d.kill, o.pid)) d.kill(o.pid, "SIGKILL");
				receipt.reapedPids.push(o.pid);
			} catch (e) {
				receipt.errors.push(`kill ${o.pid}: ${(e as Error).message}`);
			}
		}
	}
	if (opts.tidy) await runTidy(opts.home, dryRun, d, receipt);
	const eventful = receipt.reapedPids.length + receipt.skippedPids.length + receipt.errors.length + (receipt.pendingSpills?.length ?? 0) > 0 || !!receipt.tidyRan;
	if (opts.home && eventful) {
		try { appendCustodianReceipt(opts.home, receipt); } catch (e) { receipt.errors.push(`receipt: ${(e as Error).message}`); }
	}
	return receipt;
}

async function runTidy(home: string | undefined, dryRun: boolean, d: ReapDeps, receipt: CustodianReceipt): Promise<void> {
	if (!home) { receipt.tidySkipped = "no home"; return; }
	if (dryRun) { receipt.tidySkipped = "dry run"; return; }
	const now = d.now();
	let pressure: Pressure = "critical";
	try {
		if (!d.tidyOptIn()) { receipt.tidySkipped = "not opted in"; return; }
		if (!tidyDue(home, now)) return;
		pressure = d.pressure();
		if (pressure !== "nominal") { receipt.tidySkipped = `host ${pressure}`; return; }
	} catch (e) { receipt.errors.push(`tidy: ${(e as Error).message}`); return; }
	receipt.tidyRan = true;
	receipt.tidyOptIn = true;
	receipt.tidyPressure = pressure;
	try {
		const t = await d.tidy(home, now);
		receipt.tidiedWorktrees = t.worktrees;
		receipt.tidiedContainers = t.containers;
		receipt.errors.push(...t.errors);
	} catch (e) {
		receipt.tidiedWorktrees = 0;
		receipt.tidiedContainers = 0;
		receipt.errors.push(`tidy: ${(e as Error).message}`);
	}
}

// ---- Receipts ----

export function appendCustodianReceipt(home: string, receipt: CustodianReceipt): void {
	const file = join(home, RECEIPTS_FILE);
	appendFileSync(file, JSON.stringify(receipt) + "\n");
	const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
	if (lines.length > RECEIPTS_MAX) writeFileSync(file, lines.slice(-RECEIPTS_KEEP).join("\n") + "\n");
}

/** The most recent receipts, newest first. */
export function readCustodianReceipts(home: string, limit = 20): CustodianReceipt[] {
	let raw: string;
	try { raw = readFileSync(join(home, RECEIPTS_FILE), "utf8"); } catch { return []; }
	const out: CustodianReceipt[] = [];
	for (const line of raw.split("\n").filter(Boolean).reverse()) {
		if (out.length >= limit) break;
		try { out.push(JSON.parse(line) as CustodianReceipt); } catch {}
	}
	return out;
}

// ---- Backpressure ----

/** The cheap half of sampleHostVitals: load and disk only (no `ps`, no temp-dir scan), for hot paths like a scheduler tick. */
export function samplePressure(opts: { home?: string; thresholds?: PressureThresholds } = {}): Pick<HostVitals, "pressure" | "host"> {
	const n = Math.max(1, cpus().length);
	const [load1, load5, load15] = loadavg();
	const host: HostStats = {
		cpus: n, load1, load5, load15, loadPerCore: load1 / n,
		freeMemBytes: freemem(), totalMemBytes: totalmem(),
		...disk(opts.home && existsSync(opts.home) ? opts.home : tmpdir()),
	};
	return { host, pressure: classifyPressure(host, opts.thresholds ?? liveThresholds(opts.home)) };
}

const diskFreeFraction = (h: Pick<HostStats, "diskFreeBytes" | "diskTotalBytes">): number | undefined =>
	h.diskTotalBytes > 0 ? h.diskFreeBytes / h.diskTotalBytes : undefined;

/**
 * Whether background work (a daily round, a sweep) should wait: true in the shedding and critical zones. The reason
 * names what put the host there, load per core and/or free disk, with the numbers.
 */
export function shouldShedBackground(vitals: Pick<HostVitals, "pressure" | "host">, t: PressureThresholds = liveThresholds()): { shed: boolean; pressure: Pressure; reason?: string } {
	const { pressure, host } = vitals;
	if (pressure !== "shedding" && pressure !== "critical") return { shed: false, pressure };
	const parts: string[] = [];
	if (host.loadPerCore >= t.load.shedding) parts.push(`load/core ${host.loadPerCore.toFixed(2)} (shedding at ${t.load.shedding})`);
	const free = diskFreeFraction(host);
	if (free !== undefined && free <= t.diskFree.shedding) parts.push(`free disk ${(free * 100).toFixed(1)}% (shedding at ${t.diskFree.shedding * 100}%)`);
	else if (free !== undefined && t.minFreeDiskBytes && host.diskFreeBytes < t.minFreeDiskBytes) parts.push(`free disk ${(host.diskFreeBytes / GIB).toFixed(1)} GB (shedding below ${t.minFreeDiskBytes / GIB} GB)`);
	return { shed: true, pressure, reason: `host ${pressure}: ${parts.length ? parts.join(", ") : "pressure zone"}` };
}

/**
 * A shouldDefer for startListeners: defers `daily` rounds while the host sheds, sampling pressure at most once per
 * ttlMs (so a tick stays cheap) and only when a daily listener is about to run. Other sources are never deferred.
 */
export function pressureDeferral(opts: { home?: string; ttlMs?: number; now?: () => number; sample?: () => Pick<HostVitals, "pressure" | "host"> } = {}): (source: string) => string | undefined {
	const ttlMs = Math.max(30_000, opts.ttlMs ?? 30_000);
	const now = opts.now ?? Date.now;
	const sample = opts.sample ?? (() => samplePressure({ home: opts.home }));
	let cached: { at: number; verdict: ReturnType<typeof shouldShedBackground> } | undefined;
	return (source) => {
		if (source !== "daily") return undefined;
		const t = now();
		let c = cached;
		if (!c || t - c.at >= ttlMs) {
			let verdict: ReturnType<typeof shouldShedBackground>;
			try { verdict = shouldShedBackground(sample(), liveThresholds(opts.home)); } catch { verdict = { shed: false, pressure: "nominal" }; }
			cached = c = { at: t, verdict };
		}
		return c.verdict.shed ? c.verdict.reason : undefined;
	};
}

// ---- Evidence ----

export interface CustodianEvidence {
	at: string;
	pressure: Pressure;
	loadPerCore: number;
	/** Free disk as a percentage, or null when the disk couldn't be read. */
	diskFreePct: number | null;
	orphanCount: number;
	scratchSpillCount: number;
	staleWorktreeCount: number;
	staleContainedCount: number;
	reapedLast24h: { pids: number; spills: number; runs: number };
	shouldShed: boolean;
	shedReason?: string;
	lastReceiptAt: string | null;
}

/**
 * A compact, read-only summary for evidence surfaces: counts only (no paths, no commands, no home names). It samples
 * and reads receipts; it never reaps, kills, removes or writes anything.
 */
export function custodianEvidenceSnapshot(home: string, opts: { sample?: HostVitals; receipts?: CustodianReceipt[]; now?: number } = {}): CustodianEvidence {
	const now = opts.now ?? Date.now();
	const v = opts.sample ?? sampleHostVitals({ home, now });
	const receipts = opts.receipts ?? readCustodianReceipts(home, RECEIPTS_KEEP);
	const since = now - 24 * 60 * 60_000;
	const reapedLast24h = { pids: 0, spills: 0, runs: 0 };
	let last: number | undefined;
	for (const r of receipts) {
		const at = Date.parse(r.at);
		if (!Number.isFinite(at)) continue;
		if (last === undefined || at > last) last = at;
		if (r.dryRun || at < since || at > now + 60_000) continue;
		reapedLast24h.runs++;
		reapedLast24h.pids += r.reapedPids?.length ?? 0;
		reapedLast24h.spills += r.removedSpills?.length ?? 0;
	}
	const free = diskFreeFraction(v.host);
	const shed = shouldShedBackground(v, liveThresholds(home));
	return {
		at: v.at,
		pressure: v.pressure,
		loadPerCore: Math.round(v.host.loadPerCore * 100) / 100,
		diskFreePct: free === undefined ? null : Math.round(free * 1000) / 10,
		orphanCount: v.orphans.length,
		scratchSpillCount: v.scratchSpills.length,
		staleWorktreeCount: v.worktrees?.staleCount ?? 0,
		staleContainedCount: v.contained?.staleCount ?? 0,
		reapedLast24h,
		shouldShed: shed.shed,
		...(shed.reason ? { shedReason: shed.reason } : {}),
		lastReceiptAt: last === undefined ? null : new Date(last).toISOString(),
	};
}
