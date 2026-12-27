// Todo detail and HTTP routes: GET /api/todos (live holdup lines) and GET /api/todos/<id> (declared work, commits,
// messages, and jobs for a todo modal).
import { execFile } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { MAIN, ORGANS } from "../server/organs.ts";
import { dataRootOf, HARD_FLAGS, hardEnv, inWritable, stagedGitAsync } from "../workers/safegit.ts";
import { taskTitle } from "../workers/sheet.ts";
import { HOME, liveLines, projectTodoPrs, type JobRecord, type StuckRecord, type TodoItem } from "./todos.ts";

export type ViewMessage = { id?: unknown; role?: string; at?: number; text?: string; cost?: number };
type CommitInfo = {
	repo: string;
	hash: string;
	at: number;
	subject: string;
	todos: string[];
	files: string[];
};
type CollapsedCommit = CommitInfo & { copies: number; landed: boolean };
export type TodoViewOptions = {
	todos: () => TodoItem[];
	messages: () => ViewMessage[];
	threadMessages?: (id?: number) => ViewMessage[] | Promise<ViewMessage[]>;
	dbPath?: string;
	jobs?: () => JobRecord[];
	stuck?: (block?: string) => StuckRecord | undefined;
	home?: string;
	repos?: () => string[];
};

const safeRealpath = (p: string): string => {
	try {
		return realpathSync(p);
	} catch {
		return resolve(p);
	}
};

// Canonical git common-dir for a checkout under ~/Code: distinguishes normal checkouts (primary .git dir), linked
// worktrees (.git file pointing at <main>/.git/worktrees/<name> whose commondir points back to <main>/.git), and
// submodules (.git file whose gitdir has no commondir). Rank prefers real primary dirs (2) > symlinks (1) > worktrees (0).
const gitCommonDir = (d: string): { key: string; rank: number } | null => {
	const dotGit = join(d, ".git");
	let st: ReturnType<typeof statSync>;
	try {
		st = statSync(dotGit);
	} catch {
		return null;
	}
	const symlink = (() => {
		try {
			return lstatSync(d).isSymbolicLink();
		} catch {
			return false;
		}
	})();
	if (st.isDirectory()) return { key: safeRealpath(dotGit), rank: symlink ? 1 : 2 };
	if (!st.isFile()) return null;
	try {
		const m = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m);
		if (!m) return null;
		const gitdir = resolve(d, m[1].trim());
		const commonFile = join(gitdir, "commondir");
		let common = gitdir;
		try {
			const rel = readFileSync(commonFile, "utf8").trim();
			if (rel) common = resolve(gitdir, rel);
		} catch {}
		return { key: safeRealpath(common), rank: 0 };
	} catch {
		return null;
	}
};

// Every repo log works in: each distinct git repository directly under codeDir (default ~/Code).
// Symlinks and linked worktrees share a canonical common-dir and are scanned once, preferring the real primary checkout.
export const discoverRepos = (codeDir = `${homedir()}/Code`): string[] => {
	let names: string[];
	try {
		names = readdirSync(codeDir).sort();
	} catch {
		return [];
	}
	const picked = new Map<string, { dir: string; rank: number }>();
	for (const n of names) {
		const d = join(codeDir, n);
		const info = gitCommonDir(d);
		if (!info) continue;
		const prev = picked.get(info.key);
		if (!prev || info.rank > prev.rank) picked.set(info.key, { dir: d, rank: info.rank });
	}
	return [...picked.values()].map((x) => x.dir);
};

// Hardened (workers/safegit.ts HARD_FLAGS, hardEnv). On a data repo
// (~/Artifacts: the log shell writes the tree) only through stagedGitAsync (its own .git over a Mac-only staging tree;
// these calls read history only, so nothing is copied); any other folder a container writes gets no git (skipped, as a
// failed git). The rest (~/Code/*) is read-only to every container.
const route = (cwd: string): { data?: string; no?: boolean } => {
	const d = dataRootOf(cwd);
	if (d && d.rel === "") return { data: d.root };
	return d || inWritable(cwd) ? { no: true } : {};
};
const run = async (cwd: string, args: string[], maxBuffer: number): Promise<{ ok: boolean; out: string }> => {
	const r = route(cwd);
	if (r.no) return { ok: false, out: "" };
	if (r.data) {
		const s = await stagedGitAsync(r.data, args, { timeout: 5000, maxBuffer });
		return { ok: s.status === 0, out: s.status === 0 ? s.stdout : "" };
	}
	return new Promise((resolve) =>
		execFile("git", [...HARD_FLAGS, "-C", cwd, ...args], { timeout: 5000, maxBuffer, env: hardEnv() }, (e, out) => resolve({ ok: !e, out: e ? "" : out })),
	);
};
const gitOk = async (cwd: string, args: string[]): Promise<boolean> => (await run(cwd, args, 1 << 20)).ok;
const git = async (cwd: string, args: string[]): Promise<string> => (await run(cwd, args, 4 << 20)).out;

