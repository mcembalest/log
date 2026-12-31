// Mechanical checks on log's explainers (web/src/components/teach, lib/teach.ts), run nightly so they can't drift
// silently from the code. What it can't check (is a sentence true, does a picture show what the code does) still needs
// a reader: see review/explainers/UI.md.
//
//   node web/src/components/teach/check.ts           exit 1 on any failure
//   node web/src/components/teach/check.ts --offline skip the live sources (log's API, the Rex session, log.sqlite)
//
// What code is checked against: the repo's files as committed (HEAD), never the working tree, so another worker's
// uncommitted edits can't move an anchor; a file outside the repo (under ~) as it is on disk.
//
// 1. (Excerpts: retired with the old lesson bodies when the short explainers went on for everyone.)
// 2. Names exist. In the explainers' words and pictures (string literals and JSX text, not comments or classNames):
//    every file and folder (~/x, x.mjs, components/Modal.tsx, jobs/ …); in what is shown as code (<code>, a label),
//    every `rex <cmd>` and `rexcel <cmd>`; every entry or document kind (log.user, log.todos …, against log.sqlite); every
//    /api/ route (against the server's code); every cel address (well formed, and on the sheet now, else a warning);
//    every "the X thread|memo|room" (an artifact or room title now, from log's read-only GET /api/rooms).
// 3. Links open. Every #teach/<topic>, lesson="…", topic="…" and openTeach("…") in web/src names a lesson in
//    lib/teach.ts (or, for #teach/, a FOLDED alias).
// 4. No line numbers in prose (log.ts:533 drifts); cite a part's file#symbol instead.
// 5. Nothing new left out: every module log.ts runs (its ./ imports and children, followed) and every loaded
//    local.log.log.* launchd job is named in the pictures or their parts, or listed below with the reason.
// 6. Pictures only, depth in part modals (data in
//    teach/parts.ts):
//    - every tab's lesson draws only <Surface> and its pictures: no caption, hint, paragraph, code block, step or list
//      of files;
//    - every part a picture names has an entry, and every entry is reached from a picture (through insides and links);
//    - a part is one or two short lines;
//    - no dead link: a part, a tab, a memo or a commit that exists, a file that exists and, for file#symbol, has the
//      symbol as a word (a heading, for a .md); a link with a line number fails, so nothing needs re-anchoring when
//      unrelated code moves.
//    The names in parts.ts are checked by 2 and 4 like the pictures'.
// 7. Lifecycles come from the TLA+ specs (specs/tla, parts.ts SPECS): every act("Name"[, "spec"]) a picture draws is
//    defined in that spec (named in act), and a spec marked `all` has every action of its Next drawn or linked
//    ({ file: spec, sym: action }) from a part a picture reaches, so a lifecycle can't drift from the spec or lose an
//    action (the side ones, Tap, Expire …, live in the part modals, not on the picture).
// 8. Laid out by ELK, never by hand (UI.md Diagrams 4): layout.json is exactly what
//    layout.ts computes from graphs.ts now (else it is stale), no layout is wider than the frame, every tab draws its
//    pictures only through <Diagram id>, and no tab file or graph carries a coordinate (an x/y/width/height, a path's
//    d, a point or a bend). And no picture breaks layout.ts's lint: no line,
//    and so no dot riding it, through a label's box or a name; no two lines crossing; no line with more than 2 bends;
//    no bend on the main path; no wrap-around (a line turning back on itself), but a lifecycle's one-U back edge.
// 9. Every edge has its evidence (so no picture draws a flow that isn't there): typed, in every graph (graphs.ts
//    EdgeEvidence), ev: [{ rel, pin, level, witness? }], each pin a committed public file#symbol at HEAD, never
//    "observed" (a count from a live database is private), "tested" only with a witness test's file#symbol. The old
//    `// ev:` comments are retired: one in graphs.ts fails.
// 10. Show, don't describe: no graph has a title, and no node has a sub line over 3 words unless the node is mono (a real path or
//    name), so nothing under a name explains it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const HOME = homedir();
const LOG_HOME = process.env.LOG_HOME || process.env.REXCEL_HOME || join(HOME, ".log-server");
const INSTANCE_DIR = process.env.LOG_INSTANCE
	? resolve(process.env.LOG_INSTANCE)
	: existsSync(join(LOG_HOME, "instance"))
		? join(LOG_HOME, "instance")
		: join(ROOT, "installation");
const profileFile = join(INSTANCE_DIR, "profile.json");
const prefix: string = (existsSync(profileFile) && JSON.parse(readFileSync(profileFile,"utf8")).launchPrefix) || "local.log.";
const TEACH = join(ROOT, "web/src/components/teach");
const MAX = 15;
const OFFLINE = process.argv.includes("--offline");
const ORIGIN = process.env.LOG_ORIGIN ?? "http://localhost:4747"; // read-only GETs only

