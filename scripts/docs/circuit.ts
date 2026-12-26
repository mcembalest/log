// Shared SVG circuit renderer for documentation diagrams (Code Mode + Architecture viewpoints).
export type Tone = "read" | "model" | "pure" | "write" | "neutral";
export type Node = {
	x: number;
	y: number;
	w: number;
	h: number;
	title: string;
	detail?: string;
	tone: Tone;
	href?: string;
	dashed?: boolean;
};
export type Point = [number, number];
export type Wire = {
	from: Point;
	to: Point;
	tone?: Tone;
	via?: Point[];
	dashed?: boolean;
	label?: string;
	labelAt?: Point;
};
export type Boundary = { x: number; y: number; w: number; h: number; label: string; dashed?: boolean };
export type Circuit = {
	title: string;
	width?: number;
	height: number;
	nodes: Node[];
	wires: Wire[];
	boundaries?: Boundary[];
};

export const escapeSvg = (s: string) =>
	s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const node = (
	x: number,
	y: number,
	w: number,
	title: string,
	detail?: string,
	tone: Tone = "neutral",
	opts?: { href?: string; dashed?: boolean },
): Node => ({
	x,
	y,
	w,
	h: detail ? 52 : 36,
	title,
	detail,
	tone,
	...opts,
});

export const edge = (
	from: Node,
	to: Node,
	tone: Tone = from.tone,
	dx = 0,
	tx = 0,
	dashed = false,
	label?: string,
): Wire => ({
	from: [from.x + dx, from.y + from.h],
	to: [to.x + tx, to.y],
	tone,
	dashed,
	label,
});

export const route = (
	from: Point,
	to: Point,
	tone: Tone,
	via: Point[],
	dashed = false,
	label?: string,
	labelAt?: Point,
): Wire => ({ from, to, tone, via, dashed, label, labelAt });

export function renderCircuit(c: Circuit): string {
	const { title, width = 680, height, nodes, wires, boundaries = [] } = c;
	const enclosure = boundaries
		.map(
			({ x, y, w, h, label }) =>
				`<rect class="wire-boundary" x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/><text class="wire-boundary-label" x="${x + 12}" y="${y + 20}">${escapeSvg(label)}</text>`,
		)
		.join("");
	const connectors = wires
		.map(({ from, to, tone = "neutral", via, dashed, label, labelAt }) => {
			const mid = (from[1] + to[1]) / 2;
			const points = via ?? [
				[from[0], mid],
				[to[0], mid],
			];
			// Draw a small directional arrow before the receiving port (including upward return wires).
			const finalPoint = [...points].reverse().find((p) => p[0] !== to[0] || p[1] !== to[1]) ?? from;
			const len = Math.hypot(to[0] - finalPoint[0], to[1] - finalPoint[1]);
			let arrow = "";
			if (len >= 12) {
				const ux = (to[0] - finalPoint[0]) / len,
					uy = (to[1] - finalPoint[1]) / len;
				const [x, y] = [to[0] - ux * 7, to[1] - uy * 7];
				arrow = `<path class="wire-arrow" d="M${x} ${y} L${x - ux * 6 - uy * 3.5} ${y - uy * 6 + ux * 3.5} L${x - ux * 6 + uy * 3.5} ${y - uy * 6 - ux * 3.5} Z"/>`;
			}
			const lx = labelAt?.[0] ?? (from[0] + to[0]) / 2;
			const ly = labelAt?.[1] ?? mid + 4;
			let tag = "";
			if (label) {
				const bw = Math.max(36, label.length * 6.8 + 12);
				tag = `<rect class="wire-label-bg" x="${lx - bw / 2}" y="${ly - 11}" width="${bw}" height="15" rx="4"/><text class="wire-edge-label" x="${lx}" y="${ly}">${escapeSvg(label)}</text>`;
			}
			return `<g class="wire-${tone}"><path class="wire-line${dashed ? " wire-dashed" : ""}" d="M${from.join(" ")} ${[...points, to].map((p) => "L" + p.join(" ")).join(" ")}"/>${arrow}<circle class="wire-port" cx="${from[0]}" cy="${from[1]}" r="3"/><circle class="wire-input" cx="${to[0]}" cy="${to[1]}" r="3"/>${tag}</g>`;
		})
		.join("");
	const blocks = nodes
		.map(({ x, y, w, h, title: label, detail, tone, href, dashed }) => {
			const inner = `<rect class="wire-box${dashed ? " wire-dashed" : ""}" x="${x - w / 2}" y="${y}" width="${w}" height="${h}" rx="7"/><text class="wire-node" x="${x}" y="${y + (detail ? 20 : 23)}">${escapeSvg(label)}</text>${detail ? `<text class="wire-detail" x="${x}" y="${y + 38}">${escapeSvg(detail)}</text>` : ""}`;
			const wrapped = href ? `<a href="${escapeSvg(href)}">${inner}</a>` : inner;
			return `<g class="wire-${tone}">${wrapped}</g>`;
		})
		.join("");
	return `<svg class="wire-circuit" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeSvg(title)}"><title>${escapeSvg(title)}</title>${enclosure}${blocks}${connectors}</svg>`;
}

export const circuitFigure = (circuit: Circuit, caption: string) =>
	`<figure class="wiring-figure"><div class="wire-scroll" tabindex="0" role="region" aria-label="Scrollable circuit diagram">${renderCircuit(circuit)}</div><figcaption>${escapeSvg(caption)}</figcaption></figure>`;
