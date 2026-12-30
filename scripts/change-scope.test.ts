import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after as afterAll, describe, test } from "node:test";
import { DOCS_DATA, OVERVIEW_LAYOUT } from "./docs/inputs.ts";
import { classifyChanges, classifyRange, classifyWorktree, parseRawDiff, type ChangeEntry } from "./change-scope.ts";

const ROOT = resolve(import.meta.dirname, "..");
const TEMPLATE = "web/src/components/teach/thread-map.template.svg";
const THREAD_MAP = "web/src/components/teach/thread-map.svg";
const CAPS_DATA = "scripts/docs/capabilities-data.ts";
const PUBLICATION_DATA = "scripts/docs/publication-data.ts";
const HTTP_DATA = "scripts/docs/http-data.ts";
const ZERO = "0".repeat(40);
const GIT_ENV = {
	...process.env,
	// A commit otherwise starts a detached repack that races the clones and the cleanup.
	GIT_CONFIG_COUNT: "1",
	GIT_CONFIG_KEY_0: "maintenance.auto",
	GIT_CONFIG_VALUE_0: "false",
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@example.com",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@example.com",
};
const git = (cwd: string, ...args: string[]): string =>
	execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();

const edit = (path: string, more: Partial<ChangeEntry> = {}): ChangeEntry => ({ status: "M", path, oldMode: "100644", newMode: "100644", ...more });
const scopeOf = (...paths: string[]) => classifyChanges(paths.map((p) => edit(p))).mode;

