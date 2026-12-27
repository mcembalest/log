// Whose Claude account a sign-in is, read from Claude Code's own .claude.json (oauthAccount.emailAddress and
// organizationUuid). One rule for everything that attributes or labels Claude Code spend: an email at
// installation.workDomain is AP, any other email is Personal, no email is unknown (callers pick their fallback).
// Pure helpers plus one mtime-cached file read; no network, no Keychain.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { installation } from "../server/installation.ts";

export type ClaudeAccount = "ap" | "personal";

export const CLAUDE_JSON = join(homedir(), ".claude.json");

export const accountOfEmail = (email: string | undefined, workDomain = installation.workDomain): ClaudeAccount | undefined => {
	if (!email) return undefined;
	return email.toLowerCase().endsWith("@" + workDomain.toLowerCase()) ? "ap" : "personal";
};

export interface ClaudeSignIn {
	email?: string;
	org?: string;
}

// ~/.claude.json can be megabytes (it keeps every project's history), so its sign-in is re-read only when it changes.
const signIns = new Map<string, { mtime: number; size: number; v: ClaudeSignIn }>();
export const readSignIn = (claudeJson = CLAUDE_JSON): ClaudeSignIn => {
	let st;
	try {
		st = statSync(claudeJson);
	} catch {
		signIns.delete(claudeJson);
		return {};
	}
	const hit = signIns.get(claudeJson);
	if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.v;
	let v: ClaudeSignIn = {};
	try {
		const a = JSON.parse(readFileSync(claudeJson, "utf8"))?.oauthAccount;
		v = {
			...(typeof a?.emailAddress === "string" && a.emailAddress && { email: a.emailAddress }),
			...(typeof a?.organizationUuid === "string" && a.organizationUuid && { org: a.organizationUuid }),
		};
	} catch {}
	signIns.set(claudeJson, { mtime: st.mtimeMs, size: st.size, v });
	return v;
};

// The account an interactive Claude Code config dir currently signs in as: its email's account, or undefined when
// unknown. Callers must treat this as current-signin inference (not a historical billing record) and never assume AP.
export const interactiveAccount = (claudeJson = CLAUDE_JSON, workDomain = installation.workDomain): ClaudeAccount | undefined =>
	accountOfEmail(readSignIn(claudeJson).email, workDomain);
