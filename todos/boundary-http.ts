// Thin HTTP route wiring for the #todos fractal Kanban inner boundary (Slice 1 + Slice 2).
// Composes existing canonical TodosDoc + liveLines + observe + sheaf with zero duplicate stores.
import type { IncomingMessage, ServerResponse } from "node:http";
import { SheafRoomNotFoundError } from "../explorer/sheaf-scope.ts";
import { conf } from "../server/config.ts";
import { taskTitle } from "../workers/sheet.ts";
import {
	applyBoundaryAction,
	projectGlobalBoundary,
	projectRoomBoundary,
	type ApplyBoundaryActionResult,
	type BoundaryAction,
	type BoundaryArtifactInput,
	type BoundaryDispatch,
	type BoundaryObserveInput,
	type BoundaryRoomInput,
	type BoundarySheafInput,
	type GlobalBoundarySnapshot,
	type RoomBoundarySnapshot,
} from "./boundary.ts";
import {
	liveLines,
	type JobRecord,
	type StuckRecord,
	type TodoItem,
	type TodoOwner,
	type TodosDoc,
} from "./todos.ts";

export type BoundaryRoomSource = {
	id: number;
	title: string;
	home?: number | null;
	room?: number | null;
};

export type BoundaryArtifactSource = {
	id: number;
	title: string;
	home?: number | null;
	room?: number | null;
	type?: string;
	path?: string;
	updatedAt?: number;
	createdAt?: number;
	at?: number;
};

export type BoundaryCommitResult = ApplyBoundaryActionResult & {
	rev?: number;
	item?: TodoItem;
};

export type BoundaryHttpOptions = {
	root: number;
	todos: () => readonly TodoItem[];
	dismissedReviews?: () => Readonly<Record<string, number>> | undefined;
	jobs: () => readonly JobRecord[];
	rooms: () => readonly BoundaryRoomSource[];
	artifacts: () => readonly BoundaryArtifactSource[];
	goalsMarkdown?: () => string | undefined;
	systemRoomIds?: () => readonly number[] | undefined;
	systemOwnerIds?: () => readonly number[] | undefined;
	stuck?: (block?: string) => StuckRecord | undefined;
	observe: (now: number) => BoundaryObserveInput | undefined;
	sheaf: (opts: { days: number; room?: number; now: number }) => BoundarySheafInput | undefined;
	commitAction: (action: BoundaryAction, now: number) => Promise<BoundaryCommitResult>;
	dispatch?: (
		dispatch: BoundaryDispatch,
		meta: { req: IncomingMessage; item?: TodoItem },
	) => Promise<boolean>;
	now?: () => number;
	home?: string;
	motionDecayMs?: () => number;
	reviewWindowMs?: () => number;
	stallMs?: () => number;
	cacheTtlMs?: number;
	staleMaxMs?: number;
};

type CacheEntry<T> = { at: number; value: T; refreshing?: Promise<void> };

const DEFAULT_DAYS = 7;
const MIN_DAYS = 1;
const MAX_DAYS = 90;
const DEFAULT_TTL_MS = 8_000;
const DEFAULT_STALE_MAX_MS = 60_000;
const CACHE_LIMIT = 48;

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const nonEmpty = (v: unknown): string | undefined => {
	if (typeof v !== "string") return undefined;
	const s = v.trim();
	return s.length > 0 ? s : undefined;
};

const parseOwner = (v: unknown): TodoOwner | undefined | "invalid" => {
	if (v === undefined || v === null || v === "") return undefined;
	if (v === "main") return "main";
	if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
	if (typeof v === "string" && /^\d+$/.test(v.trim())) {
		const n = Number(v.trim());
		if (Number.isInteger(n) && n > 0) return n;
	}
	return "invalid";
};

const parseDays = (url: URL): { ok: true; days: number } | { ok: false; error: string } => {
	const raw = url.searchParams.get("days");
	if (raw === null || raw === "") return { ok: true, days: DEFAULT_DAYS };
	const n = Number(raw);
	if (!Number.isFinite(n) || n < MIN_DAYS || n > MAX_DAYS) {
		return { ok: false, error: `days must be between ${MIN_DAYS} and ${MAX_DAYS}` };
	}
	return { ok: true, days: Math.round(n) };
};

