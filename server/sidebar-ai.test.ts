import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { configRoutes } from "./config-api.ts";
import { configFile } from "./config.ts";
import { makeSidebarAiComplete, runSidebarAi } from "./sidebar-ai.ts";
import { DEFAULT_SIDEBAR_ITEMS, serializeSidebarConfig } from "../web/src/lib/sidebar-config.ts";

const withHome = async (fn: (home: string) => Promise<void> | void) => {
	const home = mkdtempSync(join(tmpdir(), "log-sidebar-"));
	writeFileSync(join(home, "log.sqlite"), "");
	try {
		await fn(home);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
};

const runRoute = async (
	route: ReturnType<typeof configRoutes>,
	method: string,
	path: string,
	body?: unknown,
): Promise<{ status: number; text: string }> => {
	let status = 200;
	let text = "";
	const res = {
		setHeader() {},
		writeHead(code: number) {
			status = code;
			return res;
		},
		end(chunk?: unknown) {
			if (chunk !== undefined) text += String(chunk);
		},
	} as unknown as ServerResponse;
	const req = { method, url: path, headers: {} } as IncomingMessage;
	(req as unknown as { __body?: string }).__body = body === undefined ? "" : JSON.stringify(body);
	const handled = await route(req, res, new URL(`http://localhost${path}`));
	assert.equal(handled, true, `unhandled ${method} ${path}`);
	return { status, text };
};

const makeRoute = (home: string, extra: Partial<Parameters<typeof configRoutes>[0]> = {}) =>
	configRoutes({
		home,
		json: (_req, res, v) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify(v));
		},
		body: async (req) => (req as unknown as { __body?: string }).__body ?? "",
		sender: async () => "Max",
		refuse: () => undefined,
		effects: async () => {},
		picks: async () => ({}),
		watchers: { all: () => [], setPaused: () => {} },
		threadTitle: () => undefined,
		tree: () => ({
			root: 1,
			rooms: [{ id: 16670, title: "Log", home: 1 }],
			artifacts: [{ id: 25243, title: "UI", home: 16670 }],
		}),
		...extra,
	});

test("runSidebarAi resolves crisp commands instantaneously without calling the LLM", async () => {
	let called = 0;
	const res = await runSidebarAi({
		prompt: "add Main chat and Files at the top",
		items: DEFAULT_SIDEBAR_ITEMS,
		complete: async () => {
			called++;
			return { text: "{}" };
		},
	});
	assert.equal(res.ok, true);
	if (res.ok) {
		assert.equal(res.source, "instant");
		assert.equal(res.changed, true);
		assert.deepEqual(res.items.map((i) => i.id), ["main", "files", "todos", "plex", "library", "system", "usage"]);
	}
	assert.equal(called, 0);
});

test("runSidebarAi resolves both 'Folders' and 'Files' to the default Folders button instantly", async () => {
	const files = DEFAULT_SIDEBAR_ITEMS.find((i) => i.id === "files");
	assert.equal(files?.label, "Folders");
	for (const word of ["Folders", "Files"]) {
		let called = 0;
		const res = await runSidebarAi({
			prompt: `only Main chat, ${word}, Todos`,
			items: DEFAULT_SIDEBAR_ITEMS,
			complete: async () => {
				called++;
				return { text: "{}" };
			},
		});
		assert.equal(res.ok, true);
		if (res.ok) {
			assert.equal(res.source, "instant");
			assert.deepEqual(res.items.map((i) => i.id), ["main", "files", "todos"]);
			assert.equal(res.items.find((i) => i.id === "files")?.label, "Folders");
		}
		assert.equal(called, 0);
	}
});

test("runSidebarAi resolves 'Workers', 'Multiplexer' and 'Plex' to the default Workers button instantly", async () => {
	assert.equal(DEFAULT_SIDEBAR_ITEMS.find((i) => i.id === "plex")?.label, "Workers");
	for (const word of ["Workers", "Multiplexer", "Plex"]) {
		let called = 0;
		const res = await runSidebarAi({
			prompt: `only Main chat, ${word}, Todos`,
			items: DEFAULT_SIDEBAR_ITEMS,
			complete: async () => {
				called++;
				return { text: "{}" };
			},
		});
		assert.equal(res.ok, true);
		if (res.ok) {
			assert.equal(res.source, "instant");
			assert.deepEqual(res.items.map((i) => i.id), ["main", "plex", "todos"]);
			assert.equal(res.items.find((i) => i.id === "plex")?.label, "Workers");
		}
		assert.equal(called, 0);
	}
});

