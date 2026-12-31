import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

// workers/cli is the CLI; ./rexcel is its alias. Every way in must see the same repo root and the same commands.
const ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), "log-cli-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const link = join(tmp, "rexcel");
symlinkSync(join(ROOT, "rexcel"), link);

const run = (bin: string, ...args: string[]) =>
	execFileSync(bin, args, { encoding: "utf8", cwd: tmp, env: { PATH: process.env.PATH, HOME: tmp, LOG_HOME: join(tmp, "home") } });
const entries = { cli: join(ROOT, "workers/cli"), shim: join(ROOT, "rexcel"), symlink: link };

describe("workers/cli and the rexcel alias", () => {
	test("resolve the same repo root", () => {
		for (const [how, bin] of Object.entries(entries)) assert.equal(realpathSync(run(bin, "root").trim()), ROOT, how);
	});

	test("print the same help, naming itself and its alias", () => {
		const help = run(entries.cli, "help");
		assert.match(help, /^Log's worker and Rex command line/);
		assert.match(help, /`rexcel` at the repo root is a compatibility alias/);
		for (const cmd of ["run", "status", "jobs", "land", "tidy", "root"]) assert.match(help, new RegExp(`rexcel ${cmd}\\b`));
		assert.equal(run(entries.shim, "help"), help);
		assert.equal(run(entries.symlink, "-h"), help);
	});

	test("refuse an unknown command the same way", () => {
		for (const [how, bin] of Object.entries(entries)) {
			assert.throws(() => run(bin, "no-such-command"), (e: any) => e.status === 2 && /no command no-such-command/.test(String(e.stderr)), how);
		}
	});
});
