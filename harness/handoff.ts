// Model-only context handoff (pi-durable 1.10 ResetEntry / control.handoff, modeled on Pi Roam plugins/context/handoff.ts).
// Direct and model-only (`callers: ["model"]`): scripts never call it, and the model calls it only when the user asks to
// hand off or pivot to a fresh context. At the end of the tool round, pi-durable writes a `pi.reset` entry (`head: "self"`)
// with `text` as the first user message of the fresh context while keeping every earlier entry verbatim in log.sqlite.
import { defineTool } from "@earendil-works/pi-durable";

export const HANDOFF_MAX_CHARS = 100_000;

export const validateHandoffText = (raw: unknown): string => {
	if (typeof raw !== "string" || !raw.trim() || raw.length > HANDOFF_MAX_CHARS) {
		throw new Error(`handoff: pass { text } with a non-blank string of at most ${HANDOFF_MAX_CHARS} characters.`);
	}
	return raw;
};

export const handoffTool = () =>
	defineTool({
		name: "handoff",
		callers: ["model"],
		replay: "safe",
		description:
			"Hand off to a fresh context in this conversation, ONLY when the user asks for a handoff or fresh context " +
			"(never on your own — lossless compaction handles long context automatically). After this tool round, " +
			"the run continues with your `text` as its first message and earlier messages out of context while the " +
			"full transcript stays verbatim in log.sqlite (tools.history). Write a self-contained continuation: goal, " +
			"current state, decisions, open items, relevant files/commits.",
		parameters: {
			type: "object",
			properties: {
				text: { type: "string", description: "Self-contained continuation note for the fresh context (1..100,000 chars)" },
			},
			required: ["text"],
			additionalProperties: false,
		},
		execute: async (args: { text?: unknown }) => {
			const text = validateHandoffText(args?.text);
			return {
				output: [{ type: "text", text: "Handing off: a new context starts with your text." }],
				control: { handoff: text },
			};
		},
	});
