// The contact card's two driver rows: what log's threads run on, and what a job's
// agent runs on when its formula doesn't say. Each option is one model, whose account pays (AP or Personal, with the
// email), and how (plan or key, through which harness), read here and sent to the UI as finished phrases.
//
// A choice already lives in three places, and the card writes exactly those (no store of its own):
//   Threads  log.ts MODELS (POST /api/model, the conversation's stored model) and log_state "neon" {plan} (agy.ts,
//            POST /api/neon, only for a Neon row);
//   Workers  log_state "models" key "default" {model}: the worker models record rexcel set writes per cel
//            (address -> {formula, model}), plus this one non-address key that workers/engine.lua reads when a formula
//            gives no --model (default_model). An address is never "default", so renames and rexcel set don't touch it.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { get, set } from "../server/state.ts";

import { ANTHROPIC_PERSONAL_KEY, anthropicAccount, GOOGLE_KEY_ITEM, googleApiKey, setAnthropicAccount, type AnthropicAccount } from "./models.ts";
import { LOCAL_PROVIDER_ID, readLocalConfig } from "./local.ts";

export const PERSONAL_CLAUDE_DIR = join(homedir(), ".claude-personal");
export const PERSONAL_CLAUDE_JSON = join(PERSONAL_CLAUDE_DIR, ".claude.json");

// Full names by model id; an id not listed shows as itself.
const NAMES = {
	"claude-opus-5-6": "Claude Opus 5.6",
	"claude-opus-5-5": "Claude Opus 5.5",
	"claude-fable-5-2": "Claude Fable 5.2",
	"claude-sonnet-5-6": "Claude Sonnet 5.6",
	"gemini-4-neon": "Gemini 4 Neon",
	"gpt-6.2-sol": "GPT-6.2 Sol",
};
// The harness a thread's model runs through (log.ts: pi-durable's direct providers; agy.ts for AI Pro Neon).
const HARNESS: Record<string, string> = { anthropic: "pi", google: "pi", openai: "pi", agy: "agy", [LOCAL_PROVIDER_ID]: "local" };
// What pays for Neon, by agy.ts plan: "pro" is the user's AI Pro sign-in (cost.ts QUOTA.agy), "key" their Gemini key.
const NEON_PAYER = { pro: "AI Pro", key: "API key" };

// Claude Code's models for a worker (workers/engine.lua passes the id as --model), and the one it falls back to.
export const WORKER_MODELS = [
	{ id: "sonnet", name: "Sonnet 5.6" },
	{ id: "opus", name: "Opus 5.6" },
	{ id: "haiku", name: "Haiku 5.5" },
];
export const WORKER_DEFAULT = "sonnet";
export const WORKER_HARNESS = "Claude Code";

export const workerSelection = (home?: string): { model: string; account: AnthropicAccount } => {
	try {
		const rec = get("models", "default", null, home);
		const model = WORKER_MODELS.some((w) => w.id === rec?.model) ? rec.model : WORKER_DEFAULT;
		const account: AnthropicAccount = rec?.account === "personal" ? "personal" : "ap";
		return { model, account };
	} catch {
		return { model: WORKER_DEFAULT, account: "ap" };
	}
};
export const workerModel = (home?: string): string => workerSelection(home).model;
export const setWorkerModel = (home: string | undefined, spec: string): string => {
	const [rawModel, rawAcct] = spec.split(":");
	if (!WORKER_MODELS.some((w) => w.id === rawModel)) throw new Error(`worker model must be one of ${WORKER_MODELS.map((w) => w.id).join(", ")}`);
	const account: AnthropicAccount = rawAcct === "personal" ? "personal" : "ap";
	set("models", "default", { model: rawModel, account }, home);
	return account === "personal" ? `${rawModel}:personal` : rawModel;
};

const readJson = (p: string): Record<string, any> => {
	try {
		return JSON.parse(readFileSync(p, "utf8"));
	} catch {
		return {};
	}
};
// Who pays for a provider's pi sign-in: pi's auth.json entry type, "oauth" (a subscription sign-in) or "api_key".
const PLAN: Record<string, string> = { anthropic: "Claude plan", openai: "ChatGPT plan" };
export const piPayer = (authPath: string, provider: string) => {
	if (provider === "google") return "API key";
	const t = readJson(authPath)[provider]?.type;
	const plan = PLAN[provider] ?? "plan";
	return t === "oauth" ? plan : t === "api_key" ? "API key" : `${plan}?`;
};
// A pi provider with no sign-in in auth.json isn't offered: choosing it would stop every thread.
export const signedIn = (authPath: string, provider: string, home?: string) =>
	provider === "google"
		? !!(readJson(authPath).google || googleApiKey())
		: provider === LOCAL_PROVIDER_ID
			? Boolean(readLocalConfig(home))
			: !!readJson(authPath)[provider];
// Claude Code's own: ~/.claude.json's oauthAccount (a signed-in plan, its billingType the subscription) else a key.
export const claudeCodePayer = (claudeJson = `${homedir()}/.claude.json`) => {
	const a = readJson(claudeJson).oauthAccount;
	return a ? "Claude plan" : "API key";
};

