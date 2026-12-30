import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { configRoutes } from "./config-api.ts";
import {
	BUILTIN_SCHEMES,
	mergeVisualSchemes,
	parseVisualSchemes,
	renderVisualCss,
	resolveVisualIdentity,
	SAFE_COLOR_RE,
	schemeRankAlias,
	VISUAL_PRESETS,
	visualSchemesProblem,
} from "../web/src/lib/visual-tokens.ts";
import { checked } from "./config.ts";

const runRoute = async (
	route: ReturnType<typeof configRoutes>,
	method: string,
	path: string,
	body?: unknown,
): Promise<{ status: number; headers: Record<string, string>; text: string }> => {
	let status = 200;
	const headers: Record<string, string> = {};
	let text = "";
	const req = { method, url: path, headers: {} } as IncomingMessage;
	const res = {
		setHeader(k: string, v: string) {
			headers[k.toLowerCase()] = String(v);
		},
		writeHead(s: number, h?: Record<string, string>) {
			status = s;
			if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v);
			return res;
		},
		end(chunk?: string | Uint8Array) {
			if (chunk !== undefined) text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
			return res;
		},
	} as unknown as ServerResponse;
	const rawBody = body === undefined ? "" : JSON.stringify(body);
	(req as IncomingMessage & { __rawBody?: string }).__rawBody = rawBody;
	const handled = await route(req, res, new URL(`http://localhost:4747${path}`));
	assert.equal(handled, true);
	return { status, headers, text };
};

const makeRoute = (home: string, extra: Partial<Parameters<typeof configRoutes>[0]> = {}) =>
	configRoutes({
		home,
		refuse: () => undefined,
		effects: async () => {},
		picks: async () => ({}),
		json: (_req, res, data) => {
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
		},
		body: async (req) => (req as IncomingMessage & { __rawBody?: string }).__rawBody ?? "",
		sender: async () => "test",
		watchers: { all: () => [], setPaused: () => {} },
		threadTitle: () => "main",
		currentModel: () => "Opus",
		instanceSchemes: [],
		...extra,
	});

// Generic fixture schemes (never real brand palettes: this repo is public).
const OCEAN = { id: "ocean", label: "Ocean", base: "studio", light: { accent: "#0a6e8a", alert: "#b42318" }, dark: { accent: "#4cc3e0" } };
const FOREST = { id: "forest", label: "Forest", light: { surface: "#f6f8f4", accent: "#2f6b3a" }, radius: 4 };

