// Shared zero-dep root visual identity compiler for Log = f(config).
// Single source of truth for server (`GET /api/visual/tokens.css`, `GET /api/visual/tokens.json`),
// chat `live` blocks (`liveSend.ts`), sandboxed HTML/React/SVG artifacts (`artifacts/render.ts`),
// Markdown artifacts (`ArtifactView.tsx`), and `System → Design Kit` (`VisualIdentityStudio.tsx`).

export type VisualPresetId = "editorial" | "studio" | "high-contrast";
export type VisualLayout = "editorial" | "compact" | "gallery";
export type VisualDensity = "comfortable" | "compact" | "spacious";

export interface VisualPalette {
	surface: string;
	surface2: string;
	fg: string;
	muted: string;
	border: string;
	accent: string;
	accentInk: string;
	viz: [string, string, string, string, string, string, string];
}

export interface VisualFonts {
	display: string;
	body: string;
	mono: string;
	ai: string;
}

export interface VisualIdentity {
	preset: VisualPresetId;
	layout: VisualLayout;
	density: VisualDensity;
	radius: number;
	hairline: number;
	scale: number;
	light: VisualPalette;
	dark: VisualPalette;
	fonts: VisualFonts;
}

export interface VisualPreset extends Omit<VisualIdentity, "preset"> {
	id: VisualPresetId;
	label: string;
	tagline: string;
}

