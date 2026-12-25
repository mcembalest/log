#!/usr/bin/env bun
// Generates `docs/index.html` directly from live code, config schema, and module docstrings.
// Every reference section is derived directly from live code so the docs never drift:
//   - Settings Reference: `server/config.ts` (GROUPS, SCHEMA, PLUGIN_OPTIONS)
//   - Models & Workers:   `harness/models.ts` (MODELS) and `harness/drivers.ts` (WORKER_MODELS)
//   - Module Reference:   leading docstrings (`// ...`) and exported symbols across the core directories
//   - Thread diagram:     `web/src/components/teach/thread-map.svg`
//
// Usage:
//   bun scripts/build-docs.ts           generate docs/index.html
//   bun scripts/build-docs.ts --check   exit 1 if docs/index.html is out of date
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { GROUPS, PLUGIN_OPTIONS, SCHEMA } from "../server/config.ts";
import { WORKER_MODELS } from "../harness/drivers.ts";
import { MODELS } from "../harness/models.ts";
const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "docs", "index.html");

const SUBSYSTEMS: { id: string; title: string; dir: string; blurb: string }[] = [
	{
		id: "server",
		title: "Server & Config",
		dir: "server",
		blurb: "Declarative config generations, global activity control, listeners, plugins, and HTTP routes.",
	},
	{
		id: "harness",
		title: "Harness & Models",
		dir: "harness",
		blurb: "Provider adapters, failover, prefix-stable context views, and driver discovery.",
	},
	{
		id: "workers",
		title: "Workers & Containment",
		dir: "workers",
		blurb: "One program per job: structured runners, Apple containers, egress proxy, and safegit worktrees.",
	},
	{
		id: "artifacts",
		title: "Artifacts & Rooms",
		dir: "artifacts",
		blurb: "File-backed rooms, versioned artifacts, thread mail, and composable view layouts.",
	},
	{
		id: "memory",
		title: "Memory & Standing",
		dir: "memory",
		blurb: "Versioned cited topics, verbatim SQLite history, standing rules, and compact keys.",
	},
	{
		id: "todos",
		title: "Todos & Gates",
		dir: "todos",
		blurb: "Shared owned todo list with explicit approval gates and cost caps.",
	},
	{
		id: "usage",
		title: "Usage & Telemetry",
		dir: "usage",
		blurb: "Per-turn spans, token accounting, plan quotas, and cost history.",
	},
];

const EXCLUDE_FILES = new Set([
	"server/google.ts",
	"server/tweets.ts",
	"server/scan.ts",
	"server/voice.ts",
	"server/sharing.ts",
	"server/backup.ts",
	"workers/gws-guard",
]);

