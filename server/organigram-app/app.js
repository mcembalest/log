// Organigram MCP App: the script inside the ui:// resource. It talks to the host only through the MCP Apps postMessage
// bridge (JSON-RPC 2.0 to window.parent): ui/initialize, then tool results pushed by the host, and tools/call for a
// refresh the person asks for. It never sends ui/message or ui/update-model-context (nothing here wakes a model), never
// polls, and has no network, storage, camera or device access: the resource's CSP allows none.
//
// Pure helpers are exported so Node tests exercise the same code the iframe runs; `boot` is the only DOM code.
// When inlined into the resource, import lines and `export` keywords are stripped and `boot(window)` runs.
import { nodeLabel, renderOrganigramSvg } from "./render.js";

export const APP_PROTOCOL = "2026-01-26";
export const TOOL = "organigram_view";
export const K_MIN = 0.25;
export const K_MAX = 6;

/** @typedef {{ x: number, y: number, k: number }} View */

/** Scale the whole scene into a box, centred. */
export function fitView(/** @type {{width:number,height:number}} */ scene, /** @type {number} */ vw, /** @type {number} */ vh) {
	const k = Math.max(K_MIN, Math.min(K_MAX, Math.min(vw / scene.width, vh / scene.height) || 1));
	return { x: (vw - scene.width * k) / 2, y: (vh - scene.height * k) / 2, k };
}

/** Zoom by `factor` about the point (cx, cy) in viewport coordinates, which stays put. */
export function zoomAt(/** @type {View} */ v, /** @type {number} */ factor, /** @type {number} */ cx, /** @type {number} */ cy) {
	const k = Math.max(K_MIN, Math.min(K_MAX, v.k * factor));
	const f = k / v.k;
	return { x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f, k };
}

export const panBy = (/** @type {View} */ v, /** @type {number} */ dx, /** @type {number} */ dy) => ({ x: v.x + dx, y: v.y + dy, k: v.k });

const DIRS = /** @type {Record<string, [number, number]>} */ ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] });

/** Keyboard selection: the nearest node roughly in the arrow's direction; Home/End jump to the first/last node. */
export function nextNode(/** @type {{nodes:{id:string,x:number,y:number}[]}} */ scene, /** @type {string|null} */ current, /** @type {string} */ key) {
	const nodes = scene.nodes;
	if (!nodes.length) return null;
	const i = nodes.findIndex((n) => n.id === current);
	if (key === "Home" || i < 0) return nodes[0].id;
	if (key === "End") return nodes[nodes.length - 1].id;
	const dir = DIRS[key];
	if (!dir) return current;
	const from = nodes[i];
	let best = null, score = Infinity;
	for (const n of nodes) {
		if (n === from) continue;
		const dx = n.x - from.x, dy = n.y - from.y;
		const along = dx * dir[0] + dy * dir[1];
		if (along <= 0) continue;
		const across = Math.abs(dx * dir[1] - dy * dir[0]);
		const s = along + across * 2;
		if (s < score) (score = s), (best = n.id);
	}
	return best ?? current;
}

/**
 * Fold a tool result into state. Selection and viewport survive a refresh; a node that left the grant drops its
 * selection. An unchanged answer keeps the scene and only moves the as-of time. Errors clear the picture rather than showing possibly revoked data.
 */
export function applyResult(/** @type {any} */ state, /** @type {any} */ result) {
	const sc = result && !result.isError ? result.structuredContent : undefined;
	if (!sc || typeof sc.revision !== "string") return unavailable(state);
	if (sc.unchanged && state.scene && sc.revision === state.revision) return { ...state, asOf: sc.asOf, status: "current" };
	if (!sc.scene || !Array.isArray(sc.scene.nodes)) return unavailable(state);
	const keep = state.selected && sc.scene.nodes.some((/** @type {any} */ n) => n.id === state.selected);
	return { ...state, scene: sc.scene, revision: sc.revision, asOf: sc.asOf, selected: keep ? state.selected : null, status: "current", fresh: !state.scene };
}

const unavailable = (/** @type {any} */ state) => ({ ...state, scene: null, selected: null, revision: null, status: "unavailable" });

