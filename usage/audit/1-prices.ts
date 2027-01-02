// Check 1: pi-ai's price table vs Anthropic's published prices, and which cache-write multiplier pi-ai charges.
// node usage/audit/1-prices.ts
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LONG_PRICES, PRICES, claudeCodeCalls } from "../claudecode.ts";
import { NEON_KEY_PRICES } from "../../harness/agy.ts";
import { GEMINI_4_HELIUM } from "../../harness/google-decisions.ts";
import { assistants, hasUsage, isQuota, PUBLISHED, PRICING_URL, verdict, type PriceRow, type WithUsage } from "./lib.ts";

const require = createRequire(import.meta.url);
const piDir = new URL(import.meta.resolve("@earendil-works/pi-ai/models")).pathname.replace(/dist\/.*$/, "");
const piVersion = JSON.parse(readFileSync(`${piDir}package.json`, "utf8")).version;
const table = JSON.parse(readFileSync(`${piDir}dist/providers/data/anthropic.json`, "utf8"))["anthropic-messages"];
const all = assistants();
const quotaModels = [...new Set(all.filter(isQuota).map((r) => r.model))];
// Neon on a paid key (responseModel ...@key) is priced at Gemini's published rates, not pi-ai's Anthropic table: checked
// below against agy.ts NEON_KEY_PRICES.
const used = [...new Set(all.filter((r) => !isQuota(r) && r.model !== "gemini-4-neon").map((r) => r.model))];
const keyCalls = all.filter((r) => r.model === "gemini-4-neon" && !isQuota(r)).length;
// A quota model's responseModel carries an effort suffix (gemini-4-neon-<effort>): not a fallback.
const fallbacks = all.filter((r) => r.responseModel && r.responseModel !== r.model && !isQuota(r) && !r.responseModel.startsWith(`${r.model}-`)).length;

console.log(`pi-ai ${piVersion}; models in pi.assistant entries: ${used.join(", ")}; answers served by a fallback model: ${fallbacks}`);
console.log(`published: ${PRICING_URL} (fetched 2026-11-10)\n`);
console.log("model              | source    | input | output | cacheRead | write 5m | write 1h");
let bad = 0;
for (const m of quotaModels) console.log(`${m.padEnd(18)} | quota     | 0 | 0 | 0 | 0 | 0 (subscription quota)`);
for (const m of used) {
	const pi = table[`chat:${m}`]?.cost;
	const pub = PUBLISHED[m];
	if (!pi || !pub) {
		console.log(`${m.padEnd(18)} | missing   | pi-ai ${JSON.stringify(pi)} published ${JSON.stringify(pub)}`);
		bad++;
		continue;
	}
	// pi-ai's calculateCost (dist/models.js) charges 1h writes at rates.input * 2, 5m writes at rates.cacheWrite.
	const pi1h = pi.input * 2;
	console.log(`${m.padEnd(18)} | pi-ai     | ${pi.input} | ${pi.output} | ${pi.cacheRead} | ${pi.cacheWrite} | ${pi1h} (input x2)`);
	console.log(`${m.padEnd(18)} | published | ${pub.input} | ${pub.output} | ${pub.read} | ${pub.write5m} | ${pub.write1h}`);
	if (pi.tiers?.length) console.log(`  pi-ai has tiers: ${JSON.stringify(pi.tiers)}`);
	const same = pi.input === pub.input && pi.output === pub.output && pi.cacheRead === pub.read && pi.cacheWrite === pub.write5m && pi1h === pub.write1h && !pi.tiers?.length;
	if (!same) bad++;
}

