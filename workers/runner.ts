// Structured worker runner: immutable run IDs, explicit dependsOn DAG, contained Claude Code via stream-json
// (or direct shell), live progress/cost/outcome written directly to log.sqlite's runs table, zero Rex PTY coupling.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PERSONAL_CLAUDE_DIR, workerSelection } from "../harness/drivers.ts";
import { logHome, worktreeRoot } from "../server/places.ts";
import { listRuns, putJobRun, readRun } from "../server/runs.ts";
import { cleanupJob } from "./jobs-lifecycle.ts";
import { containerOf } from "./jobs-shared.ts";
import { FAIL, OK } from "./jobs-store.ts";
import { dataCwd, landData, landJob, makeDataJob, makeWorktree } from "./jobs-worktree.ts";

const CONTAINED_BIN = join(dirname(fileURLToPath(import.meta.url)), "contained");
const CONTAINER_BIN = process.env.CONTAINER || join(process.env.HOME || "", ".local/container/bin/container");

export type RunKind = "agent" | "shell";

export interface RunProgress {
	turns: number;
	sessionId?: string;
	lastTool?: string;
	lastText?: string;
	tokens?: number;
	cost?: number;
}

export interface RunRecord {
	id: string;
	runner: "structured";
	kind: RunKind;
	name: string;
	cwd: string;
	prompt?: string;
	cmd?: string;
	formula?: string;
	model?: string;
	from?: string;
	todo?: string;
	parent?: string;
	dependsOn?: string[];
	outcome: string;
	set: number;
	start?: number;
	end?: number;
	wall?: number;
	closed?: number;
	closedBy?: string;
	result?: string;
	pid?: number;
	logFile: string;
	progress: RunProgress;
	usage?: { tokens?: number; cost?: number; calls?: number; input?: number; output?: number; cacheRead?: number; cacheWrite?: number; confidence?: string };
	repo?: string;
	worktree?: string;
	branch?: string;
	base?: string;
	gitDir?: string;
	contained?: { name: string; image: string; allow?: string[] };
	data?: any;
	landed?: any;
	runs: Array<{ start: number; end?: number; outcome?: string; result?: string }>;
	events: Array<{ at: number; kind: string; text?: string }>;
}

export interface StartRunOptions {
	kind?: RunKind;
	name?: string;
	cwd?: string;
	prompt?: string;
	cmd?: string;
	model?: string;
	dependsOn?: string[];
	parent?: string;
	todo?: string;
	from?: string;
	allow?: string[];
	uncontained?: boolean;
	home?: string;
	root?: string;
	image?: string;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const oneLine = (s: unknown, max = 300) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export const makeRunId = (at = Date.now()): string => {
	const d = new Date(at);
	const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
	return `run-${stamp}-${randomBytes(3).toString("hex")}`;
};

export const openRunStore = (home = logHome()) => {
	const dir = join(home, "runs");
	mkdirSync(dir, { recursive: true });
	const file = (id: string) => join(dir, `${id}.json`);
	const read = (id: string): RunRecord | undefined => {
		try {
			return JSON.parse(readFileSync(file(id), "utf8"));
		} catch {
			return undefined;
		}
	};
	const all = (): RunRecord[] => {
		let names: string[] = [];
		try {
			names = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
		} catch {}
		return names.map((n) => read(n.slice(0, -5))).filter((x): x is RunRecord => Boolean(x));
	};
	const write = (job: RunRecord): RunRecord => {
		const tmp = `${file(job.id)}.${process.pid}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(job, null, 1)}\n`);
		renameSync(tmp, file(job.id));
		try {
			putJobRun(job, home);
		} catch {}
		return job;
	};
	return { dir, file, read, all, write, open: () => all().filter((j) => !j.closed) };
};

export type StreamEvent =
	| { kind: "init"; sessionId?: string; model?: string }
	| { kind: "assistant"; tools: string[]; text?: string; tokens?: number }
	| { kind: "tool_result"; isError: boolean; preview: string }
	| { kind: "ignore" }
	| {
			kind: "result";
			subtype: string;
			isError: boolean;
			text: string;
			cost?: number;
			tokens?: number;
			input?: number;
			output?: number;
			cacheRead?: number;
			cacheWrite?: number;
			turns?: number;
			durationMs?: number;
			sessionId?: string;
	  };

