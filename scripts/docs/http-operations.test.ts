// Declared operations in the HTTP Reference: rows from the declaration alone, agreed with the tracked source text, in
// docs/index.html as rendered; and log.ts dispatching them in the order the registry's guarantees assume.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { LIBRARY_OPERATIONS } from "../../library/operations.ts";
import { declaredOperationsInSource, operationRoutes } from "./http-operations.ts";
import { renderRouteIndex } from "./http-render.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const FILE = "library/operations.ts";

test("library.provenance yields exactly its canonical and alias rows, deterministically, with no schema", () => {
	const rows = operationRoutes(LIBRARY_OPERATIONS, read(FILE), FILE);
	assert.deepEqual(rows, [
		{ path: "/api/library/provenance", method: "GET", conventional: false, query: ["path"], source: FILE },
		{ path: "/api/ref/provenance", method: "GET", conventional: false, query: ["path"], source: FILE },
	]);
	assert.deepEqual(operationRoutes(LIBRARY_OPERATIONS, read(FILE), FILE), rows);
	// The source text, read without evaluating it, is the same declaration the module evaluates to.
	assert.deepEqual(declaredOperationsInSource(read(FILE), FILE), JSON.parse(JSON.stringify(LIBRARY_OPERATIONS)));
});

test("the source reading refuses drift and anything that is not a pure literal", () => {
	const src = read(FILE);
	const swap = (a: string, b: string) => (assert.ok(src.includes(a), a), src.replace(a, b));
	assert.throws(() => operationRoutes(LIBRARY_OPERATIONS, swap('"/api/ref/provenance"', '"/api/ref/elsewhere"'), FILE), /differ from their source/);
	assert.throws(() => operationRoutes(LIBRARY_OPERATIONS, swap('query: ["path"]', 'query: ["path", "q"]'), FILE), /differ from their source/);
	assert.throws(() => operationRoutes(LIBRARY_OPERATIONS, swap("defineOperation(", "define("), FILE), /differ from their source/);
	assert.throws(() => operationRoutes(LIBRARY_OPERATIONS, swap('path: "/api/library/provenance"', "path: PATH"), FILE), /not a pure literal/);
	assert.throws(() => operationRoutes(LIBRARY_OPERATIONS, swap('query: ["path"]', "query: [`path`]"), FILE), /not a pure literal/);
	assert.throws(() => operationRoutes(LIBRARY_OPERATIONS, swap('query: ["path"]', "...base, query: [\"path\"]"), FILE), /not a pure literal/);
	assert.throws(() => operationRoutes([{ ...LIBRARY_OPERATIONS[0]!, aliases: ["/api/library/provenance"] }], src, FILE), /declared twice/);
});

test("docs/index.html holds the operation's rows exactly as rendered from the declaration", () => {
	const html = read("docs/index.html");
	const table = renderRouteIndex(operationRoutes(LIBRARY_OPERATIONS, read(FILE), FILE), new Map());
	const rows = table.match(/<tr id="http-[^"]+">.*?<\/tr>/g) ?? [];
	assert.equal(rows.length, 2);
	for (const row of rows) assert.equal(html.split(row).length, 2, row);
});

test("the declaration path imports no handler and no Node module", () => {
	const imports = (file: string) => [...read(file).matchAll(/^import\s.*?from\s+"([^"]+)"/gm)].map((m) => m[1]);
	assert.deepEqual(imports("server/operations.ts"), []);
	assert.deepEqual(imports(FILE), ["../server/operations.ts"]);
	assert.deepEqual(imports("scripts/docs/http-operations.ts"), ["../../server/operations.ts", "./http-index.ts"]);
	assert.match(read("scripts/docs/http-operations.ts"), /^import type \{ Route \} from "\.\/http-index\.ts";$/m);
});

test("log.ts serve: ownAuth, frontDoor, then declared operations before every legacy route, plugin pass and file transport", () => {
	const src = read("log.ts");
	assert.match(src, /createPluginRegistry\(\{ operationPlugins: \[library\] \}\)/);
	const serveStart = src.search(/const serve = async \(req(?::[^,)]+)?,\s*res(?::[^)]+)?\)(?::[^{]+)? => \{/);
	assert.ok(serveStart >= 0, "serve handler found");
	const serve = src.slice(serveStart);
	const at = (needle: string) => {
		const i = serve.indexOf(needle);
		assert.ok(i >= 0, needle);
		return i;
	};
	const own = at("await plugins.handleOwnAuth(req, res, url,");
	const door = at("if (frontDoor(req, res, url, API_TOKEN)) return;");
	const ops = at("if (await plugins.handleOperation(req, res, url, { json, body, send })) return;");
	const firstLegacy = serve.search(/url\.pathname(?: ===|\.startsWith\(|\.match\()/);
	assert.ok(own < door && door < ops && ops < firstLegacy, "operations dispatch right after frontDoor");
	assert.ok(ops < at("await plugins.handle(req, res, url,") && ops < at("await handleFiles(req, res, url,"));
	assert.equal(serve.split("plugins.handleOperation(").length, 2, "dispatched once");
});
