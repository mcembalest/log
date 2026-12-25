// A PDF's page dictionaries, copied to its end, for the reader. pdf.js opens a document by fetching page dictionaries
// from the page tree; when they sit interleaved beside page images across a large file, first paint and random seeks
// stall behind dozens of sequential range round trips. Appended as an incremental update (the same objects, a new xref
// table or PDF 1.5 XRef stream pointing at the copies, /Prev to the old one), they sit together in a few KB at the end.
// Supports plain ASCII xref tables and PDF 1.5+ XRef streams (uncompressed or FlateDecode, optional PNG predictor), and
// both flat and nested /Pages trees. Encrypted PDFs, hybrid /XRefStm, or page/tree dicts inside object streams return
// null and are served as-is.
import { open, type FileHandle } from "node:fs/promises";
import type { Stats } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";

const MIN_PAGES = 16; // below this the walk is cheap anyway
const MAX_TAIL = 4 * 1024 * 1024;
const MAX_TREE_DEPTH = 32;

const latin = (b: Buffer) => b.toString("latin1");

async function readAt(fh: FileHandle, pos: number, len: number): Promise<Buffer> {
	if (pos < 0 || len <= 0) return Buffer.alloc(0);
	const buf = Buffer.alloc(len);
	const { bytesRead } = await fh.read(buf, 0, len, pos);
	return buf.subarray(0, bytesRead);
}

type XRefSection = {
	kind: "table" | "stream";
	entries: Map<number, [number, number]>;
	trailer: string;
};

// The ASCII xref table at pos: { kind: "table", entries: Map(num -> [offset, gen]), trailer: text }, or null.
async function readTable(fh: FileHandle, pos: number, size: number): Promise<XRefSection | null> {
	let text = "";
	for (let len = 64 * 1024; ; len *= 4) {
		text = latin(await readAt(fh, pos, Math.min(len, size - pos)));
		if (!text.startsWith("xref")) return null;
		const t = text.indexOf("trailer");
		if (t >= 0 && text.indexOf(">>", t) >= 0) break;
		if (pos + len >= size) return null;
	}
	const t = text.indexOf("trailer");
	const end = text.indexOf("startxref", t);
	const trailer = text.slice(t + 7, end < 0 ? undefined : end);
	const entries = new Map<number, [number, number]>();
	const lines = text.slice(4, t).split(/\r\n|\r|\n/);
	let num = 0;
	for (const raw of lines) {
		const line = raw.trim();
		if (!line) continue;
		let m = /^(\d+)\s+(\d+)$/.exec(line);
		if (m) {
			num = Number(m[1]);
			continue;
		}
		m = /^(\d{10})\s+(\d{5})\s+([nf])$/.exec(line);
		if (!m) return null;
		if (m[3] === "n") entries.set(num, [Number(m[1]), Number(m[2])]);
		num++;
	}
	return { kind: "table", entries, trailer };
}

