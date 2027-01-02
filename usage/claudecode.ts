// What Claude Code costs on this machine, read from its own session logs: ~/.claude/projects/<project>/<session>.jsonl
// and <session>/subagents/**/*.jsonl. Every Claude Code session counts, the user's own and the workers', so this is the spend
// of the machine, not of one job. Read-only.
//
// - Each API message is counted once, by message.id. Claude Code writes a message once per content block with the
//   same usage, and a resumed or forked session copies earlier messages into its new file, so the line with the
//   largest output count is kept.
// - Priced from PRICES, Anthropic's published table, the same rates log's own calls are checked against
//   (usage/audit/lib.ts). Cache writes are split by usage.cache_creation into 1h and 5m writes. A model with no row
//   stays unpriced (counted, not guessed). Fast mode (usage.speed "fast") is priced higher and not modelled; such
//   calls are counted in `fast`.
// - Claude Code deletes session logs after cleanupPeriodDays (30 by default). claudeCodeCalls therefore keeps its own
//   index in log.sqlite (state.ts; only for the real ROOT, or when `index`, a log home, is passed): log_state "cc-call",
//   one record per call by id (what claudeCodeCalls returns, owned strings), and "cc-file", one per session file by
//   path (read offset, size, mtime, cwd, the briefs its prompts named; a call's `wait` is its model time in ms), and "cc-tool", each tool call's two halves
//   ("u:<id>" { at, name, what, session, cwd, sub } when asked, "r:<id>" { at, error } when answered; usage/views.sql
//   pairs them into tool waits; backfilled). A restart reads only the bytes past each offset,
//   calls whose file is gone stay, a file that shrank is read again from 0, and `bun claudecode.ts --rebuild` rebuilds
//   it from the files that remain.
//
// Exports, for costhistory.ts (the Usage modal's Claude Code series) and jobs.ts (one job's tokens):
// - PRICES, price(model, tokens): the table and one call's dollars.
// - readSession(path): one session file, read incrementally (only the bytes appended since the last read): its Rex
//   blocks (REX_BLOCK in its hooks), cwd, user prompts and calls by message.id.
// - sessionsSince(root, since): session files changed since `since`, each with its subagent files.
// - claudeCodeCalls({ root, since, index }): every call at or after `since`, deduplicated: [{ id, at, model, cwd (the folder
//   its session started in), session, brief (briefOf: the Rexcel brief its session's prompts last named by then),
//   sub, fast, tokens: { input, output, cacheRead, cacheWrite, cacheWrite1h }, cost (undefined when unpriced) }].
// - rebuildIndex({ root, index }): drop the index and parse the files that remain.
// - stamp(root): changes whenever any session file does (for caches).
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync, type Dirent, type Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { CLAUDE_JSON, interactiveAccount, type ClaudeAccount } from "../harness/claude-account.ts";
import { installation } from "../server/installation.ts";
import { logHome } from "../server/places.ts";
import { clear, entries, setMany } from "../server/state.ts";

export const ROOT = join(homedir(), ".claude", "projects");
export const PERSONAL_ROOT = join(homedir(), ".claude-personal", "projects");

// Bytes and files read from session logs, so a test can count what a restart really reads.
export const readStats = { bytes: 0, files: 0 };

