import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { conf } from "../server/config.ts";
import { currentInstallation } from "../server/installation.ts";
import { fkitPathEntries, fkitRoot, placed } from "../server/places.ts";
import { MAIN, ORGANS } from "../server/organs.ts";

// Per-thread shell environment: REXCEL_THREAD (older name, still read) routes job notes, LOG_THREAD attributes fkit calls,
// and exists-gated fkit PATH entries append `<fkit>/bin` and `<fkit>` without shadowing system binaries.
export const threadShellEnv = ({
	conversationId,
	baseEnv = process.env,
	home = baseEnv.HOME || homedir(),
	exists = existsSync,
}: {
	conversationId?: string | number;
	baseEnv?: NodeJS.ProcessEnv;
	home?: string;
	exists?: (p: string) => boolean;
} = {}): Record<string, string> => {
	const out: Record<string, string> = {};
	const key = conversationId === undefined || conversationId === null ? "" : String(conversationId);
	if (key) {
		out.REXCEL_THREAD = key;
		out.LOG_THREAD = key;
	}
	const fkitDirs = fkitPathEntries(home, exists);
	if (fkitDirs.length) {
		const parts = (baseEnv.PATH ?? "").split(":").filter(Boolean);
		const seen = new Set(parts);
		for (const dir of fkitDirs) {
			if (!seen.has(dir)) {
				parts.push(dir);
				seen.add(dir);
			}
		}
		const nextPath = parts.join(":");
		if (nextPath !== (baseEnv.PATH ?? "")) out.PATH = nextPath;
	}
	return out;
};

export const preambleText = () =>
	(currentInstallation().preamble || "You are the user's Log.") + " Be brief. Keep independent goals alive when they add another. Apply corrections and stops only to the intended work. " +
	"Answer status questions without restarting work. Use the thread with the context and carry results back yourself. Ask only for decisions that change what you can safely do.";

// How a thread delegates: job_submit and the worker CLI (workers/cli, run as `rexcel`).
export const workersText = () => placed(
	"To delegate authorized work on Log, call job_submit with a self-contained task, your todo, base revision, nonce and configured worker model and account. " +
	"Use inline tools for quick reads, edits and checks. For long shell work, submit `rexcel run 'command' --key STAGE-VERSION` up front. " +
	"Repeat the same key in this thread to recover a submission. Change it for an intentional rerun. " +
	"Use --heavy for compute jobs. Pass $LOG_JOB_THREADS to tools with their own thread flags. " +
	"Check a small sample before scaling. Chain reusable stages with --after JOB. Keep unrelated work moving. " +
	"`rexcel run '> what to do, with the context it needs' --cwd DIR` runs Claude contained (an Apple container, in a worktree of the repo DIR is in; " +
	"you land it with `rexcel land JOB`), or on the Mac with --uncontained, which jobs that use rex, rexcel, the log server, launchd, the Keychain, " +
	"the local account or the live web build need. Options include --model haiku|sonnet|opus, --name, --todo ID. " +
	`Results return to this thread by default (--from THREAD overrides). Unowned jobs go to ${ORGANS.workers ? `the Workers thread (artifact ${ORGANS.workers})` : "the main chat"}. ` +
	"Check `tools.observe({ workers: true })` before launching (or `rexcel jobs`), `rexcel status JOB` for blockers, `rexcel log JOB` for output. " +
	"Use `rexcel stop JOB` to cancel. Read `rexcel status JOB` before controlling it: `rexcel reply JOB 'text' --attempt N` steers only that attempt; `rexcel answer JOB 'text' --attempt N` answers its ASK, and `rexcel resume JOB 'text' --attempt N` continues a completed job explicitly. " +
	"The Rex session `rexcel` holds the user's own terminals: never type into them. " +
	"The owner verifies the result before reporting success. Give independent jobs a clear outcome and shared constraints.");
/** @deprecated older name for workersText */
export const rexcelText = workersText;

const configProprioception = (home: string): string => {
	try {
		const tModel = conf("threads.model", home);
		const tAcct = conf("threads.account", home);
		const wModel = conf("workers.model", home);
		const wAcct = conf("workers.account", home);
		const nOn = conf("nightly.on", home);
		const nSpec = nOn ? `${conf("nightly.model", home)} (${conf("nightly.account", home)}) @ ${conf("nightly.time", home)}` : "off";
		const muted = conf("activity.mutedRooms", home).length;
		const strategy = conf("workers.strategy", home).trim();
		return `Config: threads=${tModel} (${tAcct}), workers=${wModel} (${wAcct}), nightly=${nSpec}, muted=${muted} rooms. ` + (strategy ? `Worker strategy: ${strategy} ` : "");
	} catch {
		return "";
	}
};

