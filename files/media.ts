// What the user attaches in the view. An image is shrunk and re-encoded by the view first (longest side 2048px, which also
// drops its EXIF, location included) and POSTed to /api/upload; it lands in the media folder as <timestamp>-<name>,
// served at /media/<name>, and the input the model gets carries it as image content after its text. Any other file
// (a deck, a PDF, a zip, …) is streamed directly to an O_EXCL file under its own sanitized name, and named to log by
// its path, for it to read with its tools; it never goes to the model as content.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { promisify } from "node:util";

const run = promisify(execFile);

export type MediaImageContent = { type: "image"; data: string; mimeType: string };
export type MediaImage = { src: string; content: MediaImageContent };
export type MediaFile = { src: string; path: string };
export type UploadDeps = {
	media: string;
	json: (req: IncomingMessage, res: ServerResponse, data: unknown) => void;
	maxFileBytes?: number;
	maxImageBytes?: number;
};

class UploadTooLargeError extends Error {
	constructor() {
		super("too large");
	}
}

// The log shell writes the media folder (~/.log/media, a mount of its own there: the folder itself
// can't be swapped, only what is in it). So a name the Mac reads there is opened O_NOFOLLOW and must be a regular file
// (a symlink planted there would otherwise hand the model any image on the Mac), and a file the Mac writes there is
// made O_EXCL (never through a planted symlink). Names here are flat (no "/"), so the last component is the only one.
export const readNoFollow = async (p: string, max = MAX_BYTES): Promise<Buffer> => {
	const fh = await open(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		const st = await fh.stat();
		if (!st.isFile()) throw new Error(`${p} is not a regular file`);
		if (st.size > max) throw new Error(`${p} is too large`);
		return await fh.readFile();
	} finally {
		await fh.close();
	}
};
// A new file in the media folder: O_EXCL (a symlink or file already at the name refuses it).
export const writeNew = (p: string, data: Buffer | Uint8Array | string) => writeFile(p, data, { flag: "wx" });

// Streams an upload directly to an O_EXCL/O_NOFOLLOW file (or discards when file is null for dryRun) without buffering
// up to FILE_BYTES in RAM. Removes any partial file on oversize, empty body, or aborted stream.
export const streamNew = async (req: Readable, file: string | null, limit = FILE_BYTES): Promise<number> => {
	const fh = file ? await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600) : null;
	let size = 0;
	let ok = false;
	try {
		for await (const chunk of req) {
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			size += buf.length;
			if (size > limit) {
				req.destroy();
				throw new UploadTooLargeError();
			}
			if (fh && buf.length > 0) await fh.write(buf);
		}
		ok = size > 0;
		return size;
	} finally {
		if (fh) await fh.close();
		if (file && !ok) await rm(file, { force: true }).catch(() => {});
	}
};

const MAX_BYTES = 20 * 1024 * 1024;
const FILE_BYTES = 512 * 1024 * 1024;
const EXT: Record<string, string> = {
	"image/jpeg": ".jpg",
	"image/png": ".png",
	"image/gif": ".gif",
	"image/webp": ".webp",
	"image/heic": ".heic",
	"image/heif": ".heif",
};
const MIME: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
// What the model takes as is; anything else (HEIC, when the browser couldn't decode it) is converted to JPEG here.
const MODEL_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const MEDIA_NAME = /^\/media\/([^/]+)$/;
// A file name as the media folder keeps it: <timestamp>-<rand>-<base>.<ext>, word characters, dots and dashes only.
const fileName = (path: string): string => {
	const s = path.split(/[\\/]/).pop() ?? "";
	const dot = s.lastIndexOf(".");
	const ext = dot > 0 ? s.slice(dot).toLowerCase().replace(/[^.\w]+/g, "").slice(0, 12) : "";
	return `${safeName(s, "file")}${ext.length > 1 ? ext : ""}`;
};

