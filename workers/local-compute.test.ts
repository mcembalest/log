import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listLocalModels, resolveModelPath, runLocalCompletion } from "./local-compute.ts";
import { readRun } from "../server/runs.ts";
import { stateDb } from "../server/state.ts";

test("listLocalModels & resolveModelPath pick largest GGUF and match substrings", () => {
	const dir = mkdtempSync(join(tmpdir(), "local-models-"));
	try {
		writeFileSync(join(dir, "small.gguf"), Buffer.alloc(1024));
		writeFileSync(join(dir, "Qwen3-4B-Q4_K_M.gguf"), Buffer.alloc(4096));
		writeFileSync(join(dir, "ignore.bin"), Buffer.alloc(8192));
		const ms = listLocalModels([dir]);
		assert.equal(ms.length, 2);
		assert.equal(ms[0].name, "Qwen3-4B-Q4_K_M.gguf");
		assert.equal(resolveModelPath(undefined, [dir]), join(dir, "Qwen3-4B-Q4_K_M.gguf"));
		assert.equal(resolveModelPath("small", [dir]), join(dir, "small.gguf"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("runLocalCompletion talks to OpenAI-compatible llama-server and writes $0 run to log.sqlite", async () => {
	const home = mkdtempSync(join(tmpdir(), "local-run-"));
	const srv = createServer((req, res) => {
		if (req.url === "/v1/models") {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ data: [{ id: "Qwen3-4B-Q4_K_M.gguf" }] }));
			return;
		}
		if (req.url === "/v1/chat/completions") {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					choices: [{ message: { content: "42\ncomputed locally" } }],
					usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
				}),
			);
			return;
		}
		res.writeHead(404).end();
	});
	await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
	const addr = srv.address() as { port: number };
	try {
		stateDb(home);
		const out = await runLocalCompletion({ prompt: "what is 6*7?", url: `http://127.0.0.1:${addr.port}`, name: "smoke-local", home });
		assert.equal(out.status, "DONE");
		assert.equal(out.tokens, 17);
		assert.equal(out.content, "42\ncomputed locally");
		const row = readRun(out.id, home);
		assert.ok(row);
		assert.equal(row.status, "DONE");
		assert.equal(row.cost, 0);
		assert.equal(row.result, "DONE: 42");
	} finally {
		srv.close();
		rmSync(home, { recursive: true, force: true });
	}
});