// Commits in a repo (git log args): short hash, time, subject, Todo: trailer values and the files they touched.
const commits = async (repo: string, args: string[]): Promise<CommitInfo[]> => {
	const out = await git(repo, ["log", "--all", ...args, "--format=%x1e%h%x1f%ct%x1f%s%x1f%(trailers:key=Todo,valueonly,separator=%x2c)", "--name-only"]);
	return out
		.split("\x1e")
		.filter((s) => s.trim())
		.map((s) => {
			const [head, ...files] = s.split("\n");
			const [hash, ct, subject, todo = ""] = head.split("\x1f");
			const todos = todo.split(/[\s,]+/).filter(Boolean);
			return { repo: repo.replace(homedir(), "~"), hash, at: Number(ct) * 1000, subject, todos, files: files.filter(Boolean).slice(0, 8) };
		});
};

// Commits that share a subject within one repo are one change (`git log --all` also finds unlanded worktree branches
// and cherry-picks): one entry, the copy reachable from main (else the newest), copies: n, landed: whether any copy is.
const mainOf = async (repo: string): Promise<string> => {
	for (const b of ["main", "master"]) if (await gitOk(repo, ["rev-parse", "--verify", "-q", b])) return b;
	return "HEAD";
};
const collapse = async (list: CommitInfo[]): Promise<CollapsedCommit[]> => {
	const groups = new Map<string, CommitInfo[]>();
	for (const c of list) {
		const k = `${c.repo}\x1f${c.subject}`;
		let g = groups.get(k);
		if (!g) {
			g = [];
			groups.set(k, g);
		}
		g.push(c);
	}
	const mains = new Map<string, Promise<string>>();
	const getMain = (repo: string) => {
		let mainP = mains.get(repo);
		if (!mainP) {
			mainP = mainOf(repo);
			mains.set(repo, mainP);
		}
		return mainP;
	};
	return Promise.all(
		[...groups.values()].map(async (g) => {
			const repo = g[0].repo.replace(/^~/, homedir());
			const main = await getMain(repo);
			const on = await Promise.all(g.map((c) => gitOk(repo, ["merge-base", "--is-ancestor", c.hash, main])));
			const i = on.indexOf(true);
			const keep = i >= 0 ? g[i] : g.reduce((a, b) => (b.at > a.at ? b : a));
			return { ...keep, copies: g.length, landed: i >= 0 };
		}),
	);
};

// The commits that name this todo in a Todo: trailer (several ids allowed, by comma or space), across every repo.
const declared = async (id: string, rs: string[]): Promise<CommitInfo[]> => {
	const all = await Promise.all(rs.map((r) => commits(r, ["-i", "--grep=^Todo:"])));
	return all.flat().filter((c) => c.todos.includes(id));
};

