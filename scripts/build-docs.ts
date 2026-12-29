#!/usr/bin/env bun
// Generates `docs/index.html` directly from live code, config schema, and module docstrings.
// Guide prose is limited to verbatim excerpts in README.md and docs/Log.md.
// Keep the private history outside the repo. Headings, navigation and reference data are separate.
// Every reference section is derived directly from live code so the docs never drift:
//   - Settings Reference: `server/config.ts` (GROUPS, SCHEMA, PLUGIN_OPTIONS)
//   - Models & Workers:   `harness/model-catalog.ts` (MODELS, WORKER_MODELS)
//   - Source index:       file paths across the documented source directories; no inferred API from comments
//   - Thread diagram:     `web/src/components/teach/thread-map.svg`, compiled from thread-map.template.svg
//   - Colors and fonts:   `scripts/docs/theme.ts`, for the page and both generated pictures; code colors from
//                         web/src/index.css (`scripts/docs/highlight.ts`); icons from `scripts/docs/icons.ts`
//   - Capabilities:       `scripts/docs/capabilities.ts` (the #system-map table, each row grounded in live code)
//   - Figures:            `scripts/docs/pilot.ts`: How Log works' graphs (web/src/components/teach/graphs.ts) through
//                         teach/scene.ts for #system-map and the #architecture viewpoints, and synthetic Code Mode
//                         scripts through the real web/src/lib/js-dataflow.ts for #introduction, #codemode and
//                         docs/codemode-map.svg (README.md's picture)
//   - docs/llms.txt:      `scripts/docs/llms.ts` (README.md's first sentence and an allowlist of public markdown)
//
// Usage:
//   bun run docs:dev                    watch sources and reload the local preview
//   bun run docs:build --preview        validate and print a private, standalone snapshot URL as JSON
//   bun scripts/build-docs.ts           generate docs/index.html, docs/codemode-map.svg, docs/llms.txt and teach/thread-map.svg
//   bun scripts/build-docs.ts --check   exit 1 if an output is out of date or any invariant fails: the build is
//                                       deterministic and reads nothing private; every quote in README.md and
//                                       docs/Log.md is a faithful excerpt of a canonical passage; README.md pairs its
//                                       two pictures; every required anchor is there; #system-map keeps its vocabulary;
//                                       no middot chains outside the verbatim quotes; every figure draws its whole
//                                       graph or script with its evidence and keeps 11px words at 320px (verifyFigures);
//                                       docs/llms.txt keeps its format, allowlist and privacy rules (llmsProblems)
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const started = new Date();
const preview = process.argv.includes("--preview");
const check = process.argv.includes("--check");
if (preview && check) throw new Error("Choose either --preview or --check");
const ROOT = resolve(import.meta.dirname, "..");
// No private data: the docs come from a clean checkout alone. Before any module loads, every home the code knows
// (HOME, LOG_HOME, REXCEL_HOME, LOG_INSTANCE) points at a folder that doesn't exist, so a read of log.sqlite, an
// instance profile or anything under ~ fails the build instead of leaking into it; --check also proves the folder
// was never made.
const NO_HOME = join(ROOT, "docs", ".no-private-home");
for (const k of ["HOME", "LOG_HOME", "REXCEL_HOME", "LOG_INSTANCE"]) process.env[k] = NO_HOME;
const { GROUPS, PLUGIN_OPTIONS, SCHEMA } = await import("../server/config.ts");
const { mcpToolReference } = await import("../server/scoped-mcp.ts");
const mcpProfiles = await mcpToolReference();
const { codemodeReference } = await import("./docs/codemode-reference.ts");
const nativeTools = codemodeReference();
const { MODELS, WORKER_MODELS } = await import("../harness/model-catalog.ts");
const { CAPABILITIES, renderSystemMapTable, verifyCapabilities } = await import("./docs/capabilities.ts");
const { CIRCUITS, circuitFigure, classifySpec, codemodeFigure, codemodeMapSvg, noMiddot, TEACH_FIGURES, teachFigure, verifyFigures, wholeFigure } = await import("./docs/pilot.ts");
const { llmsProblems, renderLlms, readmeSummary } = await import("./docs/llms.ts");
const { GENERATED_DOCS } = await import("./docs/inputs.ts");
const { codeLines, highlightJs, syntaxCss } = await import("./docs/highlight.ts");
const { icon, iconCss } = await import("./docs/icons.ts");
const { compileHeadlineSvg, docsThemeCss } = await import("./docs/theme.ts");
const OUT = join(ROOT, "docs", "index.html");
const CODEMODE_SVG_OUT = join(ROOT, "docs", "codemode-map.svg");
const LLMS_OUT = join(ROOT, "docs", "llms.txt");
const HEADLINE = "web/src/components/teach/thread-map.svg";
const HEADLINE_TEMPLATE = "web/src/components/teach/thread-map.template.svg";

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
	{
		id: "explorer",
		title: "Explorer & Topos",
		dir: "explorer",
	},
	{
		id: "ref",
		title: "Files & Library",
		dir: "ref",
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
		.replace(/\bMax\b/g, "the user")
		.replace(/\s+·\s+/g, ", ");
};

interface ModuleDoc { path: string }

const collectModules = (dir: string): ModuleDoc[] => {
	const full = join(ROOT, dir);
	if (!existsSync(full)) return [];
	return readdirSync(full, { withFileTypes: true })
		.filter((f) => f.isFile() && /\.(ts|mjs)$/.test(f.name) && !/\.test\.(ts|mjs)$/.test(f.name))
		.map((f) => dir + "/" + f.name)
		.filter((path) => !EXCLUDE_FILES.has(path))
		.sort()
		.map((path) => ({ path }));
};

