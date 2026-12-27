#!/usr/bin/env bun
// Generates `docs/index.html` directly from live code, config schema, and module docstrings.
// Guide prose is limited to verbatim excerpts in README.md and docs/Log.md.
// Keep the private history outside the repo. Headings, navigation and reference data are separate.
// Every reference section is derived directly from live code so the docs never drift:
//   - Settings Reference: `server/config.ts` (GROUPS, SCHEMA, PLUGIN_OPTIONS)
//   - Models & Workers:   `harness/model-catalog.ts` (MODELS, WORKER_MODELS)
//   - Module Reference:   leading docstrings (`// ...`) and exported symbols across the core directories
//   - Thread diagram:     `web/src/components/teach/thread-map.svg`
//   - System map & views: `scripts/docs/architecture-graph.ts` (one code-derived graph)
//   - Code Mode wiring:   `scripts/docs/codemode-wiring.ts` and the synthetic public screenshot
//   - Phase A pilots:     `scripts/docs/pilot.ts` (How Log works' Whole graph through teach/scene.ts, and one
//                         synthetic Code Mode script through the real web/src/lib/js-dataflow.ts)
//
// Usage:
//   bun run docs:dev                    watch sources and reload the local preview
//   bun scripts/build-docs.ts           generate docs/index.html
//   bun scripts/build-docs.ts --check   exit 1 if docs/index.html is out of date, the build isn't deterministic, or a
//                                       pilot figure's invariants fail (scripts/docs/pilot.ts verifyPilots)
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
const ROOT = resolve(import.meta.dirname, "..");
// No private data: the docs come from a clean checkout alone. Before any module loads, every home the code knows
// (HOME, LOG_HOME, REXCEL_HOME, LOG_INSTANCE) points at a folder that doesn't exist, so a read of log.sqlite, an
// instance profile or anything under ~ fails the build instead of leaking into it; --check also proves the folder
// was never made.
const NO_HOME = join(ROOT, "docs", ".no-private-home");
for (const k of ["HOME", "LOG_HOME", "REXCEL_HOME", "LOG_INSTANCE"]) process.env[k] = NO_HOME;
const { GROUPS, PLUGIN_OPTIONS, SCHEMA } = await import("../server/config.ts");
const { MODELS, WORKER_MODELS } = await import("../harness/model-catalog.ts");
const { renderSystemMapTable, verifyArchitectureGraph, viewpointFigure } = await import("./docs/architecture-graph.ts");
const { codemodeInlineMap, codemodeMapSvg, wiringFigure } = await import("./docs/codemode-wiring.ts");
const { codemodeFigure, verifyPilots, wholeFigure } = await import("./docs/pilot.ts");
const OUT = join(ROOT, "docs", "index.html");
const CODEMODE_SVG_OUT = join(ROOT, "docs", "codemode-map.svg");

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
	doc: string;
	exports: string[];
}

