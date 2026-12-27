#!/usr/bin/env bun
// Generates `docs/index.html` directly from live code, config schema, and module docstrings.
// Guide prose is limited to verbatim excerpts in README.md and docs/Log.md.
// Keep the private history outside the repo. Headings, navigation and reference data are separate.
// Every reference section is derived directly from live code so the docs never drift:
//   - Settings Reference: `server/config.ts` (GROUPS, SCHEMA, PLUGIN_OPTIONS)
//   - Models & Workers:   `harness/model-catalog.ts` (MODELS, WORKER_MODELS)
//   - Module Reference:   leading docstrings (`// ...`) and exported symbols across the core directories
//   - Thread diagram:     `web/src/components/teach/thread-map.svg`
//   - Capabilities:       `scripts/docs/capabilities.ts` (the #system-map table, each row grounded in live code)
//   - Figures:            `scripts/docs/pilot.ts`: How Log works' graphs (web/src/components/teach/graphs.ts) through
//                         teach/scene.ts for #system-map and the #architecture viewpoints, and synthetic Code Mode
//                         scripts through the real web/src/lib/js-dataflow.ts for #introduction, #codemode and
//                         docs/codemode-map.svg (README.md's picture)
//
// Usage:
//   bun run docs:dev                    watch sources and reload the local preview
//   bun scripts/build-docs.ts           generate docs/index.html and docs/codemode-map.svg
//   bun scripts/build-docs.ts --check   exit 1 if an output is out of date or any invariant fails: the build is
//                                       deterministic and reads nothing private; every quote in README.md and
//                                       docs/Log.md is a faithful excerpt of a canonical passage; README.md pairs its
//                                       two pictures; every required anchor is there; #system-map keeps its vocabulary;
//                                       no middot chains outside the verbatim quotes; every figure draws its whole
//                                       graph or script with its evidence and keeps 11px words at 320px (verifyFigures)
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
const { CAPABILITIES, renderSystemMapTable, verifyCapabilities } = await import("./docs/capabilities.ts");
const { CIRCUITS, circuitFigure, classifySpec, codemodeFigure, codemodeMapSvg, noMiddot, TEACH_FIGURES, teachFigure, verifyFigures, wholeFigure } = await import("./docs/pilot.ts");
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
	{
		id: "explorer",
		title: "Explorer & Topos",
		dir: "explorer",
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
const buildHtml = (): string => {
	const groups = Object.keys(GROUPS) as (keyof typeof GROUPS)[];
	const entries = Object.entries(SCHEMA);
	const systems = SUBSYSTEMS.map((s) => ({ ...s, modules: collectModules(s.dir) }));
	CIRCUIT_FIGS.length = 0;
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
		diagram?.match(/^!\[(.+)\]\(web\/src\/components\/teach\/thread-map\.svg\)$/)?.[1]
			?? diagram?.match(/<img\s+[^>]*alt="([^"]+)"[^>]*src="web\/src\/components\/teach\/thread-map\.svg"/)?.[1]
			?? diagram?.match(/<img\s+[^>]*src="web\/src\/components\/teach\/thread-map\.svg"[^>]*alt="([^"]+)"/)?.[1],
		"README thread map",
	);
	const map = `<figure><picture><source media="(max-width: 600px)" srcset="${svg("web/src/components/teach/thread-map-phone.svg")}"><img alt="${esc(alt)}" src="${svg("web/src/components/teach/thread-map.svg")}"></picture></figure>`;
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
	const count = systems.reduce((sum, s) => sum + s.modules.length, 0);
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
 ${circuitFig("fig-intro", CIRCUITS.pilot)}
 ${heading("explore", "Explore the docs")}
 <div class="links">
 <a href="#system-map">System map</a>
 <a href="#quickstart">Quickstart</a>
 <a href="#architecture">Architecture</a>
 <a href="#codemode">Code Mode<span>Circuits parsed from scripts</span></a>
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
 ${source("scripts/docs/capabilities.ts")}
 <div class="links">
 <a href="#view-thread-worker">Thread ↔ Worker</a>
 <a href="#view-pi-vs-durable">Pi vs Pi Durable</a>
 <a href="#view-room-artifact">Room ↔ Artifact</a>
 <a href="#view-mcp-rex-tailscale">MCP / Rex / Tailscale</a>
 </div>`,
		"scripts/docs/capabilities.ts",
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
 ${heading("rooms", "Rooms and threads")}
 ${passage("Rooms and threads")}
 ${heading("view-room-artifact", "Room ↔ Artifact")}
 ${teachFigure(teachFig.artifacts, "artifacts", repo, "An artifact’s thread writes its versions; its home is one room, whose home is the main chat, and a flag climbs that tree a room at a time.")}
 ${heading("thread-map", "How threads work together")}
 ${passage("How threads work together")}
 ${heading("view-thread-worker", "Thread ↔ Worker")}
 ${teachFigure(teachFig.workers, "workers", repo, "A thread runs a job: runner.ts gives Claude the prompt and writes the record, Claude commits to job/<id>, and the thread lands it on main.")}
 ${teachFigure(teachFig.job, "job", repo, "The same job as a journey, top to bottom: written, started, run contained, recorded, reported back as a note, landed.")}
 ${heading("history", "History and context")}
 ${passage("History and context")}
 ${heading("view-pi-vs-durable", "Pi vs Pi Durable")}
 ${teachFigure(teachFig.memory, "memory", repo, "What a thread has in mind each turn, and where it comes from: rows of log.sqlite, written back by the thread and corrected from the Memory window.")}
 ${teachFigure(teachFig.message, "message", repo, "A message as a durable turn: the server takes it, recall adds what was said before, the thread’s turn runs its tools and mail, and the answer streams back.")}
 ${heading("view-mcp-rex-tailscale", "MCP / Rex / Tailscale")}
 ${teachFigure(teachFig["services-in"], "services-in", repo, "Reaching the server: locally or over an optional private proxy to log.server, while artifact frames load from the isolated embed origin.")}
 ${teachFigure(teachFig["services-up"], "services-up", repo, "Keeping it up: the watchdog asks /api/health every minute and beats to an optional dead-man worker, which alerts the user after 15 silent minutes.")}
 ${heading("principles", "Principles")}
 ${passage("Principles")}
 ${heading("decisions", "Who decides")}
 ${passage("Who decides")}
 ${related('<a href="#system-map">System map</a>', '<a href="#mod-todos">Todos &amp; Gates</a>', '<a href="#mod-memory">Memory &amp; Standing</a>')}`,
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
 ${circuitFig("fig-boundary", CIRCUITS.boundary)}
 ${source("harness/codemode.ts")}
 ${heading("codemode-parallel", "Scatter, gather and reduce")}
 ${circuitFig("fig-parallel", CIRCUITS.parallel)}
 ${source("web/src/lib/js-dataflow.ts")}
 ${heading("codemode-sql", "SQL inside JavaScript")}
 ${circuitFig("fig-sql", CIRCUITS.sql)}
 ${source("harness/sql.ts")}
 ${heading("codemode-system-one", "System One: typed questions")}
 ${circuitFig("fig-sys1", CIRCUITS.sys1)}
 ${source("harness/codemode.ts")}
 ${heading("classify", "models.classify & models.complete")}
 ${circuitFig("fig-classify", classifySpec(example))}
 ${block(exampleFile, example)}
 ${source(exampleFile)}
 ${heading("codemode-branch", "Escalate only uncertain cases")}
 ${circuitFig("fig-branch", CIRCUITS.branch)}
 ${source("harness/llm-query.ts")}
 ${heading("codemode-recursive", "Recursive sub-calls")}
 ${circuitFig("fig-recursive", CIRCUITS.recursive)}
 ${source("harness/llm-query.ts")}
 ${heading("codemode-replay", "Durable execution and replay")}
 ${circuitFig("fig-replay", CIRCUITS.replay)}
 ${source("harness/codemode.ts")}
 <span id="codemode-live-wiring"></span>
 ${heading("codemode-pilot", "Parsed from a script")}
 ${(CIRCUIT_FIGS.push({ id: "pilot-codemode", spec: CIRCUITS.pilot, scheme: "secondary" }), codemodeFigure(repo, "secondary"))}
 ${source("scripts/docs/pilot.ts")}
 ${related(`<a href="#cfg-codemode">${esc(GROUPS.codemode.label)}</a>`, `<a href="${repo}/blob/main/web/src/components/Codemode.tsx">Codemode.tsx</a>`)}`,
		"scripts/docs/pilot.ts",
	);
	page(
		guides,
		"activity",
		"Activity and plugins",
		`
 ${quote(excerpts(design, "Activity and plugins")[0], true)}
 ${heading("mute", "Global activity")}
 ${esc(sanitizeDoc(GROUPS.activity.help))}
 ${related('<a href="#activity.mutedRooms">activity.mutedRooms</a>', '<a href="#activity.mutedThreads">activity.mutedThreads</a>')}
 ${heading("plugins", "Plugins")}
 <p><a href="#system.plugins"><code>system.plugins</code></a>: ${esc(sanitizeDoc(SCHEMA["system.plugins"].help))}</p>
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
 ${related(`<a href="#threads.model">${esc(sanitizeDoc(GROUPS.threads.help))}</a>`, `<a href="#cfg-backup">${esc(GROUPS.backup.label)}</a>`)}
 <table data-group="thread"><thead><tr><th>Alias</th><th>Provider</th><th>Model ID</th></tr></thead><tbody>${threadModelRows}</tbody></table>
 ${heading("worker-models", "Worker and nightly models")}
 ${quote(workerIntro)}
 ${related(`<a href="#cfg-workers">${esc(GROUPS.workers.label)}</a>`, `<a href="#cfg-nightly">${esc(GROUPS.nightly.label)}</a>`)}
 <table data-group="worker"><thead><tr><th>ID</th><th>Name</th><th>Harness</th><th>Accounts</th></tr></thead><tbody>${workerModelRows}</tbody></table>
 ${source("harness/drivers.ts")}`,
		"harness/model-catalog.ts",
	);
	page(
		config,
		"config-reference",
		"Configuration reference",
		`
 <p class="lead"><code>config.json</code>: ${entries.length} settings</p>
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
   <div class="meta">Type <code>${esc(f.type)}</code> Default <code>${esc(JSON.stringify(f.default))}</code>${"applies" in f && f.applies === "restart" ? " <strong>Restart required</strong>" : ""}</div>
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
		`<p class="lead">${count} modules in ${systems.length} subsystems</p>
 <div class="links">${systems.map((s) => `<a href="#mod-${s.id}">${esc(s.title)}<span>${s.modules.length} modules in <code>${esc(s.dir)}/</code></span></a>`).join("")}</div>`,
	);
	for (const s of systems) {
		page(
			modules,
			"mod-" + s.id,
			s.title,
			`<p class="lead">${s.modules.length} modules in <code>${esc(s.dir)}/</code></p>` +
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
<html lang="en" class="dark"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Log — Documentation</title><link rel="icon" href="${logo}">
<style>${read("scripts/docs/style.css")}
${read("web/src/components/circuit-styles.css")}</style><noscript><style>main section[hidden] { display: block; } .fig-views { display: none; }</style></noscript></head>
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
const mapSvg = codemodeMapSvg();
const check = process.argv.includes("--check");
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
	{ path: CODEMODE_SVG_OUT, content: mapSvg },
	{ path: OUT, content: html },
];

// ---- --check: every invariant the docs keep, here rather than in a separate test file ----

// Quote provenance: every "> " line in README.md and docs/Log.md is the user's own words, an exact contiguous excerpt of
// one canonical passage, each passage quoted at most once. An excerpt marks what it trims with … at that end, keeps
// every substantive qualifier (modality, conditions) and a question stays a question. Omission is allowed; paraphrase,
// reordering and silent trims are not. Never edit a quote to pass: fix the excerpt from its passage.
interface CanonicalPassage {
	id: string;
	original: string;
	/** Substantive qualifiers, modality, or conditionality that abridgment must preserve. */
	requiredQualifiers?: readonly string[];
	/** True when the source passage is a question; abridgment must not turn it into an imperative. */
	isQuestion?: boolean;
}
const CANONICAL_PUBLIC_PASSAGES: readonly CanonicalPassage[] = [
	{
		id: "threads-abstraction",
		original:
			"Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.",
		requiredQualifiers: ["must be able to communicate", "must be focused"],
	},
	{
		id: "rooms-durable-threads",
		original:
			"It seems that what we really want is rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread",
	},
	{
		id: "codemode-connective-tissue",
		original:
			"codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.",
	},
	{
		id: "organs-loop",
		original: "Ideally all organs would be designed with ‘orient, select, coordinate, adapt, record’ right?",
		requiredQualifiers: ["Ideally"],
	},
	{
		id: "main-outer-room",
		original:
			"Thus we have main chat corresponding to the overall “room” if you will, then all other rooms are implicitly inside this outer room",
		requiredQualifiers: ["if you will", "implicitly"],
	},
	{
		id: "artifact-single-room",
		original:
			"I think something like an artifact can only concretely exist in one room but its existence can be referenced in all rooms, and ownership can indeed be shared when necessary",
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
	},
	{
		id: "context-on-disk",
		original: "I am a massive believer in the value of context accumulation on disk",
	},
	{
		id: "context-vs-memory",
		original:
			"Context should be short term active working memory understanding, and Memory long term memory and file curation on disk.",
		requiredQualifiers: ["should be"],
	},
	{
		id: "codemode-out-of-context",
		original:
			"I want to emphasize the power of codemode is out of context processing for everything until a model needs to make the next judgment itself. If it already knows the known unknowns it can still express that in a block of code.",
		requiredQualifiers: ["until a model needs to make the next judgment itself", "If it already knows"],
	},
	{
		id: "harness-tension",
		original:
			"We need to be clear that the goal of a thread harness is to be the most efficient thing yet most observant and recollective. These goals are in tension and we must be cost conscious while realizing where investment produces insanely valuable compounding returns.",
		requiredQualifiers: ["in tension", "must be cost conscious"],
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
		requiredQualifiers: ["In general"],
	},
	{
		id: "hidden-by-default-detail",
		original:
			"Often i would prefer a bunch of ready-but-hidden-by-default extra detail and explanation for the choices that need my attention, i will often lack context",
		requiredQualifiers: ["Often", "would prefer"],
	},
];
// The passage a quote faithfully excerpts, or why it doesn't.
function quoteProvenance(quote: string, passages: readonly CanonicalPassage[] = CANONICAL_PUBLIC_PASSAGES): { passage?: CanonicalPassage; error?: string } {
	const hasLeading = quote.startsWith("…");
	const hasTrailing = quote.endsWith("…");
	const core = quote.replace(/^…/, "").replace(/…$/, "");
	if (!core) return { error: "quote must not be empty" };
	const matches = passages.filter((p) => p.original.includes(core));
	if (matches.length !== 1)
		return {
			error: matches.length
				? `quote ambiguously matches multiple canonical passages (${matches.map((m) => m.id).join(", ")}): ${core}`
				: `quote is not an exact contiguous substring of any canonical passage: ${core}`,
		};
	const passage = matches[0];
	const start = passage.original.indexOf(core);
	const trimmedStart = start > 0;
	const trimmedEnd = start + core.length < passage.original.length;
	if (hasLeading !== trimmedStart) return { error: `quote (${passage.id}) leading ellipsis mismatch (trimmedStart=${trimmedStart}): ${quote}` };
	if (hasTrailing !== trimmedEnd) return { error: `quote (${passage.id}) trailing ellipsis mismatch (trimmedEnd=${trimmedEnd}): ${quote}` };
	for (const q of passage.requiredQualifiers ?? []) if (!core.includes(q)) return { error: `abridged quote (${passage.id}) dropped substantive qualifier "${q}": ${quote}` };
	if (passage.isQuestion && !core.endsWith("?")) return { error: `abridged question (${passage.id}) must remain a question instead of converting into an imperative: ${quote}` };
	return { passage };
}
function quoteProblems(): string[] {
	const out: string[] = [];
	const quotes = ["README.md", "docs/Log.md"].flatMap((f) =>
		read(f)
			.replace(/\r\n/g, "\n")
			.split("\n")
			.filter((line) => line.startsWith("> "))
			.map((line) => ({ f, q: line.slice(2).trim() })),
	);
	if (!quotes.length) out.push("README.md and docs/Log.md: no canonical quote left");
	const seen = new Map<string, string>();
	for (const { f, q } of quotes) {
		const { passage, error } = quoteProvenance(q);
		if (error) out.push(`${f}: ${error}`);
		if (!passage) continue;
		if (seen.has(passage.id)) out.push(`${f}: canonical passage "${passage.id}" is quoted more than once across README.md and docs/Log.md`);
		seen.set(passage.id, f);
	}
	if (seen.has("mail-drop-question")) out.push("the redundant question excerpt mail-drop-question should stay omitted");
	// The guard itself: it must reject a paraphrase, an unmarked trim, a dropped qualifier and a question made an order.
	const rejects: [string, RegExp][] = [
		["…drop a message into the artifact thread…", /dropped substantive qualifier|must remain a question/],
		["…all organs would be designed with ‘orient, select, coordinate, adapt, record’…", /dropped substantive qualifier "Ideally"/],
		["rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread", /leading ellipsis mismatch/],
		["Context should be short-term active working memory", /not an exact contiguous substring/],
	];
	for (const [q, want] of rejects) if (!want.test(quoteProvenance(q).error ?? "")) out.push(`quote guard: accepted or misjudged ${JSON.stringify(q)} (want ${want})`);
	if (quoteProvenance(CANONICAL_PUBLIC_PASSAGES[0].original).error) out.push("quote guard: rejected a whole canonical passage");
	return out;
}

// README.md shows the thread map (desktop + 390px phone) and the generated Code Mode map, by those exact paths, with no middot chains.
function readmeProblems(): string[] {
	const readme = read("README.md");
	const out: string[] = [];
	if (!readme.includes("web/src/components/teach/thread-map.svg")) out.push("README.md must render web/src/components/teach/thread-map.svg");
	if (!readme.includes("web/src/components/teach/thread-map-phone.svg")) out.push("README.md must render web/src/components/teach/thread-map-phone.svg for mobile");
	for (const p of ["web/src/components/teach/thread-map.svg", "web/src/components/teach/thread-map-phone.svg"]) {
		if (!existsSync(join(ROOT, p))) {
			out.push(`${p} is missing (README.md, docs/Log.md and lessons.tsx use it)`);
			continue;
		}
		const raw = read(p);
		for (const retired of ["PWA", "LogGPT", "LogClaude"]) {
			if (new RegExp(`\\b${retired}\\b`).test(raw)) out.push(`${p}: contains retired label "${retired}"`);
		}
	}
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
	visit(join(ROOT, "scripts/docs/capabilities.ts"), false);
	return out;
}

if (check) {
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	const again = buildHtml().replace(/[ \t]+$/gm, "");
	const problems = [
		...(sha(again) === sha(html) ? [] : ["docs/index.html: two builds differ (a clock, randomness or a private read crept in)"]),
		...(codemodeMapSvg() === mapSvg ? [] : ["docs/codemode-map.svg: two builds differ"]),
		...(existsSync(NO_HOME) ? [`${relative(ROOT, NO_HOME)} exists: something tried to write a home folder during the docs build`] : []),
		...privateReads(),
		...quoteProblems(),
		...readmeProblems(),
		...anchorProblems(),
		...systemMapProblems(),
		...middotProblems(),
		...verifyCapabilities(ROOT),
		...verifyFigures(html, read("scripts/docs/style.css"), { teach: TEACH_FIGURES, circuits: CIRCUIT_FIGS }, mapSvg),
	];
	for (const p of problems) console.error(`docs check: ${p}`);
	if (problems.length) process.exitCode = 1;
	else
		console.log(
			`docs check: deterministic (sha256 ${sha(html).slice(0, 12)}), no private reads, quotes faithful, ${REQUIRED_ANCHORS.length} anchors, ` +
				`${TEACH_FIGURES.length} teach and ${CIRCUIT_FIGS.length} circuit figures verified`,
		);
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
