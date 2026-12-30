#!/usr/bin/env bun
// Generates `docs/index.html` directly from live code, config schema, and module docstrings.
// Narrative passages come from README.md and docs/Log.md. Operational guides select reviewed Markdown sections through publication-data.ts.
// Keep the private history outside the repo. Headings, navigation and reference data are separate.
// Generated contracts and inventories come from these sources:
//   - Settings Reference: `server/config.ts` (GROUPS, SCHEMA, PLUGIN_OPTIONS)
//   - Models & Workers:   `harness/model-catalog.ts` (MODELS, WORKER_MODELS)
//   - Module reference:   stable web TypeScript compiler over public production sources
//   - Thread diagram:     `web/src/components/teach/thread-map.svg`, compiled from thread-map.template.svg
//   - Colors and fonts:   `scripts/docs/theme.ts`, for the page and both generated pictures; code colors from
//                         web/src/index.css (`scripts/docs/highlight.ts`); icons from `scripts/docs/icons.ts`
//   - Capabilities:       `scripts/docs/capabilities.ts` (the #system-map table, each row grounded in live code; the
//                         rows themselves are data in capabilities-data.ts)
//   - Figures:            `scripts/docs/pilot.ts`: How Log works' graphs (web/src/components/teach/graphs.ts) through
//                         teach/scene.ts for #system-map and the #architecture viewpoints, and synthetic Code Mode
//                         scripts through the real web/src/lib/js-dataflow.ts for #introduction, #codemode and
//                         docs/thread-overview.svg (README and introduction) and docs/codemode-map.svg (Code Mode guide)
//   - docs/llms.txt:      `scripts/docs/llms.ts` (README.md's first sentence and an allowlist of public markdown, data in
//                         publication-data.ts)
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
//                                       docs/llms.txt keeps its format, allowlist and privacy rules (llmsProblems);
//                                       the docs data modules stay data only and type-check (docsDataProblems)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, readFileSync, writeFileSync } from "node:fs";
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
const { modules: vocabulary } = await import("../web/src/lib/vocabulary.ts");
const { configReference, fileReference, httpRoutes, meshReference, renderRouteIndex } = await import("./docs/http.ts");
const { compileReference, typeErrors } = await import("./docs/module-reference.ts");
const { DOCS_DATA, docsDataProblem, GENERATED_DOCS, isModule, matchesDocsInput, SUBSYSTEMS, moduleAliases } = await import("./docs/inputs.ts");
const { codeLines, highlightJs, syntaxCss } = await import("./docs/highlight.ts");
const { icon, iconCss } = await import("./docs/icons.ts");
const { PUBLICATION } = await import("./docs/publication-data.ts");
const { renderGuide, guideLink, composePages } = await import("./docs/guides.ts");
const { compileHeadlineSvg, diagramRolesCss, docsThemeCss, presetExampleProblems, PROFILE } = await import("./docs/theme.ts");
const { codemodeMapProblems, fileVersionsSvg } = await import("./docs/codemode-map.ts");
const OUT = join(ROOT, "docs", "index.html");
const THREAD_OVERVIEW_OUT = join(ROOT, "docs", "thread-overview.svg");
const CODEMODE_SVG_OUT = join(ROOT, "docs", "codemode-map.svg");
const LLMS_OUT = join(ROOT, "docs", "llms.txt");
const HEADLINE = "web/src/components/teach/thread-map.svg";
const HEADLINE_TEMPLATE = "web/src/components/teach/thread-map.template.svg";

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

// Read tracked paths only. Local scratch modules, private instances and symlinks are not compiler inputs.
function publicModules() {
	const files = new Map<string, string>();
	const tracked = execFileSync("git", ["-C", ROOT, "ls-files", "--cached", "-z"], { encoding: "utf8" });
	for (const path of tracked.split("\0").filter(isModule).sort()) {
		const file = join(ROOT, path);
		if (!existsSync(file)) continue;
		if (realpathSync(file) !== join(realpathSync(ROOT), path) || !matchesDocsInput(path)) throw new Error("Unsafe or unwatched module: " + path);
		files.set(path, readFileSync(file, "utf8"));
	}
	const refs = compileReference(files);
	return { refs, routes: httpRoutes(files, refs) };
}

