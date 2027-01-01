import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, test } from "node:test";
import { CAPABILITIES as CAPABILITY_ROWS } from "./capabilities-data.ts";
import { CAPABILITIES, renderSystemMapTable, verifyCapabilities } from "./capabilities.ts";
import { fileVersionsSvg } from "./codemode-map.ts";
import { DOCS_DATA, docsDataProblem } from "./inputs.ts";
import { guideLink, renderGuide, renderMarkdown } from "./guides.ts";
import { HTTP_INDEX } from "./http-data.ts";
import type { Route } from "./http-index.ts";
import { renderRouteIndex } from "./http-render.ts";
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
		assert.deepEqual([...DOCS_DATA.keys()], ["scripts/docs/capabilities-data.ts", "scripts/docs/publication-data.ts", "scripts/docs/http-data.ts"]);
		for (const file of DOCS_DATA.keys()) assert.equal(docsDataProblem(file, read(file)), undefined, file);
	});

	test("the HTTP tables fail closed when anything but data is added", () => {
		const file = "scripts/docs/http-data.ts";
		const text = read(file);
		const swap = (from: string, to: string) => {
			assert.ok(text.includes(from), `${file} no longer has ${JSON.stringify(from)}`);
			return text.replace(from, to);
		};
		// Comments, trailing commas and a new reviewed prefix stay data.
		assert.equal(docsDataProblem(file, swap('"/api/q/": "{name}",', '"/api/q/": "{name}", // note\n\t\t"/api/x/": "{id}",')), undefined);
		for (const bad of [
			swap('"/api/q/": "{name}",', '"/api/q/": String(1),'),
			swap('"/api/q/": "{name}",', '"/api/q/": `{name}`,'),
			swap('"/api/q/": "{name}",', '"/api/q/": /x/,'),
			swap('"/api/q/": "{name}",', '"/api/q/": (() => "{name}")(),'),
			swap('"/api/q/": "{name}",', '"/api/q/": 1,'),
			swap('"/api/q/": "{name}",', '...globalThis,'),
			swap('conventional: "*",', 'get conventional() { return "*" },'),
			swap('import type { HttpIndexData } from "./http-index.ts";', 'import { HttpIndexData } from "./http-index.ts";'),
			swap('import type { HttpIndexData } from "./http-index.ts";', 'import type { HttpIndexData } from "./http-index.ts";\nimport "../../server/config.ts";'),
			swap("export const HTTP_INDEX: HttpIndexData = ", "export let HTTP_INDEX: HttpIndexData = "),
			text + "process.exit(1);\n",
			text + "export default HTTP_INDEX;\n",
		]) assert.ok(docsDataProblem(file, bad), bad.slice(-200));
	});

	// Parse the committed route index back into rows, render it again and find it byte for byte, so the extraction into
	// http-data.ts provably keeps docs/index.html unchanged. Runs without the compiler that http-index.ts loads.
	test("docs/index.html holds the HTTP route index byte for byte, rendered from http-data.ts", () => {
		const html = read("docs/index.html");
		const body = html.split(`<table data-group="${HTTP_INDEX.group}">`)[1].split("</tbody>")[0].split("<tbody>")[1];
		const routes: Route[] = [];
		const contracts = new Map<string, string>();
		const row = /<tr id="([^"]+)"><td><a href="#\1"><code>([A-Z]+) ([^<]+)<\/code><\/a>(\*?)<\/td><td>(?:<a href="#([^"]+)">Contract<\/a>|Query keys|Route only)<\/td><td>(.*?)<\/td><\/tr>/g;
		for (const [, , method, path, star, target, keys] of body.matchAll(row)) {
			if (target) contracts.set(method + " " + path, target);
			routes.push({ method, path, conventional: !!star, source: "", query: [...keys.matchAll(/<code>([^<]+)<\/code>/g)].map(k => k[1]) });
		}
		assert.equal(routes.length, body.split("<tr ").length - 1, "every row parsed");
		assert.ok(routes.length > 100 && contracts.size > 0);
		assert.equal(html.split(renderRouteIndex(routes, contracts)).length, 2, "the rendered index appears exactly once in docs/index.html");
		assert.throws(() => renderRouteIndex(routes, new Map([...contracts, ["GET /api/nowhere", "x"]])), /No handler for GET \/api\/nowhere/);
	});

	// http-index.ts loads the TypeScript compiler from web/node_modules; where it is installed, check the public API too.
	test("http-index.ts and http.ts still export the same route API", { skip: !existsSync(join(ROOT, "web/node_modules/typescript/lib/typescript.js")) && "web/node_modules not installed" }, async () => {
		const index = await import("./http-index.ts");
		const http = await import("./http.ts");
		assert.equal(index.renderRouteIndex, renderRouteIndex);
		assert.equal(http.renderRouteIndex, renderRouteIndex);
		assert.equal(http.httpRoutes, index.httpRoutes);
		assert.deepEqual(Object.keys(index).sort(), ["httpRoutes", "renderRouteIndex"]);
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

	test("the introduction shows the headline once and keeps the System map in Reference", () => {
		const html = read("docs/index.html");
		const page = (id: string) => html.split(`<section id="${id}"`)[1].split("<footer>")[0];
		const home = page("introduction");
		assert.match(home, /long-term goals[\s\S]*<figure class="hero-figure"><img[\s\S]*id="quickstart"/);
		assert.doesNotMatch(home, /class="file-versions"|data-version="/);
		assert.ok(page("files-folders").includes('id="files-artifacts"'));
		assert.deepEqual([...fileVersionsSvg().matchAll(/data-version="(\d+)"/g)].map(m => m[1]), ["1", "2", "3", "4"]);
		assert.doesNotMatch(home, /system-map|System map|tailscale serve status|host\.ts run/);
		for (const id of ["connect-a-model-account", "set-up-private-access"]) {
			assert.ok(home.includes(`href="#${id}"`));
			assert.ok(page("running-your-own").includes(`id="${id}"`));
		}
		assert.ok(page("running-your-own").includes("tailscale serve status"));
		assert.ok(page("running-your-own").includes("bun scripts/host.ts run"));
		assert.ok(!home.includes("Threads can communicate"));
		assert.ok(page("architecture").includes("Threads can communicate"));
		const sql = page("architecture").split('id="fig-sql"')[1].split("</figure>")[0];
		assert.ok(sql.includes("SQL inside JavaScript (1 node, 0 internal wires)"));
		assert.ok(sql.includes("Nodes and wires (1 node, 0 internal wires)"));
		assert.ok(!page("running-your-own").includes("LOG_DUCKDB_BIN"));
		assert.ok(page("architecture").split('id="codemode-sql"')[1].split('id="fig-sql"')[0].includes("LOG_DUCKDB_BIN"));
		assert.equal(html.split('<figure class="hero-figure"><img').length - 1, 1);
		assert.ok(home.includes(Buffer.from(read("web/src/components/teach/thread-map.svg")).toString("base64")));
		assert.ok(page("api-reference").includes('id="system-map"'));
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
