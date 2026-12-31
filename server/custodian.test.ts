import assert from "node:assert/strict";
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	appendCustodianReceipt,
	scheduledTidyAllowed,
	scheduledTidyWanted,
	classifyPressure,
	custodianEvidenceSnapshot,
	pressureDeferral,
	samplePressure,
	shouldShedBackground,
	findLogTestOrphans,
	findScratchSpills,
	insideTempRoot,
	lastTidyAt,
	observeDir,
	observeHygiene,
	TIDY_AFTER,
	TIDY_COOLDOWN_MS,
	tidyDue,
	readCustodianReceipts,
	reapCustodian,
	RECEIPTS_FILE,
	sampleHostVitals,
	type CustodianReceipt,
	type HostStats,
	type HostVitals,
	type PsRow,
	type ReapDeps,
	type ScratchFs,
	type TidyRunner,
	DEFAULT_CRITICAL_LOAD_RATIO,
	DEFAULT_MIN_FREE_DISK_GB,
	DEFAULT_SHED_LOAD_RATIO,
	DEFAULT_THRESHOLDS,
	liveThresholds,
} from "./custodian.ts";
import { custodianPlugin } from "./custodian-plugin.ts";
import { change, registerPluginSchema, unregisterPluginSchema } from "./config.ts";
import { createPluginRegistry, declaredConfigSchemas, type PluginHelpers } from "./plugins.ts";
import { TIDY_AFTER as LIFECYCLE_TIDY_AFTER } from "../workers/jobs-lifecycle.ts";

const GB = 2 ** 30;
const NOW = 1_800_000_000_000;
const H = 60 * 60_000;
const ROOTS = ["/tmp", "/var/folders"];
const runner = (home: string) => `/usr/local/bin/node /Users/me/Code/log/workers/runner.ts exec job-1 --home ${home}`;

test("classifyPressure covers all four zones by load and by disk headroom", () => {
	const disk = { diskFreeBytes: 500 * GB, diskTotalBytes: 1000 * GB };
	assert.equal(classifyPressure({ loadPerCore: 0.2, ...disk }), "nominal");
	assert.equal(classifyPressure({ loadPerCore: 1.0, ...disk }), "elevated");
	assert.equal(classifyPressure({ loadPerCore: 2.0, ...disk }), "shedding");
	assert.equal(classifyPressure({ loadPerCore: 4.0, ...disk }), "critical");
	assert.equal(classifyPressure({ loadPerCore: 0.1, diskFreeBytes: 100 * GB, diskTotalBytes: 1000 * GB }), "elevated");
	assert.equal(classifyPressure({ loadPerCore: 0.1, diskFreeBytes: 50 * GB, diskTotalBytes: 1000 * GB }), "shedding");
	assert.equal(classifyPressure({ loadPerCore: 0.1, diskFreeBytes: 10 * GB, diskTotalBytes: 1000 * GB }), "critical");
	// The worse of the two wins; an unknown disk (0 total) doesn't count.
	assert.equal(classifyPressure({ loadPerCore: 1.0, diskFreeBytes: 10 * GB, diskTotalBytes: 1000 * GB }), "critical");
	assert.equal(classifyPressure({ loadPerCore: 0.1, diskFreeBytes: 0, diskTotalBytes: 0 }), "nominal");
	// Custom thresholds.
	const t = { load: { elevated: 0.1, shedding: 0.2, critical: 0.3 }, diskFree: { elevated: 0, shedding: 0, critical: 0 } };
	assert.equal(classifyPressure({ loadPerCore: 0.25, ...disk }, t), "shedding");
});

test("insideTempRoot is strict: never the root itself, never a lookalike prefix, never relative", () => {
	assert.equal(insideTempRoot("/tmp/log-test-abc", ROOTS), true);
	assert.equal(insideTempRoot("/tmp", ROOTS), false);
	assert.equal(insideTempRoot("/tmp/", ROOTS), false);
	assert.equal(insideTempRoot("/tmpfoo/x", ROOTS), false);
	assert.equal(insideTempRoot("/tmp/../Users/me/.log", ROOTS), false);
	assert.equal(insideTempRoot("tmp/x", ROOTS), false);
	assert.equal(insideTempRoot("/Users/me/.log", ROOTS), false);
});

test("findLogTestOrphans matches only ppid-1 runner exec processes with a gone or stale temp home", () => {
	const homes: Record<string, number> = {
		"/tmp/log-fresh": NOW - 5 * 60_000,
		"/tmp/log-stale": NOW - 3 * H,
		"/var/folders/xy/T/log-stale2": NOW - 3 * H,
		"/Users/me/.log": NOW - 30 * 24 * H,
	};
	const exists = (p: string) => p in homes;
	const stat = (p: string) => ({ mtimeMs: homes[p] });
	const rows: PsRow[] = [
		{ pid: 101, ppid: 1, command: runner("/tmp/log-deleted") }, // home gone: match
		{ pid: 102, ppid: 1, command: runner("/tmp/log-stale") }, // stale temp home: match
		{ pid: 103, ppid: 1, command: `/usr/bin/bun /x/workers/runner.ts exec j2 --home=/var/folders/xy/T/log-stale2` }, // = form: match
		{ pid: 201, ppid: 1, command: runner("/Users/me/.log") }, // live configured home: never
		{ pid: 202, ppid: 1, command: runner("/Users/me/.log-gone") }, // missing but outside temp: never
		{ pid: 203, ppid: 4242, command: runner("/tmp/log-deleted") }, // not ppid 1: never
		{ pid: 204, ppid: 1, command: "/usr/bin/python3 server.py --home /tmp/log-deleted" }, // not Log: never
		{ pid: 205, ppid: 1, command: "/usr/bin/node /x/workers/runner.ts kick --home /tmp/log-deleted" }, // not exec: never
		{ pid: 206, ppid: 1, command: runner("/tmp/log-fresh") }, // fresh temp home: never
		{ pid: 207, ppid: 1, command: "/usr/bin/node /x/workers/runner.ts exec j3" }, // no --home: never
		{ pid: 208, ppid: 1, command: runner("/tmp") }, // the temp root itself: never
		{ pid: 209, ppid: 1, command: "/usr/bin/node /x/notworkers/runner.ts.bak exec --home /tmp/log-deleted" }, // lookalike: never
		{ pid: 1, ppid: 1, command: runner("/tmp/log-deleted") }, // init: never
	];
	const found = findLogTestOrphans(rows, exists, stat, NOW, ROOTS);
	assert.deepEqual(found.map((o) => [o.pid, o.reason]), [[101, "home-missing"], [102, "home-stale"], [103, "home-stale"]]);

	// A temp live home (tests run Log in a temp home) is excluded, as is anything inside it.
	assert.deepEqual(findLogTestOrphans(rows, exists, stat, NOW, ROOTS, { liveHome: "/tmp/log-stale" }).map((o) => o.pid), [101, 103]);
	// A larger maxAgeMs spares stale homes but still matches deleted ones.
	assert.deepEqual(findLogTestOrphans(rows, exists, stat, NOW, ROOTS, { maxAgeMs: 4 * H }).map((o) => o.pid), [101]);
	// A stat that throws skips the row rather than matching it.
	assert.deepEqual(findLogTestOrphans([rows[1]], exists, () => { throw new Error("EACCES"); }, NOW, ROOTS), []);
});