export function parseBoundaryAction(
	raw: unknown,
): { ok: true; value: BoundaryAction } | { ok: false; error: string } {
	if (!isRecord(raw)) return { ok: false, error: "action payload must be a JSON object" };
	const action = raw.action;
	if (typeof action !== "string") return { ok: false, error: "action is required" };

	switch (action) {
		case "quick_add": {
			const text = nonEmpty(raw.text);
			if (!text) return { ok: false, error: "text is required" };
			if (raw.kind !== undefined && raw.kind !== "personal" && raw.kind !== "room") {
				return { ok: false, error: "kind must be personal or room" };
			}
			if (raw.scope !== undefined && raw.scope !== "goal" && raw.scope !== "system") {
				return { ok: false, error: "scope must be goal or system" };
			}
			const owner = parseOwner(raw.owner);
			if (owner === "invalid") return { ok: false, error: "owner must be 'main' or a positive integer" };
			let roomId: number | undefined;
			if (raw.roomId !== undefined && raw.roomId !== null) {
				if (typeof raw.roomId !== "number" || !Number.isInteger(raw.roomId) || raw.roomId <= 0) {
					return { ok: false, error: "roomId must be a positive integer" };
				}
				roomId = raw.roomId;
			}
			if (raw.due !== undefined && raw.due !== null && typeof raw.due !== "string") {
				return { ok: false, error: "due must be a YYYY-MM-DD string" };
			}
			if (raw.priority !== undefined && typeof raw.priority !== "boolean") {
				return { ok: false, error: "priority must be a boolean" };
			}
			if (raw.id !== undefined && typeof raw.id !== "string") {
				return { ok: false, error: "id must be a string" };
			}
			return {
				ok: true,
				value: {
					action: "quick_add",
					text,
					...(raw.kind !== undefined ? { kind: raw.kind } : {}),
					...(raw.scope !== undefined ? { scope: raw.scope } : {}),
					...(owner !== undefined ? { owner } : {}),
					...(roomId !== undefined ? { roomId } : {}),
					...(typeof raw.due === "string" && raw.due.trim() ? { due: raw.due.trim() } : {}),
					...(raw.priority !== undefined ? { priority: raw.priority } : {}),
					...(typeof raw.id === "string" && raw.id.trim() ? { id: raw.id.trim() } : {}),
				},
			};
		}
		case "gate_answer": {
			const id = nonEmpty(raw.id);
			const choice = nonEmpty(raw.choice);
			if (!id || !choice) return { ok: false, error: "id and choice are required" };
			return { ok: true, value: { action: "gate_answer", id, choice } };
		}
		case "done": {
			const id = nonEmpty(raw.id);
			if (!id) return { ok: false, error: "id is required" };
			if (raw.outcome !== undefined && typeof raw.outcome !== "string") {
				return { ok: false, error: "outcome must be a string" };
			}
			return { ok: true, value: { action: "done", id, ...(raw.outcome ? { outcome: raw.outcome } : {}) } };
		}
		case "wont_do": {
			const id = nonEmpty(raw.id);
			if (!id) return { ok: false, error: "id is required" };
			if (raw.reason !== undefined && typeof raw.reason !== "string") {
				return { ok: false, error: "reason must be a string" };
			}
			return { ok: true, value: { action: "wont_do", id, ...(raw.reason ? { reason: raw.reason } : {}) } };
		}
		case "reopen":
		case "pin":
		case "quiet":
		case "unpin":
		case "start": {
			const id = nonEmpty(raw.id);
			if (!id) return { ok: false, error: "id is required" };
			return { ok: true, value: { action, id } };
		}
		case "dismiss_review": {
			const id = nonEmpty(raw.id);
			const cardId = nonEmpty(raw.cardId);
			if (!id && !cardId) return { ok: false, error: "id or cardId is required" };
			return {
				ok: true,
				value: { action: "dismiss_review", ...(id ? { id } : {}), ...(cardId ? { cardId } : {}) },
			};
		}
		case "advance": {
			const id = nonEmpty(raw.id);
			const goalId = nonEmpty(raw.goalId);
			const prompt = nonEmpty(raw.prompt);
			const title = nonEmpty(raw.title);
			const target = parseOwner(raw.target);
			if (target === "invalid") return { ok: false, error: "target must be 'main' or a positive integer" };
			let roomId: number | undefined;
			if (raw.roomId !== undefined && raw.roomId !== null) {
				if (typeof raw.roomId !== "number" || !Number.isInteger(raw.roomId) || raw.roomId <= 0) {
					return { ok: false, error: "roomId must be a positive integer" };
				}
				roomId = raw.roomId;
			}
			if (!id && target === undefined && roomId === undefined) {
				return { ok: false, error: "id, target, or roomId is required for advance" };
			}
			if (!id && !prompt && !title) {
				return { ok: false, error: "prompt or title is required for advance" };
			}
			return {
				ok: true,
				value: {
					action: "advance",
					...(id ? { id } : {}),
					...(goalId ? { goalId } : {}),
					...(roomId !== undefined ? { roomId } : {}),
					...(target !== undefined ? { target } : {}),
					...(prompt ? { prompt } : {}),
					...(title ? { title } : {}),
				},
			};
		}
		default:
			return { ok: false, error: `unknown action: ${action}` };
	}
}

