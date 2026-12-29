// Clothes: threads are decoupled from the UIs they wear, and any thread can look different. How a thread looks is a document in its own
// conversation, log.clothes, committed like its entries (pi-durable: "Everything a UI needs is committed state").
// The view is a tailor: it renders whatever the document says, and today's look when it says nothing.
//
//   { garments: [Garment], theme?: Theme, css?: string }
//   Garment: { id, where, title?, height?, folded?, bare?, ...one of what }
//     where: room (a room's own panel, above its grid; top in a thread that isn't a room) | top (above the chat) | bottom (above the composer) | side (a column beside the chat; above it on a phone)
//            | behind (a layer under the chat's messages) | instead (in place of the chat; the user can flip back)
//            | full (over the whole view until the user closes it)
//            | float (floating, minimizable corner popup over the thread; optional summary + expiresAt for ephemeral panels)
//     what:  artifact (id, live at its newest version) | cel (address, its terminal live) | view (meaning)
//            | url | html | svg | markdown (inline source) | live (structured flicker-free status/progress card)
//   Theme: { accent?, background?, foreground?, font?: sans | serif | mono, radius? } (CSS values)
//   css: any CSS, scoped to this thread's view.
//
// A thread dresses itself with one call (the artifact tool's wear), or another thread's view when the user asks.
import { defineDoc } from "@earendil-works/pi-durable";

export const Clothes = defineDoc({
	kind: "log.clothes",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ garments: [] }),
	checkpointWhen: () => true, // small; each change a whole base
});

export const WHERE = ["top", "bottom", "side", "behind", "instead", "full", "room", "stage", "float"];
export const VIEWS = ["meaning", "ui-studio"];
const WHAT = ["artifact", "cel", "view", "url", "html", "svg", "markdown", "live"];

const LIVE_STATES = ["running", "done", "pending", "error"];
function liveOf(x: any) {
	if (!x || typeof x !== "object") throw new Error("live: an object { state, headline?, progress?, startedAt?, rows?, foot? }");
	const state = LIVE_STATES.includes(x.state) ? x.state : "running";
	const progress = Array.isArray(x.progress) && x.progress.length === 2 && Number.isFinite(Number(x.progress[0])) && Number.isFinite(Number(x.progress[1])) ? [Number(x.progress[0]), Number(x.progress[1])] : undefined;
	const rows = Array.isArray(x.rows)
		? x.rows.slice(0, 40).map((r: any) => ({
				label: String(r?.label ?? ""),
				...(LIVE_STATES.includes(r?.state) && { state: r.state }),
				...(r?.detail && { detail: String(r.detail) }),
				...(r?.metric && { metric: String(r.metric) }),
				...(typeof r?.frac === "number" && Number.isFinite(r.frac) && { frac: Math.max(0, Math.min(1, r.frac)) }),
			}))
		: undefined;
	return {
		state,
		...(x.headline && { headline: String(x.headline) }),
		...(progress && { progress }),
		...(Number(x.startedAt) > 0 && { startedAt: Math.round(Number(x.startedAt)) }),
		...(rows && { rows }),
		...(x.foot && { foot: String(x.foot) }),
	};
}

// Drop ephemeral garments whose expiresAt has passed.
export const prune = (c: any, now = Date.now()) => {
	if (!c || !Array.isArray(c.garments)) return { garments: [] };
	const garments = c.garments.filter((g: any) => !(typeof g.expiresAt === "number" && g.expiresAt <= now));
	return garments.length === c.garments.length ? c : { ...c, garments };
};

// Who hears a change (files/files.ts sends it down every view's stream as artifact:clothes).
const hears = new Set<(thread: number, clothes: any) => void>();
export const onClothes = (f: (thread: number, clothes: any) => void) => (hears.add(f), () => hears.delete(f));
export const told = (thread: number | string, clothes: any) => {
	for (const f of hears) f(Number(thread), clothes);
	return clothes;
};

