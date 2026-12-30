import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { CAPABILITIES } from "./capabilities.ts";
import { GENERATED_DOCS, matchesDocsInput, SUBSYSTEMS } from "./inputs.ts";

const ROOT = resolve(import.meta.dirname, "../..");

describe("scripts/docs/dev.mjs build-input watcher", () => {
	test("watches every capability source and ground file referenced by docs", () => {
		const missed: string[] = [];
		for (const cap of CAPABILITIES) {
			for (const src of cap.sources) {
				if (!matchesDocsInput(src)) missed.push(`${cap.id} source: ${src}`);
			}
			for (const g of cap.grounding ?? []) {
				if (!matchesDocsInput(g.file)) missed.push(`${cap.id} ground: ${g.file}`);
			}
		}
		assert.deepEqual(missed, [], `watcher misses build inputs: ${missed.join(", ")}`);
	});

	test("watches phone SVG, Topos sources, subsystem modules, and prose docs", () => {
		const requiredInputs = [
			"README.md",
			"log.ts",
			"docs/Log.md",
			"docs/scoped-mcp.md",
			"files/files.ts",
			"files/folders.ts",
			"library/reading.ts",
			"web/file-runtime/ui.ts",
			"web/src/lib/vocabulary.ts",
			"explorer/sheaf.ts",
			"explorer/sheaf-scope.ts",
			"web/src/components/teach/thread-map.template.svg",
			"web/src/components/teach/thread-map-phone.svg",
			"web/src/components/teach/graphs.ts",
			"web/src/components/teach/scene.ts",
			"web/src/components/teach/layout.json",
			"web/src/components/ToposShell.tsx",
			"web/src/components/explorer/RoomLocalChart.tsx",
			"web/src/components/circuit-styles.css",
			"web/src/lib/js-dataflow.ts",
			"web/src/lib/visual-tokens.ts",
			"scripts/build-docs.ts",
			"scripts/docs/pilot.ts",
			"scripts/docs/theme.ts",
			"scripts/docs/capabilities.ts",
			"scripts/docs/capabilities-data.ts",
			"scripts/docs/llms.ts",
			"scripts/docs/publication-data.ts",
			"scripts/docs/publication.ts",
			"scripts/docs/guides.ts",
			"scripts/docs/style.css",
			"scripts/docs/client.js",
			"specs/tla/TodoLifecycle.tla",
			"edge/tsnet-mcp/handler.go",
		];
		for (const file of requiredInputs) {
			assert.equal(matchesDocsInput(file), true, `expected watcher to include ${file}`);
		}
	});

	test("watches every module reference directory on disk", () => {
		assert.ok(SUBSYSTEMS.length >= 8);
		for (const { dir } of SUBSYSTEMS) {
			assert.ok(statSync(join(ROOT, dir)).isDirectory(), dir);
			assert.equal(matchesDocsInput(`${dir}/sample.ts`), true, `watcher missing subsystem dir ${dir}/`);
		}
	});

	test("never watches generated outputs or test files that could cause loops", () => {
		const ignored = [
			...GENERATED_DOCS,
			"docs/llms.txt",
			"web/src/lib/js-dataflow.test.ts",
			"web/src/components/explorer/mesh-layout.test.ts",
			"node_modules/pkg/index.ts",
			"package.json",
		];
		assert.ok(GENERATED_DOCS.includes("web/src/components/teach/thread-map.svg"));
		for (const file of ignored) {
			assert.equal(matchesDocsInput(file), false, `expected watcher to ignore ${file}`);
		}
	});
});