const repo = "https://github.com/mcembalest/log";
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const svg = (source: string) => "data:image/svg+xml;base64," + Buffer.from(source).toString("base64");
const logo = svg(read("web/public/log.svg"));
// Both compiled in memory, so a preview shows them without writing the checkout.
const headlineSvg = () => compileHeadlineSvg(read(HEADLINE_TEMPLATE));
const docsCss = () => docsThemeCss() + iconCss() + read("scripts/docs/style.css") + syntaxCss(read("web/src/index.css"));
const inline = (text: string) => esc(text).replace(/`([^`]+)`/g, "<code>$1</code>");
const block = (label: string, code: string, js = false) =>
	`<div class="snippet"><div>${label}<button type="button" data-copy>Copy</button></div><pre><code>${js ? codeLines(highlightJs(code.trim())) : esc(code.trim())}</code></pre></div>`;
const heading = (id: string, label: string) => `<h2 id="${id}"><a href="#${id}">${esc(label)}</a></h2>`;
const source = (path: string) => `<a class="source ext" href="${repo}/blob/main/${esc(path)}">View source</a>`;
// Related links, as a list (never a middot chain).
const related = (...links: string[]) => `<ul class="related">${links.map((l) => `<li>${l}</li>`).join("")}</ul>`;
// The figures each page draws, by id, so --check can prove every one is there once (verifyFigures).
const teachFig = Object.fromEntries(TEACH_FIGURES.map((t) => [t.graph, t.id])) as Record<string, string>;
const CIRCUIT_FIGS: { id: string; spec: (typeof CIRCUITS)[string]; scheme?: "secondary" }[] = [];
const circuitFig = (id: string, spec: (typeof CIRCUITS)[string], scheme?: "secondary") => {
	const resolved = scheme ?? spec.scheme;
	CIRCUIT_FIGS.push({ id, spec, scheme: resolved });
	return circuitFigure(id, spec, repo, resolved);
};
const rowId = (group: string, name: string) => group + "-" + name.replace(/[^a-z0-9-]/gi, "-");
const buildHtml = (threadMapSvg: string, mapSvg: string): string => {
	const groups = Object.keys(GROUPS) as (keyof typeof GROUPS)[];
	const entries = Object.entries(SCHEMA);
	const systems = SUBSYSTEMS.map((s) => ({ ...s, modules: collectModules(s.dir) }));
	CIRCUIT_FIGS.length = 0;
	const knownAnchors = new Set<string>([
		"introduction",
		"system-map",
		"quickstart",
		"running-your-own",
		"history-memory-library",
		"api-reference",
		"mcp-reference",
		"codemode-reference",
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
	// Only verified author prose paragraphs from README.md and docs/Log.md become narrative text.
	// Provenance stays hidden in data-passage attributes and build-time checks — never quote boxes or "abridged excerpt" stamps.
	function paragraphs(md: string, name: string) {
		const lines = section(md, name)
			.trim()
			.split(/\n\n+/)
			.map((p) => p.trim())
			.filter((p) => p && !p.startsWith("<") && !p.startsWith("![") && !p.startsWith("- ") && !p.startsWith("|") && !p.startsWith("```") && !p.startsWith("["));
		if (!lines.length) throw new Error("Expected prose paragraph in " + (md === design ? "docs/Log.md" : "README.md") + " under ## " + name);
		return lines;
	}
	const passageSpan = (raw: string) => {
		const { passage: p } = proseProvenance(raw);
		return p ? `<span data-passage="${esc(p.id)}">${esc(raw)}</span>` : esc(raw);
	};
	const prose = (text: string, lead = false) =>
		`<p class="${lead ? "lead prose" : "prose"}">${authorParts(required(text, "author prose")).map(passageSpan).join(" ")}</p>`;
	const passage = (name: string) =>
		paragraphs(design, name)
			.map((text) => prose(text))
			.join("\n");
	const openingAndDiagram = readme
		.split(/^## /m)[0]
		.replace(/^# Log\s+/, "")
		.trim()
		.split(/\n\n+/);
	const diagram = openingAndDiagram.pop();
	const intro = readmeSummary(readme);
	const opening = openingAndDiagram.join("\n\n").slice(intro.length).trim();
	const alt = required(
		diagram?.match(/^!\[(.+)\]\(web\/src\/components\/teach\/thread-map\.svg\)$/)?.[1]
			?? diagram?.match(/<img\s+[^>]*alt="([^"]+)"[^>]*src="web\/src\/components\/teach\/thread-map\.svg"/)?.[1]
			?? diagram?.match(/<img\s+[^>]*src="web\/src\/components\/teach\/thread-map\.svg"[^>]*alt="([^"]+)"/)?.[1],
		"README thread map",
	);
	const map = `<figure class="hero-figure"><img alt="${esc(alt)}" src="${svg(threadMapSvg)}"></figure>`;
	const codemodeAlt = required(
		readme.match(/^!\[(.+)\]\(docs\/codemode-map\.svg\)$/m)?.[1],
		"README codemode map",
	);
	const mapVb = mapSvg.match(/viewBox="0 0 (\d+) (\d+)"/);
	const mapDims = mapVb ? ` width="${mapVb[1]}" height="${mapVb[2]}"` : "";
	const codemodeMap = `<figure class="hero-figure" data-diagram="codemode-map"><img alt="${esc(codemodeAlt)}" src="${svg(mapSvg)}"${mapDims}></figure>`;
	const codemodeMapRef = `<figure class="hero-figure" data-diagram="codemode-map"><img alt="${esc(codemodeAlt)}" src="codemode-map.svg"${mapDims}></figure>`;
	const threads = authorParts(required(opening, "README opening prose")).map(passageSpan).join(" ");
	const [rooms] = paragraphs(readme, "How it works");
	const [codeIntro, ...codeBody] = paragraphs(design, "Code Mode");
	required(codeIntro, "docs/Log.md — opening paragraph under ## Code Mode");
	if (!codeBody.length) throw new Error("Expected follow-up prose paragraph in docs/Log.md under ## Code Mode");
	const [roomsOuter, roomsSingle, roomsMail] = paragraphs(design, "Rooms and threads");
	const [harnessTension, ...goalProse] = paragraphs(design, "Work and decisions");
	required(roomsOuter, "docs/Log.md — room hierarchy");
	required(roomsSingle, "docs/Log.md — artifact scope");
	required(roomsMail, "docs/Log.md — thread communication");
	required(harnessTension, "docs/Log.md — harness tension");
	const deepFig = (summary: string, inner: string, id?: string) =>
		`<details class="deep-figure"${id ? ` id="${esc(id)}"` : ""}><summary>${esc(summary)}</summary>${inner}</details>`;
	const quick = section(readme, "Quickstart");
	const setup = required(quick.match(/`{3}sh\n([^]*?)`{3}/)?.[1], "README quickstart");
	const linked = (line: string) => esc(line).replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
	const runtimeSection = section(design, "Running your own");
	const runtimeLead = runtimeSection
		.split("\n")
		.map((l) => l.trim())
		.find((l) => l && !l.startsWith("|"));
	const runtime = runtimeSection
		.split("\n")
		.filter((row) => row.startsWith("|"))
		.slice(2)
		.map((row) => {
			const [, name, value] = row.split("|");
			const links = inline(noMiddot(value.trim())).replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, path) => {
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

	const mcpTools = new Map<string, Map<string, { tool: (typeof mcpProfiles)[number]["tools"][number]; profiles: string[] }>>();
	for (const profile of mcpProfiles) for (const tool of profile.tools) {
		const variants = mcpTools.get(tool.name) ?? new Map();
		const key = JSON.stringify(tool);
		const variant = variants.get(key) ?? { tool, profiles: [] };
		variant.profiles.push(profile.label);
		variants.set(key, variant); mcpTools.set(tool.name, variants);
	}
	const mcpReference = [...mcpTools].sort(([a], [b]) => a.localeCompare(b, "en")).map(([name, variants]) =>
		`<article>${heading("mcp-" + name, name)}${[...variants.values()].map(({tool, profiles}, i) =>
			`<p>${esc(tool.description ?? "")}</p><p class="meta">${esc(profiles.join(", "))}${tool.annotations?.readOnlyHint === true ? " — Read-only" : ""}</p><details><summary>Input schema</summary>${block("JSON Schema", JSON.stringify(tool.inputSchema, null, 2))}</details>${tool.outputSchema ? `<details><summary>Result schema</summary>${block("JSON Schema", JSON.stringify(tool.outputSchema, null, 2))}</details>` : ""}`
		).join("")}</article>`).join("");
	const count = systems.reduce((sum, s) => sum + s.modules.length, 0);
	page(
		start,
		"introduction",
		"Introduction",
		`
 <p class="lead prose">${esc(required(intro, "README introduction"))} ${threads}</p>
 ${map}
 ${heading("quickstart", "Quickstart")}
 <p>${linked(quick.split("\n")[0])}</p>
 <span id="install"></span>
 ${block("Terminal", setup)}
 <p id="open">${linked(quick.split("\n").at(-1)!)}</p>
 ${heading("workspace", "How it works")}
 ${prose(rooms)}
 ${codemodeMap}
 <span id="primitives"></span>`,
		"README.md",
	);
	page(
		start,
		"running-your-own",
		"Connecting accounts and devices",
		`
 ${heading("accounts", "Accounts and models")}
 ${related(`<a href="${repo}/blob/main/docs/account-routing.md">Account routing</a>`, `<a href="#cfg-threads">Thread configuration</a>`, `<a href="#cfg-workers">Worker configuration</a>`)}
 ${heading("thread-models", "Thread models")}
 ${related(`<a href="#threads.model">${esc(sanitizeDoc(GROUPS.threads.help))}</a>`, `<a href="#cfg-backup">${esc(GROUPS.backup.label)}</a>`)}
 <table data-group="thread"><thead><tr><th>Alias</th><th>Provider</th><th>Model ID</th></tr></thead><tbody>${threadModelRows}</tbody></table>
 ${heading("runtime", "Devices and access")}
 <p><a href="#quickstart">Quickstart</a></p>
 ${related(`<a href="${repo}/blob/main/docs/instances.md">Instances</a>`, `<a href="${repo}/blob/main/docs/scoped-mcp.md">MCP</a>`)}
 ${runtimeLead ? `<p>${esc(runtimeLead)}</p>` : ""}
 <table><tbody>${runtime}</tbody></table>
 ${deepFig(
		"Reaching the web server and keeping it up",
		`<span id="view-mcp-rex-tailscale"></span>` +
			teachFigure(teachFig["services-in"], "services-in", repo, "Localhost or private Tailscale Serve to log.server (:4747), with sandboxed embed frames (:4748).") +
			teachFigure(teachFig["services-up"], "services-up", repo, "Watchdog checks /api/health and beats to an optional dead-man worker."),
	)}
 ${source("docs/Log.md")}`,
		"README.md",
	);
	page(
		guides,
		"architecture",
		"Chat, threads and files",
		`
 ${heading("rooms", "Rooms and threads")}
 ${prose(roomsOuter)}
 ${prose(roomsSingle)}
 <span id="view-room-artifact"></span>
 ${teachFigure(teachFig.artifacts, "artifacts", repo, "One home room per artifact; references and flags cross the room tree.")}
 ${heading("thread-map", "How threads work together")}
 ${prose(roomsMail)}
 <span id="activity"></span>
 ${heading("mute", "Global activity")}
 <p class="prose">${esc(sanitizeDoc(GROUPS.activity.help))}</p>
 ${related('<a href="#activity.mutedRooms">activity.mutedRooms</a>', '<a href="#activity.mutedThreads">activity.mutedThreads</a>')}
 ${heading("decisions", "Work and decisions")}
 ${goalProse.map((text) => prose(text)).join("\n")}
 ${related('<a href="#system-map">System map</a>', '<a href="#mod-todos">Todos &amp; Gates</a>', '<a href="#mod-memory">Memory &amp; Standing</a>')}`,
		"docs/Log.md",
	);
	page(
		guides,
		"history-memory-library",
		"Context, memory and library",
		`
 ${heading("history", "History and memory")}
 ${passage("History and memory")}
 <span id="view-pi-vs-durable"></span>
 ${teachFigure(teachFig.message, "message", repo, "Durable turn execution: recall, tools, mail, and streamed reply over log.sqlite.")}
 ${deepFig("What enters a turn from log.sqlite", teachFigure(teachFig.memory, "memory", repo, "Rows of log.sqlite assembled into each turn and updated by the thread."))}
 ${related(`<a href="#mod-memory">Memory &amp; Standing</a>`, `<a href="#mod-ref">Files and library</a>`)}`,
		"docs/Log.md",
	);
	page(
		guides,
		"codemode",
		"Code Mode",
		`
 ${prose(codeIntro, true)}
 ${codemodeMapRef}
 ${codeBody.map((text) => prose(text)).join("\n")}
 ${heading("codemode-context-boundary", "The context boundary")}
 ${circuitFig("fig-boundary", CIRCUITS.boundary)}
 ${heading("codemode-parallel", "Scatter, gather and reduce")}
 ${circuitFig("fig-parallel", CIRCUITS.parallel)}
 ${heading("codemode-branch", "Escalate only uncertain cases")}
 ${circuitFig("fig-branch", CIRCUITS.branch)}
 ${heading("codemode-replay", "Durable execution and replay")}
 ${circuitFig("fig-replay", CIRCUITS.replay)}
 ${deepFig(
		"More circuits: SQL, System One, recursive sub-calls, and parsed example",
		`<h3 id="codemode-sql">SQL inside JavaScript</h3>` +
			circuitFig("fig-sql", CIRCUITS.sql) +
			`<h3 id="codemode-system-one">System One: typed questions</h3>` +
			circuitFig("fig-sys1", CIRCUITS.sys1) +
			`<h3 id="classify">models.classify &amp; models.complete</h3>` +
			circuitFig("fig-classify", classifySpec(example)) +
			block(exampleFile, example, true) +
			`<h3 id="codemode-recursive">Recursive sub-calls</h3>` +
			circuitFig("fig-recursive", CIRCUITS.recursive) +
			`<span id="codemode-live-wiring"></span><h3 id="codemode-pilot">Parsed from a script</h3>` +
			(CIRCUIT_FIGS.push({ id: "pilot-codemode", spec: CIRCUITS.pilot, scheme: "secondary" }), codemodeFigure(repo, "secondary")),
	)}
 ${source("harness/codemode.ts")}
 ${related(`<a href="#cfg-codemode">${esc(GROUPS.codemode.label)}</a>`, `<a href="${repo}/blob/main/web/src/components/Codemode.tsx">Codemode.tsx</a>`)}`,
		"scripts/docs/pilot.ts",
	);
	page(
		guides,
		"models",
		"Workers and the multiplexer",
		`
 ${prose(harnessTension, true)}
 <span id="view-thread-worker"></span>
 ${teachFigure(teachFig.workers, "workers", repo, "Threads dispatch contained jobs and land verified commits on main.")}
 ${deepFig("Worker lifecycle step by step", teachFigure(teachFig.job, "job", repo, "Written, started, contained, recorded, reported back, landed."))}
 ${heading("worker-models", "Worker and nightly models")}
 ${related(`<a href="#cfg-workers">${esc(GROUPS.workers.label)}</a>`, `<a href="#cfg-nightly">${esc(GROUPS.nightly.label)}</a>`)}
 <table data-group="worker"><thead><tr><th>ID</th><th>Name</th><th>Harness</th><th>Accounts</th></tr></thead><tbody>${workerModelRows}</tbody></table>
 ${source("harness/drivers.ts")}`,
		"harness/model-catalog.ts",
	);
	page(
		config,
		"config-reference",
		"Configuration",
		`
 <p class="lead"><code>config.json</code>: ${entries.length} settings</p>
 ${passage("Configuration and extensions")}
 ${heading("manage", "Manage versions")}
 ${block("Terminal", "bun server/config.ts export > my.json\nbun server/config.ts apply my.json")}
 <p><code>bun server/config.ts rollback &lt;generation&gt;</code></p>
 ${heading("plugins", "Plugins")}
 <p class="prose"><a href="#system.plugins"><code>system.plugins</code></a>: ${esc(sanitizeDoc(SCHEMA["system.plugins"].help))}</p>
 <table data-group="plugin"><thead><tr><th>Plugin ID</th><th>Surface</th></tr></thead><tbody>${pluginRows}</tbody></table>
 ${heading("settings", "Settings by group")}
 <div class="links">${groups.map((g) => `<a href="#cfg-${g}">${esc(GROUPS[g].label)}<span>${esc(sanitizeDoc(GROUPS[g].help))}</span></a>`).join("")}</div>`,
		"server/config.ts",
	);
	page(
		modules,
		"api-reference",
		"API Reference",
		`
 <div class="links"><a href="#mcp-reference">MCP tools</a><a href="#codemode-reference">Native thread and Code Mode tools</a><a href="${repo}/blob/main/docs/scoped-mcp.md">MCP setup and events</a><a href="#system-map">System map</a><a href="${repo}/blob/main/log.ts">HTTP handlers (source)</a><a href="#settings">Configuration schema</a><a href="#module-reference">Source modules</a><a href="${repo}/blob/main/docs/mcp-gateway.md">MCP gateway</a><a href="${repo}/blob/main/docs/mcp-tsnet-edge.md">MCP tsnet edge</a></div>`,
		"docs/scoped-mcp.md",
	);
	page(
		modules,
		"mcp-reference",
		"MCP tools",
		`
 <p class="lead">${mcpTools.size} tools from SDK discovery under synthetic grants</p>
 <p>Availability depends on the authenticated grant and enabled features. These input schemas are emitted by <code>tools/list</code>; additional authorization and cross-field validation run on the server. Result schemas appear only where declared.</p>
 ${related(`<a href="${repo}/blob/main/docs/scoped-mcp.md">Setup, permissions and events</a>`)}
 ${mcpReference}
 ${source("server/scoped-mcp.ts")}`,
		"server/scoped-mcp.ts",
	);
	page(
		modules,
		"codemode-reference",
		"Native thread and Code Mode tools",
		`
 <p class="lead">${nativeTools.length} built-in tool definitions</p>
 <p>Defined by Log and Pi Durable; a thread's available tools vary with its harness, policy, and installed plugins. These are native tool schemas, not MCP or HTTP endpoints.</p>
 ${related(`<a href="#codemode">Code Mode</a>`, `<a href="${repo}/blob/main/harness/core-tools.ts">Core tools</a>`)}
 ${nativeTools.map(t => `<article>${heading("native-" + t.name, t.name)}${t.description ? `<p>${inline(noMiddot(t.description))}</p>` : ""}${t.callers ? `<p class="meta">${esc(t.callers.join(", "))}</p>` : ""}<details><summary>Input schema</summary>${block("JSON Schema", JSON.stringify(t.parameters, null, 2))}</details>${t.structuredOutputSchema ? `<details><summary>Result schema</summary>${block("JSON Schema", JSON.stringify(t.structuredOutputSchema, null, 2))}</details>` : ""}</article>`).join("")}`,
		"harness/core-tools.ts",
	);
	page(
		modules,
		"system-map",
		"System map",
		`
 ${wholeFigure(repo)}
 ${renderSystemMapTable(knownAnchors)}
 ${source("scripts/docs/capabilities.ts")}`,
		"scripts/docs/capabilities.ts",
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
   <div class="meta">Type <code>${esc(f.type)}</code> Default <code>${esc(JSON.stringify(f.default))}</code>${"applies" in f && f.applies === "restart" ? " <strong>Restart required</strong>" : ""}</div>
   ${"min" in f ? `<div class="meta">Range <code>${f.min}</code> to <code>${f.max}</code>${"unit" in f && f.unit ? ` <code>${esc(f.unit)}</code>` : ""}${"step" in f && f.step !== undefined ? ` (UI step <code>${f.step}</code>)` : ""}</div>` : ""}
   ${f.type === "text" ? `<div class="meta">Maximum length <code>${"max" in f && f.max ? f.max : 500}</code>${"match" in f && f.match ? ` Pattern (non-empty) <code>${esc(String(f.match))}</code>` : ""}${"problem" in f ? ` <a href="${repo}/blob/main/server/config.ts">Custom validation</a>` : ""}</div>` : ""}
   ${"options" in f ? `<dl class="meta">${Object.entries(f.options).map(([key, label]) => `<dt><code>${esc(key)}</code></dt><dd>${esc(String(label))}</dd>`).join("")}</dl>` : ""}
   ${f.type === "list" ? `<div class="meta">${"ordered" in f && f.ordered ? "Ordered" : "Schema order"}; unique choices</div>` : ""}
   ${f.type === "ids" ? '<div class="meta">Positive integer IDs; deduplicated and sorted</div>' : ""}
   ${f.type === "time" ? '<div class="meta">24-hour time <code>HH:MM</code></div>' : ""}
   </article>`,
					)
					.join("\n"),
			"server/config.ts",
		);
	}
	page(
		modules,
		"module-reference",
		"Source index",
		`<p class="lead">${count} source files in ${systems.length} subsystems</p>
 <div class="links">${systems.map((s) => `<a href="#mod-${s.id}">${esc(s.title)}<span>${s.modules.length} modules in <code>${esc(s.dir)}/</code></span></a>`).join("")}</div>`,
	);
	for (const s of systems) {
		page(
			modules,
			"mod-" + s.id,
			s.title,
			`<p class="lead">${s.modules.length} source files in <code>${esc(s.dir)}/</code></p>
 <table data-group="source"><thead><tr><th>File</th><th>Source</th></tr></thead><tbody>${s.modules.map((m) => `<tr id="${esc(m.path)}"><td><code>${esc(m.path)}</code></td><td>${source(m.path)}</td></tr>`).join("")}</tbody></table>`,
			s.dir,
		);
	}
	const chapters = new Set(["introduction", "running-your-own", "architecture", "history-memory-library", "codemode", "models", "config-reference", "api-reference"]);
	const nav = pages.filter((p) => chapters.has(p.id))
		.map((p) => `<a href="#${p.id}">${esc(p.title)}</a>`)
		.join("\n");
	const bodies = pages
		.map(
			(p, i) => `<section id="${p.id}" data-file="${p.file}" data-nav="${chapters.has(p.id) ? p.id : p.id.startsWith("cfg-") ? "config-reference" : "api-reference"}"${i ? " hidden" : ""}>
 <div class="eyebrow">${p.group}</div><h1 tabindex="-1">${esc(p.title)}</h1>
 ${p.body}
 <footer>${i ? `<a href="#${pages[i - 1].id}">${icon("arrow-left")}${esc(pages[i - 1].title)}</a>` : ""}
 ${pages[i + 1] ? `<a class="next" href="#${pages[i + 1].id}">${esc(pages[i + 1].title)}${icon("arrow-right")}</a>` : ""}</footer></section>`,
		)
		.join("\n");
	return `<!doctype html>
<html lang="en" class="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Log — Documentation</title><link rel="icon" href="${logo}">
<link rel="describedby" type="text/markdown" href="llms.txt">
<style>${docsCss()}
${read("web/src/components/circuit-styles.css")}</style><noscript><style>main section[hidden] { display: block; } .fig-views { display: none; }</style></noscript></head>
<body>
<header><div class="wrap">
<button id="menu" aria-label="Toggle navigation" aria-expanded="false">${icon("menu", 18)}</button>
<a class="brand" href="#introduction"><img src="${logo}" width="28" height="28" alt="">Log <span>Docs</span></a>
<button id="search" aria-label="Search docs">${icon("search")}<span>Search docs</span><kbd>⌘ K</kbd></button>
<a class="ext" href="${repo}">GitHub</a>
<button id="theme" aria-label="Switch color theme">${icon("sun", 18)}${icon("moon", 18)}</button>
</div></header>
<div class="wrap layout"><nav aria-label="Docs">${nav}</nav><main>${bodies}</main><aside></aside></div>
<dialog aria-label="Search documentation"><input autofocus type="search" aria-label="Search docs" placeholder="Search guides, settings, models, exports…"><div id="results"></div></dialog>
<script>${read("scripts/docs/client.js")}</script></body></html>
`;
};

// ---- --check: every invariant the docs keep, here rather than in a separate test file ----

// Hidden provenance: every narrative paragraph in README.md and docs/Log.md traces to one canonical author passage,
// each used at most once, via subtractive editing (deletion, reordering, minimal grammatical repair — never longer
// than the original, no conversational scaffolding, no dropped substantive qualifiers, no visible quote chrome).
interface CanonicalPassage {
	id: string;
	original: string;
	/** Reviewed subtractive edit of `original` published in README.md / docs/Log.md. */
	edited?: string;
	/** Substantive qualifiers, modality, or technical distinctions that editing must preserve. */
	requiredQualifiers?: readonly string[];
	/** True when the source passage is a question; editing must not turn it into an imperative. */
	isQuestion?: boolean;
}
const FILLER_SCAFFOLDING =
	/\b(?:if you will|ideally|in general|indeed|we need to be clear that|it seems that|a bunch of|just clearly|really anything that literally)\b/i;
const CANONICAL_PUBLIC_PASSAGES: readonly CanonicalPassage[] = [
	{
		id: "design-not-codebase",
		original: "My real goal is for Log to live primarily as a design than as a codebase",
		edited: "Log should live primarily as a design rather than as a codebase.",
		requiredQualifiers: ["primarily as a design", "codebase"],
	},
	{
		id: "history-selectivity",
		original: "which is more of a passive and accurate historical capture, because organizing the stuff we care about on disk is something more active and selective",
		edited: "Log’s historical capture is passive and accurate; organizing the stuff we care about on disk is more active and selective.",
		requiredQualifiers: ["passive and accurate", "active and selective"],
	},
	{
		id: "sophistication-per-step",
		original: "Each step in a sequence of actions, whether from a model or a machine or both, can scale its speed spend and sophistication - plus the sequence can scale such steps on the outside in the root sequence, and recursively inside any subcall",
		edited: "Each step in a sequence of actions, whether from a model or a machine or both, can scale its speed, spend and sophistication.",
		requiredQualifiers: ["model or a machine or both", "speed, spend and sophistication"],
	},
	{
		id: "goal-orientation",
		original: "it should help the AI itself in every thread realize that despite its training, it is best being constantly steered and reoriented towards the user’s goals and not towads maximizing engagement. Also, the user’s goals are not always well expressed, and the models can really often just run away and be harmfully cluttering and not helpfully proactive, so goal orientation early and often is just basic sense",
		edited: "Every thread should be steered and reoriented towards the user’s goals, not towards maximizing engagement.",
		requiredQualifiers: ["user’s goals", "not towards maximizing engagement"],
	},
	{
		id: "liquid-look-and-feel",
		original: "liquid UI: look and feel must never calcify",
		edited: "Look and feel must never calcify.",
		requiredQualifiers: ["never calcify"],
	},
	{
		id: "design-config",
		original: "completely unify a design system driven by our centralized config. This includes colors and fonts, etc. And it also includes ways of arranging things spatially.",
		edited: "A design system driven by centralized config includes colors, fonts, and ways of arranging things spatially.",
		requiredQualifiers: ["centralized config", "ways of arranging things spatially"],
	},
	{
		id: "progressive-discovery",
		original: "less is more when it comes to text and annotations shown by default, remember principle of progressive discovery",
		edited: "Less is more when it comes to text and annotations shown by default: progressive discovery.",
		requiredQualifiers: ["text and annotations shown by default", "progressive discovery"],
	},
	{
		id: "threads-abstraction",
		original:
			"Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.",
		edited:
			"I factor my work into threads and rooms. Threads must be able to communicate and stay focused on their own goals.",
		requiredQualifiers: ["must be able to communicate", "focused"],
	},
	{
		id: "rooms-durable-threads",
		original:
			"It seems that what we really want is rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread",
		edited: "Each room and artifact has a durable thread.",
		requiredQualifiers: ["durable thread"],
	},
	{
		id: "artifacts-as-dirs",
		original: "artifacts live in rooms as files live in dirs, rooms are recursive as dirs are",
		edited: "Artifacts live in rooms as files live in directories; rooms are recursive.",
		requiredQualifiers: ["files live in directories", "recursive"],
	},
	{
		id: "multi-device-reality",
		original: "Multi device x multi account reality into a multi thread system for linked devices",
		edited: "Multi-device, multi-account reality into a multithread system.",
		requiredQualifiers: ["multi-device", "multithread system"],
	},
	{
		id: "filesystem-explorer",
		original:
			"the whole multithread system (threads, rooms, artifacts) as a filesystem, or as an interactive mereotopological explorer",
		edited: "The whole multithread system as a filesystem or interactive mereotopological explorer.",
		requiredQualifiers: ["filesystem", "mereotopological explorer"],
	},
	{
		id: "codemode-connective-tissue",
		original:
			"Code as possible actions: codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.",
		edited:
			"Code Mode treats code as possible actions: connective tissue between an agent's thoughts, an upgrade over the context-heavy tool-use paradigm.",
		requiredQualifiers: ["code as possible actions", "connective tissue between an agent's thoughts"],
	},
	{
		id: "organs-loop",
		original: "Ideally all organs would be designed with ‘orient, select, coordinate, adapt, record’ right?",
		edited: "Organs are designed to orient, select, coordinate, adapt, and record.",
		requiredQualifiers: ["designed", "orient, select, coordinate, adapt"],
	},
	{
		id: "main-outer-room",
		original:
			"Thus we have main chat corresponding to the overall “room” if you will, then all other rooms are implicitly inside this outer room",
		edited: "Main chat is the outer room. All other rooms are inside it.",
		requiredQualifiers: ["outer room"],
	},
	{
		id: "artifact-single-room",
		original:
			"I think something like an artifact can only concretely exist in one room but its existence can be referenced in all rooms, and ownership can indeed be shared when necessary",
		edited:
			"An artifact exists in one room, can be referenced in any room, and can share ownership when necessary.",
		requiredQualifiers: ["when necessary"],
	},
	{
		id: "mail-drop-question",
		original: "Are you able to drop a message into the artifact thread with these updates?",
		requiredQualifiers: ["Are you able to"],
		isQuestion: true,
	},
	{
		id: "third-person-mail",
		original:
			"Third person is what i want to clarify, and an instance of third person is when you, log, reach into an artifact thread and drop a message from yourself.",
		edited: "Third-person mail is when Log reaches into an artifact thread and drops a message from itself.",
		requiredQualifiers: ["artifact thread"],
	},
	{
		id: "context-on-disk",
		original: "solid history liquid agent (harness); I am a massive believer in the value of context accumulation on disk",
		edited: "Solid history, liquid agent. Log accumulates context on disk.",
		requiredQualifiers: ["solid history", "liquid agent", "on disk"],
	},
	{
		id: "context-vs-memory",
		original:
			"Context should be short term active working memory understanding, and Memory long term memory and file curation on disk.",
		edited: "Active context is short-term working memory; Memory is long-term memory and file curation on disk.",
		requiredQualifiers: ["working memory", "file curation on disk"],
	},
	{
		id: "codemode-out-of-context",
		original:
			"I want to emphasize the power of codemode is out of context processing for everything until a model needs to make the next judgment itself. If it already knows the known unknowns it can still express that in a block of code.",
		edited:
			"Code Mode keeps processing out of context until a model needs to make the next judgment itself. If it already knows the known unknowns, it can express them in code.",
		requiredQualifiers: ["until a model needs to make the next judgment itself", "known unknowns"],
	},
	{
		id: "harness-tension",
		original:
			"We need to be clear that the goal of a thread harness is to be the most efficient thing yet most observant and recollective. These goals are in tension and we must be cost conscious while realizing where investment produces insanely valuable compounding returns.",
		edited:
			"A thread harness aims to be efficient yet observant and recollective. These goals are in tension: stay cost-conscious while investing where returns compound.",
		requiredQualifiers: ["in tension", "cost-conscious"],
	},
	{
		id: "harmony-rexcel-artifacts-todos",
		original:
			"Yeah so a very productive harmony should exist between rexcel as a worker substrate, artifacts as my products, and todos as the important high level tracking system, scheduling and overnight work should obviously exist in the interplay between these systems.",
		requiredQualifiers: ["should exist", "should obviously exist"],
	},
	{
		id: "proactive-goal-orientation",
		original:
			"In general, when threads are proactive because they are just clearly reacting to context and suggesting work & ideas that clearly align with my goals, really anything that literally ‘aligns with my goals’ is in the spirit of goal orientation.",
		edited: "Proactive threads react to context and suggest work that aligns with my goals.",
		requiredQualifiers: ["proactive", "aligns with my goals"],
	},
	{
		id: "hidden-by-default-detail",
		original:
			"Often i would prefer a bunch of ready-but-hidden-by-default extra detail and explanation for the choices that need my attention, i will often lack context",
		edited: "Choices that need my attention should carry ready-but-hidden-by-default detail, since I often lack context.",
		requiredQualifiers: ["ready-but-hidden-by-default", "lack context"],
	},
	{
		id: "log-f-config",
		original:
			"Log = f(config); Proper and clean nixification should reveal all of this: arbitrary rigid rules, hardcoded constants, overfittings; the general shape of Log works regardless since we are making a nice general design",
		edited:
			"Log = f(config).",
		requiredQualifiers: ["Log = f(config)"],
	},
	{
		id: "plugin-liquid-ui",
		original: "incorporating plugin mindset and log = f(config) mindset; Liquid UI",
		edited: "Plugin mindset and Liquid UI.",
		requiredQualifiers: ["plugin mindset", "Liquid UI"],
	},
];
// Hidden provenance check: every narrative paragraph in README.md and docs/Log.md must match one canonical passage's
// reviewed subtractive edit (strictly <= original length, no conversational filler, all substantive qualifiers intact).
// Ungrounded prose, filler regressions, dropped qualifiers, and visible quote/ellipsis chrome are rejected.
function proseProvenance(text: string, passages: readonly CanonicalPassage[] = CANONICAL_PUBLIC_PASSAGES): { passage?: CanonicalPassage; error?: string } {
	const raw = text.trim();
	if (!raw) return { error: "prose paragraph must not be empty" };
	if (raw.startsWith("…") || raw.endsWith("…")) return { error: `prose paragraph must not carry editorial ellipses: ${raw}` };
	const filler = FILLER_SCAFFOLDING.exec(raw);
	if (filler) return { error: `prose paragraph carries conversational scaffolding "${filler[0]}": ${raw}` };
	const matches = passages.filter((p) => (p.edited ? p.edited === raw : p.original === raw));
	if (matches.length !== 1) {
		return {
			error: matches.length
				? `prose ambiguously matches multiple canonical passages (${matches.map((m) => m.id).join(", ")}): ${raw}`
				: `prose does not match any reviewed canonical passage: ${raw}`,
		};
	}
	const passage = matches[0];
	if (raw.length > passage.original.length) {
		return { error: `prose (${passage.id}) is longer than its canonical original (${raw.length} > ${passage.original.length})` };
	}
	for (const q of passage.requiredQualifiers ?? []) {
		if (!raw.toLowerCase().includes(q.toLowerCase())) {
			return { error: `prose (${passage.id}) dropped substantive qualifier "${q}": ${raw}` };
		}
	}
	if (passage.isQuestion && !raw.endsWith("?")) {
		return { error: `prose question (${passage.id}) must remain a question instead of converting into an imperative: ${raw}` };
	}
	return { passage };
}

function authorParts(text: string): string[] {
	const raw = text.trim();
	if (proseProvenance(raw).passage) return [raw];
	for (const p of CANONICAL_PUBLIC_PASSAGES) {
		const prefix = (p.edited ?? p.original).trim();
		if (raw.startsWith(prefix + " ")) return [prefix, ...authorParts(raw.slice(prefix.length+1))];
	}
	return [raw];
}

const threadMapSvg = headlineSvg();
const mapSvg = codemodeMapSvg(threadMapSvg);
const html = buildHtml(threadMapSvg, mapSvg).replace(/[ \t]+$/gm, "");
const llms = renderLlms(read("README.md"));
// Keep deep links valid as the schema, modules and guide content change.
const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
const targets = new Set<string>();
for (const id of ids) {
	if (targets.has(id)) throw new Error("Duplicate docs anchor: #" + id);
	targets.add(id);
}
for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) {
	if (!targets.has(id)) throw new Error("Missing docs anchor: " + id);
}
const outputs: { path: string; content: string }[] = [
	{ path: join(ROOT, HEADLINE), content: threadMapSvg },
	{ path: CODEMODE_SVG_OUT, content: mapSvg },
	{ path: LLMS_OUT, content: llms },
	{ path: OUT, content: html },
];

function quoteProblems(): string[] {
	const out: string[] = [];
	const extractAuthorProse = (file: string, sections: string[]): { f: string; q: string }[] => {
		const md = read(file).replace(/\r\n/g, "\n");
		const res: { f: string; q: string }[] = [];
		if (file === "README.md") {
			const top = md.split(/^## /m)[0].replace(/^# Log\s+/, "").trim().split(/\n\n+/);
			const rest = top.slice(0, -1).join("\n\n").slice(readmeSummary(md).length).trim();
			for (const q of authorParts(rest)) if (q) res.push({ f: file, q });
		}
		for (const name of sections) {
			const part = md.split(/^## /m).find((s) => s.startsWith(name + "\n"));
			if (!part) continue;
			for (const p of part.slice(name.length).trim().split(/\n\n+/)) {
				const t = p.trim();
				if (!t || t.startsWith("<") || t.startsWith("![") || t.startsWith("- ") || t.startsWith("|") || t.startsWith("```") || t.startsWith("[")) continue;
				for (const q of authorParts(t)) res.push({ f: file, q });
			}
		}
		return res;
	};
	const items = [
		...extractAuthorProse("README.md", ["How it works", "Primitives"]),
		...extractAuthorProse("docs/Log.md", ["Rooms and threads", "History and memory", "Code Mode", "Work and decisions", "Configuration and extensions"]),
	];
	const aiBoilerplate =
		/\b(?:not competing networks|gives private network access|gives authorized programmatic access|owns the experience of working across threads|interfaces and substrate)\b/i;
	for (const f of ["README.md", "docs/Log.md", "docs/scoped-mcp.md", "docs/mcp-gateway.md", "docs/CONTRIBUTING.md"]) {
		const hit = aiBoilerplate.exec(read(f));
		if (hit) out.push(`${f}: contains removed AI-authored boilerplate "${hit[0]}"`);
	}
	if (!items.length) out.push("README.md and docs/Log.md: no canonical author prose left");
	// Reject visible blockquote / abridged excerpt chrome across docs sources and output.
	for (const f of ["README.md", "docs/Log.md"]) {
		if (/^> /m.test(read(f))) out.push(`${f}: remove > blockquote chrome; arrange author prose as ordinary paragraphs`);
	}
	if (html.includes("<blockquote") || html.includes("abridged excerpt") || html.includes("data-abridged")) {
		out.push("docs/index.html: remove blockquote and abridged-excerpt chrome");
	}
	const seen = new Map<string, string>();
	for (const { f, q } of items) {
		const { passage, error } = proseProvenance(q);
		if (error) out.push(`${f}: ${error}`);
		if (!passage) continue;
		if (seen.has(passage.id)) out.push(`${f}: canonical passage "${passage.id}" is used more than once across README.md and docs/Log.md`);
		seen.set(passage.id, f);
	}
	if (seen.has("mail-drop-question")) out.push("the redundant question excerpt mail-drop-question should stay omitted");
	if (seen.has("harmony-rexcel-artifacts-todos")) out.push("harmony-rexcel-artifacts-todos should stay omitted");
	// Self-test the provenance guard against ungrounded paraphrases, filler scaffolding, and ellipses.
	const rejects: [string, RegExp][] = [
		["Drop a message into the artifact thread.", /does not match any reviewed canonical passage/],
		["We have main chat corresponding to the overall room, if you will.", /conversational scaffolding "if you will"/],
		["Ideally all organs would be designed with orient, select, coordinate, adapt, record.", /conversational scaffolding "Ideally"/],
		["…rooms which can contain artifacts", /must not carry editorial ellipses/],
		["Context is an invented AI tagline with no source.", /does not match any reviewed canonical passage/],
	];
	for (const [q, want] of rejects) if (!want.test(proseProvenance(q).error ?? "")) out.push(`prose guard: accepted or misjudged ${JSON.stringify(q)} (want ${want})`);
	const firstSample = CANONICAL_PUBLIC_PASSAGES[0].edited ?? CANONICAL_PUBLIC_PASSAGES[0].original;
	if (proseProvenance(firstSample).error) out.push("prose guard: rejected a reviewed canonical passage");
	return out;
}

