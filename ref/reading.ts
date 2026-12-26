// Where the user was in each thing they read in the view's reader (~/Ref), shared by the phone and the Mac:
// GET /api/reading → { "<path>": { pos, label, t, done? } }; PUT /api/reading { path, pos, label, done? } records one
// ("done": marked finished; left as it was when the PUT doesn't say).
// Kept in log_state "reading" (state.ts), newest 500.
import { getDoc, setDoc } from "../server/state.ts";
import { check } from "../scripts/ref-catalog.ts";

// GET /api/library/check (alias /api/ref/check) → the Library catalog against ~/Ref on disk (scripts/ref-catalog.ts check): counts, and the gaps by name.
let checked: { at: number; v: unknown } | undefined; // a walk of ~/Ref takes a moment, so answer from the last minute's
const refCheck = () => (checked && Date.now() - checked.at < 60_000 ? checked.v : (checked = { at: Date.now(), v: check() }).v);

type ReadingEntry = { pos: unknown; label?: string; t: number; done?: boolean };
let places: Record<string, ReadingEntry> | undefined;
const load = (): Record<string, ReadingEntry> => (places ??= getDoc("reading", {}) as Record<string, ReadingEntry>);
const save = () => {
	try {
		setDoc("reading", places);
	} catch {}
};

export async function handleReading(req: any, res: any, url: URL, { json, body }: { json: (req: any, res: any, v: unknown) => void; body: (req: any) => Promise<string> }) {
	if ((url.pathname === "/api/library/check" || url.pathname === "/api/ref/check") && req.method === "GET") return json(req, res, refCheck()), true;
	if (url.pathname !== "/api/reading") return false;
	const map = load();
	if (req.method === "PUT") {
		let v: any;
		try {
			v = JSON.parse(await body(req));
		} catch {
			return res.writeHead(400).end(), true;
		}
		if (typeof v?.path !== "string" || !v.path.startsWith("~/") || v.path.length > 1000 || JSON.stringify(v.pos ?? null).length > 500)
			return res.writeHead(400).end(), true;
		const done = typeof v.done === "boolean" ? v.done : map[v.path]?.done;
		delete map[v.path];
		map[v.path] = { pos: v.pos, label: typeof v.label === "string" ? v.label.slice(0, 80) : undefined, t: Date.now(), done };
		const keys = Object.keys(map);
		for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete map[k];
		save();
		return res.writeHead(204).end(), true;
	}
	return json(req, res, map), true;
}