const safeName = (s: string, fallback = "image"): string =>
	(s || fallback)
		.replace(/\.[^.]*$/, "")
		.normalize("NFKD")
		.replace(/[^\w-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60) || fallback;

const raw = (req: Readable, limit = MAX_BYTES): Promise<Buffer> =>
	new Promise((resolve, reject) => {
		const parts: Buffer[] = [];
		let size = 0;
		req.on("data", (d: Buffer | string) => {
			const buf = Buffer.isBuffer(d) ? d : Buffer.from(d);
			size += buf.length;
			if (size > limit) {
				reject(new UploadTooLargeError());
				req.destroy();
			} else parts.push(buf);
		});
		req.on("end", () => resolve(Buffer.concat(parts)));
		req.on("error", reject);
	});

// Strips a JPEG's APP1 segments (EXIF and XMP, where a phone keeps the location).
export const stripExif = (buf: Buffer): Buffer => {
	if (buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
	const keep = [buf.subarray(0, 2)];
	let i = 2;
	while (i + 4 <= buf.length && buf[i] === 0xff) {
		const marker = buf[i + 1];
		if (marker === 0xda) break; // start of scan: the rest is image data
		const len = buf.readUInt16BE(i + 2);
		if (marker !== 0xe1) keep.push(buf.subarray(i, i + 2 + len));
		i += 2 + len;
	}
	keep.push(buf.subarray(i));
	return Buffer.concat(keep);
};

// An image the browser couldn't decode (HEIC on a desktop browser) goes through sips, macOS's own converter: JPEG,
// longest side at most 2048px, then without its EXIF.
const toJpeg = async (file: string): Promise<string> => {
	if (process.platform !== "darwin") throw new Error("HEIC/HEIF conversion requires macOS sips");
	const out = file.replace(/\.[^.]*$/, "") + ".jpg";
	// out is a new random name (handleUpload's stem): sips makes it; read back without following a link, then replaced
	// by a fresh O_EXCL file.
	await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "85", "-Z", "2048", file, "--out", out], { timeout: 30_000 });
	const jpeg = stripExif(await readNoFollow(out));
	await rm(out, { force: true });
	await writeNew(out, jpeg);
	if (out !== file) await rm(file, { force: true });
	return out;
};

