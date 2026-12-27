// GET /api/explorer?since=ms: Log's inner movements, read-only from log.sqlite, for the explorer view (UI).
// nodes: the user, every thread (artifact or room) and the stores, each {id, name, kind: mind|thing, home, top}; top is the
// room under the main chat that a thread rolls up to. moves: [{at, from, to, kind, e, cel?}], one per message that
// started a turn (the user, a tell, an event) and per tool call that reached a store (a commit, a job, a memory write,
// an artifact write). woke: turn starts per thread in the window.
import { DatabaseSync } from "node:sqlite";
import { bracketEntries, globalTimeBounds, resolveWindowRange } from "./time-window.ts";

const DAY = 86_400_000;
const STORES: Record<string, string> = {
	cels: "cels",
	memory: "memory rows",
	artifacts: "~/Artifacts",
	code: "~/Code",
	clock: "daily rounds",
	listener: "listeners",
	server: "server notices",
};
const TOOLS: Array<[RegExp, string, string]> = [
	[/git commit/, "code", "commit"],
	[/rexcel (?:set|run) /, "cels", "job"],
	[/tools\.memory\(\{\s*write|"write":\s*\{/, "memory", "remembers"],
];

type NodeId = number | string;
type ExplorerThing = { id: number; title?: string; home?: number | null; room?: boolean };
type ExplorerMove = { at: number; from: NodeId; to: NodeId; kind: string; e: number; cel?: string };
type ExplorerNode = { id: NodeId; name: string; kind: "mind" | "thing"; home?: number | null; top?: number; room?: boolean; order?: number };

const sender = (by: string | null | undefined): NodeId => {
	const m = /^(?:artifact|room) (\d+)/.exec(by ?? "");
	if (m) return Number(m[1]);
	if ((by ?? "").startsWith("log (main chat)")) return 1;
	return /jobs/i.test(by ?? "") ? "cels" : "server";
};

const eventSource = (text: string): [string, string] => {
	if (text.startsWith("[job")) return ["cels", "job note"];
	if (/daily round|^\[event · (night|wake|timer)/.test(text)) return ["clock", "wake"];
	if (/listener/.test(text.slice(0, 40))) return ["listener", "event"];
	return ["server", "event"];
};

// Up = purpose, from the pinned decisions topic, not a table here: the Shape line gives the organs' order (Log first,
// the whole), the Owner threads line maps each name to its thread; what the Owner line names beyond Shape comes after.
export const orderOf = (decisions = ""): Map<NodeId, number> => {
	const owners = new Map<string, number>([...(/Owner threads:([^\n]*)/.exec(decisions)?.[1] ?? "").matchAll(/([A-Z][\w ]*?) (\d{3,})/g)].map((m) => [m[1].trim(), Number(m[2])]));
	const shape = /Shape:([^\n]*)/.exec(decisions)?.[1] ?? "";
	const named: Array<[string, number]> = [...owners.keys()].map((n) => [n, shape.search(new RegExp(`\\b${n}\\b`))]);
	const ranked = [
		"Log",
		...named.filter(([n, i]) => n !== "Log" && i >= 0).sort((a, b) => a[1] - b[1]).map(([n]) => n),
		...named.filter(([n, i]) => n !== "Log" && i < 0).map(([n]) => n),
	];
	const order = new Map<NodeId, number>([["max", 0], [1, 1]]);
	ranked.forEach((n, i) => {
		const id = owners.get(n);
		if (id !== undefined && !order.has(id)) order.set(id, i + 2); // first name for an id wins
	});
	return order;
};

type ArrivalRow = { id: number; cid: number; kind: string; at: number | null; by: string | null; text: string | null };
type CallRow = { id: number; cid: number; at: number | null; call: string };

export const explorer = ({
	dbPath,
	rooms,
	items,
	since,
	until,
	decisions,
}: {
	dbPath: string;
	rooms: ExplorerThing[];
	items: ExplorerThing[];
	since?: number;
	until?: number;
	decisions?: string;
}) => {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const range = resolveWindowRange({ since, until, days: 1 });
		const start = range.since;
		const end = range.now;
		const bounds = globalTimeBounds(db, end);
		const { firstId: first, lastId: last } = bracketEntries(db, start, end, { explicitUntil: range.explicit });
		const moves: ExplorerMove[] = [];
		const woke: Record<number, number> = {};
		const arrivals = db
			.prepare(
				`SELECT id, conversation_id AS cid, json_extract(record, '$.kind') AS kind, json_extract(record, '$.data.at') AS at,
				 json_extract(record, '$.data.by') AS by,
				 substr(coalesce(json_extract(record, '$.data.text'), json_extract(record, '$.model[0].content'), ''), 1, 300) AS text
				 FROM entries WHERE id >= ? AND id <= ? AND json_extract(record, '$.kind') IN ('log.user', 'log.third', 'log.event')`,
			)
			.all(first, last) as unknown as ArrivalRow[];
		for (const r of arrivals) {
			if (typeof r.at !== "number" || !(r.at >= start) || r.at > end) continue;
			woke[r.cid] = (woke[r.cid] ?? 0) + 1;
			const text = String(r.text ?? "").replace(/^\[[^\]]*third person[^\]]*\]\s*/, "");
			let from: NodeId;
			let kind: string;
			if (r.kind === "log.user") [from, kind] = ["max", "asks"];
			else if (r.kind === "log.third") [from, kind] = [sender(r.by), "tell"];
			else [from, kind] = eventSource(text);
			if (from === "cels" && kind === "tell") kind = "job note";
			const cel = /cel\(([.\d]+)\)/.exec(text)?.[1];
			moves.push({ at: r.at, from, to: r.cid, kind, e: r.id, ...(from === "cels" && cel ? { cel } : {}) });
		}
		const calls = db
			.prepare(
				`SELECT e.id, e.conversation_id AS cid, json_extract(e.record, '$.model[0].timestamp') AS at, j.value AS call
				 FROM entries e, json_each(json_extract(e.record, '$.model[0].content')) j
				 WHERE e.id >= ? AND e.id <= ? AND json_extract(e.record, '$.model[0].role') = 'assistant' AND json_extract(j.value, '$.type') = 'toolCall'`,
			)
			.all(first, last) as unknown as CallRow[];
		for (const r of calls) {
			if (typeof r.at !== "number" || !(r.at >= start) || r.at > end) continue;
			const call = JSON.parse(r.call) as { name?: string; arguments?: Record<string, unknown> };
			const args = JSON.stringify(call.arguments ?? {});
			for (const [re, to, kind] of TOOLS) {
				if (re.test(args)) {
					const cel = kind === "job" ? /rexcel set (?:--\S+ )*'?([.\d]+)/.exec(args)?.[1] : undefined;
					moves.push({ at: r.at, from: r.cid, to, kind, e: r.id, ...(cel ? { cel } : {}) });
				}
			}
			const action = call.arguments?.action;
			if (call.name === "artifact" && typeof action === "string" && ["create", "update"].includes(action)) {
				moves.push({ at: r.at, from: r.cid, to: "artifacts", kind: "writes", e: r.id });
			}
		}
		moves.sort((a, b) => a.at - b.at);

		const things = new Map<number, ExplorerThing>([...rooms.map((r): [number, ExplorerThing] => [r.id, { ...r, room: true }]), ...items.map((a): [number, ExplorerThing] => [a.id, a])]);
		const top = (id: number): number => {
			for (let t = things.get(id), n = 0; t && n < 20; t = t.home != null ? things.get(t.home) : undefined, n++) {
				if (t.home === 1 || t.home == null) return t.id;
			}
			return id;
		};
		// A thread no longer in the index (a deleted artifact) drops out, with its moves and wakes.
		const gone = (id: NodeId): boolean => typeof id === "number" && id !== 1 && !things.has(id);
		for (const k of Object.keys(woke)) {
			const n = Number(k);
			if (gone(n)) delete woke[n];
		}
		const kept = moves.filter((m) => !gone(m.from) && !gone(m.to));
		const ids = new Set<NodeId>(["max", 1, ...Object.keys(STORES), ...Object.keys(woke).map(Number)]);
		for (const m of kept) ids.add(m.from), ids.add(m.to);
		const order = orderOf(decisions);
		for (const id of order.keys()) ids.add(id);
		const nodes: ExplorerNode[] = [...ids].map((id) => ({ ...nodeOf(id), ...(order.has(id) ? { order: order.get(id) } : {}) }));
		return { since: start, now: end, bounds, lod: range.lod, nodes, moves: kept, woke };

		function nodeOf(id: NodeId): ExplorerNode {
			if (id === "max") return { id, name: "User", kind: "mind" };
			if (typeof id === "string" && STORES[id]) return { id, name: STORES[id], kind: "thing" };
			if (id === 1) return { id, name: "the main chat", kind: "mind" };
			const numId = Number(id);
			const t = things.get(numId);
			return { id, name: t?.title ?? `#${id}`, kind: "mind", home: t?.home ?? null, top: top(numId), ...(t?.room ? { room: true } : {}) };
		}
	} finally {
		db.close();
	}
};

// GET /api/explorer/node?id=: one thread's depth for the view's sheet: its live standing asks, its open todos (todos,
// read by the caller), its last 3 assistant texts, its model cost over the last 7 days, and the thread to open.
export const explorerNode = ({ dbPath, id, todos = [] }: { dbPath: string; id: number; todos?: Array<{ id: string; text: string }> }) => {
	const db = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const asks = (
			db
				.prepare(`SELECT topic, quote FROM standing WHERE cid = ? AND state = 'live' GROUP BY key ORDER BY max(id) DESC`)
				.all(id) as unknown as Array<{ topic: string | null; quote: string }>
		).map((r) => ({ topic: r.topic, quote: r.quote }));
		const texts = (
			db
				.prepare(
					`SELECT j.value AS text FROM entries e, json_each(json_extract(e.record, '$.model[0].content')) j
				 WHERE e.conversation_id = ? AND json_extract(e.record, '$.model[0].role') = 'assistant' AND json_extract(j.value, '$.type') = 'text'
				 ORDER BY e.id DESC LIMIT 12`,
				)
				.all(id) as unknown as Array<{ text: string }>
		)
			.map((r) => (JSON.parse(r.text) as { text?: string }).text?.replace(/\s+/g, " ").trim() ?? "")
			.filter((t) => Boolean(t) && t !== "·")
			.slice(0, 3)
			.map((t) => (t.length > 110 ? t.slice(0, 109) + "…" : t));
		const since = Date.now() - 7 * DAY;
		const costRow = db
			.prepare(
				`SELECT coalesce(sum(json_extract(record, '$.model[0].usage.cost.total')), 0) AS c FROM entries
				 WHERE conversation_id = ? AND json_extract(record, '$.model[0].role') = 'assistant' AND json_extract(record, '$.model[0].timestamp') >= ?`,
			)
			.get(id, since) as { c?: number } | undefined;
		const cost = Number(costRow?.c ?? 0);
		return { id, asks, todos: todos.map((t) => ({ id: t.id, text: t.text })), last: texts, cost: Math.round(cost * 100) / 100, thread: id };
	} finally {
		db.close();
	}
};
