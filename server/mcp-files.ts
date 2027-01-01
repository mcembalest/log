// Owner-only rename and move of a Log file or folder over MCP, through the same primitives the Web view's
// POST /api/rooms uses (updateIn for rename, roomActIn "move" for a new parent). A file or folder keeps its id,
// thread, history, versions and path on disk: rename changes only its title, move only its parent folder. No delete,
// no archive, no disk path. Nothing here submits input, so no model turn starts.
import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { defineDocFamily, type Harness } from "@earendil-works/pi-durable";
import { z } from "zod";
import { ArtifactIndex, type ArtifactEntry, type ArtifactIndexDoc, type RoomEntry } from "../files/docs.ts";
import { isRoom, roomActIn, roomMoveWouldCycle, roomOf } from "../files/folders.ts";
import { updateIn } from "../files/tool.ts";
import { scopedRequestId } from "./nonce.ts";

const id = z.int().positive();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
export const fileStateInput = z.strictObject({ id });
export const fileUpdateInput = z.strictObject({
	id, revision, nonce: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
	change: z.discriminatedUnion("action", [
		z.strictObject({ action: z.literal("rename"), title: z.string().trim().min(1).max(160) }),
		z.strictObject({ action: z.literal("move"), parent: id }),
	]),
});
type Update = z.output<typeof fileUpdateInput>;
// root: Main's conversation, where the file/folder index lives (log.ts workspaceTree().root).
type Host = { harness: Harness; ctx: Context; root: number };
// authorize(ids): throws unless the caller is still the owner and every id is a live Main, file or folder it may see.
type Authorize = (ids: number[]) => void;
type Receipt = {
	by: string; at: number; id: number; kind: "file" | "folder"; action: Update["change"]["action"];
	revision: string; nextRevision: string; status: "changed" | "unchanged";
	title: string; parent: number; version?: number;
};

const FileReceipt = defineDocFamily<{ fingerprint: string; receipt?: Receipt }, null>({
	kind: "log.fileUpdateReceipt", version: 1, scope: "conversation", family: true,
	history: "latest", fork: "initial", initial: () => ({ fingerprint: "" }), checkpointWhen: () => true,
});
const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function stale(): never { throw Error("conflict: stale target; read file_state again"); }
function denied(why: string): never { throw Error("denied: " + why); }

// The durable change sequence invalidates A → B → A even with a frozen or reversing clock.
function view(ix: ArtifactIndexDoc, target: number) {
	if (target === ix.root) denied("Main is the outermost folder; it is not renamed or moved");
	const folder = roomOf(ix, target) as RoomEntry | undefined;
	const file = folder ? undefined : ix.items.find(i => i.id === target) as ArtifactEntry | undefined;
	const t = folder ?? file;
	if (!t) throw Error("Unavailable");
	const state = {
		id: target, kind: folder ? "folder" as const : "file" as const, title: t.title,
		parent: t.home ?? ix.root!, ...(file && { version: file.version }),
	};
	return { ...state, revision: digest({ ...state, updatedAt: t.updatedAt, changeSeq: t.changeSeq ?? 0 }) };
}

async function rootConversation({ harness, ctx, root: rootId }: Host) {
	const root = await harness.conversation(rootId as never, ctx);
	if (!root) throw Error("Unavailable");
	return root;
}

export async function fileState(host: Host, input: z.output<typeof fileStateInput>, authorize: Authorize) {
	authorize([input.id]);
	const ix = await host.harness.snapshot(ArtifactIndex, host.ctx);
	if (!ix) throw Error("Unavailable");
	const state = view(ix, input.id);
	authorize([input.id]);
	return state;
}

export async function fileUpdate(host: Host, input: Update, app: string, authorize: Authorize) {
	const { id: target, change, nonce } = input;
	const ids = change.action === "move" ? [target, change.parent] : [target];
	authorize(ids);
	const root = await rootConversation(host);
	const key = scopedRequestId("file-update", app, nonce);
	const fingerprint = digest([app, target, input.revision, change]);
	const out = await root.commit(async (tx: any) => {
		const record = await tx.doc(FileReceipt, root.id, key, null);
		authorize(ids);
		if (record.receipt) {
			if (record.fingerprint !== fingerprint) throw Error("conflict: nonce already used");
			return { ...record.receipt, duplicate: true };
		}
		const ix: ArtifactIndexDoc = await tx.doc(ArtifactIndex);
		const before = view(ix, target);
		if (before.revision !== input.revision) stale();
		if (change.action === "move") {
			if (change.parent === ix.root) { /* Main is always a valid parent. */ }
			else if (!isRoom(ix, change.parent)) denied("parent is not a folder");
			if (before.kind === "folder" && roomMoveWouldCycle(ix, target, change.parent))
				denied("a folder can't move into itself or a folder inside it");
		}
		authorize(ids);
		// The Web view's own calls (files.ts POST /api/rooms): as the owner, no calling thread.
		if (change.action === "rename")
			await updateIn(tx, target, { title: change.title, ...(before.kind === "file" && { base: before.version }) });
		else await roomActIn(tx, "move", { id: target, room: change.parent });
		const after = view(ix, target);
		const receipt: Receipt = {
			by: "mcp:" + app, at: Date.now(), id: target, kind: after.kind, action: change.action, revision: input.revision, nextRevision: after.revision,
			status: after.revision === before.revision ? "unchanged" : "changed",
			title: after.title, parent: after.parent, ...(after.kind === "file" && { version: after.version }),
		};
		record.fingerprint = fingerprint;
		record.receipt = receipt;
		return { ...receipt, duplicate: false };
	}, host.ctx);
	return { ...out, nonce };
}