const sumUsage = (u: any) => {
	if (!u || typeof u !== "object") return undefined;
	const input = Number(u.input_tokens ?? 0);
	const output = Number(u.output_tokens ?? 0);
	const cacheRead = Number(u.cache_read_input_tokens ?? 0);
	const cacheWrite = Number(u.cache_creation_input_tokens ?? 0);
	const total = input + output + cacheRead + cacheWrite;
	return { input, output, cacheRead, cacheWrite, total };
};

export const parseStreamLine = (line: string): StreamEvent | undefined => {
	const trimmed = line.trim();
	if (!trimmed.startsWith("{")) return undefined;
	let msg: any;
	try {
		msg = JSON.parse(trimmed);
	} catch {
		return undefined;
	}
	if (!msg || typeof msg !== "object") return undefined;
	if (msg.type === "system" && msg.subtype === "init") {
		return { kind: "init", sessionId: msg.session_id, model: msg.model };
	}
	if (msg.type === "system" || msg.type === "rate_limit_event") {
		return { kind: "ignore" };
	}
	if (msg.type === "user") {
		const content = Array.isArray(msg.message?.content) ? msg.message.content : [];
		const tr = content.find((b: any) => b?.type === "tool_result");
		if (!tr) return { kind: "ignore" };
		const txt = typeof tr.content === "string" ? tr.content : JSON.stringify(tr.content ?? "");
		return { kind: "tool_result", isError: Boolean(tr.is_error), preview: oneLine(txt, 140) };
	}
	if (msg.type === "assistant") {
		const content = Array.isArray(msg.message?.content) ? msg.message.content : [];
		const tools: string[] = [];
		const texts: string[] = [];
		for (const block of content) {
			if (block?.type === "tool_use" && block.name) tools.push(String(block.name));
			else if (block?.type === "text" && block.text) texts.push(String(block.text));
		}
		const u = sumUsage(msg.message?.usage);
		return { kind: "assistant", tools, text: texts.join("\n").trim() || undefined, tokens: u?.total };
	}
	if (msg.type === "result") {
		const subtype = String(msg.subtype ?? (msg.is_error ? "error" : "success"));
		const u = sumUsage(msg.usage);
		return {
			kind: "result",
			subtype,
			isError: Boolean(msg.is_error || subtype !== "success"),
			text: typeof msg.result === "string" ? msg.result : "",
			cost: typeof msg.total_cost_usd === "number" ? msg.total_cost_usd : undefined,
			tokens: u?.total,
			input: u?.input,
			output: u?.output,
			cacheRead: u?.cacheRead,
			cacheWrite: u?.cacheWrite,
			turns: typeof msg.num_turns === "number" ? msg.num_turns : undefined,
			durationMs: typeof msg.duration_ms === "number" ? msg.duration_ms : undefined,
			sessionId: typeof msg.session_id === "string" ? msg.session_id : undefined,
		};
	}
	return undefined;
};

export const extractVerdict = (
	text: string,
	isError: boolean,
	exitCode: number,
	opts: { allowEmpty?: boolean } = {},
): { outcome: string; result: string } => {
	const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
	for (let i = lines.length - 1; i >= 0; i--) {
		const m = lines[i].match(/^(DONE|VERIFIED|FAILED):(?:\s*(.*))?$/);
		if (!m) continue;
		const tag = m[1];
		if (tag === "FAILED") return { outcome: "FAILED", result: oneLine(lines[i], 400) };
		if (!isError && exitCode === 0) return { outcome: tag, result: oneLine(lines[i], 400) };
	}
	if (isError || exitCode !== 0) {
		return { outcome: "FAILED", result: oneLine(lines.at(-1) || `exited ${exitCode}`, 400) };
	}
	if (!lines.length && !opts.allowEmpty) {
		return { outcome: "FAILED", result: "empty agent result" };
	}
	return { outcome: "DONE", result: oneLine(lines.at(-1) || "DONE", 400) };
};

