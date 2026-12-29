// job_land: an owner app lands a finished direct worker job's branch over MCP, so no thread takes a turn to run
// `rexcel land` (docs/scoped-mcp.md). Only a direct MCP agent job (via "mcp:") that ended DONE.
//
//   check  what a land would do: branch, commits, files, the repo's check, conflicts with main. Changes nothing.
//   pr     the rebased branch pushed to the repo's GitHub remote as job/<id>, and a pull request opened for it. The
//          default for a repo with a GitHub remote. Never merges, never deploys; main is untouched.
//   land   `rexcel land`: landJob, the one landing path. Only for a repo with no remote, so a protected main is never
//          moved behind its remote's back.
//
// check and pr are landJob's own dry run (workers/jobs-worktree.ts { dryRun }): the same lock, the same clean repo
// (safegit fresh; a contained job's commits read from its git dir only by jobRef and fetchShas), the same rebase and
// repo check, stopped before anything is written. pr pushes from that clean repo, which holds only objects hashed on
// arrival: never from the job's worktree or git dir. The push and `gh pr create` are behind `publish` (injectable);
// the default below needs the network and a GitHub sign-in on the host, and is not exercised by the tests.
//
// Replies never carry a host path, a remote URL or the check's raw environment: reasons and output go through redact.
// A PR is recorded on the job (pr), so a second call returns it; calls for one job run one at a time.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { landJob } from "../workers/jobs-worktree.ts";
import { openStore } from "../workers/jobs-store.ts";
import { drop, git as sgit } from "../workers/safegit.ts";
import { redact } from "./mcp-jobs.ts";
import { repoSlugFromRemote, type JobPrReceipt } from "./pr-reconcile.ts";

const execFileAsync = promisify(execFile);

export const jobLandInput = z.strictObject({
	id: z.string().regex(/^run-\d{8}-\d{6}-[0-9a-f]{6}$/),
	/** Absent: pr for a repo with a GitHub remote, else check. */
	mode: z.enum(["check", "pr", "land"]).optional(),
});
export type JobLandInput = z.output<typeof jobLandInput>;

export interface PrRequest {
	/** owner/name on GitHub. */
	repo: string;
	/** The remote to push to (never returned to the caller). */
	remote: string;
	/** A clean repo (safegit fresh) holding head. */
	dir: string;
	head: string;
	branch: string;
	base: string;
	title: string;
	body: string;
}
export type Publish = (r: PrRequest) => Promise<{ url: string; number: number }>;

const PR_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/;
const gh = async (args: string[]) => (await execFileAsync("gh", args, { encoding: "utf8", timeout: 60_000 })).stdout;
/** UNTESTED (the tests use a fake): needs the network and the host's git and gh sign-ins. An existing PR for the head
 * branch (any state) is returned as is. The push forces only job/<id>, the job's own branch, never a base branch. */
export const ghPublish: Publish = async (r) => {
	const found = JSON.parse((await gh(["pr", "list", "--repo", r.repo, "--head", r.branch, "--state", "all", "--json", "url,number", "--limit", "1"])) || "[]")[0];
	if (found?.url) return { url: found.url, number: found.number };
	// From the clean repo: --template= made it, so it has no hooks or config of its own; the host's own git config
	// supplies the sign-in.
	await execFileAsync("git", ["-C", r.dir, "-c", "core.hooksPath=/dev/null", "push", "-q", "--no-verify", r.remote, `+${r.head}:refs/heads/${r.branch}`], { timeout: 300_000 });
	const out = await gh(["pr", "create", "--repo", r.repo, "--head", r.branch, "--base", r.base, "--title", r.title, "--body", r.body]);
	const m = out.match(PR_URL);
	if (!m) throw new Error("gh pr create gave no URL");
	return { url: m[0], number: Number(m[1]) };
};

/** Server-wide follow-up, set once by log.ts: a new PR goes to the PR reconciler, which links it to its todo. */
export const jobLandHooks: { follow?: (job: JobPrReceipt) => Promise<unknown> } = {};

export interface JobLandContext {
	home: string;
	app: string;
	publish?: Publish;
	follow?: (job: JobPrReceipt) => Promise<unknown>;
	now?: () => number;
}

const deny = (code: string): never => {
	throw new Error(`denied: ${code}`);
};
const oneLine = (s: string) => redact(s).split("\n")[0].slice(0, 300);

/** The repo's remotes: whether it has any, and origin's GitHub slug and URL if origin is on GitHub. */
const remotesOf = (repo: string) => {
	const names = sgit(repo, ["remote"]);
	if (!names.ok) return deny("workspace_unavailable");
	const url = names.out.split("\n").includes("origin") ? sgit(repo, ["remote", "get-url", "origin"]).out : "";
	const slug = repoSlugFromRemote(url);
	return { any: !!names.out.trim(), ...(slug && { slug, url }) };
};