function paeth(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

// Undo PNG row filters (Predictor 10..15, Colors=1, BitsPerComponent=8, Columns=rowWidth).
function unfilterPng(data: Buffer, cols: number): Buffer | null {
	const stride = cols + 1;
	if (cols <= 0 || data.length % stride !== 0) return null;
	const rows = data.length / stride;
	const out = Buffer.alloc(rows * cols);
	for (let r = 0; r < rows; r++) {
		const filter = data[r * stride];
		const src = r * stride + 1;
		const dst = r * cols;
		const prev = (r - 1) * cols;
		for (let c = 0; c < cols; c++) {
			const raw = data[src + c];
			const left = c > 0 ? out[dst + c - 1] : 0;
			const up = r > 0 ? out[prev + c] : 0;
			const upLeft = r > 0 && c > 0 ? out[prev + c - 1] : 0;
			if (filter === 0) out[dst + c] = raw;
			else if (filter === 1) out[dst + c] = (raw + left) & 0xff;
			else if (filter === 2) out[dst + c] = (raw + up) & 0xff;
			else if (filter === 3) out[dst + c] = (raw + ((left + up) >> 1)) & 0xff;
			else if (filter === 4) out[dst + c] = (raw + paeth(left, up, upLeft)) & 0xff;
			else return null;
		}
	}
	return out;
}

function readUintBE(buf: Buffer, off: number, width: number): number {
	let v = 0;
	for (let i = 0; i < width; i++) v = v * 256 + buf[off + i];
	return v;
}

// A PDF 1.5+ XRef stream object at pos: { kind: "stream", entries, trailer }, or null.
async function readXRefStream(fh: FileHandle, pos: number, size: number): Promise<XRefSection | null> {
	const headBuf = await readAt(fh, pos, Math.min(4096, size - pos));
	const head = latin(headBuf);
	if (!/^\d+\s+\d+\s+obj\b/.test(head)) return null;
	const sIdx = head.indexOf("stream");
	if (sIdx < 0) return null;
	const dict = head.slice(0, sIdx);
	if (!/\/Type\s*\/XRef\b/.test(dict)) return null;
	if (/\/Encrypt\b/.test(dict)) return null;
	const lenM = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
	const sizeM = /\/Size\s+(\d+)/.exec(dict);
	const wM = /\/W\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(dict);
	if (!lenM || !sizeM || !wM) return null;
	const streamLen = Number(lenM[1]);
	const totalSize = Number(sizeM[1]);
	const w0 = Number(wM[1]);
	const w1 = Number(wM[2]);
	const w2 = Number(wM[3]);
	const rowWidth = w0 + w1 + w2;
	if (rowWidth <= 0 || w1 > 6 || w2 > 4 || streamLen > MAX_TAIL) return null;

	// Stream bytes start right after "stream\r\n" or "stream\n"
	let dataOff = sIdx + 6;
	if (headBuf[dataOff] === 0x0d && headBuf[dataOff + 1] === 0x0a) dataOff += 2;
	else if (headBuf[dataOff] === 0x0a) dataOff += 1;
	else return null;
	if (pos + dataOff + streamLen > size) return null;

	let raw = await readAt(fh, pos + dataOff, streamLen);
	if (raw.length !== streamLen) return null;

	const filterM = /\/Filter\s*(\/[\w]+|\[[^\]]*\])/.exec(dict);
	if (filterM) {
		const f = filterM[1].replace(/[\[\]\s]/g, "");
		if (f !== "/FlateDecode") return null;
		try {
			raw = inflateSync(raw);
		} catch {
			return null;
		}
	}

	const parmsM = /\/DecodeParms\s*<<([^>]*)>>/.exec(dict);
	if (parmsM) {
		const p = parmsM[1];
		const pred = Number(/\/Predictor\s+(\d+)/.exec(p)?.[1] ?? 1);
		const colors = Number(/\/Colors\s+(\d+)/.exec(p)?.[1] ?? 1);
		const bpc = Number(/\/BitsPerComponent\s+(\d+)/.exec(p)?.[1] ?? 8);
		const cols = Number(/\/Columns\s+(\d+)/.exec(p)?.[1] ?? rowWidth);
		if (colors !== 1 || bpc !== 8) return null;
		if (pred >= 10 && pred <= 15) {
			const unfiltered = unfilterPng(raw, cols);
			if (!unfiltered) return null;
			raw = unfiltered;
		} else if (pred !== 1) {
			return null;
		}
	}

	const indexM = /\/Index\s*\[([^\]]*)\]/.exec(dict);
	const pairs: [number, number][] = [];
	if (indexM) {
		const nums = [...indexM[1].matchAll(/\d+/g)].map((m) => Number(m[0]));
		if (nums.length === 0 || nums.length % 2 !== 0) return null;
		for (let i = 0; i < nums.length; i += 2) pairs.push([nums[i], nums[i + 1]]);
	} else {
		pairs.push([0, totalSize]);
	}

	const entries = new Map<number, [number, number]>();
	let off = 0;
	for (const [first, count] of pairs) {
		for (let i = 0; i < count; i++) {
			if (off + rowWidth > raw.length) return null;
			const type = w0 === 0 ? 1 : readUintBE(raw, off, w0);
			const f2 = w1 === 0 ? 0 : readUintBE(raw, off + w0, w1);
			const f3 = w2 === 0 ? 0 : readUintBE(raw, off + w0 + w1, w2);
			off += rowWidth;
			if (type === 1) entries.set(first + i, [f2, f3]);
		}
	}
	return { kind: "stream", entries, trailer: dict };
}

