import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GENERATED_DOCS } from "./inputs.ts";

test("docs preview returns distinct verified snapshots without writing tracked outputs", (t) => {
	const cwd = resolve(import.meta.dirname, "../..");
	const dir = mkdtempSync(join(tmpdir(), "log preview "));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const run = (...args) => spawnSync("bun", ["scripts/build-docs.ts", "--preview", ...args], {
		cwd, encoding: "utf8", env: { ...process.env, TMPDIR: dir },
	});
	const tracked = () => GENERATED_DOCS.map(name => {
		const file = join(cwd, name);
		// The time too: a rewrite with the same bytes is still a write.
		return { bytes: readFileSync(file), written: statSync(file).mtimeMs };
	});
	const original = tracked();
	function snapshot() {
		const result = run();
		assert.equal(result.status, 0, result.stderr);
		const { url, sha256, started, ready } = JSON.parse(result.stdout);
		assert.ok(Date.parse(ready) >= Date.parse(started));
		assert.ok(fileURLToPath(url).startsWith(join(dir, "log-docs-")));
		const page = readFileSync(new URL(url));
		assert.equal(createHash("sha256").update(page).digest("hex"), sha256);
		assert.deepEqual(readFileSync(new URL("llms.txt", url)), readFileSync(join(cwd, "docs/llms.txt")));
		// The generated pictures sit beside the page, and the page embeds the same diagram.
		const diagram = readFileSync(new URL("thread-map.svg", url));
		assert.ok(page.includes(diagram.toString("base64")));
		const codemodeMap = readFileSync(new URL("codemode-map.svg", url));
		assert.ok(codemodeMap.length);
		assert.ok(page.includes(codemodeMap.toString("base64")));
		assert.ok(page.includes('src="codemode-map.svg"'));
		return url;
	}
	assert.notEqual(snapshot(), snapshot());
	const conflict = run("--check");
	assert.notEqual(conflict.status, 0);
	assert.equal(conflict.stdout, "");
	assert.deepEqual(tracked(), original);
});
