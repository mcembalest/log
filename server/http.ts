import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { brotliCompress, brotliCompressSync, constants as zlib, gzip, gzipSync } from "node:zlib";
import { basename, join } from "node:path";
import { instanceScript } from "./organs.ts";

export const TYPES: Record<string, string> = {
	".html": "text/html",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".css": "text/css",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
	".wasm": "application/wasm",
	".png": "image/png",
	".webmanifest": "application/manifest+json",
};

export const buildId = (dist: string): string | undefined => {
	try {
		return readFileSync(join(dist, "index.html"), "utf8").match(/assets\/(index-[^"]+\.js)/)?.[1];
	} catch {}
};

export const COMPRESSIBLE = /^(text\/|application\/(json|manifest\+json|wasm)|image\/svg\+xml)/;
type Encoding = "br" | "gzip";
const encoding = (req: IncomingMessage): Encoding | undefined => {
	const accept = String(req.headers["accept-encoding"] ?? "");
	return /\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : undefined;
};
const brotliOptions = { params: { [zlib.BROTLI_PARAM_QUALITY]: 5 } };
const compress = (data: Buffer, enc: Encoding) =>
	enc === "br" ? brotliCompressSync(data, brotliOptions) : gzipSync(data);
const encodeAsset = (data: Buffer, enc: Encoding) => new Promise<Buffer>((resolve, reject) => {
	const done = (error: Error | null, bytes: Buffer) => error ? reject(error) : resolve(bytes);
	if (enc === "br") brotliCompress(data, brotliOptions, done);
	else gzip(data, done);
});
// `cache` (a built file's entry) keeps the compressed bytes for next time.
export const send = (
	req: IncomingMessage,
	res: ServerResponse,
	headers: Record<string, string>,
	data: Buffer,
	cache?: Partial<Record<Encoding, Buffer | Promise<Buffer>>>,
): void => {
	const compressible = COMPRESSIBLE.test(headers["content-type"] ?? "");
	const enc = compressible && data.length > 1024 ? encoding(req) : undefined;
	if (compressible) headers = { ...headers, vary: "accept-encoding" };
	const finish = (bytes: Buffer, encoded?: Encoding) => {
		if (res.destroyed) return;
		res.writeHead(200, { ...headers, ...(encoded && { "content-encoding": encoded }), "content-length": bytes.length });
		res.end(req.method === "HEAD" ? undefined : bytes);
	};
	if (!enc) return finish(data);
	if (!cache) return finish(compress(data, enc), enc);
	// Share a cold asset's work across clients. A failed encoding can retry on the next request.
	const pending = cache[enc] ??= encodeAsset(data, enc);
	Promise.resolve(pending).then(bytes => finish(bytes, enc), () => {
		if (cache[enc] === pending) delete cache[enc];
		finish(data);
	});
};
export const json = (req: IncomingMessage, res: ServerResponse, value: unknown): void =>
	send(req, res, { "content-type": "application/json" }, Buffer.from(JSON.stringify(value)));
// A built file's bytes; index.html carries this instance's organ threads and time zone (organs.ts) as window.__log.
export const readBuilt = async (file: string): Promise<Buffer> =>
	basename(file) === "index.html" ? Buffer.from(String(await readFile(file)).replace("</head>", `${instanceScript()}</head>`)) : readFile(file);

export const body = (req: IncomingMessage): Promise<string> =>
	new Promise((resolve) => {
		let s = "";
		req.on("data", (d: Buffer | string) => (s += d));
		req.on("end", () => resolve(s));
	});
