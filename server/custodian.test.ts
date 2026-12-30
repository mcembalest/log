import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	appendCustodianReceipt,
	classifyPressure,
	findLogTestOrphans,
	findScratchSpills,
	insideTempRoot,
	readCustodianReceipts,
	reapCustodian,
	RECEIPTS_FILE,
	sampleHostVitals,
	type CustodianReceipt,
	type PsRow,
	type ScratchFs,
} from "./custodian.ts";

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
	const killed: Array<[number, string | number]> = [], removed: string[] = [];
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
		rm: (p: string) => { removed.push(p); },
		sleep: async () => {},
		now: () => NOW,
		tempRoots: ROOTS,
		tmpRoot: "/tmp",
		scratchFs: fakeFs({ "log-sql-old": { mtimeMs: NOW - 2 * H, type: "dir" }, "notes.txt": { mtimeMs: NOW - 9 * H, type: "file" } }),
	};
	return { deps, killed, removed };
}

test("reapCustodian dry run touches nothing; a real run signals only verified orphans and writes a receipt", async () => {
	const home = mkdtempSync(join(tmpdir(), "custodian-test-"));
	try {
		const dry = harness(home);
		const r1 = await reapCustodian({ home, deps: dry.deps }); // dryRun defaults to true
		assert.equal(r1.dryRun, true);
		assert.deepEqual(dry.killed, []);
		assert.deepEqual(dry.removed, []);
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
		assert.deepEqual(real.removed, ["/tmp/log-sql-old"]);
		assert.deepEqual(r2.removedSpills, ["/tmp/log-sql-old"]);
		assert.deepEqual(r2.errors, []);

		const receipts = readCustodianReceipts(home);
		assert.equal(receipts.length, 2);
		assert.deepEqual(receipts[0], r2); // newest first
		assert.equal(receipts[1].dryRun, true);
	} finally { rmSync(home, { recursive: true, force: true }); }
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
