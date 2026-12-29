// GET /api/ui/studio: live snapshot for the UI Organ Studio — every dressed thread's clothes & palette,
// the newest visual sweep contact sheet, live deploy hash, and UI's open todos. Read-only, <5 ms.
import { names } from "../web/src/lib/vocabulary.ts";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { prune } from "../files/clothes.ts";

const SURFACES: { name: string; label: string; hash: string }[] = [
	{ name: "main", label: "Main", hash: "" },
	{ name: "topos", label: names.topos, hash: "#topos" },
	{ name: "artifacts", label: names.files, hash: "#topos/files" },
	{ name: "threads", label: "Threads", hash: "#topos/threads" },
	{ name: "todos", label: "Todos", hash: "#todos" },
	{ name: "library", label: names.library, hash: "#library" },
	{ name: "system", label: "System", hash: "#system" },
	{ name: "memory", label: "Memory", hash: "#system/memory" },
	{ name: "sheet", label: names.plex, hash: "#plex" },
	{ name: "design", label: "Design Kit", hash: "#system/design" },
	{ name: "usage", label: "Usage", hash: "#cost" },
	{ name: "teach", label: "How Log works", hash: "#teach/log" },
	{ name: "contact", label: "Contact", hash: "" },
];

type StudioArgs = {
	dbPath: string;
	home: string;
	rooms: any[];
	items: any[];
	todos: any[];
	root: number;
	thread?: number;
};

function latestSweep(home: string) {
	const dir = join(home, "media", "ui-sweep");
	if (!existsSync(dir)) return null;
	const dates = readdirSync(dir)
		.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
		.sort()
		.reverse();
	for (const date of dates) {
		const sub = join(dir, date);
		const files = new Set(readdirSync(sub).filter((f) => f.endsWith(".png")));
		const shots = SURFACES.filter((s) => files.has(`${s.name}.png`)).map((s) => ({
			...s,
			url: `/media/ui-sweep/${date}/${s.name}.png`,
		}));
		if (shots.length) {
			const at = statSync(join(sub, `${shots[0].name}.png`)).mtimeMs;
			return { date, at, shots };
		}
	}
	return null;
}

function latestDeploy(home: string) {
	try {
		const lines = readFileSync(join(home, "live-deploy.log"), "utf8").trim().split("\n");
		for (let i = lines.length - 1; i >= 0; i--) {
			const m = lines[i].match(/^(\S+)\s+([0-9a-f]{7,})(?:\s+\([^)]+\))?\s+is live/);
			if (m) return { at: m[1], hash: m[2] };
		}
	} catch {}
	return null;
}

export function uiStudio({ dbPath, home, rooms, items, todos, root, thread }: StudioArgs) {
	const byId = new Map<number, { title: string; isRoom: boolean }>();
	byId.set(root, { title: "Main chat", isRoom: true });
	for (const r of rooms) byId.set(Number(r.id), { title: r.title, isRoom: true });
	for (const a of items) byId.set(Number(a.id), { title: a.title, isRoom: false });

	const wardrobe: any[] = [];
	const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
	try {
		const rows = db
			.prepare(
				`SELECT d.owner_id AS thread, r.content AS content
				 FROM documents d
				 JOIN document_revisions r
				   ON r.document_id = d.id
				  AND r.seq = (SELECT MAX(seq) FROM document_revisions WHERE document_id = d.id)
				 WHERE d.kind = 'log.clothes' AND d.retired_at IS NULL
				 ORDER BY d.owner_id`,
			)
			.all() as { thread: number; content: string }[];
		const now = Date.now();
		for (const row of rows) {
			const c = prune(JSON.parse(row.content), now);
			const garments = (c.garments ?? []).map((g: any) => ({
				id: g.id,
				where: g.where,
				title: g.title ?? g.id,
				summary: g.summary,
				kind: g.live ? "live" : g.url ? "url" : g.artifact ? "artifact" : g.cel ? "cel" : g.view ? "view" : g.html ? "html" : g.svg ? "svg" : "markdown",
				state: g.live?.state,
				expiresAt: g.expiresAt,
			}));
			const dressed = garments.length > 0 || !!c.theme || !!c.css || !!c.layout;
			if (!dressed) continue;
			const meta = byId.get(row.thread);
			if (!meta && row.thread !== root) continue;
			wardrobe.push({
				id: row.thread,
				title: meta?.title ?? `Thread ${row.thread}`,
				isRoom: meta?.isRoom ?? false,
				isMain: row.thread === root,
				theme: c.theme ?? null,
				cssLen: typeof c.css === "string" ? c.css.length : 0,
				layout: c.layout ?? null,
				garments,
			});
		}
	} finally {
		db.close();
	}

	const uiTodos = (todos ?? [])
		.filter((t: any) => {
			if (t.status === "done") return false;
			if (thread !== undefined) return t.owner === thread;
			return /^ui[-_]/i.test(String(t.id ?? ""));
		})
		.map((t: any) => ({ id: t.id, text: t.text, status: t.status, next: t.next, outcome: t.outcome }));

	return {
		at: Date.now(),
		wardrobe,
		sweep: latestSweep(home),
		deploy: latestDeploy(home),
		todos: uiTodos,
	};
}
