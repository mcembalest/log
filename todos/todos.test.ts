import test from "node:test";
import assert from "node:assert/strict";
import { ORGANS } from "../server/organs.ts";
import { todoView, type TodoItem, type ViewMessage } from "./todos.ts";

const todosTid = ORGANS.todos;

test("todoView includes owner-thread [todo <id>] messages and tags their thread", async () => {
	const items: TodoItem[] = [
		{ id: "owned-item", text: "Owned task", status: "active", owner: 144782, created: 1000, touched: 2000 },
		{ id: "main-item", text: "Main task", status: "pending", owner: "main", created: 1000, touched: 2000 },
	];
	const mainMsgs: ViewMessage[] = [
		{ id: 10, role: "user", at: 1000, text: "[todo owned-item] Started in main" },
		{ id: 11, role: "assistant", at: 1100, text: "Noted", cost: 0.02 },
	];
	const byThread: Record<number, ViewMessage[]> = {
		...(todosTid != null
			? {
					[todosTid]: [
						{ id: 20, role: "user", at: 2000, text: "[todo main-item] Keep running" },
						{ id: 21, role: "assistant", at: 2100, text: "Cleared gate", cost: 0.03 },
					],
				}
			: {}),
		144782: [
			{ id: 30, role: "user", at: 3000, text: "[todo owned-item] Yes, install Lean and start" },
			{ id: 31, role: "assistant", at: 3100, text: "On it", cost: 0.05 },
			{ id: 32, role: "user", at: 4000, text: "Unrelated follow-up" },
			{ id: 33, role: "assistant", at: 4100, text: "Unrelated reply", cost: 0.99 },
		],
	};
	const view = todoView({
		todos: () => items,
		messages: () => mainMsgs,
		threadMessages: (id) => (id !== undefined ? (byThread[id] ?? []) : (todosTid != null ? (byThread[todosTid] ?? []) : [])),
	});

	const owned = await view.detail("owned-item");
	assert.ok(owned);
	assert.equal(owned.messages.length, 2);
	assert.deepEqual(
		owned.messages.map((m) => ({ id: m.id, thread: m.thread })),
		[
			{ id: 10, thread: undefined },
			{ id: 30, thread: 144782 },
		],
	);
	assert.equal(owned.around.steps, 2);
	assert.equal(Number((owned.around.cost ?? 0).toFixed(2)), 0.07);

	const main = await view.detail("main-item");
	assert.ok(main);
	if (todosTid != null) {
		assert.equal(main.messages.length, 1);
		assert.equal(main.messages[0].id, 20);
		assert.equal(main.messages[0].thread, todosTid);
		assert.equal(main.around.steps, 1);
		assert.equal(Number((main.around.cost ?? 0).toFixed(2)), 0.03);
	}
});

test("todoView deduplicates identical messages within 2s and handles 0-arg threadMessages", async () => {
	const items: TodoItem[] = [{ id: "dup-item", text: "Dup task", status: "active", owner: 200055, created: 1000, touched: 2000 }];
	const shared: ViewMessage[] = [
		{ id: 50, role: "user", at: 5000, text: "[todo dup-item] Same answer" },
		{ id: 51, role: "assistant", at: 5100, text: "Handled", cost: 0.04 },
	];
	const view = todoView({
		todos: () => items,
		messages: () => [{ id: 49, role: "user", at: 4500, text: "[todo dup-item] Same answer" }],
		threadMessages: () => shared,
	});

	const d = await view.detail("dup-item");
	assert.ok(d);
	assert.equal(d.messages.length, 1);
	assert.equal(d.around.steps, 1);
	assert.equal(Number((d.around.cost ?? 0).toFixed(2)), 0.04);
});