// $ per million tokens, Anthropic's published prices (https://platform.claude.com/docs/en/about-claude/pricing):
// input, 5m cache write, 1h cache write, cache read, output.
export type PriceRow = readonly [number, number, number, number, number];
export const PRICES: Record<string, PriceRow> = {
	"claude-opus-5-6": [4, 5, 8, 0.2, 20],
	"claude-opus-5-5": [4, 5, 8, 0.2, 20],
	"claude-opus-5": [5, 6.25, 10, 0.5, 25],
	"claude-fable-5-1": [10, 12.5, 20, 0.25, 50],
	"claude-fable-5-2": [8, 10, 16, 0.2, 40],
	"claude-opus-4-8": [5, 6.25, 10, 0.5, 25],
	"claude-sonnet-5-6": [2, 2.5, 4, 0.1, 10],
	"claude-sonnet-5-5": [2, 2.5, 4, 0.1, 10],
	// "Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok | $0.125 / MTok | $0.20 / MTok | $0.01 / MTok | $0.50 / MTok"
	"claude-haiku-5-5": [0.1, 0.125, 0.2, 0.01, 0.5],
};
// Haiku 5.5 only: a call whose prompt (input + cacheRead + cacheWrite) is over 100,000 tokens is charged this row in full
// (pricing page): "Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.50 / MTok"
export const LONG_PROMPT = 100_000;
export const LONG_PRICES: Record<string, PriceRow> = { "claude-haiku-5-5": [0.5, 0.625, 1, 0.05, 2.5] };
// A call's tokens as price() reads them (a missing count is 0).
export type PriceTokens = { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cacheWrite1h?: number };
export const price = (model: string, u: PriceTokens): number | undefined => {
	let p: PriceRow | undefined = PRICES[model];
	if (!p) return undefined;
	if (LONG_PRICES[model] && (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0) > LONG_PROMPT) p = LONG_PRICES[model];
	const w1h = Math.min(u.cacheWrite1h ?? 0, u.cacheWrite ?? 0);
	return ((u.input ?? 0) * p[0] + ((u.cacheWrite ?? 0) - w1h) * p[1] + w1h * p[2] + (u.cacheRead ?? 0) * p[3] + (u.output ?? 0) * p[4]) / 1e6;
};

const TIMESTAMP = /"timestamp":"([^"]+)"/;
const CWD = /"cwd":"([^"]+)"/;
const BLOCK = /REX_BLOCK=(block:[0-9a-f-]{36})/g;

// What a session line holds of a call's usage (message.usage), and of a message's content blocks.
export type CcUsage = {
	input_tokens?: number;
	output_tokens?: number;
	cache_read_input_tokens?: number;
	cache_creation_input_tokens?: number;
	cache_creation?: { ephemeral_1h_input_tokens?: number };
	speed?: string;
};
type ContentBlock = {
	type?: string;
	id?: string;
	name?: string;
	input?: { command?: unknown; file_path?: unknown; pattern?: unknown; description?: unknown };
	tool_use_id?: string;
	is_error?: unknown;
};
type SessionLine = { type?: string; timestamp?: string; cwd?: string; message?: { id?: string; model?: string; usage?: CcUsage; content?: string | ContentBlock[] } };
// One call in a session: its time, model time bounds (start: the user line it answers, when read), model, usage and cwd.
export type SessionCall = { at: number; start: number | undefined; end: number; model: string; u: CcUsage; cwd: string | undefined };
// A tool call's half: "u:<id>" { at, name, what } or "r:<id>" { at, error }.
export type ToolHalf = { at: number; name: string | undefined; what: string } | { at: number; error: boolean };
export type Session = {
	path: string;
	blocks: Set<string>;
	prompts: { at: number; text: string }[];
	calls: Map<string, SessionCall>;
	tools: [string, ToolHalf][];
	cwd: string | undefined;
	first: number;
	last: number;
	lastUser?: number;
};

// path -> { size, mtime, offset (bytes consumed, up to the last complete line), s }
const sessions = new Map<string, { size: number; mtime: number; offset: number; s: Session }>();
const CHUNK = 8 << 20;

// One line into the session. Only lines that can hold a call or a prompt are parsed; the rest give their time and cwd.
// A copy that does not point into `line`: V8 keeps a match or slice as a view of its parent string, and a line is a
// view of its whole 8 MB chunk, so keeping one would keep the chunk (all of Claude Code's history, ~4 GB).
function own(x: string): string;
function own(x: string | undefined): string | undefined;
function own(x: string | undefined) {
	return x === undefined ? x : Buffer.from(x, "utf8").toString("utf8");
}

