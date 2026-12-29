// Layer 1 shared SQLite blackboard + Layer 3 3-tier Bradley operad plug gate (●).
// Replaces prose-mail wakes for routine fyi/report traffic: threads publish typed facts to `blackboard` in
// log.sqlite (queried via SQL in <1 ms at $0), while a 3-tier System One cascade (local $0 d1-2B -> cloud
// gemini-decision-2) plugs passive updates and wakes Layer 4 threads only on real ask/conflict/decision gates.
import { logHome } from "./places.ts";
import { stateDb } from "./state.ts";

export type MailKind = "ask" | "report" | "fyi" | "fact";
export type GateTier = "typed_ask" | "typed_fyi" | "local_d1" | "cloud_sys1" | "fail_open";
export type GateAction = "plug" | "wake";

export type BlackboardEntry = {
	topic: string;
	key?: string;
	fromThread: number;
	toThread?: number | null;
	kind: MailKind;
	text: string;
	payload?: unknown;
	refs?: string[];
};

export type BlackboardRow = {
	id: number;
	topic: string;
	key: string | null;
	fromThread: number;
	toThread: number | null;
	kind: MailKind;
	text: string;
	payload: unknown;
	refs: string[];
	status: "open" | "plugged" | "woken" | "submitted" | "read";
	gateTier: GateTier | null;
	gateP: number | null;
	gateCost: number;
	createdAt: number;
	readAt: number | null;
};

export type GatePolicy = {
	lo1: number; // local d1-2B <= lo1 -> plug at $0
	hi1: number; // local d1-2B >= hi1 -> wake directly without cloud call
	th2: number; // cloud gemini-decision-2 >= th2 -> wake; else plug
	directAsk: boolean; // explicit kind === "ask" bypasses gating (100% ask recall)
};

export const DEFAULT_POLICY: GatePolicy = {
	lo1: 0.25,
	hi1: 0.80,
	th2: 0.50,
	directAsk: true,
};

export type ClassifierScore = { p: number; cost?: number; ms?: number };
export type GateResult = {
	action: GateAction;
	tier: GateTier;
	p: number;
	cost: number;
	ms: number;
};

const ready = new Set<string>();

const db = (home = logHome()) => {
	const d = stateDb(home);
	if (!ready.has(home)) {
		d.exec(`CREATE TABLE IF NOT EXISTS blackboard (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			topic TEXT NOT NULL,
			key TEXT,
			from_thread INTEGER NOT NULL,
			to_thread INTEGER,
			kind TEXT NOT NULL,
			text TEXT NOT NULL,
			payload TEXT,
			refs TEXT,
			status TEXT NOT NULL DEFAULT 'open',
			gate_tier TEXT,
			gate_p REAL,
			gate_cost REAL NOT NULL DEFAULT 0,
			created_at INTEGER NOT NULL,
			read_at INTEGER
		);
		CREATE INDEX IF NOT EXISTS blackboard_by_topic ON blackboard(topic, created_at DESC);
		CREATE INDEX IF NOT EXISTS blackboard_by_target ON blackboard(to_thread, status, created_at DESC);`);
		ready.add(home);
	}
	return d;
};

const toRow = (r: any): BlackboardRow => ({
	id: Number(r.id),
	topic: String(r.topic),
	key: r.key ?? null,
	fromThread: Number(r.from_thread),
	toThread: r.to_thread === null || r.to_thread === undefined ? null : Number(r.to_thread),
	kind: r.kind as MailKind,
	text: String(r.text),
	payload: r.payload ? JSON.parse(r.payload) : null,
	refs: r.refs ? JSON.parse(r.refs) : [],
	status: r.status,
	gateTier: r.gate_tier ?? null,
	gateP: r.gate_p === null || r.gate_p === undefined ? null : Number(r.gate_p),
	gateCost: Number(r.gate_cost ?? 0),
	createdAt: Number(r.created_at),
	readAt: r.read_at === null || r.read_at === undefined ? null : Number(r.read_at),
});

