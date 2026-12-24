// Regression tests for ref/files.ts, server/http.ts, and server/origin.ts media/PDF serving.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { handleFiles, serveFile } from "./files.ts";
import { COMPRESSIBLE, send } from "../server/http.ts";
import { embedServe } from "../server/origin.ts";

class MockRes extends EventEmitter {
	statusCode = 0;
	headers: Record<string, any> = {};
	chunks: Buffer[] = [];
	writableEnded = false;
	destroyed = false;

	setHeader(k: string, v: any) {
		this.headers[k.toLowerCase()] = v;
	}
	getHeader(k: string) {
		return this.headers[k.toLowerCase()];
	}
	writeHead(code: number, headers?: Record<string, any>) {
		this.statusCode = code;
		if (headers) {
			for (const [k, v] of Object.entries(headers)) this.headers[k.toLowerCase()] = v;
		}
		return this;
	}
	write(chunk: Buffer | string) {
		this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		return true;
	}
	end(chunk?: Buffer | string) {
		if (chunk !== undefined) this.write(chunk);
		this.writableEnded = true;
		this.emit("finish");
		this.emit("close");
		return this;
	}
	body(): Buffer {
		return Buffer.concat(this.chunks);
	}
}

const waitEnd = (res: MockRes) =>
	res.writableEnded ? Promise.resolve() : new Promise<void>((r) => res.once("finish", () => r()));

