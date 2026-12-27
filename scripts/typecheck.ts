// The type check (`bun run check`): tsc over every server .ts file (tsconfig.json), held to scripts/type-debt.json,
// each file's count of strict errors. A file over its count fails; a file under it is reported, and
// `bun scripts/typecheck.ts --update` writes the lower counts. Files with unstaged edits (another thread's work
// in progress) only warn, so one thread's half-done edit doesn't block another's commit.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "..")); // Node too: land checks run in the job container
const DEBT = join(root, "scripts/type-debt.json");
const tsc = spawnSync(join(root, "node_modules/.bin/tsc"), ["-p", "."], { cwd: root, env: { ...process.env, PWD: root }, encoding: "utf8", maxBuffer: 1 << 28 });
const out = (tsc.stdout ?? "") + (tsc.stderr ?? "");
const now: Record<string, number> = {};
const loose: string[] = [];
for (const l of out.split("\n")) {
	const m = /^(\S[^(]*)\(\d+,\d+\): error TS/.exec(l);
	if (m) {
		const f = relative(root, resolve(root, m[1])).replace(/\\/g, "/");
		now[f] = (now[f] ?? 0) + 1;
	} else if (/error TS/.test(l)) loose.push(l);
}
if (tsc.error || tsc.signal || loose.length || (tsc.status !== 0 && !Object.keys(now).length)) {
	console.error(`typecheck: tsc failed outright\n${tsc.error ?? (loose.slice(0, 12).join("\n") || tsc.signal || `exit ${tsc.status}`)}`);
	process.exit(1);
}
const extraFile = join(root, "installation/type-debt.json");
const extra: Record<string, number> = existsSync(extraFile) ? JSON.parse(readFileSync(extraFile, "utf8")) : {};
const sorted = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
if (process.argv[2] === "--update") {
	const entries = Object.entries(now);
	const save = (file: string, privateFile: boolean) => writeFileSync(file, JSON.stringify(sorted(Object.fromEntries(
		entries.filter(([name]) => Object.hasOwn(extra, name) === privateFile))), null, "\t") + "\n");
	save(DEBT, false);
	if (existsSync(extraFile)) save(extraFile, true);
	console.log(`type-debt: ${Object.values(now).reduce((a, b) => a + b, 0)} errors in ${Object.keys(now).length} files`);
	process.exit(0);
}
const debt: Record<string, number> = { ...extra, ...JSON.parse(readFileSync(DEBT, "utf8")) };
const dirty = new Set(spawnSync("git", ["diff", "--name-only"], { cwd: root, encoding: "utf8" }).stdout.split("\n").filter(Boolean));
const fail: string[] = [];
const warn: string[] = [];
let lower = 0;
for (const f of new Set([...Object.keys(now), ...Object.keys(debt)])) {
	const n = now[f] ?? 0, d = debt[f] ?? 0;
	if (n < d) lower += d - n;
	if (n <= d) continue;
	const line = `${f}: ${n} type errors (debt ${d})`;
	(dirty.has(f) ? warn : fail).push(line);
}
if (warn.length) console.warn(`typecheck: over debt with unstaged edits (not blocking):\n  ${warn.join("\n  ")}`);
if (lower) console.log(`typecheck: ${lower} fewer errors than type-debt.json; bun scripts/typecheck.ts --update to lock them in`);
if (fail.length) {
	console.error(`typecheck: over debt (fix them; \`bun run check:all\` lists every error):\n  ${fail.join("\n  ")}`);
	process.exit(1);
}
