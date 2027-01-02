// For tests that start real jobs with LOG_RUN_LAUNCH=direct: each is a process of its own, and outlives a test that
// doesn't stop it. Call endRunners before deleting the test's home, on failure too.
import { spawnSync } from "node:child_process";
import { openStore } from "./jobs-store.ts";
import { reapProcessGroupSync } from "./process-tree.ts";

/** The pids of a home's runners, and of the `kick`s that launch more, read from the process table: a job just launched
 * has no pid on record. */
export const runnersOf = (home: string): number[] => {
	const r = spawnSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 16 << 20 });
	if (r.status !== 0) throw new Error(`ps failed: ${r.stderr || r.error?.message}`);
	return r.stdout
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => /\brunner\.ts (exec \S+(?: --attempt \d+)?|kick) --home /.test(l) && l.endsWith(` --home ${home}`))
		.map((l) => Number(l.split(" ", 1)[0]));
};

/** Stops every runner of a home and its program, and returns when they are gone. */
export const endRunners = async (home: string, graceMs = 5_000) => {
	const asked = new Set<number>();
	const deadline = Date.now() + graceMs;
	for (let pids = runnersOf(home); pids.length; pids = runnersOf(home)) {
		if (Date.now() > deadline) {
			const programs = openStore(home).all().filter((j) => !j.end && j.pid !== undefined && pids.includes(j.pid)).map((j) => j.pgid);
			for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch {}
			for (const pgid of programs) if (pgid) reapProcessGroupSync(pgid);
		}
		for (const pid of pids.filter((p) => !asked.has(p))) {
			asked.add(pid);
			try { process.kill(pid, "SIGTERM"); } catch {}
		}
		await new Promise((r) => setTimeout(r, 100));
	}
};
