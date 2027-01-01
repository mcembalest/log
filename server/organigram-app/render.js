// Organigram scene -> SVG markup. One renderer for both faces of the MCP App: the live view inside the host's sandboxed
// iframe (this file's text is inlined into the ui:// resource) and the static SVG/PNG fallback that old clients get in
// the tool result. Pure: no DOM, no Node. The scene is a projection of the native Organigram graph
// (web/src/components/explorer/mesh-layout.ts buildMeshGraph), already cut down to what the grant may see.
//
// Plain JavaScript on purpose: the host iframe cannot fetch anything, so the app ships as one HTML document with no
// build step, and Node imports the same source for the fallback.

/** @typedef {{ id: string, label: string, sub?: string, role: string, zone: string, shape: string, x: number, y: number, r: number, w?: number, h?: number, cid?: number, status: string, total?: number }} SceneNode */
/** @typedef {{ id: string, from: string, to: string, flowKind: string, d: string, width: number, dash?: string, stroke: string }} SceneLink */
/** @typedef {{ width: number, height: number, nodes: SceneNode[], links: SceneLink[] }} Scene */
/** @typedef {{ ink: string, muted: string, surface: string, surface2: string, accent: string, alert: string, rule: string, font: string }} Paint */

/** Live paint: the host iframe carries Log's design tokens as CSS variables. */
export const LIVE_PAINT = {
	ink: "var(--mesh-ink, #141414)",
	muted: "var(--mesh-muted, #5c5c56)",
	surface: "var(--mesh-surface, #ffffff)",
	surface2: "var(--mesh-surface-2, #f7f7f5)",
	accent: "var(--mesh-accent, #6d1b28)",
	alert: "var(--mesh-alert, #c81e1e)",
	rule: "var(--mesh-rule-strong, #8a8a85)",
	font: "var(--mesh-font-body, ui-sans-serif, system-ui, sans-serif)",
};