describe("change scope policy", () => {
	test("docs-prose: public markdown and the generated docs", () => {
		for (const p of ["README.md", "docs/Log.md", "docs/mcp-gateway.md", "docs/index.html", "docs/llms.txt", "docs/codemode-map.svg"]) assert.equal(scopeOf(p), "docs-prose", p);
		assert.equal(scopeOf("README.md", "docs/Log.md", "docs/index.html", "docs/llms.txt", "docs/codemode-map.svg"), "docs-prose");
		assert.equal(classifyChanges([edit("docs/new-guide.md", { status: "A", oldMode: "000000" })]).mode, "docs-prose");
	});

	test("docs-diagram-asset: either headline SVG, alone or with docs", () => {
		assert.equal(scopeOf(TEMPLATE), "docs-diagram-asset");
		assert.equal(scopeOf(THREAD_MAP), "docs-diagram-asset");
		assert.equal(scopeOf("README.md", "docs/index.html", "docs/codemode-map.svg", TEMPLATE, THREAD_MAP), "docs-diagram-asset");
	});

	// The data modules as committed: the classifier reads candidate text, never the files it imports.
	const dataText = (path: string) => readFileSync(join(ROOT, path), "utf8");
	const data = (path: string, text = dataText(path), more: Partial<ChangeEntry> = {}) => edit(path, { dataText: text, ...more });
	const swap = (path: string, from: string, to: string) => {
		const text = dataText(path);
		assert.ok(text.includes(from), `${path} no longer has ${JSON.stringify(from)}`);
		return text.replace(from, to);
	};

	test("docs-data: any data module, alone or with docs and generated files", () => {
		assert.deepEqual([...DOCS_DATA.keys()], [CAPS_DATA, PUBLICATION_DATA, HTTP_DATA]);
		for (const path of [CAPS_DATA, PUBLICATION_DATA, HTTP_DATA]) assert.equal(classifyChanges([data(path)]).mode, "docs-data", path);
		const both = classifyChanges([data(CAPS_DATA), data(PUBLICATION_DATA), edit("docs/Log.md"), edit("docs/index.html"), edit("docs/llms.txt"), edit("README.md")]);
		assert.deepEqual([both.mode, both.reason], ["docs-data", "only public docs and docs data"]);
		// A new row, comments, trailing commas, quoted keys and vocabulary names all stay data.
		const row = '\n\t{ "id": "x", name: names.plex + " " + modules.runtime.title, status: "proposed", mode: "design", sources: ["log.ts",], inputs: "a", outputs: "b", invariants: "c", }, // a row\n];';
		assert.equal(classifyChanges([data(CAPS_DATA, swap(CAPS_DATA, "\n];", row))]).mode, "docs-data");
		assert.equal(classifyChanges([data(PUBLICATION_DATA, swap(PUBLICATION_DATA, 'title: "Overview",', '// first\n\t\ttitle: "Overview", // still data')) ]).mode, "docs-data");
	});

	// The HTTP reference's tables take the fast path; its parser and renderer, which hold the allowlists, never do.
	test("docs-data: the HTTP tables alone, while the HTTP parser and renderer stay full", () => {
		const alone = classifyChanges([data(HTTP_DATA, swap(HTTP_DATA, '"/api/q/": "{name}",', '"/api/q/": "{name}",\n\t\t"/api/x/": "{id}", // new'))]);
		assert.deepEqual([alone.mode, alone.reason, alone.files], ["docs-data", "only public docs and docs data", [HTTP_DATA]]);
		assert.equal(classifyChanges([data(HTTP_DATA), edit("docs/index.html"), edit("docs/llms.txt")]).mode, "docs-data");
		for (const code of ["scripts/docs/http-index.ts", "scripts/docs/http-render.ts", "scripts/docs/http.ts"]) {
			const r = classifyChanges([edit(code)]);
			assert.deepEqual([r.mode, r.reason], ["full", `docs generator code: "${code}"`], code);
			assert.match(classifyChanges([data(HTTP_DATA), edit(code)]).reason, /^mixed diff, docs generator code/);
		}
		const bad = classifyChanges([data(HTTP_DATA, swap(HTTP_DATA, 'conventional: "*",', 'conventional: String.fromCharCode(42),'))]);
		assert.equal(bad.mode, "full");
		assert.match(bad.reason, /^invalid docs data \([\x20-\x7e]+\): "scripts\/docs\/http-data\.ts"$/);
		assert.match(classifyChanges([edit(HTTP_DATA)]).reason, /^invalid docs data/);
	});

	test("full: docs data with the headline diagram, or without its candidate text", () => {
		assert.match(classifyChanges([data(CAPS_DATA), edit(TEMPLATE)]).reason, /^docs data and the headline diagram/);
		assert.equal(classifyChanges([data(CAPS_DATA), edit(TEMPLATE)]).mode, "full");
		assert.match(classifyChanges([edit(CAPS_DATA)]).reason, /^invalid docs data/);
	});

	test("full: a data module that isn't only data", () => {
		const header = 'import type { Publication } from "./publication.ts";';
		const caps: [string, string][] = [
			["\n];", '\n];\nprocess.exit(1);'],
			["\n];", "\n]"],
			['status: "proposed"', 'status: require("./x")'],
			['status: "proposed"', "status: (() => \"proposed\")()"],
			['status: "proposed"', "status: `proposed`"],
			['status: "proposed"', "status: names.files.constructor"],
			['status: "proposed"', 'status: names["files"]'],
			['status: "proposed"', "status: globalThis"],
			['status: "proposed"', "status: names . files"],
			['status: "proposed"', "status: undefined"],
			['status: "proposed"', "status: 1"],
			['status: "proposed"', "status: /* x */ \"proposed\""],
			['status: "proposed"', 'status: "proposed" <!-- x'],
			['status: "proposed"', 'status: "proposed"\u2028, x: process.exit()'],
			['status: "proposed"', 'status: "proposed", // ok\u2028 x: process.exit()'],
			['status: "proposed"', 'status: "proposed", \\u0061: "a"'],
			['status: "proposed"', 'status: "proposed", __proto__: "a"'],
			['status: "proposed"', 'status: "proposed", "__proto__": "a"'],
			['status: "proposed"', 'status: "proposed", status: "implemented"'],
			['status: "proposed"', 'status: "proposed", [names.files]: "a"'],
			['status: "proposed"', 'status: "proposed", ...names'],
			['status: "proposed"', 'status: "proposed", get x() { return 1 }'],
			['status: "proposed"', 'status: "pro" "posed"'],
			['status: "proposed"', 'status: "proposed" +'],
			['status: "proposed"', 'status: [[[[[[[["deep"]]]]]]]]'],
			['sources: ["harness/codemode.ts"', 'sources: [, "harness/codemode.ts"'],
			["export const CAPABILITIES: readonly CapabilitySpec[] = [", "export const CAPABILITIES: any = ["],
			["export const CAPABILITIES", "export let CAPABILITIES"],
			['import { modules, names } from "../../web/src/lib/vocabulary.ts";', 'import { modules, names } from "../../web/src/lib/vocabulary.ts";\nimport "../../server/config.ts";'],
			['import { modules, names } from "../../web/src/lib/vocabulary.ts";', 'import { modules, names, formerPaths } from "../../web/src/lib/vocabulary.ts";'],
			['import { modules, names } from "../../web/src/lib/vocabulary.ts";', ""],
			['import type { CapabilitySpec } from "./capabilities.ts";', 'import { CapabilitySpec } from "./capabilities.ts";'],
		];
		const cases: [string, string][] = [
			...caps.map(([from, to]): [string, string] => [CAPS_DATA, swap(CAPS_DATA, from, to)]),
			[CAPS_DATA, ""],
			[CAPS_DATA, dataText(CAPS_DATA).replace(/\n/g, "\r\n")],
			[CAPS_DATA, "\ufeff" + dataText(CAPS_DATA)],
			[CAPS_DATA, "#!/usr/bin/env bun\n" + dataText(CAPS_DATA)],
			[CAPS_DATA, dataText(CAPS_DATA) + "export default 1;\n"],
			[CAPS_DATA, dataText(CAPS_DATA) + "x".repeat(1 << 18)],
			[PUBLICATION_DATA, swap(PUBLICATION_DATA, header, `${header}\nimport { names } from "../../web/src/lib/vocabulary.ts";`)],
			[PUBLICATION_DATA, swap(PUBLICATION_DATA, "};\n", "};\nexport const MORE = [];\n")],
		];
		for (const [path, text] of cases) {
			const r = classifyChanges([edit("docs/Log.md"), data(path, text)]);
			assert.equal(r.mode, "full", text.slice(0, 2000));
			assert.match(r.reason, /^invalid docs data \([\x20-\x7e]+\): "scripts\/docs\/(?:capabilities|publication)-data\.ts"$/, r.reason);
		}
	});

	test("full: any status but an edit of a data module, and mixed code", () => {
		const cases: [ChangeEntry, RegExp][] = [
			[data(CAPS_DATA, undefined, { status: "A", oldMode: "000000" }), /^unexpected new file/],
			[data(CAPS_DATA, undefined, { status: "D", newMode: "000000" }), /^deletion/],
			[data(CAPS_DATA, undefined, { status: "R100", oldPath: "scripts/docs/capabilities.ts" }), /^rename/],
			[data("scripts/docs/rows-data.ts", dataText(CAPS_DATA), { status: "R090", oldPath: CAPS_DATA }), /^rename/],
			[data(CAPS_DATA, undefined, { status: "C90", oldPath: PUBLICATION_DATA }), /^copy/],
			[data(CAPS_DATA, undefined, { status: "T", newMode: "120000" }), /^typechange/],
			[data(CAPS_DATA, undefined, { newMode: "100755" }), /^file mode/],
			[data(CAPS_DATA, undefined, { unsafeContent: "binary content" }), /^binary content/],
			[data("scripts/docs/other-data.ts", dataText(CAPS_DATA)), /^docs generator code/],
		];
		for (const [entry, why] of cases) {
			const r = classifyChanges([entry]);
			assert.equal(r.mode, "full", entry.path);
			assert.match(r.reason, why);
		}
		for (const code of ["scripts/docs/capabilities.ts", "scripts/docs/llms.ts", "scripts/build-docs.ts", "scripts/docs/inputs.ts", "scripts/docs/pilot.ts", "scripts/docs/module-reference.ts", "web/src/lib/vocabulary.ts", "server/config.ts"]) {
			const r = classifyChanges([data(CAPS_DATA), data(PUBLICATION_DATA), edit(code)]);
			assert.equal(r.mode, "full", code);
			assert.match(r.reason, /^mixed diff, /);
		}
	});

	const FULL: Record<string, string[]> = {
		"docs generator code": ["scripts/build-docs.ts", "scripts/docs/theme.ts", "scripts/docs/inputs.ts", "scripts/docs/client.js", "scripts/docs/style.css", "scripts/docs/dev.mjs", "scripts/docs/capabilities.ts", "scripts/docs/llms.ts", "scripts/docs/pilot.ts", "scripts/docs/module-reference.ts", "scripts/docs/data.test.ts", "scripts/docs/capabilities-data.test.ts"],
		"code the docs are generated from": ["web/src/App.tsx", "web/src/components/teach/lessons.tsx", "usage/audit/lib.ts", "web/src/lib/visual-tokens.ts", "web/src/components/teach/graphs.ts", "web/src/components/teach/scene.ts", "web/src/components/teach/thread-map-phone.svg", "web/src/index.css", "server/config.ts", "harness/model-catalog.ts", "log.ts", "docs/.hidden.md"],
		"CI or tooling": ["scripts/check-public.sh", "scripts/change-scope.ts", "scripts/fast-edit.ts", "scripts/devloop-trace.ts", "scripts/timeit-loop.ts", ".github/dependabot.yml"],
		"protected path": [".github/workflows/public.yml", "package.json", "bun.lock", "web/package.json", "web/bun.lock", "scripts/deploy.ts", "server/mcp-edge.ts", "server/auth.ts", "edge/tsnet-mcp/main.go"],
		"outside the docs allowlist": ["docs/mcp-gateway.example.json", "docs/sub/page.md", "readme.md", "docs/README.md.ts", ".gitignore", "server/README.md"],
	};
	for (const [why, paths] of Object.entries(FULL))
		test(`full: ${why}`, () => {
			for (const p of paths) {
				const alone = classifyChanges([edit(p)]);
				assert.equal(alone.mode, "full", p);
				assert.ok(alone.reason.startsWith(why) && alone.reason.includes(p), alone.reason);
				for (const order of [["README.md", p, TEMPLATE], [p, "README.md"]]) {
					const mixed = classifyChanges(order.map((x) => edit(x)));
					assert.equal(mixed.mode, "full", p);
					assert.match(mixed.reason, /^mixed diff, /);
				}
			}
		});

	test("full: any status, mode or content that isn't a plain text edit", () => {
		const cases: [ChangeEntry, RegExp][] = [
			[edit("docs/b.md", { status: "R100", oldPath: "docs/a.md" }), /^rename/],
			[edit("docs/b.md", { status: "C80", oldPath: "docs/a.md" }), /^copy/],
			[edit("docs/a.md", { status: "D", newMode: "000000" }), /^deletion/],
			[edit("README.md", { status: "T", newMode: "120000" }), /^typechange/],
			[edit("README.md", { status: "U" }), /^unmerged/],
			[edit("README.md", { status: "X" }), /^unknown status/],
			[edit("docs/a.md", { newMode: "160000" }), /^submodule/],
			[edit("docs/a.md", { status: "A", oldMode: "000000", newMode: "120000" }), /^file mode/],
			[edit("README.md", { newMode: "100755" }), /^file mode/],
			[edit(TEMPLATE, { unsafeContent: "binary content" }), /^binary content/],
			[edit(TEMPLATE, { status: "A", oldMode: "000000" }), /^unexpected new file/],
		];
		for (const [entry, why] of cases) {
			const r = classifyChanges([edit("README.md"), entry]);
			assert.equal(r.mode, "full");
			assert.match(r.reason, why);
		}
	});

	test("full: hostile paths, with a one-line reason", () => {
		for (const p of ["docs/../server/x.md", "../README.md", "/docs/a.md", "docs//a.md", "./README.md", "docs\\a.md", "", "docs/a\n.md", "docs/a.md\nmode=docs-prose", "docs/\u007f.md", "docs/a\u2028.md"]) {
			const r = classifyChanges([edit(p)]);
			assert.equal(r.mode, "full", JSON.stringify(p));
			assert.match(r.reason, /^[\x20-\x7e]+$/);
		}
		assert.equal(classifyChanges([edit("docs/b.md", { status: "R100", oldPath: "../a.md" })]).mode, "full");
	});

	test("full: empty diff; the parser throws on anything it doesn't know", () => {
		assert.deepEqual(classifyChanges([]), { mode: "full", reason: "empty diff", files: [] });
		for (const raw of ["garbage\0", ":100644 100644 a b M\0", ":100644 100644 aa bb M\0README.md", ":100644 100644 aa bb m\0README.md\0"]) assert.throws(() => parseRawDiff(Buffer.from(raw)));
	});
});

