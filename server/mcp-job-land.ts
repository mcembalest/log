// job_land: an owner app lands a finished direct worker job's branch over MCP, so no thread takes a turn to run
// `rexcel land` (docs/scoped-mcp.md). Direct MCP jobs and contained native jobs (check only) that ended DONE.
//
//   check  the default. What a land would do: branch, commits, files, the repo's check, conflicts with main. Changes
//          nothing.
//   pr     only when asked for: the rebased branch pushed to the repo's GitHub remote as job/<id>, and a pull request
//          opened for it. The repo may be public, so the PR says only what its commits say, plus the job ID: never the
//          job's name (it can be task text), thread, todo, app or payer. A repo check that did not pass refuses it
//          unless `unverified` says to go on. Never merges, never deploys; main is untouched.
//   land   `rexcel land`: landJob, the one landing path. Only for a repo with no remote, so a protected main is never
//          moved behind its remote's back.
//
// check and pr are landJob's own dry run (workers/jobs-worktree.ts { dryRun }): the same lock, the same clean repo
// (safegit fresh; a contained job's commits read from its git dir only by jobRef and fetchShas), the same rebase and
// repo check, stopped before anything is written. pr pushes from that clean repo, which holds only objects hashed on
// arrival: never from the job's worktree or git dir. The push and `gh pr create` are behind `publish` (injectable).
//
// Replies never carry a host path, a remote URL or the check's raw environment: reasons and output go through redact.
// A PR is recorded on the job (pr), so a second call returns it; calls for one job run one at a time.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { branchOf, landJob } from "../workers/jobs-worktree.ts";
import { openStore } from "../workers/jobs-store.ts";
import { drop, git as sgit, jobGitDir } from "../workers/safegit.ts";
import { directJobOrigin, redact } from "../workers/job-submit.ts";
import { repoSlugFromRemote, type JobPrReceipt } from "./pr-reconcile.ts";

const execFileAsync = promisify(execFile);

export const jobLandInput = z.strictObject({
	id: z.string().regex(/^run-\d{8}-\d{6}-[0-9a-f]{6}$/),
	/** Absent: check. Publishing is always asked for by name. */
	mode: z.enum(["check", "pr", "land"]).default("check"),
	/** pr only: open it although the repo's check did not pass here (its own CI will judge). */
	unverified: z.boolean().default(false),
});
export type JobLandInput = z.input<typeof jobLandInput>;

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
export type Run = (cmd: "git" | "gh", args: string[], timeout: number) => Promise<string>;
const run: Run = async (cmd, args, timeout) => (await execFileAsync(cmd, args, { encoding: "utf8", timeout })).stdout;
/** The real push and PR. It creates job/<id> on the remote or finds it already at this head: a branch or an open or past
 * PR at any other head is refused, never overwritten or adopted. The tests give it a fake `run`; the real one needs the
 * network and the host's git and gh sign-ins. */
export const ghPublish = async (r: PrRequest, exec: Run = run): Promise<{ url: string; number: number }> => {
	type Found = { url: string; number: number; headRefOid: string; baseRefName: string };
	const found: Found[] = JSON.parse((await exec("gh", ["pr", "list", "--repo", r.repo, "--head", r.branch, "--state", "all", "--json", "url,number,headRefOid,baseRefName", "--limit", "20"], 60_000)) || "[]");
	const same = found.find((f) => f.headRefOid === r.head && f.baseRefName === r.base);
	if (same) return { url: same.url, number: same.number };
	if (found.length) return deny("remote_pr_differs");
	const ref = `refs/heads/${r.branch}`;
	const at = (await exec("git", ["-C", r.dir, "ls-remote", r.remote, ref], 60_000)).split(/\s/)[0];
	if (at && at !== r.head) return deny("remote_branch_differs");
	// From the clean repo: --template= made it, so it has no hooks or config of its own; the host's own git config
	// supplies the sign-in. The empty lease means "only if the branch does not exist", checked by the remote.
	if (!at) await exec("git", ["-C", r.dir, "-c", "core.hooksPath=/dev/null", "push", "-q", "--no-verify", `--force-with-lease=${ref}:`, r.remote, `${r.head}:${ref}`], 300_000);
	const out = await exec("gh", ["pr", "create", "--repo", r.repo, "--head", r.branch, "--base", r.base, "--title", r.title, "--body", r.body], 60_000);
	const m = out.match(PR_URL);
	if (!m) return deny("publish_failed");
	// The branch can move between the push and the PR: only a PR at exactly this head and base is recorded.
	const made: Found = JSON.parse(await exec("gh", ["pr", "view", m[1], "--repo", r.repo, "--json", "url,number,headRefOid,baseRefName"], 60_000));
	return made.headRefOid === r.head && made.baseRefName === r.base ? { url: m[0], number: Number(m[1]) } : deny("remote_pr_differs");
};