const fakeFs = (entries: Record<string, { mtimeMs: number; type: "file" | "dir" | "link" }>): ScratchFs => ({
	readdirSync: () => Object.keys(entries),
	lstatSync: (p) => {
		const e = entries[p.slice(p.lastIndexOf("/") + 1)];
		if (!e) throw new Error("ENOENT");
		return { mtimeMs: e.mtimeMs, isFile: () => e.type === "file", isDirectory: () => e.type === "dir", isSymbolicLink: () => e.type === "link" };
	},
});

test("findScratchSpills finds only expired duckdb_temp_* files and log-sql-* dirs", () => {
	const old = NOW - 2 * H, fresh = NOW - 60_000;
	const fs = fakeFs({
		"duckdb_temp_storage-1.tmp": { mtimeMs: old, type: "file" },
		"log-sql-abc": { mtimeMs: old, type: "dir" },
		"duckdb_temp_fresh": { mtimeMs: fresh, type: "file" },
		"log-sql-fresh": { mtimeMs: fresh, type: "dir" },
		"duckdb_temp_dir": { mtimeMs: old, type: "dir" },
		"log-sql-file": { mtimeMs: old, type: "file" },
		"log-sql-link": { mtimeMs: old, type: "link" },
		"state.db": { mtimeMs: old, type: "file" },
		"my-repo": { mtimeMs: old, type: "dir" },
	});
	const found = findScratchSpills("/tmp", NOW, undefined, fs);
	assert.deepEqual(found.map((s) => [s.path, s.kind]), [["/tmp/duckdb_temp_storage-1.tmp", "duckdb-temp"], ["/tmp/log-sql-abc", "log-sql"]]);
	assert.deepEqual(findScratchSpills("/tmp", NOW, 3 * H, fs), []);
	assert.deepEqual(findScratchSpills("/nope", NOW, undefined, { ...fs, readdirSync: () => { throw new Error("ENOENT"); } }), []);
});

function harness(home: string) {
	const killed: Array<[number, string | number]> = [];
	const living = new Set([101, 102]);
	const rows: PsRow[] = [
		{ pid: 101, ppid: 1, command: runner("/tmp/log-deleted") },
		{ pid: 102, ppid: 1, command: runner("/tmp/log-stubborn") },
		{ pid: 300, ppid: 1, command: runner(home) },
		{ pid: 301, ppid: 1, command: "/usr/sbin/sshd" },
	];
	const deps = {
		listProcesses: () => rows.filter((r) => living.has(r.pid) || r.pid >= 300),
		exists: (p: string) => p === home,
		stat: () => ({ mtimeMs: NOW }),
		kill: (pid: number, sig: NodeJS.Signals | 0) => {
			if (sig === 0) { if (!living.has(pid)) throw new Error("ESRCH"); return; }
			killed.push([pid, sig]);
			if (pid === 101 || sig === "SIGKILL") living.delete(pid); // 102 ignores SIGTERM
		},
		sleep: async () => {},
		now: () => NOW,
		tempRoots: ROOTS,
		tmpRoot: "/tmp",
		scratchFs: fakeFs({ "log-sql-old": { mtimeMs: NOW - 2 * H, type: "dir" }, "notes.txt": { mtimeMs: NOW - 9 * H, type: "file" } }),
	};
	return { deps, killed };
}

