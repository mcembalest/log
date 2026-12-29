// docs/llms.txt (https://llmstxt.org/, v2.1), served at https://mcembalest.github.io/log/llms.txt: a short map of the
// public markdown for agents. Pure: strings in, strings out. scripts/build-docs.ts does the reading and writing.
// The summary is README.md's first sentence. The files are an explicit allowlist, so a new file in docs/ is never
// published here by accident. Read a file before adding it: public, current, and nothing about one installation.
// Left out on purpose:
//   - docs/ui-modernization-plan.md: an internal plan
//   - docs/account-routing.md: says nothing calls the planner yet, but usage/shadow-routing.ts does

const PAGES = "https://mcembalest.github.io/log/";
const RAW = "https://raw.githubusercontent.com/mcembalest/log/main/";

export interface LlmsEntry {
	/** Repo-relative markdown file. */
	source: string;
	title: string;
	note: string;
}

export const LLMS_SECTIONS: readonly { title: string; entries: readonly LlmsEntry[] }[] = [
	{
		title: "Overview",
		entries: [
			{ source: "README.md", title: "README", note: "What Log is, how it works, its primitives and the quickstart" },
			{ source: "docs/Log.md", title: "System design", note: "Rooms and threads, history and memory, Code Mode, work and decisions, and running your own" },
			{ source: "docs/instances.md", title: "Private instances and releases", note: "State and instance folders, the external plugin seam, isolated releases, rollback and the recovery drill" },
			{ source: "docs/CONTRIBUTING.md", title: "Contributing", note: "Where a change belongs, the checks to run, dependency updates and editing the docs" },
		],
	},
	{
		title: "MCP",
		entries: [
			{ source: "docs/scoped-mcp.md", title: "Scoped MCP", note: "The local listener, disabled by default: grants, tools, usage by thread, follow-ups, event polling and webhooks" },
			{ source: "docs/mcp-gateway.md", title: "OAuth gateway", note: "Optional loopback process that verifies OAuth access tokens and maps each client to a local grant" },
			{ source: "docs/mcp-tsnet-edge.md", title: "tsnet edge", note: "Optional, isolated Go private network transport with a deny-all allowlist" },
			{ source: "docs/mcp-synthetic-canary.md", title: "Synthetic canary", note: "Fail-closed edge proxy and a local canary harness that uses only synthetic data" },
		],
	},
	{
		title: "Operations",
		entries: [
			{ source: "docs/observe.md", title: "Observe from Code Mode", note: "Compact local snapshots of threads, workers, congestion and release state" },
			{ source: "docs/passive-feedback.md", title: "Passive feedback index", note: "Record screen feedback as an owner pointer instead of a coordinator follow-up" },
			{ source: "docs/ask-canary.md", title: "Queued asks by owner", note: "Shadow and canary trial of queued ask delivery, with its limits, recovery and rollback" },
		],
	},
];

export const LLMS_ENTRIES: readonly LlmsEntry[] = LLMS_SECTIONS.flatMap((s) => s.entries);

/** The public markdown URL: Pages serves docs/ as its root, and raw GitHub serves README.md. */
export function llmsUrl(source: string): string {
	const page = /^docs\/([\w-]+\.md)$/.exec(source);
	if (page) return PAGES + page[1];
	if (source === "README.md") return RAW + source;
	throw new Error(`docs/llms.txt: ${source} has no public markdown URL`);
}

/** README.md's first sentence, verbatim. */
export function readmeSummary(readme: string): string {
	const sentence = /^# Log\n+([A-Z][^\n]*?[.!?])(?=\s|$)/.exec(readme.replace(/\r\n/g, "\n"))?.[1];
	if (!sentence) throw new Error("docs/llms.txt: README.md must open with # Log and a sentence");
	return sentence;
}

export function renderLlms(readme: string): string {
	const sections = LLMS_SECTIONS.map(
		(s) => `## ${s.title}\n\n${s.entries.map((e) => `- [${e.title}](${llmsUrl(e.source)}): ${e.note}\n`).join("")}`,
	);
	return [`# Log\n`, `> ${readmeSummary(readme)}\n`, ...sections].join("\n");
}

// Never public, in the index or in a file it links to. example.* names are placeholders.
const PRIVATE: readonly [string, RegExp][] = [
	["a home folder path", /\/(?:Users|home)\/[\w.-]+/],
	["an email address", /[\w.+-]+@(?!example\.)[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/i],
	["a tailnet hostname", /(?<![\w.-])(?!(?:[\w-]+\.)*example\.ts\.net\b)(?:[\w-]+\.)+ts\.net\b/i],
	["a credential", /\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AIza[\w-]{30,}|xox[abprs]-[\w-]{10,})/],
];
// Also never in the index's own words, once its URLs are taken out.
const PRIVATE_WORDS: readonly [string, RegExp][] = [
	...PRIVATE,
	["a local path", /(?:^|[\s(`])[~/]\/?[\w.-]+/m],
	["a URL or host outside the file lists", /https?:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|\blocalhost\b/i],
	["an account name", /\bmcembalest\b/i],
	["an id", /\b(?:[0-9a-f]{7,40}|\d{5,}|[0-9a-f]{8}-[0-9a-f-]{27})\b/i],
	["an internal design term", /\bmesh\b/i],
];

/** Every rule docs/llms.txt keeps. `read` returns a repo file's text, or undefined when it doesn't exist. */
export function llmsProblems(content: string, read: (source: string) => string | undefined): string[] {
	const out: string[] = [];
	const bad = (why: string) => out.push(`docs/llms.txt: ${why}`);
	const readme = read("README.md");
	if (readme === undefined) return ["docs/llms.txt: README.md is missing"];
	if (renderLlms(readme) !== content) bad("two builds differ");

	const lines = content.split("\n");
	if (lines[0] !== "# Log") bad("the first line must be # Log");
	if (lines[2] !== `> ${readmeSummary(readme)}`) bad("the blockquote must be README.md's first sentence");
	// After the summary: only H2 sections of `- [title](url): note`.
	const urls: string[] = [];
	let section = false;
	for (const line of lines.slice(3)) {
		if (!line) continue;
		const link = /^- \[[^\]]+\]\(([^)\s]+)\): \S.*$/.exec(line);
		if (/^## \S/.test(line)) section = true;
		else if (link && section) urls.push(link[1]);
		else bad(`not an H2 or a file list entry: ${line}`);
	}
	const allowed = new Set(LLMS_ENTRIES.map((e) => llmsUrl(e.source)));
	for (const url of urls) if (!allowed.has(url)) bad(`${url} is not on the allowlist`);
	for (const url of allowed) {
		const n = urls.filter((u) => u === url).length;
		if (n !== 1) bad(`${url} should be linked once, found ${n}`);
	}
	if (content.includes("·")) bad("a middot");
	const words = content.replace(/\]\([^)\s]+\)/g, "]");
	for (const [what, re] of PRIVATE_WORDS) {
		const hit = re.exec(words);
		if (hit) bad(`${what}: ${hit[0].trim()}`);
	}

	for (const { source } of LLMS_ENTRIES) {
		const text = read(source);
		if (!text?.trim()) {
			bad(`${source} is missing or empty`);
			continue;
		}
		// Jekyll turns a file with front matter into HTML, and its .md URL is gone.
		if (/^---\r?\n/.test(text)) bad(`${source} has front matter, so Pages would not serve it as markdown`);
		for (const [what, re] of PRIVATE) {
			const hit = re.exec(text);
			if (hit) bad(`${source} has ${what}: ${hit[0]}`);
		}
	}
	return out;
}