// Modules log.ts runs that no picture or part names on purpose, and why (the phrases "drawn as", "box" and "in the
// words" date from the old Where it runs picture: each is now a thing in a part modal, or deliberately left out).
const NOT_DRAWN = {
	"threads.ts": "activity and relationships by thread in Topos",
	"sheaf.ts": "the Topos data (thread hierarchy, conversation stalks, worker spurs, delivery edges, cross-room overlaps, pre-cap room subsites): the Organigram, Room Zoom and Timeline lenses are the picture",
	"sheaf-scope.ts": "pure room-subsite restriction and boundary-stub projection for Topos room zoom: part of sheaf.ts",
	"time-window.ts": "shared time-window parsing, two-sided SQLite entry bracketing, global bounds and activity density histograms: part of explorer/http.ts and sheaf.ts",
	"traffic.ts": "shared per-thread turn and message traffic rollups reused across Topos and Usage: part of explorer/threads.ts",
	"artifact-scheme.ts": "shared zero-dep visual scheme declaration and frontmatter helper for artifacts: a library, like htmlSchema.ts, not a mover",
	"http.ts": "the explorer's routes: plumbing, not a mover",
	"home.ts": "resolves Log's home directory (~/.log or $LOG_HOME): plumbing, not a mover",
	"mail.ts": "tells as mail: held in log_state until the thread wakes; drawn with the tell line in the Log part's words",
	"jobs-usage-schema.ts": "the job usage record's schema (Effect pilot): a type, not a mover",
	"htmlSchema.ts": "the markdown schema the viewer, the PDF and shared pages share: a library, not a mover",
	"context.ts": "the Context modal's numbers: a view of what fills a thread, nothing moves through it",
	"cost.ts": "the compaction band and cache settings: inside pi-durable's box",
	"organs.ts": "the instance's names (organs, owner threads, local day): configuration, not a mover",
	"clothes.ts": "a thread's look (its garments): view state each thread writes for itself, not a mover",
	"signals.ts": "tools.await_signal: a script waiting on a gate or a job: a tool inside codemode",
	"jobs.ts": "rexcel land, revert, why and tidy over the job modules drawn in Workers",
	"compaction.ts": "the compaction hook: inside pi-durable's box",
	"incident.ts": "the incident tool: one entry in log.sqlite per compaction incident",
	"acp-prompt.ts": "the prompt text of an ACP harness: part of acp.ts, named in the harness part",
	"google-decisions.ts": "the Decisions API classifier (gemini-decision-2, 0 output tokens): a model call inside the harness's box",
	"google-images.ts": "native Gemini image-generation provider (nano-banana-3, 3.1-flash-image, 3-pro-image): a model call inside the harness's box",
	"overview.ts": "GET /api/usage/overview, the Usage view's Today cockpit and Health data: the Usage view is the picture",
	"ui-studio.ts": "GET /api/ui/studio, the UI Studio's live snapshot (clothes, contact sheet, deploy hash): the UI Studio is the picture",
	"remark-latex.ts": "KaTeX math in markdown, shared by the viewer, the PDF and shared pages: a library, like htmlSchema.ts, not a mover",
	"codemode-calls.ts": "the Codemode wiring diagrams' data (nested calls, byte meter, SQL plans, Sys1 results): the Codemode wiring is the picture",
	"sql.ts": "the tools.sql engine (DuckDB/SQLite, relational-algebra plans): a tool inside codemode, drawn by the wiring diagrams",
	"tracepress.ts": "the tools.tracepress engine (Ziems/tracepress map/reduce/fold with Jev System One & frontier LMs): a tool inside codemode for agent trace analysis",
	"optional.ts": "dynamic loader for optional personal/private modules (omitted in the public log-server export): part of log.ts startup",
	"failover.ts": "holiday failover: provider circuit breaker + /api/providers, switches the turn to the next signed-in provider: inside the harness's box (a mover; the harness part should say it)",
	"local.ts": "OpenAI-compatible local endpoint provider (Ollama/LM Studio/MLX/vLLM): one more provider in the harness's box, unconfigured by default",
	"llm-query.ts": "tools.llm_query / models.complete, the fresh-context System Two sub-calls inside codemode: drawn by the Codemode wiring",
	"rex-theme.ts": "tints a cel's Rex terminal by state (set_theme): a Workers detail, not a mover",
	"handoff.ts": "the model-only handoff tool (pi.reset entry, fresh context): one tool in the harness's box, named in no picture",
	"blackboard.ts": "Layer 1 SQLite blackboard + Layer 3 Bradley plug gate: prototype that routes fyi/report mail, not yet drawn (a mover; Workers/mail owner to draw it)",
	"steer.ts": "cuts a streaming answer short: part of the harness's model calls",
	"telemetry.ts": "drawn as telemetry.sqlite",
	"costhistory.ts": "the Usage view's data, from telemetry.sqlite",
	"cost-items.ts": "one cost per job, todo, artifact and room for the cost pills, and the $100 alert: read from the jobs and telemetry.sqlite",
	"claudecode.ts": "reads Claude Code's own logs for a job's tokens: part of jobs.ts",
	"media.ts": "uploads: drawn as media/",
	"files.ts": "library/files.ts is the viewer, files/files.ts runs file and folder threads",
	"reading.ts": "drawn as log_state reading",
	"pdftail.ts": "the reader's page index: in the words",
	"rexhealth.ts": "waits for the Rex server; no state of its own",
	"use-api.ts": "drawn as log_state use",
	"memory.ts": "drawn as the Memory view",
	"api.ts": "explorer/api.ts, /api/explorer: read-only movements from log.sqlite, drawn by the explorer tab itself",
	"memtable.ts": "drawn as the memory table in log.sqlite",
	"todos.ts": "drawn as the Todos document",
	"notes.ts": "The user's notes above ## Agent notes in a markdown artifact, and the flag when a version drops them: part of the artifact threads",
	"writers.ts": "who wrote a file-backed artifact's outside edit (a job's transcript or a commit of it), for its version's writer: part of the artifact threads",
	"render.ts": "an artifact's frame: its React/TSX compiled with esbuild and its Tailwind classes, from our own bundle: part of the artifact threads",
	"history.ts": "a tool only code-mode scripts call, searching a conversation's own entries: inside pi-durable's box",
	"places.ts": "the one list of where things live on the mini, read by files.ts and backup.ts: in the words",
	"secrets.ts": "the Give log a secret form: a value goes to the macOS Keychain, never log.sqlite; log_state keeps names and dates",
	"feedback.ts": "pulls the notes left on a shared page from KV into the artifact thread, only for a day after a share's sync or when a share panel opens: part of Sync live version",
	"mentions.ts": "which threads mention a Library file, for the nav shell: a read of log.sqlite",
	"tailnet.ts": "the tailnet guard: runs tailscale up once when the backend is Stopped, one note per outage; tailscale is drawn as the phone's way in",
	"pdf.ts": "an artifact's Download PDF: its newest version printed on demand by headless Chrome, cached per version in <home>/pdf/",
	"md2html.ts": "renders markdown to HTML for pdf.ts, the way the artifact view renders it",
	"trailer.mjs": "the Job trailer's text, re-exported by jobs.ts and run as the prepare-commit-msg hook inside the contained worker image",
	"heal.ts": "log's self-heal: one writer lock on log.sqlite.writer, the run ledger (log_state heal), the crash-loop brake and quarantining a doc that won't load; read by /api/health: part of the process, in the words",
	"nonce.ts": "send-once for a retried /api/send or /api/dispatch (a nonce seen in the last 10 minutes is answered, not submitted again): in memory, in the words",
	"raw.ts": "the raw durable view's read of one conversation's entries (GET /api/raw): a read of log.sqlite",
	"listeners.ts": "a thread's watches on outside events (sources software and a daily clock, a code filter, a note to the thread): one 60 s tick in the process, rows in log.sqlite (listeners, listener_runs): in the words",
	"harness.ts": "the harness seam: a HarnessAdapter declares what runs a thread's model turns and its capabilities (loop, caching, measured model calls, native tools, billing): inside pi-durable's box, in the words (log/harness)",
	"acp.ts": "the generic external harness over ACP (an agent CLI on stdio), with mcp-shim.ts bringing log's tools to it: inside pi-durable's box, in the words (log/harness)",
	"agy.ts": "Neon: the thin Antigravity preset on acp.ts: inside pi-durable's box, in the words (log/model)",
	"keys.ts": "the keys trial: promise, wait and constraint keys for a trial thread, rows in log.sqlite (keys): inside pi-durable's box, like standing",
	"safegit.ts": "git as the Mac's land uses it, never trusting state a contained job wrote: part of landing a worker job (jobs.ts), in the Rex words",
	"origin.ts": "the second (embed) origin and the same-origin rule for state-changing requests: part of the HTTP server, in the words",
	"standing.ts": "each thread's standing-asks ledger (log.sqlite's standing table): only what the user said or confirmed, shown as a prompt section, kept by a script-only tool: inside pi-durable's box, like history",
	"jobs-shared.ts": "shared helpers (git, paths, container liveness) for jobs.ts's split modules: inside jobs.ts's box",
	"jobs-store.ts": "macros parsing, brief reads, job store CRUD, guards and /api/jobs: re-exported by jobs.ts",
	"jobs-usage.ts": "Claude Code transcript token/cost join and result extraction: re-exported by jobs.ts",
	"jobs-worktree.ts": "worktree and data-repo creation, trust and landing: re-exported by jobs.ts",
	"jobs-lifecycle.ts": "container lifecycle, residue cleanup, job trailers and /api/why: re-exported by jobs.ts",
	"state.ts": "the log_state table in log.sqlite (use, reading, push, shares …), the side files' one system of record: inside log.sqlite's box, in the words",
	"quota.ts": "quota state per provider, recorded as telemetry span attributes: part of the harness's model calls, in the Usage words",
	"refs.ts": "the checks a tell carries (commit, entry, todo, path), verified when sent: part of the tell, in the words",
	"http.ts": "the HTTP helpers (content types, compression, send, json, a request's body, the build id): part of the HTTP server, in the words",
	"embed.ts": "the embed origin's server: part of the HTTP server, with origin.ts",
	"messages.ts": "entries as the view's messages (and the recent-turns window): what /api/events carries, a read of log.sqlite",
	"models.ts": "the model toggle's choices and pi's shared auth.json credentials: part of the harness's model calls",
	"codemode.ts": "code mode's replay-safe read and write, and bash's 300 s cap: inside pi-durable's box",
	"daily-flow.ts": "runs usage/flow.ts once a day and posts what tripped to the Usage thread: part of the Usage words",
	"plugins.ts": "thin plugin registration seam (LOG_PLUGINS filter, HTTP routes, SPA paths, stop): part of log.ts",
	"view.ts": "every view's remembered state (GET/PUT /api/view), one key per view in log_state view: inside log.sqlite's box, like reading",
	"installation.ts": "resolves installation-specific names (never credentials) from release/instance, LOG_INSTANCE or legacy dir: plumbing, not a mover",
	"integrations.ts": "reads optional adapter settings (backups.keepDaily, backups.r2Bucket) without starting services: configuration, not a mover",
	"capacity.ts": "advisory host capacity budget and admission pressure (CPU, memory, disk, quota) for worker claims: inside Workers",
	"process-tree.ts": "worker process-group cleanup and read-only PPID-1 orphan detection: inside Workers",
	"scheduler.ts": "validated checkpoints, atomic staging-to-target publish, and worker queue/recovery metrics: inside Workers",
	"read-cost.ts": "worker-thread read-only snapshot of cost inputs (history, log, jobs) so accounting stays with the owner: inside Usage",
	"pi-jobs.ts": "reads non-Claude-Code (pi Gemini) worker job usage directly so Usage views stay whole: inside Usage",
	"scoped-mcp.ts": "opt-in loopback MCP listener with revocable conversation grants and bounded read tools: external integration seam",
	"mcp-callback.ts": "HMAC signing, challenge verification and pinned HTTPS sender for scoped MCP webhook callbacks: part of scoped-mcp.ts",
	"mcp-webhooks.ts": "persisted webhook subscriptions, cursors and retry leases for scoped MCP: part of scoped-mcp.ts",
	"mcp-events.ts": "commit-ordered event cursors for scoped MCP Events polling: part of scoped-mcp.ts",
	"mcp-webhook-controls.ts": "opt-in standard and OpenAI webhook control tools on the scoped MCP listener: part of scoped-mcp.ts",
	"mcp-mail.ts": "attributed MCP follow-up delivery and native receipt gating by app and thread: part of scoped-mcp.ts",
	"mcp-usage.ts": "scoped MCP usage and spend summary projection over granted threads: part of scoped-mcp.ts",
	"mcp-observe.ts": "principal-admin boundary enforcement and scope filtering for global MCP observability tools: part of scoped-mcp.ts",
	"mcp-admin.ts": "reversible principal-admin mutations (todos, artifacts, rooms, memory) over scoped MCP: part of scoped-mcp.ts",
	"mcp-jobs.ts": "direct worker job admission and receipts over scoped MCP (job_submit, job_receipt): part of scoped-mcp.ts",
	"mcp-job-land.ts": "job_land over scoped MCP: check, pull request or no-remote land of a finished direct job, through landJob: part of scoped-mcp.ts",
	"account-routing.ts": "pure account-aware routing registry, validator, dry-run planner and shadow evidence gate (docs/account-routing.md): inside the harness",
	"observe.ts": "fixed metadata projections (congestion, orphans) for native Code Mode observation tools: read-only seam",
	"health.ts": "GET /api/health handler reporting live release, session status, capacity, orphans and event-loop delays: part of the HTTP server",
	"claude-account.ts": "reads Claude Code's .claude.json email and org UUID (mtime-cached) so drivers and Usage attribute accounts with one rule: inside the harness",
	"org-probe.ts": "non-billing GET /v1/models org-ID probe and mismatch check for worker Keychain tokens, cached for drivers(): inside the harness",
	"vocabulary.ts": "public labels and source paths used by the docs, settings and navigation",
	"visual-tokens.ts": "root visual identity compiler for /api/visual/tokens.{css,json}, live blocks, artifacts and System → Design Kit: shared tokens, not a mover",
	"model-catalog.ts": "shared thread model aliases and worker model list (MODELS, WORKER_MODELS) for the harness and docs: declaration table, inside the harness",
	"file-http.ts": "File read routes and query parameters shared by the handler and API reference",
	"config-http.ts": "Config read routes and query parameters shared by the handler and API reference",
	"mesh-http.ts": "Mesh HTTP paths and stream labels shared by the handler and API reference",
	"mesh-stream.ts": "live Mesh intranet snapshot and SSE stream (GET /api/mesh/snapshot, /api/mesh/stream) over log.sqlite and grant metadata: read-only seam",
	"health-extras.ts": "7-day Media watching and fkit reuse rollups for GET /api/usage/overview: part of overview.ts, which the Usage view draws",
	"sql-plan.ts": "pure-TypeScript SQL clause to relational-algebra AST parser shared by harness/sql.ts and browser subcircuit diagrams: helper, inside codemode",
	"boundary-types.ts": "pure types and card/scope helpers for Global Inner Boundary and Goal Deck: part of todos/boundary.ts",
	"boundary-actions.ts": "reversible boundary action dispatcher (advance, done, park, snooze): part of todos/boundary.ts",
	"boundary-room.ts": "fractal room-level boundary projection for Room Kanban boards: part of todos/boundary.ts",
	"boundary-http.ts": "HTTP routes (/api/todos/boundary, /api/rooms/:id/boundary, /api/todos/boundary/action): part of todos/boundary.ts",
	"entry-window.ts": "entry-ID floor helper for time-window SQLite scans: helper, inside Usage",
};
// launchd jobs no picture or part names on purpose.
const JOBS_NOT_DRAWN = { [prefix + "rexcel"]: "runs once at login: opens Rex, the workbook and the menu bar app", [prefix + "log.watchdog"]: "outside Log on purpose: asks /api/health each minute and pushes to the user when Log is down" };

