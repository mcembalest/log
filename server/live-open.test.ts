import assert from "node:assert/strict";
import test from "node:test";
import { buildLiveBridge, CLICK_MS, mayOpen, safeLiveHref } from "../web/src/lib/liveSend.ts";

test("mayOpen enforces the same user-activation gate as maySend", () => {
	const now = 10_000;
	assert.equal(mayOpen({ act: true, parentActive: true, focused: true, touchedAt: now - 50, now }), true);
	assert.equal(mayOpen({ act: false, parentActive: true, focused: true, touchedAt: now - 50, now }), false);
	assert.equal(mayOpen({ act: true, parentActive: false, focused: true, touchedAt: now - 50, now }), false);
	assert.equal(mayOpen({ act: true, parentActive: true, focused: false, touchedAt: now - 50, now }), false);
	assert.equal(mayOpen({ act: true, parentActive: true, focused: true, touchedAt: undefined, now }), false);
	assert.equal(mayOpen({ act: true, parentActive: true, focused: true, touchedAt: now - CLICK_MS - 1, now }), false);
});

test("safeLiveHref allows safe http(s)/relative URLs, rewrites localhost:4747, and blocks unsafe schemes", () => {
	const base = "https://mini.example.ts.net/";
	assert.equal(safeLiveHref("https://mcembalest.github.io/log/", base), "https://mcembalest.github.io/log/");
	assert.equal(safeLiveHref("/api/health", base), "https://mini.example.ts.net/api/health");
	assert.equal(safeLiveHref("#explorer", base), "https://mini.example.ts.net/#explorer");
	assert.equal(safeLiveHref("http://localhost:4747/api/health?a=1", base), "https://mini.example.ts.net/api/health?a=1");
	assert.equal(safeLiveHref("http://127.0.0.1:4747/#library", base), "https://mini.example.ts.net/#library");

	for (const bad of [
		"javascript:alert(1)",
		"JAVASCRIPT:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"vbscript:msgbox(1)",
		"file:///etc/passwd",
		"blob:https://mini.example.ts.net/123",
		"about:blank",
		"",
		"   ",
		"https://example.com/\nfoo",
		null,
		42,
	]) {
		assert.equal(safeLiveHref(bad, base), undefined, `expected rejected: ${String(bad)}`);
	}
});

test("buildLiveBridge injects light/dark design tokens, live theme sync, and error handling", () => {
	const light = buildLiveBridge({ dark: false, mobile: false });
	const darkMobile = buildLiveBridge({ dark: true, mobile: true });

	for (const token of ["--surface", "--surface-2", "--fg", "--muted", "--border", "--accent", "--viz-1", "--viz-7", "--font-sans", "--font-mono"]) {
		assert.ok(light.includes(token), `missing token ${token}`);
	}
	assert.match(light, /let theme = "light";/);
	assert.match(light, /let isMobile = false;/);
	assert.match(darkMobile, /let theme = "dark";/);
	assert.match(darkMobile, /let isMobile = true;/);
	assert.match(light, /m\.type === "log:theme"/);
	assert.match(light, /onTheme:/);
	assert.match(light, /log-live-err/);
	assert.match(light, /type: "log:send"/);
	assert.match(light, /type: "log:open"/);
	assert.match(light, /type: "log:expand"/);
	// Ephemeral interactive instrument helpers: touch-safe drag, DPI canvas resize, CSS color probe, and pointerup touch refresh.
	assert.match(light, /touch-action:none/);
	assert.match(light, /addEventListener\("pointerup", touch, true\)/);
	assert.match(light, /addEventListener\("click", touch, true\)/);
	assert.match(light, /color: resolveColor/);
	assert.match(light, /onResize: onResizeEl/);
	assert.match(light, /drag: attachDrag/);
	assert.match(light, /get reducedMotion\(\)/);
});
