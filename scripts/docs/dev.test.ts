import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { CAPABILITIES } from "./capabilities.ts";
import { GENERATED_DOCS, matchesDocsInput, SUBSYSTEMS } from "./inputs.ts";

const ROOT = resolve(import.meta.dirname, "../..");

describe("scripts/docs/dev.mjs build-input watcher", () => {
	test("watches every capability source and ground file referenced by docs", () => {
		const missed: string[] = [];
		for (const cap of CAPABILITIES) {
			for (const src of cap.sources) {
				if (!matchesDocsInput(src)) missed.push(`${cap.id} source: ${src}`);
			}
			for (const g of cap.grounding ?? []) {
				if (!matchesDocsInput(g.file)) missed.push(`${cap.id} ground: ${g.file}`);
			}
		}
		assert.deepEqual(missed, [], `watcher misses build inputs: ${missed.join(", ")}`);
	});

	test("watches phone SVG, Topos sources, subsystem modules, and prose docs", () => {
		const requiredInputs = [
			"README.md",
			"log.ts",
			"docs/Log.md",
			"docs/scoped-mcp.md",
			"files/files.ts",
			"files/folders.ts",
			"library/reading.ts",
			"web/file-runtime/ui.ts",
			"web/src/lib/vocabulary.ts",
			"explorer/sheaf.ts",
			"explorer/sheaf-scope.ts",
			"web/src/components/teach/thread-map.template.svg",
			"web/src/components/teach/thread-map-phone.svg",
			"web/src/components/teach/graphs.ts",
			"web/src/components/teach/scene.ts",
			"web/src/components/teach/layout.json",
			"web/src/components/ToposShell.tsx",
			"web/src/components/explorer/RoomLocalChart.tsx",
			"web/src/components/circuit-styles.css",
			"web/src/lib/js-dataflow.ts",
			"web/src/lib/visual-tokens.ts",
			"scripts/build-docs.ts",
			"scripts/docs/pilot.ts",
			"scripts/docs/theme.ts",
			"scripts/docs/capabilities.ts",
			"scripts/docs/capabilities-data.ts",
			"scripts/docs/llms.ts",
			"scripts/docs/publication-data.ts",
			"scripts/docs/publication.ts",
			"scripts/docs/guides.ts",
			"scripts/docs/style.css",
			"scripts/docs/client.js",
			"specs/tla/TodoLifecycle.tla",
			"edge/tsnet-mcp/handler.go",
		];
		for (const file of requiredInputs) {
			assert.equal(matchesDocsInput(file), true, `expected watcher to include ${file}`);
		}
	});

	test("watches every module reference directory on disk", () => {
		assert.ok(SUBSYSTEMS.length >= 8);
		for (const { dir } of SUBSYSTEMS) {
			assert.ok(statSync(join(ROOT, dir)).isDirectory(), dir);
			assert.equal(matchesDocsInput(`${dir}/sample.ts`), true, `watcher missing subsystem dir ${dir}/`);
		}
	});

	test("never watches generated outputs or test files that could cause loops", () => {
		const ignored = [
			...GENERATED_DOCS,
			"docs/llms.txt",
			"web/src/lib/js-dataflow.test.ts",
			"web/src/components/explorer/mesh-layout.test.ts",
			"node_modules/pkg/index.ts",
			"package.json",
		];
		assert.ok(GENERATED_DOCS.includes("web/src/components/teach/thread-map.svg"));
		for (const file of ignored) {
			assert.equal(matchesDocsInput(file), false, `expected watcher to ignore ${file}`);
		}
	});
});

