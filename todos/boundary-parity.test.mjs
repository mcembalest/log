// Compare the real server and offline adapters, including the identity each presents.
import assert from "node:assert/strict";
import test from "node:test";
import { projectGlobalBoundary } from "./todos.ts";
import { projectLocalSystemBoundary } from "../web/src/lib/todos-boundary.ts";

const now = Date.UTC(2026, 11, 28, 12);
const hour = 3_600_000;
const pr = { repo: "org/repo", number: 1, head: "0123456789abcdef", state: "merged", updatedAt: now };

function check(cases, live = {}) {
	const todos = cases.map(([id, fields]) => ({ id, text: id, owner: 2, status: "pending", ...fields }));
	const rooms = [{ id: 2, title: "Workspace" }];
	const original = structuredClone({ todos, live, rooms });
	const server = projectGlobalBoundary({ todos, live, rooms, now, rootId: 1 });
	const local = projectLocalSystemBoundary(todos, live, [], rooms, now, 1);
	assert.deepEqual({ todos, live, rooms }, original);
	for (const [source, board] of [["server", server], ["local", local]]) {
		const expected = cases.filter(([, , lane]) => lane).map(([id, , lane]) => [id, lane]);
		const actual = [];
		for (const [lane, cards] of Object.entries(board.lanes)) {
			assert.equal(board.counts[lane], cards.length);
			for (const card of cards) {
				if (!card.todoId) continue; // Server-only synthetic room cards.
				assert.equal(card.id, source === "local" ? card.todoId : "todo:" + card.todoId);
				assert.equal(card.ownerId, 2);
				assert.equal(card.lane, lane);
				actual.push([card.todoId, lane]);
			}
		}
		assert.deepEqual(actual.sort(), expected.sort(), source);
	}
}

test("completed review requires a fresh, undismissed outcome or merged PR, including offline", () => {
	const done = { status: "done", done: now };
	check([
		["title", done],
		["spaces", { ...done, outcome: "  " }],
		["wont", { ...done, disposition: "wont_do", outcome: "closed" }, "interior"],
		["dismissed", { ...done, reviewDismissedAt: now, outcome: "file" }],
		["delivered", { ...done, outcome: "file" }, "ready_for_review"],
		["merged", { ...done, prs: [pr] }, "ready_for_review"],
		["exact", { ...done, done: now - 48 * hour, outcome: "file" }, "ready_for_review"],
		["old", { ...done, done: now - 48 * hour - 1, outcome: "file" }],
	]);
});

test("open lanes agree on gates, parent folding, quiet work, PRs and motion decay", () => {
	const open = { ...pr, state: "open" };
	check([
		["gate", { gate: "Yes?" }, "your_move"],
		["quietgate", { gate: "Yes?", parked: true, boundary: "interior" }, "interior"],
		["pending", { gate: "Yes?", pending: { at: now, text: "answer" } }, "in_motion"],
		["personal", { who: "max" }, "your_move"],
		["blocked", {}, "your_move"],
		["pinned", { boundary: "pinned" }, "in_motion"],
		["star", { priority: true }, "in_motion"],
		["quiet", { priority: true, boundary: "interior" }, "interior"],
		["active", { status: "active", touched: now - 6 * hour }, "in_motion"],
		["stale", { status: "active", touched: now - 6 * hour - 1 }, "interior"],
		["worker", {}, "in_motion"],
		["open", { prs: [open] }, "in_motion"],
		["ready", { next: "ready for review" }, "ready_for_review"],
		["draft", { outcome: "draft" }, "interior"],
		["parent", {}, "interior"],
		["child", { parent: "parent" }],
		["other", {}, "interior"],
		["fresh", { status: "active" }, "in_motion"],
		["reviewpr", { prs: [{ ...open, checks: "pass", review: { status: "pending", reviewer: "max" } }] }, "ready_for_review"],
	], {
		blocked: { state: "blocked", recipient: "user", live: false, at: now },
		worker: { state: "running", live: true, at: now },
		fresh: { state: "checking", live: false, at: now },
	});
});
