import { test } from "node:test";
import assert from "node:assert/strict";
import { defineExtension } from "@earendil-works/pi-durable";
import { createPluginRegistry, parsePluginFilter, type PluginHelpers } from "./plugins.ts";

test("parsePluginFilter handles default, none, and named subsets", () => {
	assert.equal(parsePluginFilter("").all, true);
	assert.equal(parsePluginFilter("*").all, true);
	assert.equal(parsePluginFilter("none").all, false);
	assert.equal(parsePluginFilter("none").names.size, 0);
	const subset = parsePluginFilter("tweets, Voice");
	assert.equal(subset.all, false);
	assert.deepEqual([...subset.names], ["tweets", "voice"]);
});

test("fault-isolates optional plugin setup failures and reports them in status/failed", () => {
	const reg = createPluginRegistry<{ value: number }>()
		.register({
			name: "broken",
			setup: () => {
				throw new Error("boom on startup");
			},
		})
		.register({
			name: "healthy",
			setup: () => ({ spaPaths: ["/ok"], ownAuth: ["/api/ok"] }),
		})
		.start({ value: 1 });

	assert.deepEqual(reg.names(), ["healthy"]);
	assert.equal(reg.isSpaPath("/ok"), true);
	assert.equal(reg.ownsAuth("/api/ok"), true);
	assert.equal(reg.failed().length, 1);
	assert.equal(reg.failed()[0]?.name, "broken");
	assert.match(reg.failed()[0]?.error ?? "", /boom on startup/);
});

test("required plugin failure rethrows on start", () => {
	const reg = createPluginRegistry<{ value: number }>().register({
		name: "core-dep",
		required: true,
		setup: () => {
			throw new Error("missing dep");
		},
	});
	assert.throws(() => reg.start({ value: 1 }), /missing dep/);
});

test("collects Pi Durable extensions and isolates handler errors", async () => {
	const ext = defineExtension({ name: "demo-ext", tools: [] });
	const reg = createPluginRegistry<Record<string, never>>()
		.register({
			name: "ext-plugin",
			setup: () => ({
				extensions: [ext],
				handle: () => {
					throw new Error("route crash");
				},
			}),
		})
		.start({});

	assert.deepEqual(reg.extensions().map((e) => e.name), ["demo-ext"]);

	let status = 0;
	let payload = "";
	const res = {
		headersSent: false,
		writeHead(code: number) {
			status = code;
			return res;
		},
		end(data: string) {
			payload = data;
		},
	};
	const helpers: PluginHelpers = {
		json: () => {},
		body: async () => "",
	};
	const handled = await reg.handle({ method: "GET" } as any, res as any, new URL("http://localhost/x"), helpers);
	assert.equal(handled, true);
	assert.equal(status, 500);
	assert.deepEqual(JSON.parse(payload), { error: "plugin ext-plugin failed" });
});
