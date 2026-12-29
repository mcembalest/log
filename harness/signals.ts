// Durable signal & approval parking (Pi Durable 1.11 defineSignal + ToolPark).
// A codemode script or tool can call `await_signal({ kind, id, timeoutMs })` to durably park its task (releasing
// the QuickJS sandbox and surviving server restarts) until a todo gate decision, a worker job settlement, or a
// custom signal arrives via `deliverGate` / `deliverJob` / `deliverCustom` or POST /api/signal.
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	defineExtension,
	defineSignal,
	defineTool,
	type Extension,
	type SignalResult,
	type SignalToken,
} from "@earendil-works/pi-durable";
import { del, entries, get, set } from "../server/state.ts";

export type SignalKind = "gate" | "job" | "custom";

export type GateDecisionPayload = {
	todoId: string;
	choice: string;
	text?: string;
	at: number;
	by?: string;
};

export type JobSettledPayload = {
	jobId: string;
	cel?: string;
	outcome: string;
	result?: string;
	at: number;
};

export type CustomSignalPayload = {
	topic: string;
	payload: unknown;
	at: number;
	from?: string;
};

export type SignalWaiter = {
	taskId: string;
	conversationId: number;
	kind: SignalKind;
	id: string;
	key: string;
	createdAt: number;
	until?: number;
};

/** What became of one parked waiter, and the thread it was parked in. */
export type SignalDelivery = { taskId: string; conversationId: number; result: SignalResult };

export const GateDecision = defineSignal({
	name: "log.gate.decision",
	version: 1,
	schema: {
		type: "object",
		properties: {
			todoId: { type: "string" },
			choice: { type: "string" },
			text: { type: "string" },
			at: { type: "number" },
			by: { type: "string" },
		},
		required: ["todoId", "choice", "at"],
		additionalProperties: false,
	},
}) as SignalToken<GateDecisionPayload>;

export const JobSettled = defineSignal({
	name: "log.job.settled",
	version: 1,
	schema: {
		type: "object",
		properties: {
			jobId: { type: "string" },
			cel: { type: "string" },
			outcome: { type: "string" },
			result: { type: "string" },
			at: { type: "number" },
		},
		required: ["jobId", "outcome", "at"],
		additionalProperties: false,
	},
}) as SignalToken<JobSettledPayload>;

export const CustomSignal = defineSignal({
	name: "log.custom.signal",
	version: 1,
	schema: {
		type: "object",
		properties: {
			topic: { type: "string" },
			payload: {},
			at: { type: "number" },
			from: { type: "string" },
		},
		required: ["topic", "at"],
		additionalProperties: false,
	},
}) as SignalToken<CustomSignalPayload>;

const STORE = "signal_waiters";
const JOB_DELIVERIES = "signal_job_deliveries";
const deliveryPrefix = (id: string, at: number) => `${id}:${at}:`;
const deliveryKey = (id: string, at: number, taskId: string) => `${deliveryPrefix(id, at)}${taskId}`;
type JobDelivery = { taskId: string; conversationId: number; result: "pending" | "delivered" | "duplicate" };
const DEFAULT_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const MAX_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;

const tokenFor = (kind: SignalKind): SignalToken<any> =>
	kind === "gate" ? GateDecision : kind === "job" ? JobSettled : CustomSignal;

const rowKey = (kind: SignalKind, id: string, taskId: string): string => `${kind}:${id}:${taskId}`;

export type SignalHarness = {
	signal<T>(taskId: any, token: SignalToken<T>, key: string, value: T, context: any): Promise<SignalResult>;
};

export type SignalBrokerOptions = {
	home?: string;
	harness: () => SignalHarness;
	ctx: any;
};

type AwaitArgs = {
	kind: SignalKind;
	id: string;
	timeoutMs?: number;
};

type ParkCheckpoint = {
	kind: SignalKind;
	id: string;
	key: string;
};

