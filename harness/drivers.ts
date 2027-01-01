// The contact card's three model rows: what log's threads run on, what a job runs on when it doesn't say, and what the
// nightly jobs run on. Each option is one model, whose account pays (AP or Personal, with the email), and how (plan or
// key, through which harness), read here and sent to the UI as finished phrases with the settings it stands for (`set`,
// server/config.ts), which choosing it changes together.
import { installation } from "../server/installation.ts";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { conf, type Path } from "../server/config.ts";

import {
	ANTHROPIC_PERSONAL_KEY,
	anthropicAccount,
	anthropicKeychainToken,
	effectiveAnthropicAuth,
	googleKeyItem,
	googleApiKey,
	type AnthropicAccount,
	type AnthropicCredentialSource,
} from "./models.ts";
import { LOCAL_PROVIDER_ID, readLocalConfig } from "./local.ts";
import { accountOfEmail, readSignIn } from "./claude-account.ts";
import { checkWorkerOrg, knownOrgs, shortOrg, warmWorkerOrgs, workerOrgs as cachedWorkerOrgs, type WorkerOrgs } from "./org-probe.ts";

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

import { WORKER_MODELS as workerModels } from "./model-catalog.ts";
export const WORKER_MODELS = workerModels;
export const WORKER_HARNESS = "Claude Code";

export const isGeminiWorkerModel = (model?: string): boolean => {
	const m = String(model ?? "").toLowerCase();
	return m === "helium" || m === "neon" || m.startsWith("gemini-");
};
export const geminiWorkerModelId = (model?: string): string => {
	const m = String(model ?? "").toLowerCase();
	if (m === "helium") return "gemini-4-helium";
	if (m === "neon") return "gemini-4-neon";
	return String(model ?? "gemini-4-helium");
};

export const workerSelection = (home?: string): { model: string; account: AnthropicAccount } => ({
	model: conf("workers.model", home),
	account: conf("workers.account", home) === "personal" ? "personal" : "ap",
});

const readJson = (p: string): Record<string, any> => {
	try {
		return JSON.parse(readFileSync(p, "utf8"));
	} catch {
		return {};
	}
};
// Who pays / which credential source backs a provider's pi sign-in: for Anthropic, delegates to the shared
// effectiveAnthropicAuth projection so label, readiness, and runtime selection stay aligned without fabricating payer.
const PLAN: Record<string, string> = { anthropic: "Claude plan", openai: "ChatGPT plan" };
export const piPayer = (authPath: string, provider: string, opts?: { hasKeychainFallback?: boolean; now?: number }) => {
	if (provider === "google") return "API key";
	if (provider === "anthropic" || provider === ANTHROPIC_PERSONAL_KEY) {
		const account: AnthropicAccount = provider === ANTHROPIC_PERSONAL_KEY ? "personal" : "ap";
		const saved = readJson(authPath)[provider];
		const hasKeychainFallback = opts?.hasKeychainFallback ?? Boolean(anthropicKeychainToken(account));
		return effectiveAnthropicAuth({ account, saved, hasKeychainFallback, now: opts?.now }).label;
	}
	const t = readJson(authPath)[provider]?.type;
	const plan = PLAN[provider] ?? "plan";
	return t === "oauth" ? plan : t === "api_key" ? "API key" : `${plan}?`;
};
// A pi provider with no sign-in in auth.json (or account-matched Keychain fallback) isn't offered.
export const signedIn = (
	authPath: string,
	provider: string,
	home?: string,
	opts?: { hasKeychainFallback?: boolean; now?: number },
) => {
	if (provider === "google") return !!(readJson(authPath).google || googleApiKey());
	if (provider === "anthropic" || provider === ANTHROPIC_PERSONAL_KEY) {
		const account: AnthropicAccount = provider === ANTHROPIC_PERSONAL_KEY ? "personal" : "ap";
		const saved = readJson(authPath)[provider];
		const hasKeychainFallback = opts?.hasKeychainFallback ?? Boolean(anthropicKeychainToken(account));
		return effectiveAnthropicAuth({ account, saved, hasKeychainFallback, now: opts?.now }).signedIn;
	}
	if (provider === LOCAL_PROVIDER_ID) return Boolean(readLocalConfig(home));
	return !!readJson(authPath)[provider];
};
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
// Read at use time from the adopted installation snapshot, never frozen at import.
export const keyOwners = (): Record<string, string> => ({ [installation.geminiWork]: "AP", [installation.geminiPersonal]: "Personal" });
const fetched = new Map<string, string>();
const who = (email?: string) => {
	const a = accountOfEmail(email);
	return a === "ap" ? "AP" : a === "personal" ? "Personal" : "";
};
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
// Also probes which org each worker Keychain token bills (org-probe.ts), so drivers() can flag a mismatch; `probe`
// injects its Keychain reader and fetch for tests.
export const warmAccounts = async (authPath: string, probe?: Parameters<typeof warmWorkerOrgs>[0]) => {
	const auth = readJson(authPath);
	await Promise.all([
		warmWorkerOrgs(probe).catch(() => {}),
		...(["anthropic", ANTHROPIC_PERSONAL_KEY] as const).map(async (slot) => {
			const a = auth[slot];
			if (a?.type !== "oauth") return;
			try {
				const r = await fetch("https://api.anthropic.com/api/oauth/profile", { headers: { authorization: `Bearer ${a.access}`, "anthropic-beta": "oauth-2025-04-20" } });
				const email = (await r.json())?.account?.email;
				if (email) fetched.set(slot, email);
			} catch {}
		}),
	]);
};
const agyEmail = () => [...tail(join(homedir(), ".agy-personal/.gemini/antigravity-cli/cli.log")).matchAll(/authenticated successfully as (\S+)/g)].pop()?.[1];
const keyItem = () => tail(join(homedir(), ".local/bin/agy-key"), 4000).match(/find-generic-password -s (\S+) -w/)?.[1] ?? "";
const account = (provider: string, plan: string | undefined, authPath: string) => {
	if (provider === "anthropic") return { who: who(fetched.get("anthropic")), email: fetched.get("anthropic") ?? "" };
	if (provider === "google") {
		const item = googleKeyItem();
		return { who: keyOwners()[item] ?? "", email: `Keychain ${item}` };
	}
	if (provider === "openai") {
		const email = jwtEmail(readJson(authPath).openai?.access);
		return { who: who(email), email: email ?? "" };
	}
	if (plan === "pro") {
		const email = agyEmail();
		return { who: who(email), email: email ?? "" };
	}
	const item = keyItem();
	return { who: keyOwners()[item] ?? "", email: item ? `Keychain ${item}` : "" };
};