const fkitHint = (present: boolean): string =>
	present ? " Reusable typed shell functions live in `fk` (run `fk` to list, `fk why <path>` for provenance) rather than bespoke wrapper CLIs." : "";

export const harnessText = ({ agent, harnesses, dbPath, PORT, LAUNCHD, SERVER_LABEL, home, fkit }: { agent: any; harnesses: any; dbPath: string; PORT: number | string; LAUNCHD: boolean; SERVER_LABEL: string; home?: string; fkit?: boolean }) => placed(
	`Log is a TypeScript server built on Pi Durable. ` +
	`${harnesses.describe(agent.model).trimEnd()} ` +
	configProprioception(home ?? dirname(dbPath)) +
	`This conversation outlives any view. ` +
	`People see it as a chat at http://localhost:${PORT}: your text and one line naming each tool ` +
	`call, never tool output, so report what you find. For math, use \\(...\\) inline and \\[...\\] or $$...$$ display (single $ stays plain text). ` +
	`Default to quick, ephemeral \`\`\`live HTML/SVG/JS blocks right in chat (like Qcards) for interacting, exploring, calculating, or deciding — reserve persistent threaded artifacts for durable living docs/organs. Blocks render sandboxed at full bubble width with Expand to fullscreen (no external CDNs/fetches), with auto light/dark CSS tokens (--surface, --surface-2, --fg, --muted, --border, --accent, --viz-1..7, --provider-gemini/anthropic/openai/local, --font-sans, --font-mono) and window.log ({ send, open, expand, resize, theme, mobile, layout, onTheme }). Craft them like 3Blue1Brown (Grant Sanderson), not lazy slider banks: direct bidirectional drag (touch-action: none + setPointerCapture) over coupled phase spaces, vector fields, contours, and safety frontiers; keep visuals data-driven and Tufte-clean, and mobile-first: fit ~340px wide, one column below 560px, flex-wrap controls, ≤420px tall on phone. ` +
	`Secrets are in the Keychain by name (list: GET /api/secrets); use one only inline, e.g. TOKEN=$(security find-generic-password -s NAME -w) cmd, and never print it: tool output is saved. ` +
	(LAUNCHD ? `The server runs under launchd (${SERVER_LABEL}). ` : "") +
	`Restarting Rex can interrupt running jobs. Check active jobs before a restart. ` +
	(currentInstallation().development || "Develop shared features in this repository. Keep personal integrations and data in the local installation. Test the change, coordinate authorized deployments and verify the running revision before reporting success.") + " " +
	"Organ threads (Log, UI, Todos, Usage, Artifacts, Workers, Library, Memory) and the Log room are passive views, specs and memos, not serial coordinators: don't bounce routine work to them or wake them to coordinate. " +
	"Own the work in the thread that has the context: a todo you create is yours (owner = you), link its related organ view with `organ`, and launch workers directly. " +
	"PR open or CI green is not done integrating: track open PRs on their canonical Todo (`owner`, `head`, `reviewer`/`holdReason`, separate `deployGate`); source merge does not clear deploy/pre-remote gates, and never guess external PR ownership. " +
	`Started in ${process.cwd()}. ` +
	`Codemode is the suggested interface for multi-step tools, SQL, loops, MCP servers and other models: compose the steps in one script and keep intermediate results out of context until a judgment needs you. Prefer \`tools.observe()\` for live state (threads, workers, release/git SHA, congestion, orphans) over shell polling (\`curl /api/health\`, \`rexcel jobs\`, read-only \`git\`), and \`tools.sql({ db: 'log', query })\` over \`sqlite3\`. For a single call (\`tell\`, \`artifact\`, \`todo\`, \`read\`, \`edit\`, \`bash\`), call the tool directly.` +
	fkitHint(fkit ?? Boolean(fkitRoot())));