const take = (s: Session, line: string) => {
	for (const m of line.matchAll(BLOCK)) s.blocks.add(own(m[1]));
	const usage = line.includes('"usage"');
	const user = line.includes('"type":"user"');
	if (!usage && !user) {
		const t = Date.parse(String(line.match(TIMESTAMP)?.[1])); // Date.parse reads its argument as a string anyway
		if (t) {
			s.first = Math.min(s.first, t);
			s.last = Math.max(s.last, t);
		}
		s.cwd ??= own(line.match(CWD)?.[1]);
		return;
	}
	let j: SessionLine;
	try {
		j = JSON.parse(line);
	} catch {
		return;
	}
	const at = Date.parse(String(j.timestamp));
	if (at) {
		s.first = Math.min(s.first, at);
		s.last = Math.max(s.last, at);
	}
	s.cwd ??= j.cwd;
	const m = j.message;
	if (j.type === "user" && typeof m?.content === "string" && at) s.prompts.push({ at, text: own(m.content.slice(0, 600)) });
	// Model time: a call waits from the last user line before it (the user's prompt or a tool result) to its own last line.
	if (j.type === "user" && at) s.lastUser = at;
	if (m?.usage && m.id && m.model && m.model !== "<synthetic>" && at) {
		const prev = s.calls.get(m.id);
		const start = prev ? prev.start : s.lastUser, end = Math.max(prev?.end ?? 0, at);
		if (!prev || (prev.u.output_tokens ?? 0) < (m.usage.output_tokens ?? 0)) s.calls.set(m.id, { at, start, end, model: m.model, u: m.usage, cwd: j.cwd ?? s.cwd });
		else prev.end = end;
	}
	// Tool calls, timed: the tool_use's time (its assistant line) and its tool_result's (the user line that answers it).
	// Kept as two halves, "u:<id>" and "r:<id>", since a scan from an offset may hold only one of them.
	if (at && Array.isArray(m?.content))
		for (const c of m.content) {
			if (c?.type === "tool_use" && c.id) s.tools.push([`u:${c.id}`, { at, name: c.name, what: String(c.input?.command ?? c.input?.file_path ?? c.input?.pattern ?? c.input?.description ?? "").slice(0, 120) }]);
			else if (c?.type === "tool_result" && c.tool_use_id) s.tools.push([`r:${c.tool_use_id}`, { at, error: !!c.is_error }]);
		}
};

// The Rexcel brief a session was working on at `at`: the name in the last of its prompts, at or before `at`, that
// names one in Workers/briefs or the older rexcel/briefs. Undefined when none has yet.
const BRIEF = /(?:rexcel\/(?:briefs\/)?|Workers\/briefs\/)BRIEF-([A-Za-z0-9_-]+)/;
export const briefOf = (prompts: { at: number; text: string }[], at: number) => {
	let name: string | undefined;
	for (const p of prompts) {
		if (p.at > at) break;
		const m = p.text.match(BRIEF);
		if (m) name = m[1];
	}
	return name;
};

// Reads `path` from f.offset to `size`, a line at a time (only whole lines), advancing f.offset past each chunk it
// consumed so a failure keeps what was read.
const scan = (path: string, f: { offset: number }, size: number, onLine: (line: string) => void) => {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		readStats.files++;
		let rest: Buffer = Buffer.alloc(0);
		let pos = f.offset;
		const buf = Buffer.alloc(CHUNK);
		while (pos < size) {
			const n = readSync(fd, buf, 0, Math.min(CHUNK, size - pos), pos);
			if (n <= 0) break;
			readStats.bytes += n;
			pos += n;
			const data = rest.length ? Buffer.concat([rest, buf.subarray(0, n)]) : buf.subarray(0, n);
			const end = data.lastIndexOf(10);
			if (end < 0) {
				rest = Buffer.from(data);
				continue;
			}
			for (const line of data.subarray(0, end).toString("utf8").split("\n")) if (line) onLine(line);
			f.offset = pos - (data.length - end - 1);
			rest = Buffer.from(data.subarray(end + 1));
		}
	} catch {
		// unreadable now: keep what was read, try again next time
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
};