export const FONT_CHOICES = {
	display: [
		{ label: "Editorial Serif (Iowan / Georgia)", value: '"Iowan Old Style", "Palatino Linotype", Georgia, serif' },
		{ label: "Classic Charter", value: 'Charter, "Bitstream Charter", Georgia, serif' },
		{ label: "Swiss Sans (SF Pro / System)", value: '-apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif' },
		{ label: "Geometric (Avenir / Inter)", value: '"Avenir Next", Inter, -apple-system, system-ui, sans-serif' },
	],
	body: [
		{ label: "Swiss Sans (SF Pro / System)", value: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif' },
		{ label: "Editorial Serif (Charter / Georgia)", value: 'Charter, "Iowan Old Style", Georgia, serif' },
		{ label: "Humanist Sans (Optima / Gill)", value: 'Optima, "Segoe UI", -apple-system, system-ui, sans-serif' },
	],
	mono: [
		{ label: "SF Mono / Tabular", value: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace' },
		{ label: "Menlo / Consolas", value: 'Menlo, Monaco, Consolas, ui-monospace, monospace' },
	],
	ai: [
		{ label: "Same as Body", value: 'var(--font-body)' },
		{ label: "Distinct Mono Note", value: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace' },
		{ label: "Italic Serif Note", value: 'Charter, Georgia, "Times New Roman", serif' },
		{ label: "Clean UI Sans", value: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif' },
	],
} as const;

export const VISUAL_PRESETS: Record<VisualPresetId, VisualPreset> = {
	editorial: {
		id: "editorial",
		label: "Editorial",
		tagline: "Eye on the Market — warm paper, serif titles, top hairlines, restrained ink",
		layout: "editorial",
		density: "comfortable",
		radius: 2,
		hairline: 1,
		scale: 1,
		light: {
			surface: "#fcfbf8",
			surface2: "#f3f1eb",
			fg: "#1a1d21",
			muted: "#5b626c",
			border: "rgba(26,29,33,0.14)",
			accent: "#8b2635",
			accentInk: "#6d1b28",
			viz: ["#1f4e79", "#b5382a", "#2e6f56", "#b87a14", "#6b4c8a", "#3d7a80", "#8a5a3c"],
		},
		dark: {
			surface: "#15171a",
			surface2: "#1d2025",
			fg: "#eceae4",
			muted: "#9ca2ac",
			border: "rgba(236,234,228,0.14)",
			accent: "#df707e",
			accentInk: "#f099a4",
			viz: ["#5c9ce6", "#e06d5e", "#4eb58c", "#e0a540", "#a685cc", "#5db5bd", "#c9926b"],
		},
		fonts: {
			display: '"Iowan Old Style", "Palatino Linotype", Georgia, serif',
			body: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
			mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace',
			ai: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace',
		},
	},
	studio: {
		id: "studio",
		label: "Studio",
		tagline: "Crisp neutral surface, modern sans, blue accent, compact data layout",
		layout: "compact",
		density: "compact",
		radius: 8,
		hairline: 1,
		scale: 1,
		light: {
			surface: "#ffffff",
			surface2: "#f5f6f8",
			fg: "#171717",
			muted: "#666666",
			border: "rgba(0,0,0,0.09)",
			accent: "#006adc",
			accentInk: "#0759b0",
			viz: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6"],
		},
		dark: {
			surface: "#1a1b1e",
			surface2: "#24262a",
			fg: "#f2f2f2",
			muted: "#a1a1a1",
			border: "rgba(255,255,255,0.11)",
			accent: "#3d9bff",
			accentInk: "#6fb5ff",
			viz: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#22a055", "#9085e9"],
		},
		fonts: {
			display: '-apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif',
			body: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
			mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace',
			ai: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
		},
	},
	"high-contrast": {
		id: "high-contrast",
		label: "High-Contrast",
		tagline: "Pure ink and paper, zero radius, strong hairlines, WCAG AAA contrast",
		layout: "editorial",
		density: "comfortable",
		radius: 0,
		hairline: 1.5,
		scale: 1.05,
		light: {
			surface: "#ffffff",
			surface2: "#f0f0f0",
			fg: "#000000",
			muted: "#3f3f46",
			border: "rgba(0,0,0,0.28)",
			accent: "#0044cc",
			accentInk: "#003399",
			viz: ["#0044cc", "#c81e1e", "#046c4e", "#9f580a", "#6c2bd9", "#036672", "#99154b"],
		},
		dark: {
			surface: "#0a0a0a",
			surface2: "#171717",
			fg: "#ffffff",
			muted: "#d4d4d8",
			border: "rgba(255,255,255,0.28)",
			accent: "#66a3ff",
			accentInk: "#99c2ff",
			viz: ["#66a3ff", "#ff6b6b", "#34d399", "#fbbf24", "#c084fc", "#22d3ee", "#f472b6"],
		},
		fonts: {
			display: '-apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif',
			body: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
			mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace',
			ai: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace',
		},
	},
};

export const SAFE_COLOR_RE =
	/^(?:#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([0-9a-zA-Z.,%/\s+-]+\))$/;
export const SAFE_FONT_RE = /^[a-zA-Z0-9\s,"'._()-]+$/;

const cleanColor = (v: unknown, fallback: string): string => {
	if (typeof v !== "string") return fallback;
	const t = v.trim();
	return t && SAFE_COLOR_RE.test(t) ? t : fallback;
};

const cleanFont = (v: unknown, fallback: string): string => {
	if (typeof v !== "string") return fallback;
	const t = v.trim();
	if (!t || t.length > 240 || /url\(|expression\(|[;{}<>\\]/i.test(t)) return fallback;
	return SAFE_FONT_RE.test(t) ? t : fallback;
};

const cleanViz = (
	v: unknown,
	fallback: [string, string, string, string, string, string, string],
): [string, string, string, string, string, string, string] => {
	if (typeof v !== "string" || !v.trim()) return [...fallback] as [string, string, string, string, string, string, string];
	const parts = v
		.split(",")
		.map((s) => s.trim())
		.filter((s) => SAFE_COLOR_RE.test(s));
	if (!parts.length) return [...fallback] as [string, string, string, string, string, string, string];
	const out: string[] = [];
	for (let i = 0; i < 7; i++) out.push(parts[i] ?? fallback[i]);
	return out as [string, string, string, string, string, string, string];
};

const clampNum = (v: unknown, min: number, max: number, fallback: number): number =>
	typeof v === "number" && Number.isFinite(v) && v >= min ? Math.min(max, v) : fallback;

export const resolveVisualIdentity = (raw: Record<string, unknown> = {}): VisualIdentity => {
	const rawPreset = typeof raw["visual.preset"] === "string" ? raw["visual.preset"] : "editorial";
	const presetId: VisualPresetId = rawPreset in VISUAL_PRESETS ? (rawPreset as VisualPresetId) : "editorial";
	const base = VISUAL_PRESETS[presetId];

	const rawLayout = typeof raw["visual.layout"] === "string" ? raw["visual.layout"] : "";
	const layout: VisualLayout =
		rawLayout === "editorial" || rawLayout === "compact" || rawLayout === "gallery" ? rawLayout : base.layout;

	const rawDensity = typeof raw["visual.density"] === "string" ? raw["visual.density"] : "";
	const density: VisualDensity =
		rawDensity === "comfortable" || rawDensity === "compact" || rawDensity === "spacious" ? rawDensity : base.density;

	const lightAccent = cleanColor(raw["visual.light.accent"], base.light.accent);
	const darkAccent = cleanColor(raw["visual.dark.accent"], base.dark.accent);

	return {
		preset: presetId,
		layout,
		density,
		radius: clampNum(raw["visual.radius"], 0, 10, base.radius),
		hairline: clampNum(raw["visual.hairline"], 0.5, 2, base.hairline),
		scale: clampNum(raw["visual.scale"], 0.85, 1.2, base.scale),
		light: {
			surface: cleanColor(raw["visual.light.surface"], base.light.surface),
			surface2: cleanColor(raw["visual.light.surface2"], base.light.surface2),
			fg: cleanColor(raw["visual.light.fg"], base.light.fg),
			muted: cleanColor(raw["visual.light.muted"], base.light.muted),
			border: cleanColor(raw["visual.light.border"], base.light.border),
			accent: lightAccent,
			accentInk: lightAccent === base.light.accent ? base.light.accentInk : lightAccent,
			viz: cleanViz(raw["visual.light.viz"], base.light.viz),
		},
		dark: {
			surface: cleanColor(raw["visual.dark.surface"], base.dark.surface),
			surface2: cleanColor(raw["visual.dark.surface2"], base.dark.surface2),
			fg: cleanColor(raw["visual.dark.fg"], base.dark.fg),
			muted: cleanColor(raw["visual.dark.muted"], base.dark.muted),
			border: cleanColor(raw["visual.dark.border"], base.dark.border),
			accent: darkAccent,
			accentInk: darkAccent === base.dark.accent ? base.dark.accentInk : darkAccent,
			viz: cleanViz(raw["visual.dark.viz"], base.dark.viz),
		},
		fonts: {
			display: cleanFont(raw["visual.font.display"], base.fonts.display),
			body: cleanFont(raw["visual.font.body"], base.fonts.body),
			mono: cleanFont(raw["visual.font.mono"], base.fonts.mono),
			ai: cleanFont(raw["visual.font.ai"], base.fonts.ai),
		},
	};
};

const paletteVars = (p: VisualPalette): string =>
	[
		`--surface:${p.surface}`,
		`--surface-2:${p.surface2}`,
		`--fg:${p.fg}`,
		`--muted:${p.muted}`,
		`--border:${p.border}`,
		`--accent:${p.accent}`,
		`--accent-ink:${p.accentInk}`,
		...p.viz.map((c, i) => `--viz-${i + 1}:${c}`),
		// Map shadcn / @log/ui tokens so React artifacts inherit root identity seamlessly
		`--background:${p.surface}`,
		`--foreground:${p.fg}`,
		`--card:${p.surface}`,
		`--card-foreground:${p.fg}`,
		`--muted-foreground:${p.muted}`,
		`--primary:${p.accent}`,
		`--color-brand-text:${p.accentInk}`,
	].join(";");

const densityMetrics = (density: VisualDensity) =>
	density === "compact"
		? { pad: "14px", gap: "10px", lineHeight: "1.42", tablePy: "4px" }
		: density === "spacious"
			? { pad: "28px", gap: "20px", lineHeight: "1.65", tablePy: "9px" }
			: { pad: "20px", gap: "14px", lineHeight: "1.55", tablePy: "6px" };

const layoutMetrics = (layout: VisualLayout) =>
	layout === "compact"
		? { maxW: "1040px", headingWeight: "600", headingTracking: "-0.015em", sectionRule: "var(--hairline) solid var(--border)" }
		: layout === "gallery"
			? { maxW: "1120px", headingWeight: "500", headingTracking: "-0.01em", sectionRule: "none" }
			: { maxW: "780px", headingWeight: "600", headingTracking: "-0.018em", sectionRule: "var(--hairline) solid var(--fg)" };

const sharedVars = (id: VisualIdentity): string => {
	const d = densityMetrics(id.density);
	const l = layoutMetrics(id.layout);
	return [
		`--font-display:${id.fonts.display}`,
		`--font-body:${id.fonts.body}`,
		`--font-sans:${id.fonts.body}`,
		`--font-mono:${id.fonts.mono}`,
		`--font-ai:${id.fonts.ai}`,
		`--radius:${id.radius}px`,
		`--hairline:${id.hairline}px`,
		`--visual-scale:${id.scale}`,
		`--visual-pad:${d.pad}`,
		`--visual-gap:${d.gap}`,
		`--visual-lh:${d.lineHeight}`,
		`--visual-table-py:${d.tablePy}`,
		`--visual-max-w:${l.maxW}`,
		`--visual-heading-weight:${l.headingWeight}`,
		`--visual-heading-tracking:${l.headingTracking}`,
		`--visual-section-rule:${l.sectionRule}`,
	].join(";");
};

/**
 * Compile the resolved root visual identity into a single CSS token + arrangement sheet.
 * - `scope: "root"` targets `:where(:root)` (for `/api/visual/tokens.css`, chat `live` blocks, and sandboxed artifact frames).
 * - `scope: "surface"` targets `:where([data-visual-surface])` (for Markdown artifacts & Design Kit previews inside the host app).
 */
export const renderVisualCss = (id: VisualIdentity, opts: { scope?: "root" | "surface" } = {}): string => {
	const scope = opts.scope ?? "root";
	const common = sharedVars(id);
	const light = paletteVars(id.light);
	const dark = paletteVars(id.dark);

	if (scope === "surface") {
		return [
			`:where([data-visual-surface]){${common};${light};font-family:var(--font-body);font-size:calc(14px * var(--visual-scale));line-height:var(--visual-lh);color:var(--fg);background-color:var(--surface)}`,
			`:where(.dark [data-visual-surface],[data-visual-surface][data-theme="dark"]){${dark}}`,
			`:where([data-visual-surface] h1,[data-visual-surface] h2,[data-visual-surface] h3){font-family:var(--font-display);font-weight:var(--visual-heading-weight);letter-spacing:var(--visual-heading-tracking);color:var(--fg)}`,
			`:where([data-visual-surface][data-visual-layout="editorial"] h2){border-top:var(--hairline) solid var(--border);padding-top:0.65em}`,
			`:where([data-visual-surface] a){color:var(--accent-ink)}`,
			`:where([data-visual-surface] hr){border:0;border-top:var(--hairline) solid var(--border)}`,
			`:where([data-visual-surface] table){width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}`,
			`:where([data-visual-surface] th){border-bottom:calc(var(--hairline) * 1.5) solid var(--fg);padding:var(--visual-table-py) 8px;text-align:left;font-weight:600}`,
			`:where([data-visual-surface] td){border-bottom:var(--hairline) solid var(--border);padding:var(--visual-table-py) 8px}`,
			`:where([data-visual-surface] code,[data-visual-surface] pre){font-family:var(--font-mono)}`,
			`:where([data-visual-surface] .ai-note,[data-visual-surface] [data-ai-note]){font-family:var(--font-ai);font-size:0.9em;color:var(--muted);border-left:calc(var(--hairline) * 2) solid var(--accent);padding-left:10px}`,
			`:where([data-visual-surface] .source-footer){margin-top:var(--visual-gap);padding-top:8px;border-top:var(--hairline) solid var(--border);font-size:0.78em;color:var(--muted)}`,
		].join("\n");
	}

	return [
		`:where(:root){color-scheme:light dark;${common};${light}}`,
		`:where(:root.dark,:root[data-theme="dark"]){color-scheme:dark;${dark}}`,
		`:where(:root[data-theme="light"]){color-scheme:light}`,
		`@media (prefers-color-scheme:dark){:where(:root:not(.light):not([data-theme="light"])){color-scheme:dark;${dark}}}`,
		`:where(html){font-family:var(--font-body);font-size:calc(14px * var(--visual-scale));line-height:var(--visual-lh);color:var(--fg);-webkit-font-smoothing:antialiased}`,
		`:where(body){background:var(--surface);color:var(--fg)}`,
		`:where(h1,h2,h3){font-family:var(--font-display);font-weight:var(--visual-heading-weight);letter-spacing:var(--visual-heading-tracking);color:var(--fg)}`,
		`:where(:root[data-visual-layout="editorial"] h2){border-top:var(--hairline) solid var(--border);padding-top:0.65em}`,
		`:where(a){color:var(--accent-ink)}`,
		`:where(hr){border:0;border-top:var(--hairline) solid var(--border)}`,
		`:where(code,pre){font-family:var(--font-mono)}`,
		`:where(table){border-collapse:collapse;font-variant-numeric:tabular-nums}`,
		`:where(th){border-bottom:calc(var(--hairline) * 1.5) solid var(--fg);padding:var(--visual-table-py) 8px;text-align:left}`,
		`:where(td){border-bottom:var(--hairline) solid var(--border);padding:var(--visual-table-py) 8px}`,
		`:where(.ai-note,[data-ai-note]){font-family:var(--font-ai);font-size:0.9em;color:var(--muted);border-left:calc(var(--hairline) * 2) solid var(--accent);padding-left:10px}`,
		`:where(.source-footer){margin-top:var(--visual-gap);padding-top:8px;border-top:var(--hairline) solid var(--border);font-size:0.78em;color:var(--muted)}`,
	].join("\n");
};

export const DEFAULT_VISUAL_IDENTITY: VisualIdentity = resolveVisualIdentity({});