const esc = (s: string): string =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Render from the checked-in sources without loading any instance-specific names.
const sanitizeDoc = (raw: string): string => {
	return raw
		.replace(/~\/(Ref|Artifacts|Workers)\//g, "$$LOG_HOME/$1/")
		.replace(/~\/\.log\//g, "$$LOG_HOME/")
		.replace(/\.log\//g, "state/")
		.replace(/`[0-9a-f]{7,40}`/g, "`<sha>`")
		.replace(/\b\d{5,6}\b/g, (m) => Number(m).toLocaleString("en-US"))
		.replace(/\b20\d\d-\d\d(?:-\d\d)?\b/g, "YYYY-MM")
		.replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}\b/g, "date")
		.replace(/\b\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, "date")
		.replace(/\bMax\b/g, "the user");
};

interface ModuleDoc {
	path: string;
	lines: number;
	doc: string;
	exports: string[];
}

const extractModule = (absPath: string): ModuleDoc | undefined => {
	const rel = relative(ROOT, absPath);
	if (EXCLUDE_FILES.has(rel) || rel.endsWith(".test.ts") || rel.endsWith(".test.mjs")) return undefined;
	const src = readFileSync(absPath, "utf8");
	const lines = src.split("\n");
	const docLines: string[] = [];
	let i = 0;
	if (lines[0]?.startsWith("#!")) i = 1;
	while (i < lines.length && (lines[i].startsWith("//") || lines[i].trim() === "")) {
		if (lines[i].startsWith("//")) docLines.push(lines[i].replace(/^\/\/\s?/, ""));
		else if (docLines.length) break;
		i++;
	}
	const doc = sanitizeDoc(docLines.join("\n").trim());
	if (!doc) return undefined;
	const exports = [
		...src.matchAll(/^export\s+(?:async\s+)?(?:const|function|class|type|interface)\s+([A-Za-z0-9_]+)/gm),
	].map((m) => m[1]);
	return { path: rel, lines: lines.length, doc, exports: [...new Set(exports)] };
};

const collectModules = (dir: string): ModuleDoc[] => {
	const full = join(ROOT, dir);
	if (!existsSync(full)) return [];
	return readdirSync(full)
		.filter((f) => /\.(ts|mjs)$/.test(f) && !f.endsWith(".test.ts"))
		.sort()
		.map((f) => extractModule(join(full, f)))
		.filter((x): x is ModuleDoc => Boolean(x));
};

const repo = "https://github.com/mcembalest/log";
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const svg = (file: string) => "data:image/svg+xml;base64," + readFileSync(join(ROOT, file)).toString("base64");
const logo = svg("web/public/log.svg");
const inline = (text: string) => esc(text).replace(/`([^`]+)`/g, "<code>$1</code>");
const block = (label: string, code: string) =>
	`<div class="snippet"><div>${label}<button type="button" data-copy>Copy</button></div><pre><code>${esc(code.trim())}</code></pre></div>`;
const heading = (id: string, label: string) => `<h2 id="${id}"><a href="#${id}">${esc(label)}</a></h2>`;
const source = (path: string) => `<a class="source" href="${repo}/blob/main/${esc(path)}">View source ↗</a>`;
const buildHtml = (): string => {
	const groups = Object.keys(GROUPS) as (keyof typeof GROUPS)[];
	const entries = Object.entries(SCHEMA);
	const systems = SUBSYSTEMS.map((s) => ({ ...s, modules: collectModules(s.dir) }));
	const quickstart = read("README.md").match(/## Quickstart[^]*?`{3}sh\n([^]*?)`{3}/)?.[1];
	if (!quickstart) throw new Error("Missing README quickstart commands");
	const pages: { group: string; id: string; title: string; body: string; file: string }[] = [];
	function page(group: string, id: string, title: string, body: string, file = "scripts/build-docs.ts") {
		pages.push({ group, id, title, body, file });
	}
	const threadModelRows = Object.entries(MODELS)
		.map(
			([alias, m]) =>
				`<tr><td><code>${esc(alias)}</code></td><td><code>${esc(m.provider)}</code></td><td><code>${esc(m.modelId)}</code></td></tr>`,
		)
		.join("\n");

	const workerModelRows = WORKER_MODELS.map(
		(w) =>
			`<tr><td><code>${esc(w.id)}</code></td><td>${esc(w.name)}</td><td><code>${esc(w.provider === "gemini" ? "pi (Gemini API key)" : "Claude Code")}</code></td><td>Work &amp; Personal</td></tr>`,
	).join("\n");

	const pluginRows = Object.entries(PLUGIN_OPTIONS)
		.map(([id, label]) => `<tr><td><code>${esc(id)}</code></td><td>${esc(label)}</td></tr>`)
		.join("\n");

	const start = "Getting started",
		guides = "Guides",
		config = "Configuration",
		modules = "Modules";
	page(
		start,
		"introduction",
		"Introduction",
		`
 <p class="lead">Log gives every folder and file its own conversation with an AI agent. Work on several projects at once and pick up each thread where you left off.</p>
 ${read("scripts/docs/example.html")}
 ${heading("workspace", "How it works")}
 <p>Start in <strong>Main</strong>, the root of your workspace. Create a <strong>room</strong> for a project and keep its files, called <strong>artifacts</strong>, together there. Each conversation keeps its own history.</p>
 <p>For example, ask the Research room to compare sources while you edit a draft. A <strong>worker</strong> can run the comparison in the background and report back to Research.</p>
 ${heading("explore", "Explore the docs")}
 <div class="links">
 <a href="#quickstart">Quickstart <span>Run Log locally</span></a>
 <a href="#architecture">Architecture <span>Follow a message across rooms</span></a>
 <a href="#config-reference">Configuration <span>Browse ${entries.length} settings</span></a>
 <a href="#module-reference">Module reference <span>Explore ${systems.reduce((n, s) => n + s.modules.length, 0)} source files</span></a>
 </div>`,
		"README.md",
	);
	page(
		start,
		"quickstart",
		"Quickstart",
		`
 <p class="lead">Build the web app and start a local Log server.</p>
 ${heading("install", "Install and run")}
 <p>Install <a href="https://bun.sh/">Bun</a> and Git, then run these commands in a terminal.</p>
 ${block("Terminal", quickstart)}
 ${heading("open", "Open your workspace")}
 <p>Leave the server running and open <a href="http://localhost:4747">localhost:4747</a>. Start in Main. Check the <a href="#cfg-threads">thread model</a> and configure access to its provider before sending a message.</p>
 <p>Try asking Main to outline a project. Open a room for one part of the project and continue there. Return to Main to see your original conversation.</p>
 ${heading("runtime", "Runtime requirements")}
 <p>Log stores history in SQLite under <code>LOG_HOME</code>. Set <code>LOG_TZ</code> to override the machine’s time zone. Background workers require Rex and Apple containers for the default setup. You can use threads without workers.</p>`,
		"README.md",
	);
	page(
		guides,
		"architecture",
		"Architecture",
		`
 <p class="lead">A room tree organizes work. Threads exchange messages across branches and delegate jobs to temporary workers.</p>
 ${heading("thread-map", "Rooms and conversations")}
 <figure><img alt="Conversations run horizontally from rooms and artifacts. Messages cross branches and workers return to the thread that started them." src="${svg("web/src/components/teach/thread-map.svg")}"></figure>
 <p>Each room or artifact below Main has one parent room. You can edit a file outside Log and its file-backed artifact will record a new version.</p>
 ${heading("history", "History and context")}
 <p>One Bun server records messages, tool calls and events in SQLite. The model sees a selected view of that history. Older tool outputs can become pointers the thread can retrieve later.</p>
 <p>See the <a href="${repo}/blob/main/docs/Log.md">system design</a> for the message bus, memory and job lifecycle.</p>`,
		"docs/Log.md",
	);
	page(
		guides,
		"codemode",
		"Code Mode",
		`
 <p class="lead">A thread can run a JavaScript program inside QuickJS to query data and call other models.</p>
 ${heading("classify", "Triage open items")}
 <p>Use DuckDB to select rows, then classify them in parallel. Send only ambiguous results to <code>llm_query</code> for a second opinion. This example assumes an <code>items</code> table and a classifier named <code>sys1</code>.</p>
 ${block(
		"JavaScript",
		`const rows = await tools.sql({
  query: "SELECT id, subject, body FROM items WHERE status = 'open'"
});
const judged = await Promise.all(rows.map(r =>
  models.classify(sys1, {
    state: r,
    questions: {
      urgent: { type: "bool", instructions: "Needs human action today?" }
    }
  })
));
const uncertain = rows.filter((_, i) => {
  const p = judged[i].answers.urgent.probability;
  return p > 0.2 && p < 0.8;
});
return {
  total: rows.length,
  escalated: await Promise.all(uncertain.map(r =>
    tools.llm_query({ prompt: r.body })
  ))
};`,
 )}
 <p>Only the returned summary enters the thread’s context. Adjust <a href="#cfg-codemode">budgets and parallelism</a> for these calls.</p>`,
	);
	page(
		guides,
		"activity",
		"Activity and plugins",
		`
 <p class="lead">Control when Log runs scheduled tasks and which integrations it loads.</p>
 ${heading("mute", "Pause scheduled work")}
 <p>Use <a href="#activity.mutedRooms"><code>activity.mutedRooms</code></a> to pause a room and all its descendants. Use <a href="#activity.mutedThreads"><code>activity.mutedThreads</code></a> for individual threads. Manual messages and explicit wakes still work.</p>
 ${heading("plugins", "Available plugins")}
 <p>Enable optional modules with <a href="#system.plugins"><code>system.plugins</code></a>.</p>
 <table data-group="plugin"><thead><tr><th>Plugin ID</th><th>Surface</th></tr></thead><tbody>${pluginRows}</tbody></table>`,
		"server/config.ts",
	);
	page(
		guides,
		"models",
		"Models and workers",
		`
 <p class="lead">Choose a model for ongoing conversations and a runner for each background job.</p>
 ${heading("thread-models", "Thread models")}
 <p>Set the <a href="#threads.model">default model</a> by alias and choose <a href="#cfg-backup">fallback behavior</a> for outages.</p>
 <table data-group="thread"><thead><tr><th>Alias</th><th>Provider</th><th>Model ID</th></tr></thead><tbody>${threadModelRows}</tbody></table>
 ${heading("worker-models", "Worker and nightly models")}
 <p>Each worker runs one program. See <a href="#cfg-workers">worker settings</a> for execution options and <a href="${repo}/blob/main/harness/drivers.ts">drivers</a> for implementation details.</p>
 <table data-group="worker"><thead><tr><th>ID</th><th>Name</th><th>Harness</th><th>Accounts</th></tr></thead><tbody>${workerModelRows}</tbody></table>`,
		"harness/models.ts",
	);
	page(
		config,
		"config-reference",
		"Configuration reference",
		`
 <p class="lead">Log reads settings from <code>config.json</code>. Each successful apply creates a version you can roll back to.</p>
 ${heading("manage", "Manage versions")}
 <p>Export your overrides to a file. Edit the file, then validate and apply it.</p>
 ${block("Terminal", "bun server/config.ts export > my.json\nbun server/config.ts apply my.json")}
 <p>To restore a previous version, use its generation number. This example restores generation 5.</p>
 ${block("Terminal", "bun server/config.ts rollback 5")}
 ${heading("settings", "Settings by group")}
 <div class="links">${groups.map((g) => `<a href="#cfg-${g}">${esc(GROUPS[g].label)}<span>${esc(sanitizeDoc(GROUPS[g].help))}</span></a>`).join("")}</div>`,
		"server/config.ts",
	);
	for (const g of groups) {
		page(
			config,
			"cfg-" + g,
			GROUPS[g].label,
			`<p class="lead">${esc(sanitizeDoc(GROUPS[g].help))}</p>` +
				entries
					.filter(([, f]) => f.group === g)
					.map(
						([key, f]) => `<article>
   ${heading(key, key)}
   <p>${inline(sanitizeDoc(f.help))}</p>
   <div class="meta">Type <code>${esc(f.type)}</code> Default <code>${esc(JSON.stringify(f.default))}</code>${"applies" in f && f.applies === "restart" ? " · Restart required" : ""}</div>
   ${
			"options" in f
				? `<div class="meta">Options ${Object.keys(f.options)
						.map((o) => `<code>${esc(o)}</code>`)
						.join(" ")}</div>`
				: ""
		}
   </article>`,
					)
					.join("\n"),
			"server/config.ts",
		);
	}
	page(
		modules,
		"module-reference",
		"Module reference",
		`<p class="lead">Browse source files by subsystem. Search by filename or exported symbol to jump to its definition.</p>
 <div class="links">${systems.map((s) => `<a href="#mod-${s.id}">${esc(s.title)}<span>${esc(s.blurb)}</span></a>`).join("")}</div>`,
	);
	for (const s of systems) {
		page(
			modules,
			"mod-" + s.id,
			s.title,
			`<p class="lead">${esc(s.blurb)}</p>` +
				s.modules
					.map(
						(m) => `<article>
  ${heading(m.path, m.path)}
  <p>${inline(m.doc).replace(/\n\n+/g, "</p><p>")}</p>
  ${m.exports.length ? `<details><summary>Exports (${m.exports.length})</summary>${m.exports.map((e) => `<code>${esc(e)}</code>`).join(" ")}</details>` : ""}
  ${source(m.path)}</article>`,
					)
					.join("\n"),
			s.dir,
		);
	}
	const nav = pages
		.map(
			(p, i) =>
				`${pages[i - 1]?.group !== p.group ? `<strong>${p.group}</strong>` : ""}<a href="#${p.id}">${esc(p.title)}</a>`,
		)
		.join("\n");
	const bodies = pages
		.map(
			(p, i) => `<section id="${p.id}" data-file="${p.file}">
 <div class="eyebrow">${p.group}</div><h1 tabindex="-1">${esc(p.title)}</h1>
 ${p.body}
 <footer>${i ? `<a href="#${pages[i - 1].id}">← ${esc(pages[i - 1].title)}</a>` : ""}
 ${pages[i + 1] ? `<a class="next" href="#${pages[i + 1].id}">${esc(pages[i + 1].title)} →</a>` : ""}</footer></section>`,
		)
		.join("\n");
	return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Log — Documentation</title><link rel="icon" href="${logo}">
<style>${read("scripts/docs/style.css")}</style></head>
<body>
<header><div class="wrap">
<button id="menu" aria-label="Toggle navigation" aria-expanded="false">☰</button>
<a class="brand" href="#introduction"><img src="${logo}" width="34" height="34" alt="">Log <span>Docs</span></a>
<button id="search"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="6"/><path d="M13 13l5 5"/></svg>Search docs<kbd>⌘ K</kbd></button>
<a href="${repo}">GitHub ↗</a>
<button id="theme" aria-label="Switch color theme">◐</button>
</div></header>
<div class="wrap layout"><nav aria-label="Docs">${nav}</nav><main>${bodies}</main><aside></aside></div>
<dialog aria-label="Search documentation"><input autofocus type="search" aria-label="Search docs" placeholder="Search guides, settings, models, exports…"><div id="results"></div></dialog>
<script>${read("scripts/docs/client.js")}</script></body></html>
`;
};

const html = buildHtml().replace(/[ \t]+$/gm, "");
// Keep deep links valid as the schema, modules and guide content change.
const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
const targets = new Set(ids);
if (targets.size !== ids.length) throw new Error("Duplicate docs anchor");
for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) {
	if (!targets.has(id)) throw new Error("Missing docs anchor: " + id);
}
if (process.argv.includes("--check")) {
	const cur = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
	if (cur !== html) {
		console.error("docs/index.html is out of date — run: bun scripts/build-docs.ts");
		process.exit(1);
	}
	console.log("docs/index.html is up to date");
} else {
	writeFileSync(OUT, html);
	console.log(`wrote ${relative(ROOT, OUT)} (${(html.length / 1024).toFixed(1)} KB)`);
}
