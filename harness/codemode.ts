import { defineExtension, wrapTool } from "@earendil-works/pi-durable";

// Code mode: the model may write one JavaScript script that calls these same tools (await tools.bash({ command }), ...)
// in a QuickJS sandbox, so a fan-out over many cels or files returns a few lines instead of every output. Scripts
// survive a restart: each result a script got is journaled and replayed, and its unfinished calls follow their own
// replay policy. read and write may rerun after a crash (reading again, or writing the same content again, is
// harmless); bash and edit may not (a command could act twice, an edit apply twice), so an interrupted one is reported
// to the script, or the model, as interrupted. todo is replay-safe already.
export const replaySafe = defineExtension({ name: "replay", wraps: ["read", "write"].map((name) => wrapTool({ name }, (tool) => ({ ...tool, replay: "safe" }))) });

// A thread's bash stops at BASH_CAP_S whatever timeout it asks for: the user's message waits behind a running tool
// And an unbounded grep held main for 2.4 h. Longer work goes to a job or the background.
export const BASH_CAP_S = 300;
export const bashCap = defineExtension({
	name: "bash-cap",
	wraps: [
		wrapTool({ name: "bash" }, (tool) => ({
			...tool,
			execute: async (args, api, context) => {
				const timeout = Math.min(args.timeout ?? BASH_CAP_S, BASH_CAP_S);
				try {
					return await tool.execute({ ...args, timeout }, api, context);
				} catch (e) {
					if (!/timed out/.test(String(e?.message))) throw e;
					throw new Error(`${e.message}. A thread's bash stops at ${BASH_CAP_S} s so the user's messages aren't held behind it: run longer work as a job (rexcel set) or in the background (nohup … &, then check).`);
				}
			},
		})),
	],
});
