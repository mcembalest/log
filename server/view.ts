// Every view's remembered state: which file Library had open, Library's sort, each organ's
// sort, folds, … shared by the phone and the Mac the way /api/reading shares places in a file.
// GET /api/view → { "<key>": value }; PUT /api/view { key, value } records one (value null deletes it).
// Kept in log_state "view" (state.ts). A value is at most 2 KB as JSON; past 1000 keys the oldest written go.
// The client is web/src/lib/view.ts (useView).
import type { IncomingMessage, ServerResponse } from "node:http";
import { getDoc, setDoc } from "./state.ts";

export const VALUE_MAX = 2048;
export const KEYS_MAX = 1000;

let views: Record<string, unknown> | undefined;
const load = (home?: string): Record<string, unknown> => (views ??= getDoc("view", {}, home) as Record<string, unknown>);

export async function handleView(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	{ json, body, home }: { json: (req: IncomingMessage, res: ServerResponse, value: unknown) => void; body: (req: IncomingMessage) => Promise<string>; home?: string },
): Promise<boolean> {
	if (url.pathname !== "/api/view") return false;
	const state = load(home);
	if (req.method === "PUT") {
		let v: any;
		try {
			v = JSON.parse(await body(req));
		} catch {
			return res.writeHead(400).end(), true;
		}
		const key = v?.key;
		const value = v?.value ?? null;
		if (typeof key !== "string" || !key || key.length > 200 || JSON.stringify(value).length > VALUE_MAX) return res.writeHead(400).end(), true;
		delete state[key]; // re-inserted last, so key order is oldest-written first
		if (value !== null) state[key] = value;
		const keys = Object.keys(state);
		for (const k of keys.slice(0, Math.max(0, keys.length - KEYS_MAX))) delete state[k];
		try {
			setDoc("view", state, home);
		} catch {
			return res.writeHead(500).end(), true;
		}
		return res.writeHead(204).end(), true;
	}
	if (req.method !== "GET") return res.writeHead(405).end(), true;
	return json(req, res, state), true;
}