export function applyBoundaryCommitOnDoc(
	doc: TodosDoc,
	action: BoundaryAction,
	now: number,
	rootId: number,
): BoundaryCommitResult {
	const plainDoc: TodosDoc = {
		items: JSON.parse(JSON.stringify(doc.items ?? [])) as TodoItem[],
		...(doc.rev !== undefined ? { rev: doc.rev } : {}),
		...(doc.revs ? { revs: { ...doc.revs } } : {}),
		...(doc.dismissedReviews ? { dismissedReviews: { ...doc.dismissedReviews } } : {}),
	};
	const res = applyBoundaryAction(plainDoc, action, now, { rootId });
	if (!res.ok) return res;
	if (res.changed) {
		doc.items = res.doc.items;
		if (res.doc.rev !== undefined) doc.rev = res.doc.rev;
		if (res.doc.revs) doc.revs = res.doc.revs;
		if (res.doc.dismissedReviews) doc.dismissedReviews = res.doc.dismissedReviews;
		else delete doc.dismissedReviews;
	}
	const item = res.todoId ? res.doc.items.find((t) => t.id === res.todoId) : undefined;
	return {
		...res,
		rev: res.doc.rev ?? doc.rev ?? 0,
		...(item ? { item: JSON.parse(JSON.stringify(item)) as TodoItem } : {}),
	};
}

const sendJson = (res: ServerResponse, status: number, payload: unknown): true => {
	res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(payload));
	return true;
};

