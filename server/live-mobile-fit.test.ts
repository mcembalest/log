// Mobile fitting of ```live blocks: the viewport meta, the bridge's content measurement, fit-to-width scaling, log.resize()
// with no height, the bubble's live-block touch exclusion, and the overflow indicator's cap. The bridge's own script runs
// here against a minimal fake DOM, so these test the code the frame really runs.
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
	buildLiveBridge,
	FIT_MIN,
	inLiveBlock,
	LIVE_FIT_JS,
	LIVE_VIEWPORT_META,
	liveHeight,
	liveOverflows,
	liveSrcDoc,
	withViewportMeta,
} from "../web/src/lib/liveSend.ts";

type Fit = {
	liveFitScale: (natW: number, availW: number, min?: number) => number;
	liveScaledHeight: (natH: number, s: number) => number;
	measureLiveContentHeight: (doc: unknown) => number;
};
const fit = new Function(`${LIVE_FIT_JS}; return { liveFitScale, liveScaledHeight, measureLiveContentHeight };`)() as Fit;

test("a viewport meta is injected once, after the doctype, and never when the block has its own", () => {
	const plain = "<div>hi</div>";
	const doc = liveSrcDoc(plain);
	assert.equal(doc.split(LIVE_VIEWPORT_META).length, 2);
	assert.ok(doc.startsWith(LIVE_VIEWPORT_META));
	assert.ok(doc.endsWith(plain));

	const withDoctype = liveSrcDoc("<!DOCTYPE html><p>x</p>");
	assert.ok(withDoctype.startsWith("<!DOCTYPE html>" + LIVE_VIEWPORT_META));

	for (const own of [
		`<meta name="viewport" content="width=500">`,
		`<META NAME=viewport content="width=device-width">`,
		`<meta content="width=device-width" name='viewport'>`,
	]) {
		assert.equal(withViewportMeta(own + "<p>x</p>"), "");
		const d = liveSrcDoc(own + "<p>x</p>");
		assert.ok(!d.includes(LIVE_VIEWPORT_META), own);
		assert.equal(d.split(own).length, 2);
	}
});

test("the bridge's defensive :where() CSS keeps media, pre, tables and long words inside the frame", () => {
	const bridge = buildLiveBridge();
	assert.match(bridge, /:where\(canvas,img,video\)\{max-width:100%;height:auto\}/);
	assert.match(bridge, /:where\(pre,table\)\{max-width:100%;overflow-x:auto\}/);
	assert.match(bridge, /:where\(body\)\{[^}]*overflow-wrap:anywhere/);
	// The old documentElement-rect auto-size (stuck at the frame's height) is gone.
	assert.doesNotMatch(bridge, /documentElement\.getBoundingClientRect\(\)\.height\), auto: true/);
});

test("fit scale and scaled height", () => {
	assert.equal(fit.liveFitScale(354, 354), 1);
	assert.equal(fit.liveFitScale(356, 354), 1); // within 2px: no scale
	assert.equal(fit.liveFitScale(600, 354), 354 / 600);
	assert.equal(fit.liveFitScale(2000, 354), FIT_MIN); // never below the floor
	assert.equal(fit.liveFitScale(0, 354), 1);
	assert.equal(fit.liveScaledHeight(500, 354 / 600), Math.ceil(500 * (354 / 600)));
	assert.equal(fit.liveScaledHeight(500, 1), 500);
	assert.equal(fit.liveScaledHeight(500, 0), 500);
});

// ---- A minimal fake DOM for the bridge ----
type El = {
	tagName: string;
	offsetTop: number;
	offsetHeight: number;
	scrollWidth?: number;
	cs?: Record<string, string>;
	children?: El[];
	getBoundingClientRect?: () => { top: number; height: number; width: number; left: number };
};

