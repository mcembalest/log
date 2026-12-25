import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_HOME_DIR, logHome, logInstance } from "./home.ts";
import { isRelay, readInstallation, readUiPrefs, resolveInstanceDir } from "./installation.ts";
import { loadOptionalModules, MAX_LOGINS, shareLine } from "./optional.ts";

test("fresh installs default to ~/.log-server and ~/.log-server/instance without colliding with ~/.log", () => {
	assert.equal(DEFAULT_HOME_DIR, ".log-server");
	assert.equal(logHome({ HOME: "/tmp/fresh-user" }), "/tmp/fresh-user/.log-server");
	assert.equal(logInstance({ HOME: "/tmp/fresh-user" }), "/tmp/fresh-user/.log-server/instance");
	assert.equal(logHome({ HOME: "/tmp/fresh-user", LOG_HOME: "/tmp/custom-log" }), "/tmp/custom-log");
	assert.equal(logInstance({ HOME: "/tmp/fresh-user", LOG_HOME: "/tmp/custom-log" }), "/tmp/custom-log/instance");
	assert.equal(
		logInstance({ HOME: "/tmp/fresh-user", LOG_HOME: "/tmp/custom-log", LOG_INSTANCE: "/tmp/ext-inst" }),
		"/tmp/ext-inst",
	);
});

test("an optional profile selects names without permitting arbitrary keys or invalid values", () => {
	const root = mkdtempSync(join(tmpdir(), "profile-test-"));
	try {
		const path = join(root, "profile.json");
		assert.equal(readInstallation(path).launchPrefix, "local.log.");
		writeFileSync(path, JSON.stringify({ launchPrefix: "demo.app.", geminiWork: "example-worker" }));
		const profile = readInstallation(path);
		assert.equal(profile.geminiWork, "example-worker");
		assert.equal(profile.launchPrefix, "demo.app.");
		for (const invalid of [{ token: "secret" }, { launchPrefix: "../" }, { claudeWork: "" }, { legacyName: 2 }, null]) {
			writeFileSync(path, JSON.stringify(invalid));
			assert.throws(() => readInstallation(path));
		}
		assert.ok(isRelay("[From a thread]"));
		assert.ok(isRelay("Not the user speaking"));
		assert.ok(!isRelay("From a book"));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("resolveInstanceDir prefers release snapshot > LOG_INSTANCE > <LOG_HOME>/instance > legacy installation/", () => {
	const root = mkdtempSync(join(tmpdir(), "inst-resolve-"));
	try {
		const repo = join(root, "repo");
		const home = join(root, "home");
		const explicit = join(root, "explicit");
		mkdirSync(join(repo, "installation"), { recursive: true });
		mkdirSync(home, { recursive: true });
		mkdirSync(explicit, { recursive: true });

		// Legacy installation/ fallback when <LOG_HOME>/instance does not exist
		assert.equal(resolveInstanceDir(repo, { HOME: root, LOG_HOME: home }), join(repo, "installation"));

		// <LOG_HOME>/instance wins over legacy installation/
		mkdirSync(join(home, "instance"), { recursive: true });
		assert.equal(resolveInstanceDir(repo, { HOME: root, LOG_HOME: home }), join(home, "instance"));

		// LOG_INSTANCE wins over <LOG_HOME>/instance
		assert.equal(resolveInstanceDir(repo, { HOME: root, LOG_HOME: home, LOG_INSTANCE: explicit }), explicit);

		// Immutable release snapshot (<release>/instance + release.json) wins for rollback parity
		mkdirSync(join(repo, "instance"), { recursive: true });
		writeFileSync(join(repo, "release.json"), "{}");
		assert.equal(resolveInstanceDir(repo, { HOME: root, LOG_HOME: home, LOG_INSTANCE: explicit }), join(repo, "instance"));

		// readUiPrefs validates focusRooms cleanly
		const uiPath = join(explicit, "ui.json");
		assert.deepEqual(readUiPrefs(uiPath).focusRooms, []);
		writeFileSync(uiPath, JSON.stringify({ focusRooms: ["Research", "Writing"] }));
		assert.deepEqual(readUiPrefs(uiPath).focusRooms, ["Research", "Writing"]);
		writeFileSync(uiPath, JSON.stringify({ focusRooms: [42] }));
		assert.throws(() => readUiPrefs(uiPath));
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("loadOptionalModules loads external LOG_INSTANCE plugins via createInstance(core)", async () => {
	const root = mkdtempSync(join(tmpdir(), "ext-inst-"));
	try {
		const inst = join(root, "instance");
		mkdirSync(join(inst, "plugins"), { recursive: true });
		writeFileSync(join(inst, "plugins", "backup.ts"), "// stub backup\n");
		writeFileSync(
			join(inst, "plugins", "personal.ts"),
			`export const createInstance = (core) => ({
				personalPlugins: [{ name: "demo-ext", setup: () => ({}) }],
				shareLine: (id) => \`ext-share:\${id}:\${typeof core.home}\`,
				MAX_LOGINS: ["Alice@Example.com"],
				alertNote: () => "ext-alert",
			});\n`,
		);
		const loaded = await loadOptionalModules(join(import.meta.dirname, ".."), {
			...process.env,
			LOG_HOME: root,
			LOG_INSTANCE: inst,
		});
		assert.equal(loaded.personalPlugins.length, 1);
		assert.equal(loaded.personalPlugins[0].name, "demo-ext");
		assert.equal(loaded.backupScript, join(inst, "plugins", "backup.ts"));
		assert.equal(loaded.shareLine(7, root), "ext-share:7:function");
		assert.equal(shareLine(7, root), "ext-share:7:function");
		assert.ok(MAX_LOGINS.has("alice@example.com"));
		assert.equal(loaded.alertNote(null, ""), "ext-alert");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