test("reapCustodian dry run touches nothing; a real run signals only verified orphans and writes a receipt", async () => {
	const home = mkdtempSync(join(tmpdir(), "custodian-test-"));
	try {
		const dry = harness(home);
		const r1 = await reapCustodian({ home, deps: dry.deps }); // dryRun defaults to true
		assert.equal(r1.dryRun, true);
		assert.deepEqual(dry.killed, []);
		assert.deepEqual(r1.reapedPids, []);
		assert.deepEqual(r1.skippedPids, [101, 102]);
		assert.deepEqual(r1.removedSpills, []);
		assert.deepEqual(r1.pendingSpills, ["/tmp/log-sql-old"]);

		const real = harness(home);
		const r2 = await reapCustodian({ home, dryRun: false, graceMs: 300, deps: real.deps });
		assert.equal(r2.dryRun, false);
		assert.deepEqual(real.killed, [[101, "SIGTERM"], [102, "SIGTERM"], [102, "SIGKILL"]]);
		assert.ok(!real.killed.some(([pid]) => pid >= 300), "the live home's worker and other programs are never signalled");
		assert.deepEqual(r2.reapedPids, [101, 102]);
		assert.deepEqual(r2.removedSpills, []);
		assert.deepEqual(r2.pendingSpills, r1.pendingSpills);
		assert.deepEqual(r2.errors, []);

		const receipts = readCustodianReceipts(home);
		assert.equal(receipts.length, 2);
		assert.deepEqual(receipts[0], r2); // newest first
		assert.equal(receipts[1].dryRun, true);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("scratch candidates survive a real run with an active query or missing process evidence", async (t) => {
	const tmpRoot = mkdtempSync(join(tmpdir(), "custodian-test-"));
	t.after(() => rmSync(tmpRoot, { recursive: true, force: true }));
	const foreign = join(tmpRoot, "duckdb_temp_foreign");
	const active = join(tmpRoot, "log-sql-active");
	const stale = join(tmpRoot, "log-sql-stale");
	mkdirSync(active);
	mkdirSync(stale);
	const query = join(active, "query");
	for (const file of [foreign, query, join(stale, "data")]) writeFileSync(file, "keep");
	const fd = openSync(query, "r");
	try {
		for (const path of [foreign, active, stale]) utimesSync(path, 0, new Date(NOW - 30 * 24 * H));
		for (const rows of [[{ pid: 42, ppid: 7, command: "duckdb " + query }], []]) {
			const deps = { tmpRoot, now: () => NOW, listProcesses: () => rows, kill: () => assert.fail("unexpected signal") };
			const r = await reapCustodian({ dryRun: false, deps });
			assert.deepEqual(r.pendingSpills?.sort(), [foreign, active, stale]);
			assert.deepEqual(r.removedSpills, []);
			assert.deepEqual(r.errors, []);
			for (const file of [foreign, query, join(stale, "data")]) assert.equal(readFileSync(file, "utf8"), "keep");
		}
	} finally { closeSync(fd); }
});

test("reapCustodian skips an orphan that vanishes before re-verification and records kill errors", async () => {
	const home = mkdtempSync(join(tmpdir(), "custodian-test-"));
	try {
		const h = harness(home);
		let calls = 0;
		const base = h.deps.listProcesses;
		h.deps.listProcesses = () => (++calls === 1 ? base() : base().filter((r) => r.pid !== 101));
		const kill = h.deps.kill;
		h.deps.kill = (pid, sig) => { if (pid === 102 && sig === "SIGTERM") throw new Error("EPERM"); kill(pid, sig); };
		const r = await reapCustodian({ home, dryRun: false, deps: h.deps });
		assert.deepEqual(r.skippedPids, [101]);
		assert.deepEqual(r.reapedPids, []);
		assert.deepEqual(r.errors, ["kill 102: EPERM"]);
		assert.deepEqual(h.killed, []);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("reapCustodian with nothing to do writes no receipt", async () => {
	const home = mkdtempSync(join(tmpdir(), "custodian-test-"));
	try {
		const h = harness(home);
		h.deps.listProcesses = () => [];
		h.deps.scratchFs = fakeFs({});
		const r = await reapCustodian({ home, dryRun: false, deps: h.deps });
		assert.deepEqual([r.reapedPids, r.skippedPids, r.removedSpills, r.errors], [[], [], [], []]);
		assert.equal(existsSync(join(home, RECEIPTS_FILE)), false);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("custodian receipts are bounded JSONL, newest first, tolerant of bad lines", () => {
	const home = mkdtempSync(join(tmpdir(), "custodian-test-"));
	try {
		assert.deepEqual(readCustodianReceipts(home), []);
		const rec = (i: number): CustodianReceipt => ({ at: new Date(NOW + i).toISOString(), dryRun: false, reapedPids: [i], skippedPids: [], removedSpills: [], errors: [] });
		for (let i = 0; i < 501; i++) appendCustodianReceipt(home, rec(i));
		const all = readCustodianReceipts(home, 1_000);
		assert.equal(all.length, 250);
		assert.deepEqual(all[0].reapedPids, [500]);
		assert.deepEqual(all[249].reapedPids, [251]);
		writeFileSync(join(home, RECEIPTS_FILE), `not json\n${JSON.stringify(rec(7))}\n`);
		assert.deepEqual(readCustodianReceipts(home, 5).map((r) => r.reapedPids[0]), [7]);
		assert.equal(readCustodianReceipts(home, 0).length, 0);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("sampleHostVitals returns a well-formed snapshot on this host", () => {
	const home = mkdtempSync(join(tmpdir(), "custodian-test-"));
	try {
		mkdirSync(join(home, "sub"));
		const v = sampleHostVitals({ home });
		assert.ok(Date.parse(v.at) > 0);
		assert.ok(v.host.cpus >= 1);
		assert.ok(v.host.totalMemBytes > 0);
		assert.equal(v.host.loadPerCore, v.host.load1 / v.host.cpus);
		assert.ok(["nominal", "elevated", "shedding", "critical"].includes(v.pressure));
		assert.ok(Array.isArray(v.orphans) && Array.isArray(v.scratchSpills));
		assert.ok(!v.orphans.some((o) => o.home === home));
	} finally { rmSync(home, { recursive: true, force: true }); }
});

const hostStats = (loadPerCore: number, freeFrac = 0.5): HostStats => ({
	cpus: 8, load1: loadPerCore * 8, load5: loadPerCore * 8, load15: loadPerCore * 8, loadPerCore,
	freeMemBytes: 8 * GB, totalMemBytes: 16 * GB, diskFreeBytes: freeFrac * 1000 * GB, diskTotalBytes: 1000 * GB,
});
const vitalsOf = (loadPerCore: number, freeFrac = 0.5, extra: Partial<HostVitals> = {}): HostVitals => {
	const host = hostStats(loadPerCore, freeFrac);
	return { at: new Date(NOW).toISOString(), host, pressure: classifyPressure(host), orphans: [], scratchSpills: [], worktrees: { count: 0, staleCount: 0 }, contained: { count: 0, staleCount: 0 }, ...extra };
};

test("shouldShedBackground sheds only in the shedding and critical zones, naming the cause", () => {
	const nominal = shouldShedBackground(vitalsOf(0.2));
	assert.deepEqual(nominal, { shed: false, pressure: "nominal" });
	const elevated = shouldShedBackground(vitalsOf(1.0));
	assert.deepEqual(elevated, { shed: false, pressure: "elevated" });
	const elevatedDisk = shouldShedBackground(vitalsOf(0.1, 0.12));
	assert.deepEqual(elevatedDisk, { shed: false, pressure: "elevated" });

	const shedLoad = shouldShedBackground(vitalsOf(2.0));
	assert.equal(shedLoad.shed, true);
	assert.equal(shedLoad.pressure, "shedding");
	assert.match(shedLoad.reason!, /load\/core 2\.00/);
	assert.doesNotMatch(shedLoad.reason!, /free disk/);

	const shedDisk = shouldShedBackground(vitalsOf(0.1, 0.05));
	assert.equal(shedDisk.shed, true);
	assert.equal(shedDisk.pressure, "shedding");
	assert.match(shedDisk.reason!, /free disk 5\.0%/);
	assert.doesNotMatch(shedDisk.reason!, /load/);

	const critical = shouldShedBackground(vitalsOf(4.0, 0.02));
	assert.equal(critical.shed, true);
	assert.equal(critical.pressure, "critical");
	assert.match(critical.reason!, /^host critical: /);
	assert.match(critical.reason!, /load\/core 4\.00/);
	assert.match(critical.reason!, /free disk 2\.0%/);

	// The zone given is trusted even when thresholds can't name a cause.
	const opaque = shouldShedBackground({ pressure: "critical", host: hostStats(0.1, 0.5) });
	assert.equal(opaque.shed, true);
	assert.match(opaque.reason!, /pressure zone/);
});

test("samplePressure is cheap and well-formed on this host", () => {
	const v = samplePressure({ home: tmpdir() });
	assert.ok(["nominal", "elevated", "shedding", "critical"].includes(v.pressure));
	assert.ok(v.host.cpus >= 1);
	assert.equal(v.pressure, classifyPressure(v.host));
});

test("pressureDeferral defers only daily, caches its sample for at least 30s, and lets go when pressure drops", () => {
	let t = NOW;
	let load = 2.0;
	let samples = 0;
	const defer = pressureDeferral({ now: () => t, ttlMs: 1, sample: () => { samples++; return vitalsOf(load); } });
	assert.equal(defer("software"), undefined);
	assert.equal(defer("mesh"), undefined);
	assert.equal(samples, 0, "non-daily sources never sample");
	assert.match(defer("daily")!, /shedding/);
	assert.equal(samples, 1);
	load = 0.2;
	t += 29_000;
	assert.match(defer("daily")!, /shedding/, "still cached inside 30s (ttl floor)");
	assert.equal(samples, 1);
	t += 1_000;
	assert.equal(defer("daily"), undefined);
	assert.equal(samples, 2);
	// A failing sampler never defers.
	const broken = pressureDeferral({ sample: () => { throw new Error("no statfs"); } });
	assert.equal(broken("daily"), undefined);
});

test("custodianEvidenceSnapshot summarises vitals and the last 24h of real reaps, read-only and path-free", () => {
	const home = mkdtempSync(join(tmpdir(), "log-custodian-ev-"));
	try {
		const iso = (ms: number) => new Date(ms).toISOString();
		const receipts: CustodianReceipt[] = [
			{ at: iso(NOW - 1 * H), dryRun: false, reapedPids: [11, 12], skippedPids: [], removedSpills: ["/tmp/duckdb_temp_a"], errors: [] },
			{ at: iso(NOW - 5 * H), dryRun: false, reapedPids: [], skippedPids: [13], removedSpills: ["/tmp/log-sql-x", "/tmp/log-sql-y"], errors: [] },
			{ at: iso(NOW - 30 * 60_000), dryRun: true, reapedPids: [], skippedPids: [14], removedSpills: [], errors: [], pendingSpills: ["/tmp/log-sql-z"] },
			{ at: iso(NOW - 30 * H), dryRun: false, reapedPids: [15], skippedPids: [], removedSpills: [], errors: [] },
			{ at: "not a date", dryRun: false, reapedPids: [16], skippedPids: [], removedSpills: [], errors: [] },
		];
		const sample = vitalsOf(2.0, 0.5, {
			orphans: [{ pid: 101, home: "/tmp/log-gone", reason: "home-missing" }, { pid: 102, home: "/tmp/log-old", reason: "home-stale" }],
			scratchSpills: [{ path: "/tmp/duckdb_temp_q", kind: "duckdb-temp", ageMs: 2 * H }],
			worktrees: { count: 5, staleCount: 3 },
			contained: { count: 2, staleCount: 1 },
		});
		const ev = custodianEvidenceSnapshot(home, { sample, receipts, now: NOW });
		assert.deepEqual(ev, {
			at: iso(NOW),
			pressure: "shedding",
			loadPerCore: 2,
			diskFreePct: 50,
			orphanCount: 2,
			scratchSpillCount: 1,
			staleWorktreeCount: 3,
			staleContainedCount: 1,
			reapedLast24h: { pids: 2, spills: 3, runs: 2 },
			shouldShed: true,
			shedReason: ev.shedReason,
			lastReceiptAt: iso(NOW - 30 * 60_000),
		});
		assert.match(ev.shedReason!, /load\/core/);
		assert.doesNotMatch(JSON.stringify(ev), /\/tmp\//, "no paths leak into evidence");
		assert.equal(existsSync(join(home, RECEIPTS_FILE)), false, "reading never writes a receipt");

		const calm = custodianEvidenceSnapshot(home, { sample: vitalsOf(0.1, 0.5, { host: { ...hostStats(0.1), diskTotalBytes: 0, diskFreeBytes: 0 } }), receipts: [], now: NOW });
		assert.equal(calm.shouldShed, false);
		assert.equal(calm.shedReason, undefined);
		assert.equal(calm.diskFreePct, null);
		assert.equal(calm.lastReceiptAt, null);
		assert.equal(calm.staleWorktreeCount, 0);
		assert.equal(calm.staleContainedCount, 0);
		assert.deepEqual(calm.reapedLast24h, { pids: 0, spills: 0, runs: 0 });

		// Without injected receipts it reads <home>/custodian-receipts.jsonl.
		appendCustodianReceipt(home, receipts[0]);
		const fromDisk = custodianEvidenceSnapshot(home, { sample, now: NOW });
		assert.deepEqual(fromDisk.reapedLast24h, { pids: 2, spills: 1, runs: 1 });
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

// ---- Worktree and contained-dir hygiene, and the daily tidy ----

const D = 24 * H;
const snapshot = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String).sort()
	.map((p) => `${p}:${lstatSync(join(dir, p)).mtimeMs}`);

test("TIDY_AFTER is jobs-lifecycle.ts's age limit, and the cooldown is a day", () => {
	assert.equal(TIDY_AFTER, LIFECYCLE_TIDY_AFTER);
	assert.equal(TIDY_COOLDOWN_MS, D);
});

test("observeDir counts top-level entries and stale ones, skips symlinks, and never changes anything", (t) => {
	const home = mkdtempSync(join(tmpdir(), "custodian-hyg-"));
	const outside = mkdtempSync(join(tmpdir(), "custodian-out-"));
	t.after(() => { rmSync(home, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
	const now = Date.now();
	const wt = join(home, "worktrees"), ct = join(home, "contained");
	for (const [dir, name, ageDays] of [[wt, "log-a", 10], [wt, "log-b", 8], [wt, "log-c", 1], [ct, "run-x", 9], [ct, "run-y", 0]] as const) {
		mkdirSync(join(dir, name), { recursive: true });
		writeFileSync(join(dir, name, "deep"), "x");
		utimesSync(join(dir, name, "deep"), new Date(now - 30 * D), new Date(now - 30 * D)); // nested age never counts
		utimesSync(join(dir, name), new Date(now - ageDays * D), new Date(now - ageDays * D));
	}
	writeFileSync(join(wt, "stray-file"), "x");
	utimesSync(join(wt, "stray-file"), new Date(now - 20 * D), new Date(now - 20 * D));
	// Old symlinks (to a dir and dangling) are neither counted nor followed.
	mkdirSync(join(outside, "big"));
	symlinkSync(join(outside, "big"), join(wt, "link-dir"));
	symlinkSync(join(outside, "gone"), join(ct, "link-dangling"));
	const before = [snapshot(home), snapshot(outside)];

	assert.deepEqual(observeDir(wt, now), { count: 4, staleCount: 3 });
	assert.deepEqual(observeHygiene(home, now), { worktrees: { count: 4, staleCount: 3 }, contained: { count: 2, staleCount: 1 } });
	assert.deepEqual(observeDir(join(home, "missing"), now), { count: 0, staleCount: 0 });
	assert.deepEqual(observeDir(wt, now, 30 * D), { count: 4, staleCount: 0 });
	assert.deepEqual([snapshot(home), snapshot(outside)], before, "observation mutates nothing");

	const v = sampleHostVitals({ home });
	assert.deepEqual([v.worktrees, v.contained], [{ count: 4, staleCount: 3 }, { count: 2, staleCount: 1 }]);
	assert.deepEqual(sampleHostVitals().worktrees, { count: 0, staleCount: 0 });
	const ev = custodianEvidenceSnapshot(home);
	assert.equal(ev.staleWorktreeCount, 3);
	assert.equal(ev.staleContainedCount, 1);
	assert.doesNotMatch(JSON.stringify(ev), /log-a|run-x|custodian-hyg|worktrees|contained/, "counts only");
	assert.equal(existsSync(join(home, RECEIPTS_FILE)), false, "the snapshot writes no receipt");
	assert.deepEqual([snapshot(home), snapshot(outside)], before);
});

test("observeDir tolerates entries that vanish between readdir and lstat", () => {
	const fs: ScratchFs = {
		readdirSync: () => ["ok", "gone", "a/b"],
		lstatSync: (p) => {
			if (p.endsWith("gone")) throw new Error("ENOENT");
			return { mtimeMs: NOW - 8 * D, isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
		},
	};
	assert.deepEqual(observeDir("/x", NOW, TIDY_AFTER, fs), { count: 1, staleCount: 1 });
});

test("lastTidyAt and tidyDue read the newest tidy receipt, ignoring non-tidy, bad and far-future ones", () => {
	const r = (at: string, tidyRan?: boolean): CustodianReceipt => ({ at, dryRun: false, reapedPids: [], skippedPids: [], removedSpills: [], errors: [], ...(tidyRan ? { tidyRan } : {}) });
	const iso = (ms: number) => new Date(ms).toISOString();
	const receipts = [r(iso(NOW - 1 * H)), r(iso(NOW - 20 * H), true), r(iso(NOW - 30 * H), true), r("nope", true), r(iso(NOW + 5 * D), true)];
	assert.equal(lastTidyAt(receipts, NOW), NOW - 20 * H);
	assert.equal(lastTidyAt([], NOW), undefined);
	assert.equal(tidyDue("/nonexistent", NOW, receipts), false);
	assert.equal(tidyDue("/nonexistent", NOW + 4 * H, receipts), true);
	assert.equal(tidyDue("/nonexistent", NOW, [r(iso(NOW - 2 * H))]), true, "no tidy yet: due");
	assert.equal(tidyDue("/nonexistent", NOW, [r(iso(NOW + 5 * D), true)]), true, "a far-future stamp can't block tidy forever");
});

const tidyHarness = (opts: { pressure?: HostVitals["pressure"]; result?: Awaited<ReturnType<TidyRunner>>; throws?: boolean; optIn?: boolean } = {}) => {
	const calls: { home: string; now: number }[] = [];
	let t = NOW;
	const deps: Partial<ReapDeps> = {
		listProcesses: () => [],
		scratchFs: fakeFs({ "log-sql-old": { mtimeMs: NOW - 2 * H, type: "dir" } }),
		tmpRoot: "/tmp",
		now: () => t,
		kill: () => assert.fail("no signal expected"),
		pressure: () => opts.pressure ?? "nominal",
		tidyOptIn: () => opts.optIn ?? true,
		tidy: async (home, now) => {
			calls.push({ home, now });
			if (opts.throws) throw new Error("store locked");
			return opts.result ?? { worktrees: 2, containers: 3, errors: [] };
		},
	};
	return { deps, calls, advance: (ms: number) => { t += ms; } };
};

test("the daily tidy runs once per 24h cooldown and records its counts in the receipt", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "custodian-tidy-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const h = tidyHarness();
	const r1 = await reapCustodian({ home, dryRun: false, tidy: true, deps: h.deps });
	assert.deepEqual(h.calls, [{ home, now: NOW }]);
	assert.equal(r1.tidyRan, true);
	assert.equal(r1.tidiedWorktrees, 2);
	assert.equal(r1.tidiedContainers, 3);
	assert.deepEqual(r1.removedSpills, [], "scratch stays report-only");
	assert.deepEqual(r1.pendingSpills, ["/tmp/log-sql-old"]);
	assert.deepEqual(readCustodianReceipts(home)[0], r1);

	h.advance(23 * H);
	const r2 = await reapCustodian({ home, dryRun: false, tidy: true, deps: h.deps });
	assert.equal(h.calls.length, 1, "inside the cooldown: no second tidy");
	assert.equal(r2.tidyRan, undefined);
	assert.equal(r2.tidySkipped, undefined);

	h.advance(1 * H);
	const r3 = await reapCustodian({ home, dryRun: false, tidy: true, deps: h.deps });
	assert.equal(h.calls.length, 2, "24h on: due again");
	assert.equal(r3.tidyRan, true);

	// Without the tidy option nothing tidies, whatever the cooldown.
	h.advance(3 * D);
	await reapCustodian({ home, dryRun: false, deps: h.deps });
	assert.equal(h.calls.length, 2);
});

test("the daily tidy is skipped on a dry run, a critical host or without a home, and its failures are recorded", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "custodian-tidy-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const dry = tidyHarness();
	const r1 = await reapCustodian({ home, tidy: true, deps: dry.deps });
	assert.equal(r1.dryRun, true);
	assert.equal(r1.tidySkipped, "dry run");
	assert.equal(r1.tidyRan, undefined);
	assert.deepEqual(dry.calls, []);

	const crit = tidyHarness({ pressure: "critical" });
	const r2 = await reapCustodian({ home, dryRun: false, tidy: true, deps: crit.deps });
	assert.equal(r2.tidySkipped, "host critical");
	assert.deepEqual(crit.calls, []);

	const nohome = tidyHarness();
	const r3 = await reapCustodian({ dryRun: false, tidy: true, deps: nohome.deps });
	assert.equal(r3.tidySkipped, "no home");
	assert.deepEqual(nohome.calls, []);
	assert.equal(lastTidyAt(readCustodianReceipts(home), NOW), undefined, "skips never start the cooldown");

	// A skip alone isn't worth a receipt.
	const quiet = mkdtempSync(join(tmpdir(), "custodian-tidy-"));
	t.after(() => rmSync(quiet, { recursive: true, force: true }));
	const q = tidyHarness({ pressure: "critical" });
	q.deps.scratchFs = fakeFs({});
	await reapCustodian({ home: quiet, dryRun: false, tidy: true, deps: q.deps });
	assert.equal(existsSync(join(quiet, RECEIPTS_FILE)), false);

	const partial = tidyHarness({ result: { worktrees: 1, containers: 0, errors: ["tidyContainers: container ls hung"] } });
	const r4 = await reapCustodian({ home, dryRun: false, tidy: true, deps: partial.deps });
	assert.deepEqual([r4.tidyRan, r4.tidiedWorktrees, r4.tidiedContainers, r4.errors], [true, 1, 0, ["tidyContainers: container ls hung"]]);

	const boom = mkdtempSync(join(tmpdir(), "custodian-tidy-"));
	t.after(() => rmSync(boom, { recursive: true, force: true }));
	const b = tidyHarness({ throws: true });
	const r5 = await reapCustodian({ home: boom, dryRun: false, tidy: true, deps: b.deps });
	assert.deepEqual([r5.tidyRan, r5.tidiedWorktrees, r5.tidiedContainers, r5.errors], [true, 0, 0, ["tidy: store locked"]]);
	assert.deepEqual(r5.removedSpills, []);
	assert.equal(readCustodianReceipts(boom)[0].tidyRan, true, "a failed tidy still starts the cooldown");
});

test("historical receipts without tidy fields still read and summarise", () => {
	const home = mkdtempSync(join(tmpdir(), "custodian-tidy-"));
	try {
		writeFileSync(join(home, RECEIPTS_FILE), JSON.stringify({ at: new Date(NOW - H).toISOString(), dryRun: false, reapedPids: [1], skippedPids: [], removedSpills: ["/tmp/old"], errors: [] }) + "\n");
		assert.equal(tidyDue(home, NOW), true);
		const ev = custodianEvidenceSnapshot(home, { sample: vitalsOf(0.1), now: NOW });
		assert.deepEqual(ev.reapedLast24h, { pids: 1, spills: 1, runs: 1 });
	} finally { rmSync(home, { recursive: true, force: true }); }
});

// ---- Custodian as a standard plugin (custodian-plugin.ts) ----

const custodianHome = (t: { after: (fn: () => void) => void }): string => {
	const home = mkdtempSync(join(tmpdir(), "log-custodian-plugin-"));
	writeFileSync(join(home, "log.sqlite"), "");
	t.after(() => rmSync(home, { recursive: true, force: true }));
	return home;
};

test("custodianPlugin is a standard plugin whose three hot-apply settings register with no refusals", (t) => {
	unregisterPluginSchema();
	t.after(() => unregisterPluginSchema());
	const plugin = custodianPlugin({ home: tmpdir() });
	assert.equal(plugin.name, "custodian");
	assert.equal(plugin.kind, "standard");
	assert.ok(plugin.description);
	const schema = plugin.configSchema!;
	assert.deepEqual(Object.keys(schema), ["custodian.shedLoadRatio", "custodian.criticalLoadRatio", "custodian.minFreeDiskGb", "custodian.scheduledTidy"]);
	assert.equal(schema["custodian.shedLoadRatio"].default, DEFAULT_SHED_LOAD_RATIO);
	assert.equal(schema["custodian.criticalLoadRatio"].default, DEFAULT_CRITICAL_LOAD_RATIO);
	assert.equal(schema["custodian.minFreeDiskGb"].default, DEFAULT_MIN_FREE_DISK_GB);
	assert.equal(schema["custodian.scheduledTidy"].type, "switch");
	assert.equal(schema["custodian.scheduledTidy"].default, false, "scheduled deletion is opt-in");
	for (const def of Object.values(schema)) assert.equal(def.applies, undefined, "hot-apply: no restart");
	const report = registerPluginSchema(declaredConfigSchemas([plugin]));
	assert.deepEqual(report.rejected, []);
	assert.equal(report.registered.length, 4);
	const reg = createPluginRegistry({ enabled: { all: true, names: new Set() } }).register(custodianPlugin());
	assert.equal(reg.manifests()[0].kind, "standard");
	assert.deepEqual(reg.manifests()[0].settings, Object.keys(schema));
});

test("live custodian settings move classifyPressure and shouldShedBackground, and revert cleanly", (t) => {
	unregisterPluginSchema();
	t.after(() => unregisterPluginSchema());
	const home = custodianHome(t);
	const prev = process.env.LOG_HOME;
	process.env.LOG_HOME = home;
	t.after(() => { if (prev === undefined) delete process.env.LOG_HOME; else process.env.LOG_HOME = prev; });

	// Outside server boot (nothing registered): exactly the defaults.
	assert.equal(liveThresholds(home), DEFAULT_THRESHOLDS);
	const host = hostStats(1.0, 0.5);
	assert.equal(classifyPressure(host), "elevated");
	assert.equal(shouldShedBackground({ host, pressure: classifyPressure(host) }).shed, false);

	assert.deepEqual(registerPluginSchema(declaredConfigSchemas([custodianPlugin({ home })])).rejected, []);
	// Registered but unset: the declared defaults, same zones.
	assert.deepEqual(liveThresholds(home).load, DEFAULT_THRESHOLDS.load);
	assert.equal(liveThresholds(home).minFreeDiskBytes, undefined);
	assert.equal(classifyPressure(host), "elevated");

	change({ set: { "custodian.shedLoadRatio": 0.8, "custodian.criticalLoadRatio": 2 } }, "test", home, undefined, { mirror: false });
	assert.equal(classifyPressure(host), "shedding", "default thresholds read the live settings");
	assert.equal(classifyPressure(hostStats(2.5)), "critical");
	assert.equal(classifyPressure(hostStats(0.5)), "nominal");
	const shed = shouldShedBackground({ host, pressure: classifyPressure(host) });
	assert.equal(shed.shed, true);
	assert.match(shed.reason!, /shedding at 0\.8/);
	assert.equal(samplePressure({ home }).pressure, classifyPressure(samplePressure({ home }).host, liveThresholds(home)));

	// A critical level below shed is held at shed, and elevated never sits above shed.
	change({ set: { "custodian.shedLoadRatio": 0.5, "custodian.criticalLoadRatio": 0.2 } }, "test", home, undefined, { mirror: false });
	assert.deepEqual(liveThresholds(home).load, { elevated: 0.5, shedding: 0.5, critical: 0.5 });

	// The absolute free-disk floor sheds a host with a healthy fraction but too few bytes.
	change({ replace: { "custodian.minFreeDiskGb": 600 } }, "test", home, undefined, { mirror: false });
	const roomy = hostStats(0.1, 0.5); // 500 GB free of 1000
	assert.equal(classifyPressure(roomy), "shedding");
	const floor = shouldShedBackground({ host: roomy, pressure: classifyPressure(roomy) });
	assert.match(floor.reason!, /free disk 500\.0 GB \(shedding below 600 GB\)/);

	// Reverting the overrides, then forgetting the schema, restores the defaults exactly.
	change({ replace: {} }, "test", home, undefined, { mirror: false });
	assert.deepEqual(liveThresholds(home).load, DEFAULT_THRESHOLDS.load);
	assert.equal(classifyPressure(host), "elevated");
	assert.equal(classifyPressure(roomy), "nominal");
	unregisterPluginSchema("custodian");
	assert.equal(liveThresholds(home), DEFAULT_THRESHOLDS);
});

test("GET /api/custodian through the plugin registry returns the vitals and the latest receipts", async (t) => {
	const home = custodianHome(t);
	const receipts: CustodianReceipt[] = [0, 1, 2].map((i) => ({ at: new Date(NOW + i * H).toISOString(), dryRun: i === 1, reapedPids: [i], skippedPids: [], removedSpills: [], errors: [] }));
	for (const r of receipts) appendCustodianReceipt(home, r);
	const reg = createPluginRegistry({ enabled: { all: true, names: new Set() } }).register(custodianPlugin({ home })).start({ home } as any);
	assert.deepEqual(reg.failed(), []);

	let sent: any;
	const helpers: PluginHelpers = { json: (_req, _res, v) => void (sent = v), body: async () => "" };
	const call = (method: string, path: string) => reg.handle({ method } as any, {} as any, new URL(path, "http://localhost"), helpers);

	assert.equal(await call("GET", "/api/custodian"), true);
	const expected = { ...sampleHostVitals({ home }), receipts: readCustodianReceipts(home, 20) };
	assert.deepEqual(Object.keys(sent).sort(), Object.keys(expected).sort());
	assert.deepEqual(sent.receipts, expected.receipts);
	assert.deepEqual(sent.receipts, readCustodianReceipts(home, 20));
	assert.equal(sent.receipts.length, 3);
	assert.deepEqual(sent.worktrees, expected.worktrees);
	assert.deepEqual(sent.contained, expected.contained);
	assert.equal(sent.pressure, classifyPressure(sent.host, liveThresholds(home)));
	assert.equal(sent.host.cpus, expected.host.cpus);
	assert.ok(Number.isFinite(Date.parse(sent.at)));

	// Other methods and paths fall through to the Kernel's routes.
	sent = undefined;
	assert.equal(await call("POST", "/api/custodian"), false);
	assert.equal(await call("GET", "/api/custodian/x"), false);
	assert.equal(sent, undefined);
});

// ---- Scheduled tidy safety gate: default-off operator opt-in and a verified healthy host (synthetic fixtures only) ----

test("scheduled tidy needs the opt-in: off is report-only, never deletes, writes no receipt and leaves the cooldown", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "custodian-gate-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const off = tidyHarness({ optIn: false });
	off.deps.scratchFs = fakeFs({});
	const r = await reapCustodian({ home, dryRun: false, tidy: true, deps: off.deps });
	assert.deepEqual(off.calls, [], "no tidy without the opt-in");
	assert.equal(r.tidySkipped, "not opted in");
	assert.equal(r.tidyRan, undefined);
	assert.equal(existsSync(join(home, RECEIPTS_FILE)), false, "a skip alone isn't worth a receipt");
	assert.equal(tidyDue(home, NOW), true);

	// Opt-in off with scratch present: the scratch is reported, still never removed.
	const offScratch = tidyHarness({ optIn: false });
	const r2 = await reapCustodian({ home, dryRun: false, tidy: true, deps: offScratch.deps });
	assert.deepEqual(offScratch.calls, []);
	assert.deepEqual(r2.removedSpills, []);
	assert.deepEqual(r2.pendingSpills, ["/tmp/log-sql-old"]);
	assert.equal(readCustodianReceipts(home)[0].tidyRan, undefined);
});

test("scheduled tidy with the opt-in runs only on a nominal host and audits the gate in its receipt", async (t) => {
	for (const pressure of ["elevated", "shedding", "critical"] as const) {
		const home = mkdtempSync(join(tmpdir(), "custodian-gate-"));
		t.after(() => rmSync(home, { recursive: true, force: true }));
		const h = tidyHarness({ pressure });
		const r = await reapCustodian({ home, dryRun: false, tidy: true, deps: h.deps });
		assert.deepEqual(h.calls, [], `no tidy on a ${pressure} host`);
		assert.equal(r.tidySkipped, `host ${pressure}`);
		assert.equal(lastTidyAt(readCustodianReceipts(home), NOW), undefined);
	}
	const home = mkdtempSync(join(tmpdir(), "custodian-gate-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const h = tidyHarness({ result: { worktrees: 3, containers: 44, errors: [] } });
	const r = await reapCustodian({ home, dryRun: false, tidy: true, deps: h.deps });
	assert.deepEqual(h.calls, [{ home, now: NOW }]);
	const audit = readCustodianReceipts(home)[0];
	assert.deepEqual(audit, r);
	assert.deepEqual(
		[audit.tidyRan, audit.tidyOptIn, audit.tidyPressure, audit.tidiedWorktrees, audit.tidiedContainers, audit.dryRun],
		[true, true, "nominal", 3, 44, false],
	);
	assert.deepEqual(audit.removedSpills, [], "scratch stays report-only");

	// A dry run with the opt-in on still deletes nothing.
	const dry = tidyHarness();
	assert.equal((await reapCustodian({ home, tidy: true, deps: dry.deps })).tidySkipped, "dry run");
	assert.deepEqual(dry.calls, []);
});

test("scheduledTidyWanted asks for a tidy only with opt-in, Log healthy, a nominal host, stale candidates and the cooldown", () => {
	const v = (pressure: HostVitals["pressure"], stale = 2) => ({ pressure, worktrees: { count: 5, staleCount: stale }, contained: { count: 0, staleCount: 0 } });
	let dueCalls = 0;
	const gate = (over: Partial<{ optIn: boolean; healthOk: boolean; due: boolean }> = {}) => ({
		optIn: over.optIn ?? true, healthOk: over.healthOk ?? true, due: () => { dueCalls++; return over.due ?? true; },
	});
	assert.equal(scheduledTidyWanted(v("nominal"), gate()), true);
	assert.equal(scheduledTidyWanted(v("nominal"), gate({ optIn: false })), false);
	assert.equal(scheduledTidyWanted(v("nominal"), gate({ healthOk: false })), false, "Log not answering: unhealthy");
	assert.equal(scheduledTidyWanted(v("elevated"), gate()), false);
	assert.equal(scheduledTidyWanted(v("shedding"), gate()), false);
	assert.equal(scheduledTidyWanted(v("critical"), gate()), false);
	assert.equal(scheduledTidyWanted(v("nominal", 0), gate()), false, "nothing stale");
	assert.equal(scheduledTidyWanted(v("nominal"), gate({ due: false })), false, "inside the cooldown");
	assert.equal(scheduledTidyWanted(undefined, gate()), false, "no vitals: nothing verified");
	dueCalls = 0;
	scheduledTidyWanted(v("nominal"), gate({ optIn: false }));
	assert.equal(dueCalls, 0, "off: the receipts aren't even read");
});

test("the opt-in is read live from config, default off, and reapCustodian honours it with a home", async (t) => {
	unregisterPluginSchema();
	t.after(() => unregisterPluginSchema());
	const home = custodianHome(t);
	assert.equal(scheduledTidyAllowed(home), false, "unregistered in this process: off");
	assert.deepEqual(registerPluginSchema(declaredConfigSchemas([custodianPlugin({ home })])).rejected, []);
	assert.equal(scheduledTidyAllowed(home), false, "registered, unset: off");

	const h = tidyHarness();
	delete h.deps.tidyOptIn; // the live setting decides
	const r1 = await reapCustodian({ home, dryRun: false, tidy: true, deps: h.deps });
	assert.equal(r1.tidySkipped, "not opted in");
	assert.deepEqual(h.calls, []);

	change({ set: { "custodian.scheduledTidy": true } }, "test", home, undefined, { mirror: false });
	assert.equal(scheduledTidyAllowed(home), true);
	const r2 = await reapCustodian({ home, dryRun: false, tidy: true, deps: h.deps });
	assert.equal(r2.tidyRan, true);
	assert.equal(r2.tidyOptIn, true);
	assert.equal(h.calls.length, 1);

	change({ set: { "custodian.scheduledTidy": false } }, "test", home, undefined, { mirror: false });
	assert.equal(scheduledTidyAllowed(home), false, "turned back off");
});
