// Sign log's threads in to a pi provider, into pi's ~/.pi/agent/auth.json (the store log.ts reads).
//   bun scripts/login.ts openai     Sign in with ChatGPT
// It prints a link. Open it on any device; if the browser then lands on a 127.0.0.1:1455 page that won't load (the
// sign-in ran on another machine), paste that page's whole address here.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { ANTHROPIC_PERSONAL_KEY, authPath, credentials } from "../harness/models.ts";

const PROVIDERS: Record<string, { factory: () => any; providerId: string; slot?: string }> = {
	openai: { factory: openaiProvider, providerId: "openai" },
	anthropic: { factory: anthropicProvider, providerId: "anthropic" },
	"anthropic-personal": { factory: anthropicProvider, providerId: "anthropic", slot: ANTHROPIC_PERSONAL_KEY },
};
const id = process.argv[2] ?? "";
const spec = PROVIDERS[id];
if (!spec) throw new Error(`usage: bun scripts/login.ts ${Object.keys(PROVIDERS).join("|")}`);
const slotCreds = spec.slot
	? {
			...credentials,
			read: async (p: string) => (p === spec.providerId ? JSON.parse(readFileSync(authPath, "utf8"))[spec.slot!] : credentials.read(p)),
			modify: async (p: string, fn: (c: any) => any) => {
				if (p !== spec.providerId) return credentials.modify(p, fn);
				const auth = JSON.parse(readFileSync(authPath, "utf8"));
				const next = await fn(auth[spec.slot!]);
				if (next === undefined) delete auth[spec.slot!];
				else auth[spec.slot!] = next;
				writeFileSync(authPath, JSON.stringify(auth, null, 2), { mode: 0o600 });
				return next;
			},
		}
	: credentials;
const models = createModels({ credentials: slotCreds });
models.setProvider(spec.factory());
const rl = createInterface({ input: process.stdin, output: process.stdout });
// The device ChatGPT sees: one stable UUID for this machine, so each sign-in reuses the same device.
const h = createHash("sha256").update(`log:${hostname()}`).digest("hex");
const deviceId = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
await models.login(spec.providerId, "oauth", {
	prompt: async (p) => (await rl.question(`${p.message}\n> `)).trim(),
	notify: (e) => {
		if (e.type === "auth_url") console.log(`\nOpen: ${e.url}\n`);
		else if (e.type === "device_code") console.log(`\nCode ${e.userCode} at ${e.verificationUri}\n`);
		else console.log(e.message ?? "");
	},
}, { getDeviceId: () => deviceId });
rl.close();
console.log(`signed in: ${id} (slot: ${spec.slot ?? spec.providerId})`);
process.exit(0);
