// Installation-specific names, never credentials. The file travels with a
// release, so a rollback also restores the previous service and account mapping.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const defaults = {
	launchPrefix: "local.log.",
	workDomain: "example.com",
	claudeWork: "log-claude-token",
	claudePersonal: "log-claude-token-personal",
	geminiWork: "log-gemini-token-work",
	geminiPersonal: "log-gemini-token",
	cloudflareItem: "log-cloudflare-token",
	cloudflareAccount: "",
	googleItem: "rexcel-google-login",
	googleAccount: "",
	legacyName: "",
	preamble: "",
	development: "",
};
type Profile = typeof defaults;
export function readInstallation(path: string): Readonly<Profile> {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.freeze({...defaults});
		throw error;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("Expected an installation object");
	const result = {...defaults};
	for (const [key, value] of Object.entries(raw)) {
		if (!Object.hasOwn(defaults, key) || typeof value !== "string" || value.includes("\0"))
			throw Error("Invalid installation field: " + key);
		if (defaults[key as keyof Profile] && !value.trim()) throw Error("Empty installation field: " + key);
		result[key as keyof Profile] = value;
	}
	if (!/^[a-zA-Z0-9.-]+\.$/.test(result.launchPrefix)) throw Error("Invalid service prefix");
	return Object.freeze(result);
}
export const installation = readInstallation(join(import.meta.dirname, "../installation/profile.json"));
export const isRelay = (text: string) => {
	const intro = text.slice(0, 300);
	return /^\[(From |Handoff)/.test(text.trimStart()) || intro.includes("Not the user speaking") ||
		!!installation.legacyName && intro.includes(`Not ${installation.legacyName} speaking`);
};