export const createSignalBroker = ({ home, harness, ctx }: SignalBrokerOptions) => {
	const listWaiters = (filter?: { kind?: SignalKind; id?: string }): SignalWaiter[] => {
		const all: SignalWaiter[] = (entries(STORE, home) as [string, SignalWaiter][]).map(([, v]) => v);
		if (!filter) return all;
		return all.filter((w) => (!filter.kind || w.kind === filter.kind) && (!filter.id || w.id === filter.id));
	};

	const saveWaiter = (w: SignalWaiter) => set(STORE, rowKey(w.kind, w.id, w.taskId), w, home, w.createdAt);
	const dropWaiter = (kind: SignalKind, id: string, taskId: string) => del(STORE, rowKey(kind, id, taskId), home);

	// For an actual worker settlement the durable record is keyed by job + end, not poll time.
	// Save intent before dispatch; the resumed script records receipt before removing its waiter.
	const deliveriesFor = (id: string, at: number): SignalDelivery[] => entries(JOB_DELIVERIES, home)
		.filter(([k, v]) => k.startsWith(deliveryPrefix(id, at)) && (v.result === "delivered" || v.result === "duplicate"))
		.map(([, v]) => v);
	const clearJobDeliveries = (id: string, at: number) => {
		for (const [k] of entries(JOB_DELIVERIES, home)) if (k.startsWith(deliveryPrefix(id, at))) del(JOB_DELIVERIES, k, home);
	};
	const deliver = async <T>(kind: SignalKind, id: string, value: T, trackedAt?: number): Promise<{ delivered: number; results: SignalDelivery[] }> => {
		const token = tokenFor(kind);
		const matching = listWaiters({ kind, id });
		const results: SignalDelivery[] = trackedAt === undefined ? [] : deliveriesFor(id, trackedAt);
		let delivered = 0;
		for (const w of matching) {
			if (results.some((r) => r.taskId === w.taskId)) {
				dropWaiter(w.kind, w.id, w.taskId);
				continue;
			}
			const delivery = trackedAt === undefined ? undefined : deliveryKey(id, trackedAt, w.taskId);
			if (delivery) set(JOB_DELIVERIES, delivery, { taskId: w.taskId, conversationId: w.conversationId, result: "pending" }, home);
			const res = await harness().signal(w.taskId, token, w.key, value, ctx);
			const saved = delivery ? get(JOB_DELIVERIES, delivery, undefined, home) as JobDelivery | undefined : undefined;
			// A script can resume before signal() returns. Its delivery evidence wins over a closed task result.
			const effective = saved?.result === "delivered" || saved?.result === "duplicate" ? saved.result : res;
			const row: SignalDelivery = { taskId: w.taskId, conversationId: w.conversationId, result: effective };
			results.push(row);
			if (res === "delivered") delivered++;
			if (delivery && (effective === "delivered" || effective === "duplicate")) set(JOB_DELIVERIES, delivery, row, home);
			else if (delivery && (res === "closed" || res === "not_found")) del(JOB_DELIVERIES, delivery, home);
			if (res === "delivered" || res === "closed" || res === "not_found" || res === "duplicate") {
				dropWaiter(w.kind, w.id, w.taskId);
			}
		}
		return { delivered, results };
	};

	const deliverGate = (todoId: string, payload: Omit<GateDecisionPayload, "todoId" | "at"> & { at?: number }) =>
		deliver<GateDecisionPayload>("gate", todoId, { todoId, at: payload.at ?? Date.now(), choice: payload.choice, ...(payload.text !== undefined ? { text: payload.text } : {}), ...(payload.by !== undefined ? { by: payload.by } : {}) });

	const deliverJob = (jobId: string, payload: Omit<JobSettledPayload, "jobId" | "at"> & { at?: number }, tracked = false) => {
		const at = payload.at ?? Date.now();
		return deliver<JobSettledPayload>("job", jobId, { jobId, at, outcome: payload.outcome, ...(payload.cel !== undefined ? { cel: payload.cel } : {}), ...(payload.result !== undefined ? { result: payload.result } : {}) }, tracked ? at : undefined);
	};

	const deliverCustom = (topic: string, payload: unknown, from?: string, at = Date.now()) =>
		deliver<CustomSignalPayload>("custom", topic, { topic, payload, at, ...(from !== undefined ? { from } : {}) });

	const awaitSignalTool = defineTool({
		name: "await_signal",
		description: "Durably park until a todo gate decision ('gate'), worker job settlement ('job'), or custom signal ('custom') arrives, or timeoutMs elapses. Survives server restarts.",
		callers: ["tools"],
		replay: "safe",
		subject: (args: AwaitArgs, outcome?: { structuredOutput?: unknown }) => {
			const status = (outcome?.structuredOutput as { status?: string } | undefined)?.status;
			return { kind: args.kind, id: args.id, ...(status ? { status } : {}) };
		},
		parameters: {
			type: "object",
			properties: {
				kind: { type: "string", enum: ["gate", "job", "custom"] },
				id: { type: "string", description: "todo id (gate), job id (job), or topic name (custom)" },
				timeoutMs: { type: "number", description: "max wait in ms (default 24h, max 7d)" },
			},
			required: ["kind", "id"],
			additionalProperties: false,
		},
		structuredOutputSchema: {
			type: "object",
			properties: {
				status: { type: "string", enum: ["delivered", "expired"] },
				kind: { type: "string" },
				id: { type: "string" },
				signal: {},
			},
			required: ["status", "kind", "id"],
			additionalProperties: false,
		},
		async execute(args: AwaitArgs, api: any, callCtx: any) {
			const token = tokenFor(args.kind);
			const ck = api.checkpoint as ParkCheckpoint | undefined;
			const key = ck?.key ?? `${args.kind}:${args.id}`;

			const existing = await api.readSignal(token, key, callCtx);
			if (existing) {
				if (args.kind === "job" && existing.kind === "value") {
					const value = existing.value as JobSettledPayload;
					const key = deliveryKey(args.id, value.at, String(api.taskId));
					const pending = get(JOB_DELIVERIES, key, undefined, home) as JobDelivery | undefined;
					if (pending?.result === "pending") set(JOB_DELIVERIES, key, { ...pending, result: "delivered" }, home);
				}
				dropWaiter(args.kind, args.id, String(api.taskId));
				if (existing.kind === "value") {
					const out = { status: "delivered" as const, kind: args.kind, id: args.id, signal: existing.value };
					return { output: [{ type: "text" as const, text: `signal ${args.kind}:${args.id} delivered` }], structuredOutput: out };
				}
				const out = { status: "expired" as const, kind: args.kind, id: args.id };
				return { output: [{ type: "text" as const, text: `signal ${args.kind}:${args.id} expired` }], structuredOutput: out };
			}

			if (api.wake) {
				dropWaiter(args.kind, args.id, String(api.taskId));
				const out = { status: "expired" as const, kind: args.kind, id: args.id };
				return { output: [{ type: "text" as const, text: `signal ${args.kind}:${args.id} expired` }], structuredOutput: out };
			}

			const clamped = Math.min(Math.max(100, Number(args.timeoutMs ?? DEFAULT_TIMEOUT_MS)), MAX_TIMEOUT_MS);
			const now = api.now();
			const until = now + clamped;
			saveWaiter({
				taskId: String(api.taskId),
				conversationId: Number(api.conversationId),
				kind: args.kind,
				id: args.id,
				key,
				createdAt: now,
				until,
			});

			return {
				kind: "sleep" as const,
				checkpoint: { kind: args.kind, id: args.id, key },
				signals: [token.key(key)],
				until,
			};
		},
	});

	const extension = (): Extension => defineExtension({ name: "signals", tools: [awaitSignalTool] });

	const handle = async (
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
		helpers: { json: (req: IncomingMessage, res: ServerResponse, value: unknown) => void; body: (req: IncomingMessage) => Promise<string> },
	): Promise<boolean> => {
		if (req.method === "GET" && url.pathname === "/api/signals") {
			helpers.json(req, res, { waiters: listWaiters() });
			return true;
		}
		if (req.method === "POST" && url.pathname === "/api/signal") {
			let b: any;
			try {
				b = JSON.parse((await helpers.body(req)) || "{}");
			} catch {
				res.writeHead(400, { "content-type": "application/json" }).end('{"error":"invalid JSON"}');
				return true;
			}
			const kind = b.kind as SignalKind;
			const id = String(b.id ?? "").trim();
			if (!id || (kind !== "gate" && kind !== "job" && kind !== "custom")) {
				res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: "expected { kind: 'gate'|'job'|'custom', id, payload }" }));
				return true;
			}
			const r =
				kind === "gate"
					? await deliverGate(id, { choice: String(b.choice ?? b.payload?.choice ?? ""), text: b.text ?? b.payload?.text, by: b.by ?? b.payload?.by })
					: kind === "job"
						? await deliverJob(id, { outcome: String(b.outcome ?? b.payload?.outcome ?? "done"), cel: b.cel ?? b.payload?.cel, result: b.result ?? b.payload?.result })
						: await deliverCustom(id, b.payload, b.from);
			helpers.json(req, res, r);
			return true;
		}
		return false;
	};

	return { extension, listWaiters, deliverGate, deliverJob, clearJobDeliveries, deliverCustom, handle };
};