// README.md uses the SAME landscape thread-map.svg across all viewports (no portrait phone swap) and pairs docs/codemode-map.svg.
function readmeProblems(): string[] {
	const readme = read("README.md");
	const out: string[] = [];
	if (!readme.includes("web/src/components/teach/thread-map.svg")) out.push("README.md must render web/src/components/teach/thread-map.svg");
	if (readme.includes("thread-map-phone.svg")) out.push("README.md must use the landscape thread-map.svg on all viewports (no portrait phone swap)");
	for (const retired of ["PWA", "LogGPT", "LogClaude"]) {
		if (new RegExp(`\\b${retired}\\b`).test(threadMapSvg)) out.push(`${HEADLINE}: contains retired label "${retired}"`);
	}
	if (!threadMapSvg.includes("M420 280H280V140H0V0H420V280Z")) out.push(`${HEADLINE}: must use the official unmodified Earendil Pi mark`);
	if (!threadMapSvg.includes("https://www.superlogical.com/Icon@2x.webp") || !threadMapSvg.includes("<image href=\"data:image/webp;base64,")) out.push(`${HEADLINE}: must use the official Superlogical Rex icon`);
	if (!readme.includes("(docs/codemode-map.svg)")) out.push("README.md must render the generated docs/codemode-map.svg");
	if (readme.includes("·")) out.push("README.md must not use middot separator chains");
	return out;
}