// A Claude worker row's email and how, with what the org probe found: a mismatch is stated in both (and as `warning`)
// so the principal sees it at once; verified, stale, inferred, and unverified/unknown orgs stay visibly distinct.
export const orgBadge = (v: ReturnType<typeof checkWorkerOrg>, item: string, plain: string, how: string): { email: string; how: string; warning?: string } => {
	if (v.state === "mismatch")
		return { email: `Org mismatch · Keychain ${item} · org ${shortOrg(v.org)} · ${v.reason}`, how: `org mismatch · ${how}`, warning: `Keychain ${item} bills org ${shortOrg(v.org)}, the ${v.reason}` };
	if (v.state === "verified") return { email: `Keychain ${item} · org ${shortOrg(v.org)}`, how };
	if (v.state === "stale") return { email: `Keychain ${item} · org ${shortOrg(v.org)} (stale)`, how };
	if (v.state === "inferred") return { email: `Keychain ${item} · org ${shortOrg(v.org)} (inferred)`, how };
	if (v.org) return { email: `Keychain ${item} · org ${shortOrg(v.org)} (unverified)`, how };
	return { email: plain, how };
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
	/** Selected non-secret credential source (kept separate from principal/org, payer, quota, and verification). */
	credentialSource?: AnthropicCredentialSource;
	payerUnverified?: boolean;
}