// One session file: { path, blocks, prompts, calls: Map(message.id -> { at, model, u, cwd }), cwd, first, last }.
// Session logs only grow, so a changed file is read from where the last read stopped; a file that shrank is read again.
export const readSession = (path: string): Session | undefined => {
	let st: Stats;
	try {
		st = statSync(path);
	} catch {
		return undefined;
	}
	let hit = sessions.get(path);
	if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.s;
	if (!hit || st.size < hit.offset) {
		hit = { size: 0, mtime: 0, offset: 0, s: { path, blocks: new Set(), prompts: [], calls: new Map(), tools: [], cwd: undefined, first: Infinity, last: 0 } };
		sessions.set(path, hit);
	}
	const s = hit.s;
	scan(path, hit, st.size, (line) => take(s, line));
	hit.size = st.size;
	hit.mtime = st.mtimeMs;
	return hit.s;
};

// Every .jsonl under a session's subagents folder, at any depth (workflows nest them: subagents/workflows/<wf>/*.jsonl).
const jsonlUnder = (dir: string): string[] => {
	const out: string[] = [];
	let entries: Dirent[] = [];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const e of entries) {
		const path = join(dir, e.name);
		if (e.isDirectory()) out.push(...jsonlUnder(path));
		else if (e.name.endsWith(".jsonl")) out.push(path);
	}
	return out;
};

// Provenance of a Claude Code session's account attribution:
// - pinned_dir: session lives in a pinned account directory (~/.claude-personal/projects).
// - job_record: recorded explicitly on $LOG_HOME/jobs/run-*.json.
// - inferred_signin: inferred from current ~/.claude.json email for untagged interactive sessions (NOT a billing record).
// - unknown: no job record, no pinned directory, and no readable sign-in email.
export type AccountProvenance = "pinned_dir" | "job_record" | "inferred_signin" | "unknown";

// A scanned folder and whose account its sessions default to. `pinned`: every session in it is that account, whatever a
// job record says (PERSONAL_ROOT is only ever written by the personal config dir).
export interface SessionRoot {
	dir: string;
	account?: ClaudeAccount;
	pinned?: boolean;
	source?: AccountProvenance;
}

// The machine's two Claude Code folders. ~/.claude/projects holds interactive sessions (inferred from current
// ~/.claude.json email, or unknown when missing — never assumed AP as a billing record) and job transcripts (attributed
// by their run-*.json record in refresh()).
export const machineRoots = ({ root = ROOT, personalRoot = PERSONAL_ROOT, claudeJson = CLAUDE_JSON, workDomain = installation.workDomain } = {}): SessionRoot[] => {
	const inferred = interactiveAccount(claudeJson, workDomain);
	return [
		{ dir: root, ...(inferred && { account: inferred, source: "inferred_signin" as const }) },
		{ dir: personalRoot, account: "personal", pinned: true, source: "pinned_dir" },
	];
};

const rootsFor = (root: string | SessionRoot[]): SessionRoot[] => {
	if (Array.isArray(root)) return root;
	if (root === ROOT) return machineRoots();
	return [{ dir: root, account: undefined }];
};

// Whose a session's calls are, with provenance: pinned folder > job record > folder default (inferred) > unknown.
export const attributeWithProvenance = (
	f: { account?: ClaudeAccount; pinned?: boolean; source?: AccountProvenance },
	jobAccount: ClaudeAccount | undefined,
): { account: ClaudeAccount | undefined; source: AccountProvenance } => {
	if (f.pinned && f.account) return { account: f.account, source: "pinned_dir" };
	if (jobAccount) return { account: jobAccount, source: "job_record" };
	if (f.account) return { account: f.account, source: f.source ?? "inferred_signin" };
	return { account: undefined, source: "unknown" };
};

// Whose a session's calls are: a pinned folder's account, else its job record's, else its folder's default.
export const attribute = (f: { account?: ClaudeAccount; pinned?: boolean; source?: AccountProvenance }, jobAccount: ClaudeAccount | undefined): ClaudeAccount | undefined =>
	attributeWithProvenance(f, jobAccount).account;