/** Server-wide follow-up, set once by log.ts: a new PR goes to the PR reconciler, which links it to its todo. */
export const jobLandHooks: { follow?: (job: JobPrReceipt) => Promise<unknown> } = {};

export interface JobLandContext {
	home: string;
	app: string;
	publish?: Publish;
	follow?: (job: JobPrReceipt) => Promise<unknown>;
	now?: () => number;
	/** Throws if the app may no longer do this. Asked again right before anything is published or landed. */
	authorize?: () => void;
}

class Denied extends Error {}
const deny = (code: string): never => {
	throw new Denied(`denied: ${code}`);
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
	const origin = job && directJobOrigin(job, a.id);
	if (!origin) return deny("unknown_job");
	if (job.end === undefined || job.outcome !== "DONE") return deny("job_not_done");
	if (job.data || !job.repo || !job.branch) return deny("job_has_no_branch");
	const mode = a.mode ?? "check";
	if (origin === "thread") {
		if (mode !== "check") return deny("native_check_only");
		// Never fall back to the host repository's branch for a native contained job.
		if (job.branch !== branchOf(a.id) || job.gitDir !== jobGitDir(ctx.home, a.id)) return deny("unknown_job");
	}
	const remotes = remotesOf(job.repo);
	const base = { id: job.id, mode, branch: job.branch };
	if (job.pr) return { ...base, replayed: true, pr: prOf(job.pr) };
	if (job.landed) return { ...base, replayed: true, landed: { commit: job.landed.commit, onto: job.landed.onto, commits: job.landed.count ?? 0 } };

	if (mode === "land") {
		if (remotes.any) return deny("repo_has_a_remote");
		ctx.authorize?.();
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
		if (!seen.check.ok && !a.unverified) return deny("repo_check_failed (fix it, or pass unverified to let the repo's CI judge)");
		const subjects = sgit(c.dir, ["log", "--reverse", "--format=%s", `${c.rebased}~${c.count}..${c.rebased}`]).out.split("\n").filter(Boolean);
		const body = [
			...(subjects.length > 1 ? [...subjects.map((x) => `- ${oneLine(x)}`), ""] : []),
			`Opened by \`job_land\` from a worker's branch, rebased onto ${c.onto}. Repo check before opening: ${!seen.check.ran ? "none declared" : seen.check.ok ? "passed" : "not passed, so this is unverified until CI has run"}.`,
			"",
			`Job: ${job.id}`,
		].join("\n");
		const req: PrRequest = { repo: remotes.slug!, remote: remotes.url!, dir: c.dir, head: c.rebased, branch: job.branch, base: c.onto, title: oneLine(subjects[0] ?? `Worker job ${job.id}`).slice(0, 200), body };
		ctx.authorize?.();
		// git and gh errors can quote a remote with credentials in it: the caller gets a code, the host's log the redacted line.
		const got = await (ctx.publish ?? ((q: PrRequest) => ghPublish(q)))(req).catch((e: any) => {
			if (e instanceof Denied) throw e;
			console.log("log: job_land publish failed", job.id, oneLine(String(e?.stderr || e?.message || e)).replace(/\/\/[^\s/@]+@/g, "//"));
			return deny("publish_failed");
		});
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