let failed = 0;
let warned = 0;
const fail = (msg) => (failed++, console.log(`FAIL ${msg}`));
const warn = (msg) => (warned++, console.log(`WARN ${msg}`));
const read = (f) => readFileSync(f, "utf8");
// A repo file as committed at HEAD (undefined if it isn't); a file outside the repo, from disk.
const committed = (file) => {
	if (!file.startsWith(ROOT + "/") || file.startsWith(ROOT + "/node_modules/")) return read(file);
	try {
		return execFileSync("git", ["-C", ROOT, "show", `HEAD:${file.slice(ROOT.length + 1)}`], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });
	} catch {
		const e = new Error(`${file.slice(ROOT.length + 1)} is not committed`);
		e.code = "not committed";
		throw e;
	}
};
const tilde = (p) => (p.startsWith("~") ? join(HOME, p.slice(1)) : p);

// The pictures' files: the tab bodies and the graphs ELK lays out (graphs.ts holds every drawn name, part and act()).
const LESSON_FILES = [...readdirSync(TEACH).filter((f) => f.endsWith(".tsx")), "graphs.ts"];

// ---- The explainers' words and pictures ----

// What a reader sees: string literals and JSX text, without comments, imports and class names.
const shown = (src) =>
	src
		.replace(/\{\/\*[\s\S]*?\*\/\}/g, " ")
		.replace(/^\s*\/\/.*$/gm, " ")
		.replace(/\s\/\/ .*$/gm, " ")
		.replace(/^import .*$/gm, " ")
		.replace(/className=(\{[^}]*\}|"[^"]*")/g, " ")
		.replace(/&apos;/g, "'")
		.replace(/&gt;/g, ">")
		.replace(/&lt;/g, "<");