// Session files changed since `since`: [{ path, sub: [subagent files], account?, pinned?, source? }].
// When scanning the real machine ROOT, also scans PERSONAL_ROOT (~/.claude-personal/projects).
export type SessionFile = { path: string; sub: string[]; account?: ClaudeAccount; pinned?: boolean; source?: AccountProvenance };
export const sessionsSince = (root: string | SessionRoot[] = ROOT, since = 0): SessionFile[] => {
	const out: SessionFile[] = [];
	for (const { dir, account, pinned, source } of rootsFor(root)) {
		let projects: Dirent[] = [];
		try {
			projects = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
		} catch {
			continue;
		}
		for (const p of projects) {
			const pdir = join(dir, p.name);
			let entries: string[] = [];
			try {
				entries = readdirSync(pdir);
			} catch {
				continue;
			}
			for (const name of entries) {
				if (!name.endsWith(".jsonl")) continue;
				const path = join(pdir, name);
				const subdir = join(pdir, name.slice(0, -6), "subagents");
				const sub = jsonlUnder(subdir);
				const changed = (f: string) => {
					try {
						return statSync(f).mtimeMs >= since;
					} catch {
						return false;
					}
				};
				if (changed(path) || sub.some(changed))
					out.push({ path, sub, ...(account && { account }), ...(pinned && { pinned }), ...(source && { source }) });
			}
		}
	}
	return out;
};

// A call record (what claudeCodeCalls returns, less `cost`) and a session file's record, as log_state keeps them.
export type CallTokens = { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number };
export type CallRecord = {
	id: string;
	at: number;
	model: string;
	cwd: string;
	session: string;
	brief: string | undefined;
	sub: boolean;
	fast: boolean;
	account?: "personal";
	accountSource: AccountProvenance;
	wait?: number;
	tokens: CallTokens;
};
export type ClaudeCodeCall = CallRecord & { cost: number | undefined };
type FileRec = { p: string; size: number; mtime: number; offset: number; session: string; sub: boolean; cwd: string | undefined; briefs: [number, string][]; lastUser?: number };
type Index = { home: string | undefined; calls: Map<string, CallRecord>; files: Map<string, FileRec> };
// The index, per log home (or per root when there is none): { home, calls: Map(id -> record), files: Map(path -> record) }. A call record is what claudeCodeCalls returns, less `cost`; strings are interned
// (and owned: see own()), so a hundred thousand calls share a few dozen model, cwd and session strings.
const indexes = new Map<string, Index>();
const interned = new Map<string, string>();
function intern(x: string): string;
function intern(x: string | undefined): string | undefined;
function intern(x: string | undefined) {
	if (typeof x !== "string") return x;
	let v = interned.get(x);
	if (v === undefined) interned.set(x, (v = own(x)));
	return v;
}
const briefAt = (briefs: [number, string][], at: number) => {
	let name: string | undefined;
	for (const [t, n] of briefs) {
		if (t > at) break;
		name = n;
	}
	return name;
};

const fileRec = (f: FileRec) => ({ p: f.p, size: f.size, mtime: f.mtime, offset: f.offset, session: f.session, sub: f.sub, cwd: f.cwd, briefs: f.briefs, lastUser: f.lastUser });

const loadIndex = (home: string | undefined): Index => {
	const ix: Index = { home, calls: new Map(), files: new Map() };
	if (!home) return ix;
	try {
		for (const [, r] of entries("cc-file", home))
			ix.files.set(intern(r.p), { ...r, p: intern(r.p), session: intern(r.session), cwd: intern(r.cwd), briefs: (r.briefs ?? []).map(([t, n]: [number, string]) => [t, intern(n)]) });
		for (const [, r] of entries("cc-call", home))
			ix.calls.set(intern(r.id), { ...r, id: intern(r.id), model: intern(r.model), cwd: intern(r.cwd), session: intern(r.session), brief: intern(r.brief) });
	} catch {
		// unreadable: parse what the files still hold
	}
	return ix;
};

type Row = [store: string, key: string, value: unknown];
const flush = (ix: Index, rows: Row[]) => {
	if (!ix.home || !rows.length) return;
	try {
		setMany(rows, ix.home);
	} catch {
		// unwritable: the in-memory index still serves this run
	}
};