// landJob is untyped JavaScript in a .ts file; its result is read field by field.
type Candidate = Record<string, any>;
const report = (job: any, c: Candidate) => {
	const check = !c.check ? { ran: false, ok: true } : {
		ran: true,
		ok: !!c.check.ok,
		command: oneLine(String(c.check.cmd ?? "")),
		...(c.check.why && { why: oneLine(c.check.why) }),
		...(c.check.out && { out: redact(c.check.out).slice(-4000) }),
	};
	const canLand = !!c.ok && (c.count ?? 0) > 0 && check.ok;
	return {
		id: job.id,
		branch: job.branch,
		...(c.onto && { onto: c.onto }),
		...(c.count !== undefined && { commits: c.count }),
		...(c.files && { filesChanged: c.files.length, files: c.files.slice(0, 200) }),
		check,
		conflicts: c.conflicts ?? [],
		canLand,
		...(!c.ok && { reason: oneLine(c.reason ?? "unknown") }),
		...(c.ok && !c.count && { reason: "nothing to land" }),
	};
};

const prOf = (pr: any) => ({ url: pr.url, number: pr.number, repo: pr.repo, head: pr.head, branch: pr.branch });
const running = new Map<string, Promise<void>>();

export function landMcpJob(ctx: JobLandContext, a: JobLandInput): Promise<Record<string, unknown>> {
	const next = (running.get(a.id) ?? Promise.resolve()).then(() => landOne(ctx, a));
	const done: Promise<void> = next.then(
		() => {},
		() => {},
	).finally(() => {
		if (running.get(a.id) === done) running.delete(a.id);
	});
	running.set(a.id, done);
	return next;
}

async function landOne(ctx: JobLandContext, a: JobLandInput): Promise<Record<string, unknown>> {
	const store = openStore(ctx.home);
	const job = store.read(a.id);
	// Like job_receipt: any owner app may land any direct MCP agent job by its ID; nothing else is visible.
	if (!job || job.runner !== "structured" || job.kind !== "agent" || !String(job.via ?? "").startsWith("mcp:")) return deny("unknown_job");
	if (job.end === undefined || job.outcome !== "DONE") return deny("job_not_done");
	if (job.data || !job.repo || !job.branch) return deny("job_has_no_branch");
	const remotes = remotesOf(job.repo);
	const mode = a.mode ?? (remotes.slug ? "pr" : "check");
	const base = { id: job.id, mode, branch: job.branch };
	if (job.pr) return { ...base, replayed: true, pr: prOf(job.pr) };
	if (job.landed) return { ...base, replayed: true, landed: { commit: job.landed.commit, onto: job.landed.onto, commits: job.landed.count ?? 0 } };

	if (mode === "land") {
		if (remotes.any) return deny("repo_has_a_remote");
		const r: Candidate = landJob(store, job);
		if (!r.ok) return deny(`not_landed (${oneLine(r.reason)})`);
		return { ...base, replayed: false, landed: { commit: r.commit, onto: r.onto, commits: r.count } };
	}
	if (mode === "pr" && !remotes.slug) return deny("no_github_remote");

	const c: Candidate = landJob(store, job, Date.now(), { dryRun: true, keep: mode === "pr" });
	try {
		const seen = report(job, c);
		if (mode === "check") return { ...base, ...seen };
		if (seen.conflicts.length) return deny("conflicts_with_main");
		if (!c.ok) return deny(`not_landable (${seen.reason})`);
		if (!c.count) return deny("nothing_to_land");
		const name = String(job.name ?? job.id).replace(/\s+/g, " ").trim();
		const by = String(job.via);
		const body = [
			`Work of direct worker job ${job.id}, submitted by MCP app ${by.slice(4)}${job.from ? ` for thread ${job.from}` : ""}; opened by job_land (MCP app ${ctx.app}). Not merged: merging and deploying are a person's call.`,
			"",
			`- ${c.count} commit${c.count === 1 ? "" : "s"}, rebased onto ${c.onto}; ${seen.filesChanged} file${seen.filesChanged === 1 ? "" : "s"} changed`,
			`- Repo check: ${!seen.check.ran ? "none declared" : seen.check.ok ? "passed" : `failed${"why" in seen.check ? ` (${seen.check.why})` : ""}`}`,
			`- Model: ${job.model ?? "unknown"}, account: ${job.account ?? "unknown"}`,
			"",
			`Job: ${job.id}`,
			...(job.todo ? [`Todo: ${job.todo}`] : []),
		].join("\n");
		const req: PrRequest = { repo: remotes.slug!, remote: remotes.url!, dir: c.dir, head: c.rebased, branch: job.branch, base: c.onto, title: `${name} (job ${job.id}, via ${by})`.slice(0, 200), body };
		const got = await (ctx.publish ?? ghPublish)(req);
		const pr = { url: got.url, number: got.number, repo: req.repo, head: req.head, branch: req.branch, base: req.base, by: `mcp:${ctx.app}`, at: (ctx.now ?? Date.now)() };
		const rec = store.read(job.id) ?? job;
		rec.pr = pr;
		rec.events = [...(rec.events ?? []), { at: pr.at, kind: "pr", text: `opened ${pr.url} (${c.count} commit${c.count === 1 ? "" : "s"} onto ${c.onto}) for MCP app ${ctx.app}` }];
		store.write(rec);
		// The todo learns of its PR as from a worker's receipt; nobody is woken.
		await (ctx.follow ?? jobLandHooks.follow)?.({ id: job.id, name: job.name, outcome: "DONE", result: `${pr.url} head ${pr.head}`, todo: job.todo, repo: job.repo, branch: job.branch, commit: pr.head }).catch(() => {});
		return { ...base, ...seen, replayed: false, pr: prOf(pr) };
	} finally {
		if (c.dir) drop(c.dir);
	}
}
