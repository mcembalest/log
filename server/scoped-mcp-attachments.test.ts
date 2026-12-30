import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { deflateSync } from "node:zlib";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { listener } from "./scoped-mcp.ts";
import { MCP_MAX_FILE, prepareInlineAttachment } from "../files/media.ts";
import { RequestIndex } from "./nonce.ts";

// Minimal valid synthetic PNG generator (no external deps, exact CRC32 + IHDR/IDAT/IEND).
const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
		t[n] = c >>> 0;
	}
	return t;
})();
const crc32 = (buf: Buffer): number => {
	let c = 0xffffffff;
	for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type: string, data: Buffer): Buffer => {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length, 0);
	const t = Buffer.from(type, "ascii");
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
	return Buffer.concat([len, t, data, crc]);
};
function makePng(width: number, height: number, rgb: [number, number, number]): Buffer {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // RGB
	// Only allocate real pixels for small images; header-only test images can pass large synthetic dims.
	const raw = width <= 16 && height <= 16
		? Buffer.concat(Array.from({ length: height }, () => Buffer.from([0, ...Array.from({ length: width }, () => rgb).flat()])))
		: Buffer.from([0, rgb[0], rgb[1], rgb[2]]);
	return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}

// Minimal valid synthetic JPEG with an APP1 (EXIF) segment + SOF0 dimensions + SOS/EOI.
function makeJpegWithExif(width: number, height: number, exifPayload = "Exif\0\0FAKE-GPS-123"): Buffer {
	const soi = Buffer.from([0xff, 0xd8]);
	const exifData = Buffer.from(exifPayload, "utf8");
	const app1 = Buffer.alloc(4 + exifData.length);
	app1[0] = 0xff;
	app1[1] = 0xe1;
	app1.writeUInt16BE(2 + exifData.length, 2);
	exifData.copy(app1, 4);
	const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 0x01, 0x01, 0x11, 0x00]);
	const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9]);
	return Buffer.concat([soi, app1, sof0, sos]);
}

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

