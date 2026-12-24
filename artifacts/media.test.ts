import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { filesFor, handleUpload, imagesFor, streamNew, stripExif } from "./media.ts";

const makeReq = (chunks: Array<Buffer | string>, headers: Record<string, string>, failAfter?: number): IncomingMessage => {
	let idx = 0;
	const stream = new Readable({
		read() {
			if (failAfter !== undefined && idx >= failAfter) {
				this.destroy(new Error("client reset"));
				return;
			}
			if (idx >= chunks.length) {
				this.push(null);
				return;
			}
			const next = chunks[idx++];
			this.push(Buffer.isBuffer(next) ? next : Buffer.from(next));
		},
	});
	return Object.assign(stream, { method: "POST", headers }) as unknown as IncomingMessage;
};

const makeRes = () => {
	let status = 200;
	let body = "";
	const res = {
		writeHead(code: number) {
			status = code;
			return this;
		},
		end(chunk = "") {
			body = String(chunk);
		},
	} as unknown as ServerResponse;
	return { res, status: () => status, body: () => body };
};

test("handleUpload streams non-image files directly to disk and cleans up on oversize, empty, abort, and dryRun", async (t) => {
	const media = mkdtempSync(join(tmpdir(), "log-media-stream-"));
	t.after(() => rmSync(media, { recursive: true, force: true }));

	// 1. Multi-chunk streaming upload
	const chunks = [Buffer.alloc(16 * 1024, 0x41), Buffer.alloc(16 * 1024, 0x42), Buffer.from("tail")];
	const expected = Buffer.concat(chunks);
	let saved: { url: string; type: string; size: number } | undefined;
	const okRes = makeRes();
	const handled = await handleUpload(
		makeReq(chunks, { "content-type": "application/pdf", "x-name": "report.pdf" }),
		okRes.res,
		new URL("http://localhost/api/upload"),
		{
			media,
			json: (_req, _res, data) => {
				saved = data as { url: string; type: string; size: number };
			},
			maxFileBytes: 64 * 1024,
		},
	);
	assert.equal(handled, true);
	assert.ok(saved);
	assert.equal(saved.type, "application/pdf");
	assert.equal(saved.size, expected.length);
	const diskName = saved.url.replace(/^\/media\//, "");
	assert.equal(Buffer.compare(readFileSync(join(media, diskName)), expected), 0);

	// 2. Oversize upload returns 413 and leaves no partial file behind
	const bigRes = makeRes();
	await handleUpload(
		makeReq([Buffer.alloc(4096, 0x61), Buffer.alloc(4096, 0x62)], { "content-type": "video/mp4", "x-name": "big.mp4" }),
		bigRes.res,
		new URL("http://localhost/api/upload"),
		{ media, json: () => {}, maxFileBytes: 5000 },
	);
	assert.equal(bigRes.status(), 413);
	assert.deepEqual(readdirSync(media), [diskName]);

	// 3. Empty upload returns 400 and leaves no empty file behind
	const emptyRes = makeRes();
	await handleUpload(
		makeReq([], { "content-type": "application/pdf", "x-name": "empty.pdf" }),
		emptyRes.res,
		new URL("http://localhost/api/upload"),
		{ media, json: () => {} },
	);
	assert.equal(emptyRes.status(), 400);
	assert.deepEqual(readdirSync(media), [diskName]);

	// 4. Aborted upload cleans up partial file
	const abortRes = makeRes();
	await handleUpload(
		makeReq([Buffer.alloc(1024, 0x78), Buffer.alloc(1024, 0x79)], { "content-type": "video/mp4", "x-name": "cut.mp4" }, 1),
		abortRes.res,
		new URL("http://localhost/api/upload"),
		{ media, json: () => {} },
	);
	assert.equal(abortRes.status(), 400);
	assert.deepEqual(readdirSync(media), [diskName]);

	// 5. dryRun streams and counts without writing to disk
	let dry: { dryRun?: boolean; size?: number } | undefined;
	await handleUpload(
		makeReq(["hello ", "world"], { "content-type": "application/pdf", "x-name": "dry.pdf" }),
		makeRes().res,
		new URL("http://localhost/api/upload?dryRun=1"),
		{
			media,
			json: (_req, _res, data) => {
				dry = data as { dryRun?: boolean; size?: number };
			},
		},
	);
	assert.equal(dry?.dryRun, true);
	assert.equal(dry?.size, 11);
	assert.deepEqual(readdirSync(media), [diskName]);
});

test("streamNew refuses to overwrite a planted symlink (O_EXCL/O_NOFOLLOW)", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "log-media-symlink-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const target = join(dir, "secret.txt");
	const link = join(dir, "planted.pdf");
	writeFileSync(target, "original");
	symlinkSync(target, link);

	await assert.rejects(() => streamNew(Readable.from([Buffer.from("overwrite")]), link, 1024));
	assert.equal(readFileSync(target, "utf8"), "original");
});

test("stripExif removes JPEG APP1 metadata and imagesFor/filesFor enforce symlink and type boundaries", async (t) => {
	const media = mkdtempSync(join(tmpdir(), "log-media-refs-"));
	t.after(() => rmSync(media, { recursive: true, force: true }));

	const app1Payload = Buffer.from("Exif\0\0secret-gps");
	const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, app1Payload.length + 2]), app1Payload]);
	const sos = Buffer.from([0xff, 0xda, 0x00, 0x02, 0x12, 0x34, 0xff, 0xd9]);
	const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sos]);
	const stripped = stripExif(jpeg);
	assert.equal(stripped.includes(Buffer.from("secret-gps")), false);
	assert.equal(Buffer.compare(stripped, Buffer.concat([Buffer.from([0xff, 0xd8]), sos])), 0);

	writeFileSync(join(media, "photo.jpg"), stripped);
	writeFileSync(join(media, "doc.pdf"), "%PDF-1.4\n");
	symlinkSync(join(media, "photo.jpg"), join(media, "link.jpg"));

	const imgs = await imagesFor(["/media/photo.jpg", "/media/link.jpg", "/media/doc.pdf"], media);
	assert.equal(imgs.length, 1);
	assert.equal(imgs[0].src, "/media/photo.jpg");

	const files = await filesFor(["/media/photo.jpg", "/media/doc.pdf"], media);
	assert.equal(files.length, 1);
	assert.equal(files[0].src, "/media/doc.pdf");
});
