// Read-only image byte extractor for toolResult image blocks (`GET /api/tool-image/:entryId/:index`).
// Serves decoded raster bytes from log.sqlite entries so chat views can render tool-read & codemode-generated
// images live during working/thinking without pushing megabytes of base64 through SSE or /api/messages.
import { DatabaseSync } from "node:sqlite";

const SAFE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif", "image/avif"]);

const roDbs = new Map<string, DatabaseSync>();
const roDb = (dbPath: string): DatabaseSync => {
	let db = roDbs.get(dbPath);
	if (!db) {
		db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2000 } as any);
		roDbs.set(dbPath, db);
	}
	return db;
};

export const readToolImage = (
	dbPath: string,
	entryId: number,
	imageIndex: number,
): { data: Buffer; mimeType: string } | undefined => {
	if (!Number.isInteger(entryId) || entryId <= 0 || !Number.isInteger(imageIndex) || imageIndex < 0) return undefined;
	try {
		const row = roDb(dbPath).prepare("SELECT record FROM entries WHERE id = ?").get(entryId) as { record?: string } | undefined;
		if (!row?.record) return undefined;
		const rec = JSON.parse(row.record);
		const msg = rec?.model?.[0];
		if (msg?.role !== "toolResult" || !Array.isArray(msg.content)) return undefined;
		let seen = 0;
		for (const block of msg.content) {
			if (block?.type !== "image" || typeof block.data !== "string" || typeof block.mimeType !== "string") continue;
			if (seen === imageIndex) {
				const mime = block.mimeType.trim().toLowerCase();
				if (!SAFE_IMAGE_MIMES.has(mime)) return undefined;
				return { data: Buffer.from(block.data, "base64"), mimeType: mime === "image/jpg" ? "image/jpeg" : mime };
			}
			seen++;
		}
		return undefined;
	} catch {
		return undefined;
	}
};