export function boundaryView(opts: BoundaryHttpOptions) {
	const nowFn = opts.now ?? Date.now;
	const ttlMs = opts.cacheTtlMs ?? DEFAULT_TTL_MS;
	const staleMaxMs = opts.staleMaxMs ?? DEFAULT_STALE_MAX_MS;

	const cache = new Map<string, CacheEntry<unknown>>();
	const inflight = new Map<string, Promise<unknown>>();
	let generation = 0;

	const invalidate = () => {
		generation++;
		cache.clear();
		inflight.clear();
	};

	const swr = async <T>(
		key: string,
		fresh: boolean,
		compute: () => Promise<T> | T,
	): Promise<{ value: T; state: "hit" | "stale" | "miss"; ms: number }> => {
		const t0 = performance.now();
		const now = nowFn();
		const gen = generation;
		const hit = !fresh ? cache.get(key) : undefined;
		const age = hit ? now - hit.at : Infinity;
		if (hit && age < ttlMs) return { value: hit.value as T, state: "hit", ms: performance.now() - t0 };
		if (hit && age < staleMaxMs) {
			if (!hit.refreshing) {
				hit.refreshing = Promise.resolve()
					.then(compute)
					.then((value) => {
						if (generation === gen) cache.set(key, { at: nowFn(), value });
					})
					.catch(() => {})
					.finally(() => {
						if (hit) hit.refreshing = undefined;
					});
			}
			return { value: hit.value as T, state: "stale", ms: performance.now() - t0 };
		}
		const existing = !fresh ? inflight.get(key) : undefined;
		if (existing) return { value: (await existing) as T, state: "hit", ms: performance.now() - t0 };
		const run = Promise.resolve().then(compute);
		if (!fresh) inflight.set(key, run);
		let value: T;
		try {
			value = await run;
		} finally {
			if (inflight.get(key) === run) inflight.delete(key);
		}
		if (generation === gen) {
			cache.set(key, { at: nowFn(), value });
			if (cache.size > CACHE_LIMIT) {
				const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
				if (oldest) cache.delete(oldest[0]);
			}
		}
		return { value, state: "miss", ms: performance.now() - t0 };
	};

	const mapRooms = (): BoundaryRoomInput[] =>
		opts.rooms().map((r) => ({ id: r.id, title: r.title, room: r.room ?? r.home ?? null }));

	const mapArtifacts = (): BoundaryArtifactInput[] =>
		opts.artifacts().map((a) => ({
			id: a.id,
			title: a.title,
			room: a.room ?? a.home ?? null,
			...(a.type !== undefined ? { type: a.type } : {}),
			...(a.path !== undefined ? { path: a.path } : {}),
			...(a.updatedAt !== undefined ? { updatedAt: a.updatedAt } : {}),
			...(a.createdAt !== undefined
				? { createdAt: a.createdAt }
				: a.at !== undefined
					? { createdAt: a.at }
					: {}),
		}));

	const motionDecayMs = () => opts.motionDecayMs?.() ?? conf("limits.todoMotionDecayHours", opts.home) * 3_600_000;
	const reviewWindowMs = () => opts.reviewWindowMs?.() ?? conf("limits.todoReviewWindowHours", opts.home) * 3_600_000;
	const stallMs = () => opts.stallMs?.() ?? conf("limits.todoStallHours", opts.home) * 3_600_000;

	const computeGlobal = (days: number): GlobalBoundarySnapshot => {
		const now = nowFn();
		const todos = opts.todos();
		const jobs = opts.jobs();
		const live = liveLines(todos as TodoItem[], jobs as JobRecord[], now, taskTitle, { stuck: opts.stuck });
		const obs = opts.observe(now);
		const sh = opts.sheaf({ days, now });
		const goalsMarkdown = opts.goalsMarkdown?.();
		const systemRoomIds = opts.systemRoomIds?.();
		const systemOwnerIds = opts.systemOwnerIds?.();
		return projectGlobalBoundary({
			todos,
			live,
			observe: obs,
			sheaf: sh,
			rooms: mapRooms(),
			artifacts: mapArtifacts(),
			dismissedReviews: opts.dismissedReviews?.(),
			...(goalsMarkdown !== undefined ? { goalsMarkdown } : {}),
			...(systemRoomIds ? { systemRoomIds } : {}),
			...(systemOwnerIds ? { systemOwnerIds } : {}),
			motionDecayMs: motionDecayMs(),
			reviewWindowMs: reviewWindowMs(),
			stallMs: stallMs(),
			rootId: opts.root,
			now,
		});
	};

	const computeRoom = (roomId: number, days: number): RoomBoundarySnapshot | undefined => {
		const now = nowFn();
		const todos = opts.todos();
		const jobs = opts.jobs();
		const live = liveLines(todos as TodoItem[], jobs as JobRecord[], now, taskTitle, { stuck: opts.stuck });
		const obs = opts.observe(now);
		const sh = opts.sheaf({ days, room: roomId, now });
		const goalsMarkdown = opts.goalsMarkdown?.();
		const systemRoomIds = opts.systemRoomIds?.();
		const systemOwnerIds = opts.systemOwnerIds?.();
		return projectRoomBoundary({
			roomId,
			todos,
			live,
			observe: obs,
			sheaf: sh,
			rooms: mapRooms(),
			artifacts: mapArtifacts(),
			dismissedReviews: opts.dismissedReviews?.(),
			...(goalsMarkdown !== undefined ? { goalsMarkdown } : {}),
			...(systemRoomIds ? { systemRoomIds } : {}),
			...(systemOwnerIds ? { systemOwnerIds } : {}),
			motionDecayMs: motionDecayMs(),
			reviewWindowMs: reviewWindowMs(),
			stallMs: stallMs(),
			jobs,
			rootId: opts.root,
			now,
		});
	};

	const handle = async (
		req: IncomingMessage,
		res: ServerResponse,
		url: URL,
		io: {
			json: (req: IncomingMessage, res: ServerResponse, body: unknown) => unknown;
			body: (req: IncomingMessage) => Promise<string>;
		},
	): Promise<boolean> => {
		const p = url.pathname;
		if (p === "/api/todos/boundary" && req.method === "GET") {
			const daysParsed = parseDays(url);
			if (!daysParsed.ok) return sendJson(res, 400, { error: daysParsed.error });
			const fresh = url.searchParams.get("fresh") === "1";
			const { value, state, ms } = await swr(`global:d${daysParsed.days}`, fresh, () =>
				computeGlobal(daysParsed.days),
			);
			res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
			io.json(req, res, value);
			return true;
		}

		const roomMatch = p.match(/^\/api\/todos\/boundary\/room\/([^/]+)$/);
		if (roomMatch && req.method === "GET") {
			const rawId = decodeURIComponent(roomMatch[1]);
			const roomId = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
			if (!Number.isInteger(roomId) || roomId <= 0) {
				return sendJson(res, 400, { error: "invalid_room_id" });
			}
			const daysParsed = parseDays(url);
			if (!daysParsed.ok) return sendJson(res, 400, { error: daysParsed.error });
			const fresh = url.searchParams.get("fresh") === "1";
			try {
				const { value, state, ms } = await swr(`room:${roomId}:d${daysParsed.days}`, fresh, () =>
					computeRoom(roomId, daysParsed.days),
				);
				if (!value) return sendJson(res, 404, { error: "unknown_room", roomId });
				res.setHeader?.("Server-Timing", `cache;desc="${state}";dur=${ms.toFixed(1)}`);
				io.json(req, res, value);
				return true;
			} catch (e: unknown) {
				if (e instanceof SheafRoomNotFoundError) {
					return sendJson(res, 404, { error: "unknown_room", roomId: e.roomId });
				}
				throw e;
			}
		}

		if (p === "/api/todos/boundary/action" && req.method === "POST") {
			let parsedBody: unknown;
			try {
				parsedBody = JSON.parse((await io.body(req)) || "{}");
			} catch {
				return sendJson(res, 400, { ok: false, error: "invalid JSON body" });
			}
			const parsed = parseBoundaryAction(parsedBody);
			if (!parsed.ok) return sendJson(res, 400, { ok: false, error: parsed.error });
			const now = nowFn();
			const result = await opts.commitAction(parsed.value, now);
			if (!result.ok) {
				const status = /required/i.test(result.error ?? "") ? 400 : 409;
				return sendJson(res, status, { ok: false, error: result.error ?? "action refused" });
			}
			invalidate();
			let dispatched = false;
			if (result.dispatch && opts.dispatch) {
				try {
					dispatched = await opts.dispatch(result.dispatch, { req, item: result.item });
				} catch (e: unknown) {
					console.log("log: boundary dispatch failed", e instanceof Error ? e.message : String(e));
				}
			}
			io.json(req, res, {
				ok: true,
				changed: result.changed,
				rev: result.rev ?? 0,
				...(result.todoId ? { todoId: result.todoId } : {}),
				...(result.goalId ? { goalId: result.goalId } : {}),
				...(result.roomId !== undefined ? { roomId: result.roomId } : {}),
				...(result.cardId ? { cardId: result.cardId } : {}),
				...(result.dispatch ? { dispatched, dispatchTarget: result.dispatch.target } : {}),
			});
			return true;
		}

		return false;
	};

	return { handle, invalidate };
}