// Hold the generator between writes. HTTP must remain available with a coherent
// pair, even if the child fails or the next save overtakes this one.
test("preview serves the last good page and diagram while coalescing saves and recovering", { timeout: 20_000 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "log-dev-"));
	const write = (path: string, text: string) => writeFileSync(join(dir, path), text);
	mkdirSync(join(dir, "scripts/docs"), { recursive: true });
	mkdirSync(join(dir, "docs"));
	copyFileSync(join(ROOT, "scripts/docs/dev.mjs"), join(dir, "scripts/docs/dev.mjs"));
	// Deliver directory events explicitly so a delayed/coalesced platform
	// notification cannot accidentally make the stale-build case pass.
	write("scripts/docs/inputs.ts", 'export const matchesDocsInput = name => name === "README.md", WATCH_SPECS = [{ dir: ".", filter: /^README[.]md$/ }];');
	write("driver.mjs", `
		import { startDevServer } from "./scripts/docs/dev.mjs";
		startDevServer((dir, options, notify) => process.stdin.on("data", () => notify("change", "README.md")));
	`);
	write("README.md", "first");
	execFileSync("git", ["init", "-q"], { cwd: dir });
	execFileSync("git", ["add", "README.md"], { cwd: dir });
	write("scripts/build-docs.ts", `
		import { existsSync, readFileSync, writeFileSync } from "node:fs";
		const text = readFileSync("README.md", "utf8");
		writeFileSync("docs/codemode-map.svg", text);
		if (text === "broken") throw Error("bad input");
		if (text === "slow") {
			writeFileSync("started", String(process.pid));
			while (!existsSync("release")) await Bun.sleep(10);
		}
		writeFileSync("docs/index.html", "<body>" + text + "</body>");
	`);
	const proc = spawn("bun", ["driver.mjs"], { cwd: dir, env: { ...process.env, DOCS_PORT: "0" }, stdio: ["pipe", "pipe", "ignore"] });
	const save = (value: string) => {
		write("README.md", value);
		proc.stdin.write("change\n");
	};
	const exit = new Promise(resolve => proc.once("exit", resolve));
	try {
		let url = "";
		proc.stdout.on("data", buf => { url ||= buf.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0] ?? ""; });
		const until = async (ok: () => boolean | Promise<boolean>) => {
			for (let i = 0; i < 300; i++) {
				if (await ok()) return;
				await sleep(10);
			}
			assert.fail("Timed out waiting for preview");
		};
		const get = async (path = "") => (await fetch(url + path, { signal: AbortSignal.timeout(2000) })).text();
		await until(async () => !!url && (await get()).includes("<body>first"));
		assert.equal((await fetch(url, { method: "POST" })).status, 403);
		assert.equal((await fetch(url + "README.md")).status, 404);
		save("slow");
		await until(() => existsSync(join(dir, "started")));
		assert.match(await get(), /<body>first/);
		assert.equal(await get("codemode-map.svg"), "first");
		write("README.md", "broken"); // Intentionally no event before or after release.
		write("release", "");
		const events = await fetch(url + "events", { signal: AbortSignal.timeout(4000) });
		const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader();
		let data = "";
		while (!data.includes("bad input")) {
			const msg = await reader.read();
			assert.ok(!msg.done);
			data += msg.value;
			assert.match(await get(), /<body>first/);
			assert.equal(await get("codemode-map.svg"), "first");
		}
		assert.match(await get(), /<body>first/);
		assert.equal(await get("codemode-map.svg"), "first");
		save("latest");
		await until(async () => (await get()).includes("<body>latest"));
		assert.equal(await get("codemode-map.svg"), "latest");
		await reader.cancel();

		// Shut down with a generator still blocked. No orphan should survive.
		rmSync(join(dir, "started"));
		rmSync(join(dir, "release"));
		save("slow");
		await until(() => existsSync(join(dir, "started")) && statSync(join(dir, "started")).size > 0);
		const pid = Number(readFileSync(join(dir, "started"), "utf8"));
		assert.ok(pid > 1);
		proc.kill();
		await exit;
		await until(() => {
			try { process.kill(pid, 0); return false; }
			catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH"; }
		});
	} finally {
		write("release", "");
		proc.kill();
		await exit;
		rmSync(dir, { recursive: true, force: true });
	}
});
