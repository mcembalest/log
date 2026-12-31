import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { LLMS_ENTRIES, llmsProblems, llmsUrl, readmeSummary, renderLlms } from "./llms.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (file: string) => (existsSync(join(ROOT, file)) ? readFileSync(join(ROOT, file), "utf8") : undefined);
const readme = read("README.md")!;
const text = renderLlms(readme);
const withFile = (file: string, content: string | undefined) => (f: string) => (f === file ? content : read(f));

describe("docs/llms.txt", () => {
	test("the tracked file is the generated one and keeps every rule", () => {
		assert.equal(read("docs/llms.txt"), text);
		assert.deepEqual(llmsProblems(text, read), []);
	});

	test("opens with the H1 and README.md's first sentence", () => {
		assert.ok(text.startsWith("# Log\n\n> Work on long-term goals in a consistent multi-threaded system with clients across devices and accounts.\n\n## "));
		assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"));
		assert.equal(readmeSummary("# Log\r\n\r\nVersion 1.2 works. More.\r\n"), "Version 1.2 works.");
		assert.throws(() => readmeSummary("# Log\n\n## How it works\n"), /must open with/);
	});

	test("links only to public markdown URLs, each once", () => {
		const urls = [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
		assert.deepEqual(urls, LLMS_ENTRIES.map((e) => llmsUrl(e.source)));
		assert.equal(new Set(urls).size, urls.length);
		assert.equal(llmsUrl("README.md"), "https://raw.githubusercontent.com/mcembalest/log/main/README.md");
		assert.equal(llmsUrl("docs/Log.md"), "https://mcembalest.github.io/log/Log.md");
		for (const source of ["server/config.ts", "docs/../secret.md", "docs/index.html"]) assert.throws(() => llmsUrl(source));
	});

	test("leaves internal and out-of-date docs out", () => {
		for (const name of ["ui-modernization-plan", "account-routing"]) assert.ok(!text.includes(name), name);
	});

	test("rejects edits that break the format or leak something private", () => {
		const cases: [string, RegExp][] = [
			[text.replace("# Log", "# Logs"), /first line must be # Log/],
			[text.replace("long-term goals", "goals"), /README\.md's first sentence/],
			[text + "Some prose\n", /not an H2 or a file list entry/],
			[text + "- [Plan](https://mcembalest.github.io/log/ui-modernization-plan.md): A plan\n", /not on the allowlist/],
			[text.replace(/^- \[README\].*\n/m, ""), /linked once, found 0/],
			[text.replace("What Log is", "What · Log is"), /a middot/],
			[text.replace("What Log is", "See /Users/someone/notes"), /home folder path/],
			[text.replace("What Log is", "See ~/.log-server"), /local path/],
			[text.replace("What Log is", "Ask someone@corp.test"), /email address/],
			[text.replace("What Log is", "At box.tail1234.ts.net"), /tailnet hostname/],
			[text.replace("What Log is", "Thread 123456"), /an id/],
			[text.replace("What Log is", "The Mesh"), /internal design term/],
		];
		for (const [edited, want] of cases) {
			assert.notEqual(edited, text);
			assert.match(llmsProblems(edited, read).join("\n"), want);
		}
	});

	test("rejects a linked file that is missing, private or not served as markdown", () => {
		const cases: [string | undefined, RegExp][] = [
			[undefined, /docs\/observe\.md is missing or empty/],
			["---\ntitle: x\n---\n# Observe\n", /front matter/],
			["# Observe\n\nRun it in /Users/someone/log\n", /home folder path/],
			["# Observe\n\nhttps://box.tail1234.ts.net\n", /tailnet hostname/],
		];
		for (const [content, want] of cases) assert.match(llmsProblems(text, withFile("docs/observe.md", content)).join("\n"), want);
		assert.deepEqual(llmsProblems(text, withFile("docs/observe.md", "# Observe\n\nmcp.example.ts.net you@example.com\n")), []);
	});
});
