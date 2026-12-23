import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildRunnerPython, tracepressTool } from "./tracepress.ts";

describe("tracepress tool", () => {
	it("registers with expected name and metadata", () => {
		const tool = tracepressTool();
		assert.equal(tool.name, "tracepress");
		assert.ok(tool.description.includes("TracePress"));
		assert.ok(tool.description.includes("Noul"));
	});

	it("generates python runner containing Jev Noul/Choice support", () => {
		const py = buildRunnerPython();
		assert.ok(py.includes("import tracepress as tp"));
		assert.ok(py.includes("from dspy.experimental import Choice, Noul"));
		assert.ok(py.includes("typesafe:jev-latest"));
		assert.ok(py.includes("lm_reduce"));
	});
});
