// Explicit test inventory: every `*.test.{ts,tsx,js,mjs}` in the repo must belong
// to an explicit runner group (`node`, `bun`, or `web`) so no suite is silently omitted
// by `scripts/check-public.sh` or CI.
//
//   bun scripts/test-inventory.ts --check
//   bun scripts/test-inventory.ts --list node|bun|web
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type TestRunnerGroup = "node" | "bun" | "web";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "coverage"]);
const TEST_FILE_RE = /\.test\.(ts|tsx|js|mjs)$/;

// Explicit runner assignment rules (non-overlapping, fail-closed on unmapped files).
const BUN_EXPLICIT = new Set([
	"workers/runner.test.ts",
	"workers/capacity.test.ts",
	"scripts/deploy.test.ts",
]);

const NODE_DIR_PREFIXES = [
	"artifacts/",
	"explorer/",
	"harness/",
	"memory/",
	"ref/",
	"server/",
	"todos/",
	"usage/",
	"workers/",
	"scripts/",
];

const WEB_PREFIX = "web/src/";

export function classifyTestFile(relPath: string): TestRunnerGroup | null {
	const norm = relPath.replace(/\\/g, "/");
	if (BUN_EXPLICIT.has(norm)) return "bun";
	if (norm.startsWith(WEB_PREFIX)) return "web";
	if (NODE_DIR_PREFIXES.some((p) => norm.startsWith(p))) return "node";
	return null;
}

export function discoverTestFiles(root: string): string[] {
	const found: string[] = [];
	const walk = (dir: string) => {
		for (const name of readdirSync(dir)) {
			if (SKIP_DIRS.has(name)) continue;
			const full = join(dir, name);
			const st = statSync(full);
			if (st.isDirectory()) {
				walk(full);
			} else if (st.isFile() && TEST_FILE_RE.test(name)) {
				found.push(relative(root, full).replace(/\\/g, "/"));
			}
		}
	};
	walk(root);
	return found.sort();
}

export interface InventoryAudit {
	ok: boolean;
	node: string[];
	bun: string[];
	web: string[];
	unassigned: string[];
	missingExplicit: string[];
}

export function auditTestInventory(root: string): InventoryAudit {
	const discovered = discoverTestFiles(root);
	const node: string[] = [];
	const bun: string[] = [];
	const web: string[] = [];
	const unassigned: string[] = [];

	for (const rel of discovered) {
		const group = classifyTestFile(rel);
		if (group === "node") node.push(rel);
		else if (group === "bun") bun.push(rel);
		else if (group === "web") web.push(rel);
		else unassigned.push(rel);
	}

	const missingExplicit = [...BUN_EXPLICIT].filter((f) => !existsSync(join(root, f))).sort();
	const ok = unassigned.length === 0 && missingExplicit.length === 0 && discovered.length > 0;
	return { ok, node, bun, web, unassigned, missingExplicit };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const root = resolve(import.meta.dirname, "..");
	const audit = auditTestInventory(root);
	const [flag, group] = process.argv.slice(2);

	if (flag === "--list") {
		if (group !== "node" && group !== "bun" && group !== "web") {
			console.error(`Usage: bun scripts/test-inventory.ts --list node|bun|web`);
			process.exit(2);
		}
		if (!audit.ok) {
			if (audit.unassigned.length) console.error(`Unassigned test files: ${audit.unassigned.join(", ")}`);
			if (audit.missingExplicit.length) console.error(`Missing explicit test files: ${audit.missingExplicit.join(", ")}`);
			process.exit(1);
		}
		const files = group === "web" ? audit.web.map((f) => f.slice("web/".length)) : audit[group];
		for (const f of files) console.log(f);
		process.exit(0);
	}

	if (!audit.ok) {
		if (audit.unassigned.length) {
			console.error(`test-inventory: unassigned test files (add to scripts/test-inventory.ts):\n  ${audit.unassigned.join("\n  ")}`);
		}
		if (audit.missingExplicit.length) {
			console.error(`test-inventory: explicit test files missing on disk:\n  ${audit.missingExplicit.join("\n  ")}`);
		}
		process.exit(1);
	}
	const total = audit.node.length + audit.bun.length + audit.web.length;
	console.log(`test-inventory: ok (${total} suites: node=${audit.node.length}, bun=${audit.bun.length}, web=${audit.web.length})`);
}