// POST /api/upload: the body is the image or document, its type in content-type and its name in x-name. Answers { url, type }.
// With ?dryRun=1 it does everything but keep the file, so a test leaves nothing behind.
export async function handleUpload(req: IncomingMessage, res: ServerResponse, url: URL, { media, json, maxFileBytes = FILE_BYTES, maxImageBytes = MAX_BYTES }: UploadDeps): Promise<boolean> {
	if (url.pathname !== "/api/upload" || req.method !== "POST") return false;
	const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
	let given = "";
	try {
		given = decodeURIComponent(String(req.headers["x-name"] ?? ""));
	} catch {}
	const ext = EXT[type];
	const image = Boolean(ext);
	const stem = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-`;
	const name = stem + (image ? safeName(given) + ext : fileName(given));
	let file = join(media, name);
	const dryRun = Boolean(url.searchParams.get("dryRun"));

	if (!image) {
		const kind = type || "application/octet-stream";
		let size: number;
		try {
			size = await streamNew(req, dryRun ? null : file, maxFileBytes);
		} catch (e: unknown) {
			if (e instanceof UploadTooLargeError) {
				res.writeHead(413).end("too large");
				return true;
			}
			res.writeHead(400).end("upload interrupted");
			return true;
		}
		if (!size) {
			res.writeHead(400).end("empty");
			return true;
		}
		json(req, res, dryRun ? { url: `/media/${name}`, type: kind, size, dryRun: true } : { url: `/media/${name}`, type: kind, size });
		return true;
	}

	let data: Buffer;
	try {
		data = await raw(req, maxImageBytes);
	} catch {
		res.writeHead(413).end("too large");
		return true;
	}
	if (!data.length) {
		res.writeHead(400).end("empty");
		return true;
	}
	await writeNew(file, type === "image/jpeg" ? stripExif(data) : data);
	let mime = type;
	if (!MODEL_TYPES.has(type)) {
		try {
			file = await toJpeg(file);
			mime = "image/jpeg";
		} catch (e: unknown) {
			await rm(file, { force: true });
			const msg = e instanceof Error ? e.message : String(e);
			res.writeHead(415).end(`could not convert ${type}: ${msg}`);
			return true;
		}
	}
	const final = file.slice(media.length + 1);
	if (dryRun) {
		const size = (await readFile(file)).length;
		await rm(file, { force: true });
		json(req, res, { url: `/media/${final}`, type: mime, size, dryRun: true });
		return true;
	}
	json(req, res, { url: `/media/${final}`, type: mime });
	return true;
}

// The media URLs a send names, kept to images in the media folder that exist, in order, at most 10.
export async function imagesFor(list: unknown, media: string): Promise<MediaImage[]> {
	const out: MediaImage[] = [];
	for (const src of Array.isArray(list) ? list.slice(0, 10) : []) {
		const m = MEDIA_NAME.exec(String(src));
		if (!m) continue;
		let name: string;
		try {
			name = decodeURIComponent(m[1]);
		} catch {
			continue;
		}
		if (name.includes("/") || name.startsWith(".")) continue;
		const mimeType = MIME[name.slice(name.lastIndexOf(".")).toLowerCase()];
		if (!mimeType || !MODEL_TYPES.has(mimeType)) continue;
		try {
			const data = (await readNoFollow(join(media, name))).toString("base64");
			out.push({ src: `/media/${name}`, content: { type: "image", data, mimeType } });
		} catch {}
	}
	return out;
}

// The files a send names that are not images the model takes: media URLs that exist, as { src, path }, at most 10.
export async function filesFor(list: unknown, media: string): Promise<MediaFile[]> {
	const out: MediaFile[] = [];
	for (const src of Array.isArray(list) ? list.slice(0, 10) : []) {
		const m = MEDIA_NAME.exec(String(src));
		if (!m) continue;
		let name: string;
		try {
			name = decodeURIComponent(m[1]);
		} catch {
			continue;
		}
		const mimeType = MIME[name.slice(name.lastIndexOf(".")).toLowerCase()];
		if (name.includes("/") || name.startsWith(".") || (mimeType && MODEL_TYPES.has(mimeType))) continue;
		const path = join(media, name);
		try {
			if ((await lstat(path)).isFile()) out.push({ src: `/media/${name}`, path });
		} catch {}
	}
	return out;
}

// What the model reads for attached files: their paths after the text, to open with its tools.
export const withFiles = (text: string, files: MediaFile[]): string =>
	files.length ? `${text}\n\n[attached, read with your tools: ${files.map((d) => d.path).join(", ")}]` : text;

// The model's input: the stamped text, then each image. Plain text stays a string.
export const withImages = (text: string, images: MediaImage[]): string | Array<{ type: "text"; text: string } | MediaImageContent> =>
	images.length ? [{ type: "text", text }, ...images.map((i) => i.content)] : text;

// --- Scoped MCP attachment validation & content-addressed media store helpers ---
export const MCP_MAX_FILE = 2 * 1024 * 1024;
export const MCP_MAX_TOTAL = 4 * 1024 * 1024;
export const MCP_MAX_IMAGE_DIM = 8000;
export const MCP_ATTACHMENT_MIMES = [
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
	"application/pdf",
	"text/plain",
	"text/markdown",
	"text/csv",
	"application/json",
] as const;
export type McpAttachmentMime = (typeof MCP_ATTACHMENT_MIMES)[number];

const ATTACHMENT_EXT: Record<McpAttachmentMime, string> = {
	"image/png": ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif": ".gif",
	"application/pdf": ".pdf",
	"text/plain": ".txt",
	"text/markdown": ".md",
	"text/csv": ".csv",
	"application/json": ".json",
};

export const extForMime = (mimeType: McpAttachmentMime): string => ATTACHMENT_EXT[mimeType];

export class AttachmentError extends Error {
	readonly code: "attachment_invalid" | "attachment_too_large";
	constructor(code: "attachment_invalid" | "attachment_too_large", message?: string) {
		super(message ?? code);
		this.code = code;
	}
}

export type AttachmentMeta = {
	name: string;
	mimeType: McpAttachmentMime;
	bytes: number;
	sha256: string;
	sourceSha256?: string;
};

export type PreparedAttachment = {
	name: string;
	mimeType: McpAttachmentMime;
	bytes: number;
	sha256: string;
	sourceSha256?: string;
	isImage: boolean;
	data: Buffer;
};

export type StoredAttachment = {
	src: string;
	path: string;
	meta: AttachmentMeta;
	image?: MediaImage;
	doc?: MediaFile;
};

const sha256Hex = (buf: Buffer): string => createHash("sha256").update(buf).digest("hex");

function pngDims(buf: Buffer): [number, number] | null {
	if (buf.length < 24) return null;
	if (
		buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47 ||
		buf[4] !== 0x0d || buf[5] !== 0x0a || buf[6] !== 0x1a || buf[7] !== 0x0a
	) return null;
	if (buf.subarray(12, 16).toString("ascii") !== "IHDR") return null;
	return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

function gifDims(buf: Buffer): [number, number] | null {
	if (buf.length < 10) return null;
	const hdr = buf.subarray(0, 6).toString("ascii");
	if (hdr !== "GIF87a" && hdr !== "GIF89a") return null;
	return [buf.readUInt16LE(6), buf.readUInt16LE(8)];
}

function jpegDims(buf: Buffer): [number, number] | null {
	if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
	let i = 2;
	while (i + 4 <= buf.length) {
		while (i < buf.length && buf[i] !== 0xff) i++;
		while (i < buf.length && buf[i] === 0xff) i++;
		if (i >= buf.length) break;
		const marker = buf[i++];
		if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
		if (i + 2 > buf.length) break;
		const segLen = buf.readUInt16BE(i);
		if (segLen < 2 || i + segLen > buf.length) break;
		const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (isSof && segLen >= 7) {
			const h = buf.readUInt16BE(i + 3);
			const w = buf.readUInt16BE(i + 5);
			return [w, h];
		}
		i += segLen;
	}
	return null;
}

function webpDims(buf: Buffer): [number, number] | null {
	if (buf.length < 30) return null;
	if (buf.subarray(0, 4).toString("ascii") !== "RIFF" || buf.subarray(8, 12).toString("ascii") !== "WEBP") return null;
	const chunk = buf.subarray(12, 16).toString("ascii");
	if (chunk === "VP8X" && buf.length >= 30) {
		const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
		const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
		return [w, h];
	}
	if (chunk === "VP8L" && buf.length >= 25 && buf[20] === 0x2f) {
		const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
		const w = 1 + (((b1 & 0x3f) << 8) | b0);
		const h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
		return [w, h];
	}
	if (chunk === "VP8 " && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
		const w = buf.readUInt16LE(26) & 0x3fff;
		const h = buf.readUInt16LE(28) & 0x3fff;
		return [w, h];
	}
	return null;
}

function validateAttachmentContent(mimeType: McpAttachmentMime, buf: Buffer): void {
	if (mimeType === "image/png" || mimeType === "image/jpeg" || mimeType === "image/gif" || mimeType === "image/webp") {
		const dims =
			mimeType === "image/png" ? pngDims(buf)
			: mimeType === "image/jpeg" ? jpegDims(buf)
			: mimeType === "image/gif" ? gifDims(buf)
			: webpDims(buf);
		if (!dims || dims[0] <= 0 || dims[1] <= 0 || dims[0] > MCP_MAX_IMAGE_DIM || dims[1] > MCP_MAX_IMAGE_DIM) {
			throw new AttachmentError("attachment_invalid");
		}
		return;
	}
	if (mimeType === "application/pdf") {
		if (buf.length < 5 || buf.subarray(0, 5).toString("ascii") !== "%PDF-") {
			throw new AttachmentError("attachment_invalid");
		}
		return;
	}
	// Text / Markdown / CSV / JSON: fatal UTF-8, no NUL bytes, JSON must parse.
	if (buf.includes(0)) throw new AttachmentError("attachment_invalid");
	let decoded: string;
	try {
		decoded = new TextDecoder("utf-8", { fatal: true }).decode(buf);
	} catch {
		throw new AttachmentError("attachment_invalid");
	}
	if (mimeType === "application/json") {
		try {
			JSON.parse(decoded);
		} catch {
			throw new AttachmentError("attachment_invalid");
		}
	}
}

export function prepareInlineAttachment(input: { name: string; mimeType: McpAttachmentMime; data: string }): PreparedAttachment {
	if (!input.data || input.data !== input.data.trim() || /\s/.test(input.data)) {
		throw new AttachmentError("attachment_invalid");
	}
	const buf = Buffer.from(input.data, "base64");
	if (!buf.length || buf.toString("base64") !== input.data) {
		throw new AttachmentError("attachment_invalid");
	}
	if (buf.length > MCP_MAX_FILE) {
		throw new AttachmentError("attachment_too_large");
	}
	validateAttachmentContent(input.mimeType, buf);
	const sourceSha256 = sha256Hex(buf);
	const stored = input.mimeType === "image/jpeg" ? stripExif(buf) : buf;
	if (stored.length > MCP_MAX_FILE) {
		throw new AttachmentError("attachment_too_large");
	}
	const sha256 = sha256Hex(stored);
	return {
		name: input.name,
		mimeType: input.mimeType,
		bytes: stored.length,
		sha256,
		...(sourceSha256 !== sha256 && { sourceSha256 }),
		isImage: MODEL_TYPES.has(input.mimeType),
		data: stored,
	};
}

function buildStoredAttachment(mediaDir: string, meta: AttachmentMeta, buf: Buffer): StoredAttachment {
	const file = `${meta.sha256}${extForMime(meta.mimeType)}`;
	const path = join(mediaDir, file);
	const src = `/media/${file}`;
	if (MODEL_TYPES.has(meta.mimeType)) {
		return { src, path, meta, image: { src, content: { type: "image", data: buf.toString("base64"), mimeType: meta.mimeType } } };
	}
	return { src, path, meta, doc: { src, path } };
}

export async function storePreparedAttachment(mediaDir: string, prepared: PreparedAttachment): Promise<StoredAttachment> {
	await mkdir(mediaDir, { recursive: true });
	const file = `${prepared.sha256}${extForMime(prepared.mimeType)}`;
	const dest = join(mediaDir, file);
	// Atomic non-overwriting publish: write complete bytes to an O_EXCL temp file, then hard-link to dest.
	// Prevents partial-file races on duplicate inline items and crash-poisoned content-addressed hashes.
	const tmp = join(mediaDir, `.tmp-${process.pid}-${randomBytes(8).toString("hex")}`);
	try {
		await writeFile(tmp, prepared.data, { flag: "wx", mode: 0o600 });
		try {
			await link(tmp, dest);
		} catch (err: any) {
			if (err?.code !== "EEXIST") throw err;
			let existing: Buffer;
			try {
				existing = await readNoFollow(dest, MCP_MAX_FILE);
			} catch {
				console.warn("mcp media unreadable/symlink", prepared.sha256);
				throw Error("Unavailable");
			}
			if (sha256Hex(existing) !== prepared.sha256) {
				console.warn("mcp media hash mismatch", prepared.sha256);
				throw Error("Unavailable");
			}
		}
	} finally {
		await rm(tmp, { force: true }).catch(() => {});
	}
	const meta: AttachmentMeta = {
		name: prepared.name,
		mimeType: prepared.mimeType,
		bytes: prepared.bytes,
		sha256: prepared.sha256,
		...(prepared.sourceSha256 && { sourceSha256: prepared.sourceSha256 }),
	};
	return buildStoredAttachment(mediaDir, meta, prepared.data);
}

export async function readStoredAttachmentBytes(mediaDir: string, meta: AttachmentMeta): Promise<Buffer> {
	if (!/^[a-f0-9]{64}$/.test(meta.sha256)) throw Error("Unavailable");
	const file = `${meta.sha256}${extForMime(meta.mimeType)}`;
	const dest = join(mediaDir, file);
	let existing: Buffer;
	try {
		existing = await readNoFollow(dest, MCP_MAX_FILE);
	} catch {
		console.warn("mcp media missing/symlink", meta.sha256);
		throw Error("Unavailable");
	}
	if (sha256Hex(existing) !== meta.sha256) {
		console.warn("mcp media corrupt", meta.sha256);
		throw Error("Unavailable");
	}
	return existing;
}

export async function loadStoredAttachment(mediaDir: string, meta: AttachmentMeta): Promise<StoredAttachment> {
	const existing = await readStoredAttachmentBytes(mediaDir, meta);
	return buildStoredAttachment(mediaDir, { ...meta, bytes: existing.length }, existing);
}