describe("ref/files media & PDF serving", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-files-test-"));
	const media = join(dir, "media");
	const outside = join(dir, "secret.pdf");
	const sampleMp4 = join(media, "sample.mp4");
	const samplePdf = join(media, "sample.pdf");
	const emptyFile = join(media, "empty.txt");
	const symlinkEscape = join(media, "escape.pdf");

	// Create media folder and fixtures (8 MiB MP4, 256 KiB PDF, 0 B text, symlink escape).
	mkdirSync(media, { recursive: true });
	writeFileSync(sampleMp4, Buffer.alloc(8 * 1024 * 1024, 0x41));
	writeFileSync(samplePdf, Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(256 * 1024, 0x20)]));
	writeFileSync(emptyFile, Buffer.alloc(0));
	writeFileSync(outside, Buffer.from("%PDF-1.7 secret"));
	symlinkSync(outside, symlinkEscape);

	after(() => rmSync(dir, { recursive: true, force: true }));

	it("short-circuits HEAD on 8 MiB video without piping bytes (full and Range)", async () => {
		const resFull = new MockRes();
		await handleFiles({ method: "HEAD", headers: {} }, resFull, new URL("http://localhost:4747/media/sample.mp4"), { media, send });
		await waitEnd(resFull);
		assert.equal(resFull.statusCode, 200);
		assert.equal(Number(resFull.headers["content-length"]), 8 * 1024 * 1024);
		assert.equal(resFull.body().length, 0);
		assert.ok(resFull.headers["etag"], "ETag header present");

		const resRange = new MockRes();
		await handleFiles(
			{ method: "HEAD", headers: { range: "bytes=0-65535" } },
			resRange,
			new URL("http://localhost:4747/media/sample.mp4"),
			{ media, send },
		);
		await waitEnd(resRange);
		assert.equal(resRange.statusCode, 206);
		assert.equal(resRange.headers["content-range"], `bytes 0-65535/${8 * 1024 * 1024}`);
		assert.equal(Number(resRange.headers["content-length"]), 65536);
		assert.equal(resRange.body().length, 0);
	});

	it("returns 304 Not Modified on If-None-Match and If-Modified-Since with zero bytes", async () => {
		const first = new MockRes();
		await handleFiles({ method: "GET", headers: {} }, first, new URL("http://localhost:4747/media/sample.pdf"), { media, send });
		await waitEnd(first);
		assert.equal(first.statusCode, 200);
		assert.equal(first.body().length, 256 * 1024 + 9);
		const etag = first.headers["etag"];
		const lastMod = first.headers["last-modified"];
		assert.ok(etag && lastMod);

		const byEtag = new MockRes();
		await handleFiles(
			{ method: "GET", headers: { "if-none-match": etag } },
			byEtag,
			new URL("http://localhost:4747/media/sample.pdf"),
			{ media, send },
		);
		await waitEnd(byEtag);
		assert.equal(byEtag.statusCode, 304);
		assert.equal(byEtag.body().length, 0);

		const byDate = new MockRes();
		await handleFiles(
			{ method: "GET", headers: { "if-modified-since": lastMod } },
			byDate,
			new URL("http://localhost:4747/media/sample.pdf"),
			{ media, send },
		);
		await waitEnd(byDate);
		assert.equal(byDate.statusCode, 304);
		assert.equal(byDate.body().length, 0);
	});

	it("honors If-Range matching vs stale validator and 416 on unsatisfiable ranges", async () => {
		const head = new MockRes();
		await handleFiles({ method: "HEAD", headers: {} }, head, new URL("http://localhost:4747/media/sample.pdf"), { media, send });
		const etag = head.headers["etag"];

		const matchRange = new MockRes();
		await handleFiles(
			{ method: "GET", headers: { range: "bytes=0-1023", "if-range": etag } },
			matchRange,
			new URL("http://localhost:4747/media/sample.pdf"),
			{ media, send },
		);
		await waitEnd(matchRange);
		assert.equal(matchRange.statusCode, 206);
		assert.equal(matchRange.body().length, 1024);

		const staleRange = new MockRes();
		await handleFiles(
			{ method: "GET", headers: { range: "bytes=0-1023", "if-range": '"stale-etag"' } },
			staleRange,
			new URL("http://localhost:4747/media/sample.pdf"),
			{ media, send },
		);
		await waitEnd(staleRange);
		assert.equal(staleRange.statusCode, 200);
		assert.equal(staleRange.body().length, 256 * 1024 + 9);

		const badRange = new MockRes();
		await handleFiles(
			{ method: "GET", headers: { range: "bytes=99999999-" } },
			badRange,
			new URL("http://localhost:4747/media/sample.pdf"),
			{ media, send },
		);
		assert.equal(badRange.statusCode, 416);
	});

	it("supports shared serveFile for artifact PDFs (HEAD, 206, 304, content-disposition) and 0-byte files", async () => {
		const st = await stat(samplePdf);
		const extra = { "content-disposition": 'inline; filename="sample.pdf"' };

		const hRes = new MockRes();
		await serveFile({ method: "HEAD", headers: {} }, hRes, send, samplePdf, st, "application/pdf", "no-cache", null, undefined, extra);
		assert.equal(hRes.statusCode, 200);
		assert.equal(hRes.body().length, 0);
		assert.equal(hRes.headers["content-disposition"], extra["content-disposition"]);

		const rRes = new MockRes();
		await serveFile(
			{ method: "GET", headers: { range: "bytes=0-7" } },
			rRes,
			send,
			samplePdf,
			st,
			"application/pdf",
			"no-cache",
			null,
			undefined,
			extra,
		);
		await waitEnd(rRes);
		assert.equal(rRes.statusCode, 206);
		assert.equal(rRes.body().toString(), "%PDF-1.7");

		const emptyRes = new MockRes();
		await handleFiles({ method: "GET", headers: {} }, emptyRes, new URL("http://localhost:4747/media/empty.txt"), { media, send });
		assert.equal(emptyRes.statusCode, 200);
		assert.equal(emptyRes.body().length, 0);
	});

	it("preserves access checks, compresses wasm, short-circuits send() HEAD, and exposes range/cache headers on embedServe", async () => {
		const traversal = new MockRes();
		await handleFiles({ method: "GET", headers: {} }, traversal, new URL("http://localhost:4747/media/..%2Fsecret.pdf"), { media, send });
		assert.equal(traversal.statusCode, 404);

		const sym = new MockRes();
		await handleFiles({ method: "GET", headers: {} }, sym, new URL("http://localhost:4747/media/escape.pdf"), { media, send });
		assert.equal(sym.statusCode, 404);

		const ssh = new MockRes();
		await handleFiles({ method: "GET", headers: {} }, ssh, new URL("http://localhost:4747/api/file?path=~/.ssh/id_rsa"), { media, send });
		assert.equal(ssh.statusCode, 403);

		assert.equal(COMPRESSIBLE.test("application/wasm"), true);
		const sendHead = new MockRes();
		send({ method: "HEAD", headers: { "accept-encoding": "gzip" } } as any, sendHead as any, { "content-type": "application/wasm" }, Buffer.alloc(4096, 1));
		assert.equal(sendHead.statusCode, 200);
		assert.equal(sendHead.headers["content-encoding"], "gzip");
		assert.ok(Number(sendHead.headers["content-length"]) > 0 && Number(sendHead.headers["content-length"]) < 4096);
		assert.equal(sendHead.body().length, 0);

		const embedRes = new MockRes();
		const handler = embedServe((req, res, url) => handleFiles(req, res, url, { media, send }));
		await handler(
			{ method: "HEAD", url: "/media/sample.pdf", headers: { origin: "http://localhost:4747" } } as any,
			embedRes as any,
		);
		assert.equal(embedRes.statusCode, 200);
		const expose = String(embedRes.headers["access-control-expose-headers"] ?? "");
		assert.match(expose, /accept-ranges/i);
		assert.match(expose, /content-range/i);
		assert.match(expose, /etag/i);
		assert.match(String(embedRes.headers["content-security-policy"] ?? ""), /sandbox/);
		assert.equal(embedRes.headers["x-content-type-options"], "nosniff");
	});
});
