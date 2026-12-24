import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalAdapter, LOCAL_PROVIDER_ID, localModelRef, readLocalConfig } from "./local.ts";
import { change } from "../server/config.ts";

test("local endpoint config saves, reads, normalizes trailing slash, and clears cleanly", () => {
	const home = mkdtempSync(join(tmpdir(), "log-local-"));
	try {
		assert.equal(readLocalConfig(home), undefined);
		assert.equal(localModelRef(home), undefined);

		change({ set: { "local.url": "http://127.0.0.1:11434/v1///", "local.model": "qwen3-coder:32b", "local.context": 65536 } }, "test", home);
		const saved = readLocalConfig(home);
		assert.equal(saved?.baseUrl, "http://127.0.0.1:11434/v1");
		assert.equal(saved?.modelId, "qwen3-coder:32b");
		assert.equal(saved?.contextWindow, 65536);
		assert.deepEqual(localModelRef(home), { provider: LOCAL_PROVIDER_ID, modelId: "qwen3-coder:32b" });

		const adapter = createLocalAdapter(home);
		assert.equal(adapter.providerId, LOCAL_PROVIDER_ID);
		assert.equal(adapter.models?.length, 1);
		assert.equal(adapter.models?.[0]?.alias, "Local");
		assert.match(adapter.describe?.({ modelId: "qwen3-coder:32b" }) ?? "", /127\.0\.0\.1:11434\/v1/);

		change({ set: { "local.url": null, "local.model": null } }, "test", home);
		assert.equal(readLocalConfig(home), undefined);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
