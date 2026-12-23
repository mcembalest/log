import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalAdapter, LOCAL_PROVIDER_ID, localModelRef, readLocalConfig, saveLocalConfig } from "./local.ts";

test("local endpoint config saves, reads, normalizes trailing slash, and clears cleanly", () => {
	const home = mkdtempSync(join(tmpdir(), "log-local-"));
	const prevUrl = process.env.LOCAL_LLM_URL;
	const prevModel = process.env.LOCAL_LLM_MODEL;
	delete process.env.LOCAL_LLM_URL;
	delete process.env.LOCAL_LLM_MODEL;
	try {
		assert.equal(readLocalConfig(home), undefined);
		assert.equal(localModelRef(home), undefined);

		const saved = saveLocalConfig(home, { baseUrl: "http://127.0.0.1:11434/v1///", modelId: "qwen3-coder:32b", contextWindow: 65536 });
		assert.equal(saved?.baseUrl, "http://127.0.0.1:11434/v1");
		assert.equal(saved?.modelId, "qwen3-coder:32b");
		assert.equal(saved?.contextWindow, 65536);
		assert.deepEqual(localModelRef(home), { provider: LOCAL_PROVIDER_ID, modelId: "qwen3-coder:32b" });

		const adapter = createLocalAdapter(home);
		assert.equal(adapter.providerId, LOCAL_PROVIDER_ID);
		assert.equal(adapter.models?.length, 1);
		assert.equal(adapter.models?.[0]?.alias, "Local");
		assert.match(adapter.describe?.({ modelId: "qwen3-coder:32b" }) ?? "", /127\.0\.0\.1:11434\/v1/);

		assert.equal(saveLocalConfig(home, null), undefined);
		assert.equal(readLocalConfig(home), undefined);
	} finally {
		if (prevUrl !== undefined) process.env.LOCAL_LLM_URL = prevUrl;
		if (prevModel !== undefined) process.env.LOCAL_LLM_MODEL = prevModel;
		rmSync(home, { recursive: true, force: true });
	}
});