export type DepCheck = { state: "ready" } | { state: "wait"; waitingOn: string } | { state: "failed"; failedId: string; outcome: string };

const DEP_FAIL = new Set([...FAIL, "stopped", "removed", "replaced"]);

export const depState = (dependsOn: string[] | undefined, lookup: (id: string) => { outcome?: string; status?: string } | undefined): DepCheck => {
	if (!dependsOn?.length) return { state: "ready" };
	let waitingOn: string | undefined;
	for (const id of dependsOn) {
		const dep = lookup(id);
		const st = dep?.outcome ?? dep?.status;
		if (st && DEP_FAIL.has(st)) return { state: "failed", failedId: id, outcome: st };
		if (!st || !OK.has(st)) waitingOn ??= id;
	}
	return waitingOn ? { state: "wait", waitingOn } : { state: "ready" };
};

const activePromises = new Map<string, Promise<RunRecord>>();

const logLine = (logFile: string, text: string) => {
	try {
		appendFileSync(logFile, `[${new Date().toISOString().slice(11, 19)}] ${text}\n`);
	} catch {}
};

const event = (job: RunRecord, kind: string, text?: string) => {
	job.events.push({ at: Date.now(), kind, ...(text ? { text } : {}) });
};

const lookupOutcome = (store: ReturnType<typeof openRunStore>, home: string) => (id: string) => {
	const local = store.read(id);
	if (local) return local;
	return readRun(id, home);
};

const closeRun = (store: ReturnType<typeof openRunStore>, job: RunRecord, outcome: string, result: string, home: string) => {
	const now = Date.now();
	job.outcome = outcome;
	job.result = oneLine(result, 400);
	job.end = now;
	job.wall = job.start ? now - job.start : 0;
	job.closed = now;
	job.closedBy = outcome;
	job.pid = undefined;
	const lastRun = job.runs.at(-1);
	if (lastRun && !lastRun.end) Object.assign(lastRun, { end: now, outcome, result: job.result });
	event(job, "closed", `${outcome}: ${job.result}`);
	store.write(job);
	if (job.contained) {
		try {
			cleanupJob(store, job, { at: now, home });
		} catch {}
	}
	return job;
};