// "n g obj ... endobj" at offset, as text, when it is a plain object (no stream).
async function readObject(fh: FileHandle, at: number, num: number, gen: number, size: number): Promise<string | null> {
	for (let len = 8192; len <= 1024 * 1024; len *= 4) {
		const text = latin(await readAt(fh, at, Math.min(len, size - at)));
		if (!new RegExp(`^${num}\\s+${gen}\\s+obj\\b`).test(text)) return null;
		const e = text.indexOf("endobj");
		if (e >= 0) {
			const body = text.slice(0, e + 6);
			return /\bstream\b/.test(body) ? null : body;
		}
		if (at + len >= size) return null;
	}
	return null;
}

function buildXRefStream(
	offsets: [number, number, number][],
	origSize: number,
	xrefAt: number,
	root: [number, number],
	info: string | null,
	id: string | null,
	prevStart: number,
): Buffer {
	const xrefObjNum = origSize;
	const all: [number, number, number][] = [...offsets, [xrefObjNum, xrefAt, 0] as [number, number, number]].sort((a, b) => a[0] - b[0]);
	const index: number[] = [];
	const rows = Buffer.alloc(all.length * 7); // /W [1 4 2]
	let rOff = 0;
	for (let i = 0; i < all.length; ) {
		let j = i;
		while (j + 1 < all.length && all[j + 1][0] === all[j][0] + 1) j++;
		index.push(all[i][0], j - i + 1);
		for (let k = i; k <= j; k++) {
			rows[rOff] = 1;
			rows.writeUInt32BE(all[k][1], rOff + 1);
			rows.writeUInt16BE(all[k][2], rOff + 5);
			rOff += 7;
		}
		i = j + 1;
	}
	const comp = deflateSync(rows);
	const head =
		`${xrefObjNum} 0 obj\n<< /Type /XRef /Size ${origSize + 1} /Root ${root[0]} ${root[1]} R` +
		`${info ? " " + info : ""}${id ? " " + id : ""} /Prev ${prevStart} /Index [${index.join(" ")}] /W [1 4 2] /Filter /FlateDecode /Length ${comp.length} >>\nstream\n`;
	const foot = `\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`;
	return Buffer.concat([Buffer.from(head, "latin1"), comp, Buffer.from(foot, "latin1")]);
}