// models: log.ts MODELS; current: the thread model's alias and the Neon plan; authPath: pi's auth.json.
// workerOrgs: the orgs the worker Keychain tokens bill (default: what warmAccounts last probed; never fetched here).
export const drivers = ({ home, models, model, neonPlan, plans, authPath, claudeJson, personalClaudeJson, workerReady, geminiReady, workerOrgs, anthropicFallback, now }: {
	home?: string;
	models: Record<string, { provider: string; modelId: string }>;
	model: string;
	neonPlan?: string;
	plans: readonly string[];
	authPath: string;
	claudeJson?: string;
	personalClaudeJson?: string;
	workerOrgs?: WorkerOrgs;
	workerReady?: { ap: boolean; personal: boolean };
	geminiReady?: { ap: boolean; personal: boolean };
	anthropicFallback?: { ap?: boolean; personal?: boolean };
	now?: number;
}) => {
	const threads: ThreadDriverOption[] = [];
	const auth = readJson(authPath);
	const apAuth = effectiveAnthropicAuth({
		account: "ap",
		saved: auth.anthropic,
		hasKeychainFallback: anthropicFallback?.ap ?? Boolean(anthropicKeychainToken("ap")),
		now,
	});
	const personalAuth = effectiveAnthropicAuth({
		account: "personal",
		saved: auth[ANTHROPIC_PERSONAL_KEY],
		hasKeychainFallback: anthropicFallback?.personal ?? Boolean(anthropicKeychainToken("personal")),
		now,
	});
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
			const apInfo = account("anthropic", undefined, authPath);
			const apEmail =
				apAuth.source === "keychain_fallback"
					? apInfo.email || `Keychain ${apAuth.keychainItem}`
					: apAuth.source === "none"
						? apInfo.email || "bun scripts/login.ts anthropic"
						: apInfo.email;
			threads.push({
				id: `${alias}:ap`,
				model: alias,
				account: "ap",
				quota: "claude",
				label: name,
				who: apInfo.who || "AP",
				email: apEmail,
				how: `${apAuth.label} · ${harness}`,
				ready: apAuth.ready,
				credentialSource: apAuth.source,
				payerUnverified: apAuth.payerUnverified,
			});
			if (alias === "Opus" || personalAuth.signedIn) {
				const pEmail =
					personalAuth.source === "keychain_fallback"
						? personalEmail || `Keychain ${personalAuth.keychainItem}`
						: personalEmail || "bun scripts/login.ts anthropic-personal";
				threads.push({
					id: `${alias}:personal`,
					model: alias,
					account: "personal",
					quota: "claude-personal",
					label: name,
					who: "Personal",
					email: pEmail,
					how: `${personalAuth.label} · ${harness}`,
					ready: personalAuth.ready,
					credentialSource: personalAuth.source,
					payerUnverified: personalAuth.payerUnverified,
				});
			}
		} else if ((m.provider !== "openai" && m.provider !== "google") || signedIn(authPath, m.provider)) {
			const quota = m.provider === "google" ? "api-key" : "";
			threads.push({ id: alias, model: alias, quota, label: name, ...account(m.provider, undefined, authPath), how: `${piPayer(authPath, m.provider)} · ${harness}` });
		}
	}
	const cur = threads.find((o) => o.model === model && (!o.plan || o.plan === neonPlan) && (!o.account || o.account === activeAnthropic));
	const ccEmail = readJson(claudeJson ?? `${homedir()}/.claude.json`).oauthAccount?.emailAddress;
	const ccIsAp = who(ccEmail) === "AP";
	const pcc = readJson(personalClaudeJson ?? PERSONAL_CLAUDE_JSON).oauthAccount;
	const orgs = workerOrgs ?? cachedWorkerOrgs();
	const known = knownOrgs([readSignIn(claudeJson ?? `${homedir()}/.claude.json`), { ...readSignIn(personalClaudeJson ?? PERSONAL_CLAUDE_JSON), fallback: "personal" }]);
	const orgCheck = { ap: checkWorkerOrg("ap", orgs, known), personal: checkWorkerOrg("personal", orgs, known) };
	const pccEmail = pcc?.emailAddress ?? "";
	const apReady = workerReady ? workerReady.ap : true;
	const personalReady = workerReady ? workerReady.personal : !!pcc;
	const geminiApReady = geminiReady ? geminiReady.ap : true;
	const geminiPersonalReady = geminiReady ? geminiReady.personal : true;
	const jobRow = (group: "workers" | "nightly", label: string) => ({
		label,
		current: `${conf(`${group}.model`, home)}:${conf(`${group}.account`, home)}`,
		options: (["ap", "personal"] as const).flatMap((acct) => {
			const isAp = acct === "ap";
			return WORKER_MODELS.map((w) => {
				if (w.provider === "gemini") {
					const ready = isAp ? geminiApReady : geminiPersonalReady;
					return {
						id: `${w.id}:${acct}`,
						set: { [`${group}.model`]: w.id, [`${group}.account`]: acct },
						quota: "api-key",
						label: w.name,
						who: isAp ? "AP" : "Personal",
						email: isAp ? `Keychain ${installation.geminiWork}` : `Keychain ${installation.geminiPersonal}`,
						how: ready ? "API key · pi" : "API key · key needed",
						ready,
					};
				}
				const ready = (isAp ? apReady : personalReady) && orgCheck[acct].state !== "mismatch";
				const how = ready ? "Claude plan · Claude Code" : "Claude plan · sign in needed";
				const plain = isAp ? (ccIsAp ? (ccEmail ?? "") : `Keychain ${installation.claudeWork}`) : pccEmail || `Keychain ${installation.claudePersonal}`;
				return {
					id: `${w.id}:${acct}`,
					set: { [`${group}.model`]: w.id, [`${group}.account`]: acct },
					quota: isAp ? "claude" : "claude-personal",
					label: w.name,
					who: isAp ? "AP" : "Personal",
					...orgBadge(orgCheck[acct], isAp ? installation.claudeWork : installation.claudePersonal, plain, how),
					ready,
				};
			});
		}),
	});
	// Threads may be running on another model than the config's: a provider refused and they moved (failover.ts).
	const wanted = models[conf("threads.model", home)];
	return {
		threads: {
			label: "Threads",
			current: cur?.id ?? "",
			unlisted: cur ? "" : model,
			...(wanted && model !== conf("threads.model", home) && { instead: { label: (NAMES as Record<string, string>)[wanted.modelId] ?? wanted.modelId, model: conf("threads.model", home) } }),
			options: threads.map((o) => ({ ...o, set: { "threads.model": o.model, ...(o.account && { "threads.account": o.account }), ...(o.plan && { "threads.neonPlan": o.plan }) } })),
		},
		workers: jobRow("workers", "Workers"),
		nightly: jobRow("nightly", "Nightly jobs"),
	};
};