const spawnRun = (store: ReturnType<typeof openRunStore>, job: RunRecord, home: string): Promise<RunRecord> => {
	const p = new Promise<RunRecord>((resolveDone) => {
		const start = Date.now();
		job.outcome = "running";
		job.start = start;
		job.runs.push({ start });
		event(job, "working");
		store.write(job);
		logLine(job.logFile, `START ${job.id} (${job.kind}${job.contained ? ", contained" : ""}) cwd=${job.cwd}`);

		let child: ReturnType<typeof spawn>;
		if (job.kind === "shell") {
			child = spawn("sh", ["-c", job.cmd ?? ""], { cwd: job.cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
		} else if (job.contained) {
			const args = [store.file(job.id), "--headless"];
			if (job.model) args.push("--model", job.model);
			child = spawn(CONTAINED_BIN, args, { cwd: job.cwd, detached: true, stdio: ["pipe", "pipe", "pipe"] });
		} else {
			const args = ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "auto"];
			if (job.model) args.push("--model", job.model);
			const wSel = workerSelection(home);
			const env = wSel.account === "personal" ? { ...process.env, CLAUDE_CONFIG_DIR: PERSONAL_CLAUDE_DIR } : process.env;
			child = spawn("claude", args, { cwd: job.cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
		}
		job.pid = child.pid;
		store.write(job);

		if (job.kind === "agent" && child.stdin) {
			child.stdin.write(`${job.prompt ?? ""}\n`);
			child.stdin.end();
		}

		let buf = "";
		let shellOut = "";
		let stderrTail = "";
		let finalResult: Extract<StreamEvent, { kind: "result" }> | undefined;
		let lastAssistantText = "";

		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			if (job.kind === "shell") {
				shellOut = (shellOut + chunk).slice(-32_000);
				for (const l of chunk.split("\n")) if (l.trim()) logLine(job.logFile, l);
				return;
			}
			buf += chunk;
			let nl: number;
			while ((nl = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				const ev = parseStreamLine(line);
				if (!ev) {
					if (line.trim()) logLine(job.logFile, line.trim());
					continue;
				}
				if (ev.kind === "ignore") continue;
				if (ev.kind === "tool_result") {
					logLine(job.logFile, `  ${ev.isError ? "ERR" : "ok"}: ${ev.preview}`);
					continue;
				}
				if (ev.kind === "init") {
					job.progress.sessionId = ev.sessionId;
					logLine(job.logFile, `init model=${ev.model ?? "?"} session=${ev.sessionId ?? "?"}`);
					store.write(job);
				} else if (ev.kind === "assistant") {
					job.progress.turns += 1;
					if (ev.tools.length) job.progress.lastTool = ev.tools.at(-1);
					if (ev.text) {
						lastAssistantText = ev.text;
						job.progress.lastText = oneLine(ev.text, 200);
					}
					if (ev.tokens) job.progress.tokens = (job.progress.tokens ?? 0) + ev.tokens;
					const summary = [ev.tools.length ? `tools=[${ev.tools.join(",")}]` : "", ev.text ? oneLine(ev.text, 160) : ""].filter(Boolean).join(" ");
					if (summary) logLine(job.logFile, `turn ${job.progress.turns}: ${summary}`);
					store.write(job);
				} else if (ev.kind === "result") {
					finalResult = ev;
					if (ev.turns != null) job.progress.turns = ev.turns;
					if (ev.cost != null) job.progress.cost = ev.cost;
					if (ev.tokens != null) job.progress.tokens = ev.tokens;
					if (ev.sessionId) job.progress.sessionId = ev.sessionId;
					job.usage = {
						calls: ev.turns,
						tokens: ev.tokens,
						cost: ev.cost,
						input: ev.input,
						output: ev.output,
						cacheRead: ev.cacheRead,
						cacheWrite: ev.cacheWrite,
						confidence: "high",
					};
					logLine(job.logFile, `result subtype=${ev.subtype} cost=$${(ev.cost ?? 0).toFixed(4)} turns=${ev.turns ?? "?"}: ${oneLine(ev.text, 240)}`);
				}
			}
		});

		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk: string) => {
			stderrTail = (stderrTail + chunk).slice(-8_000);
			for (const l of chunk.split("\n")) if (l.trim()) logLine(job.logFile, `stderr: ${l}`);
		});

		const finish = (code: number) => {
			const fresh = store.read(job.id);
			if (fresh?.closed) {
				resolveDone(fresh);
				return;
			}
			const text = job.kind === "shell" ? shellOut || stderrTail : finalResult?.text || lastAssistantText || stderrTail;
			const isErr = job.kind === "shell" ? code !== 0 : Boolean(finalResult?.isError || code !== 0);
			const verdict = extractVerdict(text, isErr, code, { allowEmpty: job.kind === "shell" });
			logLine(job.logFile, `END ${verdict.outcome}: ${verdict.result}`);
			closeRun(store, job, verdict.outcome, verdict.result, home);
			activePromises.delete(job.id);
			kickDependents(home);
			resolveDone(job);
		};

		child.on("error", (err) => {
			logLine(job.logFile, `spawn error: ${err.message}`);
			closeRun(store, job, "FAILED", `spawn error: ${err.message}`, home);
			activePromises.delete(job.id);
			kickDependents(home);
			resolveDone(job);
		});
		child.on("close", (code) => finish(code ?? 1));
	});
	activePromises.set(job.id, p);
	return p;
};

export const kickDependents = (home = logHome()): Promise<RunRecord>[] => {
	const store = openRunStore(home);
	const lookup = lookupOutcome(store, home);
	const started: Promise<RunRecord>[] = [];
	for (const job of store.open()) {
		if (job.outcome !== "waiting") continue;
		const dep = depState(job.dependsOn, lookup);
		if (dep.state === "failed") {
			closeRun(store, job, "FAILED", `blocked by upstream ${dep.failedId} (${dep.outcome})`, home);
		} else if (dep.state === "ready") {
			started.push(spawnRun(store, job, home));
		}
	}
	return started;
};

