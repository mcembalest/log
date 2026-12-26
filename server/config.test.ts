import { backupSettings, voiceSettings, sharingSettings, scanControlPort } from "./integrations.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { change, changesOf, checked, conf, config, configFile, exportConfig, generations, importOld, importTopology, inspectFile, plan, reconcileFile, SCHEMA } from "./config.ts";
import { set, setDoc } from "./state.ts";

const withHome = async (fn: (home: string) => void | Promise<void>) => {
	const home = mkdtempSync(join(tmpdir(), "log-config-"));
	writeFileSync(join(home, "log.sqlite"), "");
	try {
		await fn(home);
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
		// Mirrored atomically to config.json
		assert.deepEqual(JSON.parse(readFileSync(configFile(home), "utf8")), { "nightly.time": "22:00" });
		change({ to: 1 }, "User", home);
		assert.equal(conf("nightly.on", home), false);
		const [now, before] = generations(home);
		assert.deepEqual([now.n, changesOf(now, before).map((c) => c.path)], [3, ["nightly.on"]]);
		change({ set: { "nightly.time": null } }, "User", home);
		assert.equal(conf("nightly.time", home), "23:30");
	}));

test("declarative replace resets omitted keys to defaults, and external config.json edits reconcile explicitly into generations", () =>
	withHome(async (home) => {
		change({ set: { "nightly.time": "22:00", "codemode.llmMaxUsd": 5 } }, "User", home);
		// replace drops nightly.time back to default and sets limits.gates
		change({ replace: { "codemode.llmMaxUsd": 4, "limits.gates": 12 } }, "User", home);
		assert.equal(conf("nightly.time", home), "23:30");
		assert.equal(conf("codemode.llmMaxUsd", home), 4);
		assert.equal(conf("limits.gates", home), 12);
		assert.deepEqual(exportConfig(home), { "codemode.llmMaxUsd": 4, "limits.gates": 12 });

		// Hand-edit config.json on disk: inspectFile is observational until reconcileFile applies it
		const p = configFile(home);
		writeFileSync(p, JSON.stringify({ "codemode.llmMaxUsd": 6, "backups.keepDaily": 7 }, null, 2));
		assert.equal(inspectFile(home).status, "pending");
		assert.equal(conf("codemode.llmMaxUsd", home), 4);
		const res = await reconcileFile({ home });
		assert.equal(res.ok, true);
		assert.equal(conf("codemode.llmMaxUsd", home), 6);
		assert.equal(conf("backups.keepDaily", home), 7);
		assert.equal(conf("limits.gates", home), 8); // omitted -> reset to default
		assert.equal(inspectFile(home).status, "in-sync");

		// Malformed config.json fails closed without clobbering active generation
		writeFileSync(p, "{not json");
		assert.equal(inspectFile(home).status, "invalid");
		const bad = await reconcileFile({ home });
		assert.equal(bad.ok, false);
		assert.equal(conf("codemode.llmMaxUsd", home), 6);
	}));

test("fresh install with only config.json (no log.sqlite yet) reads directly from config.json", () => {
	const home = mkdtempSync(join(tmpdir(), "log-config-fresh-"));
	try {
		writeFileSync(join(home, "config.json"), JSON.stringify({ "system.port": 5050, "places.ref": "Library" }));
		assert.equal(existsSync(join(home, "log.sqlite")), false);
		assert.equal(conf("system.port", home), 5050);
		assert.equal(conf("places.ref", home), "Library");
		assert.equal(existsSync(join(home, "log.sqlite")), false);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

test("one bad value refuses the whole change", () =>
	withHome((home) => {
		for (const bad of [{ "nightly.time": "25:00" }, { "limits.gates": 0 }, { "workers.account": "nobody" }, { "backup.chain": ["Opus", "Opus"] }, { "no.such": 1 }])
			assert.throws(() => change({ set: { "nightly.on": false, ...bad } }, "User", home));
		assert.throws(() => plan({ to: 9 }, home));
		assert.equal(generations(home).length, 0);
	}));

test("the first generation is what Log was running on, plus organs.json and places.json", () =>
	withHome((home) => {
		set("models", "default", { model: "opus", account: "personal" }, home);
		set("anthropic", "account", { account: "personal" }, home);
		setDoc("neon", { plan: "key" }, home);
		setDoc("night", { routine: "23:30", enabled: true, beside: ".00" }, home);
		writeFileSync(join(home, "organs.json"), JSON.stringify({ workers: 16685, todos: 16694 }));
		writeFileSync(join(home, "places.json"), JSON.stringify({ ref: "Library" }));
		importOld(home, "Opus");
		importOld(home, "Fable"); // once
		assert.equal(conf("workers.model", home), "opus");
		assert.equal(conf("organs.workers", home), 16685);
		assert.equal(conf("organs.todos", home), 16694);
		assert.equal(conf("places.ref", home), "Library");
		assert.equal(config(home)["nightly.account"], "ap");
		assert.equal(importTopology(home).length, 0); // idempotent
		assert.equal(existsSync(configFile(home)), true);
	}));

test("every setting is read by something, and nothing else decides one", () => {
	const code = grep("-hE", "conf\\(", "--", "*.ts", ":!server/config.ts", ":!*.test.ts").join("\n");
	for (const p of Object.keys(SCHEMA)) {
		const [group, name] = p.split(".");
		const direct = code.includes(`"${p}"`);
		const template =
			(["workers", "nightly"].includes(group) && code.includes(`\`\${group}.${name}\``)) ||
			(group === "places" && code.includes("`places.${k}`")) ||
			(group === "organs" && code.includes("`organs.${r}`")) ||
			(group === "visual" && code.includes("`visual.${k}`"));
		assert.ok(direct || template, `nothing reads ${p}`);
	}
	assert.deepEqual(grep("-E", "(^|[^[:alnum:]_])(get|set|getDoc|setDoc)\\(\"(config|night|neon|models)\"", "--", "*.ts", ":!server/config.ts", ":!*.test.ts"), []);
	assert.deepEqual(grep("-E", "readFileSync\\([^)]*(organs|places)\\.json", "--", "*.ts", ":!server/config.ts", ":!*.test.ts"), []);
});

test("optional integrations read the selected installation without loading private adapters", () =>
	withHome(home => {
		change({ set: { "backups.keepDaily": 6, "backups.r2Bucket": "fixture-bucket", "wiring.voiceBucket": "voice", "wiring.shareKv": "fixture", "system.scanPort": 5555 } }, "test", home);
		assert.deepEqual(backupSettings(home), { keepDaily: 6, bucket: "fixture-bucket" });
		assert.deepEqual(voiceSettings(home), { account: "", bucket: "voice" });
		assert.deepEqual(sharingSettings(home), { namespace: "fixture", owners: "" });
		assert.equal(scanControlPort(home), 5555);
	}));
