// Public tool contracts from the actual definitions; never call execute or start an agent.
import type { DatabaseSync } from "node:sqlite";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { replaySafe, createLlmQuery } from "../../harness/codemode.ts";
import { artifactExtension } from "../../artifacts/tool.ts";
import { coreTools } from "../../harness/core-tools.ts";
import { LISTENER_TOOL } from "../../server/listeners.ts";

export function codemodeReference() {
	const deny = (): never => { throw new Error("Docs may not execute a tool or read installation state"); };
	const db = new Proxy({}, { get: deny }) as unknown as DatabaseSync;
	const llm = createLlmQuery({ concurrency: () => 4, maxCalls: () => 16, maxUsd: () => 1 });
	const coding = createCodingTools({});
	const cm = createCodemodeExtension({ sandbox: new CodemodeSandbox({ memoryLimitBytes: 256 << 20 }), globals: [llm.global] });
	const native = coreTools({ harness: deny, home: "/example/log", keysDb: db, memDb: db,
		listenerTool: { ...LISTENER_TOOL, execute: deny }, dbPath: "/example/log.sqlite" });
	const tools = [...(coding.tools ?? []), ...(cm.tools ?? []), ...(replaySafe.tools ?? []),
		...native, llm.tool, ...(artifactExtension.tools ?? [])];
	return tools.map(({ name, description, parameters, structuredOutputSchema, callers }) =>
		({ name, description: typeof description === "string" ? description : undefined, parameters, structuredOutputSchema, callers }))
		.sort((a,b) => a.name.localeCompare(b.name, "en"));
}