// Reuse existing observations only. A contradiction stays a veto even when stale.
export const workerAccountConflict = (
	account: AnthropicAccount,
	interactivePersonal = false,
	orgs: WorkerOrgs = cachedWorkerOrgs(),
	claudeJson?: string,
	personalJson = PERSONAL_CLAUDE_JSON,
): string | undefined => {
	const personal = readSignIn(personalJson);
	if (interactivePersonal && account === "personal") {
		return accountOfEmail(personal.email) === "ap" ? "Personal Claude directory is signed in to AP" : undefined;
	}
	const verdict = checkWorkerOrg(account, orgs, knownOrgs([readSignIn(claudeJson), { ...personal, fallback: "personal" }]));
	return verdict.state === "mismatch" ? `Claude worker account mismatch: ${verdict.reason}` : undefined;
};

// Why these settings can't be used yet (an account that isn't signed in), or undefined when they can.
export const notReady = (
	set: Partial<Record<Path, unknown>>,
	authPath: string,
	hasWorkerKey: (account: AnthropicAccount) => boolean,
	hasGeminiKey: (account: AnthropicAccount) => boolean = () => true,
	home?: string,
): string | undefined => {
	if (set["threads.account"] === "ap" && !signedIn(authPath, "anthropic"))
		return "AP Claude isn't signed in for threads yet: bun scripts/login.ts anthropic";
	if (set["threads.account"] === "personal" && !signedIn(authPath, ANTHROPIC_PERSONAL_KEY))
		return "Personal Claude isn't signed in for threads yet: bun scripts/login.ts anthropic-personal";
	for (const g of ["workers", "nightly"] as const) {
		const mKey = `${g}.model` as const;
		const aKey = `${g}.account` as const;
		if (set[mKey] === undefined && set[aKey] === undefined) continue;
		const targetModel = String(set[mKey] ?? conf(mKey, home));
		const targetAcct: AnthropicAccount = (set[aKey] ?? conf(aKey, home)) === "personal" ? "personal" : "ap";
		if (isGeminiWorkerModel(targetModel)) {
			if (!hasGeminiKey(targetAcct)) {
				const item = targetAcct === "personal" ? installation.geminiPersonal : installation.geminiWork;
				return `${targetAcct === "personal" ? "Personal" : "AP"} Gemini jobs need Keychain item ${item}`;
			}
			continue;
		}
		const conflict = workerAccountConflict(targetAcct);
		if (conflict) return conflict;
		if (targetAcct === "ap" && !hasWorkerKey("ap"))
			return `AP jobs aren't signed in yet (no Keychain item ${installation.claudeWork}, from claude setup-token)`;
		if (g === "workers" && targetAcct === "personal" && !existsSync(PERSONAL_CLAUDE_JSON))
			return "Personal Claude Code isn't signed in yet: CLAUDE_CONFIG_DIR=~/.claude-personal claude login";
		if (targetAcct === "personal" && !hasWorkerKey("personal"))
			return "Jobs in containers aren't signed in to the personal plan yet: ask Log to start the sign-in";
	}
	return undefined;
};
