import test from "node:test";
import assert from "node:assert/strict";
import { MODELS } from "../harness/models.ts";
import { COMPACT_AT, compaction } from "./cost.ts";

test("every model threads can run on compacts at the same size", () => {
	assert.equal(COMPACT_AT, 400_000);
	for (const m of Object.values(MODELS)) assert.ok(compaction.modelOverrides[`${m.provider}/${m.modelId}`], `${m.modelId} has no compaction band`);
});
