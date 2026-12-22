import { defineExtension, wrapTool } from "@earendil-works/pi-durable";
import { byteLen } from "../server/codemode-calls.ts";

// Code mode: the model may write one JavaScript script that calls these same tools (await tools.bash({ command }), ...)
// in a QuickJS sandbox, so a fan-out over many cels or files returns a few lines instead of every output. Scripts
// survive a restart: each result a script got is journaled and replayed, and its unfinished calls follow their own
// replay policy. read and write may rerun after a crash (reading again, or writing the same content again, is
// harmless); bash and edit may not (a command could act twice, an edit apply twice), so an interrupted one is reported
// to the script, or the model, as interrupted. todo is replay-safe already.
export const replaySafe = defineExtension({ name: "replay", wraps: ["read", "write"].map((name) => wrapTool({ name } as any, (tool: any) => ({ ...tool, replay: "safe" }))) });

// A thread's bash stops at BASH_CAP_S whatever timeout it asks for: the user's message waits behind a running tool
// And an unbounded grep held main for 2.4 h. Longer work goes to a job or the background.
export const BASH_CAP_S = 300;
export const bashCap = defineExtension({
	name: "bash-cap",
	wraps: [
		wrapTool({ name: "bash" } as any, (tool: any) => ({
			...tool,
			subject: (args: any): Record<string, string> => {
				const raw = typeof args?.command === "string" ? args.command : "";
				const line =
					raw
						.split("\n")
						.map((l: string) => l.trim())
						.find((l: string) => l && !l.startsWith("#") && !/^export\s+PATH=/.test(l) && !/^cd\s+\S+$/.test(l)) ??
					raw.trim();
				return { command: line.slice(0, 160) };
			},
			execute: async (args: Record<string, any>, api: any, context: any) => {
				const timeout = Math.min(args?.timeout ?? BASH_CAP_S, BASH_CAP_S);
				try {
					return await tool.execute({ ...args, timeout }, api, context);
				} catch (e: unknown) {
					const msg = e instanceof Error ? e.message : String(e);
					if (!/timed out/.test(msg)) throw e;
					throw new Error(`${msg}. A thread's bash stops at ${BASH_CAP_S} s so the user's messages aren't held behind it: run longer work as a job (rexcel set) or in the background (nohup … &, then check).`);
				}
			},
		})),
	],
});

// Records the out-of-context output size of every nested codemode tool call (identified by toolCallId "<parent>/c<n>")
// so the Context-Boundary Execution Strip shows exact out -> in byte compression even after pi-durable prunes temp docs.
const METERED_TOOLS = ["read", "write", "edit", "bash", "history", "memory", "standing", "keys", "todo", "artifact", "sql", "pi.codemode.models.classify"];
export const codemodeMeter = (
	record: (nestedCallId: string, outBytes: number) => void,
	recordSys1?: (nestedCallId: string, result: unknown) => void,
) =>
	defineExtension({
		name: "codemode-meter",
		wraps: METERED_TOOLS.map((name) =>
			wrapTool({ name } as any, (tool: any) => ({
				...tool,
				execute: async (args: any, api: any, context: any) => {
					const res = await tool.execute(args, api, context);
					const cid = (api as any)?.callId;
					if (typeof cid === "string" && cid.includes("/")) {
						const payload = (res as any)?.structuredOutput ?? (res as any)?.content ?? res;
						const sz = byteLen(payload);
						record(cid, sz);
						if (name === "pi.codemode.models.classify" && recordSys1 && (res as any)?.structuredOutput) {
							recordSys1(cid, (res as any).structuredOutput);
						}
					}
					return res;
				},
			})),
		),
	});