// Every anchor other pages and old links point at stays: the sections, the viewpoints, the Code Mode sections, the
// pilot figures, every settings group (#cfg-*) and every module subsystem (#mod-*).
const REQUIRED_ANCHORS = [
	"introduction", "system-map", "quickstart", "architecture", "codemode", "activity", "models",
	"view-room-artifact", "view-thread-worker", "view-pi-vs-durable", "view-mcp-rex-tailscale",
	"codemode-context-boundary", "codemode-parallel", "codemode-sql", "codemode-system-one", "classify", "codemode-branch",
	"codemode-recursive", "codemode-replay", "codemode-pilot", "codemode-live-wiring", "pilot-whole", "pilot-codemode",
	...Object.keys(GROUPS).map((g) => "cfg-" + g),
	...SUBSYSTEMS.map((s) => "mod-" + s.id),
];
const anchorProblems = () => REQUIRED_ANCHORS.filter((id) => !targets.has(id)).map((id) => `docs/index.html: anchor #${id} is gone`);

// #system-map: both badges, external apps as delegated clients (never principals), no boilerplate, no middot.
function systemMapProblems(): string[] {
	const out: string[] = [];
	const sysMap = html.match(/<section id="system-map"[\s\S]*?<\/section>/)?.[0] ?? "";
	if (!sysMap) return ["docs/index.html: no #system-map section"];
	for (const w of ["implemented", "proposed", "delegated clients, never principals"]) if (!sysMap.includes(w)) out.push(`#system-map: no "${w}"`);
	if (/external (?:agent|app|client)s? (?:are|as) principals/i.test(sysMap)) out.push("#system-map: calls external clients principals (they are delegated clients)");
	for (const w of ["Modular capabilities", "Canonical provider-neutral map"]) if (sysMap.includes(w)) out.push(`#system-map: boilerplate "${w}"`);
	if (sysMap.includes("·")) out.push("#system-map: a middot");
	for (const c of CAPABILITIES) for (const v of [c.name, c.inputs, c.outputs, c.invariants]) if (v.includes("·")) out.push(`capability ${c.id}: a middot in ${JSON.stringify(v)}`);
	return out;
}