const repo = "https://github.com/mcembalest/log";
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const svg = (source: string) => "data:image/svg+xml;base64," + Buffer.from(source).toString("base64");
const logo = svg(read("web/public/log.svg"));
// Both compiled in memory, so a preview shows them without writing the checkout.
const profile = { public: PROFILE }[PUBLICATION.profile];
if (!profile) throw Error("Unknown publication profile");
const headlineSvg = () => compileHeadlineSvg(read(HEADLINE_TEMPLATE), profile);
const docsCss = () => docsThemeCss(profile) + diagramRolesCss() + iconCss() + read("scripts/docs/style.css") + syntaxCss(read("web/src/index.css"));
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
const buildHtml = (threadMapSvg: string, mapSvg: string, overviewSvg: string): string => {
	const groups = Object.keys(GROUPS) as (keyof typeof GROUPS)[];
	const entries = Object.entries(SCHEMA);
	const { refs, routes } = publicModules();
	const systems = SUBSYSTEMS.map(s => ({ ...s, modules: refs.filter(m => m.path.startsWith(s.dir + "/") || (s.id === "server" && m.path === "log.ts")) }));
	if (systems.flatMap(s => s.modules).length !== refs.length || !refs.some(m => m.path === "log.ts")) throw new Error("Incomplete module coverage");
	CIRCUIT_FIGS.length = 0;
	const knownAnchors = new Set<string>([
		"introduction",
		"system-map",
		"mcp",
		...PUBLICATION.guides.map(g => g.id),
		"quickstart",
		"running-your-own",
		"history-memory-library",
		"api-reference",
		"http-reference",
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
	const chapter = (group: string, id: string, body: string, file: string) =>
		page(group, id, [...PUBLICATION.chapters, ...PUBLICATION.sections].find(c => c.id === id)!.title, body, file);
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
		modules = "Reference";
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
	const [configLead, pluginsLead] = paragraphs(design, "Configuration and extensions");
	const openingAndDiagram = readme
		.split(/^## /m)[0]
		.replace(/^# Log\s+/, "")
		.trim()
		.split(/\n\n+/);
	const diagram = openingAndDiagram.pop();
	const intro = readmeSummary(readme);
	if (/\b(?:I|my|me|myself)\b/.test(intro)) throw new Error("README introduction must not use first-person conversation");
	const [goal] = paragraphs(design, "Introduction");
	const alt = required(
		diagram?.match(/^!\[(.+)\]\(web\/src\/components\/teach\/thread-map\.svg\)$/)?.[1]
			?? diagram?.match(/<img\s+[^>]*alt="([^"]+)"[^>]*src="web\/src\/components\/teach\/thread-map\.svg"/)?.[1]
			?? diagram?.match(/<img\s+[^>]*src="web\/src\/components\/teach\/thread-map\.svg"[^>]*alt="([^"]+)"/)?.[1],
		"README thread map",
	);
	const map = `<figure class="hero-figure"><img alt="${esc(alt)}" src="${svg(threadMapSvg)}"></figure>`;
	// Drawn inline in the page's diagram roles (theme.ts diagramRolesCss), so it takes the page's light or dark scheme and the
	// same frame, surfaces, control order and code colors as the circuit figures under it. docs/codemode-map.svg is the
	// same drawing in literal colors, for use outside the page.
	const codemodeMap = `<figure class="hero-figure" data-diagram="codemode-map" data-roles="diagram">${mapInline}</figure>`;
	const overviewAlt = required(readme.match(/^!\[(.+)\]\(docs\/thread-overview\.svg\)$/m)?.[1], "README thread overview");
	const overview = `<figure class="hero-figure" data-diagram="thread-overview"><img alt="${esc(overviewAlt)}" src="${svg(overviewSvg)}"></figure>`;
	const [rooms, workerLead] = paragraphs(readme, "How it works");
	const [codeIntro, ...codeBody] = paragraphs(design, "Code Mode");
	required(codeIntro, "docs/Log.md — opening paragraph under ## Code Mode");
	if (!codeBody.length) throw new Error("Expected follow-up prose paragraph in docs/Log.md under ## Code Mode");
	const [roomsOuter, roomsSingle, fileDevelopment, roomsMail] = paragraphs(design, "Folders and threads");
	const goalProse = paragraphs(design, "Work and decisions");
	const [access, accounts, permissions] = paragraphs(design, "Connecting accounts and devices");
	const [historyLead, workingMemory, library] = paragraphs(design, "History and memory");
	const [workerParallel] = paragraphs(design, "Workers and the multiplexer");
	required(roomsOuter, "docs/Log.md — room hierarchy");
	required(roomsSingle, "docs/Log.md — artifact scope");
	required(roomsMail, "docs/Log.md — thread communication");
	required(workerLead, "README.md — workers");
	const deepFig = (summary: string, inner: string, id?: string) =>
		`<details class="deep-figure"${id ? ` id="${esc(id)}"` : ""}><summary>${esc(summary)}</summary>${inner}</details>`;
	const capabilityOutput = (id: string) => required(CAPABILITIES.find(c => c.id === id)?.outputs, "Capability " + id);
	const figures = {
		headline: map, overview, codemode: codemodeMap,
		versions: `<a class="file-versions" data-roles="diagram" href="#files-artifacts" aria-label="${esc(overviewAlt.split(",")[0])}">${fileVersionsSvg()}</a>`,
		todos: teachFigure(teachFig.todos, "todos", repo, capabilityOutput("memory-todos")),
		usage: heading("usage", "Usage") + teachFigure(teachFig.usage, "usage", repo, capabilityOutput("usage")),
	};
	const figure = (id: string, index = 0) => {
		const name = [...PUBLICATION.chapters, ...PUBLICATION.sections].find(c => c.id === id)?.figures?.[index];
		return name ? figures[name] : "";
	};

	const quick = section(readme, "Quickstart");
	const setup = required(quick.match(/`{3}sh\n([^]*?)`{3}/)?.[1], "README quickstart");
	const linked = (line: string) => inline(line).replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
	const steps = (source: string) => source.split(/\n\n+/).map(part => {
		const code = /^`{3}(sh|json)\n([^]*?)\n`{3}$/.exec(part.trim());
		return code ? block(code[1] === "sh" ? "Terminal" : "JSON", code[2]) : `<p>${linked(part.trim())}</p>`;
	}).join("\n");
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
				return `<a href="${esc(guideLink(path))}">${label}</a>`;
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
	chapter(
		start,
		"introduction",
		`
 ${prose(goal, true)}
 <div id="workspace">
 ${prose(rooms)}
 ${figure("introduction")}
 </div>
 ${heading("quickstart", "Quickstart")}
 ${steps(quick.split("```sh")[0].trim())}
 <span id="install"></span>
 ${block("Terminal", setup)}
 <p id="open">${linked(quick.split("```").at(-1)!.trim())}</p>
 ${figure("introduction", 1)}
 ${related('<a href="#prebuilt-setup">Prebuilt setup</a>', '<a href="#instances">Private instances</a>')}
 <span id="primitives"></span>`,
		"README.md",
	);
	chapter(
		start,
		"running-your-own",
		`
 ${prose(access, true)}
 ${heading("runtime", "Connecting devices")}
 <p>Start Log on the host where its histories are stored. A phone, laptop or desktop can open the same instance over a private connection. See the <a href="#quickstart">quickstart</a>.</p>
 ${heading("connect-a-model-account", "Connect a model account")}
 ${steps(section(design, "Connect a model account"))}
 ${heading("set-up-private-access", "Set up private access")}
 ${steps(section(design, "Set up private access"))}
 ${deepFig(
		"Network and service diagrams",
		`<span id="view-mcp-rex-tailscale"></span>` +
			teachFigure(teachFig["services-in"], "services-in", repo, "Localhost or private Tailscale Serve to Log’s web server, with isolated embed frames.") +
			teachFigure(teachFig["services-up"], "services-up", repo, "Health checks and an optional watchdog."),
	)}
 ${heading("connecting-ai-clients", "Connecting AI clients")}
 <p><a href="#mcp-setup">Set up MCP</a>. The MCP endpoint is separate from the web interface. A vendor cloud does not acquire access to a private network merely because one of your devices is on it.</p>
 ${heading("accounts", "Accounts, models and billing")}
 ${prose(accounts)}
 ${related(`<a href="#account-routing">Account routing</a>`, `<a href="#cfg-threads">Thread configuration</a>`, `<a href="#cfg-workers">Worker configuration</a>`)}
 ${heading("permissions", "Permissions")}
 ${prose(permissions)}
 ${related(`<a href="#mcp-grants">MCP grants</a>`, `<a href="#mcp-reference">MCP tools</a>`)}
 ${heading("thread-models", "Thread models")}
 ${related(`<a href="#threads.model">Thread model settings</a>`, `<a href="#cfg-backup">${esc(GROUPS.backup.label)}</a>`)}
 <table data-group="thread"><thead><tr><th>Alias</th><th>Provider</th><th>Model ID</th></tr></thead><tbody>${threadModelRows}</tbody></table>
 ${deepFig("Runtime reference", (runtimeLead ? `<p>${esc(runtimeLead)}</p>` : "") + `<table><tbody>${runtime}</tbody></table>`)}
 ${source("docs/Log.md")}`,
		"README.md",
	);
	chapter(
		guides,
		"architecture",
		`
 ${heading("main-chat", "Main chat")}
 ${prose(roomsOuter)}
 ${heading("thread-map", "Communication between threads")}
 ${prose(roomsMail)}
 <span id="activity"></span>
 ${heading("decisions", "Todos and progress")}
 ${goalProse.map((text) => prose(text)).join("\n")}
 ${figure("architecture")}
 ${deepFig("Activity settings", `<p>${esc(sanitizeDoc(GROUPS.activity.help))}</p>` + related('<a href="#activity.mutedRooms">activity.mutedRooms</a>', '<a href="#activity.mutedThreads">activity.mutedThreads</a>'), "mute")}
 ${figure("architecture", 1)}
 ${related('<a href="#cap-topos-mesh">Topos</a>', '<a href="#cap-usage">Usage</a>', '<a href="#system-map">System map</a>', '<a href="#mod-todos">Todos &amp; Gates</a>', '<a href="#mod-memory">Memory &amp; Standing</a>')}`,
		"docs/Log.md",
	);
	chapter(
		guides,
		"history-memory-library",
		`
 ${heading("history", "Durable history")}
 ${prose(historyLead, true)}
 ${heading("active-context", "Active context and memory")}
 ${prose(workingMemory)}
 <span id="view-pi-vs-durable"></span>
 ${teachFigure(teachFig.message, "message", repo, "Durable turn execution: recall, tools, mail, and streamed reply over log.sqlite.")}
 ${deepFig("What enters a turn from log.sqlite", teachFigure(teachFig.memory, "memory", repo, "Rows of log.sqlite assembled into each turn and updated by the thread."))}
 ${heading("standing-rules", "Standing rules")}
 <p><a href="#memory/standing.ts">Standing instructions</a> keep the user's words through compaction. Each thread also tracks <a href="#memory/keys.ts">promises, waits and constraints</a> alongside its <a href="#memory/history.ts">history</a> and Todos.</p>
 ${heading("memory-topics", "Memory topics")}
 <p>Log keeps each version of a <a href="#memory/memtable.ts">memory topic</a> in SQLite. A <code>.md</code> path identifies a topic. <a href="#memory/pins.ts">Pins</a> bring topics into context in order, up to the pin budget. A pin can apply everywhere or to a folder and its descendants.</p>
 ${related('<a href="#memory/recall.ts">Recall</a>', '<a href="#mod-memory">Memory &amp; Standing</a>', '<a href="#codemode">Code Mode</a>')}`,
		"docs/Log.md",
	);
	chapter(
		guides,
		"codemode",
		`
 ${prose(codeIntro, true)}
 ${codeBody.map((text) => prose(text)).join("\n")}
 ${figure("codemode")}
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
			(CIRCUIT_FIGS.push({ id: "pilot-codemode", spec: CIRCUITS.pilot }), codemodeFigure(repo)),
	)}
 ${source("harness/codemode.ts")}
 ${related(`<a href="#cfg-codemode">${esc(GROUPS.codemode.label)}</a>`, `<a href="#web/src/components/Codemode.tsx">Codemode.tsx</a>`)}`,
		"scripts/docs/pilot.ts",
	);
	chapter(
		guides,
		"files-folders",
		`
 ${heading("rooms", "Threads and folders")}
 ${prose(roomsSingle)}
 <span id="view-room-artifact"></span>
 ${heading("files-artifacts", "Files and their development")}
 ${prose(fileDevelopment)}
 ${figure("files-folders")}
 ${teachFigure(teachFig.artifacts, "artifacts", repo, "A file has one home folder, one thread and a history of versions. Other folders can reference the same file.")}
 ${heading("file-sharing", "Public sharing")}
 <p>With <a href="#plugin-sharing">sharing</a> installed, you can publish a file version. Use <strong>Sync live version</strong> to update the same URL. Enabling a link preview makes the title and image public.</p>
 ${heading("library", vocabulary.library.title)}
 ${prose(library)}
 <p>The Library catalogues outside reading material such as books, articles, project documentation and historical scans.</p>
 ${related(`<a href="#library/reading.ts">Reading</a>`, `<a href="#mod-${vocabulary.library.id}">${esc(vocabulary.library.title)}</a>`)}`,
		"docs/Log.md",
	);
	chapter(
		guides,
		"models",
		`
 ${heading("rex", "Rex")}
 ${prose(workerLead, true)}
 ${related('<a href="#workers/runner.ts">Worker runner</a>', '<a href="#worker-jobs">Worker jobs</a>')}
 <span id="view-thread-worker"></span>
 ${heading("worker-start", "Starting and steering workers")}
 ${teachFigure(teachFig.workers, "workers", repo, "A thread can delegate work to a worker. The job record keeps its result. Landing a branch is a separate step.")}
 ${heading("worker-parallel", "Parallel and dependent work")}
 ${prose(workerParallel)}
 ${heading("worker-results", "Results and verification")}
 ${deepFig("Worker lifecycle step by step", teachFigure(teachFig.job, "job", repo, "A contained Claude job started with rexcel run, with a completion note and an explicit landing step."))}
 ${related(`<a href="#worker-jobs">Direct worker jobs</a>`, `<a href="#mcp-job_submit">Start a worker through MCP</a>`, `<a href="#mcp-job_receipt">Read its receipt</a>`)}
 ${heading("worker-models", "Choosing worker models")}
 ${related(`<a href="#cfg-workers">${esc(GROUPS.workers.label)}</a>`, `<a href="#cfg-nightly">${esc(GROUPS.nightly.label)}</a>`)}
 <table data-group="worker"><thead><tr><th>ID</th><th>Name</th><th>Harness</th><th>Accounts</th></tr></thead><tbody>${workerModelRows}</tbody></table>
 ${source("harness/drivers.ts")}`,
		"harness/model-catalog.ts",
	);
	const pluginContracts = refs.find(m => m.path === "server/plugins.ts")!.declarations
		.filter(d => d.exported && d.members?.length)
		.map(d => heading("plugin-contract-" + d.name, d.name) + block("TypeScript", d.members!.map(m => m.signature).join("\n")));
	chapter(
		guides,
		"plugins",
		`
 ${prose(pluginsLead, true)}
 ${related('<a href="#private-plugins">Private plugins</a>', '<a href="#mcp-listener">MCP listener</a>', '<a href="#server/plugins.ts">Plugin contracts</a>')}
 ${heading("plugin-options", "Plugin options")}
 <p class="prose"><a href="#system.plugins"><code>system.plugins</code></a>: ${esc(sanitizeDoc(SCHEMA["system.plugins"].help))}</p>
 <table data-group="plugin"><thead><tr><th>Plugin ID</th><th>Surface</th></tr></thead><tbody>${pluginRows}</tbody></table>
 <p>These are configuration options. Availability depends on which plugins the instance registers.</p>
 ${pluginContracts.join("\n")}`,
		"server/plugins.ts",
	);
	chapter(
		config,
		"config-reference",
		`
 ${prose(configLead, true)}
 ${related('<a href="#plugins">Plugins</a>', '<a href="#config-ir">ConfigIR and live patches</a>', '<a href="#account-routing">Account routing</a>', '<a href="#instance-releases">Releases and rollback</a>')}
 ${heading("manage", "Editing configuration and restoring versions")}
 ${block("Terminal", "bun server/config.ts export > my.json\nbun server/config.ts apply my.json")}
 <p><code>bun server/config.ts rollback &lt;generation&gt;</code></p>
 ${heading("settings", "Settings by group")}
 <p>Log has ${entries.length} settings, grouped by purpose.</p>
 <div class="links">${groups.map((g) => `<a href="#cfg-${g}">${esc(GROUPS[g].label)}<span>${esc(sanitizeDoc(GROUPS[g].help))}</span></a>`).join("")}</div>`,
		"server/config.ts",
	);
	chapter(
		modules,
		"api-reference",
		`
 <div class="links"><a href="#http-reference">HTTP API<span>${routes.length} indexed routes</span></a><a href="#codemode-reference">Native thread and Code Mode tools<span>${nativeTools.length} definitions</span></a><a href="#module-reference">Module reference<span>${count} modules and their declarations</span></a></div>
 ${related('<a href="#system-map">System map</a>', '<a href="#log.ts">Server entrypoint</a>', '<a href="#mcp">MCP</a>', '<a href="#settings">Configuration schema</a>')}`,
		"log.ts",
	);
	chapter(modules, "mcp", `
 <div class="links">${PUBLICATION.guides.filter(g => g.source.startsWith("mcp-") || g.source === "scoped-mcp").map(g =>
		`<a href="#${g.id}">${esc(g.title)}</a>`).join("")}<a href="#mcp-reference">Tool reference<span>${mcpTools.size} tools</span></a></div>
 ${related('<a href="#mcp-grants">Grants and permissions</a>', '<a href="#mcp-job-events">Worker status polling</a>', '<a href="#worker-admission">Conditional admission</a>')}
 ${heading("mcp-profiles", "Tools by grant")}
 <p>These examples come from discovery with synthetic grants. Check <code>tools/list</code> on the connected client for its current tools.</p>
 ${mcpProfiles.map(({ label, tools }) => deepFig(esc(label) + " (" + tools.length + ")",
		related(...tools.map(t => `<a href="#mcp-${esc(t.name)}"><code>${esc(t.name)}</code></a>`)))).join("")}`, "docs/scoped-mcp.md");
	for (const guide of PUBLICATION.guides) {
		const file = "docs/" + guide.source + ".md";
		page(guides, guide.id, guide.title, renderGuide(guide, read(file), new Set(mcpTools.keys())), file);
	}
	page(
		modules,
		"mcp-reference",
		"MCP tools",
		`
 <p class="lead">${mcpTools.size} tools from SDK discovery under synthetic grants</p>
 <p>Existing tool and route identifiers retain <code>room</code> for folders and <code>artifact</code> for versioned Log files; these names remain stable for clients.</p>
 <p>Availability depends on the authenticated grant and enabled features. These input schemas are emitted by <code>tools/list</code>; additional authorization and cross-field validation run on the server. Result schemas appear only where declared.</p>
 ${related(`<a href="#mcp-setup">Setup, permissions and events</a>`)}
 ${mcpReference}
 ${source("server/scoped-mcp.ts")}`,
		"server/scoped-mcp.ts",
	);
	const contracts = new Map<string, string>();
	const contract = (id: string, pair: string) => {
		contracts.set(pair, id);
		return heading(id, pair);
	};
	const http = meshReference(refs);
	const cfg = configReference(refs);
	const file = fileReference(refs);
	page(
		modules,
		"http-reference",
		"HTTP API",
		`
 <p class="lead"><a href="#http-routes">Browse all ${routes.length} core routes</a> or read the response contracts for configuration, files and Mesh.</p>
 <p>The reads below take no body. Access follows the web server’s network boundary. Scoped MCP grants do not filter these responses. Treat paths, account labels and history as private.</p>
 ${contract("http-config", cfg.method + " " + cfg.view)}
 <p><code>200 application/json</code> returns current settings and up to ${cfg.generations} recent generations. Compare <code>sync.desired</code> with <code>sync.applied</code> and check <code>sync.pendingRestart</code>. The model picker can refresh account metadata.</p>
 <details><summary>Settings and sync state</summary>${block("Response", cfg.viewType)}</details>
 ${contract("http-config-file", cfg.method + " " + cfg.file)}
 <p><code>200 application/json</code> exports live settings that differ from defaults. Append <code>?${cfg.full.join("=")}</code> to include defaults or <code>?${cfg.omitSource.join("=")}</code> to omit <code>$ir</code>. Use <code>?${cfg.full.join("=")}&amp;${cfg.omitSource.join("=")}</code> for a complete settings object without metadata.</p>
 <p>The settings view calls this metadata <code>ir</code>. Reading it can execute the configured source module. Check <code>errors</code> before interpreting <code>drift</code>, which compares authored values with live overrides. Neither read applies or bakes changes.</p>
 ${block("Export", cfg.fileType)}
 <details><summary>Source, constraints and drift</summary>${block("ConfigIR metadata", cfg.sourceTypes)}</details>
 ${contract("http-config-evidence", cfg.method + " " + cfg.evidence)}
 <p><code>200 application/json</code> returns viewport, usage and stalled-work summaries with proposed settings. <code>?${cfg.window.param}=${cfg.window.default}</code> selects the default window. Log rounds values of at least one to the nearest day and caps them at ${cfg.window.max}. Smaller or nonnumeric values use the default.</p>
 <details><summary>Evidence and proposals</summary>${block("Response", cfg.evidenceType)}</details>
 ${related('<a href="#settings">Settings schema</a>', '<a href="#server/config-api.ts">Configuration handler</a>', '<a href="#server/define-log.ts">Source evaluation</a>')}
 ${contract("http-file-path", file.method + " " + file.base + "/" + file.byPath)}
 <p>Pass a URL-encoded absolute path in <code>?${file.path}=</code> to find an indexed file. The index follows edits asynchronously. Its <code>id</code> and <code>thread_id</code> are the same. A blank path returns <code>400</code> and an unknown path returns <code>404</code>.</p>
 <details><summary>File and thread ID</summary>${block("Response", file.lookupType)}</details>
 ${contract("http-file-versions", file.method + " " + file.base + "/{id}/" + file.versions)}
 <p><code>200 application/json</code> returns a <code>FileVersion[]</code> in creation order without source text. Use <code>n</code> to select a version and <code>who</code> for the writer’s display name. Both file reads by ID return <code>404</code> for an unknown file.</p>
 ${block("Version metadata", file.versionType)}
 ${contract("http-file", file.method + " " + file.base + "/{id}")}
 <p>Omit <code>?${file.version}=</code> for the latest source. With <code>?${file.version}=1</code>, <code>n</code>, <code>source</code>, <code>message</code> and <code>at</code> describe the first version. The title and <code>version</code> still describe the current file. A positive version number outside the history returns <code>404</code>. Zero and nonnumeric values select the latest source.</p>
 ${block("Response", file.readType)}
 ${related('<a href="#files/files.ts">File handler</a>', '<a href="#files/docs.ts">Stored versions</a>')}
 ${contract("http-mesh-snapshot", http.method + " " + http.snapshot)}
 <p><code>200 application/json</code> returns the current topology and up to ${http.recent} recent events, oldest first. The event list can be incomplete if history is unavailable.</p>
 ${block("Response", http.snapshotType)}
 <details><summary>Accounts, devices and clients</summary>${block("Related types", http.metadataTypes)}</details>
 ${contract("http-mesh-stream", http.method + " " + http.stream)}
 <p><code>200 text/event-stream</code> sends JSON in each <code>data:</code> frame. Each connection starts with a new snapshot. Reconnects do not resume from <code>Last-Event-ID</code>.</p>
 ${block("First frame, then updates", `{ type: "${http.initial}" } & MeshSnapshot\n{ type: "${http.update}", event: MeshEvent }`)}
 <p>Ignore keepalive comments every ${http.heartbeatMs / 1000} seconds. Live updates can lack an <code>entryId</code>. <code>lastEntryId</code> records the highest entry ID observed at snapshot time.</p>
 ${block("Events", http.eventTypes)}
 ${related('<a href="#server/mesh-stream.ts">Handler and types</a>', '<a href="#server/origin.ts">Web access rules</a>')}
 ${heading("http-routes", "Route index")}
 ${renderRouteIndex(routes, contracts)}`,
		"log.ts",
	);
	page(
		modules,
		"codemode-reference",
		"Native thread and Code Mode tools",
		`
 <p class="lead">${nativeTools.length} built-in tool definitions</p>
 <p>Defined by Log and Pi Durable; a thread's available tools vary with its harness, policy, and installed plugins. These are native tool schemas, not MCP or HTTP endpoints.</p>
 ${related(`<a href="#codemode">Code Mode</a>`, `<a href="#harness/core-tools.ts">Core tools</a>`)}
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
		"Module reference",
		`<p class="lead">${count} modules across ${systems.length} subsystems. Search by file, component, declaration or member.</p>
 <div class="links">${systems.map(s => `<a href="#mod-${s.id}">${esc(s.title)}<span>${s.modules.length} modules in <code>${esc(s.dir)}/</code></span></a>`).join("")}</div>
 <h2 id="module-coverage">Coverage</h2>
 <p>The reference includes <a href="#log.ts">log.ts</a> and tracked TypeScript, TSX and MJS in the directories above, including nested folders. It excludes tests, fixtures, stories, declarations, build output, dependencies and the two Teach build helpers. Scripts, demos, Vite configuration, specifications, private installations and other languages are outside this reference.</p>
 <p>TypeScript 5.8.3 reads top-level declarations and local links. Inferred signatures use project sources, standard libraries and React types. External package types may be unresolved. An ellipsis marks an abbreviated type. Descriptions come from short JSDoc comments. Private fields and implementation bodies are omitted.</p>`,
	);
	for (const s of systems) {
		page(modules, "mod-" + s.id, s.title,
			`<p class="lead"><a href="#module-reference">Module reference</a> / ${s.modules.length} files</p>
 <div class="module-list">${s.modules.map(m => {
				const exposed = m.declarations.filter(d => d.exported);
				const examples = [...new Set(exposed.map(d => d.name === "*" ? d.target ?? d.signature : d.name))].slice(0, 4);
				return `<a id="${m.path}" href="#${m.path}" aria-expanded="false"><code>${m.path}</code><span>${examples.length ? examples.map(esc).join(", ") : "Internal module"}${exposed.length > examples.length ? " …" : ""}</span></a>`;
			}).join("")}</div>`, s.dir);
	}
	// Standalone file previews work offline. Each inert record is parsed only on navigation.
	const data = refs.map(m => {
		const item = (d: typeof m.declarations[number] | import("./docs/module-reference.ts").Member) =>
			[d.name, d.signature, d.note || "", d.inferred ? 1 : 0];
		const entries = m.declarations.map(d => [...item(d), d.kind, d.exported ? 1 : 0, d.members?.map(item), d.target]);
		const payload = JSON.stringify([entries, m.imports, m.reexports]).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
		return `<script type="application/json" data-module="${m.path}">${payload}</script>`;
	}).join("\n");
	const roots = composePages(pages);
	const nav = PUBLICATION.chapters.map(p => `<a href="#${esc(p.id)}">${esc(p.title)}</a>`).join("\n");
	const bodies = roots
		.map(
			(p, i) => `<section id="${p.id}" data-file="${p.file}" data-group="${p.group}"${i ? " hidden" : ""}>
 <h1 tabindex="-1">${esc(p.title)}</h1>
 ${p.body}
 <footer>${i ? `<a href="#${roots[i - 1].id}">${icon("arrow-left")}${esc(roots[i - 1].title)}</a>` : ""}
 ${roots[i + 1] ? `<a class="next" href="#${roots[i + 1].id}">${esc(roots[i + 1].title)}${icon("arrow-right")}</a>` : ""}</footer></section>`,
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
${data}
<script type="application/json" id="module-aliases">${JSON.stringify(moduleAliases(refs.map(m => m.path)))}</script>
<script>${read("scripts/docs/client.js")}</script></body></html>
`;
};

// ---- --check: every invariant the docs keep, here rather than in a separate test file ----

// Narrative paragraphs are reviewed before publication. Prefer subtractive edits of author passages;
// explicit reader-facing connective prose explains verified behaviour where an excerpt would be unclear.
// Each passage is used at most once, without dialogue scaffolding or visible quote chrome.
interface CanonicalPassage {
	id: string;
	/** Reviewed explanatory text, rather than a verbatim author-derived edit. */
	editorial?: boolean;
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
	{ id: "long-term-goals", original: "Work on long-term goals in a consistent multi-threaded system with clients across devices and accounts." },
	{ id: "file-development", editorial: true, original: "A file’s location and its thread are independent. Log can store a file’s contents in its database or link the file to a text file on disk. Its thread follows the development of the file through its versions. Library files can be kept as reference material without a thread." },
	{ id: "home-rooms", editorial: true, original: "Main chat is the starting point." },
	{ id: "worker-model-harness-plan", original: "Workers are different from threads though, and both are driven by a model + harness (eg claude code va agy vs pi) + plan (eg pro vs api key), these selections need to be done intelligently and cleanly and compactly", edited: "Workers are different from threads, and both are driven by a model + harness + plan.", requiredQualifiers: ["different from threads", "model + harness + plan"] },
	{ id: "access", editorial: true, original: "The same Log can be accessed from different devices through its web interface, or by AI clients through MCP. Tailscale can connect devices privately to the Log host." },
	{ id: "accounts", editorial: true, original: "Models and harnesses determine how agents run; accounts and payers determine what access and billing are available. Automatic recovery checks the authorized route before switching." },
	{ id: "permissions", editorial: true, original: "With an owner grant, MCP clients can address threads and control workers directly. Scoped grants limit other clients to particular threads and actions." },
	{ id: "thread-messages", editorial: true, original: "Threads can send messages to each other. A message can wake a thread or wait for its next turn." },
	{ id: "history-independent", editorial: true, original: "The history persists independently of the agent working with it: solid history, liquid agent." },
	{ id: "library", editorial: true, original: "The library keeps reference material available to the threads that need it." },
	{ id: "todos", editorial: true, original: "Todos track the work and decisions associated with threads." },
	{ id: "worker-delegation", editorial: true, original: "A thread can delegate work without losing focus on its own goals. The multiplexer runs work across available machines, with results recorded against the originating work." },
	{ id: "worker-parallel", editorial: true, original: "Workers can run in parallel or wait for the results of other workers. Their model, account and execution host can be chosen separately." },
	{ id: "config-plugins", editorial: true, original: "Configuration defines how an instance runs, independently of its stored history. Plugins extend what Log can do; configuration determines which extensions are enabled." },
	{
		id: "history-selectivity",
		original: "which is more of a passive and accurate historical capture, because organizing the stuff we care about on disk is something more active and selective",
		edited: "Historical capture is passive and accurate; organizing what matters on disk is more active and selective.",
		requiredQualifiers: ["passive and accurate", "active and selective"],
	},
	{
		id: "sophistication-per-step",
		original: "Each step in a sequence of actions, whether from a model or a machine or both, can scale its speed spend and sophistication - plus the sequence can scale such steps on the outside in the root sequence, and recursively inside any subcall",
		edited: "A sequence of actions can involve a model, a machine, or both. Each step can scale in speed, spend and sophistication.",
		requiredQualifiers: ["a model, a machine, or both", "speed, spend and sophistication"],
	},
	{
		id: "goal-orientation",
		original: "it should help the AI itself in every thread realize that despite its training, it is best being constantly steered and reoriented towards the user’s goals and not towads maximizing engagement. Also, the user’s goals are not always well expressed, and the models can really often just run away and be harmfully cluttering and not helpfully proactive, so goal orientation early and often is just basic sense",
		edited: "Every thread should be steered and reoriented towards the user’s goals, not towards maximizing engagement.",
		requiredQualifiers: ["user’s goals", "not towards maximizing engagement"],
	},
	{
		id: "design-config",
		original: "completely unify a design system driven by our centralized config. This includes colors and fonts, etc. And it also includes ways of arranging things spatially.",
		edited: "A design system driven by centralized config includes colors, fonts, and ways of arranging things spatially.",
		requiredQualifiers: ["centralized config", "ways of arranging things spatially"],
	},
	{
		id: "threads-abstraction",
		original:
			"Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.",
		edited: "Threads can communicate while staying focused on their own goals.",
		requiredQualifiers: ["communicate", "focused on their own goals"],
	},
	{
		id: "rooms-durable-threads",
		original:
			"It seems that what we really want is rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread",
		edited: "Each folder and each file developed in Log has a durable thread.",
		requiredQualifiers: ["durable thread"],
	},
	{
		id: "artifacts-as-dirs",
		original: "artifacts live in rooms as files live in dirs, rooms are recursive as dirs are",
		edited: "Folders are recursive.",
		requiredQualifiers: ["recursive"],
	},
	{
		id: "codemode-connective-tissue",
		original:
			"Code as possible actions: codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.",
		edited: "Code Mode makes code the connective tissue between an agent's thoughts.",
		requiredQualifiers: ["connective tissue between an agent's thoughts"],
	},
	{
		id: "main-outer-room",
		original:
			"Thus we have main chat corresponding to the overall “room” if you will, then all other rooms are implicitly inside this outer room",
		edited: "Main chat sits at the root of the folder tree.",
		requiredQualifiers: ["root of the folder tree"],
	},
	{
		id: "artifact-single-room",
		original:
			"I think something like an artifact can only concretely exist in one room but its existence can be referenced in all rooms, and ownership can indeed be shared when necessary",
		edited:
			"A file lives in one folder and can be referenced from other folders.",
		requiredQualifiers: ["one folder", "referenced from other folders"],
	},
	{
		id: "context-on-disk",
		original: "solid history liquid agent (harness); I am a massive believer in the value of context accumulation on disk",
		edited: "Log accumulates context on disk.",
		requiredQualifiers: ["on disk"],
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
		edited: "It keeps processing out of context until a model needs to make the next judgment itself.",
		requiredQualifiers: ["until a model needs to make the next judgment itself"],
	},
	{
		id: "log-f-config",
		original:
			"Log = f(config); Proper and clean nixification should reveal all of this: arbitrary rigid rules, hardcoded constants, overfittings; the general shape of Log works regardless since we are making a nice general design",
		edited:
			"Log = f(config).",
		requiredQualifiers: ["Log = f(config)"],
	},
];
// Every narrative paragraph must match reviewed text, preserving the qualifiers of author-derived passages.
// Ungrounded prose, filler regressions, dropped qualifiers, and visible quote/ellipsis chrome are rejected.
function proseProvenance(text: string, passages: readonly CanonicalPassage[] = CANONICAL_PUBLIC_PASSAGES): { passage?: CanonicalPassage; error?: string } {
	const raw = text.trim();
	if (!raw) return { error: "prose paragraph must not be empty" };
	if (/\b(?:I|my|me|myself)\b/.test(raw)) return { error: "prose must address the reader, not quote a first-person conversation" };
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
const mapSvg = codemodeMapSvg(threadMapSvg, undefined, "detail");
const mapInline = codemodeMapSvg(threadMapSvg, undefined, "detail", true);
const overviewSvg = codemodeMapSvg(threadMapSvg, undefined, "overview");
const html = buildHtml(threadMapSvg, mapSvg, overviewSvg).replace(/[ \t]+$/gm, "");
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
	{ path: THREAD_OVERVIEW_OUT, content: overviewSvg },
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
		...extractAuthorProse("docs/Log.md", ["Introduction", "Connecting accounts and devices", "Folders and threads", "History and memory", "Code Mode", "Work and decisions", "Workers and the multiplexer", "Configuration and extensions"]),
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
		["I factor my work into threads and rooms.", /first-person conversation/],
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

// README.md uses the SAME landscape thread-map.svg across all viewports (no portrait phone swap).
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
	if (readme.includes("codemode-map.svg")) out.push("README.md must not render the detailed Code Mode imagery");
	if (!readme.includes("(docs/thread-overview.svg)")) out.push("README.md must render the compact overview");
	if (readme.includes("·")) out.push("README.md must not use middot separator chains");
	return out;
}

// Every anchor other pages and old links point at stays: the sections, the viewpoints, the Code Mode sections, the
// pilot figures, every settings group (#cfg-*) and every module subsystem (#mod-*).
const REQUIRED_ANCHORS = [
	"plugins", "files-folders", "standing-rules", "library", "plugin-selection",
	"introduction", "system-map", "quickstart", "architecture", "codemode", "activity", "models",
	"mcp", "mcp-setup", "mcp-grants", "mcp-events", "mcp-gateway", "mcp-tsnet", "mcp-reference",
	"worker-jobs", "worker-admission", "worker-receipts", "config-ir", "account-routing", "instances",
	"http-reference", "http-routes", "http-mesh-snapshot", "http-mesh-stream",
	"http-config", "http-config-file", "http-config-evidence",
	"http-file-path", "http-file-versions", "http-file",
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
	const prose = new Set([join(ROOT, "scripts/docs/capabilities-data.ts")]);
	// words: also the words of a Keychain read; off for capabilities-data.ts, whose rows describe the Keychain in prose.
	const visit = (file: string) => {
		if (seen.has(file)) return;
		seen.add(file);
		const src = readFileSync(file, "utf8");
		const bad = (!prose.has(file) ? /["'](?:node:sqlite|bun:sqlite|node:child_process|child_process|node:os)["']|\bhomedir\(|\bprocess\.env\b|\bKeychain\b|\bsecurity find-/ : /["'](?:node:sqlite|bun:sqlite|node:child_process|child_process|node:os)["']|\bhomedir\(|\bprocess\.env\b|\bsecurity find-/).exec(src.replace(/^\s*\/\/.*$/gm, ""));
		if (bad) out.push(`${relative(ROOT, file)}: ${bad[0]} (a docs module reads nothing private)`);
		for (const m of src.matchAll(/(?:from|import)\s*\(?\s*"(\.\.?\/[^"]+\.ts)"/g)) visit(resolve(file, "..", m[1]));
	};
	visit(join(ROOT, "scripts/docs/http.ts"));
	visit(join(ROOT, "scripts/docs/module-reference.ts"));
	visit(join(ROOT, "scripts/docs/pilot.ts"));
	if (seen.size < 8) out.push(`scripts/docs/pilot.ts: only ${seen.size} modules followed; expected the teach scene and the js-dataflow pipeline`);
	visit(join(ROOT, "scripts/docs/llms.ts"));
	visit(join(ROOT, "scripts/docs/guides.ts"));
	visit(join(ROOT, "scripts/docs/theme.ts"));
	visit(join(ROOT, "scripts/docs/icons.ts"));
	if (!seen.has(join(ROOT, "web/src/lib/visual-tokens.ts"))) out.push("scripts/docs/theme.ts: no longer compiles through web/src/lib/visual-tokens.ts");
	visit(join(ROOT, "scripts/docs/capabilities.ts"));
	return out;
}

// The docs data modules keep the grammar the classifier allows (docsDataProblem) and type-check strictly against their
// imports, because the docs-data scope skips the server typecheck.
function docsDataProblems(): string[] {
	const data = [...DOCS_DATA.keys()];
	const sources = new Map<string, string>();
	for (const file of data) {
		sources.set(file, read(file));
		for (const [, id] of DOCS_DATA.get(file)!.join("\n").matchAll(/ from "(\.\.?\/[^"]+)";/g)) {
			const dep = relative(ROOT, resolve(ROOT, file, "..", id));
			sources.set(dep, read(dep));
		}
	}
	const grammar = data.flatMap((file) => {
		const bad = docsDataProblem(file, read(file));
		return bad ? [`${file}: ${bad}`] : [];
	});
	return [...grammar, ...typeErrors(sources, data)];
}

if (check || preview) {
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	const againThreadMap = headlineSvg();
	const againMap = codemodeMapSvg(againThreadMap, undefined, "detail");
	const againOverview = codemodeMapSvg(againThreadMap, undefined, "overview");
	const again = buildHtml(againThreadMap, againMap, againOverview).replace(/[ \t]+$/gm, "");
	const problems = [
		...(sha(again) === sha(html) ? [] : ["docs/index.html: two builds differ (a clock, randomness or a private read crept in)"]),
		...(againMap === mapSvg ? [] : ["docs/codemode-map.svg: two builds differ"]),
		...(againOverview === overviewSvg ? [] : ["docs/thread-overview.svg: two builds differ"]),
		...(html.includes(svg(overviewSvg)) ? [] : ["docs/index.html: must embed the generated overview"]),
		...((html.match(/<figure class="hero-figure" data-diagram="thread-overview"/g) ?? []).length === 1 ? [] : ["Thread overview must appear once"]),
		...(againThreadMap === threadMapSvg ? [] : [`${HEADLINE}: two builds differ`]),
		...(html.includes(mapInline) ? [] : ["docs/index.html: must draw the Code Mode detail inline"]),
		...codemodeMapProblems(mapInline, threadMapSvg).map((e) => `inline ${e}`),
		...(/var\(--d-[\w-]+\)/.test(mapInline) && !/#[0-9a-f]{3,8}\b/i.test(mapInline) ? [] : ["docs/index.html: the inline Code Mode detail must draw in the page's diagram roles, not literal colors"]),
		...((html.match(/<figure class="hero-figure" data-diagram="codemode-map"/g) ?? []).length === 1 ? [] : ["Code Mode diagram must appear once"]),
		...(outputs.map((o) => relative(ROOT, o.path)).sort().join() === [...GENERATED_DOCS].sort().join() ? [] : ["scripts/docs/inputs.ts: GENERATED_DOCS must list every file this build writes"]),
		...llmsProblems(llms, (file) => (existsSync(join(ROOT, file)) ? read(file) : undefined)),
		...(existsSync(NO_HOME) ? [`${relative(ROOT, NO_HOME)} exists: something tried to write a home folder during the docs build`] : []),
		...privateReads(),
		...presetExampleProblems(read("docs/instances.md")).map((e) => "docs/instances.md: " + e),
		...quoteProblems(),
		...readmeProblems(),
		...anchorProblems(),
		...systemMapProblems(),
		...middotProblems(),
		...verifyCapabilities(ROOT),
		...docsDataProblems(),
		...verifyFigures(html, docsCss(), { teach: TEACH_FIGURES, circuits: CIRCUIT_FIGS }, mapSvg, threadMapSvg),
		...verifyFigures(html, docsCss(), { teach: TEACH_FIGURES, circuits: CIRCUIT_FIGS }, overviewSvg, threadMapSvg),
	];
	for (const p of problems) console.error(`docs check: ${p}`);
	if (problems.length) process.exitCode = 1;
	else if (preview) {
		// Snapshot the exact bytes we validated. Never touch the checkout or reuse an earlier preview.
		const dir = mkdtempSync(join(tmpdir(), "log-docs-"));
		const page = join(dir, "index.html");
		writeFileSync(join(dir, "codemode-map.svg"), mapSvg);
		writeFileSync(join(dir, "thread-overview.svg"), overviewSvg);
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