// Whose plan paid for each job's session: a job writes its transcript under ~/.claude whoever pays (contained jobs, and
// uncontained AP jobs on their Keychain token), so only its record ($LOG_HOME/jobs/run-*.json) says. Both accounts are
// kept, so an AP job is AP even when ~/.claude itself is signed in to Personal. A record is read again until it names
// its session.
const jobPayers = new Map<string, { session?: string; account?: string; done: boolean }>();
export const jobSessionAccounts = (home: string): Map<string, ClaudeAccount> => {
	const out = new Map<string, ClaudeAccount>();
	let files: string[] = [];
	try {
		files = readdirSync(join(home, "jobs"));
	} catch {
		return out;
	}
	for (const f of files) {
		if (!f.startsWith("run-") || !f.endsWith(".json")) continue;
		const path = join(home, "jobs", f);
		let r = jobPayers.get(path);
		if (!r) {
			try {
				const j = JSON.parse(readFileSync(path, "utf8"));
				r = { session: j.progress?.sessionId, account: j.account, done: Boolean(j.end) };
			} catch {
				continue;
			}
			if (r.session || r.done) jobPayers.set(path, r);
		}
		if (r.session && (r.account === "ap" || r.account === "personal")) out.set(r.session, r.account);
	}
	return out;
};

// Brings the index up to date with the files: each new or grown file is read from its offset. Parents before their
// subagents, whose calls take their parent's folder and briefs.
const refresh = (ix: Index, root: string | SessionRoot[]) => {
	const rows: Row[] = [];
	let jobs: Map<string, ClaudeAccount> | undefined; // read only when a file has something new
	for (const f of sessionsSince(root, 0)) {
		const session = intern(basename(f.path, ".jsonl"));
		for (const path of [f.path, ...f.sub]) {
			const sub = path !== f.path;
			let st: Stats;
			try {
				st = statSync(path);
			} catch {
				continue;
			}
			let rec = ix.files.get(path);
			if (rec && rec.size === st.size && rec.mtime === st.mtimeMs) continue;
			jobs ??= ix.home ? jobSessionAccounts(ix.home) : new Map();
			const { account, source: accountSource } = attributeWithProvenance(f, jobs.get(session));
			if (!rec || st.size < rec.offset) rec = { p: intern(path), size: 0, mtime: 0, offset: 0, session, sub, cwd: undefined, briefs: [] };
			const s: Session = { path, blocks: new Set(), prompts: [], calls: new Map(), tools: [], cwd: rec.cwd, lastUser: rec.lastUser, first: Infinity, last: 0 };
			scan(path, rec, st.size, (line) => take(s, line));
			rec.size = st.size;
			rec.mtime = st.mtimeMs;
			rec.cwd = intern(s.cwd);
			rec.lastUser = s.lastUser;
			if (!sub)
				for (const p of s.prompts) {
					const m = p.text.match(BRIEF);
					if (m) rec.briefs.push([p.at, intern(m[1])]);
				}
			ix.files.set(rec.p, rec);
			const parent = sub ? ix.files.get(f.path) : rec;
			for (const [id, c] of s.calls) {
				const prev = ix.calls.get(id);
				if (prev && prev.tokens.output >= (c.u.output_tokens ?? 0)) continue;
				const x = c.u;
				const call: CallRecord = {
					id: intern(id),
					at: c.at,
					model: intern(c.model),
					cwd: intern(parent?.cwd ?? s.cwd ?? c.cwd ?? "?"),
					session,
					brief: intern(briefAt(parent?.briefs ?? [], c.at)),
					sub,
					fast: !!x.speed && x.speed !== "standard",
					...(account === "personal" && { account: "personal" as const }), // AP stays untagged for legacy readers; accountSource records provenance
					accountSource,
					// Model time in ms: from the user line it answers (start) to its last line (end); undefined when the scan began
					// after that line or the wait spans a pause of over 30 min (the user away, a resumed session).
					...(c.start && c.end - c.start >= 0 && c.end - c.start < 1_800_000 && { wait: c.end - c.start }),
					tokens: {
						input: x.input_tokens ?? 0,
						output: x.output_tokens ?? 0,
						cacheRead: x.cache_read_input_tokens ?? 0,
						cacheWrite: x.cache_creation_input_tokens ?? 0,
						cacheWrite1h: x.cache_creation?.ephemeral_1h_input_tokens ?? 0,
					},
				};
				ix.calls.set(call.id, call);
				rows.push(["cc-call", call.id, call]);
			}
			for (const [k, t] of s.tools) rows.push(["cc-tool", k, k[0] === "u" ? { ...t, session, cwd: parent?.cwd ?? s.cwd ?? "?", sub } : t]);
			rows.push(["cc-file", rec.p, fileRec(rec)]);
		}
	}
	flush(ix, rows);
};

