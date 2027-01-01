import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { adoptConfigInstance, forgetActiveConfigInstance, normalizeInstance, PROFILE_DEFAULTS } from "./instance-config.ts";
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

// adopted log.config.ts `instance` > <instanceDir>/*.json side-file > built-in defaults, field by field, per home.
const declare = (home: string, raw: unknown) => {
	const errors: string[] = [];
	adoptConfigInstance(home, normalizeInstance(raw, errors), { startup: true, persist: false }); // in memory only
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
		forgetActiveConfigInstance(home);
		assert.equal(resolveInstallation(home, file).legacyName, "FileName");
		// readInstallation(path) itself never looks at the config.
		declare(home, { profile: { workDomain: "config.example" } });
		assert.equal(readInstallation(path).workDomain, "file.example");
	} finally {
		forgetActiveConfigInstance(home);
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
		forgetActiveConfigInstance(home);
		assert.deepEqual(resolveUiPrefs(home, fileUi), fileUi);
		assert.equal(resolveVisualSchemes(home, fileSchemes), fileSchemes);
	} finally {
		forgetActiveConfigInstance(home);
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

test("live installation and uiPrefs views follow the running home's adopted config instance", () => {
	const home = logHome();
	try {
		declare(home, { profile: { legacyName: "Relay Tester" }, ui: { focusRooms: ["42"] } });
		assert.equal(installation.legacyName, "Relay Tester");
		assert.deepEqual([...uiPrefs.focusRooms], ["42"]);
		assert.ok(isRelay("Not Relay Tester speaking: hello"));
		assert.equal({ ...installation }.legacyName, "Relay Tester", "spreads like a plain profile");
		assert.ok(Object.isFrozen(installation));
		forgetActiveConfigInstance(home);
		assert.notEqual(installation.legacyName, "Relay Tester");
	} finally {
		forgetActiveConfigInstance(home);
	}
});

// ── Fresh processes: an adopted log.config.ts `instance` is what every entry point runs, and nothing else changes it ──
// Each child is a new Node/Bun process on a synthetic LOG_HOME holding only log.config.ts (no side-files). It runs the
// given steps and prints what it sees. Every Keychain read (/usr/bin/security, with the platform reported as darwin so
// the real read path would run) and every LOG_SECRET_* lookup is recorded, so the test can prove none happens.
const REPO = join(import.meta.dirname, "..");
const CHILD = String.raw`
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { copyFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const keychain = [];
for (const fn of ["execFile", "execFileSync", "spawn", "spawnSync", "exec", "execSync"]) {
	const real = childProcess[fn];
	childProcess[fn] = (cmd, ...rest) => {
		if (String(cmd).includes("security")) {
			keychain.push(fn + " " + String(cmd));
			throw new Error("keychain access blocked in test");
		}
		return real(cmd, ...rest);
	};
}
syncBuiltinESMExports();
const env = process.env;
process.env = new Proxy(env, {
	get: (t, k) => (typeof k === "string" && k.startsWith("LOG_SECRET_") && keychain.push("env " + k), t[k]),
	set: (t, k, v) => ((t[k] = v), true),
});
Object.defineProperty(process, "platform", { value: "darwin" });
const repo = (p) => import(pathToFileURL(process.argv[2] + "/" + p).href);
const home = env.LOG_HOME;
const [{ currentInstallation, installation, uiPrefs, resolveVisualSchemes }, models, drivers, mesh, ic, runner, prompt, feedback] = await Promise.all([
	repo("server/installation.ts"), repo("harness/models.ts"), repo("harness/drivers.ts"), repo("server/mesh-stream.ts"), repo("server/instance-config.ts"),
	repo("workers/runner.ts"), repo("harness/prompt.ts"), repo("usage/feedback.ts"),
]);
// Worker readiness through a synthetic presence check (never the Keychain): records which item names are asked for.
const readiness = () => {
	const asked = [];
	const r = runner.workerReadiness(home, (item) => (asked.push(item), item.includes("claude")));
	return { ...r, asked };
};
// The Cloudflare account a feedback poll addresses, through a fake fetch and a synthetic token (no secret read).
const feedbackAccount = async () => {
	const urls = [];
	const fetchImpl = async (url) => (urls.push(String(url)), new Response(JSON.stringify({ success: true, result: [] })));
	await feedback.startFeedback({ home, ns: "ns", tell: () => {}, token: "synthetic", fetchImpl }).tick();
	return urls[0]?.match(/\/accounts\/([^/]*)\//)?.[1];
};
const snap = async () => ({
	profile: { ...currentInstallation() },
	installation: { ...installation },
	keyItems: {
		google: models.googleKeyItem(), work: models.anthropicWorkKeyItem(), personal: models.anthropicPersonalKeyItem(), cloudflare: models.cloudflareKeyItem(),
		bootConstants: [models.GOOGLE_KEY_ITEM, models.ANTHROPIC_WORK_KEY_ITEM, models.ANTHROPIC_PERSONAL_KEY_ITEM, models.CLOUDFLARE_KEY_ITEM],
	},
	keyOwners: drivers.keyOwners(),
	ui: [...uiPrefs.focusRooms],
	schemes: resolveVisualSchemes(home),
	mesh: mesh.readInstanceMesh(home),
	active: ic.activeConfigInstance(home),
	runner: { items: runner.workerKeyItems(home), readiness: readiness(), openAp: runner.claudeOpenCommand("ap", "sess")[4], bootConstants: [runner.AP_KEY_ITEM, runner.PERSONAL_KEY_ITEM, runner.AP_GEMINI_KEY_ITEM, runner.PERSONAL_GEMINI_KEY_ITEM] },
	preamble: prompt.preambleText().split(" Be brief.")[0],
	cloudflareAccount: await feedbackAccount(),
});
const out = { snaps: {}, results: {}, same: {} };
let route, last;
const api = async () => {
	if (!route) {
		const { configRoutes } = await repo("server/config-api.ts");
		route = configRoutes({
			home, refuse: () => undefined, effects: async () => {}, body: async () => "", sender: async () => "User", picks: async () => ({}),
			watchers: { all: () => [], setPaused: () => {} }, threadTitle: () => undefined, json: (_q, _s, v) => void (last = v),
		});
	}
	return route;
};
for (const step of process.argv.slice(3)) {
	const [name, arg] = step.split("=");
	const op = name.split("#")[0]; // "startup#2": a second step of the same kind, reported under its own key
	const before = ic.activeConfigInstance(home);
	if (op === "db") (await repo("server/state.ts")).stateDb(home);
	else if (op === "write") copyFileSync(arg, home + "/log.config.ts");
	else if (op === "startup") out.results[step] = await (await api()).reconcileStartup();
	else if (op === "reconcile") out.results[step] = await (await api()).reconcileFile();
	else if (op === "load") out.results[step] = (await (await repo("server/define-log.ts")).loadConfigSource(home))?.compiled;
	else if (op === "meta") out.results[step] = await (await repo("server/define-log.ts")).configSourceMeta(home);
	else if (op === "get") {
		last = undefined;
		await (await api())({ method: "GET" }, { writeHead() { return this; }, end(c) { last = c ? JSON.parse(c) : last; } }, new URL("http://localhost/api/config"));
		out.results[step] = last;
	}
	else if (op === "dry") out.results[step] = await (await repo("server/define-log.ts")).bakeLogConfig(home, { dryRun: true });
	else if (op === "snap") out.snaps[arg] = await snap();
	else throw new Error("unknown step " + step);
	out.same[step] = ic.activeConfigInstance(home) === before; // the very same immutable snapshot object
}
out.keychain = keychain;
process.stdout.write("\n@@" + JSON.stringify(out));
`;

test("fresh processes run the adopted log.config.ts instance: invalid edits change nothing, profile waits for restart", async (t) => {
	const { spawnSync } = await import("node:child_process");
	const { DEFINE_LOG_MODULE } = await import("./define-log.ts");
	const root = mkdtempSync(join(tmpdir(), "log-fresh-instance-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "home");
	mkdirSync(home);
	const child = join(root, "child.mjs");
	writeFileSync(child, CHILD);
	const src = (name: string, body: string) => {
		const p = join(root, name);
		writeFileSync(p, `import { defineLog } from ${JSON.stringify(DEFINE_LOG_MODULE)};\nexport default defineLog(${body});\n`);
		return p;
	};
	const PROFILE = { workDomain: "fresh.example", claudeWork: "fresh-claude-work", claudePersonal: "fresh-claude-personal", geminiWork: "fresh-gemini-work", geminiPersonal: "fresh-gemini-personal", cloudflareItem: "fresh-cf", legacyName: "Fresh" };
	const MESH = { accounts: [{ id: "laptop-app", label: "Laptop", kind: "mcp" }], devices: [{ id: "phone", label: "Phone", links: [{ to: "log-web", kind: "pwa" }] }] };
	const SCHEMES = { schemes: [{ id: "fresh-desk", base: "studio", label: "Fresh desk" }], defaultPreset: "fresh-desk" };
	const valid = src("valid.ts", JSON.stringify({ threads: { model: "Fable" }, instance: { profile: PROFILE, ui: { focusRooms: ["12", "7"] }, schemes: SCHEMES, mesh: MESH } }));
	// Invalid: a malformed mesh entry (no label) and an unknown link kind, alongside edits that would change ui and profile.
	const invalid = src("invalid.ts", JSON.stringify({ threads: { model: "Fable" }, instance: { profile: { ...PROFILE, claudeWork: "hijacked" }, ui: { focusRooms: ["99"] }, mesh: { accounts: [{ id: "no-label" }], devices: [{ id: "d", label: "D", links: [{ to: "x", kind: "wormhole" }] }] } } }));
	const liveEdit = src("live.ts", JSON.stringify({ threads: { model: "Fable" }, instance: { profile: { ...PROFILE, claudeWork: "next-claude-work", geminiWork: "next-gemini-work" }, ui: { focusRooms: ["3"] }, schemes: SCHEMES, mesh: { devices: [] } } }));
	const resets = src("resets.ts", JSON.stringify({ threads: { model: "Fable" }, instance: { profile: { ...PROFILE, legacyName: null }, ui: null, schemes: null, mesh: { accounts: null, devices: [] } } }));
	const env: NodeJS.ProcessEnv = { ...process.env, LOG_HOME: home };
	for (const k of ["LOG_INSTANCE", "LOG_CONFIG", "LOG_PORT", "CLOUDFLARE_ACCOUNT_ID"]) delete env[k];
	for (const k of Object.keys(env)) if (k.startsWith("LOG_SECRET_")) delete env[k];
	const run = (...steps: string[]) => {
		const args = process.versions.bun ? [child, REPO, ...steps] : ["--experimental-strip-types", "--no-warnings", child, REPO, ...steps];
		const r = spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 120_000, cwd: root });
		const at = r.stdout.lastIndexOf("\n@@");
		assert.ok(at >= 0, `child failed (${r.status}): ${r.stderr}\n${r.stdout}`);
		const out = JSON.parse(r.stdout.slice(at + 3));
		assert.deepEqual(out.keychain, [], "no Keychain item or secret is read");
		return out;
	};
	const expectProfile = (snap: any, p: Record<string, string>) => {
		for (const [k, v] of Object.entries(p)) {
			assert.equal(snap.profile[k], v, k);
			assert.equal(snap.installation[k], v, `installation.${k}`);
		}
	};

	// 1. Boot: startup reconcile adopts log.config.ts; every reader sees it.
	writeFileSync(join(home, "log.config.ts"), readFileSync(valid, "utf8"));
	const boot = run("db", "startup", "snap=boot", `write=${invalid}`, "load", "meta", "get", "dry", "reconcile", "startup#2", "snap=after");
	assert.equal(boot.results.startup.ok, true, JSON.stringify(boot.results.startup));
	const b = boot.snaps.boot;
	expectProfile(b, PROFILE);
	assert.deepEqual(b.keyItems, { google: "fresh-gemini-work", work: "fresh-claude-work", personal: "fresh-claude-personal", cloudflare: "fresh-cf", bootConstants: [PROFILE_DEFAULTS.geminiWork, PROFILE_DEFAULTS.claudeWork, PROFILE_DEFAULTS.claudePersonal, PROFILE_DEFAULTS.cloudflareItem] });
	assert.deepEqual(b.keyOwners, { "fresh-gemini-work": "AP", "fresh-gemini-personal": "Personal" });
	assert.deepEqual(b.ui, ["12", "7"]);
	assert.equal(b.schemes.defaultPreset, "fresh-desk");
	assert.deepEqual(b.schemes.schemes.map((s: any) => s.id), ["fresh-desk"]);
	assert.deepEqual(b.mesh, MESH);
	assert.deepEqual(b.active.pendingRestart, []);

	// 2. An invalid edit: load, GET /api/config (meta + view), dry-run bake and both reconciles report it; the adopted
	//    snapshot is the same object throughout and every reader is unchanged.
	assert.equal(boot.results.load.ok, false);
	assert.match(boot.results.load.errors.join("; "), /instance\.mesh: accounts\[0\]\.label: required/);
	assert.match(boot.results.meta.errors.join("; "), /instance\.mesh/);
	assert.deepEqual(Object.values(boot.results.meta.instance).map((s: any) => s.pendingFile), [false, false, false, false], "an invalid file is never pending adoption");
	assert.match(boot.results.get.ir.errors.join("; "), /instance\.mesh/);
	assert.deepEqual(boot.results.get.ui.focusRooms, ["12", "7"], "GET shows the adopted ui, not the file's");
	assert.equal(boot.results.get.ir.instance.ui.source, "log.config");
	assert.equal(boot.results.dry.ok, false);
	assert.equal(boot.results.reconcile.ok, false);
	assert.equal(boot.results["startup#2"].ok, false, "a restart on the invalid file adopts nothing either");
	for (const step of [`write=${invalid}`, "load", "meta", "get", "dry", "reconcile", "startup#2"]) assert.equal(boot.same[step], true, step);
	assert.deepEqual(boot.snaps.after, b, "100% unchanged");

	// 3. A fresh CLI process (no reconcile, invalid file on disk) boots on the last adopted snapshot, even for the
	//    import-time constants: never the defaults, never the invalid edit.
	const cli = run("snap=cli");
	const runtime = (x: any) => ({ ...x, keyItems: { ...x.keyItems, bootConstants: [] }, runner: { ...x.runner, bootConstants: [] } });
	assert.deepEqual(runtime(cli.snaps.cli), runtime(b));
	assert.deepEqual(cli.snaps.cli.keyItems.bootConstants, ["fresh-gemini-work", "fresh-claude-work", "fresh-claude-personal", "fresh-cf"]);
	assert.deepEqual(cli.snaps.cli.runner.bootConstants, ["fresh-claude-work", "fresh-claude-personal", "fresh-gemini-work", "fresh-gemini-personal"]);

	// 4. A running server: a valid live edit adopts ui and mesh at once, holds the profile (payer and Keychain names)
	//    until restart and flags it; after a restart the new profile runs.
	writeFileSync(join(home, "log.config.ts"), readFileSync(valid, "utf8"));
	const server = run("startup", `write=${liveEdit}`, "reconcile", "snap=live", "get");
	assert.equal(server.results.reconcile.ok, true, JSON.stringify(server.results.reconcile));
	const l = server.snaps.live;
	assert.deepEqual(l.ui, ["3"]);
	assert.deepEqual(l.mesh, {}, "a declared empty device list and no accounts: none shown");
	expectProfile(l, PROFILE);
	assert.equal(l.keyItems.work, "fresh-claude-work");
	assert.equal(l.keyItems.google, "fresh-gemini-work");
	assert.deepEqual(l.keyOwners, b.keyOwners);
	assert.deepEqual(l.active.pendingRestart, ["profile"]);
	assert.equal(l.active.declared.profile.claudeWork, "next-claude-work");
	assert.equal(server.results.get.ir.instance.profile.pendingRestart, true);
	assert.equal(server.results.get.ir.instance.profile.applies, "restart");
	assert.equal(server.results.get.ir.instance.ui.pendingRestart, false);
	// A fresh process spawned while the profile is pending stays on the active profile; its restart (startup reconcile) flips it.
	const spawned = run("snap=spawned");
	assert.equal(spawned.snaps.spawned.keyItems.work, "fresh-claude-work");
	assert.deepEqual(spawned.snaps.spawned.active.pendingRestart, ["profile"]);
	const restarted = run("startup", "snap=restart");
	assert.equal(restarted.snaps.restart.keyItems.work, "next-claude-work");
	assert.equal(restarted.snaps.restart.keyItems.google, "next-gemini-work");
	assert.deepEqual(restarted.snaps.restart.active.pendingRestart, []);

	// 5. null resets: a null section or field falls back to the side-file, then the default; an invalid authored mesh
	//    fails while the same entries in the legacy mesh.json are tolerated.
	mkdirSync(join(home, "instance"));
	writeFileSync(join(home, "instance", "ui.json"), JSON.stringify({ focusRooms: ["side"] }));
	writeFileSync(join(home, "instance", "mesh.json"), JSON.stringify({ accounts: [{ id: "file-acct", label: "File", token: "x" }, { id: "no-label" }], devices: [{ id: "fd", label: "FD", links: [{ to: "x", kind: "wormhole" }] }] }));
	const reset = run(`write=${resets}`, "startup", "snap=reset");
	assert.equal(reset.results.startup.ok, true, JSON.stringify(reset.results.startup));
	const r = reset.snaps.reset;
	assert.deepEqual(r.ui, ["side"], "ui: null falls back to ui.json");
	assert.equal(r.profile.legacyName, PROFILE_DEFAULTS.legacyName, "legacyName: null falls back to the default");
	assert.equal(r.profile.workDomain, "fresh.example");
	assert.deepEqual(r.schemes, { schemes: [] }, "schemes: null falls back to (no) schemes.json");
	assert.deepEqual(r.mesh, { accounts: [{ id: "file-acct", label: "File" }] }, "accounts: null falls back to mesh.json, sanitized tolerantly; devices: [] shows none");
});

// ── The single restart boundary across processes ──────────────────────────────────────────────────────────────────────
// Synthetic LOG_HOME, a non-default log.config.ts, zero side-files, zero Keychain / LOG_SECRET_* reads. A live profile
// edit never reaches the running server nor any process spawned after it (worker readiness, key items, prompts,
// Cloudflare account); the next startup reconcile switches the server and every later process together.
test("single restart boundary: a live profile edit waits for restart in the server and in every fresh process", async (t) => {
	const { spawnSync } = await import("node:child_process");
	const { DEFINE_LOG_MODULE } = await import("./define-log.ts");
	const root = mkdtempSync(join(tmpdir(), "log-restart-boundary-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const home = join(root, "home");
	mkdirSync(home);
	const child = join(root, "child.mjs");
	writeFileSync(child, CHILD);
	const src = (name: string, body: unknown) => {
		const p = join(root, name);
		writeFileSync(p, `import { defineLog } from ${JSON.stringify(DEFINE_LOG_MODULE)};\nexport default defineLog(${JSON.stringify(body)});\n`);
		return p;
	};
	const profile = (x: string) => ({
		claudeWork: `${x}-claude-work`, claudePersonal: `${x}-claude-personal`, geminiWork: `${x}-gemini-work`, geminiPersonal: `${x}-gemini-personal`,
		preamble: `You are Log ${x.toUpperCase()}.`, cloudflareAccount: `acct-${x}`,
	});
	const A = profile("a"), B = profile("b");
	const fileA = src("a.ts", { instance: { profile: A, ui: { focusRooms: ["1"] } } });
	const fileB = src("b.ts", { instance: { profile: B, ui: { focusRooms: ["2", "3"] } } });
	const env: NodeJS.ProcessEnv = { ...process.env, LOG_HOME: home };
	for (const k of ["LOG_INSTANCE", "LOG_CONFIG", "LOG_PORT", "CLOUDFLARE_ACCOUNT_ID"]) delete env[k];
	for (const k of Object.keys(env)) if (k.startsWith("LOG_SECRET_")) delete env[k];
	const run = (...steps: string[]) => {
		const args = process.versions.bun ? [child, REPO, ...steps] : ["--experimental-strip-types", "--no-warnings", child, REPO, ...steps];
		const r = spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 120_000, cwd: root });
		const at = r.stdout.lastIndexOf("\n@@");
		assert.ok(at >= 0, `child failed (${r.status}): ${r.stderr}\n${r.stdout}`);
		const out = JSON.parse(r.stdout.slice(at + 3));
		assert.deepEqual(out.keychain, [], "(d) no Keychain item or LOG_SECRET_* is read");
		return out;
	};
	// Every runtime reader in one snapshot, against profile p.
	const onProfile = (s: any, p: typeof A, what: string) => {
		for (const k of Object.keys(p) as (keyof typeof A)[]) assert.equal(s.profile[k], p[k], `${what}: currentInstallation().${k}`);
		assert.deepEqual(s.runner.items, { ap: p.claudeWork, personal: p.claudePersonal, apGemini: p.geminiWork, personalGemini: p.geminiPersonal }, `${what}: runner key items`);
		assert.deepEqual(s.runner.readiness.asked, [p.claudeWork, p.claudePersonal, p.geminiWork, p.geminiPersonal], `${what}: runner readiness asks`);
		assert.deepEqual(s.runner.readiness.workerReady, { ap: true, personal: true });
		assert.equal(s.runner.openAp, p.claudeWork, `${what}: AP open command's Keychain item`);
		assert.deepEqual([s.keyItems.work, s.keyItems.personal, s.keyItems.google], [p.claudeWork, p.claudePersonal, p.geminiWork], `${what}: harness/models.ts`);
		assert.deepEqual(s.keyOwners, { [p.geminiWork]: "AP", [p.geminiPersonal]: "Personal" }, `${what}: harness/drivers.ts`);
		assert.equal(s.preamble, p.preamble, `${what}: harness/prompt.ts`);
		assert.equal(s.cloudflareAccount, p.cloudflareAccount, `${what}: usage/feedback.ts`);
	};

	// (a) Boot: the startup reconcile adopts A; a freshly spawned process (no reconcile) sees A too, even at import time.
	writeFileSync(join(home, "log.config.ts"), readFileSync(fileA, "utf8"));
	const boot = run("db", "startup", "snap=server");
	assert.equal(boot.results.startup.ok, true, JSON.stringify(boot.results.startup));
	onProfile(boot.snaps.server, A, "(a) server");
	const spawnedA = run("snap=fresh").snaps.fresh;
	onProfile(spawnedA, A, "(a) fresh process");
	assert.deepEqual(spawnedA.runner.bootConstants, [A.claudeWork, A.claudePersonal, A.geminiWork, A.geminiPersonal]);

	// (b) A running server (booted on A) takes a live edit to B: ui goes live, the profile is pending restart.
	const live = run("startup", `write=${fileB}`, "reconcile", "snap=server", "get");
	assert.equal(live.results.reconcile.ok, true, JSON.stringify(live.results.reconcile));
	assert.deepEqual(live.snaps.server.ui, ["2", "3"], "(b) ui applies live");
	onProfile(live.snaps.server, A, "(b) running server");
	assert.deepEqual(live.snaps.server.active.pendingRestart, ["profile"]);
	assert.deepEqual(live.results.get.ir.instance.profile.pendingRestart, true, "(b) ir.instance reports the pending profile");
	assert.deepEqual(live.results.get.ir.instance.ui.pendingRestart, false);
	// …and every process spawned now (worker, CLI, watchdog) stays on A too, with B reported as pending.
	const spawnedB = run("snap=fresh").snaps.fresh;
	onProfile(spawnedB, A, "(b) fresh process while pending");
	assert.deepEqual(spawnedB.runner.bootConstants, [A.claudeWork, A.claudePersonal, A.geminiWork, A.geminiPersonal]);
	assert.deepEqual(spawnedB.ui, ["2", "3"]);
	assert.deepEqual(spawnedB.active.pendingRestart, ["profile"]);
	// A live reconcile in a fresh process (e.g. a CLI) doesn't cross the boundary either.
	onProfile(run("reconcile", "snap=cli").snaps.cli, A, "(b) fresh process after a live reconcile");

	// (c) Restart: the new server's startup reconcile promotes B; it and every later process run B.
	const restart = run("snap=before", "startup", "snap=server");
	onProfile(restart.snaps.before, A, "(c) restarted server before its startup reconcile");
	assert.equal(restart.results.startup.ok, true, JSON.stringify(restart.results.startup));
	onProfile(restart.snaps.server, B, "(c) restarted server");
	assert.deepEqual(restart.snaps.server.active.pendingRestart, []);
	const spawnedC = run("snap=fresh").snaps.fresh;
	onProfile(spawnedC, B, "(c) fresh process after restart");
	assert.deepEqual(spawnedC.runner.bootConstants, [B.claudeWork, B.claudePersonal, B.geminiWork, B.geminiPersonal]);
	assert.deepEqual(spawnedC.ui, ["2", "3"]);
	assert.deepEqual(spawnedC.active.pendingRestart, []);
	assert.ok(!existsSync(join(home, "instance")), "zero side-files throughout");
});
