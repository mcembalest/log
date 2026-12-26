// Thread aliases and worker choices shared by the harness and the public docs.
// Keep these declarations independent of provider initialization and instance state.
export const NEON = { provider: "agy", modelId: "gemini-4-neon" } as const;

// The models the view's toggle offers, by the alias it shows ("Opus", "Fable", "NeonApi", "Neon", "GPT").
// NeonApi is Gemini 4 Neon direct via pi-ai on AP's paid Gemini API key (Keychain log-gemini-token-work);
// Neon is Gemini 4 Neon via Antigravity CLI (agy-pro acp) on personal AI Pro subscription quota.
export type ModelRef = { provider: string; modelId: string };
export const MODELS: Record<"Opus" | "Fable" | "NeonApi" | "Neon" | "GPT", ModelRef> = {
	Opus: { provider: "anthropic", modelId: "claude-opus-5-6" },
	Fable: { provider: "anthropic", modelId: "claude-fable-5-2" },
	NeonApi: { provider: "google", modelId: "gemini-4-neon" },
	Neon: NEON,
	// Through pi's "Sign in with ChatGPT" (scripts/login.ts openai); offered only once that sign-in is in auth.json.
	GPT: { provider: "openai", modelId: "gpt-6.2-sol" },
};

// Worker models: Claude runs through Claude Code; Gemini runs through pi on a Gemini API key.
export const WORKER_MODELS = [
	{ id: "sonnet", name: "Sonnet 5.6", provider: "claude" as const },
	{ id: "opus", name: "Opus 5.6", provider: "claude" as const },
	{ id: "haiku", name: "Haiku 5.5", provider: "claude" as const },
	{ id: "helium", name: "Gemini 4 Helium", provider: "gemini" as const },
	{ id: "neon", name: "Gemini 4 Neon", provider: "gemini" as const },
];