export const publish = (
	entry: BlackboardEntry,
	opts: { home?: string; status?: BlackboardRow["status"]; gate?: GateResult; now?: number } = {},
): BlackboardRow => {
	const home = opts.home ?? logHome();
	const now = opts.now ?? Date.now();
	const status = opts.status ?? "open";
	const stmt = db(home).prepare(
		`INSERT INTO blackboard (topic, key, from_thread, to_thread, kind, text, payload, refs, status, gate_tier, gate_p, gate_cost, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
	);
	const row = stmt.get(
		entry.topic,
		entry.key ?? null,
		entry.fromThread,
		entry.toThread ?? null,
		entry.kind,
		entry.text,
		entry.payload === undefined ? null : JSON.stringify(entry.payload),
		JSON.stringify(entry.refs ?? []),
		status,
		opts.gate?.tier ?? null,
		opts.gate?.p ?? null,
		opts.gate?.cost ?? 0,
		now,
	);
	return toRow(row);
};

export const query = (
	q: {
		topic?: string;
		key?: string;
		toThread?: number;
		fromThread?: number;
		status?: BlackboardRow["status"] | BlackboardRow["status"][];
		since?: number;
		limit?: number;
	} = {},
	home = logHome(),
): BlackboardRow[] => {
	const where: string[] = [];
	const params: any[] = [];
	if (q.topic) {
		where.push("topic = ?");
		params.push(q.topic);
	}
	if (q.key) {
		where.push("key = ?");
		params.push(q.key);
	}
	if (q.toThread !== undefined) {
		where.push("to_thread = ?");
		params.push(q.toThread);
	}
	if (q.fromThread !== undefined) {
		where.push("from_thread = ?");
		params.push(q.fromThread);
	}
	if (q.status) {
		const list = Array.isArray(q.status) ? q.status : [q.status];
		where.push(`status IN (${list.map(() => "?").join(",")})`);
		params.push(...list);
	}
	if (q.since !== undefined) {
		where.push("created_at >= ?");
		params.push(q.since);
	}
	const limit = Math.max(1, Math.min(500, q.limit ?? 50));
	const sql = `SELECT * FROM blackboard${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
	return db(home)
		.prepare(sql)
		.all(...params, limit)
		.map(toRow);
};

export const markSubmitted = (ids: number[], home = logHome()): number => {
	if (!ids.length) return 0;
	const sql = `UPDATE blackboard SET status = 'submitted' WHERE id IN (${ids.map(() => "?").join(",")}) AND status NOT IN ('submitted', 'read')`;
	const info: any = db(home)
		.prepare(sql)
		.run(...ids);
	return Number(info?.changes ?? 0);
};

export const markRead = (ids: number[], home = logHome(), now = Date.now()): number => {
	if (!ids.length) return 0;
	const sql = `UPDATE blackboard SET status = 'read', read_at = ? WHERE id IN (${ids.map(() => "?").join(",")}) AND status != 'read'`;
	const info: any = db(home)
		.prepare(sql)
		.run(now, ...ids);
	return Number(info?.changes ?? 0);
};

export const updateGate = (ids: number[], status: "plugged" | "woken", gate: GateResult, home = logHome()): number => {
	if (!ids.length) return 0;
	const sql = `UPDATE blackboard SET status = ?, gate_tier = ?, gate_p = ?, gate_cost = ? WHERE id IN (${ids.map(() => "?").join(",")})`;
	const info: any = db(home)
		.prepare(sql)
		.run(status, gate.tier, gate.p, gate.cost, ...ids);
	return Number(info?.changes ?? 0);
};

export type BlackboardSummary = {
	total: number;
	open: number;
	plugged: number;
	pluggedLocal: number;
	pluggedCloud: number;
	woken: number;
	submitted: number;
	read: number;
	plugRatePct: number;
	gateCostUsd: number;
};

// Mail only: job receipts (workers/job-notify.ts) never went through the gate.
export const summary = (home = logHome()): BlackboardSummary => {
	const r: any = db(home)
		.prepare(
			`SELECT
				count(*) AS total,
				sum(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_n,
				sum(CASE WHEN status = 'plugged' OR (status IN ('submitted', 'read') AND gate_tier IN ('typed_fyi','local_d1','cloud_sys1') AND gate_p < 0.5) THEN 1 ELSE 0 END) AS plugged_n,
				sum(CASE WHEN gate_tier IN ('typed_fyi','local_d1') AND (status = 'plugged' OR (status IN ('submitted', 'read') AND gate_p < 0.5)) THEN 1 ELSE 0 END) AS plugged_local,
				sum(CASE WHEN gate_tier = 'cloud_sys1' AND (status = 'plugged' OR (status IN ('submitted', 'read') AND gate_p < 0.5)) THEN 1 ELSE 0 END) AS plugged_cloud,
				sum(CASE WHEN status = 'woken' THEN 1 ELSE 0 END) AS woken_n,
				sum(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END) AS submitted_n,
				sum(CASE WHEN status = 'read' THEN 1 ELSE 0 END) AS read_n,
				coalesce(sum(gate_cost), 0) AS gate_cost
			FROM blackboard WHERE topic != 'job'`,
		)
		.get();
	const total = Number(r?.total ?? 0);
	const plugged = Number(r?.plugged_n ?? 0);
	const woken = Number(r?.woken_n ?? 0);
	const decided = plugged + woken;
	return {
		total,
		open: Number(r?.open_n ?? 0),
		plugged,
		pluggedLocal: Number(r?.plugged_local ?? 0),
		pluggedCloud: Number(r?.plugged_cloud ?? 0),
		woken,
		submitted: Number(r?.submitted_n ?? 0),
		read: Number(r?.read_n ?? 0),
		plugRatePct: decided > 0 ? Math.round((1000 * plugged) / decided) / 10 : 0,
		gateCostUsd: Number(Number(r?.gate_cost ?? 0).toFixed(6)),
	};
};

// Optional local MPS LiquidAI/d1-2B HTTP sidecar client (when LOG_D1_URL is set, $0/call, 0 out tokens).
export const makeLocalD1Classifier = (url = process.env.LOG_D1_URL) => {
	if (!url) return undefined;
	return async (entry: Pick<BlackboardEntry, "kind" | "text" | "topic">): Promise<ClassifierScore | null> => {
		const t0 = Date.now();
		const ac = new AbortController();
		const timer = setTimeout(() => ac.abort(), 800);
		try {
			const res = await fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ kind: entry.kind, topic: entry.topic, text: entry.text.slice(0, 1200) }),
				signal: ac.signal,
			});
			if (!res.ok) return null;
			const j: any = await res.json();
			const p = Number(j?.p ?? j?.noul);
			return Number.isFinite(p) ? { p, cost: 0, ms: Date.now() - t0 } : null;
		} catch {
			return null;
		} finally {
			clearTimeout(timer);
		}
	};
};

