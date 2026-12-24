#!/usr/bin/env bun
// Pure-function docs site generator: `docs/index.html = f(codebase)`.
// Every reference section is derived directly from live code so the docs never drift:
//   - Settings Reference: `server/config.ts` (GROUPS, SCHEMA, PLUGIN_OPTIONS)
//   - Models & Workers:   `harness/models.ts` (MODELS) and `harness/drivers.ts` (WORKER_MODELS)
//   - Module Reference:   leading docstrings (`// ...`) and exported symbols across the core directories
//   - Visual Gallery:     `docs/shots/*.png`
//
// Usage:
//   bun scripts/build-docs.ts           generate docs/index.html
//   bun scripts/build-docs.ts --check   exit 1 if docs/index.html is out of date
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { GROUPS, PLUGIN_OPTIONS, SCHEMA } from "../server/config.ts";
import { WORKER_MODELS } from "../harness/drivers.ts";
import { MODELS } from "../harness/models.ts";
import { unquoteCode, unrefComments, userify } from "./export-unquote.ts";
import { ORGAN_NAMES } from "../server/organs.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "docs", "index.html");

const SUBSYSTEMS: { id: string; title: string; dir: string; blurb: string }[] = [
	{ id: "server", title: "Server & Config", dir: "server", blurb: "Declarative config generations, global activity control, listeners, plugins, and HTTP routes." },
	{ id: "harness", title: "Harness & Models", dir: "harness", blurb: "Provider adapters, failover, prefix-stable context views, and driver discovery." },
	{ id: "workers", title: "Workers & Containment", dir: "workers", blurb: "One program per job: structured runners, Apple containers, egress proxy, and safegit worktrees." },
	{ id: "artifacts", title: "Artifacts & Rooms", dir: "artifacts", blurb: "File-backed rooms, versioned artifacts, thread mail, and composable view layouts." },
	{ id: "memory", title: "Memory & Standing", dir: "memory", blurb: "Versioned cited topics, verbatim SQLite history, standing rules, and compact keys." },
	{ id: "todos", title: "Todos & Gates", dir: "todos", blurb: "Shared owned todo list with explicit approval gates and cost caps." },
	{ id: "usage", title: "Usage & Telemetry", dir: "usage", blurb: "Per-turn spans, token accounting, plan quotas, and cost history." },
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

// Keep generated docs strictly decoupled from any personal instance (matches scripts/log-server-export.ts).
const sanitizeDoc = (raw: string): string => {
	let t = unquoteCode(raw).text;
	t = unrefComments(t, ORGAN_NAMES).text;
	t = userify(t).text;
	t = t
		.replace(/~\/(Ref|Artifacts|Workers)\//g, "$$LOG_HOME/$1/")
		.replace(/~\/\.log\//g, "$$LOG_HOME/")
		.replace(/\.log\//g, "state/")
		.replace(/`[0-9a-f]{7,40}`/g, "`<sha>`")
		.replace(/\b\d{5,6}\b/g, (m) => Number(m).toLocaleString("en-US"))
		.replace(/\b20\d\d-\d\d(?:-\d\d)?\b/g, "YYYY-MM")
		.replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{1,2}\b/g, "date")
		.replace(/\b\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/g, "date")
		.replace(/\bMax\b/g, "the user");
	return t;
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
	const exports = [...src.matchAll(/^export\s+(?:async\s+)?(?:const|function|class|type|interface)\s+([A-Za-z0-9_]+)/gm)].map((m) => m[1]);
	return { path: rel, lines: lines.length, doc, exports: [...new Set(exports)].slice(0, 10) };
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

const fmtDefault = (f: (typeof SCHEMA)[keyof typeof SCHEMA]): string => {
	const v = f.default;
	if (typeof v === "boolean") return v ? "true" : "false";
	if (typeof v === "number") return v.toLocaleString("en-US");
	if (Array.isArray(v)) return v.length ? `[${v.join(", ")}]` : "[]";
	return v === "" ? '""' : `"${v}"`;
};

const buildHtml = (): string => {
	const schemaEntries = Object.entries(SCHEMA);
	const groupKeys = Object.keys(GROUPS) as (keyof typeof GROUPS)[];
	const subsystemDocs = SUBSYSTEMS.map((s) => ({ ...s, modules: collectModules(s.dir) }));
	const totalModules = subsystemDocs.reduce((n, s) => n + s.modules.length, 0);

	const shots: { file: string; title: string; caption: string }[] = [
		{ file: "wiring.png", title: "Code Mode Circuit", caption: "One script scans tables in DuckDB, fans out parallel System One judgments, and updates an artifact while keeping raw rows out of root context." },
		{ file: "context.png", title: "Prefix-Stable Context", caption: "Every turn sees the exact prompt budget, cache boundary, and tool definitions." },
		{ file: "rooms.png", title: "Rooms & Threads", caption: "Nested workspaces where every room and artifact is its own durable thread." },
		{ file: "artifacts.png", title: "Versioned Artifacts", caption: "Live React, HTML, Markdown, SVG, and code artifacts backed by files on disk." },
		{ file: "workers.png", title: "Structured Workers", caption: "One program per job with live logs, replies, landing, and containment." },
		{ file: "todos.png", title: "Owned Todos & Gates", caption: "Shared list with explicit decision gates and one-tap answers." },
	].filter((s) => existsSync(join(ROOT, "docs", "shots", s.file)));

	const settingsHtml = groupKeys
		.map((gid) => {
			const g = GROUPS[gid];
			const rows = schemaEntries
				.filter(([, f]) => f.group === gid)
				.map(([path, f]) => {
					const restart = "applies" in f && f.applies === "restart" ? '<span class="tag">restart</span>' : "";
					const opts = "options" in f ? `<div class="muted">Options: <code>${esc(Object.keys(f.options).join(" | "))}</code></div>` : "";
					return `<tr>
  <td><code>${esc(path)}</code>${restart}</td>
  <td><code>${esc(f.type)}</code></td>
  <td><code>${esc(fmtDefault(f))}</code></td>
  <td>${esc(sanitizeDoc(f.help))}${opts}</td>
</tr>`;
				})
				.join("\n");
			return `<section class="sub" id="cfg-${esc(gid)}">
  <h3>${esc(g.label)} <span class="muted">(${schemaEntries.filter(([, f]) => f.group === gid).length})</span></h3>
  <p class="lead-sm">${esc(sanitizeDoc(g.help))}</p>
  <table>
    <thead><tr><th>Path</th><th>Type</th><th>Default</th><th>Description</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
</section>`;
		})
		.join("\n");

	const threadModelRows = Object.entries(MODELS)
		.map(([alias, m]) => `<tr><td><code>${esc(alias)}</code></td><td><code>${esc(m.provider)}</code></td><td><code>${esc(m.modelId)}</code></td></tr>`)
		.join("\n");

	const workerModelRows = WORKER_MODELS.map(
		(w) => `<tr><td><code>${esc(w.id)}</code></td><td>${esc(w.name)}</td><td><code>${esc(w.provider === "gemini" ? "pi (Gemini API key)" : "Claude Code")}</code></td><td>Work &amp; Personal</td></tr>`,
	).join("\n");

	const pluginRows = Object.entries(PLUGIN_OPTIONS)
		.map(([id, label]) => `<tr><td><code>${esc(id)}</code></td><td>${esc(label)}</td></tr>`)
		.join("\n");

	const modulesHtml = subsystemDocs
		.map(
			(s) => `<section class="sub" id="mod-${esc(s.id)}">
  <h3>${esc(s.title)} <span class="muted">(${s.modules.length} modules)</span></h3>
  <p class="lead-sm">${esc(s.blurb)}</p>
  <div class="mod-grid">
    ${s.modules
		.map(
			(m) => `<article class="mod">
      <div class="mod-head"><code>${esc(m.path)}</code><span class="muted">${m.lines} LOC</span></div>
      <p>${esc(m.doc).replace(/\n+/g, "<br>")}</p>
      ${m.exports.length ? `<div class="exports">${m.exports.map((e) => `<code>${esc(e)}</code>`).join(" ")}</div>` : ""}
    </article>`,
		)
		.join("\n")}
  </div>
</section>`,
		)
		.join("\n");

	const galleryHtml = shots
		.map(
			(s) => `<figure>
  <img src="shots/${esc(s.file)}" alt="${esc(s.title)}" loading="lazy" />
  <figcaption><strong>${esc(s.title)}.</strong> ${esc(s.caption)}</figcaption>
</figure>`,
		)
		.join("\n");

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>log-server — Documentation</title>
<style>
  :root {
    --bg: #ffffff; --fg: #11131a; --muted: #5c6370; --border: #e5e7eb;
    --panel: #f8f9fb; --code-bg: #f3f4f6; --accent: #0f766e;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0c0e12; --fg: #e7eaf0; --muted: #9aa3b2; --border: #20253a;
      --panel: #12161e; --code-bg: #171c26; --accent: #2dd4bf;
    }
  }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", sans-serif; }
  .shell { display: grid; grid-template-columns: 240px minmax(0, 1fr); min-height: 100vh; }
  nav { position: sticky; top: 0; height: 100vh; overflow-y: auto; border-right: 1px solid var(--border); padding: 24px 18px; background: var(--panel); }
  nav .brand { font-weight: 700; font-size: 16px; letter-spacing: -0.02em; margin-bottom: 4px; }
  nav .sub-brand { font-size: 12px; color: var(--muted); margin-bottom: 18px; }
  nav .group { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin: 16px 0 6px; }
  nav a { display: block; color: var(--fg); text-decoration: none; font-size: 13px; padding: 3px 6px; border-radius: 5px; }
  nav a:hover { background: var(--code-bg); color: var(--accent); }
  main { max-width: 960px; padding: 36px 44px 80px; }
  h1 { font-size: 30px; letter-spacing: -0.03em; margin: 0 0 8px; }
  h2 { font-size: 21px; letter-spacing: -0.02em; margin: 44px 0 12px; padding-bottom: 6px; border-bottom: 1px solid var(--border); }
  h3 { font-size: 16px; margin: 26px 0 6px; }
  p { margin: 0 0 12px; }
  .lead { font-size: 16px; color: var(--muted); margin-bottom: 20px; }
  .lead-sm { font-size: 13.5px; color: var(--muted); margin-bottom: 10px; }
  .muted { color: var(--muted); font-size: 12.5px; font-weight: 400; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 0.87em; background: var(--code-bg); padding: 1px 5px; border-radius: 4px; }
  pre { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px; overflow-x: auto; font-size: 13px; line-height: 1.5; }
  pre code { background: none; padding: 0; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 22px; font-size: 13.5px; }
  th, td { text-align: left; vertical-align: top; padding: 8px 10px; border-bottom: 1px solid var(--border); }
  th { font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
  .tag { display: inline-block; margin-left: 6px; font-size: 10.5px; padding: 1px 5px; border-radius: 4px; border: 1px solid var(--border); color: var(--muted); }
  .stats { display: flex; flex-wrap: wrap; gap: 24px; padding: 12px 0 16px; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); margin: 18px 0 28px; font-size: 13px; }
  .stats b { font-size: 18px; display: block; letter-spacing: -0.02em; }
  .mod-grid { display: flex; flex-direction: column; gap: 10px; }
  .mod { border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; background: var(--panel); }
  .mod-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 6px; }
  .mod p { font-size: 13px; color: var(--muted); margin: 0 0 8px; }
  .exports { display: flex; flex-wrap: wrap; gap: 5px; }
  .exports code { font-size: 11.5px; }
  .gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 18px; }
  figure { margin: 0; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; background: var(--panel); }
  figure img { width: 100%; display: block; border-bottom: 1px solid var(--border); }
  figcaption { padding: 10px 12px; font-size: 12.5px; color: var(--muted); }
  figcaption strong { color: var(--fg); }
  .search { width: 100%; padding: 7px 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); color: var(--fg); font-size: 13px; margin-bottom: 14px; }
  @media (max-width: 820px) {
    .shell { grid-template-columns: 1fr; }
    nav { position: static; height: auto; border-right: 0; border-bottom: 1px solid var(--border); }
    main { padding: 24px 18px 60px; }
    .gallery { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div class="shell">
  <nav>
    <div class="brand">log-server</div>
    <div class="sub-brand">docs = f(codebase)</div>
    <input class="search" id="filter" type="search" placeholder="Filter settings &amp; modules..." aria-label="Filter docs" />
    <div class="group">Overview</div>
    <a href="#architecture">Architecture</a>
    <a href="#codemode">Code Mode Circuits</a>
    <a href="#activity">Global Activity &amp; Plugins</a>
    <a href="#models">Models &amp; Workers</a>
    <a href="#gallery">Visual Tour</a>
    <div class="group">Config (${schemaEntries.length})</div>
    ${groupKeys.map((g) => `<a href="#cfg-${esc(g)}">${esc(GROUPS[g].label)}</a>`).join("\n    ")}
    <div class="group">Codebase (${totalModules})</div>
    ${subsystemDocs.map((s) => `<a href="#mod-${esc(s.id)}">${esc(s.title)}</a>`).join("\n    ")}
  </nav>
  <main>
    <h1>log-server</h1>
    <p class="lead">One SQLite file. One declarative <code>config.json</code>. One TypeScript server. Generated directly from the codebase via <code>bun scripts/build-docs.ts</code>.</p>

    <div class="stats">
      <div><b>${schemaEntries.length}</b>Declarative settings</div>
      <div><b>${Object.keys(MODELS).length + WORKER_MODELS.length}</b>Thread &amp; worker models</div>
      <div><b>${Object.keys(PLUGIN_OPTIONS).length}</b>Toggleable plugins</div>
      <div><b>${totalModules}</b>Documented modules</div>
    </div>

    <h2 id="architecture">Architecture</h2>
    <p>Log is a single Bun/TypeScript server backed by one SQLite database (<code>log.sqlite</code>) and one declarative config file (<code>config.json</code>). Every conversation, room, versioned artifact, todo, memory topic, and scheduled listener lives in SQLite; every knob is a single typed line in <code>server/config.ts</code> with immutable Nix-style generations and one-click rollback.</p>
<pre><code>bun server/config.ts export          # print non-default overrides
bun server/config.ts apply my.json   # validate atomically + create new generation
bun server/config.ts rollback 5      # jump back to generation 5
bun scripts/build-docs.ts            # regenerate this site from code &amp; docstrings</code></pre>

    <h2 id="codemode">Code Mode Circuits</h2>
    <p>Every thread has a QuickJS sandbox with DuckDB, parallel zero-output-token System One classifiers (<code>models.classify</code>), image generation, and recursive fresh-context System Two calls (<code>llm_query</code>). Raw tables stay in code; only the distilled answer enters root context.</p>
<pre><code>const rows = await tools.sql({ query: "SELECT id, subject, body FROM items WHERE status = 'open'" });
const judged = await Promise.all(rows.map((r) =&gt;
  models.classify(sys1, { state: r, questions: { urgent: { type: "bool", instructions: "Needs human action today?" } } })
));
const uncertain = rows.filter((_, i) =&gt; judged[i].answers.urgent.probability &gt; 0.2 &amp;&amp; judged[i].answers.urgent.probability &lt; 0.8);
return { total: rows.length, escalated: await Promise.all(uncertain.map((r) =&gt; tools.llm_query({ prompt: r.body }))) };</code></pre>

    <h2 id="activity">Global Activity &amp; Plugins</h2>
    <p>Scheduled wakes (daily rounds, reminders, software update watchers) are governed declaratively by <code>activity.mutedRooms</code> and <code>activity.mutedThreads</code> in <code>config.json</code>. Muting a room cascades automatically to every descendant subroom and artifact without blocking manual messages or explicit wakes. Optional modules load through <code>system.plugins</code>:</p>
    <table>
      <thead><tr><th>Plugin ID</th><th>Surface</th></tr></thead>
      <tbody>${pluginRows}</tbody>
    </table>

    <h2 id="models">Models &amp; Workers</h2>
    <p>Threads run on Anthropic, Google Gemini, OpenAI, or local OpenAI-compatible servers with automatic failover. Workers run one program per job (contained in an Apple Linux ARM64 container with a fail-closed nftables egress proxy, or uncontained on the host) using either Claude Code or <code>pi</code>:</p>
    <h3>Thread models</h3>
    <table>
      <thead><tr><th>Alias</th><th>Provider</th><th>Model ID</th></tr></thead>
      <tbody>${threadModelRows}</tbody>
    </table>
    <h3>Worker &amp; nightly models</h3>
    <table>
      <thead><tr><th>ID</th><th>Display name</th><th>Harness</th><th>Accounts</th></tr></thead>
      <tbody>${workerModelRows}</tbody>
    </table>

    <h2 id="gallery">Visual Tour</h2>
    <div class="gallery">${galleryHtml}</div>

    <h2 id="config-reference">Configuration Reference (<code>server/config.ts</code>)</h2>
    <p class="lead-sm">Every setting below is emitted directly from <code>SCHEMA</code> in <code>server/config.ts</code>. A unit test fails if any setting is unread.</p>
    ${settingsHtml}

    <h2 id="module-reference">Module Reference (from docstrings)</h2>
    <p class="lead-sm">Extracted automatically from leading module docstrings and exported symbols across the repository.</p>
    ${modulesHtml}
  </main>
</div>
<script>
const input = document.getElementById("filter");
input.addEventListener("input", () => {
  const q = input.value.trim().toLowerCase();
  for (const el of document.querySelectorAll("tbody tr, article.mod")) {
    el.style.display = !q || el.textContent.toLowerCase().includes(q) ? "" : "none";
  }
});
</script>
</body>
</html>
`;
};

const html = buildHtml();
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
