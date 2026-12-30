import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, test } from "node:test";
import { CAPABILITIES as CAPABILITY_ROWS } from "./capabilities-data.ts";
import { CAPABILITIES, renderSystemMapTable, verifyCapabilities } from "./capabilities.ts";
import { DOCS_DATA, docsDataProblem } from "./inputs.ts";
import { guideLink, renderGuide, renderMarkdown } from "./guides.ts";
import { PUBLICATION } from "./publication-data.ts";
import { LLMS_SECTIONS, renderLlms } from "./llms.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

/** Every repo file `file` reaches through relative imports, itself included. */
function importClosure(file: string, seen = new Set<string>()): Set<string> {
	if (seen.has(file)) return seen;
	seen.add(file);
	// Static imports and re-exports at the start of a line, and dynamic imports anywhere; quoted import lines (DOCS_DATA's) are text.
	for (const m of read(file).matchAll(/^[ \t]*(?:import|export)\b[^"';]*?from\s*"(\.\.?\/[^"]+)"|\bimport\(\s*"(\.\.?\/[^"]+)"/gm)) importClosure(relative(ROOT, resolve(ROOT, file, "..", m[1] ?? m[2])), seen);
	return seen;
}

describe("docs data modules", () => {
	test("the checked-in modules are data only, in the classifier's grammar", () => {
		assert.deepEqual([...DOCS_DATA.keys()], ["scripts/docs/capabilities-data.ts", "scripts/docs/publication-data.ts"]);
		for (const file of DOCS_DATA.keys()) assert.equal(docsDataProblem(file, read(file)), undefined, file);
	});

	test("the checkers render and verify exactly the rows in the data modules", () => {
		assert.equal(CAPABILITIES, CAPABILITY_ROWS);
		assert.equal(LLMS_SECTIONS, PUBLICATION.llms);
		assert.deepEqual(verifyCapabilities(ROOT), []);
	});

	// Byte parity with the committed outputs: build-docs.ts embeds these renders unchanged.
	test("docs/index.html holds the #system-map table byte for byte, and docs/llms.txt is its render", () => {
		const html = read("docs/index.html");
		const anchors = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
		const table = renderSystemMapTable(anchors);
		assert.equal(html.split(table).length, 2, "the rendered table appears exactly once in docs/index.html");
		assert.equal(renderLlms(read("README.md")), read("docs/llms.txt"));
	});

	test("only reviewed guides appear, under one parent, with real tool and section targets", () => {
		const html = read("docs/index.html");
		const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
		const nav = html.split('<nav aria-label="Docs">')[1].split("</nav>")[0];
		assert.deepEqual([...nav.replaceAll("&amp;", "&").matchAll(/<a href="#([^"]+)">([^<]+)<\/a>/g)].map(m => m.slice(1)),
			[["introduction", "Introduction"], ["running-your-own", "Devices & accounts"], ["architecture", "Chat & threads"],
				["files-folders", "Files & folders"], ["models", "Multiplexer"], ["plugins", "Plugins"],
				["mcp", "MCP"], ["config-reference", "Configuration"], ["api-reference", "Reference"]]);
		assert.doesNotMatch(html, /<details[^>]*data-doc-part/);
		for (const [, id] of html.matchAll(/data-doc-part="([^"]+)"/g)) {
			assert.ok(html.includes(`<section id="${id}" data-doc-part="${id}"`), id);
			assert.ok(html.includes(`<h2 class="part-title"><a href="#${id}">`), id);
		}
		for (const guide of PUBLICATION.guides) {
			assert.ok(html.includes(`data-doc-part="${guide.id}"`));
			for (const { id } of guide.sections) assert.ok(ids.has(id), id);
			assert.ok(!html.includes(`/blob/main/docs/${guide.source}.md`), guide.source);
		}
		for (const [root, children] of Object.entries({
			mcp: ["mcp-setup", "mcp-grants", "mcp-job_events_poll", "mcp-job_receipt", "mcp-events", "mcp-gateway", "mcp-tsnet"],
			"api-reference": ["system-map", "cap-topos-mesh", "cap-usage", "http-reference", "codemode-reference", "module-reference", "mod-server"],
			"config-reference": ["config-ir", "cfg-threads", "system.plugins"],
			introduction: ["quickstart", "workspace", "install", "open"],
			"running-your-own": ["account-routing", "set-up-private-access"],
			architecture: ["fig-todos", "usage", "fig-usage", "history", "standing-rules", "codemode"],
			"files-folders": ["library", "file-sharing", "files-artifacts"],
			models: ["rex", "worker-models"],
			plugins: ["plugin-selection", "plugin-contract-LogPlugin", "plugin-contract-PluginSetupContext"],
		})) {
			const page = html.split(`<section id="${root}"`)[1].split("<footer>")[0];
			assert.ok(page.includes(`data-find="${root}"`));
			for (const id of children) assert.ok(page.includes(`id="${id}"`), id);
		}
		for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(id), id);
		assert.ok(html.includes('href="#mcp-job_events_poll"><code>job_events_poll</code>'));
		assert.ok(!html.includes("ui-modernization-plan.md"));
	});

	test("the introduction shows work over time and quickstart, with architecture in Reference", () => {
		const html = read("docs/index.html");
		const page = (id: string) => html.split(`<section id="${id}"`)[1].split("<footer>")[0];
		const home = page("introduction");
		assert.match(home, /long-term goals[\s\S]*class="file-versions" data-roles="diagram" href="#files-artifacts"[\s\S]*id="quickstart"/);
		assert.deepEqual([...home.matchAll(/data-version="(\d+)"/g)].map(m => m[1]), ["1", "2", "3", "4"]);
		assert.doesNotMatch(home, /hero-figure|system-map|System map/);
		assert.ok(page("api-reference").includes('<figure class="hero-figure"><img'));
		assert.ok(page("files-folders").includes('data-diagram="thread-overview"'));
		assert.ok(read("README.md").includes("[MCP](https://mcembalest.github.io/log/#mcp)"));
		assert.ok(page("mcp").includes('id="mcp-reference"'));
	});

	test("guide inputs fail closed on arbitrary links, private text or stale heading references", () => {
		assert.equal(guideLink("scoped-mcp.md#usage-by-thread"), "#mcp-usage");
		for (const bad of ["javascript:bad", "https://example.org", "../secret", "scoped-mcp.md#removed"]) assert.throws(() => guideLink(bad));
		const guide = PUBLICATION.guides[0];
		assert.throws(() => renderGuide(guide, "# Title", new Set()), /Missing guide/);
		assert.throws(() => renderGuide(guide, "# Title\n\n/Users/someone/secret", new Set()), /Private content/);
	});

	if ("Bun" in globalThis) test("the guide renderer escapes code, rejects active content and links known tools only", () => {
		const tools = new Set(["job_receipt"]);
		const html = renderMarkdown("`job_receipt` `unknown`\n\n    <script>alert(1)</script>", tools);
		assert.ok(html.includes('href="#mcp-job_receipt"'));
		assert.ok(!html.includes("#mcp-unknown"));
		assert.ok(html.includes("&lt;script&gt;") && !html.includes("<script>"));
		assert.ok(renderMarkdown("`Explorer` and `artifact.version_created`", tools).includes("<code>Explorer</code>"));
		for (const bad of ["Explorer’s timestamped inputs", "other rooms and artifact threads", "<script>x</script>", "![image](https://example.org)", "[click](javascript:alert)"])
			assert.throws(() => renderMarkdown(bad, tools));
	});

	test("the change-scope classifier never loads a data module", () => {
		const loaded = importClosure("scripts/change-scope.ts");
		assert.ok(loaded.has("scripts/docs/inputs.ts"));
		for (const file of DOCS_DATA.keys()) assert.ok(!loaded.has(file), file);
		// Nor anything that loads one, which would run it.
		for (const file of loaded) for (const data of DOCS_DATA.keys()) assert.ok(file === data || !importClosure(file).has(data), `${file} loads ${data}`);
	});
});
