// The pre-commit hook's checks (scripts/hooks/pre-commit runs this; `bun scripts/precommit.ts install` installs it).
// On what is staged: no new loose top-level file; no code file over CAP lines grows; no added comment carries
// backstory (a date or a brief name: that belongs in the commit message); then the type check (`bun run check`).
// A refusal says which rule and file; `git commit --no-verify` skips it when the failure is another thread's.
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CAP = 1000;
const TOP = new Set([".gitignore", ".npmrc", "README.md", "bun.lock", "bunfig.toml", "log.ts", "package.json", "tsconfig.json", "rexcel"]);
const CODE = /\.(ts|tsx|js|mjs|lua|swift|css)$/;
const BACKSTORY = /(\/\/|--|#|\*).*(\bBRIEF-|\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}:\d{2}\b)/;

const git = (...a: string[]) => spawnSync("git", a, { encoding: "utf8" }).stdout ?? "";
const root = git("rev-parse", "--show-toplevel").trim();

if (process.argv[2] === "install") {
	const hook = join(git("rev-parse", "--path-format=absolute", "--git-path", "hooks").trim(), "pre-commit");
	writeFileSync(hook, `#!/bin/sh\nexec "${process.execPath}" "${join(root, "scripts/precommit.ts")}"\n`);
	chmodSync(hook, 0o755);
	console.log(`installed ${hook}`);
	process.exit(0);
}

const bad: string[] = [];
const staged = git("diff", "--cached", "--name-status", "--diff-filter=ACMR").trim().split("\n").filter(Boolean).map((l) => {
	const parts = l.split("\t");
	return { status: parts[0][0], path: parts[parts.length - 1] };
});
const lines = (spec: string) => {
	const r = spawnSync("git", ["show", spec], { encoding: "utf8", maxBuffer: 1 << 28 });
	return r.status === 0 ? r.stdout.split("\n").length - 1 : 0;
};
for (const { status, path } of staged) {
	if (!path.includes("/") && status === "A" && !TOP.has(path)) bad.push(`loose: ${path} is a new top-level file; put it in a folder`);
	if (!CODE.test(path)) continue;
	const now = lines(`:${path}`);
	if (now > CAP) {
		const was = status === "A" ? 0 : lines(`HEAD:${path}`);
		if (now > was) bad.push(`size: ${path} grows to ${now} lines (cap ${CAP}${was > CAP ? `, was ${was}` : ""}); split it, or shrink it in the same commit`);
	}
	for (const l of git("diff", "--cached", "-U0", "--", path).split("\n"))
		if (l.startsWith("+") && !l.startsWith("+++") && BACKSTORY.test(l)) bad.push(`backstory: ${path}: ${l.slice(1).trim().slice(0, 120)}`);
}
if (staged.some((s) => /\.tsx?$/.test(s.path))) {
	const tsc = spawnSync(process.execPath, ["run", "check"], { cwd: root, encoding: "utf8" });
	if (tsc.status !== 0) bad.push(`types: bun run check fails\n${(tsc.stdout + tsc.stderr).trim().split("\n").slice(-12).join("\n")}`);
}
// How Log works' pictures: layout.json must be what layout.ts computes from graphs.ts (else a tab crashes on a missing box).
const TEACH = "web/src/components/teach/";
if (staged.some((s) => s.path === `${TEACH}graphs.ts` || s.path === `${TEACH}layout.ts`)) {
	const js = `const L = await import(${JSON.stringify(join(root, TEACH, "layout.ts"))}); process.stdout.write(L.serialize(await L.layoutAll()))`;
	const now = spawnSync("node", ["--input-type=module", "-e", js], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
	const stagedJson = spawnSync("git", ["show", `:${TEACH}layout.json`], { encoding: "utf8", maxBuffer: 1 << 28 }).stdout;
	if (now.status !== 0) bad.push(`layout: ${TEACH}layout.ts fails\n${now.stderr.trim().split("\n").slice(-6).join("\n")}`);
	else if (now.stdout !== stagedJson) bad.push(`layout: ${TEACH}layout.json is stale; run node ${TEACH}layout.ts and stage it`);
}
if (bad.length) {
	console.error(`pre-commit refused (scripts/precommit.ts):\n${bad.map((b) => `  ${b}`).join("\n")}`);
	process.exit(1);
}
