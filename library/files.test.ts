// Regression tests for library/files.ts, server/http.ts, and server/origin.ts media/PDF serving.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import { pdfTail } from "../files/pdftail.ts";
import { handleFiles, MAX_OPEN_VIDEO_RANGE, serveFile } from "./files.ts";
import { COMPRESSIBLE, send } from "../server/http.ts";
import { embedServe } from "../server/origin.ts";
import { createPdfScheduler } from "../web/src/lib/pdfSchedule.ts";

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

describe("library/files media & PDF serving", () => {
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

	it("caps open-ended video ranges to 2 MiB while preserving explicit ranges, downloads, and non-video ranges", async () => {
		const openVideo = new MockRes();
		await handleFiles(
			{ method: "GET", headers: { range: "bytes=0-" } },
			openVideo,
			new URL("http://localhost:4747/media/sample.mp4"),
			{ media, send },
		);
		await waitEnd(openVideo);
		assert.equal(openVideo.statusCode, 206);
		assert.equal(openVideo.headers["content-range"], `bytes 0-${MAX_OPEN_VIDEO_RANGE - 1}/${8 * 1024 * 1024}`);
		assert.equal(Number(openVideo.headers["content-length"]), MAX_OPEN_VIDEO_RANGE);
		assert.equal(openVideo.body().length, MAX_OPEN_VIDEO_RANGE);

		const explicitVideo = new MockRes();
		await handleFiles(
			{ method: "GET", headers: { range: "bytes=0-3145727" } },
			explicitVideo,
			new URL("http://localhost:4747/media/sample.mp4"),
			{ media, send },
		);
		await waitEnd(explicitVideo);
		assert.equal(explicitVideo.statusCode, 206);
		assert.equal(explicitVideo.body().length, 3 * 1024 * 1024);

		const st = await stat(sampleMp4);
		const downloadVideo = new MockRes();
		await serveFile(
			{ method: "GET", headers: { range: "bytes=0-" } },
			downloadVideo,
			send,
			sampleMp4,
			st,
			"video/mp4",
			"no-cache",
			null,
			undefined,
			{ "content-disposition": 'attachment; filename="sample.mp4"' },
		);
		await waitEnd(downloadVideo);
		assert.equal(downloadVideo.statusCode, 206);
		assert.equal(downloadVideo.body().length, 8 * 1024 * 1024);

		const openPdf = new MockRes();
		await handleFiles(
			{ method: "GET", headers: { range: "bytes=0-" } },
			openPdf,
			new URL("http://localhost:4747/media/sample.pdf"),
			{ media, send },
		);
		await waitEnd(openPdf);
		assert.equal(openPdf.statusCode, 206);
		assert.equal(openPdf.body().length, 256 * 1024 + 9);
	});

	it("builds incremental XRef-stream tails for PDF 1.5 nested page trees (plain and PNG-Up predictor) and skips encrypted PDFs", async () => {
		const buildPdf15 = (path: string, { pngUp = false, encrypted = false } = {}) => {
			const parts: Buffer[] = [Buffer.from("%PDF-1.5\n%\xe2\xe3\xcf\xd3\n", "latin1")];
			let pos = parts[0].length;
			const offsets = new Map<number, number>();
			const addObj = (num: number, body: string) => {
				offsets.set(num, pos);
				const chunk = Buffer.from(`${num} 0 obj\n${body}\nendobj\n`, "latin1");
				parts.push(chunk);
				pos += chunk.length;
			};
			addObj(1, "<< /Type /Catalog /Pages 2 0 R >>");
			// 2 branches x 10 pages = 20 pages (>= MIN_PAGES=16)
			const branches = [3, 4];
			const branchKids: Record<number, number[]> = { 3: [], 4: [] };
			let nextNum = 5;
			for (let i = 0; i < 20; i++) {
				const b = branches[Math.floor(i / 10)];
				const pg = nextNum++;
				branchKids[b].push(pg);
				addObj(pg, `<< /Type /Page /Parent ${b} 0 R /MediaBox [0 0 612 792] >>`);
			}
			for (const b of branches) {
				addObj(b, `<< /Type /Pages /Parent 2 0 R /Kids [${branchKids[b].map((n) => `${n} 0 R`).join(" ")}] /Count ${branchKids[b].length} >>`);
			}
			addObj(2, `<< /Type /Pages /Kids [${branches.map((b) => `${b} 0 R`).join(" ")}] /Count 20 >>`);

			const xrefNum = nextNum;
			const xrefPos = pos;
			offsets.set(xrefNum, xrefPos);
			const total = xrefNum + 1;
			const rowWidth = 6; // /W [1 4 1]
			const raw = Buffer.alloc(total * rowWidth);
			raw[0] = 0;
			raw[5] = 255;
			for (let n = 1; n < total; n++) {
				raw[n * rowWidth] = 1;
				raw.writeUInt32BE(offsets.get(n)!, n * rowWidth + 1);
				raw[n * rowWidth + 5] = 0;
			}
			let streamPayload = raw;
			let parms = "";
			if (pngUp) {
				const enc = Buffer.alloc(total * (rowWidth + 1));
				for (let r = 0; r < total; r++) {
					enc[r * (rowWidth + 1)] = 2; // PNG Up filter
					for (let c = 0; c < rowWidth; c++) {
						const cur = raw[r * rowWidth + c];
						const up = r > 0 ? raw[(r - 1) * rowWidth + c] : 0;
						enc[r * (rowWidth + 1) + 1 + c] = (cur - up) & 0xff;
					}
				}
				streamPayload = enc;
				parms = " /DecodeParms << /Predictor 12 /Columns 6 >>";
			}
			const comp = deflateSync(streamPayload);
			const encField = encrypted ? " /Encrypt 99 0 R" : "";
			const head = `${xrefNum} 0 obj\n<< /Type /XRef /Size ${total} /Root 1 0 R${encField} /W [1 4 1] /Filter /FlateDecode${parms} /Length ${comp.length} >>\nstream\n`;
			const foot = `\nendstream\nendobj\nstartxref\n${xrefPos}\n%%EOF\n`;
			parts.push(Buffer.from(head, "latin1"), comp, Buffer.from(foot, "latin1"));
			const full = Buffer.concat(parts);
			writeFileSync(path, full);
			return { size: full.length, xrefPos, total };
		};

		const plainPath = join(dir, "nested-xrefstm.pdf");
		const plain = buildPdf15(plainPath);
		const plainTail = await pdfTail(plainPath, plain.size);
		assert.ok(plainTail, "builds tail for PDF 1.5 nested /Pages with XRef stream");
		const plainText = plainTail.toString("latin1");
		assert.match(plainText, /\/Type \/XRef/);
		assert.match(plainText, new RegExp(`/Prev ${plain.xrefPos}\\b`));
		assert.match(plainText, new RegExp(`/Size ${plain.total + 1}\\b`));
		assert.equal((plainText.match(/\/Type \/Page\b/g) ?? []).length, 20);
		assert.equal((plainText.match(/\/Type \/Pages\b/g) ?? []).length, 2);

		const pngPath = join(dir, "nested-xrefstm-png.pdf");
		const png = buildPdf15(pngPath, { pngUp: true });
		const pngTail = await pdfTail(pngPath, png.size);
		assert.ok(pngTail, "decodes PNG Up predictor XRef stream");
		assert.equal((pngTail.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length, 20);

		const encPath = join(dir, "encrypted-xrefstm.pdf");
		const enc = buildPdf15(encPath, { encrypted: true });
		assert.equal(await pdfTail(encPath, enc.size), null, "refuses encrypted PDF");
	});

	it("defers abandoned PDF scroll pages, prioritizes center pages, caps concurrency, and cleans up on eviction", () => {
		const started: number[] = [];
		const canceled: number[] = [];
		const cleaned: number[] = [];
		const completions = new Map<number, () => void>();
		let centerPage = 1;
		let timers: { id: number; fn: () => void }[] = [];
		let nextTimer = 1;

		const sched = createPdfScheduler({
			settleMs: 80,
			maxConcurrent: 2,
			distance: (p) => Math.abs(p - centerPage),
			start: (p, done) => {
				started.push(p);
				completions.set(p, done);
				return {
					cancel: () => canceled.push(p),
					cleanup: () => cleaned.push(p),
				};
			},
			evict: (_p, handle) => {
				handle?.cancel();
				handle?.cleanup?.();
			},
			setTimer: (fn) => {
				const id = nextTimer++;
				timers.push({ id, fn });
				return id as unknown as ReturnType<typeof setTimeout>;
			},
			clearTimer: (id) => {
				timers = timers.filter((t) => t.id !== (id as unknown as number));
			},
		});

		// Rapid flick across pages 1..55: each intermediate page enters and exits while scrolling.
		for (let p = 1; p <= 55; p++) {
			sched.onScroll();
			sched.setVisible(p, true);
			sched.setVisible(p, false);
		}
		assert.equal(started.length, 0, "zero abandoned intermediate pages started during rapid flick");

		// Stop at page 60 (pages 59, 60, 61 visible; 60 is viewport center).
		centerPage = 60;
		sched.onScroll();
		sched.setVisible(59, true);
		sched.setVisible(60, true);
		sched.setVisible(61, true);
		assert.equal(started.length, 0, "still waiting for settle timer");
		assert.equal(timers.length, 1);

		// Fire settle timer: maxConcurrent=2, page 60 (center) starts first!
		const run = timers.shift()!;
		run.fn();
		assert.equal(started.length, 2);
		assert.equal(started[0], 60, "viewport-center page prioritized first");
		assert.equal(sched.stats().inFlight, 2);

		// Completing one starts the 3rd visible page (59/61).
		completions.get(60)!();
		assert.equal(started.length, 3);

		// Evicting pages 59..61 cancels and invokes cleanup() and frees concurrency slots.
		sched.setVisible(60, false);
		assert.ok(canceled.includes(60));
		assert.ok(cleaned.includes(60));
		sched.setVisible(59, false);
		sched.setVisible(61, false);

		// Programmatic jump via settleNow() renders immediately even if scroll debounce was armed.
		centerPage = 90;
		sched.onScroll();
		sched.setVisible(90, true);
		sched.settleNow();
		assert.ok(started.includes(90));

		sched.dispose();
		assert.equal(sched.stats().drawn, 0);
	});
});