const ESC = /** @type {Record<string, string>} */ ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" });
export const esc = (/** @type {unknown} */ s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const num = (/** @type {number} */ n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);
/** Accept only what quadPath emits: M/Q commands and numbers. Anything else draws nothing. */
const safePath = (/** @type {string} */ d) => (/^[MQLC0-9.,\s-]*$/.test(d) ? d : "");
/** Stroke from the shared edge grammar is `var(--mesh-x, #hex)`; static paint resolves it to the fallback colour. */
const safeStroke = (/** @type {string} */ s, /** @type {boolean} */ live) => {
	const m = /^var\(--[a-z0-9-]+, (#[0-9a-f]{3,8})\)$/i.exec(s);
	if (!m) return /^#[0-9a-f]{3,8}$/i.test(s) ? s : "#5c5c56";
	return live ? s : m[1];
};

/** @param {SceneNode} n */
export const nodeLabel = (n) => [...new Set([n.label, n.sub, n.role].filter(Boolean))].join(". ");

/**
 * @param {Scene} scene
 * @param {{ paint?: Paint, selected?: string | null, view?: { x: number, y: number, k: number }, title?: string, live?: boolean }} [opts]
 */
export function renderOrganigramSvg(scene, opts = {}) {
	const live = opts.live ?? true;
	const p = opts.paint ?? LIVE_PAINT;
	const v = opts.view ?? { x: 0, y: 0, k: 1 };
	const W = num(scene.width), H = num(scene.height);
	const title = opts.title ?? "Organigram";
	const out = [];
	out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="group" aria-label="${esc(title)}" font-family="${esc(p.font)}">`);
	out.push(`<title>${esc(title)}</title>`);
	out.push(`<rect class="og-bg" x="0" y="0" width="${W}" height="${H}" fill="${esc(p.surface)}"/>`);
	out.push(`<g class="og-viewport" transform="translate(${num(v.x)} ${num(v.y)}) scale(${Math.round(v.k * 1000) / 1000})">`);
	out.push(`<g class="og-links" fill="none" stroke-linecap="round">`);
	for (const l of scene.links) {
		const d = safePath(l.d);
		if (!d) continue;
		const sel = opts.selected && (l.from === opts.selected || l.to === opts.selected);
		out.push(`<path d="${d}" stroke="${esc(safeStroke(l.stroke, live))}" stroke-width="${num(sel ? l.width + 1 : l.width)}"${l.dash ? ` stroke-dasharray="${esc(l.dash)}"` : ""} opacity="${opts.selected && !sel ? 0.35 : 0.9}" data-from="${esc(l.from)}" data-to="${esc(l.to)}"/>`);
	}
	out.push(`</g><g class="og-nodes">`);
	for (const n of scene.nodes) {
		const sel = opts.selected === n.id;
		const stroke = sel ? p.accent : n.status === "active" ? p.ink : p.rule;
		const sw = sel ? 3 : n.zone === "core" || n.zone === "hub" ? 2 : 1.25;
		const fill = n.zone === "core" || n.zone === "hub" ? p.surface2 : p.surface;
		out.push(`<g class="og-node" data-id="${esc(n.id)}" transform="translate(${num(n.x)} ${num(n.y)})" tabindex="0" role="button" aria-pressed="${sel}" aria-label="${esc(nodeLabel(n))}">`);
		if (n.shape === "room" || n.shape === "pill" || n.shape === "device") {
			const w = num(n.w ?? n.r * 2.6), h = num(n.h ?? n.r * 1.4);
			out.push(`<rect x="${num(-w / 2)}" y="${num(-h / 2)}" width="${w}" height="${h}" rx="${n.shape === "pill" ? num(h / 2) : 6}" fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="${sw}"/>`);
		} else {
			out.push(`<circle r="${num(n.r)}" fill="${esc(fill)}" stroke="${esc(stroke)}" stroke-width="${sw}"/>`);
			if (n.shape === "portal" || n.zone === "hub") out.push(`<circle r="${num(n.r + 4.5)}" fill="none" stroke="${esc(p.rule)}" stroke-width="1"/>`);
		}
		const big = n.zone === "core" || n.zone === "hub" || n.zone === "organ";
		// A compact native ring still needs readable labels: never paint outside a node's available width.
		const width = Math.max(1, (n.w ?? n.r * 1.8) - 4);
		const labelSize = big ? 12 : 11;
		const fitLabel = (/** @type {string} */ t, /** @type {number} */ size) =>
			t.length * size * 0.57 > width ? ` textLength="${num(width)}" lengthAdjust="spacingAndGlyphs"` : "";
		out.push(`<text text-anchor="middle" dy="${n.sub ? "-0.1em" : "0.35em"}" font-size="${labelSize}"${fitLabel(n.label, labelSize)} font-weight="${big ? 600 : 500}" fill="${esc(p.ink)}">${esc(n.label)}</text>`);
		if (n.sub) out.push(`<text text-anchor="middle" dy="1.1em" font-size="11"${fitLabel(n.sub, 11)} fill="${esc(p.muted)}">${esc(n.sub)}</text>`);
		out.push(`</g>`);
	}
	out.push(`</g></g></svg>`);
	return out.join("");
}

/** The same scene as plain text, for clients that show neither apps nor images. @param {Scene} scene */
export function describeOrganigram(scene) {
	const byId = new Map(scene.nodes.map((n) => [n.id, n]));
	const lines = scene.nodes.map((n) => `- ${n.label}${n.sub ? ` (${n.sub})` : ""}: ${n.zone}${n.cid ? ` #${n.cid}` : ""}${n.total !== undefined ? `, ${n.total} entries` : ""}`);
	const edges = scene.links.map((l) => `- ${byId.get(l.from)?.label ?? l.from} -> ${byId.get(l.to)?.label ?? l.to} (${l.flowKind})`);
	return [`Nodes (${scene.nodes.length}):`, ...lines, `Edges (${scene.links.length}):`, ...edges].join("\n");
}
