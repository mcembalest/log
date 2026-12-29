// Direct-manipulation state transitions for the #todos fractal Kanban inner boundary.
import { ownerOf, withPending, type TodoItem, type TodoOwner, type TodosDoc } from "./todos.ts";
import {
	DISMISSED_REVIEW_TTL_MS,
	DUE_RE,
	type ApplyBoundaryActionResult,
	type BoundaryAction,
} from "./boundary-types.ts";

// ---- Direct-Manipulation State Transitions (pure reducer over TodosDoc) ----

const slugify = (text: string, existing: ReadonlySet<string>): string => {
	const base =
		text
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 32) || "task";
	if (!existing.has(base)) return base;
	for (let n = 2; n < 1000; n++) {
		const cand = `${base.slice(0, 28)}-${n}`;
		if (!existing.has(cand)) return cand;
	}
	return `${base.slice(0, 24)}-${Date.now().toString(36)}`;
};

const closeSpans = (spans: TodoItem["spans"], now: number): TodoItem["spans"] => {
	if (!spans?.length) return undefined;
	return spans.map(([a, b]) => [a, b === null ? now : b]);
};

const openSpan = (spans: TodoItem["spans"], now: number): TodoItem["spans"] => {
	const next = (spans ?? []).map(([a, b]): [number, number | null] => [a, b]);
	if (next.at(-1)?.[1] !== null) next.push([now, null]);
	return next;
};

const bumpDoc = (doc: TodosDoc, items: TodoItem[], touchedId?: string, dismissedReviews?: Record<string, number>): TodosDoc => {
	const rev = (doc.rev ?? 0) + 1;
	const revs = { ...(doc.revs ?? {}) };
	if (touchedId) revs[touchedId] = rev;
	const next: TodosDoc = { items, rev, revs };
	const dr = dismissedReviews ?? doc.dismissedReviews;
	if (dr && Object.keys(dr).length) next.dismissedReviews = dr;
	return next;
};

