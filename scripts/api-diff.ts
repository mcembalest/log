// A refactor's evidence: the server's read-only answers before and after, compared. Equivalence to the old code, not
// correctness against a spec: snapshot, change and restart, snapshot again, compare.
//   bun scripts/api-diff.ts snap NAME     GET each path below, saved to ~/Workers/api-diff/NAME.json
//   bun scripts/api-diff.ts diff A B      the paths whose answer changed shape (keys, types, array lengths ±10%)
// Shapes, not values: live data moves between two snapshots; a refactor that drops a field or a route shows.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const BASE = process.env.LOG_ORIGIN ?? "http://localhost:4747";
const PATHS = [
	"/api/todos", "/api/messages", "/api/context", "/api/sheet", "/api/jobs", "/api/memory",
	"/api/cost/daily", "/api/cost/items", "/api/needs", "/api/rooms", "/api/secrets", "/api/config",
	"/api/activity", "/api/usage", "/",
];
const DIR = join(homedir(), "Workers", "api-diff");

type Shape = string | Shape[] | { [k: string]: Shape };
const shape = (v: unknown, depth = 0): Shape => {
	if (Array.isArray(v)) return depth > 3 ? `array` : [`array:${v.length}`, ...(v.length ? [shape(v[0], depth + 1)] : [])];
	if (v && typeof v === "object") return depth > 3 ? "object" : Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape((v as Record<string, unknown>)[k], depth + 1)]));
	return v === null ? "null" : typeof v;
};

const snap = async (name: string) => {
	const out: Record<string, { status: number; shape: Shape }> = {};
	for (const p of PATHS) {
		try {
			const r = await fetch(BASE + p, { signal: AbortSignal.timeout(30_000) });
			const text = await r.text();
			let body: unknown = text.length;
			try { body = JSON.parse(text); } catch {}
			out[p] = { status: r.status, shape: shape(body) };
		} catch (e) {
			out[p] = { status: 0, shape: String((e as Error).message) };
		}
	}
	mkdirSync(DIR, { recursive: true });
	writeFileSync(join(DIR, `${name}.json`), JSON.stringify(out, null, 1));
	console.log(`${Object.keys(out).length} paths -> ${join(DIR, `${name}.json`)}`);
};

const differ = (a: Shape, b: Shape, at: string, out: string[]) => {
	if (typeof a === "string" || typeof b === "string") {
		const la = typeof a === "string" && /^array:(\d+)$/.exec(a), lb = typeof b === "string" && /^array:(\d+)$/.exec(b);
		if (la && lb) { const x = +la[1], y = +lb[1]; if (Math.abs(x - y) > Math.max(2, 0.1 * Math.max(x, y))) out.push(`${at}: length ${x} -> ${y}`); return; }
		if (typeof a === "number" || typeof b === "number" || JSON.stringify(a) !== JSON.stringify(b)) if (!(typeof a === "string" && typeof b === "string" && /^\d+$/.test(a + b))) out.push(`${at}: ${JSON.stringify(a).slice(0, 60)} -> ${JSON.stringify(b).slice(0, 60)}`);
		return;
	}
	if (Array.isArray(a) !== Array.isArray(b)) return void out.push(`${at}: array <-> object`);
	if (Array.isArray(a) && Array.isArray(b)) { a.forEach((x, i) => b[i] !== undefined && differ(x, b[i], `${at}[${i}]`, out)); return; }
	const A = a as Record<string, Shape>, B = b as Record<string, Shape>;
	for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) {
		if (!(k in B)) out.push(`${at}.${k}: gone`);
		else if (!(k in A)) out.push(`${at}.${k}: new`);
		else differ(A[k], B[k], `${at}.${k}`, out);
	}
};

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "snap" && a) await snap(a);
else if (cmd === "diff" && a && b) {
	const A = JSON.parse(readFileSync(join(DIR, `${a}.json`), "utf8")), B = JSON.parse(readFileSync(join(DIR, `${b}.json`), "utf8"));
	const out: string[] = [];
	for (const p of PATHS) {
		if (!A[p] || !B[p]) continue;
		if (A[p].status !== B[p].status) out.push(`${p}: status ${A[p].status} -> ${B[p].status}`);
		else differ(A[p].shape, B[p].shape, p, out);
	}
	console.log(out.length ? out.join("\n") : `same shapes on ${PATHS.length} paths`);
	process.exit(out.length ? 1 : 0);
} else (console.error("usage: bun scripts/api-diff.ts snap NAME | diff A B"), process.exit(2));