const extractModule = (absPath: string): ModuleDoc | undefined => {
	const rel = relative(ROOT, absPath);
	if (EXCLUDE_FILES.has(rel) || rel.endsWith(".test.ts") || rel.endsWith(".test.mjs")) return undefined;
	const src = readFileSync(absPath, "utf8");
	// Read just the leading comment block before scanning for exports.
	const docLines: string[] = [];
	for (const match of src.matchAll(/^.*$/gm)) {
		const line = match[0];
		if (match.index === 0 && line.startsWith("#!")) continue;
		if (line.startsWith("//")) docLines.push(line.replace(/^\/\/\s?/, ""));
		else if (docLines.length || line.trim()) break;
	}
	const doc = sanitizeDoc(docLines.join("\n").trim());
	if (!doc) return undefined;
	const exports = [
		...src.matchAll(/^export\s+(?:async\s+)?(?:const|function|class|type|interface)\s+([A-Za-z0-9_]+)/gm),
	].map((m) => m[1]);
	return { path: rel, doc, exports: [...new Set(exports)] };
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
const rowId = (group: string, name: string) => group + "-" + name.replace(/[^a-z0-9-]/gi, "-");
const buildHtml = (): string => {
	const groups = Object.keys(GROUPS) as (keyof typeof GROUPS)[];
	const entries = Object.entries(SCHEMA);
	const systems = SUBSYSTEMS.map((s) => ({ ...s, modules: collectModules(s.dir) }));
	verifyArchitectureGraph(ROOT);
	const knownAnchors = new Set<string>([
		"introduction",
		"system-map",
		"quickstart",
		"architecture",
		"codemode",
		"activity",
		"models",
		"config-reference",
		"module-reference",
		...systems.map((s) => "mod-" + s.id),
		...systems.flatMap((s) => s.modules.map((m) => m.path)),
	]);
	const pages: { group: string; id: string; title: string; body: string; file: string }[] = [];
	function page(group: string, id: string, title: string, body: string, file = "scripts/build-docs.ts") {
		pages.push({ group, id, title, body, file });
	}
	const threadModelRows = Object.entries(MODELS)
		.map(
			([alias, m]) =>
				`<tr id="${rowId("thread", alias)}"><td><code>${esc(alias)}</code></td><td><code>${esc(m.provider)}</code></td><td><code>${esc(m.modelId)}</code></td></tr>`,
		)
		.join("\n");

	const workerModelRows = WORKER_MODELS.map(
		(w) =>
			`<tr id="${rowId("worker", w.id)}"><td><code>${esc(w.id)}</code></td><td>${esc(w.name)}</td><td><code>${esc(w.provider === "gemini" ? "pi (Gemini API key)" : "Claude Code")}</code></td><td>Work &amp; Personal</td></tr>`,
	).join("\n");

	const pluginRows = Object.entries(PLUGIN_OPTIONS)
		.map(([id, label]) => `<tr id="${rowId("plugin", id)}"><td><code>${esc(id)}</code></td><td>${esc(label)}</td></tr>`)
		.join("\n");

	const start = "Getting started",
		guides = "Guides",
		config = "Configuration",
		modules = "Modules";
	const readme = read("README.md").replace(/\r\n/g, "\n");
	const design = read("docs/Log.md").replace(/\r\n/g, "\n");
	// Keep prose in the original documents. Missing excerpts should fail the build,
	// never silently fall back to a separately written description.
	function required(value: string | undefined, name: string) {
		if (!value?.trim()) throw new Error("Missing docs source: " + name);
		return value.trim();
	}
	function section(md: string, name: string) {
		const matches = md.split(/^## /m).filter((part) => part.startsWith(name + "\n"));
		const source = md === design ? "docs/Log.md" : "README.md";
		if (matches.length > 1) throw new Error("Duplicate heading in " + source + " — ## " + name);
		return required(matches[0]?.slice(name.length), source + " — ## " + name);
	}
	// Only explicitly quoted lines can become narrative text. Never import the
	// rest of a Markdown section as a fallback when a passage is missing.
	function excerpts(md: string, name: string) {
		const lines = section(md, name)
			.split("\n")
			.filter((line) => line.startsWith("> "))
			.map((line) => line.slice(2));
		if (!lines.length) throw new Error("Expected a > quote in " + (md === design ? "docs/Log.md" : "README.md") + " under ## " + name);
		return lines;
	}
	const quote = (text: string, lead = false) => {
		const raw = required(text, "author excerpt");
		const abridged = raw.startsWith("…") || raw.endsWith("…");
		const attrs = [
			lead ? 'class="lead"' : "",
			abridged ? 'data-abridged="true" aria-label="Abridged author excerpt"' : "",
		]
			.filter(Boolean)
			.join(" ");
		return `<blockquote${attrs ? " " + attrs : ""}>${esc(raw)}</blockquote>`;
	};
	const passage = (name: string) =>
		excerpts(design, name)
			.map((text) => quote(text))
			.join("\n");
	const [intro, opening, diagram] = readme
		.split(/^## /m)[0]
		.replace(/^# Log\s+/, "")
		.trim()
		.split(/\n\n+/);
	const alt = required(
		diagram?.match(/^!\[(.+)\]\(web\/src\/components\/teach\/thread-map\.svg\)$/)?.[1],
		"README thread map",
	);
	const map = `<figure><img alt="${esc(alt)}" src="${svg("web/src/components/teach/thread-map.svg")}"></figure>`;
	const threads = required(opening?.match(/^> (.+)$/)?.[1], "README opening quote");
	const [rooms, codeIntro] = excerpts(readme, "How it works");
	required(codeIntro, "README.md — second quote under ## How it works");
	const [threadIntro, workerIntro] = excerpts(design, "Models and workers");
	required(workerIntro, "docs/Log.md — second quote under ## Models and workers");
	const quick = section(readme, "Quickstart");
	const setup = required(quick.match(/`{3}sh\n([^]*?)`{3}/)?.[1], "README quickstart");
	const linked = (line: string) => esc(line).replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
	const runtime = section(design, "Running your own")
		.split("\n")
		.slice(2)
		.filter((row) => row.startsWith("|"))
		.map((row) => {
			const [, name, value] = row.split("|");
			const links = inline(value.trim()).replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, path) => {
				const url = new URL(path, repo + "/blob/main/docs/");
				if (url.origin !== "https://github.com" && url.origin !== "http://localhost:4747")
					throw new Error("Unexpected runtime link");
				return `<a href="${url.href}">${label}</a>`;
			});
			return `<tr><th>${esc(name.trim())}</th><td>${links}</td></tr>`;
		})
		.join("");
	const exampleFile = "harness/llm-query.test.ts";
	const example = required(
		[...read(exampleFile).matchAll(/const script = `([^`]+)`;/g)].find(
			(m) => m[1].includes("models.classify(") && m[1].includes("models.complete("),
		)?.[1],
		"Code Mode test",
	).replace(/^\t\t/gm, "");
	const count = systems.reduce((sum, s) => sum + s.modules.length, 0);
	const circuitLegend =
		'<ul class="wire-legend" aria-label="Circuit color key"><li class="wire-read">Read / query</li><li class="wire-model">Model / thread</li><li class="wire-pure">Harness / logic</li><li class="wire-write">Write / worker</li><li class="wire-neutral">Value / boundary</li></ul>';
	page(
		start,
		"introduction",
		"Introduction",
		`
 <p class="lead">${esc(required(intro, "README introduction"))}</p>
 ${quote(threads)}
 ${map}
 ${heading("workspace", "How it works")}
 ${quote(rooms)}
 ${quote(codeIntro)}
 ${codemodeInlineMap()}
 ${heading("explore", "Explore the docs")}
 <div class="links">
 <a href="#system-map">System map</a>
 <a href="#quickstart">Quickstart</a>
 <a href="#architecture">Architecture</a>
 <a href="#codemode">Code Mode<span>Wiring diagrams and examples</span></a>
 <a href="#models">Models and workers</a>
 <a href="#config-reference">Configuration <span>${entries.length} settings</span></a>
 <a href="#module-reference">Module reference <span>${count} modules</span></a>
 </div>`,
		"README.md",
	);
	page(
		start,
		"system-map",
		"System map",
		`
 ${wholeFigure(repo)}
 ${renderSystemMapTable(knownAnchors)}
 ${source("scripts/docs/architecture-graph.ts")}
 <div class="links">
 <a href="#view-thread-worker">Thread ↔ Worker</a>
 <a href="#view-pi-vs-durable">Pi vs Pi Durable</a>
 <a href="#view-room-artifact">Room ↔ Artifact</a>
 <a href="#view-mcp-rex-tailscale">MCP / Rex / Tailscale</a>
 </div>`,
		"scripts/docs/architecture-graph.ts",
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
 <table><tbody>${runtime}</tbody></table>${source("docs/Log.md")}`,
		"README.md",
	);
	page(
		guides,
		"architecture",
		"Architecture",
		`
 ${map}
 ${circuitLegend}
 ${heading("rooms", "Rooms and threads")}
 ${passage("Rooms and threads")}
 ${heading("view-room-artifact", "Room ↔ Artifact")}
 ${viewpointFigure("room-artifact", knownAnchors)}
 ${heading("thread-map", "How threads work together")}
 ${passage("How threads work together")}
 ${heading("view-thread-worker", "Thread ↔ Worker")}
 ${viewpointFigure("thread-worker", knownAnchors)}
 ${heading("history", "History and context")}
 ${passage("History and context")}
 ${heading("view-pi-vs-durable", "Pi vs Pi Durable")}
 ${viewpointFigure("pi-vs-durable", knownAnchors)}
 ${heading("view-mcp-rex-tailscale", "MCP / Rex / Tailscale")}
 ${viewpointFigure("mcp-rex-tailscale", knownAnchors)}
 ${heading("principles", "Principles")}
 ${passage("Principles")}
 ${heading("decisions", "Who decides")}
 ${passage("Who decides")}
 <p><a href="#system-map">System map</a> · <a href="#mod-todos">Todos &amp; Gates</a> · <a href="#mod-memory">Memory &amp; Standing</a></p>`,
		"docs/Log.md",
	);
	page(
		guides,
		"codemode",
		"Code Mode",
		`
 ${quote(codeIntro, true)}
 ${passage("Code Mode")}
 ${heading("codemode-context-boundary", "The context boundary")}
 <ul class="wire-legend" aria-label="Circuit color key"><li class="wire-read">Read / query</li><li class="wire-model">Model call</li><li class="wire-pure">JavaScript</li><li class="wire-write">Write / command</li><li class="wire-neutral">Value / control</li></ul>
 ${wiringFigure("boundary", "The script filters tool output inside the sandbox. Only the summary enters the thread’s context.")}
 ${source("harness/codemode.ts")}
 ${heading("codemode-parallel", "Scatter, gather and reduce")}
 ${wiringFigure("parallel", "Read three files in parallel. Promise.all gathers the results in input order, then reduce counts the matching records.")}
 ${source("web/src/lib/js-dataflow.ts")}
 ${heading("codemode-sql", "SQL inside JavaScript")}
 ${wiringFigure("sql", "This example joins issues with commits and keeps the 12 most active issues. With DuckDB profiling enabled, Log also shows row counts and timing for each operation.")}
 ${source("harness/sql.ts")}
 ${heading("codemode-system-one", "System One · typed questions")}
 ${wiringFigure("sys1", "Ask several independent questions about the same input. System One returns typed answers and probabilities that the script can use to rank or filter records.")}
 ${source("harness/codemode.ts")}
 ${heading("classify", "models.classify & models.complete")}
 ${wiringFigure("dual", "In this test the classifier chooses “yes”. The script sends “Synthesize: yes” to a second model and returns the choice, reply and model ID.")}
 ${block("JavaScript · llm-query.test.ts", example)}
 ${source(exampleFile)}
 ${heading("codemode-branch", "Escalate only uncertain cases")}
 ${wiringFigure("branch", "The script checks the classifier’s confidence against a threshold. Only uncertain cases go to the second model.")}
 ${source("harness/llm-query.ts")}
 ${heading("codemode-recursive", "Recursive sub-calls")}
 ${wiringFigure("recursive", "Follow the calls down the left and their results up the right. A child can run its own script, and all System Two calls share the original script’s limits on calls and spending.")}
 ${source("harness/llm-query.ts")}
 ${heading("codemode-replay", "Durable execution and replay")}
 ${wiringFigure("replay", "After a restart, Log reuses saved results and can retry unfinished reads. For an interrupted write, edit or shell command, the script receives an interruption notice.")}
 ${source("harness/codemode.ts")}
 ${heading("codemode-pilot", "Parsed from a script")}
 ${codemodeFigure(repo)}
 ${source("scripts/docs/pilot.ts")}
 ${heading("codemode-live-wiring", "Wiring in Log")}
 <figure class="wiring-figure"><div class="wire-scroll" tabindex="0" role="region" aria-label="Scrollable Log screenshot"><a href="shots/wiring.png" title="Open the full-size screenshot"><img src="shots/wiring.png" loading="lazy" decoding="async" width="1280" height="860" alt="Log’s actual Code Mode split view: JavaScript on the left and nested SQL and System One wiring on the right"></a></div><figcaption>Log’s circuit inspector shows a sample run with synthetic data. The script checks 12 issues, flags 3 for review and updates the triage note. Open the image to inspect the code and wiring at full size.</figcaption></figure>
 ${source("web/src/components/Codemode.tsx")}
 <p><a href="#cfg-codemode">${esc(GROUPS.codemode.label)}</a></p>`,
		"scripts/docs/codemode-wiring.ts",
	);
	page(
		guides,
		"activity",
		"Activity and plugins",
		`
 ${quote(excerpts(design, "Activity and plugins")[0], true)}
 ${heading("mute", "Global activity")}
 ${esc(GROUPS.activity.help)}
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
 ${quote(threadIntro, true)}
 ${heading("thread-models", "Thread models")}
 <p><a href="#threads.model">${esc(GROUPS.threads.help)}</a> · <a href="#cfg-backup">${esc(GROUPS.backup.label)}</a></p>
 <table data-group="thread"><thead><tr><th>Alias</th><th>Provider</th><th>Model ID</th></tr></thead><tbody>${threadModelRows}</tbody></table>
 ${heading("worker-models", "Worker and nightly models")}
 ${quote(workerIntro)}
 <p><a href="#cfg-workers">${esc(GROUPS.workers.label)}</a> · <a href="#cfg-nightly">${esc(GROUPS.nightly.label)}</a></p>
 <table data-group="worker"><thead><tr><th>ID</th><th>Name</th><th>Harness</th><th>Accounts</th></tr></thead><tbody>${workerModelRows}</tbody></table>
 ${source("harness/drivers.ts")}`,
		"harness/model-catalog.ts",
	);
	page(
		config,
		"config-reference",
		"Configuration reference",
		`
 <p class="lead"><code>config.json</code> · ${entries.length} settings</p>
 ${heading("manage", "Manage versions")}
 ${block("Terminal", "bun server/config.ts export > my.json\nbun server/config.ts apply my.json")}
 <p><code>bun server/config.ts rollback &lt;generation&gt;</code></p>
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
			(p, i) => `<section id="${p.id}" data-file="${p.file}"${i ? " hidden" : ""}>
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
<style>${read("scripts/docs/style.css")}
${read("web/src/components/circuit-styles.css")}</style><noscript><style>main section[hidden] { display: block; }</style></noscript></head>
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
const check = process.argv.includes("--check");
// Keep deep links valid as the schema, modules and guide content change.
const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
const targets = new Set<string>();
for (const id of ids) {
	if (targets.has(id)) throw new Error("Duplicate docs anchor: #" + id);
	targets.add(id);
}
if (!existsSync(join(ROOT, "docs/shots/wiring.png"))) throw new Error("Missing docs/shots/wiring.png");
for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) {
	if (!targets.has(id)) throw new Error("Missing docs anchor: " + id);
}
const outputs: { path: string; content: string }[] = [
	{ path: CODEMODE_SVG_OUT, content: codemodeMapSvg() },
	{ path: OUT, content: html },
];
// Phase A pilot invariants (no separate test file): the build is deterministic, reads nothing private, and the pilot
// figures draw every node of their source graph, list every evidence pin and keep 11px words at 320px.
if (check) {
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	const again = buildHtml().replace(/[ \t]+$/gm, "");
	const problems = [
		...(sha(again) === sha(html) ? [] : ["docs/index.html: two builds differ (a clock, randomness or a private read crept in)"]),
		...(existsSync(NO_HOME) ? [`${relative(ROOT, NO_HOME)} exists: something tried to write a home folder during the docs build`] : []),
		...verifyPilots(html, read("scripts/docs/style.css")),
		...privateReads(),
	];
	for (const p of problems) console.error(`pilot check: ${p}`);
	if (problems.length) process.exitCode = 1;
	else console.log(`pilot check: deterministic (sha256 ${sha(html).slice(0, 12)}), no private reads, Whole and Code Mode figures verified`);
}
// The pilot's own modules, followed through their relative imports: none may open a database, run a command (the
// Keychain is a command) or look at the home folder.
function privateReads(): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	const visit = (file: string) => {
		if (seen.has(file)) return;
		seen.add(file);
		const src = readFileSync(file, "utf8");
		const bad = /["'](?:node:sqlite|bun:sqlite|node:child_process|child_process|node:os)["']|\bhomedir\(|\bprocess\.env\b|\bKeychain\b|\bsecurity find-/.exec(src.replace(/^\s*\/\/.*$/gm, ""));
		if (bad) out.push(`${relative(ROOT, file)}: ${bad[0]} (a pilot module reads nothing private)`);
		for (const m of src.matchAll(/(?:from|import)\s*\(?\s*"(\.\.?\/[^"]+\.ts)"/g)) visit(resolve(file, "..", m[1]));
	};
	visit(join(ROOT, "scripts/docs/pilot.ts"));
	if (seen.size < 8) out.push(`scripts/docs/pilot.ts: only ${seen.size} modules followed; expected the teach scene and the js-dataflow pipeline`);
	return out;
}
for (const out of outputs) {
	const rel = relative(ROOT, out.path);
	const current = existsSync(out.path) ? readFileSync(out.path, "utf8") : "";
	if (current === out.content) {
		console.log(`${rel} is up to date`);
	} else if (check) {
		console.error(`${rel} is out of date — run bun run docs:build and stage the result`);
		process.exitCode = 1;
	} else {
		writeFileSync(out.path, out.content);
		console.log(`wrote ${rel} (${(Buffer.byteLength(out.content) / 1024).toFixed(1)} KiB)`);
	}
}
