import { test } from "node:test";
import assert from "node:assert/strict";
import { HANDOFF_MAX_CHARS, handoffTool, validateHandoffText } from "./handoff.ts";
import { RESET, toMessage } from "../server/messages.ts";

test("handoff validates non-blank text within bounds", () => {
	assert.equal(validateHandoffText("Goal: finish X"), "Goal: finish X");
	assert.throws(() => validateHandoffText(""));
	assert.throws(() => validateHandoffText("   \n\t  "));
	assert.throws(() => validateHandoffText(null));
	assert.throws(() => validateHandoffText("a".repeat(HANDOFF_MAX_CHARS + 1)));
});

test("handoff tool is model-only and emits control.handoff", async () => {
	const t = handoffTool();
	assert.deepEqual(t.callers, ["model"]);
	assert.equal(t.replay, "safe");
	const res = await t.execute({ text: "Continue from commit 542c85a." }, {} as any, {} as any);
	assert.deepEqual(res.control, { handoff: "Continue from commit 542c85a." });
});

test("server/messages renders pi.reset as an event marker", () => {
	const msg = toMessage({
		id: 42,
		kind: RESET,
		model: [{ role: "user", content: "Fresh context note." }],
	});
	assert.deepEqual(msg, {
		id: 42,
		role: "event",
		text: "[event · context handoff: earlier history is verbatim and searchable]\nFresh context note.",
	});
});
