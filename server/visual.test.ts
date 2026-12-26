import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { configRoutes } from "./config-api.ts";
import { renderVisualCss, resolveVisualIdentity, VISUAL_PRESETS } from "../web/src/lib/visual-tokens.ts";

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
			const route = configRoutes({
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
			});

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
});
