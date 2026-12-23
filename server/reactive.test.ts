import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createReactiveState } from "./reactive.ts";

test("createReactiveState computes minimal Chord deltas, folds rapid updates, and cleans up on stop", async () => {
	const state = createReactiveState<{ count: number; label: string }>({ count: 0, label: "a" });
	const handle = await state.watch(BACKGROUND_CONTEXT);
	assert.equal(state.subscribers, 1);

	const received: Array<{ count: number; label: string; opCount: number }> = [];
	let releaseFirst: (() => void) | undefined;
	const firstBlocked = new Promise<void>((r) => {
		releaseFirst = r;
	});
	let seenFirst = false;

	handle.start(async (call) => {
		if (call.kind !== "value") return;
		received.push({ count: call.value.count, label: call.value.label, opCount: call.ops.length });
		if (!seenFirst) {
			seenFirst = true;
			await firstBlocked;
		}
	});

	// Identical update is a no-op
	assert.equal(state.set({ count: 0, label: "a" }).length, 0);

	// First update starts delivery; updates 2 & 3 fold while listener awaits firstBlocked
	assert.ok(state.set({ count: 1, label: "a" }).length > 0);
	await new Promise((r) => setTimeout(r, 10));
	state.update((s) => ({ ...s, count: 2 }));
	state.update((s) => ({ ...s, count: 3, label: "b" }));
	releaseFirst?.();
	await new Promise((r) => setTimeout(r, 20));

	assert.equal(received.length, 2);
	assert.equal(received[0]?.count, 1);
	assert.equal(received[1]?.count, 3);
	assert.equal(received[1]?.label, "b");

	await handle.stop();
	assert.equal(state.subscribers, 0);
	state.close();
});

test("attachSse streams initial snapshot + delta updates and detaches on close", async () => {
	const state = createReactiveState<{ ok: boolean; rev: number }>({ ok: true, rev: 1 });
	const req = new EventEmitter();
	const chunks: string[] = [];
	const res = {
		writableEnded: false,
		destroyed: false,
		writeHead() {
			return res;
		},
		write(chunk: string) {
			chunks.push(chunk);
			return true;
		},
	};

	const detach = state.attachSse(req as any, res as any, { delta: true });
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(state.subscribers, 1);

	state.set({ ok: true, rev: 2 });
	await new Promise((r) => setTimeout(r, 15));

	assert.equal(chunks.length, 2);
	assert.match(chunks[0] ?? "", /"kind":"snapshot"/);
	assert.match(chunks[1] ?? "", /"kind":"delta"/);
	assert.match(chunks[1] ?? "", /"rev":2/);

	req.emit("close");
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(state.subscribers, 0);
	detach();
	state.close();
});
