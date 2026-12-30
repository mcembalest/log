import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, test } from "node:test";
import { CAPABILITIES as CAPABILITY_ROWS } from "./capabilities-data.ts";
import { CAPABILITIES, renderSystemMapTable, verifyCapabilities } from "./capabilities.ts";
import { DOCS_DATA, docsDataProblem } from "./inputs.ts";
import { LLMS_SECTIONS as LLMS_ROWS } from "./llms-data.ts";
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
		assert.deepEqual([...DOCS_DATA.keys()], ["scripts/docs/capabilities-data.ts", "scripts/docs/llms-data.ts"]);
		for (const file of DOCS_DATA.keys()) assert.equal(docsDataProblem(file, read(file)), undefined, file);
	});

	test("the checkers render and verify exactly the rows in the data modules", () => {
		assert.equal(CAPABILITIES, CAPABILITY_ROWS);
		assert.equal(LLMS_SECTIONS, LLMS_ROWS);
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

	test("the change-scope classifier never loads a data module", () => {
		const loaded = importClosure("scripts/change-scope.ts");
		assert.ok(loaded.has("scripts/docs/inputs.ts"));
		for (const file of DOCS_DATA.keys()) assert.ok(!loaded.has(file), file);
		// Nor anything that loads one, which would run it.
		for (const file of loaded) for (const data of DOCS_DATA.keys()) assert.ok(file === data || !importClosure(file).has(data), `${file} loads ${data}`);
	});
});