/** JSON-RPC over postMessage. `post` sends to the host; `handle` takes what the host sends. */
export function createBridge(/** @type {(m: any) => void} */ post, /** @type {(method: string, params: any) => any} */ onHost) {
	let seq = 0;
	const waiting = new Map();
	return {
		request(/** @type {string} */ method, /** @type {any} */ params, timeoutMs = 30000) {
			const id = ++seq;
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => (waiting.delete(id), reject(new Error("timeout"))), timeoutMs);
				waiting.set(id, { resolve, reject, timer });
				post({ jsonrpc: "2.0", id, method, params });
			});
		},
		notify(/** @type {string} */ method, /** @type {any} */ params) { post({ jsonrpc: "2.0", method, params }); },
		handle(/** @type {any} */ m) {
			if (!m || m.jsonrpc !== "2.0") return;
			if (m.method === undefined && waiting.has(m.id)) {
				const w = waiting.get(m.id);
				waiting.delete(m.id);
				clearTimeout(w.timer);
				return m.error ? w.reject(Object.assign(new Error(String(m.error.message ?? "error")), { code: m.error.code })) : w.resolve(m.result);
			}
			if (typeof m.method !== "string") return;
			const out = onHost(m.method, m.params);
			if (m.id !== undefined) Promise.resolve(out).then((result) => post({ jsonrpc: "2.0", id: m.id, result: result ?? {} }),
				() => post({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Method not found" } }));
		},
	};
}

/** Methods this app sends. Tests assert nothing outside this list ever leaves the iframe. */
export const SENT_METHODS = ["ui/initialize", "ui/notifications/initialized", "ui/notifications/size-changed", "tools/call"];

/* c8 ignore start: DOM glue, exercised in a browser */
export function boot(/** @type {any} */ win) {
	const doc = win.document;
	const $ = (/** @type {string} */ s) => doc.querySelector(s);
	const stage = $("#stage"), status = $("#status"), inspect = $("#inspect"), refreshBtn = $("#refresh");
	/** @type {any} */
	let state = { scene: null, revision: null, asOf: null, selected: null, status: "waiting", view: { x: 0, y: 0, k: 1 } };
	let canRefresh = false, busy = false;
	const bridge = createBridge((m) => win.parent.postMessage(m, "*"), (method, params) => {
		if (method === "ui/notifications/tool-result") show(applyResult(state, params));
		else if (method === "ui/notifications/host-context-changed") theme(params);
		else if (method === "ui/resource-teardown") { show(unavailable(state)); return {}; }
		else if (method === "ping") return {};
		return undefined;
	});
	win.addEventListener("message", (/** @type {any} */ e) => { if (e.source === win.parent) bridge.handle(e.data); });
	const theme = (/** @type {any} */ ctx) => {
		const t = ctx?.theme;
		if (t === "dark" || t === "light") doc.documentElement.dataset.theme = t;
	};
	const size = () => ({ w: stage.clientWidth || 320, h: stage.clientHeight || 240 });
	function draw() {
		const s = state.scene;
		if (!s) { stage.innerHTML = ""; inspect.textContent = "No current Organigram."; return; }
		stage.innerHTML = renderOrganigramSvg(s, { selected: state.selected, view: state.view, title: "Organigram, as of revision " + state.revision });
		const svg = stage.firstElementChild;
		const { w, h } = size();
		svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
		svg.setAttribute("width", "100%");
		svg.setAttribute("height", "100%");
		const bg = svg.querySelector(".og-bg");
		bg.setAttribute("width", String(w)); bg.setAttribute("height", String(h));
		const n = s.nodes.find((/** @type {any} */ x) => x.id === state.selected);
		inspect.textContent = n ? nodeLabel(n) + (n.cid ? ` · thread ${n.cid}` : "") + (n.total !== undefined ? ` · ${n.total} entries` : "") : "Tap a node to inspect it.";
		if (n) svg.querySelector(`[data-id="${CSS.escape(n.id)}"]`)?.focus({ preventScroll: true });
	}
	function show(/** @type {any} */ next) {
		const first = next.fresh;
		state = { ...next, fresh: false };
		if (first && state.scene) { const { w, h } = size(); state.view = fitView(state.scene, w, h); }
		status.textContent = state.status === "current" ? `Revision ${state.revision} · as of ${new Date(state.asOf).toLocaleTimeString()}`
			: state.status === "unavailable" ? "Organigram unavailable." : "Waiting for data…";
		draw();
	}
	const select = (/** @type {string|null} */ id) => { state = { ...state, selected: id }; draw(); };
	async function refresh() {
		if (!canRefresh || busy) return;
		busy = true; refreshBtn.disabled = true;
		const { w, h } = state.scene ? { w: state.scene.width, h: state.scene.height } : size();
		try {
			show(applyResult(state, await bridge.request("tools/call", { name: TOOL, arguments: { format: "scene", since: state.revision ?? undefined, width: Math.round(Math.max(320, Math.min(2400, w))), height: Math.round(Math.max(240, Math.min(2400, h))) } })));
		} catch { show(unavailable(state)); }
		finally { busy = false; refreshBtn.disabled = !canRefresh; }
	}
	// Pointer: drag pans, tap selects, wheel and pinch zoom.
	const pts = new Map();
	let moved = 0, pinch = 0;
	stage.addEventListener("pointerdown", (/** @type {any} */ e) => { stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; });
	stage.addEventListener("pointermove", (/** @type {any} */ e) => {
		const last = pts.get(e.pointerId);
		if (!last) return;
		if (pts.size === 2) {
			const [a, b] = [...pts.values()];
			const d0 = Math.hypot(a.x - b.x, a.y - b.y);
			pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
			const [c, d] = [...pts.values()];
			const d1 = Math.hypot(c.x - d.x, c.y - d.y);
			const r = stage.getBoundingClientRect();
			if (d0 > 0) state = { ...state, view: zoomAt(state.view, d1 / d0, (c.x + d.x) / 2 - r.left, (c.y + d.y) / 2 - r.top) };
			pinch = 1; moved += 10;
		} else {
			const dx = e.clientX - last.x, dy = e.clientY - last.y;
			moved += Math.abs(dx) + Math.abs(dy);
			pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
			if (moved > 4) state = { ...state, view: panBy(state.view, dx, dy) };
		}
		stage.querySelector(".og-viewport")?.setAttribute("transform", `translate(${state.view.x} ${state.view.y}) scale(${state.view.k})`);
	});
	const up = (/** @type {any} */ e) => {
		pts.delete(e.pointerId);
		if (pts.size) return;
		if (moved <= 4 && !pinch) {
			const hit = doc.elementFromPoint(e.clientX, e.clientY)?.closest?.(".og-node");
			select(hit ? hit.getAttribute("data-id") : null);
		}
		pinch = 0;
	};
	stage.addEventListener("pointerup", up);
	stage.addEventListener("pointercancel", (/** @type {any} */ e) => { pts.delete(e.pointerId); pinch = 0; });
	stage.addEventListener("wheel", (/** @type {any} */ e) => {
		e.preventDefault();
		const r = stage.getBoundingClientRect();
		state = { ...state, view: zoomAt(state.view, Math.exp(-e.deltaY / 300), e.clientX - r.left, e.clientY - r.top) };
		draw();
	}, { passive: false });
	doc.addEventListener("keydown", (/** @type {any} */ e) => {
		if (!state.scene || e.target?.tagName === "BUTTON") return;
		const { w, h } = size();
		const key = e.key;
		if (key in DIRS || key === "Home" || key === "End") { e.preventDefault(); select(nextNode(state.scene, state.selected, key)); }
		else if (key === "+" || key === "=") { state = { ...state, view: zoomAt(state.view, 1.25, w / 2, h / 2) }; draw(); }
		else if (key === "-") { state = { ...state, view: zoomAt(state.view, 0.8, w / 2, h / 2) }; draw(); }
		else if (key === "0") { state = { ...state, view: fitView(state.scene, w, h) }; draw(); }
		else if (key === "Escape") select(null);
		else if (key === "r" || key === "R") void refresh();
	});
	// Tab stays native (every node is focusable); focusing a node selects it.
	stage.addEventListener("focusin", (/** @type {any} */ e) => {
		const id = e.target?.closest?.(".og-node")?.getAttribute("data-id");
		if (id && id !== state.selected) select(id);
	});
	$("#zin").addEventListener("click", () => { const { w, h } = size(); state = { ...state, view: zoomAt(state.view, 1.25, w / 2, h / 2) }; draw(); });
	$("#zout").addEventListener("click", () => { const { w, h } = size(); state = { ...state, view: zoomAt(state.view, 0.8, w / 2, h / 2) }; draw(); });
	$("#fit").addEventListener("click", () => { if (state.scene) { const { w, h } = size(); state = { ...state, view: fitView(state.scene, w, h) }; draw(); } });
	refreshBtn.addEventListener("click", () => void refresh());
	new win.ResizeObserver(() => draw()).observe(stage);
	bridge.request("ui/initialize", { protocolVersion: APP_PROTOCOL, appInfo: { name: "log-organigram", version: "1.0.0" }, appCapabilities: {} })
		.then((/** @type {any} */ r) => {
			canRefresh = !!r?.hostCapabilities?.serverTools;
			refreshBtn.disabled = !canRefresh;
			refreshBtn.title = canRefresh ? "Refresh (r)" : "This host cannot refresh apps";
			theme(r?.hostContext);
			bridge.notify("ui/notifications/initialized", {});
		}, () => { status.textContent = "This host did not answer ui/initialize."; });
}
/* c8 ignore stop */
