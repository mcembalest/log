// Reconcile job ownership after a Rex session reports block_closed.
type Job = {
	id: string; block: string; kind: string; outcome: string; checks?: unknown;
	rexDeparture?: "checking" | "moved";
};
type Watcher = {
	run: (args: string[]) => Promise<unknown>;
	jobOn: (block: string) => Job | undefined;
	save: (job: Job) => void;
	event: (job: Job, kind: string, text: string) => void;
	settleMark: (job: Job, at: number, reason: string, opts: {final: boolean}) => unknown;
	clock: () => number;
	finish: (job: Job, outcome: string) => void;
	endRun: (job: Job, outcome: string, reason: string) => string | undefined | null;
	tell: (job: Job, kind: string, text: string, opts?: {sep: string}) => void;
};
export function trackDepartures({ run, jobOn, save, event, settleMark, clock, finish, endRun, tell }: Watcher) {
	// A transfer emits block_closed in the source session while the process keeps running.
	// Confirm absence across sessions before finalizing or releasing a job's worktree.
	const checkingClose = new Set<string>();
	const departure = async (block: string): Promise<"absent" | "present" | "unknown"> => {
		try {
			const sessions = JSON.parse(String(await run(["ls", "--json"]))).sessions;
			if (!Array.isArray(sessions) || !sessions.length) return "unknown";
			const lists = await Promise.all(sessions.map(async (s) => {
				if (typeof s?.session_id !== "string") return undefined;
				const raw = await run(["block", "ls", "-s", s.session_id, "--json"]);
				return raw && JSON.parse(String(raw)).blocks;
			}));
			if (lists.some((xs) => Array.isArray(xs) && xs.some((b) => b?.block_id === block))) return "present";
			return lists.every((xs) => Array.isArray(xs) && xs.every((b) => typeof b?.block_id === "string")) ? "absent" : "unknown";
		} catch { return "unknown"; }
	};
	const checkDeparture = async (block: string, id: string) => {
		if (checkingClose.has(block)) return;
		checkingClose.add(block);
		const state = await departure(block).finally(() => checkingClose.delete(block));
		const job = jobOn(block);
		if (!job || job.id !== id || !job.rexDeparture) return;
		if (state === "unknown") return;
		if (state === "present") {
			if (job.rexDeparture === "moved") return;
			job.rexDeparture = "moved";
			event(job, "moved", "Rex block still exists after leaving the session");
			save(job);
			return;
		}
		delete job.rexDeparture;
		if (settleMark(job, clock(), "read as its cel closed", { final: true })) return void finish(job, job.checks ? "closed" : job.outcome);
		if (job.kind === "agent" && !job.checks && job.outcome !== "queued") {
			const errLine = endRun(job, "closed", "closed before a result");
			tell(job, "closed", "before a result");
			if (errLine) tell(job, "#ERR", errLine, { sep: " · " });
		}
		finish(job, job.outcome === "queued" ? "removed" : "closed");
	};

	return {
		async observe(job: Job) {
			job.rexDeparture = "checking";
			save(job);
			await checkDeparture(job.block, job.id);
		},
		async retry(jobs: Job[], blocks: ReadonlySet<unknown>) {
			for (const job of jobs) {
				if (!job.rexDeparture || !job.block) continue;
				if (blocks.has(job.block)) { delete job.rexDeparture; save(job); }
				else await checkDeparture(job.block, job.id);
			}
		},
	};
}