// opts: { stuck: (block) => stuck record (optional), todos: () => items, messages: () => view messages, threadMessages: (id?) => (or a promise of) a thread's view messages (default: Todos thread), dbPath, jobs: () => job records (jobs.ts) }
export const todoView = ({ todos, messages, threadMessages = () => [], dbPath: _dbPath, jobs = () => [], stuck, home: _home = HOME, repos = discoverRepos }: TodoViewOptions) => {
	// Work tied to the todo, not to the hours it was active: the assistant turns that answer its own [todo <id>] messages
	// across main, Todos and its owner thread (up to the next user, event or third message) and its jobs' usage.cost. No tied work: no cost (not $0.00).
	const tied = (streams: ViewMessage[][], tag: RegExp, id: string) => {
		let turns = 0;
		let cost = 0;
		let has = false;
		for (const stream of streams) {
			let answering = false;
			for (const m of stream) {
				if (m.role === "assistant") {
					if (!answering) continue;
					turns++;
					if (m.cost && m.cost > 0) (cost += m.cost), (has = true);
				} else answering = m.role === "user" && tag.test(m.text ?? "");
			}
		}
		let steps = turns;
		for (const j of jobs())
			if (j.todo === id && j.usage?.cost !== undefined) (cost += j.usage.cost), (has = true), steps++;
		return { ...(has && { cost }), steps };
	};
	// The todo's worker: its latest job record (events.ts) by the worker's name, else by the todo's id.
	const worker = (name: string | undefined, id: string) => {
		const j = jobs().findLast((x) => (name && x.name === name) || x.todo === id);
		if (!j) return name ? { name } : undefined;
		return { name: j.name, block: j.block, at: j.start ?? j.set, task: j.brief, job: j.id, outcome: j.outcome, ...(j.usage?.cost !== undefined && { cost: j.usage.cost }) };
	};
	const detail = async (id: string) => {
		const list = todos();
		const t = list.find((x) => x.id === id);
		if (!t) return undefined;
		const now = Date.now();
		const spans = t.spans ?? [];
		const w = worker(t.worker, id);
		const tag = new RegExp(`^\\[todo ${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]`, "i");
		const brief = (m: ViewMessage, thread?: number) => ({
			id: m.id,
			role: m.role,
			at: m.at,
			text: (m.text ?? "").slice(0, 280),
			...(thread !== undefined ? { thread } : {}),
		});
		const all = messages();
		const todosTid = ORGANS.todos;
		const todosMs = await Promise.resolve(threadMessages()).catch(() => []);
		const ownerTid = typeof t.owner === "number" && t.owner !== todosTid && t.owner !== MAIN ? t.owner : undefined;
		const ownerMs = ownerTid !== undefined ? await Promise.resolve(threadMessages(ownerTid)).catch(() => []) : [];
		// Declared: the user's [todo <id>] messages (a gate's answer among them) and the commits with its Todo: trailer.
		// Main, the Todos thread and the todo's owner thread are all read: merged, the same text within 2 s once, oldest first.
		const mine_ = (ms: ViewMessage[], thread?: number) =>
			ms.filter((m) => m.role === "user" && tag.test(m.text ?? "")).map((m) => brief(m, thread));
		const said = [...mine_(all), ...mine_(todosMs, todosTid), ...mine_(ownerMs, ownerTid)]
			.sort((x, y) => (x.at ?? 0) - (y.at ?? 0))
			.filter((m, i, a) => !a.slice(0, i).some((o) => o.text === m.text && Math.abs((o.at ?? 0) - (m.at ?? 0)) <= 2000))
			.slice(-40);
		const streams = ownerMs === todosMs ? [all, todosMs] : [all, todosMs, ownerMs];
		const rs = repos(); // read once per request
		const raw = await declared(id, rs);
		const mine = (await collapse(raw)).sort((x, y) => y.at - x.at);
		// The jobs: records of this todo's and its parts' (all the way down), newest first.
		const ids = new Set([id]);
		for (let grew = true; grew; ) {
			grew = false;
			for (const x of list) if (x.parent && ids.has(x.parent) && !ids.has(x.id)) ids.add(x.id), (grew = true);
		}
		const jobList = jobs()
			.filter((j) => j.todo != null && ids.has(j.todo))
			.map((j) => ({ id: j.id, cel: j.addr, brief: j.brief ? String(j.brief).split("/").pop() : undefined, start: j.start ?? j.set, end: j.end, outcome: j.outcome, result: j.result, verdict: j.verdict }))
			.sort((x, y) => (y.start ?? 0) - (x.start ?? 0));
		return {
			todo: t,
			prs: projectTodoPrs(t, now),
			messages: said,
			jobs: jobList,
			commits: mine.slice(0, 30),
			around: { time: spans.reduce((n, [a, b]) => n + ((b ?? now) - a), 0), ...tied(streams, tag, id) }, // cost and steps of its own work
			worker: w,
			children: list.filter((x) => x.parent === id).map(({ id, text, status }) => ({ id, text, status })),
		};
	};
	return {
		detail,
		handle: async (
			req: IncomingMessage,
			res: ServerResponse,
			url: URL,
			{ json }: { json: (req: IncomingMessage, res: ServerResponse, body: unknown) => unknown },
		): Promise<boolean> => {
			// GET /api/todos: each open item's live line (liveLines), for the list.
			if (url.pathname === "/api/todos" && req.method === "GET") {
				return json(req, res, { live: liveLines(todos(), jobs(), Date.now(), taskTitle, { stuck }) }), true;
			}
			const m = url.pathname.match(/^\/api\/todos\/([^/]+)$/);
			if (!m || req.method !== "GET") return false;
			const d = await detail(decodeURIComponent(m[1]));
			if (!d) res.writeHead(404).end();
			else json(req, res, d);
			return true;
		},
	};
};