describe("root visual identity", () => {
	test("defaults to editorial preset and inherits preset switches cleanly", () => {
		const def = resolveVisualIdentity({});
		assert.equal(def.preset, "editorial");
		assert.equal(def.layout, "editorial");
		assert.equal(def.radius, 2);
		assert.equal(def.light.surface, VISUAL_PRESETS.editorial.light.surface);
		assert.equal(def.light.accent, "#8b2635");

		const studio = resolveVisualIdentity({ "visual.preset": "studio" });
		assert.equal(studio.preset, "studio");
		assert.equal(studio.layout, "compact");
		assert.equal(studio.radius, 8);
		assert.equal(studio.light.accent, "#006adc");

		const hc = resolveVisualIdentity({ "visual.preset": "high-contrast" });
		assert.equal(hc.radius, 0);
		assert.equal(hc.hairline, 1.5);
	});

	test("applies valid overrides and safely ignores CSS injection attempts", () => {
		const id = resolveVisualIdentity({
			"visual.preset": "editorial",
			"visual.light.accent": "#114477",
			"visual.light.viz": "#111111, #222222, #333333",
			"visual.radius": 4,
			"visual.font.display": "Georgia, serif",
			"visual.dark.accent": "#fff; } body { background: url(https://evil.test) }",
			"visual.font.body": "sans-serif; } body{display:none}",
		});
		assert.equal(id.light.accent, "#114477");
		assert.deepEqual(id.light.viz.slice(0, 3), ["#111111", "#222222", "#333333"]);
		assert.equal(id.light.viz[3], VISUAL_PRESETS.editorial.light.viz[3]);
		assert.equal(id.radius, 4);
		assert.equal(id.fonts.display, "Georgia, serif");
		assert.equal(id.dark.accent, VISUAL_PRESETS.editorial.dark.accent);
		assert.equal(id.fonts.body, VISUAL_PRESETS.editorial.fonts.body);
	});

	test("compiles root and surface CSS sheets cleanly", () => {
		const id = resolveVisualIdentity({ "visual.preset": "editorial", "visual.light.accent": "#991122" });
		const rootCss = renderVisualCss(id, { scope: "root" });
		assert.ok(rootCss.includes(":where(:root)"));
		assert.ok(rootCss.includes("--accent:#991122"));
		assert.ok(rootCss.includes("--viz-7:"));
		assert.ok(rootCss.includes(".ai-note"));

		const surfaceCss = renderVisualCss(id, { scope: "surface" });
		assert.ok(surfaceCss.includes("[data-visual-surface]"));
		assert.ok(!surfaceCss.includes(":where(:root)"));
	});

	test("configRoutes serves /api/visual/tokens.css & .json, updates on POST /api/config, and rolls back", async () => {
		const home = mkdtempSync(join(tmpdir(), "log-visual-test-"));
		try {
			const route = makeRoute(home);

			const initialCss = await runRoute(route, "GET", "/api/visual/tokens.css");
			assert.equal(initialCss.status, 200);
			assert.ok(initialCss.headers["content-type"]?.includes("text/css"));
			assert.equal(initialCss.headers["access-control-allow-origin"], "*");
			assert.ok(initialCss.text.includes("--accent:#8b2635"));

			const initialJson = await runRoute(route, "GET", "/api/visual/tokens.json");
			const j0 = JSON.parse(initialJson.text);
			assert.equal(j0.identity.preset, "editorial");

			const updated = await runRoute(route, "POST", "/api/config", {
				set: { "visual.preset": "studio", "visual.light.accent": "#225588", "visual.radius": 3 },
			});
			assert.equal(updated.status, 200);
			const updatedCfg = JSON.parse(updated.text);
			const gen1 = updatedCfg.generations[0].n;
			assert.ok(gen1 > 0);

			const nextCss = await runRoute(route, "GET", "/api/visual/tokens.css");
			assert.ok(nextCss.text.includes("--accent:#225588"));
			assert.ok(nextCss.text.includes("--radius:3px"));

			const updated2 = await runRoute(route, "POST", "/api/config", {
				set: { "visual.preset": "editorial", "visual.light.accent": "#992244", "visual.radius": 1 },
			});
			assert.equal(updated2.status, 200);
			const css2 = await runRoute(route, "GET", "/api/visual/tokens.css");
			assert.ok(css2.text.includes("--accent:#992244"));

			const bad = await runRoute(route, "POST", "/api/config", {
				set: { "visual.light.accent": "red; background:url(x)" },
			});
			assert.equal(bad.status, 400);

			const reverted = await runRoute(route, "POST", "/api/config", { to: gen1 });
			assert.equal(reverted.status, 200);

			const afterRevertCss = await runRoute(route, "GET", "/api/visual/tokens.css");
			assert.ok(afterRevertCss.text.includes("--accent:#225588"));
			assert.ok(afterRevertCss.text.includes("--radius:3px"));
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
	test("alert tokens default per mode, follow overrides, and compile with --circuit-* tokens", () => {
		const def = resolveVisualIdentity({});
		assert.equal(def.light.alert, "#c81e1e");
		assert.equal(def.light.alertInk, "#991b1b");
		assert.equal(def.dark.alert, "#ff6b6b");
		assert.equal(def.dark.alertInk, "#ffa3a3");

		const id = resolveVisualIdentity({ "visual.light.alert": "#aa0000", "visual.dark.alert": "oklch(0.7 0.2 25)" });
		assert.equal(id.light.alert, "#aa0000");
		assert.equal(id.light.alertInk, "#aa0000");
		assert.equal(id.dark.alert, "oklch(0.7 0.2 25)");
		const css = renderVisualCss(id);
		for (const token of ["--alert:#aa0000", "--alert-ink:#aa0000", "--circuit-ink:", "--circuit-muted:", "--circuit-surface:", "--circuit-surface-2:", "--circuit-border:", "--circuit-accent:", "--circuit-alert:#aa0000", "--circuit-radius:2px", "--circuit-hairline:1px"])
			assert.ok(css.includes(token), token);
		assert.ok(css.includes("--alert:oklch(0.7 0.2 25)"));
	});

	test("any valid CSS color is accepted while injection stays impossible", () => {
		for (const ok of ["#abc", "#11223344", "rebeccapurple", "transparent", "rgb(1 2 3 / 50%)", "hsl(210, 40%, 50%)", "oklch(0.6 0.1 200)", "lab(50% 40 59)", "hwb(194 0% 0%)", "color(display-p3 1 0 0)", "color-mix(in oklab, var(--accent) 40%, white)", "var(--brand)"])
			assert.ok(SAFE_COLOR_RE.test(ok), ok);
		for (const bad of ["red; background:url(x)", "url(https://x.test/a.png)", "#fff}body{display:none", "expression(alert(1))", "rgb(1,2,3);", "<script>", '"red"'])
			assert.ok(!SAFE_COLOR_RE.test(bad), bad);
	});

	test("parseVisualSchemes sanitizes extensible slugs and inherits from base schemes", () => {
		const parsed = parseVisualSchemes(
			[OCEAN, FOREST, { id: "Bad Id" }, { id: "ocean", label: "dupe" }, { id: "x".repeat(49) }, "nope", { id: "evil", light: { accent: "red;}body{x" } }],
			"config",
		);
		assert.deepEqual(parsed.map((s) => s.id), ["ocean", "forest", "evil"]);
		const ocean = parsed[0];
		assert.equal(ocean.source, "config");
		assert.equal(ocean.layout, "compact");
		assert.equal(ocean.radius, VISUAL_PRESETS.studio.radius);
		assert.equal(ocean.light.accent, "#0a6e8a");
		assert.equal(ocean.light.accentInk, "#0a6e8a");
		assert.equal(ocean.light.alert, "#b42318");
		assert.equal(ocean.light.surface, VISUAL_PRESETS.studio.light.surface);
		assert.equal(parsed[1].radius, 4);
		assert.equal(parsed[1].light.surface, "#f6f8f4");
		assert.equal(parsed[2].light.accent, VISUAL_PRESETS.editorial.light.accent);
		assert.deepEqual(parseVisualSchemes("{ not json", "config"), []);
		assert.deepEqual(parseVisualSchemes(JSON.stringify({ schemes: [OCEAN] }), "instance").map((s) => s.source), ["instance"]);
	});

	test("mergeVisualSchemes ranks custom schemes first, config overriding instance ids in place", () => {
		const inst = parseVisualSchemes([{ id: "ocean", label: "Instance Ocean" }, { id: "dune", label: "Dune" }], "instance");
		const conf = parseVisualSchemes([FOREST, { ...OCEAN, label: "Config Ocean" }, { id: "studio", label: "My Studio" }], "config");
		const merged = mergeVisualSchemes(inst, conf, BUILTIN_SCHEMES);
		assert.deepEqual(merged.map((s) => s.id), ["ocean", "dune", "forest", "studio", "editorial", "high-contrast"]);
		assert.equal(merged[0].label, "Config Ocean");
		assert.equal(merged[0].source, "config");
		assert.equal(merged[1].source, "instance");
		assert.equal(merged[4].source, "builtin");
		assert.deepEqual(mergeVisualSchemes([], [], BUILTIN_SCHEMES).map((s) => s.id), ["editorial", "studio", "high-contrast"]);
	});

	test("resolveVisualIdentity resolves any registered scheme id, then applies overrides", () => {
		const extra = parseVisualSchemes([OCEAN, FOREST], "config");
		const unset = resolveVisualIdentity({}, extra);
		assert.equal(unset.preset, "ocean");
		const forest = resolveVisualIdentity({ "visual.preset": "forest", "visual.light.alert": "#123456" }, extra);
		assert.equal(forest.preset, "forest");
		assert.equal(forest.radius, 4);
		assert.equal(forest.light.accent, "#2f6b3a");
		assert.equal(forest.light.alert, "#123456");
		assert.equal(resolveVisualIdentity({ "visual.preset": "" }, extra).preset, "editorial");
		assert.equal(resolveVisualIdentity({ "visual.preset": "missing" }, extra).preset, "editorial");
		assert.equal(resolveVisualIdentity({ "visual.preset": "studio" }, extra).preset, "studio");
	});

	test("renderVisualCss emits coexisting [data-scheme] scopes with primary/secondary/tertiary aliases", () => {
		const schemes = mergeVisualSchemes([], parseVisualSchemes([OCEAN, FOREST], "config"));
		const id = resolveVisualIdentity({ "visual.preset": "forest", "visual.light.accent": "#654321" }, schemes);
		const css = renderVisualCss(id, { scope: "root", schemes });
		assert.ok(css.includes(':where([data-scheme="ocean"],[data-scheme="primary"])'));
		assert.ok(css.includes(':where([data-scheme="forest"],[data-scheme="secondary"])'));
		assert.ok(css.includes(':where([data-scheme="editorial"],[data-scheme="tertiary"])'));
		assert.ok(css.includes(':where([data-scheme="studio"],[data-scheme="scheme-4"])'));
		assert.ok(css.includes(':where([data-scheme="high-contrast"],[data-scheme="scheme-5"])'));
		assert.ok(css.includes('.dark [data-scheme="ocean"]'));
		assert.ok(css.includes('[data-scheme="ocean"][data-theme="dark"]'));
		assert.ok(css.includes('@media (prefers-color-scheme:dark){:where(:root:not(.light):not([data-theme="light"]) [data-scheme="ocean"]'));
		// The active scheme's scope carries its overrides; others keep their own palette.
		const forestRule = css.split("\n").find((l) => l.startsWith(':where([data-scheme="forest"]'));
		assert.ok(forestRule?.includes("--accent:#654321"));
		const oceanRule = css.split("\n").find((l) => l.startsWith(':where([data-scheme="ocean"]'));
		assert.ok(oceanRule?.includes("--accent:#0a6e8a"));
		assert.equal(schemeRankAlias(0), "primary");
		assert.equal(schemeRankAlias(7), "scheme-8");

		// An explicit scheme id claiming an alias keeps it.
		const claimed = mergeVisualSchemes([], parseVisualSchemes([OCEAN, { id: "primary", label: "Explicit" }], "config"));
		const claimedCss = renderVisualCss(resolveVisualIdentity({}, claimed), { schemes: claimed });
		assert.ok(claimedCss.includes(':where([data-scheme="ocean"]){'));
		assert.ok(claimedCss.includes(':where([data-scheme="primary"],[data-scheme="secondary"])'));

		// Host scope only sets namespaced tokens on :root (never --accent), plus scheme scopes, with no media query.
		const host = renderVisualCss(id, { scope: "host", schemes });
		const rootRule = host.split("\n")[0];
		assert.ok(rootRule.startsWith(":where(:root){--circuit-ink:"));
		assert.ok(!rootRule.includes("--accent:"));
		assert.ok(host.includes('[data-scheme="primary"]'));
		assert.ok(!host.includes("@media"));

		// Backward compatible: no schemes means no scheme scopes.
		assert.ok(!renderVisualCss(id).includes("data-scheme"));
		assert.ok(!renderVisualCss(id, { scope: "surface" }).includes("data-scheme"));
	});

	test("config validates visual.preset slugs, alert colors, and visual.schemes JSON", () => {
		assert.equal(checked("visual.preset", "my-scheme_2"), "my-scheme_2");
		assert.throws(() => checked("visual.preset", "Bad Scheme"));
		assert.throws(() => checked("visual.preset", "-lead"));
		assert.equal(checked("visual.light.alert", "#c81e1e"), "#c81e1e");
		assert.throws(() => checked("visual.dark.alert", "red;}"));
		assert.equal(checked("visual.light.viz", "red, color-mix(in oklab, red, blue), #333"), "red, color-mix(in oklab, red, blue), #333");
		assert.throws(() => checked("visual.light.viz", "#111,#222,#333,#444,#555,#666,#777,#888"));
		const good = JSON.stringify([OCEAN, FOREST]);
		assert.equal(checked("visual.schemes", good), good);
		assert.equal(checked("visual.schemes", ""), "");
		for (const bad of ["{oops", "42", JSON.stringify([{ id: "Bad" }]), JSON.stringify([OCEAN, OCEAN]), JSON.stringify([{ id: "x", light: { accent: "red;}" } }]), JSON.stringify([{ id: "x", radius: 99 }]), JSON.stringify([{ id: "x", fonts: { body: "x;}" } }]), JSON.stringify([{ id: "x", layout: "weird" }])])
			assert.throws(() => checked("visual.schemes", bad), bad);
		assert.equal(visualSchemesProblem(JSON.stringify({ schemes: [OCEAN] })), undefined);
		assert.match(visualSchemesProblem("[1]") ?? "", /not an object/);
	});

	test("configRoutes serves instance + config schemes, switches active scheme, rejects bad schemes, and rolls back", async () => {
		const home = mkdtempSync(join(tmpdir(), "log-visual-schemes-"));
		try {
			const instance = parseVisualSchemes([{ id: "dune", label: "Dune", light: { accent: "#9a5b13" } }], "instance");
			const route = makeRoute(home, { instanceSchemes: instance });

			const j0 = JSON.parse((await runRoute(route, "GET", "/api/visual/tokens.json")).text);
			assert.equal(j0.activeSchemeId, "editorial");
			assert.deepEqual(j0.schemes.map((s: { id: string }) => s.id), ["dune", "editorial", "studio", "high-contrast"]);
			assert.equal(j0.schemes[0].source, "instance");
			assert.ok(j0.css.includes('[data-scheme="primary"]'));
			assert.ok(j0.hostCss.includes(':where([data-scheme="dune"],[data-scheme="primary"])'));
			assert.ok(j0.hostCss.includes("--accent:#9a5b13"));
			assert.ok(j0.hostCss.includes("--circuit-accent:#8b2635"));
			assert.ok(typeof j0.surfaceCss === "string" && j0.surfaceCss.includes("[data-visual-surface]"));

			const set1 = await runRoute(route, "POST", "/api/config", {
				set: { "visual.schemes": JSON.stringify([OCEAN]), "visual.preset": "ocean", "visual.dark.alert": "#ff8080" },
			});
			assert.equal(set1.status, 200);
			const gen1 = JSON.parse(set1.text).generations[0].n;
			const css1 = (await runRoute(route, "GET", "/api/visual/tokens.css")).text;
			assert.ok(css1.includes("--accent:#0a6e8a"));
			assert.ok(css1.includes("--alert:#ff8080"));
			assert.ok(css1.includes(':where([data-scheme="dune"],[data-scheme="primary"])'));
			assert.ok(css1.includes(':where([data-scheme="ocean"],[data-scheme="secondary"])'));
			const j1 = JSON.parse((await runRoute(route, "GET", "/api/visual/tokens.json")).text);
			assert.equal(j1.activeSchemeId, "ocean");
			assert.equal(j1.identity.preset, "ocean");

			// Choosing a built-in sticks even with custom schemes ranked first.
			const set2 = await runRoute(route, "POST", "/api/config", { set: { "visual.preset": "studio" } });
			assert.equal(set2.status, 200);
			assert.equal(JSON.parse((await runRoute(route, "GET", "/api/visual/tokens.json")).text).activeSchemeId, "studio");

			for (const bad of ["{not json", JSON.stringify([{ id: "x", light: { accent: "red; background:url(x)" } }]), JSON.stringify([{ id: "Has Space" }])]) {
				const r = await runRoute(route, "POST", "/api/config", { set: { "visual.schemes": bad } });
				assert.equal(r.status, 400, bad);
			}
			assert.equal((await runRoute(route, "POST", "/api/config", { set: { "visual.preset": "Not A Slug" } })).status, 400);

			const back = await runRoute(route, "POST", "/api/config", { to: gen1 });
			assert.equal(back.status, 200);
			const j2 = JSON.parse((await runRoute(route, "GET", "/api/visual/tokens.json")).text);
			assert.equal(j2.activeSchemeId, "ocean");
			assert.equal(j2.identity.dark.alert, "#ff8080");

			// Removing the active custom scheme falls back cleanly.
			await runRoute(route, "POST", "/api/config", { set: { "visual.schemes": null } });
			const j3 = JSON.parse((await runRoute(route, "GET", "/api/visual/tokens.json")).text);
			assert.equal(j3.activeSchemeId, "editorial");
			assert.ok(!j3.schemes.some((s: { id: string }) => s.id === "ocean"));

			// The instance's defaultPreset applies only while visual.preset is left at its default.
			const route2 = makeRoute(home, { instanceSchemes: instance, instanceDefaultScheme: "dune" });
			await runRoute(route2, "POST", "/api/config", { set: { "visual.preset": null } });
			const j4 = JSON.parse((await runRoute(route2, "GET", "/api/visual/tokens.json")).text);
			assert.equal(j4.activeSchemeId, "dune");
			assert.ok(j4.hostCss.includes("--circuit-accent:#9a5b13"));
			await runRoute(route2, "POST", "/api/config", { set: { "visual.preset": "studio" } });
			assert.equal(JSON.parse((await runRoute(route2, "GET", "/api/visual/tokens.json")).text).activeSchemeId, "studio");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("centralized model provider colors default to Gemini blue / Anthropic orange and cascade across root, surface, host, and config", async () => {
		for (const preset of ["editorial", "studio", "high-contrast"] as const) {
			const id = resolveVisualIdentity({ "visual.preset": preset });
			for (const mode of ["light", "dark"] as const) {
				const p = id[mode].providers;
				assert.ok(p.gemini && p.anthropic && p.openai && p.local, `${preset}.${mode} missing provider colors`);
				assert.notEqual(p.gemini, p.anthropic);
			}
		}

		const id = resolveVisualIdentity({
			"visual.preset": "studio",
			"visual.light.provider.gemini": "#1d4ed8",
			"visual.light.provider.anthropic": "#ea580c",
			"visual.dark.provider.gemini": "#60a5fa",
			"visual.dark.provider.anthropic": "#fb923c",
			"visual.light.provider.openai": "red; background:url(x)",
		});
		assert.equal(id.light.providers.gemini, "#1d4ed8");
		assert.equal(id.light.providers.anthropic, "#ea580c");
		assert.equal(id.dark.providers.gemini, "#60a5fa");
		assert.equal(id.dark.providers.anthropic, "#fb923c");
		assert.equal(id.light.providers.openai, "#10a37f");

		for (const scope of ["root", "surface", "host"] as const) {
			const css = renderVisualCss(id, { scope });
			assert.ok(css.includes("--provider-gemini:#1d4ed8"), `${scope} missing light gemini`);
			assert.ok(css.includes("--provider-gemini-alt:color-mix("), `${scope} missing gemini-alt`);
			assert.ok(css.includes("--provider-anthropic:#ea580c"), `${scope} missing light anthropic`);
			assert.ok(css.includes("--provider-anthropic-alt:color-mix("), `${scope} missing anthropic-alt`);
			assert.ok(css.includes("--provider-gemini:#60a5fa"), `${scope} missing dark gemini`);
			assert.ok(css.includes("--provider-anthropic:#fb923c"), `${scope} missing dark anthropic`);
			assert.ok(css.includes("--provider-openai:#10a37f"), `${scope} missing openai`);
			assert.ok(css.includes("--provider-local:#7c5cbf"), `${scope} missing local`);
		}

		assert.equal(
			visualSchemesProblem([{ id: "custom-p", light: { providers: { gemini: "#2563eb", anthropic: "#d9622b" } } }]),
			undefined,
		);
		assert.ok(visualSchemesProblem([{ id: "bad-p", light: { providers: { unknown: "#111" } } }]));
		assert.ok(visualSchemesProblem([{ id: "bad-c", dark: { providers: { gemini: "blue;}" } } }]));

		const home = mkdtempSync(join(tmpdir(), "log-visual-providers-"));
		try {
			const route = makeRoute(home);
			const set = await runRoute(route, "POST", "/api/config", {
				set: {
					"visual.light.provider.gemini": "#1e40af",
					"visual.light.provider.anthropic": "#c2410c",
				},
			});
			assert.equal(set.status, 200);
			const j = JSON.parse((await runRoute(route, "GET", "/api/visual/tokens.json")).text);
			assert.equal(j.identity.light.providers.gemini, "#1e40af");
			assert.equal(j.identity.light.providers.anthropic, "#c2410c");
			assert.ok(j.css.includes("--provider-gemini:#1e40af"));
			assert.ok(j.hostCss.includes("--provider-anthropic:#c2410c"));

			const bad = await runRoute(route, "POST", "/api/config", {
				set: { "visual.light.provider.gemini": "blue; }" },
			});
			assert.equal(bad.status, 400);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	test("continuous visual.geometry.* parameters resolve with sentinels, density-derived laneGap, CSS vars, and scheme validation", async () => {
		// Defaults derive laneGap from density when sentinel -1 or omitted
		const compact = resolveVisualIdentity({ "visual.density": "compact", "visual.geometry.laneGap": -1, "visual.geometry.minLaneW": 0 });
		assert.deepEqual(compact.geometry, { minLaneW: 240, laneGap: 8, maxBoardW: 1440, maxChatW: 1600, railW: 76, composerPad: 3 });

		const spacious = resolveVisualIdentity({ "visual.density": "spacious" });
		assert.equal(spacious.geometry.laneGap, 16);
		assert.equal(spacious.geometry.composerPad, 8);
		assert.equal(resolveVisualIdentity({ "visual.density": "comfortable", "visual.geometry.composerPad": -1 }).geometry.composerPad, 5);
		// Explicit composerPad clamps to 2..12 and drives every --visual-composer-* token
		assert.equal(resolveVisualIdentity({ "visual.geometry.composerPad": 40 }).geometry.composerPad, 12);
		const square = resolveVisualIdentity({ "visual.radius": 0, "visual.geometry.composerPad": 6, "visual.scale": 1 });
		const squareHost = renderVisualCss(square, { scope: "host" });
		assert.ok(squareHost.includes("--visual-composer-pad:6px"));
		assert.ok(squareHost.includes("--visual-composer-gap:3px"));
		assert.ok(squareHost.includes("--visual-composer-radius:0px"), "radius 0 squares the composer");
		const round = renderVisualCss(resolveVisualIdentity({ "visual.radius": 8, "visual.density": "compact" }), { scope: "host" });
		assert.ok(round.includes("--visual-composer-pad:3px"));
		assert.ok(round.includes("--visual-composer-bar-h:20px"));

		// Flush laneGap = 0 is honored (not treated as sentinel) and explicit overrides clamp to bounds
		const custom = resolveVisualIdentity({
			"visual.geometry.minLaneW": 280,
			"visual.geometry.laneGap": 0,
			"visual.geometry.maxBoardW": 1920,
			"visual.geometry.maxChatW": 1200,
			"visual.geometry.railW": 64,
		});
		assert.deepEqual(custom.geometry, { minLaneW: 280, laneGap: 0, maxBoardW: 1920, maxChatW: 1200, railW: 64, composerPad: 5 });

		for (const scope of ["root", "surface", "host"] as const) {
			const css = renderVisualCss(custom, { scope });
			assert.ok(css.includes("--visual-min-lane-w:280px"), `${scope} missing min-lane-w`);
			assert.ok(css.includes("--visual-lane-gap:0px"), `${scope} missing lane-gap`);
			assert.ok(css.includes("--visual-max-board-w:1920px"), `${scope} missing max-board-w`);
			assert.ok(css.includes("--visual-max-chat-w:1200px"), `${scope} missing max-chat-w`);
			assert.ok(css.includes("--visual-rail-w:64px"), `${scope} missing rail-w`);
			assert.ok(css.includes("--visual-composer-pad:5px"), `${scope} missing composer-pad`);
		}

		// Custom schemes support optional geometry and reject bad keys / out-of-range values
		assert.equal(
			visualSchemesProblem([{ id: "wide-deck", geometry: { minLaneW: 300, laneGap: 0, maxBoardW: 2000, railW: 80 } }]),
			undefined,
		);
		assert.ok(visualSchemesProblem([{ id: "bad-geom-key", geometry: { unknown: 10 } }]));
		assert.ok(visualSchemesProblem([{ id: "bad-geom-min", geometry: { minLaneW: 20 } }]));
		assert.ok(visualSchemesProblem([{ id: "bad-geom-max", geometry: { laneGap: 100 } }]));
		assert.ok(visualSchemesProblem([{ id: "bad-composer-pad", geometry: { composerPad: 20 } }]));
		assert.equal(visualSchemesProblem([{ id: "tight-composer", geometry: { composerPad: 2 } }]), undefined);

		const parsedSchemes = parseVisualSchemes([{ id: "wide-deck", geometry: { minLaneW: 300, maxBoardW: 1800 } }]);
		const fromScheme = resolveVisualIdentity({ "visual.preset": "wide-deck" }, parsedSchemes);
		assert.equal(fromScheme.geometry.minLaneW, 300);
		assert.equal(fromScheme.geometry.maxBoardW, 1800);
		assert.equal(fromScheme.geometry.railW, 76);

		// End-to-end config route persistence & /api/visual/tokens.json exposure
		const home = mkdtempSync(join(tmpdir(), "log-visual-geometry-"));
		try {
			const route = makeRoute(home);
			const set = await runRoute(route, "POST", "/api/config", {
				set: {
					"visual.geometry.minLaneW": 272,
					"visual.geometry.laneGap": 0,
					"visual.geometry.maxBoardW": 1680,
					"visual.geometry.maxChatW": 1440,
					"visual.geometry.railW": 68,
					"visual.geometry.composerPad": 4,
				},
			});
			assert.equal(set.status, 200);
			const j = JSON.parse((await runRoute(route, "GET", "/api/visual/tokens.json")).text);
			assert.deepEqual(j.identity.geometry, { minLaneW: 272, laneGap: 0, maxBoardW: 1680, maxChatW: 1440, railW: 68, composerPad: 4 });
			assert.ok(j.css.includes("--visual-min-lane-w:272px"));
			assert.ok(j.hostCss.includes("--visual-rail-w:68px"));
			assert.ok(j.hostCss.includes("--visual-lane-gap:0px"));
			assert.ok(j.hostCss.includes("--visual-composer-pad:4px"));

			const bad = await runRoute(route, "POST", "/api/config", {
				set: { "visual.geometry.railW": 999 },
			});
			assert.equal(bad.status, 400);
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});
});
