// AI-powered sidebar programmer: translates a natural-language sidebar request into a validated
// declarative SidebarItem[] update without waking or talking to a conversation thread.
// Tier 1: instant deterministic interpreter for crisp commands (<1ms, zero tokens).
// Tier 2: fast structured completion via Log's configured chat model for nuanced or multi-step requests.
import type { Models } from "@earendil-works/pi-ai";
import {
	cloneSidebarItems,
	DEFAULT_SIDEBAR_ITEMS,
	interpretSidebarCommand,
	MAX_SIDEBAR_ITEMS,
	MAX_SIDEBAR_LABEL,
	normalizeSidebarItems,
	serializeSidebarConfig,
	SIDEBAR_ICON_NAMES,
	SIDEBAR_PRESETS,
	type SidebarItem,
	type SidebarWorkspaceContext,
} from "../web/src/lib/sidebar-config.ts";

export type SidebarAiComplete = (args: {
	system: string;
	prompt: string;
	maxTokens: number;
}) => Promise<{ text: string; model?: string }>;

/** Build a SidebarAiComplete adapter over pi-ai's Models registry, using only the active direct chat model. */
export function makeSidebarAiComplete(opts: {
	models: Pick<Models, "getAvailableOfType" | "completeSimple">;
	activeModel: () => { provider?: string; modelId?: string } | undefined;
	isTripped?: (provider: string) => boolean;
}): SidebarAiComplete {
	return async ({ system, prompt, maxTokens }) => {
		const available = (await opts.models.getAvailableOfType("chat")).filter(
			(m) => m.provider !== "agy" && !(opts.isTripped?.(m.provider) ?? false),
		);
		const cur = opts.activeModel();
		const chosen = available.find((m) => m.provider === cur?.provider && m.id === cur?.modelId);
		if (!chosen) throw new Error("active direct chat model unavailable or halted");
		const msg = await opts.models.completeSimple(
			chosen,
			{ systemPrompt: system, messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
			{ maxTokens, reasoning: "low", temperature: 0 },
		);
		const text = (msg.content ?? [])
			.filter((b): b is { type: "text"; text: string } => b.type === "text" && typeof b.text === "string")
			.map((b) => b.text)
			.join("\n");
		return { text, model: `${chosen.provider}/${chosen.id}` };
	};
}

export type SidebarAiInput = {
	prompt: string;
	items: readonly SidebarItem[];
	workspace?: SidebarWorkspaceContext;
	complete?: SidebarAiComplete;
};

export type SidebarAiOutcome =
	| {
		ok: true;
		items: SidebarItem[];
		summary: string;
		changed: boolean;
		source: "instant" | "ai";
		model?: string;
	}
	| {
		ok: false;
		error: string;
	};

const SYSTEM_PROMPT = [
	"You program Log's sidebar navigation by returning a JSON object.",
	`Return ONLY valid JSON: {"items": SidebarItem[], "summary": string}. No markdown prose outside JSON.`,
	`Constraints:`,
	`- 1 to ${MAX_SIDEBAR_ITEMS} items total, at least 1 visible (hidden !== true).`,
	`- Each item: {"id": slug, "label": 1..${MAX_SIDEBAR_LABEL} chars, "icon": one of ${SIDEBAR_ICON_NAMES.join("|")}, "target": SidebarTarget, "hidden"?: true}.`,
	`- Allowed SidebarTarget shapes:`,
	`  {"kind":"main"} (Main chat)`,
	`  {"kind":"files"} (Folders: rooms, artifacts & live threads; users may also call it "Files")`,
	`  {"kind":"todos"} (Todos ⟲ Topos)`,
	`  {"kind":"topos","tab"?: "organigram"|"timeweave"|"timewire"|"threads","focus"?: "membrane","roomId"?: positiveInt}`,
	`  {"kind":"library"}`,
	`  {"kind":"system","tab"?: "settings"|"memory"|"design"} (System: settings, memory, Design Kit)`,
	`  {"kind":"plex","cel"?: string} (Workers: the live workers, jobs and Rex terminals; users may also call it "Multiplexer" or "Plex"; cel an address like "1.0" or a worker name)`,
	`  {"kind":"usage","span"?: "workers"}`,
	`  {"kind":"artifact","id": positiveInt} (room or artifact from workspace)`,
	`  {"kind":"file","path": string}`,
	`  {"kind":"hash","hash": "#..."}`,
	`  {"kind":"url","url": "https://..."}`,
	`- Preserve existing items the user did not ask to remove or reorder.`,
	`- Use short crisp labels (e.g. "Main chat", "Folders", "Todos", "Memory"). Zero emojis.`,
	`- If the user asks to reset or restore defaults, output the default surfaces.`,
].join("\n");

function extractJsonObject(text: string): unknown {
	const trimmed = text.trim();
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
	const candidate = (fenced ? fenced[1] : trimmed).trim();
	try {
		return JSON.parse(candidate);
	} catch {
		const start = candidate.indexOf("{");
		const end = candidate.lastIndexOf("}");
		if (start >= 0 && end > start) {
			return JSON.parse(candidate.slice(start, end + 1));
		}
		throw new Error("model did not return JSON");
	}
}

function compactWorkspace(workspace?: SidebarWorkspaceContext) {
	return {
		rooms: (workspace?.rooms ?? []).slice(0, 40).map((r) => ({ id: r.id, title: r.title })),
		artifacts: (workspace?.artifacts ?? []).slice(0, 60).map((a) => ({ id: a.id, title: a.title })),
	};
}

export async function runSidebarAi(input: SidebarAiInput): Promise<SidebarAiOutcome> {
	const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
	if (!prompt) return { ok: false, error: "Describe the sidebar change you want." };
	if (prompt.length > 600) return { ok: false, error: "Keep the sidebar instruction under 600 characters." };

	const current = cloneSidebarItems(input.items.length ? input.items : DEFAULT_SIDEBAR_ITEMS);

	// Tier 1: fast deterministic match for crisp, unambiguous commands.
	const instant = interpretSidebarCommand(prompt, current, input.workspace);
	if (instant.confidence === "exact") {
		return {
			ok: true,
			items: instant.items,
			summary: instant.summary || "No change needed",
			changed: instant.changed,
			source: "instant",
		};
	}

	// Tier 2: live model completion for open-ended, multi-step, or fuzzy prompts.
	if (input.complete) {
		const userPayload = JSON.stringify({
			instruction: prompt,
			current,
			defaults: DEFAULT_SIDEBAR_ITEMS,
			presets: SIDEBAR_PRESETS.map((p) => ({ id: p.id, label: p.label, icon: p.icon, target: p.target })),
			workspace: compactWorkspace(input.workspace),
		});
		try {
			const res = await input.complete({ system: SYSTEM_PROMPT, prompt: userPayload, maxTokens: 900 });
			const parsed = extractJsonObject(res.text) as { items?: unknown; summary?: unknown };
			const normalized = normalizeSidebarItems(parsed?.items);
			if (normalized.items) {
				const summary =
					typeof parsed?.summary === "string" && parsed.summary.trim()
						? parsed.summary.trim().slice(0, 140)
						: "Updated sidebar layout";
				const changed = serializeSidebarConfig(normalized.items) !== serializeSidebarConfig(current);
				return {
					ok: true,
					items: normalized.items,
					summary,
					changed,
					source: "ai",
					...(res.model ? { model: res.model } : {}),
				};
			}
			// Fall back to partial deterministic parse if model output failed validation.
			if (instant.confidence === "partial" && instant.changed) {
				return { ok: true, items: instant.items, summary: instant.summary, changed: true, source: "instant" };
			}
			return { ok: false, error: normalized.error ?? "AI proposal was not a valid sidebar config." };
		} catch (e) {
			if (instant.confidence === "partial" && instant.changed) {
				return { ok: true, items: instant.items, summary: instant.summary, changed: true, source: "instant" };
			}
			return { ok: false, error: `Sidebar AI could not apply that yet: ${e instanceof Error ? e.message : String(e)}` };
		}
	}

	if (instant.confidence === "partial" && instant.changed) {
		return { ok: true, items: instant.items, summary: instant.summary, changed: true, source: "instant" };
	}
	return {
		ok: false,
		error: "Try a direct command like 'add Main chat and Folders at the top', 'hide Usage', or 'reset defaults'.",
	};
}