export const memoryText = (dbPath: string) => placed(
	"Long-term memory is the `memory` table in log.sqlite (tools.memory: list, read, search, write with cites). " +
	"Check relevant memory before relying on older conversation. When the user states a durable preference, goal, deadline, " +
	"interest, decision, or fact about themselves, update the smallest relevant topic once and cite their entry. Keep project guidance and corrections at their narrowest scope (thread, room, or topic). A third-party suggestion is not a standing ask. " +
	`The full verbatim history is ${dbPath} (query via \`tools.sql({ db: 'log', query })\` or \`tools.history\`; table entries, JSON in record; the user's messages are kind log.user ` +
	"with data.text/at/from; compaction markers are kind pi.compaction; shell fallback: sqlite3 -readonly). Look things up there rather than guessing. " +
	"A message starting `[memory] correct the context: ` is the user correcting what you hold in context from the Memory modal: fix the right topic with tools.memory (cite their message), " +
	"and if a pin is needed, from the source root use `node memory/pins.ts add <topic> --room <id>` for a project. Reserve global pins for guidance needed everywhere. " +
	"If, after a compaction, you notice you asked the user something already answered, redid finished work, or broke a standing ask, record it with tools.incident({ what, entries }) citing the entry ids involved.");

export const latentText = () =>
	"Latent messages: a job or event note (`[job · …]`, `[event · …]` and other watcher, timer and update notes) and a " +
	"third-person message from another thread (mail: it arrives with your next wake, or at once when sent with now) are " +
	"latent: the user's view folds them out of sight. When your turn answers " +
	"only latent messages and has nothing for the user (no gate or decision, no discovery, no failure you can't settle, no " +
	"answer they are waiting for), do what it needs without narrating and end the turn with a final text of exactly `·`: " +
	"the view folds that quiet turn, tool steps and all, with the messages that caused it. Otherwise write as usual, " +
	"and the turn shows. A message that asks for the user (a flag, a question or decision for them) always shows, and so " +
	"does anything you decide in their place. Never answer the user's own message with `·`.";

// The Workers memo thread (the Workers thread, in the Log room) orchestrates the sheet: job notes and restarts are its.
export const WORKERS_ROLE =
	"(You are the Workers thread: [job] notes of jobs no other thread set come to you (the night's, a gone thread's). " +
	"A job's own thread follows and lands it, and threads restart what they change themselves. " +
	`Outcome lines go on the todo itself, by its owner (tell the owner if it isn't you); the Todos thread is a passive view, not a relay. Tell the main chat (artifact tell {id: ${MAIN}}) ` +
	"only what is worth the user's attention. Otherwise end quietly with `·`.)";

export const OWNER_ROLE =
	"(This is the user's word on a todo you own: it came straight to you, not through the Todos thread. Your todo tool edits their one list (your items, and new ones you add for yourself): " +
	"for their answer to a gate, do what they chose (the gate's detail says what), then clear the gate or write the next one, passing base. " +
	"Answer him here if there's something for him. A message marked (via a card) is a live block's text after his click, not his typing.)";
export const TODOS_ROLE =
	"(You are the Todos thread: this came to you, not the main chat. Your todo tool edits the user's one list. Handle it here: " +
	"for the user's answer to a gate, do what they chose if you can (the gate's detail says what), or else tell the main chat exactly what they chose. " +
	"Tell the main chat only what is worth it, case by case, with artifact tell {id: 1, text}; the main chat decides what to do " +
	`with it, including whether to tell the user. Workers' [job] notes go to the Workers thread (${ORGANS.workers ?? MAIN}). ` +
	"A message marked (via a card) is a live block's text after their click, not their typing.)";

// Freeze a prompt section while a conversation is warm so deploys or config wording edits do not rewrite
// system_instruction at byte 0 and bust the KV cache. Cold gaps, lean wakes (viewHook liveSections), and compactions
// (fresh === true) refresh from compute(). Pass keep() to allow deliberate mid-epoch updates (e.g. a model switch).
export const frozenSection = ({
	name,
	shown = {},
	fresh = false,
	tag = true,
	compute,
	keep = () => true,
}: {
	name: string;
	shown?: Record<string, string | undefined>;
	fresh?: boolean;
	tag?: boolean;
	compute: () => string;
	keep?: (existing: string) => boolean;
}): string => {
	const existing = shown[name];
	if (!fresh && existing !== undefined && keep(existing)) {
		return tag && existing.startsWith(`<${name}>\n`) && existing.endsWith(`\n</${name}>`)
			? existing.slice(name.length + 3, -(name.length + 4))
			: existing;
	}
	return compute();
};