// Whose account pays, by its email: example.com is AP, any other is Personal. Read from each sign-in, not recalled:
//   pi's Anthropic sign-in  its OAuth profile (auth.json stores no email; warmAccounts fetches it, cached);
//   pi's OpenAI sign-in     the access token's email claim;
//   Neon on AI Pro          agy-pro's own log ("authenticated successfully as …", ~/.agy-personal);
//   Neon on a key           the Keychain item agy-key reads; a key has no email, so its owner is stated here;
//   Claude Code (workers)   ~/.claude.json oauthAccount.emailAddress.
const KEY_OWNERS: Record<string, string> = { "gemini-api-work": "AP", "gemini-api": "Personal" };
const fetched = new Map<string, string>();
const who = (email?: string) => (!email ? "" : /@example\.com$/i.test(email) ? "AP" : "Personal");
const tail = (p: string, n = 200_000) => {
	try {
		const t = readFileSync(p, "utf8");
		return t.slice(-n);
	} catch {
		return "";
	}
};
const jwtEmail = (t?: string) => {
	try {
		const c = JSON.parse(Buffer.from(String(t).split(".")[1], "base64url").toString());
		return c.email ?? c["https://api.openai.com/profile"]?.email;
	} catch {
		return undefined;
	}
};
export const warmAccounts = async (authPath: string) => {
	const auth = readJson(authPath);
	await Promise.all(
		(["anthropic", ANTHROPIC_PERSONAL_KEY] as const).map(async (slot) => {
			const a = auth[slot];
			if (a?.type !== "oauth") return;
			try {
				const r = await fetch("https://api.anthropic.com/api/oauth/profile", { headers: { authorization: `Bearer ${a.access}`, "anthropic-beta": "oauth-2025-04-20" } });
				const email = (await r.json())?.account?.email;
				if (email) fetched.set(slot, email);
			} catch {}
		}),
	);
};
const agyEmail = () => [...tail(join(homedir(), ".agy-personal/.gemini/antigravity-cli/cli.log")).matchAll(/authenticated successfully as (\S+)/g)].pop()?.[1];
const keyItem = () => tail(join(homedir(), ".local/bin/agy-key"), 4000).match(/find-generic-password -s (\S+) -w/)?.[1] ?? "";
const account = (provider: string, plan: string | undefined, authPath: string) => {
	if (provider === "anthropic") return { who: who(fetched.get("anthropic")), email: fetched.get("anthropic") ?? "" };
	if (provider === "google") return { who: KEY_OWNERS[GOOGLE_KEY_ITEM] ?? "", email: `Keychain ${GOOGLE_KEY_ITEM}` };
	if (provider === "openai") {
		const email = jwtEmail(readJson(authPath).openai?.access);
		return { who: who(email), email: email ?? "" };
	}
	if (plan === "pro") {
		const email = agyEmail();
		return { who: who(email), email: email ?? "" };
	}
	const item = keyItem();
	return { who: KEY_OWNERS[item] ?? "", email: item ? `Keychain ${item}` : "" };
};

interface ThreadDriverOption {
	id: string;
	model: string;
	plan?: string;
	account?: AnthropicAccount;
	quota: string;
	label: string;
	who: string;
	email: string;
	how: string;
	ready?: boolean;
}

