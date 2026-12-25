#!/usr/bin/env bun
// Generates `docs/index.html` directly from live code, config schema, and module docstrings.
// Guide prose comes from README.md, docs/Log.md and source comments. Keep excerpts verbatim.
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

const SUBSYSTEMS: { id: string; title: string; dir: string }[] = [
	{
		id: "server",
		title: "Server & Config",
		dir: "server",
	},
	{
		id: "harness",
		title: "Harness & Models",
		dir: "harness",
	},
	{
		id: "workers",
		title: "Workers & Containment",
		dir: "workers",
	},
	{
		id: "artifacts",
		title: "Artifacts & Rooms",
		dir: "artifacts",
	},
	{
		id: "memory",
		title: "Memory & Standing",
		dir: "memory",
	},
	{
		id: "todos",
		title: "Todos & Gates",
		dir: "todos",
	},
	{
		id: "usage",
		title: "Usage & Telemetry",
		dir: "usage",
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
	const readme = read("README.md");
	const design = read("docs/Log.md");
	// Keep prose in the original documents. Missing excerpts should fail the build,
	// never silently fall back to a separately written description.
	function required(value: string | undefined, name: string) {
		if (!value?.trim()) throw new Error("Missing docs source: " + name);
		return value.trim();
	}
	function section(md: string, name: string) {
		const match = md.split(/^## /m).find((part) => part.startsWith(name + "\n"));
		return required(match?.slice(name.length), name);
	}
	const prose = (text: string) => inline(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
	const paragraphs = (text: string) =>
		text
			.split(/\n\n+/)
			.map((p) => `<p>${prose(p)}</p>`)
			.join("\n");
	const lead = (text: string) => `<p class="lead">${prose(text)}</p>`;
	const comment = (path: string) => required(extractModule(join(ROOT, path))?.doc, path).replace(/\n(?!\n)/g, " ");
	const [intro, ...overview] = readme
		.split(/^## /m)[0]
		.replace(/^# Log\s+/, "")
		.trim()
		.split(/\n\n+/);
	const diagram = overview.pop();
	const alt = required(
		diagram?.match(/^!\[(.+)\]\(web\/src\/components\/teach\/thread-map\.svg\)$/)?.[1],
		"README thread map",
	);
	const map = `<figure><img alt="${esc(alt)}" src="${svg("web/src/components/teach/thread-map.svg")}"></figure>`;
	const how = section(readme, "How it works").split("\n\n[")[0];
	const quick = section(readme, "Quickstart");
	const setup = required(quick.match(/`{3}sh\n([^]*?)`{3}/)?.[1], "README quickstart");
	const linked = (line: string) => esc(line).replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
	const runtime = section(design, "Running your own")
		.split("\n")
		.map((line) => `<li>${prose(line.replace(/^- /, ""))}</li>`)
		.join("");
	const together = section(design, "How threads work together").replace(/^!\[.*\]\(.*\)\s*/, "");
	const codeIntro = required(
		how.split("\n\n").find((p) => p.includes("Code Mode")),
		"README Code Mode",
	);
	const exampleFile = "harness/llm-query.test.ts";
	const example = required(
		[...read(exampleFile).matchAll(/const script = `([^`]+)`;/g)].find(
			(m) => m[1].includes("models.classify(") && m[1].includes("models.complete("),
		)?.[1],
		"Code Mode test",
	).replace(/^\t\t/gm, "");
	const count = systems.reduce((sum, s) => sum + s.modules.length, 0);
	page(
		start,
		"introduction",
		"Introduction",
		`
 ${lead(required(intro, "README introduction"))}
 ${paragraphs(required(overview.join("\n\n"), "README overview"))}
 ${map}
 ${heading("workspace", "How it works")}
 ${paragraphs(how)}
 ${heading("explore", "Explore the docs")}
 <div class="links">
 <a href="#quickstart">Quickstart</a><a href="#architecture">Architecture</a>
 <a href="#config-reference">Configuration <span>${entries.length} settings</span></a>
 <a href="#module-reference">Module reference <span>${count} modules</span></a>
 </div>`,
		"README.md",
	);
	page(
		start,
		"quickstart",
		"Quickstart",
		`
 <p class="lead">${linked(quick.split("\n")[0])}</p>
 ${heading("install", "Install and run")}
 ${block("Terminal", setup)}
 ${heading("open", "Open Log")}
 <p>${linked(quick.split("\n").at(-1)!)}</p>
 ${heading("runtime", "Running your own")}
 <ul>${runtime}</ul>${source("docs/Log.md")}`,
		"README.md",
	);
	page(
		guides,
		"architecture",
		"Architecture",
		`
 ${lead(required(design.split("\n\n")[1], "Log overview"))}
 ${map}
 ${heading("thread-map", "How threads work together")}
 ${paragraphs(together)}
 ${heading("rooms", "Rooms and threads")}
 ${paragraphs(section(design, "Rooms and threads"))}
 ${heading("history", "History and context")}
 ${paragraphs(section(design, "History and context"))}`,
		"docs/Log.md",
	);
	page(
		guides,
		"codemode",
		"Code Mode",
		`
 ${lead(codeIntro)}
 ${heading("classify", "models.classify & models.complete")}
 ${block("JavaScript · llm-query.test.ts", example)}
 ${source(exampleFile)}
 <p><a href="#cfg-codemode">${esc(GROUPS.codemode.label)}</a></p>`,
		"README.md",
	);
	page(
		guides,
		"activity",
		"Activity and plugins",
		`
 ${lead(GROUPS.activity.help)}
 ${heading("mute", "Global activity")}
 ${paragraphs(comment("server/activity.ts"))}
 <p><a href="#activity.mutedRooms">activity.mutedRooms</a> · <a href="#activity.mutedThreads">activity.mutedThreads</a></p>
 ${heading("plugins", "Plugins")}
 <p><a href="#system.plugins"><code>system.plugins</code></a> · ${esc(SCHEMA["system.plugins"].help)}</p>
 <table data-group="plugin"><thead><tr><th>Plugin ID</th><th>Surface</th></tr></thead><tbody>${pluginRows}</tbody></table>`,
		"server/activity.ts",
	);
	page(
		guides,
		"models",
		"Models and workers",
		`
 ${lead(
		required(
			how.split("\n\n").find((p) => p.includes("Workers")),
			"README workers",
		),
 )}
 ${heading("thread-models", "Thread models")}
 <p><a href="#threads.model">${esc(GROUPS.threads.help)}</a> · <a href="#cfg-backup">${esc(GROUPS.backup.label)}</a></p>
 <table data-group="thread"><thead><tr><th>Alias</th><th>Provider</th><th>Model ID</th></tr></thead><tbody>${threadModelRows}</tbody></table>
 ${heading("worker-models", "Worker and nightly models")}
 <p><a href="#cfg-workers">${esc(GROUPS.workers.label)}</a> · <a href="#cfg-nightly">${esc(GROUPS.nightly.label)}</a></p>
 <table data-group="worker"><thead><tr><th>ID</th><th>Name</th><th>Harness</th><th>Accounts</th></tr></thead><tbody>${workerModelRows}</tbody></table>
 ${source("harness/drivers.ts")}`,
		"harness/models.ts",
	);
	const configDoc = comment("server/config.ts").split("\n")[0];
	const split = configDoc.indexOf(". ") + 1;
	if (!split) throw new Error("Missing config introduction");
	page(
		config,
		"config-reference",
		"Configuration reference",
		`
 ${lead(configDoc.slice(0, split))}
 ${heading("manage", "Manage versions")}
 ${paragraphs(configDoc.slice(split).trim())}
 ${block("Terminal", "bun server/config.ts export > my.json\nbun server/config.ts apply my.json")}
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
		`<p class="lead">${count} modules · ${systems.length} subsystems</p>
 <div class="links">${systems.map((s) => `<a href="#mod-${s.id}">${esc(s.title)}<span>${s.modules.length} modules · <code>${esc(s.dir)}/</code></span></a>`).join("")}</div>`,
	);
	for (const s of systems) {
		page(
			modules,
			"mod-" + s.id,
			s.title,
			`<p class="lead">${s.modules.length} modules · <code>${esc(s.dir)}/</code></p>` +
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