const SOURCES = [...LESSON_FILES.map((f) => join(TEACH, f)), join(TEACH, "parts.ts"), join(TEACH, "parts-more.ts"), join(ROOT, "web/src/lib/teach.ts")];
const TEXT = SOURCES.map((f) => ({ f: f.slice(ROOT.length + 1), text: shown(read(f)) }));
// Only what is shown as code: <code> spans and string literals (a picture's labels).
const CODE = TEXT.map(({ f, text }) => ({ f, text: [...text.matchAll(/<code>([^<]*)<\/code>|"([^"\n]*)"|`([^`]*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]).join("\n") }));
const each = (re, fn, among = TEXT) => {
	const seen = new Set();
	for (const { f, text } of among)
		for (const m of text.matchAll(re)) {
			const key = `${f} ${m[0]}`;
			if (!seen.has(key)) seen.add(key), fn(m, f);
		}
};

// ---- 2. Names exist ----

const gitFiles = execFileSync("git", ["-C", ROOT, "ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
const DIRS = [LOG_HOME, INSTANCE_DIR, join(LOG_HOME, "library"), join(HOME, ".log"), join(HOME, "Ref"), join(HOME, "Work"), join(HOME, "Code"), join(HOME, "Artifacts"), join(HOME, "Artifacts/Log"), ROOT, join(ROOT, "web"), join(ROOT, "web/src"), HOME];
const fileExists = (p) => {
	if (p.startsWith("~")) return existsSync(tilde(p).replace(/\/$/, ""));
	if (p.endsWith("/")) return DIRS.some((d) => existsSync(join(d, p)));
	if (p.includes("/")) return gitFiles.some((g) => g === p || g.endsWith(`/${p}`)) || DIRS.some((d) => existsSync(join(d, p)));
	return gitFiles.some((g) => basename(g) === p) || DIRS.some((d) => existsSync(join(d, p)));
};
// The placeholder brief name log's own prompt uses in examples.
// and a job's branch, job/<id>, which is no folder.
const PLACEHOLDER = /^(BRIEF-x\.md|job\/)$/;
const EXT = "mjs|js|lua|tsx|ts|swift|sqlite|json|jsonl|md|plist|txt|css|svg";
let names = 0;
// ~/paths, file names with an extension (bare or with folders), and folder names ending in /.
each(new RegExp(`(?<![\\w@/.:-])(~/[\\w.@/-]*\\w/?|(?:[\\w-]+/)*[\\w-]+\\.(?:${EXT})\\b(?!\\()|(?:[a-z][\\w-]*/)+(?=[\\s"'\`<,·)…]|$))`, "g"), (m, f) => {
	const p = m[1];
	if (/^(https?|api|and|or)\b/.test(p) || PLACEHOLDER.test(p)) return;
	names++;
	if (!fileExists(p)) fail(`${f}: names ${p}, which doesn't exist`);
});
// rex and rexcel subcommands (workers/cli; `rexcel` is its alias), where they are shown as code.
const rexCmds = (() => {
	try {
		return new Set([...execFileSync("rex", ["--help"], { encoding: "utf8" }).matchAll(/^ {2}([a-z-]+)(?:, ([a-z-]+))?\s{2,}/gm)].flatMap((m) => [m[1], m[2]]).filter(Boolean));
	} catch {
		warn("rex --help failed: rex commands not checked");
	}
})();
const rexcelCmds = new Set([...read(existsSync(join(ROOT, "workers/cli")) ? join(ROOT, "workers/cli") : join(ROOT, "rexcel")).matchAll(/^  ([a-z|-]+)\)/gm)].flatMap((m) => m[1].split("|")));
each(
	/(?:^|[|;:·,(]\s*|\band )rex (?:-[a-z] \S+ )*([a-z][a-z-]*)\b/gm,
	(m, f) => {
		names++;
		if (rexCmds && !rexCmds.has(m[1])) fail(`${f}: names \`rex ${m[1]}\`, not a rex command`);
	},
	CODE,
);
each(
	/(?:^|[|;(]\s*|: )rexcel ([a-z][a-z-]*)\b/gm,
	(m, f) => {
		names++;
		if (!rexcelCmds.has(m[1])) fail(`${f}: names \`rexcel ${m[1]}\`, not a rexcel command (${[...rexcelCmds].join(" ")})`);
	},
	CODE,
);
// Entry kinds, against log.sqlite (read-only).
const kinds = (() => {
	if (OFFLINE) return;
	try {
		const dbPath = existsSync(join(LOG_HOME, "log.sqlite")) ? join(LOG_HOME, "log.sqlite") : join(HOME, ".rexcel/log.sqlite");
		const db = new DatabaseSync(dbPath, { readOnly: true });
		const k = new Set([...db.prepare("SELECT DISTINCT json_extract(record,'$.kind') k FROM entries").all(), ...db.prepare("SELECT DISTINCT kind k FROM documents").all().map((r) => ({ k: r.k.startsWith('"') ? JSON.parse(r.k) : r.k }))].map((r) => r.k));
		db.close();
		return k;
	} catch (e) {
		warn(`log.sqlite: ${e.message}: entry kinds not checked`);
	}
})();
each(/(?<![\w./-])((?:log|pi)\.[a-z][\w-]*)\b(?!\.)/g, (m, f) => {
	if (new RegExp(`\\.(${EXT})$`).test(m[1])) return;
	names++;
	if (existsSync(join(HOME, "Library/LaunchAgents", `${prefix}${m[1]}.plist`))) return; // a launchd service (Services tab)
	if (kinds && !kinds.has(m[1])) fail(`${f}: names entry or document kind ${m[1]}, not in log.sqlite (${[...kinds].join(" ")})`);
});
// API routes, against the server's code.
const serverCode = gitFiles.filter((g) => /^((workers|server|harness|memory|files|library|todos|usage)\/)?[^/]+\.(mjs|ts)$/.test(g)).map((g) => { try { return committed(join(ROOT, g)); } catch { return ""; } }).join("\n");
each(/\/api\/[\w/-]*\w/g, (m, f) => {
	names++;
	if (!serverCode.includes(m[0])) fail(`${f}: names ${m[0]}, which no server file serves`);
});
// Cel addresses: well formed, and (a warning: the sheet changes) on the sheet now.
const labels = (() => {
	if (OFFLINE) return;
	try {
		return new Set(JSON.parse(execFileSync("rex", ["block", "ls", "-s", "rexcel", "--json"], { encoding: "utf8", timeout: 5000 })).blocks.map((b) => b.label));
	} catch {
		warn("rex block ls failed: cel addresses only checked for form");
	}
})();
const addrOk = (a) => /^[01]*\.[01]*$/.test(a) && a !== ".";
each(/\bcel\(([^)]*)\)|-b ([\d.]+)\b|(?<=^|["'>\s])(\.?[01]*\.[01]+|[01]+\.[01]*)(?= = )/gm, (m, f) => {
	const a = m[1] ?? m[2] ?? m[3];
	if (a === "ADDR" || a === "X") return;
	names++;
	if (!addrOk(a)) fail(`${f}: cel address ${a} is not an address (binary x.y)`);
	else if (labels && !labels.has(a)) warn(`${f}: cel ${a} isn't on the sheet now (${[...labels].filter(addrOk).join(" ")})`);
});
// "the X thread|memo|room": an artifact or room title now.
const titles = await (async () => {
	if (OFFLINE) return;
	try {
		const r = await (await fetch(`${ORIGIN}/api/rooms`, { signal: AbortSignal.timeout(5000) })).json();
		return new Set([...r.rooms, ...r.artifacts].map((x) => x.title));
	} catch {
		warn(`${ORIGIN}/api/rooms unreachable: thread titles not checked`);
	}
})();
each(/\b[Tt]he ([A-Z][\w∂:' -]*?) (thread|memo|room)\b/g, (m, f) => {
	if (/^(Rex|Sheet|Todo|Room)$/.test(m[1]) && m[2] !== "memo") return;
	names++;
	if (titles && !titles.has(m[1])) fail(`${f}: names "the ${m[1]} ${m[2]}", but no artifact or room is titled ${JSON.stringify(m[1])}`);
});
// Title lists drawn in a diagram: const ROOMS = [...] must be room titles, const MEMOS = [...] artifact titles, now.
const roomTitles = await (async () => {
	if (OFFLINE) return;
	try {
		return await (await fetch(`${ORIGIN}/api/rooms`, { signal: AbortSignal.timeout(5000) })).json();
	} catch {}
})();
each(/\bconst (ROOMS|MEMOS)\s*=\s*\[([^\]]*)\]/g, (m, f) => {
	const want = m[1] === "ROOMS" ? "room" : "artifact";
	const have = roomTitles && new Set(roomTitles[m[1] === "ROOMS" ? "rooms" : "artifacts"].map((x) => x.title));
	for (const [, t] of m[2].matchAll(/"([^"]*)"/g)) {
		names++;
		if (have && !have.has(t)) fail(`${f}: ${m[1]} draws ${JSON.stringify(t)}, but no ${want} is titled that now`);
	}
});
console.log(`names: ${names} checked`);

// ---- 3. Links open ----

const teachTs = read(join(ROOT, "web/src/lib/teach.ts"));
const topics = new Set([...teachTs.matchAll(/\{ topic: "(\w+)"/g)].map((m) => m[1]));
const folded = new Set([...(/FOLDED[^=]*= \{([^}]*)\}/.exec(teachTs)?.[1] ?? "").matchAll(/(\w+):/g)].map((m) => m[1]));
// The retired lesson is a redirect to the thread list. Its hash is still exercised by room-chart-layout.test.ts.
const threadRedirect = read(join(ROOT, "web/src/lib/modals.ts")).includes('if (arg === "explorer") return { kind: "topos", tab: "organigram", focus: "threads" }');
const webFiles = gitFiles.filter((g) => g.startsWith("web/src/") && /\.(tsx?|mjs)$/.test(g));
let links = 0;
for (const g of webFiles) {
	const src = read(join(ROOT, g));
	for (const m of src.matchAll(/#teach\/(\w+)|\blesson="(\w+)"|\btopic="(\w+)"|openTeach\("(\w+)"\)/g)) {
		const t = m[1] ?? m[2] ?? m[3] ?? m[4];
		links++;
		if (!topics.has(t) && !(m[1] && (folded.has(t) || (t === "explorer" && threadRedirect)))) fail(`${g}: links to lesson "${t}", which doesn't exist (${[...topics].join(" ")})`);
	}
}
console.log(`links: ${links} checked against ${topics.size} lessons and ${folded.size} folded names`);

// ---- 4. No line numbers in prose ----

each(new RegExp(`\\b[\\w./-]+\\.(?:${EXT}):\\d+`, "g"), (m, f) => fail(`${f}: prose names ${m[0]}; a line number drifts: cite a part's file link instead`));

// ---- 5. Nothing new left out of the picture ----

const logTsx = TEXT.map((t) => t.text).join("\n");
const modules = new Set();
const follow = (f) => {
	if (modules.has(f)) return;
	let src;
	try {
		src = committed(join(ROOT, f));
	} catch {
		return;
	}
	modules.add(f);
	for (const m of src.matchAll(/(?:from|import) "(\.\.?\/[\w/-]+\.m?[jt]s)"|(?:join|load)\(dir, "\.?\/?([\w/-]+\.m?[jt]s)"\)/g))
		follow(m[1] ? join(dirname(f), m[1]) : m[2]);
};
follow("log.ts");
for (const m of [...modules].map((p) => basename(p))) if (!logTsx.includes(m) && NOT_DRAWN[m] === undefined) fail(`teach: log runs ${m}, but no picture or part names it (name it in a part, or add it to NOT_DRAWN with why)`);
for (const m of Object.keys(NOT_DRAWN)) if (![...modules].some((p) => basename(p) === m)) warn(`NOT_DRAWN lists ${m}, which log.ts no longer runs`);
const agents = join(HOME, "Library/LaunchAgents");
const jobs = existsSync(agents) ? readdirSync(agents).filter((p) => p.startsWith(prefix + "log")).map((p) => p.replace(/\.plist$/, "")) : [];
let loaded = "";
try {
	loaded = execFileSync("launchctl", ["list"], { encoding: "utf8" });
} catch {}
const isLoaded = (j) => loaded.split("\n").some((l) => l.split("\t")[2] === j);
for (const j of jobs) if (isLoaded(j) && !logTsx.includes(j) && !logTsx.includes(j.slice(prefix.length)) && JOBS_NOT_DRAWN[j] === undefined) fail(`teach: launchd runs ${j}, but no picture or part names it`);
console.log(`picture: ${modules.size} modules, ${jobs.length} launchd jobs`);

// ---- 6. Short surfaces, depth in part modals ----

// The tabs: LESSONS only (a SECTION, like durable, is part of a tab).
const tabs = new Set([...(/export const LESSONS = \[([\s\S]*?)\] as const/.exec(teachTs)?.[1] ?? "").matchAll(/\{ topic: "(\w+)"/g)].map((m) => m[1]));
const PARTS_MOD = await import(join(TEACH, "parts.ts"));
const { PARTS } = PARTS_MOD;
const words = (s) => s.split(/\s+/).filter(Boolean).length;
// No words under the pictures: the old surface lines and hint are gone for good.
for (const k of ["SURFACES", "HINT"]) if (k in PARTS_MOD) fail(`parts.ts: exports ${k}: a tab is its pictures only, no caption or hint (briefs/BRIEF-organ-diagrams-show.md)`);
// Each tab's lesson: <Surface tab> around its picture and nothing else.
const TAB_FILE = { log: "log.tsx", library: "ref.tsx", memory: "memory.tsx", todos: "todos.tsx", artifacts: "artifacts.tsx", workers: "workers.tsx", services: "services.tsx", usage: "usage.tsx", ui: "ui.tsx" };
for (const t of tabs) {
	const f = TAB_FILE[t];
	if (!f || !existsSync(join(TEACH, f))) {
		fail(`the ${t} tab: no file (TAB_FILE in check.ts)`);
		continue;
	}
	const branch = /export default function \w+\(\) \{[\s\S]*?\n  return \(([\s\S]*?)\n  \)\n\}/.exec(read(join(TEACH, f)))?.[1];
	if (!branch) {
		fail(`${f}: no surface (export default … return (<Surface tab="${t}">…</Surface>))`);
		continue;
	}
	if (!new RegExp(`<Surface tab="${t}">`).test(branch)) fail(`${f}: the lesson isn't <Surface tab="${t}">`);
	const extra = branch.replace(/<\/?Surface\b[^>]*>/g, "").replace(/<(\w+Picture|Figure)\b[^>]*?\/>/g, "").replace(/\{figure\}/g, "").replace(/<Figure\b[\s\S]*?\/>\s*$/g, "");
	if (/<(p|pre|code|Code|Step|Section|ol|ul|li|dl|table)\b/.test(extra)) fail(`${f}: the surface draws more than its picture: ${extra.trim().slice(0, 80)}`);
}
// Parts.
const PART = new Map();
for (const p of PARTS) {
	if (PART.has(p.id)) fail(`parts.ts: ${p.id} defined twice`);
	PART.set(p.id, p);
	if (!/^[a-z]+\/[a-z0-9-]+$/.test(p.id) || !tabs.has(p.id.split("/")[0])) fail(`parts.ts: ${p.id}: an id is <tab>/<slug>, with a tab of lib/teach.ts`);
	if (!p.lines?.length || p.lines.length > 2) fail(`parts.ts: ${p.id} has ${p.lines?.length ?? 0} lines (one or two)`);
	for (const l of p.lines ?? []) if (words(l) > 35) fail(`parts.ts: ${p.id}: a line of ${words(l)} words (a part's line is short: 35 at most)`);
}
// The parts the pictures name: any "<tab>/<slug>" string in a tab's file.
const drawn = new Map();
for (const f of LESSON_FILES)
	for (const m of read(join(TEACH, f)).matchAll(/["']([a-z]+\/[a-z0-9-]+)["']/g))
		if (tabs.has(m[1].split("/")[0]) && !/\.(?:mjs|tsx?|md)$/.test(m[1])) drawn.set(m[1], f);
for (const [id, f] of drawn) if (!PART.has(id)) fail(`${f}: draws part ${id}, which has no entry in parts.ts`);
const reached = new Set();
const visit = (id) => {
	if (reached.has(id) || !PART.has(id)) return;
	reached.add(id);
	const p = PART.get(id);
	for (const c of p.inside ?? []) visit(c);
	for (const l of p.links ?? []) if (l.part) visit(l.part);
};
for (const id of drawn.keys()) visit(id);
for (const id of PART.keys()) if (!reached.has(id)) fail(`parts.ts: ${id} is reached from no picture (draw it, or put it inside or link it from a part that is)`);
// Links.
const isCommit = (h) => {
	try {
		execFileSync("git", ["-C", ROOT, "cat-file", "-e", `${h}^{commit}`], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
};
let partLinks = 0;
let symbols = 0;
const where = (p) => (p.startsWith("~") ? tilde(p) : join(ROOT, p));
for (const p of PARTS) {
	for (const c of p.inside ?? []) {
		partLinks++;
		if (!PART.has(c)) fail(`parts.ts: ${p.id} has inside it ${c}, which has no entry`);
	}
	for (const l of p.links ?? []) {
		partLinks++;
		if ("part" in l) !PART.has(l.part) && fail(`parts.ts: ${p.id} links to part ${l.part}, which has no entry`);
		else if ("tab" in l) !topics.has(l.tab) && fail(`parts.ts: ${p.id} links to tab ${l.tab}, which doesn't exist`);
		else if ("memo" in l) !existsSync(where(l.memo)) && fail(`parts.ts: ${p.id} links to memo ${l.memo}, which doesn't exist`);
		else if ("commit" in l) !isCommit(l.commit) && fail(`parts.ts: ${p.id} links to commit ${l.commit}, which isn't in the repo`);
		else if ("file" in l) {
			const file = where(l.file);
			if (/\.sqlite\b/.test(l.file)) fail(`parts.ts: ${p.id} links to ${l.file}: the file viewer refuses a database`);
			if ("line" in l || "has" in l) fail(`parts.ts: ${p.id} links to ${l.file} by line: cite file#symbol ({ file, sym }), which needs no re-anchoring`);
			let text;
			try {
				text = committed(file);
			} catch (e) {
				fail(`parts.ts: ${p.id} links to ${l.file}, which ${e.code === "not committed" ? "isn't committed" : "doesn't exist"}`);
				continue;
			}
			if (!l.sym) continue;
			symbols++;
			const esc = l.sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			const md = /\.md$/.test(l.file);
			const found = md ? new RegExp(`^#+\\s+${esc}\\s*$`, "m").test(text) : new RegExp(`(?<![\\w$])${esc}(?![\\w$])`).test(text);
			if (!found) fail(`parts.ts: ${p.id} links to ${l.file}#${l.sym}, which ${md ? "has no such heading" : "doesn't have that symbol"}`);
		} else fail(`parts.ts: ${p.id} has a link of no kind: ${JSON.stringify(l)}`);
	}
}

// ---- 7. Lifecycles from the TLA+ specs ----

const { SPECS = {} } = await import(join(TEACH, "parts.ts"));
const tla = {};
for (const [k, { file }] of Object.entries(SPECS)) {
	let text;
	try {
		text = committed(join(ROOT, file));
	} catch {
		fail(`parts.ts: SPECS.${k} is ${file}, which ${existsSync(join(ROOT, file)) ? "isn't committed" : "doesn't exist"}`);
		continue;
	}
	const defined = new Set([...text.matchAll(/^(\w+)(?:\([^)]*\))?\s*==/gm)].map((m) => m[1]));
	const next = /^Next\s*==([\s\S]*?)(?=^\S)/m.exec(text)?.[1] ?? "";
	const actions = new Set([...next.matchAll(/\\\/\s*(\w+)(?:\(|\s*$)/gm)].map((m) => m[1]));
	tla[k] = { file, defined, actions, drawn: new Set() };
}
let tlaNames = 0;
for (const f of LESSON_FILES)
	for (const m of read(join(TEACH, f)).matchAll(/\b(act|inv)\("(\w+)"(?:, "(\w+)")?\)/g)) {
		const [, kind, name, k = "todo"] = m;
		tlaNames++;
		const spec = tla[k];
		if (!spec) {
			fail(`${f}: ${kind}("${name}") names spec "${k}", which isn't in parts.ts SPECS`);
			continue;
		}
		if (!spec.defined.has(name)) fail(`${f}: draws ${kind} ${name}, which ${spec.file} doesn't define`);
		else if (kind === "act" && !spec.actions.has(name)) fail(`${f}: draws ${name} as an action, but it isn't in ${spec.file}'s Next`);
		if (kind === "act") spec.drawn.add(name);
	}
// An action a picture doesn't draw may live in a part a picture reaches, linked to the spec by its symbol.
for (const id of reached) for (const l of PART.get(id).links ?? []) for (const s of Object.values(tla)) if (l.file === s.file && l.sym && s.actions.has(l.sym)) s.linked = (s.linked ?? new Set()).add(l.sym);
for (const [k, s] of Object.entries(tla))
	if (SPECS[k].all) for (const a of s.actions) if (!s.drawn.has(a) && !s.linked?.has(a)) fail(`teach: ${s.file}'s Next has ${a}, which no picture draws (act("${a}"${k === "todo" ? "" : `, "${k}"`})) and no part a picture reaches links ({ file: "${s.file}", sym: "${a}" })`);
console.log(`specs: ${Object.keys(tla).length} TLA+ specs, ${tlaNames} names drawn`);

// ---- 8. Laid out by ELK, never by hand ----

let laidOut = 0;
let elkLoaded = false;
{
	let stored = "";
	try {
		stored = committed(join(TEACH, "layout.json"));
	} catch {
		fail("teach/layout.json isn't committed: run node web/src/components/teach/layout.ts");
	}
	// Without elkjs installed (a bare checkout, a container) layout.ts can't load: that is one failure, and the checks
	// below still run on the committed layout.json, so it can't hide the rest.
	const elk = await import(join(TEACH, "layout.ts")).catch((e) => {
		if (e?.code !== "MODULE_NOT_FOUND") throw e;
		fail(`teach/layout.ts can't load (${e.message.split("\n")[0]}): install packages to check layout.json is current and lint-clean`);
	});
	elkLoaded = !!elk;
	const { GRAPHS } = await import(join(TEACH, "graphs.ts"));
	const now = elk ? await elk.layoutAll() : JSON.parse(stored || "{}");
	if (elk && stored && stored !== elk.serialize(now)) fail("teach/layout.json is stale (graphs.ts or layout.ts changed since): run node web/src/components/teach/layout.ts and commit it");
	for (const [id, l] of Object.entries(now)) {
		laidOut++;
		if (elk && l.w > elk.FRAME) fail(`teach graph ${id}: ELK lays it out ${l.w} wide, over the ${elk.FRAME}-unit frame, so its type would be under 11px at 390`);
	}
	// What a picture must never do (layout.ts lint): a line or its moving dot through a label or a name, two lines
	// crossing, a line with more than 2 bends, a main-path line that bends, a wrap-around.
	if (elk) for (const g of GRAPHS) for (const p of elk.lint(g, now[g.id])) fail(`teach graph ${g.id}: ${p}`);
	const used = new Set();
	// A coordinate written by hand: an SVG position or size attribute with a number, a path's d starting with a number, or
	// (in graphs.ts) an x, y, points or bends key.
	const HAND = /\b(?:x|y|cx|cy|x1|y1|x2|y2|width|height|r)=\{?\s*["'`]?-?\d|\bd=\{?\s*["'`]\s*M\s*-?\d|\b(?:at|points)=\{\s*\[\s*-?\d/;
	for (const f of Object.values(TAB_FILE)) {
		const src = read(join(TEACH, f));
		const m = HAND.exec(src.replace(/^\s*\/\/.*$/gm, ""));
		if (m) fail(`${f}: a hand-written coordinate (${m[0]}): a picture is a graph in graphs.ts, laid out by ELK`);
		if (/<(?:Flow|Node|Label|Trip|Pic|path|rect|circle|line|text)\b/.test(src)) fail(`${f}: draws by hand: a tab draws its pictures only as <Diagram id="…" />`);
		for (const d of src.matchAll(/<Diagram id="([\w-]+)"/g)) used.add(d[1]);
	}
	const graphsSrc = read(join(TEACH, "graphs.ts")).replace(/^\s*\/\/.*$/gm, "");
	const key = /\b(?:x|y|points|bendPoints|bends|position)\s*:\s*[-\d[]/.exec(graphsSrc);
	if (key) fail(`graphs.ts: a hand-written coordinate (${key[0]}): give names, edges and partitions, and let ELK place them`);
	for (const g of GRAPHS) if (!used.has(g.id)) fail(`graphs.ts: graph ${g.id} is drawn by no tab (<Diagram id="${g.id}" />)`);
	for (const id of used) if (!GRAPHS.some((g) => g.id === id)) fail(`a tab draws <Diagram id="${id}" />, which graphs.ts doesn't define`);
	// Every file in teach/ has one role. The pure ones (graphs.ts, the data; scene.ts, the one geometry) import only each
	// other, with no React, JSX, DOM or @/ alias, so Node and Bun (scripts/build-docs.ts) import them as they are (this
	// check imports scene.ts and draws every graph with it); and Diagram.tsx draws through scene.ts's buildDiagramScene,
	// never geometry of its own, so the app and the static docs draw one picture one way.
	const ROLES = {
		tab: Object.values(TAB_FILE),
		drawing: ["Diagram.tsx", "kit.tsx", "Host.tsx", "PartModal.tsx", "lessons.tsx"],
		pure: ["graphs.ts", "scene.ts"],
		data: ["parts.ts", "parts-more.ts", "layout.json", "thread-map.template.svg", "thread-map.svg", "thread-map-phone.svg"],
		tool: ["check.ts", "layout.ts"],
	};
	const roleOf = new Map(Object.entries(ROLES).flatMap(([role, files]) => files.map((f) => [f, role])));
	for (const f of readdirSync(TEACH)) if (!roleOf.has(f)) fail(`teach/${f}: a file with no role (add it to ROLES in check.ts: tab, drawing, pure, data or tool)`);
	for (const f of ROLES.pure) {
		const src = read(join(TEACH, f));
		for (const m of src.matchAll(/^\s*(?:import|export)\b[^\n]*?\bfrom\s+"([^"]+)"/gm))
			if (!/^\.\/(graphs|scene)\.ts$/.test(m[1])) fail(`teach/${f}: imports ${m[1]}: a pure file imports only ./graphs.ts or ./scene.ts (with the extension), so Node and Bun load it as is`);
		if (/\bfrom\s+"react"/.test(src) || /\bReact\.|\bdocument\.|\bwindow\./.test(src.replace(/^\s*\/\/.*$/gm, "").replace(/"(?:[^"\\\n]|\\.)*"/g, "\"\""))) fail(`teach/${f}: a pure file uses React or the DOM`);
	}
	const { buildDiagramScene, renderDiagramSvg } = await import(join(TEACH, "scene.ts"));
	for (const g of GRAPHS) {
		const svg = renderDiagramSvg(buildDiagramScene(g, now[g.id]));
		for (const n of g.nodes) if (!svg.includes(`data-node="${n.id.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`)) fail(`teach graph ${g.id}: scene.ts's SVG has no data-node for ${n.id}`);
	}
	const diagramSrc = read(join(TEACH, "Diagram.tsx")).replace(/^\s*\/\/.*$/gm, "");
	if (!/\bbuildDiagramScene\(/.test(diagramSrc)) fail("Diagram.tsx: doesn't draw through scene.ts's buildDiagramScene (one geometry for the app and the docs)");
	const own = /\b(?:const|function)\s+(pathOf|length|heading|schedule|absolute|around|arrowPoints|flowBox)\b/.exec(diagramSrc + read(join(TEACH, "kit.tsx")));
	if (own) fail(`Diagram.tsx or kit.tsx: defines ${own[1]}, which is scene.ts's (one geometry for the app and the docs)`);
	console.log(`roles: ${roleOf.size} teach files, pure ${ROLES.pure.join(" and ")}, Diagram.tsx draws through scene.ts`);
}
// ---- 9. Every edge has its evidence ----

let evEdges = 0;
let evTyped = 0;
let evPins = 0;
{
	// The retired form: a `// ev:` comment over a one-line edge. Every edge now carries its evidence as data.
	read(join(TEACH, "graphs.ts"))
		.split("\n")
		.forEach((line, i) => /^\s*\/\/ ev:/.test(line) && fail(`graphs.ts:${i + 1}: a \`// ev:\` comment: evidence is typed now (ev: [{ rel, pin, level }] on the edge)`));
	// Typed evidence (graphs.ts EdgeEvidence): every pin resolves in the repo at HEAD (a committed file, public, with the
	// symbol as a word), no "observed" (a public picture cites code, never a private count or a live database), and
	// "tested" names its witness, a committed test file that has the symbol. Every edge of every graph is typed, and every
	// edge but a plain one (a home, not a flow) has at least one pin.
	const { GRAPHS } = await import(join(TEACH, "graphs.ts"));
	const RELS = new Set(["call", "import", "data", "control", "containment", "transport", "effect"]);
	const LEVELS = new Set(["declared", "derived", "tested"]);
	const PIN = /^([\w][\w./-]*\.(?:mjs|js|ts|tsx|swift|tla|lua|css|md))[#:]([\w$-]+)$/;
	const PRIVATE = /(^~|^\/|\.\.|\.sqlite\b|\.log-server|Keychain|\.env\b|\binstallation\/)/i;
	const resolvePin = (pin, what) => {
		if (typeof pin !== "string" || PRIVATE.test(pin)) return `${what} ${JSON.stringify(pin)} is not a public repo pin (file#symbol under the repo, never ~, a database or a secret)`;
		const m = PIN.exec(pin);
		if (!m) return `${what} ${JSON.stringify(pin)} is not file#symbol`;
		const [, f, sym] = m;
		let text;
		try {
			text = committed(join(ROOT, f));
		} catch {
			return `${what} ${pin}: ${f} ${existsSync(join(ROOT, f)) ? "isn't committed" : "doesn't exist"}`;
		}
		evPins++;
		const esc = sym.replace(/[$-]/g, "\\$&");
		if (!new RegExp(`(?<![\\w$])${esc}(?![\\w$])`).test(text)) return `${what} ${pin}: ${f} doesn't contain ${sym}`;
	};
	for (const g of GRAPHS)
		for (const e of g.edges) {
			evEdges++;
			const name = `teach graph ${g.id}: edge ${e.from} → ${e.to}`;
			if (!("ev" in e)) {
				fail(`${name} has no typed ev (every edge carries ev: [{ rel, pin, level }])`);
				continue;
			}
			evTyped++;
			if (!Array.isArray(e.ev)) {
				fail(`${name}: ev is not an array`);
				continue;
			}
			if (!e.plain && !e.ev.length) fail(`${name}: a flow with empty ev (only a plain edge, a home, may have none)`);
			for (const [k, x] of e.ev.entries()) {
				const at = `${name} ev[${k}]`;
				if (!RELS.has(x.rel)) fail(`${at}: rel ${JSON.stringify(x.rel)} is not one of ${[...RELS].join(" ")}`);
				if (x.level === "observed") fail(`${at}: level "observed" in a public graph (a count from a live database is private; cite code)`);
				else if (!LEVELS.has(x.level)) fail(`${at}: level ${JSON.stringify(x.level)} is not one of ${[...LEVELS].join(" ")}`);
				const bad = resolvePin(x.pin, "pin");
				if (bad) fail(`${at}: ${bad}`);
				if (x.level === "tested" || x.witness !== undefined) {
					if (!x.witness) fail(`${at}: level "tested" with no witness (the test's file#symbol)`);
					else if (!/\.test\.(?:ts|tsx|mjs|js)[#:]/.test(x.witness)) fail(`${at}: witness ${x.witness} is not a test file (*.test.ts)`);
					else {
						const badW = resolvePin(x.witness, "witness");
						if (badW) fail(`${at}: ${badW}`);
					}
				}
				for (const key of Object.keys(x)) if (!["rel", "pin", "level", "witness"].includes(key)) fail(`${at}: unknown key ${key}`);
			}
		}
	if (GRAPHS.length !== 17) warn(`teach: ${GRAPHS.length} graphs (17 when every edge was typed): check every new one carries ev`);
}
// ---- 10. Show, don't describe ----

let shownNodes = 0;
{
	const { GRAPHS } = await import(join(TEACH, "graphs.ts"));
	for (const g of GRAPHS) {
		if ("title" in g) fail(`teach graph ${g.id}: has a title (${JSON.stringify(g.title)}): a picture shows, it carries no question or caption`);
		for (const n of g.nodes) {
			shownNodes++;
			for (const l of n.sub ?? []) if (!n.mono && words(l) > 3) fail(`teach graph ${g.id}: node ${n.id}'s sub ${JSON.stringify(l)} is ${words(l)} words: a sub is only a name (mono), never an explanation`);
		}
	}
}
console.log(`show: ${shownNodes} nodes, no titles, no explaining subs`);
console.log(`evidence: ${evEdges} edges, ${evTyped} typed (${evPins} pins and witnesses resolved at HEAD), no // ev: comments`);
console.log(elkLoaded ? `layout: ${laidOut} graphs laid out by ELK, layout.json current, no hand coordinates, lint clean` : `layout: ${laidOut} graphs from the committed layout.json, no hand coordinates (elkjs missing: staleness and lint not checked)`);
console.log(`parts: ${PART.size} parts, ${drawn.size} drawn, ${partLinks} links, ${symbols} file#symbol anchors`);

console.log(failed ? `${failed} failed, ${warned} warnings` : `all checks pass${warned ? ` (${warned} warnings)` : ""}`);
process.exit(failed ? 1 : 0);