test("runSidebarAi delegates open-ended prompts to the LLM and validates the returned JSON", async () => {
	const res = await runSidebarAi({
		prompt: "create a calm writing workspace with chat and files",
		items: DEFAULT_SIDEBAR_ITEMS,
		complete: async () => ({
			model: "google/gemini-4-neon",
			text: [
				"```json",
				JSON.stringify({
					summary: "Focused writing workspace with Main chat, Files, and Library",
					items: [
						{ id: "main", label: "Main chat", icon: "message", target: { kind: "main" } },
						{ id: "files", label: "Files", icon: "files", target: { kind: "topos", tab: "files" } },
						{ id: "library", label: "Library", icon: "library", target: { kind: "library" } },
					],
				}),
				"```",
			].join("\n"),
		}),
	});
	assert.equal(res.ok, true);
	if (res.ok) {
		assert.equal(res.source, "ai");
		assert.equal(res.model, "google/gemini-4-neon");
		assert.deepEqual(res.items.map((i) => i.id), ["main", "files", "library"]);
	}
});

test("runSidebarAi rejects unsafe LLM proposals cleanly", async () => {
	const res = await runSidebarAi({
		prompt: "open an evil link",
		items: DEFAULT_SIDEBAR_ITEMS,
		complete: async () => ({
			text: JSON.stringify({
				summary: "Bad link",
				items: [{ id: "bad", label: "Bad", icon: "link", target: { kind: "url", url: "javascript:alert(1)" } }],
			}),
		}),
	});
	assert.equal(res.ok, false);
});

test("configRoutes serves /api/sidebar, previews via /api/sidebar/ai, persists visual.sidebar, and rolls back", async () =>
	withHome(async (home) => {
		const route = makeRoute(home);

		const g0 = JSON.parse((await runRoute(route, "GET", "/api/sidebar")).text);
		assert.equal(g0.isDefault, true);
		assert.deepEqual(g0.items.map((i: { id: string }) => i.id), ["todos", "files", "plex", "library", "system", "usage"]);

		// AI preview proposes without mutating persisted config
		const aiRes = await runRoute(route, "POST", "/api/sidebar/ai", {
			prompt: "add Main chat and Files at the top",
		});
		assert.equal(aiRes.status, 200);
		const proposal = JSON.parse(aiRes.text);
		assert.equal(proposal.ok, true);
		assert.deepEqual(proposal.items.map((i: { id: string }) => i.id), ["main", "files", "todos", "plex", "library", "system", "usage"]);
		assert.equal(JSON.parse((await runRoute(route, "GET", "/api/sidebar")).text).isDefault, true);

		// Persist declaratively via POST /api/config
		const saveRes = await runRoute(route, "POST", "/api/config", {
			set: { "visual.sidebar": serializeSidebarConfig(proposal.items) },
			why: proposal.summary,
		});
		assert.equal(saveRes.status, 200);

		const g1 = JSON.parse((await runRoute(route, "GET", "/api/sidebar")).text);
		assert.equal(g1.isDefault, false);
		assert.deepEqual(g1.items.map((i: { id: string }) => i.id), ["main", "files", "todos", "plex", "library", "system", "usage"]);
		assert.ok(JSON.parse(readFileSync(configFile(home), "utf8"))["visual.sidebar"]);

		// Reject invalid visual.sidebar
		const badRes = await runRoute(route, "POST", "/api/config", {
			set: { "visual.sidebar": "[]" },
		});
		assert.equal(badRes.status, 400);

		// Reset to default via null
		const resetRes = await runRoute(route, "POST", "/api/config", {
			set: { "visual.sidebar": null },
		});
		assert.equal(resetRes.status, 200);
		assert.equal(JSON.parse((await runRoute(route, "GET", "/api/sidebar")).text).isDefault, true);
	}));

test("sidebar holds a halted active model instead of sending the prompt to another provider", async () => {
	const complete = makeSidebarAiComplete({
		activeModel: () => ({ provider: "google", modelId: "current" }),
		isTripped: (p) => p === "google",
		models: {
			getAvailableOfType: async () => [{ provider: "anthropic", id: "other" }, { provider: "google", id: "current" }] as any,
			completeSimple: async () => assert.fail("unexpected completion"),
		},
	});
	await assert.rejects(complete({ system: "", prompt: "fixture", maxTokens: 1 }), /active direct chat model unavailable/);
});