const indexKey = (root: string | SessionRoot[], index: string | undefined): [home: string | undefined, key: string] => {
	// Only the real ROOT uses the default log home; a fixture or bench root keeps its index in memory unless asked.
	const home = index ?? (root === ROOT ? logHome() : undefined);
	const key = Array.isArray(root) ? `mem:${root.map((r) => r.dir).join(",")}` : `mem:${root}`;
	return [home, home ?? key];
};
const indexFor = (root: string | SessionRoot[], index: string | undefined) => {
	const [home, key] = indexKey(root, index);
	let ix = indexes.get(key);
	if (!ix) indexes.set(key, (ix = loadIndex(home)));
	return ix;
};

// Forgets the index and parses every session file that remains again (bun claudecode.ts --rebuild).
// root: a folder of projects, or the roots to scan (machineRoots()); index: see claudeCodeCalls.
export type CallsOptions = { root?: string | SessionRoot[]; since?: number; index?: string };
export const rebuildIndex = ({ root = ROOT, index }: CallsOptions = {}) => {
	const [home, key] = indexKey(root, index);
	indexes.delete(key);
	if (home) for (const s of ["cc-call", "cc-file", "cc-tool"]) clear(s, home);
	return claudeCodeCalls({ root, index });
};

// Every call at or after `since`, once each (see the top of the file), from the index after it is brought up to date.
// `index`: the log home that keeps the index (default: $LOG_HOME when root is the real ROOT, else none).
export const claudeCodeCalls = ({ root = ROOT, since = 0, index }: CallsOptions = {}): ClaudeCodeCall[] => {
	const ix = indexFor(root, index);
	refresh(ix, root);
	const out: ClaudeCodeCall[] = [];
	for (const c of ix.calls.values()) if (c.at >= since) out.push({ ...c, cost: price(c.model, c.tokens) });
	return out.sort((a, b) => a.at - b.at);
};

// A cheap fingerprint of the session files (names, sizes, mtimes), for caches.
export const stamp = (root: string | SessionRoot[] = ROOT) => {
	let n = 0;
	let h = 0;
	for (const f of sessionsSince(root, 0))
		for (const path of [f.path, ...f.sub]) {
			try {
				const st = statSync(path);
				n++;
				h = (h * 31 + st.size + st.mtimeMs) % 1e15;
			} catch {}
		}
	return `${n}:${h}`;
};

// `bun claudecode.ts [since-ms]`: calls, cost and the top folders since then (default: local midnight).
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
	const d = new Date();
	const since = Number(process.argv.slice(2).find((a) => !a.startsWith("--"))) || new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	const t0 = Date.now();
	const calls = process.argv.includes("--rebuild") ? rebuildIndex().filter((c) => c.at >= since) : claudeCodeCalls({ since });
	const by: Record<string, number> = {};
	let cost = 0;
	for (const c of calls) {
		cost += c.cost ?? 0;
		const k = c.cwd.replace(homedir(), "~");
		by[k] = (by[k] ?? 0) + (c.cost ?? 0);
	}
	console.log(`${calls.length} calls since ${new Date(since).toISOString()}: $${cost.toFixed(4)} (${calls.filter((c) => c.cost === undefined).length} unpriced, ${calls.filter((c) => c.fast).length} fast) in ${Date.now() - t0} ms`);
	for (const [k, v] of Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 10)) console.log(`  ${k} $${v.toFixed(4)}`);
}