// One garment from loose arguments: checked, trimmed, given an id.
export function garment(g: any) {
	if (!g || typeof g !== "object") throw new Error("a garment is an object");
	const where = String(g.where ?? "top");
	if (!WHERE.includes(where)) throw new Error(`where: one of ${WHERE.join(", ")}`);
	const what = WHAT.filter((k) => g[k] != null && g[k] !== "");
	if (what.length !== 1) throw new Error(`a garment holds exactly one of ${WHAT.join(", ")}`);
	const k = what[0];
	let v = g[k];
	if (k === "artifact") {
		v = Number(String(v).replace(/^a/, ""));
		if (!Number.isInteger(v) || v <= 0) throw new Error(`artifact: an artifact id, not ${g[k]}`);
	} else if (k === "cel") {
		v = String(v).replace(/^cel\(|\)$/g, "");
		// An address in the sheet, or a block id: a cel detached from the sheet (rexcel detach) for a room panel's canvas.
		if (!/^block:[0-9a-f-]{36}$/.test(v) && (!/^\d*\.\d*$/.test(v) || v === ".")) throw new Error(`cel: an address like 1.0 or a block id, not ${g[k]}`);
	} else if (k === "view") {
		if (!VIEWS.includes(String(v))) throw new Error(`view: one of ${VIEWS.join(", ")}`);
	} else if (k === "url") {
		// A live page in its own origin (e.g. a notebook on the tailnet). Inline html is sandboxed without an
		// origin, and a page framed inside it inherits that, so apps that need storage or sockets go blank there.
		v = String(v);
		if (!/^https:\/\//.test(v)) throw new Error(`url: an https address, not ${g[k]}`);
	} else if (k === "live") {
		v = liveOf(v);
	} else v = String(v);
	const id = String(g.id ?? `${k}:${k === "html" || k === "svg" || k === "markdown" || k === "live" ? Math.random().toString(36).slice(2, 7) : v}`);
	return {
		id,
		where,
		[k]: v,
		...(g.title && { title: String(g.title) }),
		...(g.summary && { summary: String(g.summary) }),
		...(Number(g.expiresAt) > 0 && { expiresAt: Math.round(Number(g.expiresAt)) }),
		...(Number(g.height) > 0 && { height: Math.min(2000, Math.round(Number(g.height))) }),
		...(g.folded === true && { folded: true }),
		...(g.bare === true && { bare: true }),
	};
}

export function outfit(o: any) {
	if (!o || typeof o !== "object") throw new Error("clothes: an object { garments, theme?, css? }");
	const garments = (Array.isArray(o.garments) ? o.garments : []).map(garment);
	const ids = new Set<string>();
	for (const g of garments) {
		if (ids.has(g.id)) throw new Error(`two garments have id ${g.id}`);
		ids.add(g.id);
	}
	const theme = o.theme && typeof o.theme === "object" ? Object.fromEntries(Object.entries(o.theme).filter(([k, v]) => ["accent", "background", "foreground", "font", "radius"].includes(k) && typeof v === "string" && v)) : undefined;
	return { garments, ...(theme && Object.keys(theme).length && { theme }), ...(typeof o.css === "string" && o.css.trim() && { css: o.css }), ...layoutOf(o.layout) };
}

// How the thread and its artifact share the window: split is the thread's share of the width (0.15-0.85), side the
// thread's side (left | right), stack puts the thread above the artifact. The user's own drag of the divider wins.
function layoutOf(l: any) {
	if (!l || typeof l !== "object") return {};
	const v: { split?: number; side?: "left" | "right"; stack?: boolean } = {};
	if (typeof l.split === "number" && l.split >= 0.15 && l.split <= 0.85) v.split = l.split;
	if (l.side === "left" || l.side === "right") v.side = l.side;
	if (l.stack === true) v.stack = true;
	return Object.keys(v).length ? { layout: v } : {};
}

// Write a thread's clothes in a commit (tx from api.commit or root.commit): the whole outfit, or a change to it.
//   change: { clothes } replaces all; { put: garment } adds or replaces one by id; { take: id } removes one.
export async function dress(tx: any, thread: number | string, change: any) {
	const doc = await tx.doc(Clothes, thread);
	// A plain copy: the doc is the commit's overlay, unusable once the commit settles.
	const now = prune(JSON.parse(JSON.stringify({ garments: doc.garments ?? [], ...(doc.theme && { theme: doc.theme }), ...(doc.css && { css: doc.css }), ...(doc.layout && { layout: doc.layout }) })));
	let next: any;
	if (change.clothes) next = outfit(change.clothes);
	else if (change.put) {
		const g = garment(change.put);
		const at = now.garments.findIndex((x: any) => x.id === g.id);
		next = { ...now, garments: at < 0 ? [...now.garments, g] : now.garments.map((x: any, i: number) => (i === at ? g : x)) };
	} else if (change.take) next = { ...now, garments: now.garments.filter((x: any) => x.id !== String(change.take)) };
	else if (change.layout !== undefined) next = { ...now, ...(layoutOf(change.layout).layout ? layoutOf(change.layout) : { layout: undefined }) };
	else return now;
	next = JSON.parse(JSON.stringify(next));
	doc.garments = JSON.parse(JSON.stringify(next.garments));
	if (next.theme) doc.theme = next.theme;
	else delete doc.theme;
	if (next.css) doc.css = next.css;
	else delete doc.css;
	if (next.layout) doc.layout = next.layout;
	else delete doc.layout;
	return next;
}

// A readable line for the tool's answer.
export const describe = (c: any) =>
	c.garments.length || c.theme || c.css || c.layout
		? [
				...c.garments.map((g: any) => `${g.id} (${g.where}${g.title ? `, "${g.title}"` : ""})`),
				...(c.theme ? [`theme ${JSON.stringify(c.theme)}`] : []),
				...(c.css ? [`css ${c.css.length} chars`] : []),
				...(c.layout ? [`layout ${JSON.stringify(c.layout)}`] : []),
			].join("; ")
		: "nothing (today's plain look)";
