// Where the parts of a circuit node sit, shared by the docs' two circuit drawings: the guide's labeled figures
// (pilot.ts) and README.md's picture (codemode-map.ts). The sizes are the app's own (circuit-geometry.ts). Pure.
import { measurePlan, SQL_DIMS, SYS1_DIMS, sys1HeadGrid } from "../../web/src/lib/circuit-geometry.ts";
import type { DataflowNode } from "../../web/src/lib/js-dataflow.ts";
import type { SqlPlan, SqlPlanNode } from "../../web/src/lib/sql-plan.ts";

/** The circuit-styles.css role a node is painted in. */
export const role = (n: DataflowNode): string => {
	if (n.kind === "tool") {
		const eff = n.call?.effect;
		if (n.call?.sys1Fanout || /classify/i.test(n.toolName ?? "")) return "sys1";
		if (/llm_query|complete/i.test(n.toolName ?? "")) return "sys2";
		return eff === "write" ? "write" : eff === "model" ? "model" : "structure";
	}
	if (n.kind === "gate" || n.opClass === "chow") return "gate";
	if (n.kind === "loop") return "loop";
	return "structure";
};

export type PlacedOp = { node: SqlPlanNode; x: number; y: number; w: number; h: number };

/** A SQL call's relational operators inside its box, and the wire from each operator to the one that reads it. */
export function placeSqlPlan(plan: SqlPlan, x: number, y: number, w: number): { ops: PlacedOp[]; wires: { x1: number; y1: number; x2: number; y2: number }[] } {
	const { SQL_HEADER_H, OP_H, LAYER_GAP, SIBLING_GAP, PAD_X, PAD_TOP, MIN_LEAF_W, MAX_NODE_W } = SQL_DIMS;
	const { maxDepth, minInnerW, reqW } = measurePlan(plan.root);
	const innerW = Math.max(minInnerW, w - PAD_X * 2);
	const startX = x + (w - innerW) / 2;
	const startY = y + SQL_HEADER_H + PAD_TOP;
	const ops: PlacedOp[] = [];
	const byNode = new Map<SqlPlanNode, PlacedOp>();
	const place = (op: SqlPlanNode, slotL: number, slotR: number, layer: number) => {
		const slotW = slotR - slotL;
		const desiredW = op.children.length > 1 ? Math.min(MAX_NODE_W, Math.max(MIN_LEAF_W, slotW * 0.68)) : Math.min(MAX_NODE_W, Math.max(MIN_LEAF_W, slotW));
		const ow = Math.min(slotW, desiredW);
		const p = { node: op, x: (slotL + slotR - ow) / 2, y: startY + layer * (OP_H + LAYER_GAP), w: ow, h: OP_H };
		ops.push(p);
		byNode.set(op, p);
		if (op.children.length) {
			const avail = Math.max(0, slotW - SIBLING_GAP * (op.children.length - 1));
			const sumReq = op.children.reduce((s, c) => s + (reqW.get(c) ?? MIN_LEAF_W), 0);
			const extra = Math.max(0, avail - sumReq);
			let curL = slotL;
			for (const c of op.children) {
				const cw = sumReq > 0 ? (reqW.get(c) ?? MIN_LEAF_W) + extra * ((reqW.get(c) ?? MIN_LEAF_W) / sumReq) : avail / op.children.length;
				place(c, curL, curL + cw, Math.max(0, layer - 1));
				curL += cw + SIBLING_GAP;
			}
		}
	};
	place(plan.root, startX, startX + innerW, maxDepth);
	const wires = ops.flatMap((p) =>
		p.node.children.flatMap((kid, idx) => {
			const kp = byNode.get(kid);
			if (!kp) return [];
			const n = p.node.children.length;
			return [{ x1: kp.x + kp.w / 2, y1: kp.y + kp.h, x2: p.x + p.w * (n === 1 ? 0.5 : (idx + 0.65) / (n + 0.3)), y2: p.y }];
		}),
	);
	return { ops, wires };
}

/** A System One call's question heads inside its box, between the bus they fan out from and the one they meet at. */
export function placeSys1Heads(nHeads: number, x: number, y: number, w: number, h: number) {
	const { HEADER_H, FAN_H, HEAD_H, ROW_GAP, COL_GAP } = SYS1_DIMS;
	const n = Math.max(1, nHeads);
	const { cols, cellW } = sys1HeadGrid(n, w);
	const cx = x + w / 2;
	const gridTop = y + HEADER_H + FAN_H;
	const heads = Array.from({ length: nHeads }, (_, idx) => {
		const r = Math.floor(idx / cols);
		const rowItems = Math.min(cols, n - r * cols);
		const rowW = rowItems * cellW + (rowItems - 1) * COL_GAP;
		return { x: cx - rowW / 2 + (idx % cols) * (cellW + COL_GAP), y: gridTop + r * (HEAD_H + ROW_GAP), w: cellW, h: HEAD_H };
	});
	return { cx, busTopY: y + HEADER_H + 2, busBotY: y + h - 8, fanH: FAN_H, heads };
}