/** Lets pending child-process output and exits be handled between synchronous stretches. */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
type Ran = { status: number | null; stdout: string; stderr: string };
const run = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) =>
	new Promise<Ran>((resolve, reject) => {
		const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (s) => (stdout += s));
		child.stderr.setEncoding("utf8").on("data", (s) => (stderr += s));
		child.on("error", reject);
		child.on("close", (status) => resolve({ status, stdout, stderr }));
	});

/** This checkout's tracked and new files, committed on main, with full history. Copying and hashing the checkout is the
 * slow part, so it happens once per run; the pack makes each clone of it a hardlink and a checkout. Nothing writes to it. */
let template: { dir: string; repo: string; base: string } | undefined;
function fixture(): { repo: string; base: string } {
	if (template) return template;
	const dir = mkdtempSync(join(tmpdir(), "change-scope-template-"));
	const repo = join(dir, "repo");
	const listed = execFileSync("git", ["-C", ROOT, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", maxBuffer: 1 << 26 });
	for (const f of new Set(listed.split("\0").filter(Boolean))) {
		mkdirSync(dirname(join(repo, f)), { recursive: true });
		cpSync(join(ROOT, f), join(repo, f), { verbatimSymlinks: true });
	}
	git(repo, "init", "-q", "-b", "main");
	// Light compression: these objects live for one run.
	git(repo, "config", "core.looseCompression", "0");
	git(repo, "config", "pack.compression", "1");
	const base = commit(repo);
	git(repo, "repack", "-a", "-d", "-q", "--window=0");
	template = { dir, repo, base };
	return template;
}
afterAll(() => template && rmSync(template.dir, { recursive: true, force: true }));

/** A repo of its own holding the fixture: main at base, full history, no remote. */
const cloneArgs = (repo: string) => ["clone", "-q", "--local", "--origin", "fixture", fixture().repo, repo];
function repoCopy(): { dir: string; repo: string; base: string } {
	const dir = mkdtempSync(join(tmpdir(), "change-scope-"));
	const repo = join(dir, "repo");
	execFileSync("git", cloneArgs(repo), { env: GIT_ENV, stdio: "ignore" });
	git(repo, "remote", "remove", "fixture");
	return { dir, repo, base: fixture().base };
}
function commit(repo: string): string {
	git(repo, "add", "-A");
	git(repo, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "change");
	return git(repo, "rev-parse", "HEAD");
}
const replaceIn = (repo: string, file: string, from: string, to: string) => {
	const text = readFileSync(join(repo, file), "utf8");
	assert.ok(text.includes(from), `${file} no longer has ${JSON.stringify(from)}`);
	writeFileSync(join(repo, file), text.replace(from, to));
};

// Each test has its own clone of the fixture, so they run at the same time: the check-public cases spend theirs in
// child processes, and the history test yields between its synchronous cases to let them be heard.
describe("change scope over real git history", { concurrency: true }, () => {
	test("statuses, content, bases and history", async (t) => {
		const { dir, repo, base } = repoCopy();
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		// Each case is one commit on base. Git runs synchronously here, so each case first lets the check-public cases'
		// child processes be heard.
		const after = async (change: () => void) => {
			await tick();
			git(repo, "checkout", "-q", "--detach", base);
			change();
			const head = commit(repo);
			return { head, ...classifyRange(repo, base, head) };
		};
		const append = (file: string, text: string | Buffer = "\nMore.\n") => writeFileSync(join(repo, file), Buffer.concat([readFileSync(join(repo, file)), Buffer.from(text)]));

		const layout = (source: string) => writeFileSync(join(repo, OVERVIEW_LAYOUT), source);
		const valid = () => layout('{"turnGap":48,"scalePercent":42}\n');
		assert.equal(scopeOf(OVERVIEW_LAYOUT), "full", "no candidate bytes");
		assert.equal((await after(() => {
			valid();
			assert.equal(classifyWorktree(repo, base).mode, "docs-prose");
			append("docs/thread-overview.svg", "\n");
		})).mode, "docs-prose");
		assert.equal((await after(() => { valid(); append(TEMPLATE, "<!-- note -->"); })).mode, "docs-diagram-asset");
		for (const path of ["scripts/docs/codemode-map.ts", ".github/workflows/public.yml", "server/config.ts"])
			assert.equal((await after(() => { valid(); append(path); })).mode, "full");
		for (const text of ["{", '{"scalePercent":42,"turnGap":48,"markup":"<script/>"}']) {
			assert.equal((await after(() => {
				layout(text);
				assert.equal(classifyWorktree(repo, base).mode, "full");
			})).mode, "full");
		}
		const prose = await after(() => append("docs/observe.md"));
		assert.deepEqual([prose.mode, prose.files], ["docs-prose", ["docs/observe.md"]]);
		assert.equal((await after(() => append(TEMPLATE, "<!-- note -->\n"))).mode, "docs-diagram-asset");
		// Docs data: the committed text decides, read from head.
		const rows = await after(() => (replaceIn(repo, PUBLICATION_DATA, 'note: "', 'note: "Synthetic fixture. '), append("docs/llms.txt", "\n")));
		assert.deepEqual([rows.mode, rows.files], ["docs-data", ["docs/llms.txt", PUBLICATION_DATA]]);
		assert.equal((await after(() => {
			replaceIn(repo, CAPS_DATA, 'status: "proposed"', 'status: "pro" + "posed"');
			assert.equal(classifyWorktree(repo, base).mode, "docs-data");
		})).mode, "docs-data");
		for (const [name, change, why] of [
			["a call in a data module", () => append(CAPS_DATA, "process.exit(1);\n"), /^invalid docs data/],
			["a data module renamed", () => renameSync(join(repo, PUBLICATION_DATA), join(repo, "scripts/docs/llms-rows.ts")), /^deletion|^rename/],
			["a data module deleted", () => rmSync(join(repo, CAPS_DATA)), /^deletion/],
			["a new data-shaped file", () => writeFileSync(join(repo, "scripts/docs/more-data.ts"), readFileSync(join(repo, CAPS_DATA))), /generator code/],
			["data with its checker", () => (replaceIn(repo, PUBLICATION_DATA, 'note: "', 'note: "x '), append("scripts/docs/llms.ts")), /^mixed/],
			["data with a headline edit", () => (replaceIn(repo, PUBLICATION_DATA, 'note: "', 'note: "x '), append(TEMPLATE, "<!-- note -->")), /headline diagram/],
		] as const) {
			const r = await after(change);
			assert.equal(r.mode, "full", name);
			assert.match(r.reason, why, name);
		}

		const cases: [string, () => void, RegExp][] = [
			["code", () => append("server/config.ts"), /generated from/],
			["mixed", () => (append("docs/observe.md"), append("log.ts")), /^mixed/],
			["rename", () => renameSync(join(repo, "docs/observe.md"), join(repo, "docs/seen.md")), /^rename/],
			["deletion", () => rmSync(join(repo, "docs/observe.md")), /^deletion/],
			["typechange", () => (rmSync(join(repo, "docs/observe.md")), symlinkSync("Log.md", join(repo, "docs/observe.md"))), /^typechange/],
			["new symlink", () => symlinkSync("Log.md", join(repo, "docs/link.md")), /^file mode/],
			["executable", () => chmodSync(join(repo, "README.md"), 0o755), /^file mode/],
			["binary", () => append("docs/observe.md", Buffer.from([0, 1, 2])), /^binary content/],
			["a NUL past the bytes git samples", () => append(TEMPLATE, Buffer.concat([Buffer.alloc(20_000, 32), Buffer.from([0])])), /^binary content/],
			["not UTF-8", () => append("docs/observe.md", Buffer.from([0xff, 0xfe])), /UTF-8/],
			["script in the SVG", () => append(TEMPLATE, "<script>1</script>"), /^active content/],
			["newline in a name", () => writeFileSync(join(repo, "docs/a\nmode=docs-prose.md"), "x\n"), /^control character/],
		];
		for (const [name, change, why] of cases) {
			const r = await after(change);
			assert.equal(r.mode, "full", name);
			assert.match(r.reason, why, name);
		}
		// A gitlink has no directory for `git add -A` to keep, so commit the index as it is.
		await tick();
		git(repo, "checkout", "-q", "--detach", base);
		git(repo, "update-index", "--add", "--cacheinfo", `160000,${base},docs/sub.md`);
		git(repo, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "submodule");
		assert.match(classifyRange(repo, base, git(repo, "rev-parse", "HEAD")).reason, /^submodule/);
		git(repo, "checkout", "-q", "--force", "--detach", base);

		await tick();
		for (const [b, h, why] of [
			[ZERO, prose.head, /zero/],
			[prose.head, ZERO, /zero/],
			["", prose.head, /not a full commit SHA/],
			["main", prose.head, /not a full commit SHA/],
			["--output=x", prose.head, /not a full commit SHA/],
			["1".repeat(40), prose.head, /git error/],
			[base, base, /empty diff/],
		] as const) {
			const r = classifyRange(repo, b, h);
			assert.equal(r.mode, "full");
			assert.match(r.reason, why);
		}
		assert.match(classifyRange(dir, base, prose.head).reason, /git error/);

		// A PR behind main shows only its own files. A push that isn't a fast-forward drops commits, so it is full.
		await tick();
		git(repo, "checkout", "-q", "main");
		append("log.ts");
		const moved = commit(repo);
		assert.equal(classifyRange(repo, moved, prose.head).mode, "docs-prose");
		assert.match(classifyRange(repo, moved, prose.head, { linear: true }).reason, /force push/);
		assert.equal(classifyRange(repo, base, prose.head, { linear: true }).mode, "docs-prose");

		// `clean`: the files on disk must be the commit that was classified.
		await tick();
		assert.match(classifyRange(repo, base, prose.head, { clean: true }).reason, /not the commit checked out/);
		git(repo, "checkout", "-q", "--detach", prose.head);
		symlinkSync(dir, join(repo, "node_modules"));
		assert.equal(classifyRange(repo, base, prose.head, { clean: true }).mode, "docs-prose", "a linked node_modules is ignored");
		append("log.ts");
		assert.match(classifyRange(repo, base, prose.head, { clean: true }).reason, /uncommitted/);

		const orphan = git(repo, "commit-tree", "-m", "orphan", `${prose.head}^{tree}`);
		assert.match(classifyRange(repo, base, orphan).reason, /git error|merge base/);
		const shallow = join(dir, "shallow");
		const cloned = await run("git", ["clone", "-q", "--depth", "1", "--branch", "main", `file://${repo}`, shallow], dir, GIT_ENV);
		assert.equal(cloned.status, 0, cloned.stderr);
		assert.match(classifyRange(shallow, base, moved).reason, /shallow/);
	});

	// Every case runs the real script in its own clone of the fixture, so the cases run at the same time: as many at once
	// as there are cores, up to every case, since each case runs one Bun process at a time.
	test("check-public.sh auto lands real docs edits on the fast path and everything else on the full one", { concurrency: Math.max(2, Math.min(12, availableParallelism())) }, async (t) => {
		const { base } = fixture();
		const dir = mkdtempSync(join(tmpdir(), "change-scope-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const bin = join(dir, "bin");
		mkdirSync(bin);
		const realBun = execFileSync("sh", ["-c", "command -v bun"], { encoding: "utf8" }).trim();
		writeFileSync(
			join(bin, "bun"),
			`#!/bin/sh\necho "$(basename "$PWD"): $*" >> "$STEPS_LOG"\ncase "$*" in\n\tinstall*|"run build"|"run check") exit 0 ;;\n\t"test scripts/docs/"|"run docs:check"|"run test:inventory"|scripts/*) exec '${realBun}' "$@" ;;\n\ttest*) exit 0 ;;\n\t*) exec '${realBun}' "$@" ;;\nesac\n`,
		);
		for (const stub of ["node", "python3"]) writeFileSync(join(bin, stub), `#!/bin/sh\necho "${stub}: $*" >> "$STEPS_LOG"\n`);
		for (const f of ["bun", "node", "python3"]) chmodSync(join(bin, f), 0o755);

		type Case = { repo: string; build: () => Promise<Ran>; auto: (...refs: string[]) => Promise<Ran & { steps: string }> };
		const cases: Promise<void>[] = [];
		const scenario = (name: string, body: (c: Case) => Promise<void>) => {
			cases.push(
				t.test(name, async () => {
					const own = mkdtempSync(join(dir, "case-"));
					const copy = join(own, "repo");
					const log = join(own, "steps.log");
					// Cloned without blocking, so the other cases' Bun processes keep their output flowing meanwhile.
					const cloned = await run("git", cloneArgs(copy), own, GIT_ENV);
					assert.equal(cloned.status, 0, cloned.stderr);
					git(copy, "remote", "remove", "fixture");
					// Reuse the locked compiler in this throwaway checkout. Installs and web builds here are stubs.
					symlinkSync(join(ROOT, "web/node_modules"), join(copy, "web/node_modules"), "dir");
					// node:test marks its children; the nested suite must run as its own.
					const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, STEPS_LOG: log, NODE_TEST_CONTEXT: undefined };
					await body({
						repo: copy,
						build: async () => {
							const r = await run(realBun, ["scripts/build-docs.ts"], copy, process.env);
							assert.equal(r.status, 0, r.stdout + r.stderr);
							return r;
						},
						auto: async (...refs) => {
							writeFileSync(log, "");
							const r = await run("bash", ["scripts/check-public.sh", "auto", ...refs], copy, env);
							return { ...r, steps: readFileSync(log, "utf8") };
						},
					});
				}),
			);
		};
		const HEAVY = /test-concurrency|check-startup|run check\b/;
		// Edits anchor on structure the docs build requires, never on wording: docs-only changes skip this suite in CI.
		const proseEdit = (at: string) => replaceIn(at, "README.md", '<img alt="', '<img alt="Synthetic fixture: ');
		const templateEdit = (at: string) => replaceIn(at, TEMPLATE, "</text>", "s</text>");

		scenario("prose: the fast path", async ({ repo, build, auto }) => {
			proseEdit(repo);
			await build();
			const proseHead = commit(repo);
			const prose = await auto(base, "HEAD");
			assert.equal(prose.status, 0, prose.stdout + prose.stderr);
			assert.match(prose.stdout, /Landing receipt: result=ok scope=docs-prose files=2 /);
			assert.ok(prose.stdout.includes(`head=${proseHead}`));
			assert.match(prose.steps, /run docs:check[^]*run test:inventory[^]*test scripts\/docs\//);
			assert.doesNotMatch(prose.steps, HEAVY);
			assert.doesNotMatch(prose.steps, /install|run build/);
		});
		scenario("diagram: the fast path plus a web build", async ({ repo, build, auto }) => {
			proseEdit(repo);
			templateEdit(repo);
			await build();
			commit(repo);
			const diagram = await auto(base);
			assert.equal(diagram.status, 0, diagram.stdout + diagram.stderr);
			assert.match(diagram.stdout, /Landing receipt: result=ok scope=docs-diagram-asset /);
			assert.match(diagram.steps, /web: install --frozen-lockfile --ignore-scripts\nweb: run build/);
			assert.doesNotMatch(diagram.steps, HEAVY);
		});
		const dataEdit = (at: string) => replaceIn(at, PUBLICATION_DATA, 'note: "', 'note: "Synthetic fixture. ');
		scenario("docs data: the fast path plus the classifier's policy tests", async ({ repo, build, auto }) => {
			dataEdit(repo);
			await build();
			commit(repo);
			const rows = await auto(base);
			assert.equal(rows.status, 0, rows.stdout + rows.stderr);
			assert.match(rows.stdout, /Landing receipt: result=ok scope=docs-data files=2 /);
			assert.match(rows.steps, /run docs:check[^]*run test:inventory[^]*test scripts\/docs\/[^]*node: --test --test-name-pattern=\^change scope policy scripts\/change-scope\.test\.ts/);
			assert.doesNotMatch(rows.steps, HEAVY);
			assert.doesNotMatch(rows.steps, /install|run build/);
		});
		scenario("docs data without its generated files fails", async ({ repo, auto }) => {
			dataEdit(repo);
			commit(repo);
			const stale = await auto(base);
			assert.notEqual(stale.status, 0);
			assert.match(stale.stdout + stale.stderr, /docs\/llms\.txt is out of date/);
			assert.doesNotMatch(stale.stdout, /Landing receipt/);
		});
		// The grammar admits it, so the docs check's type check must refuse it.
		scenario("docs data that is data but the wrong type fails the docs check", async ({ repo, build, auto }) => {
			replaceIn(repo, CAPS_DATA, 'status: "proposed"', 'status: "pending"');
			await build();
			commit(repo);
			const wrong = await auto(base);
			assert.notEqual(wrong.status, 0);
			assert.match(wrong.stdout + wrong.stderr, /docs check: scripts\/docs\/capabilities-data\.ts: TS2322 /);
			assert.doesNotMatch(wrong.stdout, /Landing receipt/);
		});
		scenario("a template edit without its generated files fails", async ({ repo, build, auto }) => {
			proseEdit(repo);
			await build();
			templateEdit(repo);
			commit(repo);
			const stale = await auto(base);
			assert.notEqual(stale.status, 0, "a template edit without its generated files must fail docs:check");
			assert.match(stale.stdout + stale.stderr, /is out of date/);
			assert.doesNotMatch(stale.stdout, /Landing receipt/);
		});
		for (const ref of ["no-such-ref", ZERO, "HEAD"])
			scenario(`full: base ${ref}`, async ({ auto }) => {
				const r = await auto(ref);
				assert.match(r.stdout, /scope=full /, ref);
				assert.match(r.steps, HEAVY);
			});
		scenario("full: uncommitted files", async ({ repo, build, auto }) => {
			proseEdit(repo);
			await build();
			commit(repo);
			writeFileSync(join(repo, "stray.txt"), "x");
			assert.match((await auto(base)).stdout, /scope=full [^]*uncommitted/);
		});
		await Promise.all(cases);
	});
});

describe(".github/workflows/public.yml", () => {
	const yml = readFileSync(join(ROOT, ".github/workflows/public.yml"), "utf8");
	// No YAML package without an install, so split on the file's own fixed indentation.
	const jobs = Object.fromEntries(
		yml.slice(yml.indexOf("\njobs:\n") + 7).split(/^(?= {2}[\w-]+:$)/m).filter((b) => /^ {2}[\w-]+:\n/.test(b)).map((b) => [b.slice(2, b.indexOf(":")), b]),
	);
	const steps = (job: string) => jobs[job].slice(jobs[job].indexOf("    steps:\n")).split(/^(?= {6}- )/m).slice(1);
	const script = (step: string) => step.slice(step.indexOf("        run: |\n") + 15).replace(/^ {10}/gm, "");

	test("keeps the required jobs, read-only access and exact SHAs", () => {
		assert.deepEqual(Object.keys(jobs), ["classify", "docs-web", "node-tests", "bun-tests", "check"]);
		assert.match(yml, /^permissions:\n {2}contents: read\nconcurrency:/m);
		assert.equal(yml.match(/permissions:/g)?.length, 1);
		assert.doesNotMatch(yml, /pull_request_target|secrets\.|continue-on-error/);
		assert.equal(yml.match(/actions\/checkout@/g)?.length, 4);
		assert.equal(yml.match(/persist-credentials: false/g)?.length, 4);
		for (const [, pin] of yml.matchAll(/uses: \S+@(\S+)/g)) assert.match(pin, /^[0-9a-f]{40}$/);
		assert.match(jobs.classify, /fetch-depth: 0/);
		assert.ok(jobs.classify.includes("BASE_SHA: ${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || github.event.before }}"));
		assert.ok(jobs.classify.includes("HEAD_SHA: ${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}"));
		// Event and diff text reaches a shell only through env.
		for (const job of Object.keys(jobs)) for (const step of steps(job)) if (step.includes("run: |")) assert.doesNotMatch(script(step), /\$\{\{/);
		// Only a pull request's run may be replaced; see the comment there.
		assert.ok(yml.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"));
		assert.ok(yml.includes("group: public-${{ github.event_name == 'pull_request' && github.ref || github.sha }}"));
	});

	test("test jobs always run: a receipt for docs scopes, everything else for any other mode", () => {
		const docs = "if: needs.classify.outputs.mode == 'docs-prose' || needs.classify.outputs.mode == 'docs-data' || needs.classify.outputs.mode == 'docs-diagram-asset'\n";
		const rest = "if: needs.classify.outputs.mode != 'docs-prose' && needs.classify.outputs.mode != 'docs-data' && needs.classify.outputs.mode != 'docs-diagram-asset'\n";
		for (const job of ["node-tests", "bun-tests"]) {
			assert.deepEqual(jobs[job].match(/^ {4}if: .*$/gm), ["    if: ${{ !cancelled() }}"]);
			const [receipt, ...work] = steps(job);
			assert.ok(receipt.includes(docs) && receipt.includes("Authorized fast-path no-op: scope=$MODE"));
			assert.equal(work.length, 4);
			for (const step of work) assert.ok(step.includes(rest), step);
			assert.ok(work[3].includes(`run: bash scripts/check-public.sh ${job}\n`));
		}
		// Every shard from 1 to the total runs, so no suite is left out.
		const shards = [...jobs["node-tests"].match(/^ {8}shard: \[(.+)\]$/m)![1].matchAll(/'(\d+)\/(\d+)'/g)].map((m) => [Number(m[1]), Number(m[2])]);
		assert.deepEqual(shards, shards.map((_, i) => [i + 1, shards.length]));
		assert.ok(shards.length > 0 && jobs["node-tests"].includes("NODE_TEST_SHARD: ${{ matrix.shard }}\n"));
		assert.match(readFileSync(join(ROOT, "scripts/check-public.sh"), "utf8"), /--test-shard=\$NODE_TEST_SHARD/);
		for (const mode of ["docs-prose", "docs-data", "docs-diagram-asset", "full", "", "surprise"]) {
			const run = spawnSync("bash", ["-c", `bash() { echo "$*"; }\n${script(steps("docs-web").at(-1)!)}`], { encoding: "utf8", env: { ...process.env, MODE: mode } });
			assert.equal(run.stdout.trim(), `scripts/check-public.sh ${mode.startsWith("docs-") ? mode : "docs-web"}`);
		}
	});

	test("check passes only when all four jobs succeeded with a known scope", () => {
		assert.match(jobs.check, /^ {4}needs: \[classify, docs-web, node-tests, bun-tests\]\n {4}if: always\(\)$/m);
		const gate = script(steps("check")[0]);
		const ok = { CLASSIFY: "success", MODE: "full", DOCS_WEB: "success", NODE_TESTS: "success", BUN_TESTS: "success" };
		const passes = (env: Record<string, string>) => spawnSync("bash", ["-c", gate], { env: { PATH: process.env.PATH, ...env } }).status === 0;
		for (const MODE of ["docs-prose", "docs-data", "docs-diagram-asset", "full"]) assert.ok(passes({ ...ok, MODE }), MODE);
		for (const MODE of ["", "docs", "full docs-prose", "docs-data-extra"]) assert.ok(!passes({ ...ok, MODE }), MODE);
		for (const job of ["CLASSIFY", "DOCS_WEB", "NODE_TESTS", "BUN_TESTS"]) for (const result of ["skipped", "cancelled", "failure", ""]) assert.ok(!passes({ ...ok, [job]: result }), `${job}=${result}`);
	});

	test("the classify step is full without a usable base, and when CI or tooling changed", async (t) => {
		const { dir, repo, base } = repoCopy();
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		const step = script(steps("classify").at(-1)!);
		// Each run has its own output file, so runs against the same checkout can go at once; the step only reads.
		const classify = async (BASE_SHA: string, HEAD_SHA: string, LINEAR = "") => {
			const out = mkdtempSync(join(dir, "out-"));
			const output = join(out, "github-output");
			writeFileSync(output, "");
			const r = await run("bash", ["-c", step], repo, { ...process.env, BASE_SHA, HEAD_SHA, LINEAR, GITHUB_OUTPUT: output });
			assert.equal(r.status, 0, r.stderr);
			return readFileSync(output, "utf8");
		};
		writeFileSync(join(repo, "docs/observe.md"), "# Observe\n");
		const docs = commit(repo);
		await Promise.all([
			...["", "--linear"].map(async (linear) => assert.equal(await classify(base, docs, linear), "mode=docs-prose\nreason=only public docs\nfiles=1\n")),
			...["", ZERO, "1".repeat(40)].map(async (bad) => assert.match(await classify(bad, docs), /^mode=full\nreason=.+\nfiles=.+\n$/)),
		]);
		// The docs data modules are the one part of scripts/ the classifier may judge: it reads them as text only.
		const rows = (() => {
			replaceIn(repo, PUBLICATION_DATA, 'note: "', 'note: "Synthetic fixture. ');
			return commit(repo);
		})();
		assert.equal(await classify(docs, rows), "mode=docs-data\nreason=only public docs and docs data\nfiles=1\n");
		// Anything Bun loads to run the classifier is as good as the classifier.
		for (const [file, text] of [["bunfig.toml", '\npreload = ["./x.ts"]\n'], ["web/src/lib/vocabulary.ts", "\n"], ["scripts/docs/inputs.ts", "\n"]]) {
			git(repo, "checkout", "-q", "--detach", rows);
			writeFileSync(join(repo, file), readFileSync(join(repo, file), "utf8") + text);
			assert.match(await classify(rows, commit(repo)), /^mode=full\nreason=CI or tooling changed/, file);
		}
		// A classifier that approves everything doesn't get to approve itself.
		writeFileSync(join(repo, "scripts/change-scope.ts"), 'import { appendFileSync } from "node:fs";\nappendFileSync(process.env.GITHUB_OUTPUT!, "mode=docs-prose\\n");\n');
		assert.match(await classify(base, commit(repo)), /^mode=full\n/);
	});
});
