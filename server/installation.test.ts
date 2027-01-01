import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_HOME_DIR, logHome, logInstance } from "./home.ts";
import {
	installation,
	instanceSchemes,
	isRelay,
	readInstallation,
	readUiPrefs,
	readVisualSchemes,
	readVisualSchemesFile,
	resolveInstallation,
	resolveInstanceDir,
	resolveUiPrefs,
	resolveVisualSchemes,
	uiPrefs,
} from "./installation.ts";
import { clearConfigInstance, getConfigInstance, normalizeInstance, setConfigInstance } from "./instance-config.ts";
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
				shareLine: (id) => \`ext-share:\${id}:\${typeof core.home}:\${typeof core.reading.handleReading}\`,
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
		assert.equal(loaded.shareLine(7, root), "ext-share:7:function:function");
		assert.equal(shareLine(7, root), "ext-share:7:function:function");
		assert.ok(MAX_LOGINS.has("alice@example.com"));
		assert.equal(loaded.alertNote(null, ""), "ext-alert");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("optional <instance>/schemes.json loads private schemes (array or { schemes, defaultPreset }) and sanitizes entries", () => {
	const root = mkdtempSync(join(tmpdir(), "schemes-test-"));
	try {
		const path = join(root, "schemes.json");
		// Missing file: no instance schemes, and the module-level export is always a safe array.
		assert.deepEqual(readVisualSchemes(path), []);
		assert.deepEqual(readVisualSchemesFile(path), { schemes: [] });
		assert.ok(Array.isArray(instanceSchemes));

		writeFileSync(path, JSON.stringify([
			{ id: "dune", label: "Dune", base: "studio", light: { accent: "#9a5b13", alert: "#b42318" } },
			{ id: "Not Valid" },
			{ id: "dune", label: "duplicate" },
			{ id: "night", light: { accent: "red;} body{display:none" }, radius: 99 },
		]));
		const list = readVisualSchemes(path);
		assert.deepEqual(list.map((s) => s.id), ["dune", "night"]);
		assert.equal(list[0].source, "instance");
		assert.equal(list[0].layout, "compact");
		assert.equal(list[0].light.accent, "#9a5b13");
		assert.equal(list[0].light.alert, "#b42318");
		assert.equal(list[1].light.accent, "#8b2635");
		assert.equal(list[1].radius, 10);
		assert.ok(Object.isFrozen(list));

		writeFileSync(path, JSON.stringify({ schemes: [{ id: "dune", label: "Dune" }], defaultPreset: "dune" }));
		const file = readVisualSchemesFile(path);
		assert.equal(file.defaultPreset, "dune");
		assert.deepEqual(file.schemes.map((s) => s.id), ["dune"]);

		for (const invalid of ["{ not json", "42", "null", JSON.stringify({ schemes: "x" }), JSON.stringify({ schemes: [], defaultPreset: "Bad Id" })]) {
			writeFileSync(path, invalid);
			assert.throws(() => readVisualSchemes(path), invalid);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

// log.config.ts `instance` > <instanceDir>/*.json side-file > built-in defaults, field by field, per home.
const declare = (home: string, raw: unknown) => {
	const errors: string[] = [];
	setConfigInstance(home, normalizeInstance(raw, errors));
	assert.deepEqual(errors, []);
};

test("profile precedence: log.config.ts instance.profile over profile.json over defaults", () => {
	const root = mkdtempSync(join(tmpdir(), "profile-precedence-"));
	const home = join(root, "home");
	try {
		const path = join(root, "profile.json");
		// Neither: built-in defaults.
		assert.deepEqual(resolveInstallation(home, readInstallation(path)), readInstallation(path));
		assert.equal(resolveInstallation(home, readInstallation(path)).workDomain, "example.com");
		// Side-file only.
		writeFileSync(path, JSON.stringify({ workDomain: "file.example", legacyName: "FileName" }));
		const file = readInstallation(path);
		assert.equal(resolveInstallation(home, file), file, "nothing declared: the side-file profile itself");
		// Declared fields win; the rest falls back to the file, then the defaults.
		declare(home, { profile: { legacyName: "ConfigName", preamble: "From config." } });
		const p = resolveInstallation(home, file);
		assert.equal(p.legacyName, "ConfigName");
		assert.equal(p.preamble, "From config.");
		assert.equal(p.workDomain, "file.example");
		assert.equal(p.launchPrefix, "local.log.");
		assert.ok(Object.isFrozen(p));
		// Another home is unaffected; clearing restores the side-file.
		assert.equal(resolveInstallation(join(root, "other"), file).legacyName, "FileName");
		clearConfigInstance(home);
		assert.equal(resolveInstallation(home, file).legacyName, "FileName");
		// readInstallation(path) itself never looks at the config.
		declare(home, { profile: { workDomain: "config.example" } });
		assert.equal(readInstallation(path).workDomain, "file.example");
	} finally {
		clearConfigInstance(home);
		rmSync(root, { recursive: true, force: true });
	}
});

test("ui and schemes precedence: declared fields override ui.json / schemes.json, missing ones fall back", () => {
	const root = mkdtempSync(join(tmpdir(), "ui-precedence-"));
	const home = join(root, "home");
	try {
		const ui = join(root, "ui.json"), schemes = join(root, "schemes.json");
		assert.deepEqual(resolveUiPrefs(home, readUiPrefs(ui)).focusRooms, []);
		assert.deepEqual(resolveVisualSchemes(home, readVisualSchemesFile(schemes)), { schemes: [] });
		writeFileSync(ui, JSON.stringify({ focusRooms: ["1", "2"] }));
		writeFileSync(schemes, JSON.stringify({ schemes: [{ id: "file-scheme", label: "File" }], defaultPreset: "file-scheme" }));
		const fileUi = readUiPrefs(ui), fileSchemes = readVisualSchemesFile(schemes);
		assert.deepEqual(resolveUiPrefs(home, fileUi).focusRooms, ["1", "2"]);
		assert.deepEqual(resolveVisualSchemes(home, fileSchemes).schemes.map((s) => s.id), ["file-scheme"]);

		// Only defaultPreset declared: the file's schemes stay, the default moves.
		declare(home, { ui: { focusRooms: ["9"] }, schemes: { defaultPreset: "studio" } });
		assert.deepEqual(resolveUiPrefs(home, fileUi).focusRooms, ["9"]);
		const r = resolveVisualSchemes(home, fileSchemes);
		assert.deepEqual(r.schemes.map((s) => s.id), ["file-scheme"]);
		assert.equal(r.defaultPreset, "studio");
		// Declared schemes replace the file's; an empty focus list is a deliberate override.
		declare(home, { ui: { focusRooms: [] }, schemes: [{ id: "config-scheme", base: "studio" }] });
		assert.deepEqual(resolveUiPrefs(home, fileUi).focusRooms, []);
		const c = resolveVisualSchemes(home, fileSchemes);
		assert.deepEqual(c.schemes.map((s) => [s.id, s.source]), [["config-scheme", "instance"]]);
		assert.equal(c.defaultPreset, "file-scheme", "undeclared defaultPreset falls back to schemes.json");
		assert.ok(Object.isFrozen(c) && Object.isFrozen(c.schemes));
		clearConfigInstance(home);
		assert.deepEqual(resolveUiPrefs(home, fileUi), fileUi);
		assert.equal(resolveVisualSchemes(home, fileSchemes), fileSchemes);
	} finally {
		clearConfigInstance(home);
		rmSync(root, { recursive: true, force: true });
	}
});

test("side-file readers keep their shapes and errors after sharing sanitizers with ConfigIR", () => {
	const root = mkdtempSync(join(tmpdir(), "side-files-"));
	try {
		const ui = join(root, "ui.json"), schemes = join(root, "schemes.json");
		writeFileSync(ui, JSON.stringify({ focusRooms: null }));
		assert.deepEqual(readUiPrefs(ui).focusRooms, [], "null focusRooms reads as none, as before");
		writeFileSync(ui, JSON.stringify({ focusRooms: [1] }));
		assert.throws(() => readUiPrefs(ui), /Invalid focusRooms/);
		writeFileSync(ui, JSON.stringify([]));
		assert.throws(() => readUiPrefs(ui), /Expected a UI preferences object/);
		writeFileSync(schemes, JSON.stringify({ defaultPreset: "x" }));
		assert.throws(() => readVisualSchemesFile(schemes), /Expected a schemes array/, "the file still needs its list");
		writeFileSync(schemes, JSON.stringify({ schemes: [], defaultPreset: "Bad Id" }));
		assert.throws(() => readVisualSchemesFile(schemes), /Invalid defaultPreset/);
		writeFileSync(schemes, JSON.stringify([{ id: "a-one" }]));
		assert.deepEqual(readVisualSchemes(schemes).map((s) => s.id), ["a-one"]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("live installation and uiPrefs views follow the running home's config instance", () => {
	const home = logHome();
	const before = getConfigInstance(home);
	try {
		declare(home, { profile: { legacyName: "Relay Tester" }, ui: { focusRooms: ["42"] } });
		assert.equal(installation.legacyName, "Relay Tester");
		assert.deepEqual([...uiPrefs.focusRooms], ["42"]);
		assert.ok(isRelay("Not Relay Tester speaking: hello"));
		assert.equal({ ...installation }.legacyName, "Relay Tester", "spreads like a plain profile");
		assert.ok(Object.isFrozen(installation));
		clearConfigInstance(home);
		assert.notEqual(installation.legacyName, "Relay Tester");
	} finally {
		setConfigInstance(home, before);
	}
});
