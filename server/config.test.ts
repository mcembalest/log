import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { change, changesOf, checked, conf, config, generations, importOld, plan, SCHEMA } from "./config.ts";
import { set, setDoc } from "./state.ts";

const withHome = (fn: (home: string) => void) => {
	const home = mkdtempSync(join(tmpdir(), "log-config-"));
	writeFileSync(join(home, "log.sqlite"), "");
	try {
		fn(home);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
};
const repo = join(import.meta.dirname, "..");
const grep = (...a: string[]) => spawnSync("git", ["grep", "--untracked", "-n", ...a], { cwd: repo, encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);

test("every default is a value its own setting accepts", () => {
	for (const [p, f] of Object.entries(SCHEMA)) if (f.default !== "") assert.deepEqual(checked(p, f.default), f.default, p);
});

test("a change is one generation; going back is another; the same value is none", () =>
	withHome((home) => {
		assert.equal(conf("nightly.time", home), "23:30");
		change({ set: { "nightly.time": "22:00", "nightly.on": false } }, "User", home);
		change({ set: { "nightly.on": true } }, "User", home);
		assert.deepEqual(change({ set: { "nightly.on": true } }, "User", home), []);
		assert.equal(generations(home).length, 2);
		assert.deepEqual(generations(home)[0].set, { "nightly.time": "22:00" }); // back at its default: no override
		change({ to: 1 }, "User", home);
		assert.equal(conf("nightly.on", home), false);
		const [now, before] = generations(home);
		assert.deepEqual([now.n, changesOf(now, before).map((c) => c.path)], [3, ["nightly.on"]]);
		change({ set: { "nightly.time": null } }, "User", home);
		assert.equal(conf("nightly.time", home), "23:30");
	}));

test("one bad value refuses the whole change", () =>
	withHome((home) => {
		for (const bad of [{ "nightly.time": "25:00" }, { "limits.gates": 0 }, { "workers.account": "nobody" }, { "backup.chain": ["Opus", "Opus"] }, { "no.such": 1 }])
			assert.throws(() => change({ set: { "nightly.on": false, ...bad } }, "User", home));
		assert.throws(() => plan({ to: 9 }, home));
		assert.equal(generations(home).length, 0);
	}));

test("the first generation is what Log was running on", () =>
	withHome((home) => {
		set("models", "default", { model: "opus", account: "personal" }, home);
		set("anthropic", "account", { account: "personal" }, home);
		setDoc("neon", { plan: "key" }, home);
		setDoc("night", { routine: "23:30", enabled: true, beside: ".00" }, home);
		importOld(home, "Opus");
		importOld(home, "Fable"); // once
		assert.deepEqual(generations(home).map((g) => g.set), [{ "threads.account": "personal", "threads.neonPlan": "key", "workers.model": "opus", "workers.account": "personal" }]);
		assert.equal(config(home)["nightly.account"], "ap");
	}));

test("every setting is read by something, and nothing else decides one", () => {
	const code = grep("-hE", "conf\\(", "--", "*.ts", ":!server/config.ts", ":!*.test.ts").join("\n");
	for (const p of Object.keys(SCHEMA)) {
		const [group, name] = p.split(".");
		assert.ok(code.includes(`"${p}"`) || (["workers", "nightly"].includes(group) && code.includes(`\`\${group}.${name}\``)), `nothing reads ${p}`);
	}
	assert.deepEqual(grep("-E", "\\b(get|set|getDoc|setDoc)\\(\"(config|night|neon|models)\"", "--", "*.ts", ":!server/config.ts", ":!*.test.ts"), []);
});