export function applyBoundaryAction(
	doc: TodosDoc,
	action: BoundaryAction,
	now = Date.now(),
	opts: { rootId?: number } = {},
): ApplyBoundaryActionResult {
	const rootId = opts.rootId ?? 1;
	const items = (doc.items ?? []).map((t) => ({ ...t }));

	switch (action.action) {
		case "quick_add": {
			const text = String(action.text ?? "").trim();
			if (!text) return { ok: false, error: "text is required", doc, changed: false };
			const existing = new Set(items.map((t) => t.id));
			const wantedId = action.id?.trim();
			const id = wantedId && !existing.has(wantedId) ? wantedId : slugify(text, existing);
			const kind = action.kind === "room" ? "room" : "personal";
			const owner: TodoOwner =
				ownerOf(action.owner, rootId) ??
				(typeof action.roomId === "number" && Number.isInteger(action.roomId) && action.roomId > 0
					? action.roomId === rootId
						? "main"
						: action.roomId
					: "main");
			const due = action.due && DUE_RE.test(action.due.trim()) ? action.due.trim() : undefined;
			const scope =
				action.scope === "goal" || action.scope === "system"
					? action.scope
					: kind === "personal"
						? "goal"
						: undefined;
			const item: TodoItem = {
				id,
				text,
				status: kind === "room" ? "active" : "pending",
				who: kind === "room" ? "log" : "max",
				owner,
				...(scope ? { scope } : {}),
				...(due ? { due } : {}),
				...(action.priority ? { priority: true } : {}),
				...(kind === "room" ? { spans: [[now, null]] } : {}),
				created: now,
				touched: now,
			};
			items.push(item);
			return {
				ok: true,
				doc: bumpDoc(doc, items, id),
				changed: true,
				todoId: id,
				cardId: `todo:${id}`,
				...(kind === "room"
					? { dispatch: { target: owner, kind: "room_dispatch", todoId: id, text } }
					: {}),
			};
		}

		case "gate_answer": {
			const id = String(action.id ?? "").trim();
			const choice = String(action.choice ?? "").trim();
			if (!id || !choice) return { ok: false, error: "id and choice are required", doc, changed: false };
			const target = items.find((t) => t.id === id);
			if (!target) return { ok: false, error: `todo not found: ${id}`, doc, changed: false };
			const nextItems = withPending(items, id, choice, now, target.request ? ["Not now"] : []);
			return {
				ok: true,
				doc: bumpDoc(doc, nextItems, id),
				changed: true,
				todoId: id,
				cardId: `todo:${id}`,
				dispatch: { target: target.owner ?? "main", kind: "gate_answer", todoId: id, text: choice },
			};
		}

		case "done": {
			const idx = items.findIndex((t) => t.id === action.id);
			if (idx < 0) return { ok: false, error: `todo not found: ${action.id}`, doc, changed: false };
			const cur = items[idx];
			const next: TodoItem = {
				...cur,
				status: "done",
				disposition: "done",
				done: cur.status === "done" && cur.done ? cur.done : now,
				touched: now,
			};
			const closed = closeSpans(cur.spans, now);
			if (closed) next.spans = closed;
			if (action.outcome?.trim()) next.outcome = action.outcome.trim();
			delete next.gate;
			delete next.choices;
			delete next.parked;
			delete next.pending;
			delete next.unhandled;
			delete next.boundary;
			delete next.priority;
			delete next.someday;
			delete next.retry;
			delete next.error;
			items[idx] = next;
			return { ok: true, doc: bumpDoc(doc, items, cur.id), changed: true, todoId: cur.id, cardId: `todo:${cur.id}` };
		}

		case "wont_do": {
			const idx = items.findIndex((t) => t.id === action.id);
			if (idx < 0) return { ok: false, error: `todo not found: ${action.id}`, doc, changed: false };
			const cur = items[idx];
			const next: TodoItem = {
				...cur,
				status: "done",
				disposition: "wont_do",
				done: now,
				touched: now,
			};
			const closed = closeSpans(cur.spans, now);
			if (closed) next.spans = closed;
			if (action.reason?.trim()) next.outcome = action.reason.trim();
			delete next.gate;
			delete next.choices;
			delete next.parked;
			delete next.pending;
			delete next.unhandled;
			delete next.boundary;
			delete next.priority;
			delete next.someday;
			delete next.retry;
			delete next.error;
			items[idx] = next;
			return { ok: true, doc: bumpDoc(doc, items, cur.id), changed: true, todoId: cur.id, cardId: `todo:${cur.id}` };
		}

		case "reopen": {
			const idx = items.findIndex((t) => t.id === action.id);
			if (idx < 0) return { ok: false, error: `todo not found: ${action.id}`, doc, changed: false };
			const cur = items[idx];
			const next: TodoItem = { ...cur, status: "pending", touched: now };
			delete next.done;
			delete next.disposition;
			delete next.boundary;
			delete next.someday;
			items[idx] = next;
			return { ok: true, doc: bumpDoc(doc, items, cur.id), changed: true, todoId: cur.id, cardId: `todo:${cur.id}` };
		}

		case "pin": {
			const idx = items.findIndex((t) => t.id === action.id);
			if (idx < 0) return { ok: false, error: `todo not found: ${action.id}`, doc, changed: false };
			const cur = items[idx];
			if (cur.status === "done") return { ok: false, error: "cannot pin a done todo", doc, changed: false };
			const next: TodoItem = { ...cur, boundary: "pinned", touched: now };
			delete next.someday;
			items[idx] = next;
			return { ok: true, doc: bumpDoc(doc, items, cur.id), changed: true, todoId: cur.id, cardId: `todo:${cur.id}` };
		}

		case "quiet": {
			const idx = items.findIndex((t) => t.id === action.id);
			if (idx < 0) return { ok: false, error: `todo not found: ${action.id}`, doc, changed: false };
			const cur = items[idx];
			if (cur.status === "done") return { ok: false, error: "cannot quiet a done todo", doc, changed: false };
			const next: TodoItem = { ...cur, boundary: "interior", touched: now };
			delete next.priority;
			items[idx] = next;
			return { ok: true, doc: bumpDoc(doc, items, cur.id), changed: true, todoId: cur.id, cardId: `todo:${cur.id}` };
		}

		case "unpin": {
			const idx = items.findIndex((t) => t.id === action.id);
			if (idx < 0) return { ok: false, error: `todo not found: ${action.id}`, doc, changed: false };
			const cur = items[idx];
			if (!cur.boundary) return { ok: true, doc, changed: false, todoId: cur.id, cardId: `todo:${cur.id}` };
			const next: TodoItem = { ...cur, touched: now };
			delete next.boundary;
			items[idx] = next;
			return { ok: true, doc: bumpDoc(doc, items, cur.id), changed: true, todoId: cur.id, cardId: `todo:${cur.id}` };
		}

		case "dismiss_review": {
			const todoId = action.id?.trim() || (action.cardId?.startsWith("todo:") ? action.cardId.slice(5) : undefined);
			if (todoId) {
				const idx = items.findIndex((t) => t.id === todoId);
				if (idx >= 0) {
					// Stamp reviewDismissedAt WITHOUT bumping touched so open review-ready items stay dismissed until real new work arrives.
					items[idx] = { ...items[idx], reviewDismissedAt: now };
					return { ok: true, doc: bumpDoc(doc, items, todoId), changed: true, todoId, cardId: `todo:${todoId}` };
				}
			}
			const cardId = action.cardId?.trim();
			if (!cardId) return { ok: false, error: "id or cardId is required", doc, changed: false };
			const nextDismissed: Record<string, number> = {};
			for (const [k, ts] of Object.entries(doc.dismissedReviews ?? {})) {
				if (now - ts <= DISMISSED_REVIEW_TTL_MS) nextDismissed[k] = ts;
			}
			nextDismissed[cardId] = now;
			return {
				ok: true,
				doc: bumpDoc(doc, items, undefined, nextDismissed),
				changed: true,
				cardId,
			};
		}

		case "start": {
			const idx = items.findIndex((t) => t.id === action.id);
			if (idx < 0) return { ok: false, error: `todo not found: ${action.id}`, doc, changed: false };
			const cur = items[idx];
			const next: TodoItem = {
				...cur,
				status: "active",
				spans: openSpan(cur.spans, now),
				touched: now,
			};
			delete next.done;
			delete next.disposition;
			delete next.someday;
			if (next.boundary === "interior") delete next.boundary;
			items[idx] = next;
			return {
				ok: true,
				doc: bumpDoc(doc, items, cur.id),
				changed: true,
				todoId: cur.id,
				cardId: `todo:${cur.id}`,
				...(next.who !== "max"
					? { dispatch: { target: next.owner ?? "main", kind: "start", todoId: cur.id, text: `Start ${cur.id}: ${cur.text}` } }
					: {}),
			};
		}

		case "advance": {
			const prompt = action.prompt?.trim();
			const todoId = action.id?.trim();
			if (todoId) {
				const idx = items.findIndex((t) => t.id === todoId);
				if (idx < 0) return { ok: false, error: `todo not found: ${todoId}`, doc, changed: false };
				const cur = items[idx];
				const next: TodoItem = {
					...cur,
					status: "active",
					spans: openSpan(cur.spans, now),
					touched: now,
				};
				delete next.done;
				delete next.disposition;
				delete next.someday;
				if (next.boundary === "interior") delete next.boundary;
				items[idx] = next;
				const target: TodoOwner =
					ownerOf(action.target, rootId) ??
					(typeof action.roomId === "number" && Number.isInteger(action.roomId) && action.roomId > 0
						? action.roomId === rootId
							? "main"
							: action.roomId
						: undefined) ??
					next.owner ??
					"main";
				const text = prompt || next.next?.trim() || `Advance ${cur.id}: ${cur.text}`;
				return {
					ok: true,
					doc: bumpDoc(doc, items, cur.id),
					changed: true,
					todoId: cur.id,
					...(action.goalId ? { goalId: action.goalId } : {}),
					...(action.roomId ? { roomId: action.roomId } : {}),
					cardId: action.goalId || `todo:${cur.id}`,
					dispatch: {
						target,
						kind: "advance",
						todoId: cur.id,
						...(action.goalId ? { goalId: action.goalId } : {}),
						...(action.roomId ? { roomId: action.roomId } : {}),
						text,
					},
				};
			}

			const target: TodoOwner | undefined =
				ownerOf(action.target, rootId) ??
				(typeof action.roomId === "number" && Number.isInteger(action.roomId) && action.roomId > 0
					? action.roomId === rootId
						? "main"
						: action.roomId
					: undefined);
			if (target === undefined) {
				return { ok: false, error: "id, target, or roomId is required for advance", doc, changed: false };
			}
			const text = prompt || (action.title?.trim() ? `Advance goal "${action.title.trim()}"` : "");
			if (!text) return { ok: false, error: "prompt or title is required for advance", doc, changed: false };
			return {
				ok: true,
				doc,
				changed: false,
				...(action.goalId ? { goalId: action.goalId } : {}),
				...(action.roomId ? { roomId: action.roomId } : {}),
				...(action.goalId ? { cardId: action.goalId } : action.roomId ? { cardId: `room:${action.roomId}` } : {}),
				dispatch: {
					target,
					kind: "advance",
					...(action.goalId ? { goalId: action.goalId } : {}),
					...(action.roomId ? { roomId: action.roomId } : {}),
					text,
				},
			};
		}
	}
}