export async function pdfTail(real: string, size: number): Promise<Buffer | null> {
	const fh = await open(real, "r");
	try {
		const end = latin(await readAt(fh, Math.max(0, size - 1024), Math.min(1024, size)));
		const sx = [...end.matchAll(/startxref\s+(\d+)/g)].at(-1);
		if (!sx) return null;
		const start = Number(sx[1]);
		// Newest section first; an older one never overrides a newer entry.
		const entries = new Map<number, [number, number]>();
		let trailer: string | undefined;
		let primaryKind: "table" | "stream" | undefined;
		const seen = new Set<number>();
		for (let pos: number | undefined = start; pos !== undefined; ) {
			if (seen.has(pos) || pos >= size) return null;
			seen.add(pos);
			const section = (await readTable(fh, pos, size)) ?? (await readXRefStream(fh, pos, size));
			if (!section) return null;
			if (/\/(Encrypt|XRefStm)\b/.test(section.trailer)) return null;
			primaryKind ??= section.kind;
			trailer ??= section.trailer;
			for (const [k, v] of section.entries) if (!entries.has(k)) entries.set(k, v);
			const prev = /\/Prev\s+(\d+)/.exec(section.trailer);
			pos = prev ? Number(prev[1]) : undefined;
		}
		if (!trailer || !primaryKind) return null;
		const ref = (re: RegExp, text: string): [number, number] | null => {
			const m = re.exec(text);
			return m ? [Number(m[1]), Number(m[2])] : null;
		};
		const get = async ([num, gen]: [number, number]) => {
			const e = entries.get(num);
			return e && e[1] === gen ? readObject(fh, e[0], num, gen, size) : null;
		};
		const root = ref(/\/Root\s+(\d+)\s+(\d+)\s+R/, trailer);
		const sizeM = /\/Size\s+(\d+)/.exec(trailer);
		if (!root || !sizeM) return null;
		const origSize = Number(sizeM[1]);
		const catalog = await get(root);
		const pagesRef = catalog && ref(/\/Pages\s+(\d+)\s+(\d+)\s+R/, catalog);
		if (!pagesRef) return null;

		// Walk the /Pages tree (flat or nested), collecting every /Pages node and /Page leaf.
		const collected = new Map<number, { gen: number; obj: string }>();
		const visited = new Set<number>();
		let pageCount = 0;
		let total = 0;
		const walk = async (nodeRef: [number, number], depth: number): Promise<boolean> => {
			if (depth > MAX_TREE_DEPTH || visited.has(nodeRef[0])) return false;
			visited.add(nodeRef[0]);
			const obj = await get(nodeRef);
			if (!obj) return false;
			const kidsM = /\/Kids\s*\[([^\]]*)\]/.exec(obj);
			if (kidsM) {
				if (!/\/Type\s*\/Pages(?![a-zA-Z])/.test(obj)) return false;
				// Include intermediate /Pages nodes too (skip root /Pages if flat, or include all so tree walks stay local)
				if (depth > 0) {
					collected.set(nodeRef[0], { gen: nodeRef[1], obj });
					total += obj.length + 1;
					if (total > MAX_TAIL) return false;
				}
				const kids = [...kidsM[1].matchAll(/(\d+)\s+(\d+)\s+R/g)].map((m): [number, number] => [Number(m[1]), Number(m[2])]);
				for (const kid of kids) {
					if (!(await walk(kid, depth + 1))) return false;
				}
				return true;
			}
			if (!/\/Type\s*\/Page(?![a-zA-Z])/.test(obj)) return false;
			pageCount++;
			collected.set(nodeRef[0], { gen: nodeRef[1], obj });
			total += obj.length + 1;
			return total <= MAX_TAIL;
		};
		if (!(await walk(pagesRef, 0)) || pageCount < MIN_PAGES) return null;

		const parts: Buffer[] = [Buffer.from("\n", "latin1")];
		let at = size + 1;
		const offsets: [number, number, number][] = [];
		for (const [num, { gen, obj }] of collected) {
			offsets.push([num, at, gen]);
			const chunk = Buffer.from(obj + "\n", "latin1");
			parts.push(chunk);
			at += chunk.length;
		}
		if (at > 0xffffffff) return null; // 4-byte offset limit for XRef stream

		const info = /\/Info\s+\d+\s+\d+\s+R/.exec(trailer)?.[0] ?? null;
		const id = /\/ID\s*\[[^\]]*\]/.exec(trailer)?.[0] ?? null;
		if (primaryKind === "stream") {
			parts.push(buildXRefStream(offsets, origSize, at, root, info, id, start));
			return Buffer.concat(parts);
		}
		// Classic ASCII xref section: one subsection per run of consecutive object numbers.
		offsets.sort((a, b) => a[0] - b[0]);
		const xref = ["xref\n"];
		for (let i = 0; i < offsets.length; ) {
			let j = i;
			while (j + 1 < offsets.length && offsets[j + 1][0] === offsets[j][0] + 1) j++;
			xref.push(`${offsets[i][0]} ${j - i + 1}\n`);
			for (let k = i; k <= j; k++) xref.push(`${String(offsets[k][1]).padStart(10, "0")} ${String(offsets[k][2]).padStart(5, "0")} n\r\n`);
			i = j + 1;
		}
		const tr = `trailer\n<< /Size ${origSize} /Root ${root[0]} ${root[1]} R${info ? " " + info : ""}${id ? " " + id : ""} /Prev ${start} >>\n`;
		parts.push(Buffer.from([...xref, tr, `startxref\n${at}\n%%EOF\n`].join(""), "latin1"));
		return Buffer.concat(parts);
	} finally {
		await fh.close();
	}
}

// Cached by path, size and time, so the work is done once per file version.
const cache = new Map<string, Promise<Buffer | null>>();
export function cachedPdfTail(real: string, st: Stats): Promise<Buffer | null> {
	const key = `${real}\0${st.size}\0${st.mtimeMs}`;
	let p = cache.get(key);
	if (!p) {
		p = pdfTail(real, st.size).catch(() => null);
		if (cache.size > 200) cache.clear();
		cache.set(key, p);
	}
	return p;
}