// The multiplier pi-ai applies, read from its source rather than assumed.
const src = readFileSync(`${piDir}dist/models.js`, "utf8");
const line = src.split("\n").find((l) => l.includes("usage.cost.cacheWrite ="))?.trim();
console.log(`\npi-ai dist/models.js: ${line}`);
const rows = all.filter((r): r is WithUsage => hasUsage(r) && !isQuota(r));
const writes = rows.reduce((n, r) => n + (r.u.cacheWrite ?? 0), 0);
const w1h = rows.reduce((n, r) => n + Math.min(r.u.cacheWrite1h ?? 0, r.u.cacheWrite ?? 0), 0);
const noField = rows.filter((r) => (r.u.cacheWrite ?? 0) > 0 && r.u.cacheWrite1h === undefined).length;
console.log(`cache writes in entries: ${writes} tokens, of which the API reported ${w1h} as 1h (${writes ? ((100 * w1h) / writes).toFixed(1) : "0.0"}%); calls with writes but no cacheWrite1h field: ${noField}`);
// Neon "pro" is quota ($0); "key" (@key) is $3 / $15 / $0.15 per MTok, in agy.ts, pi-ai google.json and PUBLISHED alike.
const googleTable = JSON.parse(readFileSync(`${piDir}dist/providers/data/google.json`, "utf8"))["google-generative-ai"] ?? {};
const sameGemini = (a: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number } | undefined, pub: { input: number; output: number; read: number; write5m: number; write1h: number }) =>
	Boolean(a && a.input === pub.input && a.output === pub.output && a.cacheRead === pub.read && a.cacheWrite === pub.write5m && a.cacheWrite === pub.write1h);
const neon = PUBLISHED["gemini-4-neon"];
const neonSame = sameGemini(NEON_KEY_PRICES, neon) && sameGemini(googleTable["chat:gemini-4-neon"]?.cost, neon);
console.log(`gemini-4-neon: pro = quota ($0); key = ${neon.input} / ${neon.output} / ${neon.read} (${keyCalls} paid-key calls in entries); agy.ts + pi-ai ${neonSame ? "match" : "DIFFER from"} published`);
if (!neonSame) bad++;

// Helium ($1.50 / $7.50 / $0.075 per MTok): checked across google-decisions.ts, workers/contained pi_models, and pi-ai google.json.
const helium = PUBLISHED["gemini-4-helium"];
const containedPath = join(dirname(fileURLToPath(import.meta.url)), "../../workers/contained");
const containedMatch = readFileSync(containedPath, "utf8").match(/pi_models='([^']+)'/);
const containedHelium = containedMatch ? JSON.parse(containedMatch[1]).providers?.google?.models?.find((m: { id?: string }) => m.id === "gemini-4-helium")?.cost : undefined;
const heliumSame = sameGemini(GEMINI_4_HELIUM.cost, helium) && sameGemini(containedHelium, helium) && sameGemini(googleTable["chat:gemini-helium"]?.cost, helium);
console.log(`gemini-4-helium: ${helium.input} / ${helium.output} / ${helium.read}; google-decisions.ts + workers/contained + pi-ai ${heliumSame ? "match" : "DIFFER from"} published`);
if (!heliumSame) bad++;
verdict("prices", bad === 0, `${used.length + 2} models, ${bad} differ from published pricing`);

// Claude Code's own table (claudecode.ts PRICES, LONG_PRICES) against PUBLISHED, for every model in Claude Code's calls
// still on disk. A model with no row there, or a row that differs, fails.
const cc = [...new Set(claudeCodeCalls().map((c) => c.model))].sort();
const row = (p: PriceRow) => [p.input, p.write5m, p.write1h, p.read, p.output];
let ccBad = 0;
for (const m of cc) {
	const pub = PUBLISHED[m];
	const mine = PRICES[m];
	const longRow = pub?.long && row(pub.long);
	const ok = pub && mine && row(pub).every((v, i) => v === mine[i]) && (longRow ? LONG_PRICES[m]?.every((v, i) => v === longRow[i]) : !LONG_PRICES[m]);
	if (!ok) {
		console.log(`claudecode.mjs ${m}: ${mine ? JSON.stringify(mine) : "no row"} vs published ${pub ? JSON.stringify(row(pub)) : "no row"}`);
		ccBad++;
	}
}
verdict("claudecode-prices", ccBad === 0, `${cc.length} models in Claude Code calls (${cc.join(", ")}), ${ccBad} missing or differing`);