// No middot chains anywhere in the rendered docs but inside the verbatim quotes.
function middotProblems(): string[] {
	const out: string[] = [];
	const bare = html.replace(/<blockquote\b[\s\S]*?<\/blockquote>/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1>/g, "");
	for (const m of bare.matchAll(/.{0,40}\s·\s.{0,40}/g)) out.push(`docs/index.html: a middot chain: ${m[0].replace(/<[^>]+>/g, "")}`);
	return out;
}

// The figures' modules, followed through their relative imports: none may open a database, run a command (the Keychain
// is a command) or look at the home folder.
function privateReads(): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	// words: also the words of a Keychain read; off for capabilities.ts, whose rows describe the Keychain in prose.
	const visit = (file: string, words = true) => {
		if (seen.has(file)) return;
		seen.add(file);
		const src = readFileSync(file, "utf8");
		const bad = (words ? /["'](?:node:sqlite|bun:sqlite|node:child_process|child_process|node:os)["']|\bhomedir\(|\bprocess\.env\b|\bKeychain\b|\bsecurity find-/ : /["'](?:node:sqlite|bun:sqlite|node:child_process|child_process|node:os)["']|\bhomedir\(|\bprocess\.env\b/).exec(src.replace(/^\s*\/\/.*$/gm, ""));
		if (bad) out.push(`${relative(ROOT, file)}: ${bad[0]} (a docs module reads nothing private)`);
		for (const m of src.matchAll(/(?:from|import)\s*\(?\s*"(\.\.?\/[^"]+\.ts)"/g)) visit(resolve(file, "..", m[1]), words);
	};
	visit(join(ROOT, "scripts/docs/pilot.ts"));
	if (seen.size < 8) out.push(`scripts/docs/pilot.ts: only ${seen.size} modules followed; expected the teach scene and the js-dataflow pipeline`);
	visit(join(ROOT, "scripts/docs/llms.ts"));
	visit(join(ROOT, "scripts/docs/theme.ts"));
	visit(join(ROOT, "scripts/docs/icons.ts"));
	if (!seen.has(join(ROOT, "web/src/lib/visual-tokens.ts"))) out.push("scripts/docs/theme.ts: no longer compiles through web/src/lib/visual-tokens.ts");
	visit(join(ROOT, "scripts/docs/capabilities.ts"), false);
	return out;
}

if (check || preview) {
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	const againThreadMap = headlineSvg();
	const againMap = codemodeMapSvg(againThreadMap);
	const again = buildHtml(againThreadMap, againMap).replace(/[ \t]+$/gm, "");
	const problems = [
		...(sha(again) === sha(html) ? [] : ["docs/index.html: two builds differ (a clock, randomness or a private read crept in)"]),
		...(againMap === mapSvg ? [] : ["docs/codemode-map.svg: two builds differ"]),
		...(againThreadMap === threadMapSvg ? [] : [`${HEADLINE}: two builds differ`]),
		...(html.includes(svg(mapSvg)) ? [] : ["docs/index.html: must embed the generated docs/codemode-map.svg"]),
		...(outputs.map((o) => relative(ROOT, o.path)).sort().join() === [...GENERATED_DOCS].sort().join() ? [] : ["scripts/docs/inputs.ts: GENERATED_DOCS must list every file this build writes"]),
		...llmsProblems(llms, (file) => (existsSync(join(ROOT, file)) ? read(file) : undefined)),
		...(existsSync(NO_HOME) ? [`${relative(ROOT, NO_HOME)} exists: something tried to write a home folder during the docs build`] : []),
		...privateReads(),
		...quoteProblems(),
		...readmeProblems(),
		...anchorProblems(),
		...systemMapProblems(),
		...middotProblems(),
		...verifyCapabilities(ROOT),
		...verifyFigures(html, docsCss(), { teach: TEACH_FIGURES, circuits: CIRCUIT_FIGS }, mapSvg, threadMapSvg),
	];
	for (const p of problems) console.error(`docs check: ${p}`);
	if (problems.length) process.exitCode = 1;
	else if (preview) {
		// Snapshot the exact bytes we validated. Never touch the checkout or reuse an earlier preview.
		const dir = mkdtempSync(join(tmpdir(), "log-docs-"));
		const page = join(dir, "index.html");
		writeFileSync(join(dir, "codemode-map.svg"), mapSvg);
		writeFileSync(join(dir, "llms.txt"), llms);
		writeFileSync(join(dir, "thread-map.svg"), threadMapSvg);
		writeFileSync(page, html);
		console.log(JSON.stringify({
			started, ready: new Date(), url: pathToFileURL(page).href, sha256: sha(html),
		}));
	} else
		console.log(
			`docs check: deterministic (sha256 ${sha(html).slice(0, 12)}), no private reads, quotes faithful, ${REQUIRED_ANCHORS.length} anchors, ` +
				`${TEACH_FIGURES.length} teach and ${CIRCUIT_FIGS.length} circuit figures verified`,
		);
}
if (!preview) for (const out of outputs) {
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