export const startRun = (opts: StartRunOptions): { job: RunRecord; done: Promise<RunRecord> } => {
	const home = opts.home ?? logHome();
	const store = openRunStore(home);
	const kind: RunKind = opts.kind ?? (opts.cmd && !opts.prompt ? "shell" : "agent");
	const cwd = resolve(opts.cwd ?? process.cwd());
	if (kind === "agent" && !opts.prompt?.trim()) throw new Error("startRun(agent) requires prompt");
	if (kind === "shell" && !opts.cmd?.trim()) throw new Error("startRun(shell) requires cmd");

	const now = Date.now();
	const id = makeRunId(now);
	const logFile = join(store.dir, `${id}.log`);
	const job: RunRecord = {
		id,
		runner: "structured",
		kind,
		name: opts.name?.trim() || id,
		cwd,
		...(kind === "agent" ? { prompt: opts.prompt!.trim(), formula: `> ${opts.prompt!.trim()}` } : { cmd: opts.cmd!.trim(), formula: opts.cmd!.trim() }),
		...(opts.model && { model: opts.model }),
		...(opts.from && { from: String(opts.from) }),
		...(opts.todo && { todo: opts.todo }),
		...(opts.parent && { parent: opts.parent }),
		...(opts.dependsOn?.length && { dependsOn: [...new Set(opts.dependsOn)] }),
		outcome: "queued",
		set: now,
		logFile,
		progress: { turns: 0 },
		runs: [],
		events: [],
	};

	if (kind === "agent" && !opts.uncontained) {
		const image = opts.image ?? "log-worker";
		const name = containerOf(job);
		const dc: any = dataCwd(cwd);
		const isData = Boolean(dc && !dc.why);
		if (isData) {
			const dm = makeDataJob(job, { home });
			if (dm.error) throw new Error(dm.error);
			job.data = dm.data;
			job.contained = { name, image, ...(opts.allow?.length && { allow: opts.allow }) };
			event(job, "data", `data-repo run in ${cwd}`);
		} else {
			const wt: any = makeWorktree(job, opts.root ?? worktreeRoot(), { contained: true, home, store } as any);
			if (wt.error) throw new Error(wt.error);
			Object.assign(job, { repo: wt.repo, worktree: wt.worktree, branch: wt.branch, base: wt.base, gitDir: wt.gitDir, cwd: wt.worktree });
			job.contained = { name, image, ...(opts.allow?.length && { allow: opts.allow }) };
			event(job, "worktree", `${wt.worktree} on ${wt.branch} from ${String(wt.base).slice(0, 8)}`);
		}
		event(job, "contained", `container ${name} (${image})`);
	}

	const dep = depState(job.dependsOn, lookupOutcome(store, home));
	if (dep.state === "failed") {
		store.write(job);
		closeRun(store, job, "FAILED", `blocked by upstream ${dep.failedId} (${dep.outcome})`, home);
		return { job, done: Promise.resolve(job) };
	}
	if (dep.state === "wait") {
		job.outcome = "waiting";
		event(job, "waiting", `dependsOn: ${(job.dependsOn ?? []).join(", ")}`);
		store.write(job);
		const done = new Promise<RunRecord>((resolveWait) => {
			const poll = setInterval(() => {
				const cur = store.read(job.id);
				if (cur?.closed) {
					clearInterval(poll);
					resolveWait(cur);
				} else if (activePromises.has(job.id)) {
					clearInterval(poll);
					activePromises.get(job.id)!.then(resolveWait);
				}
			}, 50);
		});
		return { job, done };
	}

	store.write(job);
	return { job, done: spawnRun(store, job, home) };
};