test("Priority 1: two synthetic PNGs + text submit natively, dedup on retry, conflict on mutation, support scoped handle reuse, strip EXIF, and enforce security boundaries", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "log-mcp-attach-"));
	const oldFollowUp = process.env.LOG_MCP_FOLLOW_UP;
	const oldAttach = process.env.LOG_MCP_ATTACH;
	process.env.LOG_MCP_FOLLOW_UP = "1";
	process.env.LOG_MCP_ATTACH = "1";
	t.after(() => {
		if (oldFollowUp === undefined) delete process.env.LOG_MCP_FOLLOW_UP;
		else process.env.LOG_MCP_FOLLOW_UP = oldFollowUp;
		if (oldAttach === undefined) delete process.env.LOG_MCP_ATTACH;
		else process.env.LOG_MCP_ATTACH = oldAttach;
	});

	const storage = await openNodeSqliteStorage(join(home, "log.sqlite"));
	const harness = await Harness.open(
		storage,
		{ models: createModels({}), registry: createRegistry() },
		BACKGROUND_CONTEXT,
	);
	const threadA = await harness.root(BACKGROUND_CONTEXT);
	const threadB = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
	const db = new DatabaseSync(join(home, "log.sqlite"), { readOnly: true });

	const keyAlpha = randomBytes(32).toString("hex");
	const keyTextOnly = randomBytes(32).toString("hex");
	const keyOwner = randomBytes(32).toString("hex");
	const keyBeta = randomBytes(32).toString("hex");
	const grantsPath = join(home, "mcp-grants.json");
	const writeGrants = (list: unknown[]) => writeFileSync(grantsPath, JSON.stringify(list));
	writeGrants([
		{ app: "owner", tier: "principal-admin", sha256: sha(keyOwner) },
		{ app: "alpha", sha256: sha(keyAlpha), threads: [threadA.id, threadB.id], send: [threadA.id, threadB.id], attach: [threadA.id, threadB.id] },
		{ app: "textonly", sha256: sha(keyTextOnly), threads: [threadA.id], send: [threadA.id] },
		{ app: "beta", sha256: sha(keyBeta), threads: [threadB.id], send: [threadB.id], attach: [threadB.id] },
	]);

	let fault: (() => void) | undefined;
	const http = listener(
		{ home, harness, ctx: BACKGROUND_CONTEXT } as any,
		() => {
			fault?.();
			return { root: threadA.id, rooms: [{ id: threadB.id, title: "Thread B", home: threadA.id }], artifacts: [] };
		},
		db,
	);
	t.after(async () => {
		http.close();
		db.close();
		await harness.close(BACKGROUND_CONTEXT);
		rmSync(home, { recursive: true, force: true });
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const url = `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`;

	const rpc = async (key: string, method: string, params: object, expectStatus = 200, version?: string) => {
		const modern = version === "2026-07-28";
		const res = await fetch(url, {
			method: "POST",
			headers: {
				authorization: "Bearer " + key,
				...(version && { "Mcp-Protocol-Version": version }),
				...(modern && { "Mcp-Method": method, "Mcp-Name": (params as { name: string }).name }),
				accept: "application/json, text/event-stream",
				"content-type": "application/json",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: modern
				? { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } }
				: params }),
		});
		assert.equal(res.status, expectStatus, `expected HTTP ${expectStatus} for ${method}`);
		if (expectStatus !== 200) return undefined;
		const raw = await res.text();
		const data = JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw);
		return data.result ?? data;
	};
	const call = (key: string, name: string, args: object) => rpc(key, "tools/call", { name, arguments: args });

	// 1. Text-only client keeps exact unchanged message_submit schema (no attachments field) & 32 KiB body cap.
	const textOnlyTools = await rpc(keyTextOnly, "tools/list", {});
	const textSubmitTool = textOnlyTools.tools.find((x: any) => x.name === "message_submit");
	assert.equal("attachments" in (textSubmitTool?.inputSchema?.properties ?? {}), false);
	const alphaTools = await rpc(keyAlpha, "tools/list", {});
	const alphaSubmitTool = alphaTools.tools.find((x: any) => x.name === "message_submit");
	assert.equal("attachments" in (alphaSubmitTool?.inputSchema?.properties ?? {}), true);
	// Body > 32 KiB rejected with HTTP 413 for ordinary text-only grant.
	await rpc(keyTextOnly, "tools/call", { name: "message_submit", arguments: { thread: threadA.id, nonce: "big", kind: "send", text: "x".repeat(40_000) } }, 413);

	// 2. Fixture: two synthetic PNGs + text -> named submission in threadA -> native image blocks + readback hashes.
	const png1 = makePng(2, 2, [220, 40, 40]);
	const png2 = makePng(3, 2, [40, 140, 220]);
	const b64_1 = png1.toString("base64");
	const b64_2 = png2.toString("base64");
	const h1 = sha(png1);
	const h2 = sha(png2);

	const submitArgs = {
		thread: threadA.id,
		nonce: "two-pngs-1",
		kind: "send",
		text: "Review these two synthetic figures",
		attachments: [
			{ type: "inline", name: "fig-1.png", mimeType: "image/png", data: b64_1 },
			{ type: "inline", name: "fig-2.png", mimeType: "image/png", data: b64_2 },
		],
	};
	const res1 = await call(keyAlpha, "message_submit", submitArgs);
	assert.equal(res1.isError, false);
	assert.equal(res1.structuredContent.acceptance, "submitted");
	const entryId = res1.structuredContent.entry;
	assert.ok(Number.isInteger(entryId) && entryId > 0);

	// Inspect durable entry directly to verify target thread's harness receives native image content blocks (no base64 in text).
	const { items: rawEntries } = await threadA.entries({ minEntryId: entryId as any, maxEntryId: entryId as any }, 1, undefined, BACKGROUND_CONTEXT);
	const rawEntry: any = rawEntries[0];
	assert.ok(rawEntry, "durable entry must exist");
	assert.equal(rawEntry.kind, "log.third");
	const modelBlocks = rawEntry.model?.[0]?.content;
	assert.ok(Array.isArray(modelBlocks), "model input must be structured content array");
	assert.equal(modelBlocks[0].type, "text");
	assert.match(modelBlocks[0].text, /third person: from MCP app alpha \/ send, not the user/);
	assert.equal(modelBlocks[0].text.includes(b64_1), false, "no base64 stuffed into text");
	const imgBlocks = modelBlocks.filter((b: any) => b.type === "image");
	assert.equal(imgBlocks.length, 2);
	assert.equal(imgBlocks[0].mimeType, "image/png");
	assert.equal(imgBlocks[0].data, b64_1);
	assert.equal(imgBlocks[1].data, b64_2);

	// Readback via entry_read & history_search returns structured attachments, hashes, scoped URIs, and NO base64/host paths.
	const readBack = await call(keyAlpha, "entry_read", { thread: threadA.id, id: entryId });
	const rb = readBack.structuredContent;
	assert.equal(rb.role, "third_person");
	assert.equal(rb.source, "log.third");
	assert.equal(rb.thirdPerson, true);
	assert.equal(rb.by, "MCP app alpha / send");
	assert.equal(rb.text, "Review these two synthetic figures");
	assert.equal(JSON.stringify(rb).includes(home), false, "no host path in readback");
	assert.equal(JSON.stringify(rb).includes(b64_1), false, "no base64 in readback");
	assert.deepEqual(rb.attachments, [
		{ name: "fig-1.png", mimeType: "image/png", bytes: png1.length, sha256: h1, uri: `log://threads/${threadA.id}/entries/${entryId}/media/${h1}` },
		{ name: "fig-2.png", mimeType: "image/png", bytes: png2.length, sha256: h2, uri: `log://threads/${threadA.id}/entries/${entryId}/media/${h2}` },
	]);
	const searchBack = (await call(keyAlpha, "history_search", { thread: threadA.id, query: "synthetic figures" })).structuredContent;
	assert.equal(searchBack.matches.length, 1);
	assert.equal(searchBack.matches[0].attachments.length, 2);

	// Media store has exactly 2 content-addressed PNG files (client names never touch filesystem).
	const mediaFiles = readdirSync(join(home, "media")).sort();
	assert.deepEqual(mediaFiles, [`${h1}.png`, `${h2}.png`].sort());

	// Nonce RequestIndex stores compact hashes only (zero base64).
	const reqDoc = await harness.snapshot(RequestIndex, threadA.id, BACKGROUND_CONTEXT);
	assert.equal(JSON.stringify(reqDoc).includes(b64_1), false);

	// 3. Duplicate sequential & concurrent retries produce ONE message and ONE file per hash.
	const [dup1, dup2] = await Promise.all([
		call(keyAlpha, "message_submit", submitArgs),
		call(keyAlpha, "message_submit", submitArgs),
	]);
	assert.equal(dup1.structuredContent.acceptance, "duplicate");
	assert.equal(dup2.structuredContent.acceptance, "duplicate");
	assert.equal(dup1.structuredContent.entry, entryId);
	assert.equal(readdirSync(join(home, "media")).length, 2);

	// 3b. Two identical inline PNGs in the SAME message publish atomically without partial-file races or leftover temp files.
	const pngDup = makePng(2, 2, [12, 34, 56]);
	const dupInlineRes = await call(keyAlpha, "message_submit", {
		thread: threadA.id,
		nonce: "same-bytes-twice-1",
		kind: "send",
		text: "Identical inline images in one message",
		attachments: [
			{ type: "inline", name: "copy-a.png", mimeType: "image/png", data: pngDup.toString("base64") },
			{ type: "inline", name: "copy-b.png", mimeType: "image/png", data: pngDup.toString("base64") },
		],
	});
	assert.equal(dupInlineRes.structuredContent.acceptance, "submitted");
	assert.equal(readdirSync(join(home, "media")).filter(f => f.startsWith(".tmp-")).length, 0, "no leftover temp files");
	assert.equal(readdirSync(join(home, "media")).length, 3);

	// 4. Same nonce with changed bytes, name, MIME, or order -> conflict, NO new media written!
	const png3 = makePng(2, 2, [0, 255, 0]);
	const conflictReordered = await call(keyAlpha, "message_submit", {
		...submitArgs,
		attachments: [submitArgs.attachments[1], submitArgs.attachments[0]],
	});
	assert.equal(conflictReordered.isError, true);
	assert.equal(conflictReordered.structuredContent.acceptance, "conflict");
	const conflictNewBytes = await call(keyAlpha, "message_submit", {
		...submitArgs,
		attachments: [{ type: "inline", name: "fig-3.png", mimeType: "image/png", data: png3.toString("base64") }],
	});
	assert.equal(conflictNewBytes.structuredContent.acceptance, "conflict");
	assert.equal(readdirSync(join(home, "media")).includes(`${sha(png3)}.png`), false, "conflict must not write media");

	// 5. JPEG with EXIF: strips EXIF on disk, records sourceSha256 != sha256, retry still deduplicates cleanly!
	const jpeg = makeJpegWithExif(4, 4);
	const jpegArgs = {
		thread: threadA.id,
		nonce: "jpeg-exif-1",
		kind: "send",
		text: "Photo with EXIF",
		attachments: [{ type: "inline", name: "photo.jpg", mimeType: "image/jpeg", data: jpeg.toString("base64") }],
	};
	const jpegRes = await call(keyAlpha, "message_submit", jpegArgs);
	assert.equal(jpegRes.structuredContent.acceptance, "submitted");
	const jpegRead = (await call(keyAlpha, "entry_read", { thread: threadA.id, id: jpegRes.structuredContent.entry })).structuredContent;
	assert.equal(jpegRead.attachments[0].sourceSha256, sha(jpeg));
	assert.notEqual(jpegRead.attachments[0].sha256, sha(jpeg), "EXIF must be stripped from stored JPEG");
	const jpegRetry = await call(keyAlpha, "message_submit", jpegArgs);
	assert.equal(jpegRetry.structuredContent.acceptance, "duplicate");

	// 6. Non-image allowed file (text/markdown) never leaks host path into entry_read / history_search!
	const mdBuf = Buffer.from("# Notes\nhello world\n", "utf8");
	const mdRes = await call(keyAlpha, "message_submit", {
		thread: threadA.id,
		nonce: "md-doc-1",
		kind: "send",
		text: "Attached markdown spec",
		attachments: [{ type: "inline", name: "spec.md", mimeType: "text/markdown", data: mdBuf.toString("base64") }],
	});
	assert.equal(mdRes.structuredContent.acceptance, "submitted");
	const mdRead = (await call(keyAlpha, "entry_read", { thread: threadA.id, id: mdRes.structuredContent.entry })).structuredContent;
	assert.equal(mdRead.text, "Attached markdown spec");
	assert.equal(JSON.stringify(mdRead).includes(home), false, "host path must never appear in readback");

	// 7. Scoped handle reuse works for authorized source thread & rejects foreign / wrong-entry handles identically!
	const validUri = rb.attachments[0].uri;
	const handleOk = await call(keyAlpha, "message_submit", {
		thread: threadB.id,
		nonce: "handle-ok-1",
		kind: "send",
		text: "Reusing figure 1 via handle",
		attachments: [{ type: "media", uri: validUri, name: "reused-fig-1.png" }],
	});
	assert.equal(handleOk.structuredContent.acceptance, "submitted");
	// Beta lacks read on threadA -> cannot reference threadA's handle (indistinguishable from missing).
	const betaForeign = await call(keyBeta, "message_submit", {
		thread: threadB.id,
		nonce: "beta-foreign-1",
		kind: "send",
		text: "Trying foreign handle",
		attachments: [{ type: "media", uri: validUri }],
	});
	assert.equal(betaForeign.isError, true);
	assert.equal(betaForeign.content[0].text, "Unavailable");
	// Valid hash paired with wrong entry ID -> indistinguishable Unavailable.
	const wrongEntry = await call(keyAlpha, "message_submit", {
		thread: threadB.id,
		nonce: "wrong-entry-1",
		kind: "send",
		text: "Wrong entry handle",
		attachments: [{ type: "media", uri: `log://threads/${threadA.id}/entries/${mdRes.structuredContent.entry}/media/${h1}` }],
	});
	assert.equal(wrongEntry.isError, true);
	assert.equal(wrongEntry.content[0].text, "Unavailable");

	// 8. Validation rejections: disguised HTML, oversized dims (>8000px), bad base64, traversal/bidi/dotfile names.
	const htmlAsPng = await call(keyAlpha, "message_submit", {
		thread: threadA.id,
		nonce: "bad-html",
		kind: "send",
		text: "disguised",
		attachments: [{ type: "inline", name: "evil.png", mimeType: "image/png", data: Buffer.from("<html><script>alert(1)</script></html>").toString("base64") }],
	});
	assert.equal(htmlAsPng.isError, true);
	assert.equal(htmlAsPng.structuredContent.error, "attachment_invalid");

	const hugeDimsPng = makePng(9000, 10, [1, 2, 3]);
	const hugeRes = await call(keyAlpha, "message_submit", {
		thread: threadA.id,
		nonce: "bad-dims",
		kind: "send",
		text: "too wide",
		attachments: [{ type: "inline", name: "wide.png", mimeType: "image/png", data: hugeDimsPng.toString("base64") }],
	});
	assert.equal(hugeRes.isError, true);
	assert.equal(hugeRes.structuredContent.error, "attachment_invalid");

	for (const badName of ["../escape.png", "sub/file.png", ".hidden.png", "evil\u202epng.txt"]) {
		const r = await call(keyAlpha, "message_submit", {
			thread: threadA.id,
			nonce: "bad-name-" + sha(badName).slice(0, 8),
			kind: "send",
			text: "bad name",
			attachments: [{ type: "inline", name: badName, mimeType: "image/png", data: b64_1 }],
		});
		assert.ok(r.isError || r.error, `expected rejection for filename ${JSON.stringify(badName)}`);
	}

	// 9. Symlink planted at destination content-addressed path is refused (O_NOFOLLOW), never followed!
	const pngSym = makePng(2, 2, [99, 88, 77]);
	const symPath = join(home, "media", `${sha(pngSym)}.png`);
	symlinkSync("/etc/hosts", symPath);
	const symRes = await call(keyAlpha, "message_submit", {
		thread: threadA.id,
		nonce: "symlink-test",
		kind: "send",
		text: "symlink trap",
		attachments: [{ type: "inline", name: "trap.png", mimeType: "image/png", data: pngSym.toString("base64") }],
	});
	assert.equal(symRes.isError, true);
	assert.equal(symRes.content[0].text, "Unavailable");

	await t.test("owner reads only committed, verified attachment bytes after interrupted sends", async () => {
		const name = "attachment_read";
		const listed = (list: any) => list.tools.find((x: any) => x.name === name);
		assert.equal(listed(alphaTools), undefined);
		process.env.LOG_MCP_ATTACH = "0";
		assert.equal(listed(await rpc(keyOwner, "tools/list", {})), undefined);
		process.env.LOG_MCP_ATTACH = "1";
		process.env.LOG_MCP_FOLLOW_UP = "0";
		const ownerTools = await rpc(keyOwner, "tools/list", {});
		assert.ok(listed(ownerTools)?.annotations.readOnlyHint);
		assert.ok(listed(ownerTools).outputSchema.properties.data);
		assert.ok(ownerTools.tools.find((x: any) => x.name === "message_submit").inputSchema.properties.attachments);
		const thread = threadA.id;
		const bytes = Buffer.from("π".repeat(4100));
		const sha256 = sha(bytes);
		const file = join(home, "media", sha256 + ".txt");
		const nonce = "owner-file";
		const input = { thread, nonce, kind: "send", text: "Read this", attachments: [
			{ type: "inline", name: "note.txt", mimeType: "text/plain", data: bytes.toString("base64") },
		] };
		const submit = () => call(keyOwner, "message_submit", input);
		const status = () => call(keyOwner, "message_status", { thread, nonce });
		const count = () => db.prepare("SELECT count(*) AS n FROM submissions").get()!.n;
		const before = Number(count());
		// Fail after publication but before admit. A disk blob alone confers no read authority.
		fault = () => { if (existsSync(file)) throw Error(); };
		assert.ok((await submit()).isError);
		fault = undefined;
		assert.ok(existsSync(file));
		assert.equal(count(), before);
		assert.ok((await status()).isError);
		const read = (args: object) => call(keyOwner, name, args);
		const wrong = { thread, id: entryId, sha256 };
		assert.equal((await read(wrong)).content[0].text, "Unavailable");
		// Lose the acknowledgement after commit, then reconcile via native status and retry.
		fault = () => { if (Number(count()) > before) throw Error(); };
		assert.ok((await submit()).isError);
		fault = undefined;
		const receipt = (await status()).structuredContent;
		assert.equal(receipt.review, "unknown");
		assert.equal(receipt.completion, "unknown");
		assert.deepEqual((await submit()).structuredContent, { ...receipt, acceptance: "duplicate" });
		const args = { thread, id: receipt.entry, sha256 };
		const activity = () => db.prepare("SELECT (SELECT count(*) FROM tasks) AS tasks, (SELECT count(*) FROM entries) AS entries").get();
		const initial = activity();
		const first = (await read(args)).structuredContent;
		assert.ok(first.nextOffset > 0 && first.nextOffset < bytes.length);
		assert.equal(first.bytes, bytes.length);
		for (const version of ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"]) {
			const r = await rpc(keyOwner, "tools/call", { name, arguments: args }, 200, version);
			assert.deepEqual(JSON.parse(r.content[0].text), first);
			assert.ok(JSON.stringify(r).length < 18000);
			assert.ok(!JSON.stringify(r).includes(home));
		}
		const last = (await read({ ...args, offset: first.nextOffset })).structuredContent;
		assert.equal(last.nextOffset, undefined);
		assert.deepEqual(Buffer.from(first.data + last.data, "base64"), bytes);
		const photo = (await read({ thread, id: jpegRead.id, sha256: jpegRead.attachments[0].sha256 })).structuredContent;
		assert.equal(sha(Buffer.from(photo.data, "base64")), jpegRead.attachments[0].sha256);
		assert.equal((await read({ thread, id: entryId, sha256: h1 })).structuredContent.data, b64_1);
		for (const bad of [wrong, { ...args, thread: threadB.id }, { ...args, offset: bytes.length }])
			assert.equal((await read(bad)).content[0].text, "Unavailable");
		process.env.LOG_MCP_FOLLOW_UP = "1";
		const denied = await call(keyAlpha, name, args);
		assert.ok(denied.error || denied.isError);
		writeFileSync(file, Buffer.alloc(bytes.length));
		assert.equal((await read(args)).content[0].text, "Unavailable");
		rmSync(file);
		const copy = join(home, "copy.txt");
		writeFileSync(copy, bytes);
		symlinkSync(copy, file);
		assert.equal((await read(args)).content[0].text, "Unavailable");
		assert.deepEqual(activity(), initial);
		assert.equal(count(), before + 1);
		assert.deepEqual((await status()).structuredContent, receipt);
		fault = () => writeGrants([{ app: "owner", sha256: sha(keyOwner), threads: "*", send: "*", attach: "*" }]);
		assert.equal((await read({ thread, id: entryId, sha256: h1 })).content[0].text, "Unavailable");
		fault = undefined;
	});

	// 10. Revoking attach grant rejects attachments immediately while text-only send still works.
	writeGrants([
		{ app: "alpha", sha256: sha(keyAlpha), threads: [threadA.id], send: [threadA.id] },
	]);
	const revokedAttach = await call(keyAlpha, "message_submit", {
		thread: threadA.id,
		nonce: "revoked-attach-1",
		kind: "send",
		text: "No longer allowed to attach",
		attachments: [{ type: "inline", name: "fig-1.png", mimeType: "image/png", data: b64_1 }],
	});
	assert.ok(revokedAttach.isError || revokedAttach.error);
});

test("prepareInlineAttachment enforces per-file 2 MiB cap and strict base64", () => {
	assert.throws(() => prepareInlineAttachment({ name: "a.txt", mimeType: "text/plain", data: "not base64!!!" }), (e: any) => e?.code === "attachment_invalid");
	const over = Buffer.alloc(MCP_MAX_FILE + 1, 0x41).toString("base64");
	assert.throws(() => prepareInlineAttachment({ name: "big.txt", mimeType: "text/plain", data: over }), (e: any) => e?.code === "attachment_too_large");
});