function fakeFrame({ innerWidth = 354, innerHeight = 360, mobile = true, natW = 354, body = {} as Partial<El>, children = [] as El[] } = {}) {
	const posted: any[] = [];
	const listeners: Record<string, ((e: any) => void)[]> = {};
	let rafs: (() => void)[] = [];
	const classes = new Set<string>();
	const props: Record<string, string> = {};
	const bodyEl: El & { scrollWidth: number } = {
		tagName: "BODY",
		offsetTop: 0,
		offsetHeight: 0,
		scrollWidth: natW,
		cs: {},
		children,
		...body,
	} as any;
	const root = {
		dataset: {} as Record<string, string>,
		classList: {
			add: (...c: string[]) => c.forEach((x) => classes.add(x)),
			remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
			toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
			contains: (c: string) => classes.has(c),
		},
		style: { setProperty: (k: string, v: string) => (props[k] = v) },
		get clientWidth() {
			return win.innerWidth;
		},
		get scrollWidth() {
			return win.innerWidth;
		},
		getBoundingClientRect: () => ({ top: 0, left: 0, width: win.innerWidth, height: win.innerHeight }),
	};
	const doc: any = {
		documentElement: root,
		body: bodyEl,
		getElementById: () => null,
		querySelector: () => null,
		createElement: () => ({}),
		addEventListener: () => {},
	};
	const win: any = {
		innerWidth,
		innerHeight,
		scrollY: 0,
		document: doc,
		navigator: {},
		parent: { postMessage: (m: unknown) => posted.push(JSON.parse(JSON.stringify(m))) }, // out of the vm realm
		addEventListener: (t: string, fn: (e: any) => void) => (listeners[t] ??= []).push(fn),
		requestAnimationFrame: (fn: () => void) => (rafs.push(fn), rafs.length),
		getComputedStyle: (el: El) => ({ display: "block", position: "static", ...(el.cs ?? {}) }),
		ResizeObserver: class {
			observe() {}
			disconnect() {}
		},
		MutationObserver: class {
			observe() {}
		},
		matchMedia: () => ({ matches: false }),
		setTimeout,
		JSON,
		Math,
		String,
		Number,
		Set,
	};
	win.window = win;
	doc.defaultView = win;
	const html = buildLiveBridge({ mobile });
	const script = /<script>([\s\S]*?window\.log = [\s\S]*?)<\/script>/.exec(html)![1];
	vm.runInNewContext(script, win);
	const flush = () => {
		const run = rafs;
		rafs = [];
		run.forEach((fn) => fn());
	};
	const message = (data: unknown) => listeners.message?.forEach((fn) => fn({ data }));
	const resizes = () => posted.filter((m) => m.type === "log:resize");
	return { win, root, body: bodyEl, classes, props, posted, resizes, flush, message, load: () => listeners.DOMContentLoaded?.forEach((fn) => fn({})) };
}

const child = (offsetTop: number, offsetHeight: number, cs: Record<string, string> = {}): El => ({ tagName: "DIV", offsetTop, offsetHeight, cs });

test("content height is the body's content, not the frame's height: it shrinks, and sees overflow past a 100% body", () => {
	// A short block in a frame still at its 360px start height: 120, not 360.
	const short = fakeFrame({ innerWidth: 800, mobile: false, body: { offsetHeight: 120 }, children: [child(0, 120)] });
	assert.equal(fit.measureLiveContentHeight(short.win.document), 120);
	// body { height: 100% } with a tab panel that runs past it: the panel's bottom, not the 360px body.
	const over = fakeFrame({ innerWidth: 800, mobile: false, body: { offsetHeight: 360, cs: { paddingBottom: "8px" } }, children: [child(0, 40), child(40, 700)] });
	assert.equal(fit.measureLiveContentHeight(over.win.document), 748);
	// Hidden and fixed children don't count.
	const hidden = fakeFrame({ body: { offsetHeight: 100 }, children: [child(0, 100), child(100, 900, { display: "none" }), child(0, 900, { position: "fixed" })] });
	assert.equal(fit.measureLiveContentHeight(hidden.win.document), 100);
});

test("log.resize() with no height measures and reports (resetting to auto-size); with a height, reports it", () => {
	const f = fakeFrame({ innerWidth: 800, mobile: false, body: { offsetHeight: 240 }, children: [child(0, 240)] });
	f.win.log.resize();
	assert.deepEqual(f.resizes().at(-1), { type: "log:resize", height: 240, auto: true, reset: true });
	f.win.log.resize(300.2);
	assert.deepEqual(f.resizes().at(-1), { type: "log:resize", height: 301 });
	// Never `height: undefined`, which the view drops.
	assert.ok(f.resizes().every((m) => Number.isFinite(m.height)));
});