// models: log.ts MODELS; current: the thread model's alias and the Neon plan; authPath: pi's auth.json.
export const drivers = ({ home, models, model, neonPlan, plans, authPath, claudeJson }: {
	home?: string;
	models: Record<string, { provider: string; modelId: string }>;
	model: string;
	neonPlan?: string;
	plans: readonly string[];
	authPath: string;
	claudeJson?: string;
}) => {
	const threads: ThreadDriverOption[] = [];
	const auth = readJson(authPath);
	const hasPersonalAnthropic = !!auth[ANTHROPIC_PERSONAL_KEY];
	const personalEmail = fetched.get(ANTHROPIC_PERSONAL_KEY) ?? "";
	const activeAnthropic = anthropicAccount(home);
	const hasDirectGoogle = Object.values(models).some((x) => x.provider === "google");
	for (const [alias, m] of Object.entries(models)) {
		const name = (NAMES as Record<string, string>)[m.modelId] ?? m.modelId;
		const harness = HARNESS[m.provider] ?? m.provider;
		if (m.provider === "agy") {
			const agyPlans = hasDirectGoogle ? plans.filter((p) => p !== "key") : plans;
			for (const plan of agyPlans) threads.push({ id: `${alias}:${plan}`, model: alias, plan, quota: plan === "pro" ? "ai-pro" : "api-key", label: name, ...account("agy", plan, authPath), how: `${(NEON_PAYER as Record<string, string>)[plan] ?? plan} · ${harness}` });
		} else if (m.provider === "anthropic") {
			threads.push({ id: `${alias}:ap`, model: alias, account: "ap", quota: "claude", label: name, ...account("anthropic", undefined, authPath), how: `${piPayer(authPath, "anthropic")} · ${harness}`, ready: !!auth.anthropic });
			if (alias === "Opus" || hasPersonalAnthropic) {
				threads.push({
					id: `${alias}:personal`,
					model: alias,
					account: "personal",
					quota: "claude-personal",
					label: name,
					who: "Personal",
					email: personalEmail || "bun scripts/login.ts anthropic-personal",
					how: hasPersonalAnthropic ? `Claude plan · ${harness}` : `Claude plan · ${harness} · sign in needed`,
					ready: hasPersonalAnthropic,
				});
			}
		} else if ((m.provider !== "openai" && m.provider !== "google") || signedIn(authPath, m.provider)) {
			const quota = m.provider === "google" ? "api-key" : "";
			threads.push({ id: alias, model: alias, quota, label: name, ...account(m.provider, undefined, authPath), how: `${piPayer(authPath, m.provider)} · ${harness}` });
		}
	}
	const cur = threads.find((o) => o.model === model && (!o.plan || o.plan === neonPlan) && (!o.account || o.account === activeAnthropic));
	const payer = claudeCodePayer(claudeJson);
	const ccEmail = readJson(claudeJson ?? `${homedir()}/.claude.json`).oauthAccount?.emailAddress;
	const pcc = readJson(PERSONAL_CLAUDE_JSON).oauthAccount;
	const pccReady = !!pcc;
	const pccEmail = pcc?.emailAddress ?? "";
	const wSel = workerSelection(home);
	const workerOptions = [
		...WORKER_MODELS.map((w) => ({ id: w.id, label: w.name, who: who(ccEmail), email: ccEmail ?? "", how: payer, ready: true })),
		...WORKER_MODELS.filter((w) => w.id === "opus" || w.id === "sonnet").map((w) => ({
			id: `${w.id}:personal`,
			label: w.name,
			who: "Personal",
			email: pccEmail || "CLAUDE_CONFIG_DIR=~/.claude-personal claude login",
			how: pccReady ? "Claude plan" : "Claude plan · sign in needed",
			ready: pccReady,
		})),
	];
	return {
		threads: { label: "Threads", current: cur?.id ?? "", options: threads, unlisted: cur ? "" : model },
		workers: {
			label: `Workers · ${WORKER_HARNESS}`,
			current: wSel.account === "personal" ? `${wSel.model}:personal` : wSel.model,
			options: workerOptions,
		},
	};
};

// HTTP routes for Contact Card driver switching (/api/drivers GET/POST, /api/anthropic POST).
export const handleDriverRoutes = async (
	req: any,
	res: any,
	url: URL,
	opts: { home: string; models: Record<string, { provider: string; modelId: string }>; model: () => string; neonPlan: () => string; plans: readonly string[]; authPath: string; body: (r: any) => Promise<string>; json: (rq: any, rs: any, v: unknown) => void },
): Promise<boolean> => {
	if (url.pathname === "/api/drivers" && req.method === "GET") {
		await warmAccounts(opts.authPath);
		opts.json(req, res, drivers({ home: opts.home, models: opts.models, model: opts.model(), neonPlan: opts.neonPlan(), plans: opts.plans, authPath: opts.authPath }));
		return true;
	}
	if (url.pathname === "/api/drivers" && req.method === "POST") {
		const { workers } = JSON.parse(await opts.body(req));
		const [wm, wa] = String(workers ?? "").split(":");
		if (!WORKER_MODELS.some((w) => w.id === wm) || (wa && wa !== "personal" && wa !== "ap")) {
			res.writeHead(400, { "content-type": "application/json" }).end('{"error":"unknown worker model"}');
			return true;
		}
		if (wa === "personal" && !existsSync(PERSONAL_CLAUDE_JSON)) {
			res.writeHead(400, { "content-type": "application/json" }).end('{"error":"Personal Claude Code not signed in yet — run: CLAUDE_CONFIG_DIR=~/.claude-personal claude login"}');
			return true;
		}
		setWorkerModel(opts.home, String(workers));
		console.log(`log: workers default model: ${workers}`);
		res.writeHead(204).end();
		return true;
	}
	if (url.pathname === "/api/anthropic" && req.method === "POST") {
		const { account: acct } = JSON.parse(await opts.body(req));
		if (acct !== "ap" && acct !== "personal") {
			res.writeHead(400, { "content-type": "application/json" }).end('{"error":"account must be ap or personal"}');
			return true;
		}
		if (acct === "personal" && !signedIn(opts.authPath, ANTHROPIC_PERSONAL_KEY)) {
			res.writeHead(400, { "content-type": "application/json" }).end('{"error":"Personal Claude not signed in yet — run: bun scripts/login.ts anthropic-personal"}');
			return true;
		}
		setAnthropicAccount(opts.home, acct);
		console.log(`log: Anthropic account: ${acct}`);
		res.writeHead(204).end();
		return true;
	}
	return false;
};