// Layer 3 Bradley operad plug gate (●):
//   Tier 3a (local $0 d1-2B) plugs p <= lo1 and wakes p >= hi1;
//   Tier 3b (cloud gemini-decision-2) resolves only the uncertain band (lo1, hi1).
// Fail-open: if classifiers error or are unavailable, returns wake so no real ask is dropped.
export const bradleyGate = async (
	entry: Pick<BlackboardEntry, "kind" | "text" | "topic">,
	opts: {
		localClassify?: (e: Pick<BlackboardEntry, "kind" | "text" | "topic">) => Promise<ClassifierScore | null>;
		cloudClassify?: (e: Pick<BlackboardEntry, "kind" | "text" | "topic">) => Promise<ClassifierScore | null>;
		policy?: Partial<GatePolicy>;
	} = {},
): Promise<GateResult> => {
	const pol: GatePolicy = { ...DEFAULT_POLICY, ...opts.policy };
	if (pol.directAsk && entry.kind === "ask") {
		return { action: "wake", tier: "typed_ask", p: 1, cost: 0, ms: 0 };
	}
	let totCost = 0;
	let totMs = 0;
	if (opts.localClassify) {
		try {
			const r1 = await opts.localClassify(entry);
			if (r1 && Number.isFinite(r1.p)) {
				totCost += r1.cost ?? 0;
				totMs += r1.ms ?? 0;
				if (r1.p <= pol.lo1) return { action: "plug", tier: "local_d1", p: r1.p, cost: totCost, ms: totMs };
				if (r1.p >= pol.hi1) return { action: "wake", tier: "local_d1", p: r1.p, cost: totCost, ms: totMs };
			}
		} catch {}
	}
	if (opts.cloudClassify) {
		try {
			const r2 = await opts.cloudClassify(entry);
			if (r2 && Number.isFinite(r2.p)) {
				totCost += r2.cost ?? 0;
				totMs += r2.ms ?? 0;
				return {
					action: r2.p >= pol.th2 ? "wake" : "plug",
					tier: "cloud_sys1",
					p: r2.p,
					cost: totCost,
					ms: totMs,
				};
			}
		} catch {}
	}
	return { action: "wake", tier: "fail_open", p: 1, cost: totCost, ms: totMs };
};

// Layer 1 + Layer 3 end-to-end message router:
// Always records the typed entry on the SQLite blackboard, then plugs or wakes based on bradleyGate.
export const routeMessage = async (
	entry: BlackboardEntry,
	opts: {
		home?: string;
		localClassify?: (e: Pick<BlackboardEntry, "kind" | "text" | "topic">) => Promise<ClassifierScore | null>;
		cloudClassify?: (e: Pick<BlackboardEntry, "kind" | "text" | "topic">) => Promise<ClassifierScore | null>;
		wake?: (row: BlackboardRow) => Promise<void> | void;
		policy?: Partial<GatePolicy>;
		now?: number;
	} = {},
): Promise<{ row: BlackboardRow; gate: GateResult }> => {
	const gate = await bradleyGate(entry, opts);
	const row = publish(entry, {
		home: opts.home,
		status: gate.action === "plug" ? "plugged" : "woken",
		gate,
		now: opts.now,
	});
	if (gate.action === "wake" && opts.wake) await opts.wake(row);
	return { row, gate };
};