test("a block wider than a phone's frame is scaled to fit, reports its scaled height, and draws 1:1 when expanded", () => {
	const natW = 600;
	const f = fakeFrame({ innerWidth: 354, natW, body: { offsetHeight: 500 }, children: [child(0, 500)] });
	f.load();
	f.flush();
	const s = 354 / natW;
	assert.ok(f.classes.has("log-fit") && f.classes.has("log-fit-w"));
	assert.equal(f.props["--log-fit-s"], String(s));
	assert.equal(f.props["--log-fit-w"], "600px");
	assert.equal(f.resizes().at(-1).height, Math.ceil(500 * s));
	// The frame shrinks to the scaled height; the next pass is stable (no new report).
	f.win.innerHeight = Math.ceil(500 * s);
	const n = f.resizes().length;
	f.message({ type: "log:theme", dark: false, mobile: true });
	f.flush();
	assert.equal(f.resizes().length, n);
	// An explicit height is in the block's own px, scaled with it.
	f.win.log.resize(400);
	assert.equal(f.resizes().at(-1).height, Math.ceil(400 * s));

	// Expanded: no scale, natural height.
	f.message({ type: "log:expand-state", expanded: true });
	f.flush();
	assert.ok(!f.classes.has("log-fit") && !f.classes.has("log-fit-w"));
	assert.equal(f.resizes().at(-1).height, 500);
	// Back in the bubble: fit again.
	f.message({ type: "log:expand-state", expanded: false });
	f.flush();
	assert.ok(f.classes.has("log-fit"));
	assert.equal(f.resizes().at(-1).height, Math.ceil(500 * s));
});

test("a block that fits, or a wide desktop frame, is never scaled", () => {
	const fits = fakeFrame({ innerWidth: 354, natW: 355, body: { offsetHeight: 200 }, children: [child(0, 200)] });
	fits.load();
	fits.flush();
	assert.equal(fits.classes.size, 0);
	assert.equal(fits.resizes().at(-1).height, 200);
	const desktop = fakeFrame({ innerWidth: 700, mobile: false, natW: 1200, body: { offsetHeight: 200 }, children: [child(0, 200)] });
	desktop.load();
	desktop.flush();
	assert.equal(desktop.classes.size, 0);
	assert.equal(desktop.resizes().at(-1).height, 200);
});

test("a full-height (height: 100%) block that needs fitting settles instead of shrinking every pass", () => {
	const f = fakeFrame({ innerWidth: 354, natW: 708, body: { offsetHeight: 360 }, children: [] });
	// Its body follows the frame's height.
	Object.defineProperty(f.body, "offsetHeight", { get: () => f.win.innerHeight });
	f.load();
	const heights: number[] = [];
	for (let i = 0; i < 6; i++) {
		f.flush();
		const h = f.resizes().at(-1).height;
		heights.push(h);
		f.win.innerHeight = h; // the view sizes the frame to what it was told
		f.message({ type: "log:theme", dark: false, mobile: true }); // another pass
	}
	assert.equal(heights[0], 180);
	assert.ok(heights.every((h) => h === 180), `heights: ${heights}`);
	assert.ok(f.classes.has("log-fit-fill"));
	assert.equal(f.props["--log-fit-h"], "360px"); // fills the 180px frame at scale 0.5
});

test("touches inside a live block are the block's, not the bubble's swipe or long press", () => {
	const inside = { closest: (sel: string) => (sel === "[data-live-block]" ? {} : null) };
	const outside = { closest: () => null };
	assert.equal(inLiveBlock(inside), true);
	assert.equal(inLiveBlock(outside), false);
	assert.equal(inLiveBlock(null), false);
	assert.equal(inLiveBlock({}), false); // a text node or a window has no closest
});

test("the more-below indicator uses the same cap liveHeight draws with", () => {
	const phoneMax = 506.4;
	assert.equal(liveHeight(800, true, phoneMax), "min(800px, 506.4px)");
	assert.equal(liveOverflows(800, phoneMax, 844), true);
	assert.equal(liveOverflows(507, phoneMax, 844), false); // within a pixel of the cap
	assert.equal(liveOverflows(300, phoneMax, 844), false);
	// No compiled cap: 60% of the view.
	assert.equal(liveOverflows(600, undefined, 844), true);
	assert.equal(liveOverflows(500, undefined, 844), false);
});

test("a block too wide even at the smallest scale can be panned to, not clipped", () => {
	const floored = fakeFrame({ innerWidth: 354, natW: 1200, body: { offsetHeight: 100 }, children: [child(0, 100)] });
	floored.load();
	floored.flush();
	assert.equal(floored.props["--log-fit-s"], String(FIT_MIN));
	assert.ok(floored.classes.has("log-fit-pan"));
	const fits = fakeFrame({ innerWidth: 354, natW: 600, body: { offsetHeight: 100 }, children: [child(0, 100)] });
	fits.load();
	fits.flush();
	assert.ok(!fits.classes.has("log-fit-pan"));
});