export const stopRun = (id: string, home = logHome()): RunRecord => {
	const store = openRunStore(home);
	const job = store.read(id);
	if (!job) throw new Error(`run not found: ${id}`);
	if (job.closed) return job;
	if (job.contained?.name) {
		spawnSync(CONTAINER_BIN, ["rm", "-f", job.contained.name], { stdio: "ignore", timeout: 10_000 });
	}
	if (job.pid) {
		try {
			process.kill(-job.pid, "SIGTERM");
		} catch {
			try {
				process.kill(job.pid, "SIGTERM");
			} catch {}
		}
	}
	const closed = closeRun(store, job, "stopped", "stopped by runner", home);
	activePromises.delete(job.id);
	kickDependents(home);
	return closed;
};

export const landRun = (id: string, home = logHome()) => {
	const store = openRunStore(home);
	const job = store.read(id);
	if (!job) throw new Error(`run not found: ${id}`);
	if (job.data) return landData(store, job, Date.now(), home);
	return landJob(store, job, Date.now());
};

const parseFlags = (argv: string[]) => {
	const flags: Record<string, string | string[] | boolean> = {};
	const pos: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a.startsWith("--")) {
			pos.push(a);
			continue;
		}
		const k = a.slice(2);
		if (k === "uncontained") {
			flags[k] = true;
			continue;
		}
		const v = argv[++i] ?? "";
		if (k === "dep" || k === "allow") {
			flags[k] = [...((flags[k] as string[]) ?? []), v];
		} else {
			flags[k] = v;
		}
	}
	return { flags, pos };
};

if (import.meta.main) {
	const [cmd, ...rest] = process.argv.slice(2);
	const { flags, pos } = parseFlags(rest);
	const home = typeof flags.home === "string" ? flags.home : logHome();
	if (cmd === "start") {
		const { job, done } = startRun({
			name: typeof flags.name === "string" ? flags.name : undefined,
			cwd: typeof flags.cwd === "string" ? flags.cwd : process.cwd(),
			prompt: typeof flags.prompt === "string" ? flags.prompt : pos.join(" ") || undefined,
			cmd: typeof flags.shell === "string" ? flags.shell : undefined,
			model: typeof flags.model === "string" ? flags.model : undefined,
			dependsOn: flags.dep as string[] | undefined,
			parent: typeof flags.parent === "string" ? flags.parent : undefined,
			todo: typeof flags.todo === "string" ? flags.todo : undefined,
			from: typeof flags.from === "string" ? flags.from : undefined,
			allow: flags.allow as string[] | undefined,
			uncontained: Boolean(flags.uncontained),
			home,
		});
		console.log(`started ${job.id} (${job.outcome}) log=${job.logFile}`);
		const final = await done;
		console.log(`${final.id}\t${final.outcome}\t$${(final.usage?.cost ?? 0).toFixed(4)}\t${final.result ?? ""}`);
		process.exit(OK.has(final.outcome) ? 0 : 1);
	} else if (cmd === "list") {
		const rows = listRuns(home, { limit: Number(flags.limit ?? 25), kind: flags.all ? undefined : "run" });
		for (const r of rows) {
			const cost = typeof r.cost === "number" ? `$${r.cost.toFixed(4)}` : "-";
			console.log(`${r.id}\t${r.status ?? "?"}\t${r.place ?? "-"}\t${cost}\t${r.result ?? ""}`);
		}
	} else if (cmd === "status") {
		const id = pos[0];
		const rec = openRunStore(home).read(id) ?? readRun(id, home)?.record;
		if (!rec) {
			console.error(`not found: ${id}`);
			process.exit(1);
		}
		console.log(JSON.stringify(rec, null, 2));
	} else if (cmd === "tail") {
		const id = pos[0];
		const p = join(home, "runs", `${id}.log`);
		if (!existsSync(p)) {
			console.error(`no log: ${p}`);
			process.exit(1);
		}
		process.stdout.write(readFileSync(p, "utf8"));
	} else if (cmd === "stop") {
		const j = stopRun(pos[0], home);
		console.log(`${j.id}\t${j.outcome}`);
	} else if (cmd === "land") {
		const res = landRun(pos[0], home);
		console.log(JSON.stringify(res, null, 2));
		if (res?.error) process.exit(1);
	} else {
		console.error("usage: runner.ts [start|list|status|tail|stop|land] ...");
		process.exit(2);
	}
}
