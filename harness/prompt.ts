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
	"Answer status questions without restarting work. Carry results back yourself. Ask only for decisions that change what you can safely do.";

// How a thread delegates: job_submit and the worker CLI (workers/cli, run as `rexcel`).
export const workersText = () => placed(
	"Delegate authorized Log work with job_submit; do quick reads, edits and checks inline. " +
	"Submit long shell work up front as `rexcel run 'command' --key STAGE-VERSION` (the same key in this thread recovers it, a new key reruns); " +
	"--heavy for compute; pass $LOG_JOB_THREADS to tools' thread flags; sample small before scaling; chain stages with --after JOB. " +
	"`rexcel run '> task with its context' --cwd DIR` runs Claude contained in a worktree of DIR's repo (land with `rexcel land JOB`); " +
	"--uncontained runs it on the Mac, needed for rex, rexcel, the log server, launchd, the Keychain, the local account or the live web build. Options: --model haiku|sonnet|opus, --name, --todo ID. " +
	`Results return here (--from THREAD overrides); unowned jobs go to ${ORGANS.workers ? `the Workers thread (artifact ${ORGANS.workers})` : "the main chat"}. ` +
	"Check `tools.observe({ workers: true })` before launching; `rexcel status JOB` (blockers), `rexcel log JOB` (output), `rexcel stop JOB` (cancel). " +
	"Read status before `rexcel reply|answer|resume JOB 'text' --attempt N` (steer that attempt, answer its ASK, continue a completed job). " +
	"Never type into the user's Rex session `rexcel`. The owner verifies results before reporting success.");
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
	`Log is a TypeScript server on Pi Durable. ` +
	`${harnesses.describe(agent.model).trimEnd()} ` +
	configProprioception(home ?? dirname(dbPath)) +
	`People see it at http://localhost:${PORT} as your text and one line per tool call, not tool output: report findings. ` +
	`Math: \\(...\\) inline, \\[...\\] or $$...$$ display; single $ is plain text. ` +
	`Prefer ephemeral \`\`\`live HTML/SVG/JS blocks (like Qcards) to explore, calculate or decide; threaded artifacts are for durable docs. ` +
	`Sandboxed (no external fetches), with CSS tokens (--surface, --surface-2, --fg, --muted, --border, --accent, --viz-1..7, --provider-gemini/anthropic/openai/local, --font-sans, --font-mono) and window.log ({ send, open, expand, resize, theme, mobile, layout, onTheme }). ` +
	`Craft like Grant Sanderson (3Blue1Brown), not slider banks: direct bidirectional drag (touch-action: none + setPointerCapture) on coupled spaces, fields, contours, frontiers; data-driven, Tufte-clean, mobile-first (~340px wide, one column under 560px, flex-wrap controls, ≤420px tall on phone). ` +
	`Keychain secrets by name (GET /api/secrets): inline only, e.g. TOKEN=$(security find-generic-password -s NAME -w) cmd; never print one (tool output is saved). ` +
	(LAUNCHD ? `The server runs under launchd (${SERVER_LABEL}). ` : "") +
	`Restarting Rex can interrupt jobs; check active ones first. ` +
	(currentInstallation().development || "Develop shared features here; keep personal integrations and data in the local installation. Test, coordinate authorized deploys and verify the running revision before reporting success.") + " " +
	"Organ threads (Log, UI, Todos, Usage, Artifacts, Workers, Library, Memory) and the Log room are passive views: never bounce routine work to them or wake them to coordinate. " +
	"Own work in the thread with the context (a todo you create is yours), link its organ view with `organ`, launch workers directly. " +
	"PR open or CI green is not done: track open PRs on their canonical Todo (`owner`, `head`, `reviewer`/`holdReason`, separate `deployGate`); a merge doesn't clear deploy or pre-remote gates. Never guess external PR ownership. " +
	`Started in ${process.cwd()}. ` +
	`Use codemode for multi-step work, SQL, loops, MCP servers and other models, keeping intermediates out of context. Prefer \`tools.observe()\` for live state over shell polling (\`curl /api/health\`, \`rexcel jobs\`, \`git\`); \`tools.sql({ db: 'log', query })\` over \`sqlite3\`. For a single action (\`tell\`, \`artifact\`, \`todo\`, \`read\`, \`edit\`, \`bash\`), call the tool directly.` +
	fkitHint(fkit ?? Boolean(fkitRoot())));

export const memoryText = (dbPath: string) => placed(
	"Check long-term memory (tools.memory, the `memory` table) before relying on older conversation. " +
	"When the user states a durable preference, goal, deadline, interest, decision or personal fact, update the smallest relevant topic once, citing their entry. " +
	"Keep guidance and corrections at their narrowest scope (thread, room or topic); a third-party suggestion is not a standing ask. " +
	`Verbatim history: ${dbPath} via \`tools.sql({ db: 'log', query })\` or \`tools.history\` (table entries, JSON in record; user messages kind log.user with data.text/at/from; ` +
	"compactions kind pi.compaction; fallback sqlite3 -readonly); look it up, don't guess. " +
	"`[memory] correct the context: ` is the user correcting your context from the Memory modal: fix the topic with tools.memory citing it; " +
	"pin for a project with `node memory/pins.ts add <topic> --room <id>` from the source root (global pins only for guidance needed everywhere). " +
	"If after a compaction you re-asked, redid finished work or broke a standing ask, record tools.incident({ what, entries }).");

export const latentText = () =>
	"Latent messages (job and event notes like `[job · …]`, `[event · …]`, other watcher, timer and update notes; third-person mail from another thread, " +
	"arriving with your next wake or at once if sent with now) are folded from the user's view. " +
	"When a turn answers only latent messages and has nothing for the user (no gate, decision, discovery, unsettled failure or awaited answer), " +
	"act without narrating and end with exactly `·`; the view folds the turn with its causes. " +
	"Anything asking for the user, or decided in their place, always shows. Never answer the user's own message with `·`.";

// Section budget: the static prompt sections' sizes, so the Context modal and tests can hold the rules lean.
// Ceilings sit just above the current text, measured without the dynamic parts (model line, Config, cwd), fk present, launchd on.
export const PROMPT_BUDGET = { preamble: 300, rexcel: 1_175, harness: 2_450, memory: 1_075, latent: 600, total: 5_550 } as const;
export type PromptSections = Partial<Record<keyof typeof PROMPT_BUDGET, string>>;

export const sectionSizes = (sections: PromptSections) => {
	const sizes: Record<string, number> = {};
	let total = 0;
	for (const [k, v] of Object.entries(sections)) total += sizes[k] = String(v ?? "").length;
	const over = Object.entries({ ...sizes, total }).filter(([k, n]) => n > (PROMPT_BUDGET as Record<string, number>)[k]).map(([k]) => k);
	return { sizes, total, over };
};

// Guidance said twice: any run of `n` words that appears in more than one section.
export const repeatedGuidance = (sections: PromptSections, n = 8): string[] => {
	const seen = new Map<string, string>();
	const out = new Set<string>();
	for (const [k, v] of Object.entries(sections)) {
		const words = String(v ?? "").toLowerCase().replace(/[^\w$`'./-]+/g, " ").trim().split(/\s+/);
		for (let i = 0; i + n <= words.length; i++) {
			const run = words.slice(i, i + n).join(" ");
			const first = seen.get(run);
			if (first === undefined) seen.set(run, k);
			else if (first !== k) out.add(`${first}/${k}: ${run}`);
		}
	}
	return [...out];
};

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
