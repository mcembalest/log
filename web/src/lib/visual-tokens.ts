// Shared zero-dep root visual identity compiler for Log = f(config).
// Single source of truth for server (`GET /api/visual/tokens.css`, `GET /api/visual/tokens.json`),
// chat `live` blocks (`liveSend.ts`), sandboxed HTML/React/SVG artifacts (`files/render.ts`),
// Markdown artifacts (`ArtifactView.tsx`), host components (`visual.ts`), and `System → Design Kit`
// (`VisualIdentityStudio.tsx`).
//
// Schemes form an ordered, open-ended registry: custom schemes (private `<instanceDir>/schemes.json`, then
// `visual.schemes` in config) come first in declared order, followed by the generic built-in presets. Every scheme
// compiles to its own coexisting `[data-scheme="<id>"]` scope plus a positional rank alias (`primary`, `secondary`,
// `tertiary`, `scheme-4`, ...), so several schemes can share one page, artifact, or live block.

export type BuiltinSchemeId = "editorial" | "studio" | "high-contrast";
/** Any registered scheme id (built-in, instance, or config); validated by SAFE_SCHEME_ID_RE. */
export type VisualPresetId = string;
export type VisualLayout = "editorial" | "compact" | "gallery";
export type VisualDensity = "comfortable" | "compact" | "spacious";
export type VisualSchemeSource = "builtin" | "instance" | "config";
export type VizSeries = [string, string, string, string, string, string, string];
export const PROVIDER_KEYS = ["gemini", "anthropic", "openai", "local"] as const;
export type ProviderColorKey = (typeof PROVIDER_KEYS)[number];
export type ProviderColors = Record<ProviderColorKey, string>;

export const DEFAULT_PROVIDER_COLORS: Readonly<{ light: Readonly<ProviderColors>; dark: Readonly<ProviderColors> }> = {
	light: { gemini: "#2563eb", anthropic: "#d9622b", openai: "#10a37f", local: "#7c5cbf" },
	dark: { gemini: "#4b8bff", anthropic: "#ec7a47", openai: "#2cc99b", local: "#a78bfa" },
};

export interface VisualPalette {
	surface: string;
	surface2: string;
	fg: string;
	muted: string;
	border: string;
	accent: string;
	accentInk: string;
	alert: string;
	alertInk: string;
	viz: VizSeries;
	providers: ProviderColors;
}

export interface VisualFonts {
	display: string;
	body: string;
	mono: string;
	ai: string;
}

export interface VisualGeometry {
	minLaneW: number;
	laneGap: number;
	maxBoardW: number;
	maxChatW: number;
	railW: number;
	/** Chat Composer inner padding (px); its gap, corner radius and busy-bar height derive from it (composerMetrics). */
	composerPad: number;
}

export const VISUAL_GEOMETRY_BOUNDS = {
	minLaneW: [120, 600] as const,
	laneGap: [0, 48] as const,
	maxBoardW: [640, 3200] as const,
	maxChatW: [640, 3200] as const,
	railW: [48, 200] as const,
	composerPad: [2, 12] as const,
} as const;

export const VISUAL_GEOMETRY_KEYS = ["minLaneW", "laneGap", "maxBoardW", "maxChatW", "railW", "composerPad"] as const;
export type VisualGeometryKey = (typeof VISUAL_GEOMETRY_KEYS)[number];

export const DEFAULT_VISUAL_GEOMETRY: Readonly<VisualGeometry> = Object.freeze({
	minLaneW: 240,
	laneGap: 12,
	maxBoardW: 1440,
	maxChatW: 1600,
	railW: 76,
	composerPad: 5,
});

export const densityDefaultLaneGap = (density: VisualDensity): number =>
	density === "compact" ? 8 : density === "spacious" ? 16 : 12;

/** Auto Composer padding (`visual.geometry.composerPad` = -1) from density. */
export const densityDefaultComposerPad = (density: VisualDensity): number =>
	density === "compact" ? 3 : density === "spacious" ? 8 : 5;

/**
 * The chat Composer's chrome, compiled from padding, corner radius, density and type scale: inner padding, the gap
 * between its rows, an outer radius concentric with its round Send button at radius >= 6 (square at radius 0), the
 * matching inner radius for its controls, and the busy bar's height. Emitted as --visual-composer-* custom properties.
 */
export const composerMetrics = (id: { density: VisualDensity; radius: number; scale: number; composerPad: number }) => {
	const s = Math.min(1.2, Math.max(0.85, id.scale));
	const r2 = (n: number) => Math.round(n * 2) / 2;
	const pad = r2(id.composerPad * s);
	const gap = r2(Math.max(1, id.composerPad / 2) * s);
	const control = id.density === "compact" ? 28 : id.density === "spacious" ? 36 : 32;
	const radius = r2(Math.min(1, Math.max(0, id.radius) / 6) * (control / 2 + pad));
	const innerRadius = r2(Math.max(0, radius - pad));
	const barH = Math.round((id.density === "compact" ? 20 : id.density === "spacious" ? 26 : 22) * s);
	return { pad, gap, radius, innerRadius, barH, control: Math.round(control * s) };
};

export interface VisualIdentity {
	preset: VisualPresetId;
	layout: VisualLayout;
	density: VisualDensity;
	radius: number;
	hairline: number;
	scale: number;
	geometry: VisualGeometry;
	light: VisualPalette;
	dark: VisualPalette;
	fonts: VisualFonts;
}

export interface VisualScheme extends Omit<VisualIdentity, "preset" | "geometry"> {
	id: VisualPresetId;
	label: string;
	tagline?: string;
	source?: VisualSchemeSource;
	geometry?: Partial<VisualGeometry>;
}

/** @deprecated Use VisualScheme. */
export type VisualPreset = VisualScheme;

export const SAFE_SCHEME_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MAX_VISUAL_SCHEMES = 64;

const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace';
const SYSTEM_FONTS = {
	display: '-apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif',
	body: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
	mono: MONO,
	ai: MONO,
} as const satisfies VisualFonts;

export const FONT_CHOICES = {
	display: [
		{ label: "Editorial Serif (Iowan / Georgia)", value: '"Iowan Old Style", "Palatino Linotype", Georgia, serif' },
		{ label: "Classic Charter", value: 'Charter, "Bitstream Charter", Georgia, serif' },
		{ label: "Swiss Sans (SF Pro / System)", value: SYSTEM_FONTS.display },
		{ label: "Geometric (Avenir / Inter)", value: '"Avenir Next", Inter, -apple-system, system-ui, sans-serif' },
	],
	body: [
		{ label: "Swiss Sans (SF Pro / System)", value: SYSTEM_FONTS.body },
		{ label: "Editorial Serif (Charter / Georgia)", value: 'Charter, "Iowan Old Style", Georgia, serif' },
		{ label: "Humanist Sans (Optima / Gill)", value: 'Optima, "Segoe UI", -apple-system, system-ui, sans-serif' },
	],
	mono: [
		{ label: "SF Mono / Tabular", value: MONO },
		{ label: "Menlo / Consolas", value: 'Menlo, Monaco, Consolas, ui-monospace, monospace' },
	],
	ai: [
		{ label: "Same as Body", value: 'var(--font-body)' },
		{ label: "Distinct Mono Note", value: MONO },
		{ label: "Italic Serif Note", value: 'Charter, Georgia, "Times New Roman", serif' },
		{ label: "Clean UI Sans", value: SYSTEM_FONTS.body },
	],
} as const;

export const VISUAL_PRESETS: Readonly<Record<BuiltinSchemeId, VisualScheme>> = {
	editorial: {
		id: "editorial",
		source: "builtin",
		label: "Editorial",
		tagline: "Warm paper, serif titles, top hairlines, restrained ink",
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
			alert: "#c81e1e",
			alertInk: "#991b1b",
			viz: ["#1f4e79", "#b5382a", "#2e6f56", "#b87a14", "#6b4c8a", "#3d7a80", "#8a5a3c"],
			providers: { gemini: "#1d5bbf", anthropic: "#c95826", openai: "#177f62", local: "#6e4fa8" },
		},
		dark: {
			surface: "#15171a",
			surface2: "#1d2025",
			fg: "#eceae4",
			muted: "#9ca2ac",
			border: "rgba(236,234,228,0.14)",
			accent: "#df707e",
			accentInk: "#f099a4",
			alert: "#ff6b6b",
			alertInk: "#ffa3a3",
			viz: ["#5c9ce6", "#e06d5e", "#4eb58c", "#e0a540", "#a685cc", "#5db5bd", "#c9926b"],
			providers: { gemini: "#5b9bff", anthropic: "#ee7e4e", openai: "#3cc89e", local: "#a78bfa" },
		},
		fonts: {
			display: '"Iowan Old Style", "Palatino Linotype", Georgia, serif',
			body: SYSTEM_FONTS.body,
			mono: MONO,
			ai: MONO,
		},
	},
	studio: {
		id: "studio",
		source: "builtin",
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
			alert: "#c81e1e",
			alertInk: "#991b1b",
			viz: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6"],
			providers: { ...DEFAULT_PROVIDER_COLORS.light },
		},
		dark: {
			surface: "#1a1b1e",
			surface2: "#24262a",
			fg: "#f2f2f2",
			muted: "#a1a1a1",
			border: "rgba(255,255,255,0.11)",
			accent: "#3d9bff",
			accentInk: "#6fb5ff",
			alert: "#ff6b6b",
			alertInk: "#ffa3a3",
			viz: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#22a055", "#9085e9"],
			providers: { ...DEFAULT_PROVIDER_COLORS.dark },
		},
		fonts: { ...SYSTEM_FONTS, ai: SYSTEM_FONTS.body },
	},
	"high-contrast": {
		id: "high-contrast",
		source: "builtin",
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
			alert: "#c81e1e",
			alertInk: "#991b1b",
			viz: ["#0044cc", "#c81e1e", "#046c4e", "#9f580a", "#6c2bd9", "#036672", "#99154b"],
			providers: { gemini: "#0044cc", anthropic: "#b8440c", openai: "#046c4e", local: "#6c2bd9" },
		},
		dark: {
			surface: "#0a0a0a",
			surface2: "#171717",
			fg: "#ffffff",
			muted: "#d4d4d8",
			border: "rgba(255,255,255,0.28)",
			accent: "#66a3ff",
			accentInk: "#99c2ff",
			alert: "#ff6b6b",
			alertInk: "#ffa3a3",
			viz: ["#66a3ff", "#ff6b6b", "#34d399", "#fbbf24", "#c084fc", "#22d3ee", "#f472b6"],
			providers: { gemini: "#66a3ff", anthropic: "#ff8a4c", openai: "#34d399", local: "#c084fc" },
		},
		fonts: { ...SYSTEM_FONTS },
	},
};

// Opt in explicitly. Keeping the public scheme outside the built-ins preserves scheme ranks,
// default selection and the meaning of an instance's own "docs" ID.
export const LOG_PUBLIC_SCHEME: VisualScheme = {
	// Warm paper and forest green
	id: "docs",
	label: "Log public",
	layout: "compact",
	density: "compact",
	light: {
		surface: "#F7F7F5",
		surface2: "#FFFFFF",
		fg: "#000000",
		muted: "#3F403A",
		border: "#BEBFB0",
		accent: "#007854",
		accentInk: "#007854",
		alert: "#c81e1e",
		alertInk: "#991b1b",
		viz: ["#007854", "#103228", "#11A271", "#3F403A", "#7F8075", "#007854", "#103228"],
		providers: { gemini: "#0044cc", anthropic: "#b8440c", openai: "#046c4e", local: "#6c2bd9" },
	},
	dark: {
		surface: "#0B251D",
		surface2: "#103228",
		fg: "#FFFFFF",
		muted: "#BEBFB0",
		border: "rgba(220,247,234,0.23)",
		accent: "#25FAA1",
		accentInk: "#25FAA1",
		alert: "#ff6b6b",
		alertInk: "#ffa3a3",
		viz: ["#25FAA1", "#11A271", "#DCF7EA", "#9CBBAE", "#BEBFB0", "#25FAA1", "#11A271"],
		providers: { gemini: "#66a3ff", anthropic: "#ff8a4c", openai: "#34d399", local: "#c084fc" },
	},
	fonts: { ...SYSTEM_FONTS },
	radius: 8,
	hairline: 1,
	scale: 0.85,
};

export const BUILTIN_SCHEMES: readonly VisualScheme[] = Object.freeze(Object.values(VISUAL_PRESETS));

// Any CSS color form: hex, named/system keywords, and color functions (one level of nesting for color-mix / var /
// light-dark). The character classes exclude `;{}<>\\"'` and `url(`-style payloads stay inert inside a declaration.
const COLOR_FN = "(?:rgba?|hsla?|hwb|lab|lch|oklch|oklab|color|color-mix|light-dark|var)";
const COLOR_ARG = "[0-9a-zA-Z.,%/\\s#+-]";
export const SAFE_COLOR_RE = new RegExp(
	`^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,32}|${COLOR_FN}\\((?:${COLOR_ARG}|${COLOR_FN}\\(${COLOR_ARG}*\\))+\\))$`,
);
export const SAFE_FONT_RE = /^[a-zA-Z0-9\s,"'._()-]+$/;

export const isSafeColor = (v: unknown): v is string =>
	typeof v === "string" && v.trim().length > 0 && v.trim().length <= 200 && SAFE_COLOR_RE.test(v.trim());

export const isSafeFont = (v: unknown): v is string => {
	if (typeof v !== "string") return false;
	const t = v.trim();
	return !!t && t.length <= 240 && !/url\(|expression\(|[;{}<>\\]/i.test(t) && SAFE_FONT_RE.test(t);
};

/** Split a comma list of colors at top level only, so `color-mix(in oklab, red, blue)` stays one entry. */
export const splitColorList = (v: string): string[] => {
	const out: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of v) {
		if (ch === "(") depth++;
		else if (ch === ")") depth = Math.max(0, depth - 1);
		if (ch === "," && depth === 0) {
			out.push(cur.trim());
			cur = "";
		} else cur += ch;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
};

/** A comma list (or array) of 1–7 valid colors. */
export const isSafeColorList = (v: unknown): boolean => {
	const parts = Array.isArray(v) ? v : typeof v === "string" ? splitColorList(v) : undefined;
	return !!parts && parts.length >= 1 && parts.length <= 7 && parts.every(isSafeColor);
};

const cleanColor = (v: unknown, fallback: string): string => (isSafeColor(v) ? v.trim() : fallback);
const cleanFont = (v: unknown, fallback: string): string => (isSafeFont(v) ? v.trim() : fallback);

const cleanViz = (v: unknown, fallback: VizSeries): VizSeries => {
	const parts = (Array.isArray(v) ? v : typeof v === "string" ? splitColorList(v) : [])
		.filter(isSafeColor)
		.map((s) => s.trim());
	if (!parts.length) return [...fallback] as VizSeries;
	const out: string[] = [];
	for (let i = 0; i < 7; i++) out.push(parts[i] ?? fallback[i]);
	return out as VizSeries;
};

const clampNum = (v: unknown, min: number, max: number, fallback: number): number =>
	typeof v === "number" && Number.isFinite(v) && v >= min ? Math.min(max, v) : fallback;

const parseGeometryPartial = (raw: unknown, base?: Partial<VisualGeometry>): Partial<VisualGeometry> | undefined => {
	const out: Partial<VisualGeometry> = base ? { ...base } : {};
	if (isObj(raw)) {
		for (const k of VISUAL_GEOMETRY_KEYS) {
			const v = raw[k];
			const [min, max] = VISUAL_GEOMETRY_BOUNDS[k];
			if (typeof v === "number" && Number.isFinite(v) && v >= min) out[k] = Math.min(max, v);
		}
	}
	return Object.keys(out).length ? out : undefined;
};

const resolveGeometry = (
	density: VisualDensity,
	schemeGeometry?: Partial<VisualGeometry>,
	raw: Record<string, unknown> = {},
): VisualGeometry => {
	const baseMinLaneW = schemeGeometry?.minLaneW ?? DEFAULT_VISUAL_GEOMETRY.minLaneW;
	const baseLaneGap = schemeGeometry?.laneGap ?? densityDefaultLaneGap(density);
	const baseMaxBoardW = schemeGeometry?.maxBoardW ?? DEFAULT_VISUAL_GEOMETRY.maxBoardW;
	const baseMaxChatW = schemeGeometry?.maxChatW ?? DEFAULT_VISUAL_GEOMETRY.maxChatW;
	const baseRailW = schemeGeometry?.railW ?? DEFAULT_VISUAL_GEOMETRY.railW;
	const baseComposerPad = schemeGeometry?.composerPad ?? densityDefaultComposerPad(density);
	return {
		minLaneW: clampNum(raw["visual.geometry.minLaneW"], ...VISUAL_GEOMETRY_BOUNDS.minLaneW, baseMinLaneW),
		laneGap: clampNum(raw["visual.geometry.laneGap"], ...VISUAL_GEOMETRY_BOUNDS.laneGap, baseLaneGap),
		maxBoardW: clampNum(raw["visual.geometry.maxBoardW"], ...VISUAL_GEOMETRY_BOUNDS.maxBoardW, baseMaxBoardW),
		maxChatW: clampNum(raw["visual.geometry.maxChatW"], ...VISUAL_GEOMETRY_BOUNDS.maxChatW, baseMaxChatW),
		railW: clampNum(raw["visual.geometry.railW"], ...VISUAL_GEOMETRY_BOUNDS.railW, baseRailW),
		composerPad: clampNum(raw["visual.geometry.composerPad"], ...VISUAL_GEOMETRY_BOUNDS.composerPad, baseComposerPad),
	};
};

const isLayout = (v: unknown): v is VisualLayout => v === "editorial" || v === "compact" || v === "gallery";
const isDensity = (v: unknown): v is VisualDensity => v === "comfortable" || v === "compact" || v === "spacious";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const cleanText = (v: unknown, max: number): string | undefined => {
	if (typeof v !== "string") return undefined;
	const t = v.replace(/[\u0000-\u001f<>]/g, "").trim();
	return t ? t.slice(0, max) : undefined;
};

const cleanProviders = (v: unknown, fallback: ProviderColors): ProviderColors => {
	const r = isObj(v) ? v : {};
	return {
		gemini: cleanColor(r.gemini, fallback.gemini),
		anthropic: cleanColor(r.anthropic, fallback.anthropic),
		openai: cleanColor(r.openai, fallback.openai),
		local: cleanColor(r.local, fallback.local),
	};
};

// Accent/alert inks follow their base color unless the base color itself was overridden.
const mergePalette = (raw: unknown, base: VisualPalette): VisualPalette => {
	const r = isObj(raw) ? raw : {};
	const accent = cleanColor(r.accent, base.accent);
	const alert = cleanColor(r.alert, base.alert);
	return {
		surface: cleanColor(r.surface, base.surface),
		surface2: cleanColor(r.surface2, base.surface2),
		fg: cleanColor(r.fg, base.fg),
		muted: cleanColor(r.muted, base.muted),
		border: cleanColor(r.border, base.border),
		accent,
		accentInk: cleanColor(r.accentInk, accent === base.accent ? base.accentInk : accent),
		alert,
		alertInk: cleanColor(r.alertInk, alert === base.alert ? base.alertInk : alert),
		viz: cleanViz(r.viz, base.viz),
		providers: cleanProviders(r.providers, base.providers),
	};
};

const unwrapSchemes = (raw: unknown): unknown => {
	let v = raw;
	if (typeof v === "string") {
		const t = v.trim();
		if (!t) return [];
		try {
			v = JSON.parse(t);
		} catch {
			return [];
		}
	}
	if (isObj(v) && Array.isArray(v.schemes)) return v.schemes;
	return v;
};

/**
 * Sanitize an untrusted scheme list (array, `{ schemes: [...] }`, or a JSON string of either) into full schemes.
 * Entries without a valid slug id, duplicates, and anything past MAX_VISUAL_SCHEMES are skipped; every missing or
 * invalid field falls back to the entry's `base` (a built-in or earlier entry), its same-id built-in, or editorial.
 */
export const parseVisualSchemes = (raw: unknown, source: VisualSchemeSource = "config"): VisualScheme[] => {
	const list = unwrapSchemes(raw);
	if (!Array.isArray(list)) return [];
	const out: VisualScheme[] = [];
	const seen = new Set<string>();
	for (const entry of list) {
		if (out.length >= MAX_VISUAL_SCHEMES) break;
		if (!isObj(entry) || typeof entry.id !== "string" || !SAFE_SCHEME_ID_RE.test(entry.id) || seen.has(entry.id)) continue;
		const id = entry.id;
		const baseId = typeof entry.base === "string" ? entry.base : undefined;
		const base: VisualScheme =
			(baseId && (out.find((s) => s.id === baseId) ?? VISUAL_PRESETS[baseId as BuiltinSchemeId])) ||
			VISUAL_PRESETS[id as BuiltinSchemeId] ||
			VISUAL_PRESETS.editorial;
		const fonts = isObj(entry.fonts) ? entry.fonts : {};
		const tagline = cleanText(entry.tagline, 200);
		const geometry = parseGeometryPartial(entry.geometry, base.geometry);
		seen.add(id);
		out.push({
			id,
			label: cleanText(entry.label, 80) ?? id,
			...(tagline ? { tagline } : {}),
			source,
			layout: isLayout(entry.layout) ? entry.layout : base.layout,
			density: isDensity(entry.density) ? entry.density : base.density,
			radius: clampNum(entry.radius, 0, 10, base.radius),
			hairline: clampNum(entry.hairline, 0.5, 2, base.hairline),
			scale: clampNum(entry.scale, 0.85, 1.2, base.scale),
			...(geometry ? { geometry } : {}),
			light: mergePalette(entry.light, base.light),
			dark: mergePalette(entry.dark, base.dark),
			fonts: {
				display: cleanFont(fonts.display, base.fonts.display),
				body: cleanFont(fonts.body, base.fonts.body),
				mono: cleanFont(fonts.mono, base.fonts.mono),
				ai: cleanFont(fonts.ai, base.fonts.ai),
			},
		});
	}
	return out;
};

/**
 * Strict validation for config writes (`visual.schemes`): returns why the value is unacceptable, or undefined.
 * Unlike parseVisualSchemes (which sanitizes on read), any malformed JSON, bad id, or unsafe color is rejected.
 */
export const visualSchemesProblem = (raw: unknown): string | undefined => {
	let v = raw;
	if (typeof v === "string") {
		if (!v.trim()) return undefined;
		try {
			v = JSON.parse(v);
		} catch {
			return "not valid JSON";
		}
	}
	if (isObj(v) && Array.isArray(v.schemes)) v = v.schemes;
	if (!Array.isArray(v)) return "expected a JSON array of schemes";
	if (v.length > MAX_VISUAL_SCHEMES) return `at most ${MAX_VISUAL_SCHEMES} schemes`;
	const ids = new Set<string>();
	for (const [i, s] of v.entries()) {
		const at = `scheme ${i + 1}`;
		if (!isObj(s)) return `${at} is not an object`;
		if (typeof s.id !== "string" || !SAFE_SCHEME_ID_RE.test(s.id)) return `${at} needs an id like "my-scheme"`;
		if (ids.has(s.id)) return `duplicate scheme id "${s.id}"`;
		ids.add(s.id);
		if (s.base !== undefined && (typeof s.base !== "string" || !SAFE_SCHEME_ID_RE.test(s.base))) return `${s.id}: invalid base`;
		if (s.label !== undefined && (typeof s.label !== "string" || s.label.length > 80)) return `${s.id}: invalid label`;
		if (s.tagline !== undefined && (typeof s.tagline !== "string" || s.tagline.length > 200)) return `${s.id}: invalid tagline`;
		if (s.layout !== undefined && !isLayout(s.layout)) return `${s.id}: invalid layout`;
		if (s.density !== undefined && !isDensity(s.density)) return `${s.id}: invalid density`;
		for (const [k, min, max] of [["radius", 0, 10], ["hairline", 0.5, 2], ["scale", 0.85, 1.2]] as const) {
			const n = s[k];
			if (n !== undefined && (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max)) return `${s.id}: ${k} must be ${min}–${max}`;
		}
		if (s.geometry !== undefined) {
			if (!isObj(s.geometry)) return `${s.id}: geometry must be an object`;
			for (const [gk, gv] of Object.entries(s.geometry)) {
				if (!(VISUAL_GEOMETRY_KEYS as readonly string[]).includes(gk)) return `${s.id}: unknown geometry "${gk}"`;
				const [min, max] = VISUAL_GEOMETRY_BOUNDS[gk as VisualGeometryKey];
				if (typeof gv !== "number" || !Number.isFinite(gv) || gv < min || gv > max) {
					return `${s.id}: geometry.${gk} must be ${min}–${max}`;
				}
			}
		}
		for (const mode of ["light", "dark"] as const) {
			const p = s[mode];
			if (p === undefined) continue;
			if (!isObj(p)) return `${s.id}: ${mode} must be an object`;
			for (const [k, c] of Object.entries(p)) {
				if (k === "viz") {
					if (!isSafeColorList(c)) return `${s.id}: ${mode}.viz must list 1–7 colors`;
				} else if (k === "providers") {
					if (!isObj(c)) return `${s.id}: ${mode}.providers must be an object`;
					for (const [pk, pv] of Object.entries(c)) {
						if (!(PROVIDER_KEYS as readonly string[]).includes(pk)) return `${s.id}: unknown provider "${pk}"`;
						if (!isSafeColor(pv)) return `${s.id}: ${mode}.providers.${pk} is not a color`;
					}
				} else if (!isSafeColor(c)) return `${s.id}: ${mode}.${k} is not a color`;
			}
		}
		if (s.fonts !== undefined) {
			if (!isObj(s.fonts)) return `${s.id}: fonts must be an object`;
			for (const [k, f] of Object.entries(s.fonts)) if (!isSafeFont(f)) return `${s.id}: fonts.${k} is not a safe font stack`;
		}
	}
	return undefined;
};

/**
 * The ordered registry: custom schemes first (instance schemes in declared order, a config scheme with the same id
 * replacing it in place, then new config schemes), followed by every built-in not already overridden.
 */
export const mergeVisualSchemes = (
	instanceSchemes: readonly VisualScheme[] = [],
	configSchemes: readonly VisualScheme[] = [],
	builtinPresets: readonly VisualScheme[] = BUILTIN_SCHEMES,
): VisualScheme[] => {
	const custom: VisualScheme[] = [];
	for (const s of instanceSchemes) if (!custom.some((c) => c.id === s.id)) custom.push(s);
	for (const s of configSchemes) {
		const at = custom.findIndex((c) => c.id === s.id);
		if (at >= 0) custom[at] = s;
		else custom.push(s);
	}
	const ids = new Set(custom.map((s) => s.id));
	return [...custom, ...builtinPresets.filter((b) => !ids.has(b.id))];
};

/** Positional alias for a scheme's rank in the registry. */
export const schemeRankAlias = (index: number): string =>
	index === 0 ? "primary" : index === 1 ? "secondary" : index === 2 ? "tertiary" : `scheme-${index + 1}`;

/** Human rank tag: Primary, Secondary, Tertiary, #4, ... */
export const schemeRankLabel = (index: number): string =>
	index === 0 ? "Primary" : index === 1 ? "Secondary" : index === 2 ? "Tertiary" : `#${index + 1}`;

const PALETTE_KEYS = ["surface", "surface2", "fg", "muted", "border", "accent", "alert"] as const;

/**
 * Resolve config into the active identity. `visual.preset` is looked up in the merged registry (`extraSchemes` ahead
 * of built-ins); unset picks the registry's first scheme, empty or unknown falls back to editorial. Then any
 * `visual.*` field overrides apply on top.
 */
export const resolveVisualIdentity = (
	raw: Record<string, unknown> = {},
	extraSchemes: readonly VisualScheme[] = [],
): VisualIdentity => {
	const registry = mergeVisualSchemes([], extraSchemes, BUILTIN_SCHEMES);
	const rawPreset = raw["visual.preset"];
	const fallback = registry.find((s) => s.id === "editorial") ?? registry[0] ?? VISUAL_PRESETS.editorial;
	const base =
		rawPreset === undefined || rawPreset === null
			? (registry[0] ?? fallback)
			: typeof rawPreset === "string"
				? (registry.find((s) => s.id === rawPreset.trim()) ?? fallback)
				: fallback;

	const palette = (mode: "light" | "dark"): VisualPalette => {
		const providers: Record<string, unknown> = {};
		for (const k of PROVIDER_KEYS) providers[k] = raw[`visual.${mode}.provider.${k}`];
		const over: Record<string, unknown> = { viz: raw[`visual.${mode}.viz`], providers };
		for (const k of PALETTE_KEYS) over[k] = raw[`visual.${mode}.${k}`];
		return mergePalette(over, base[mode]);
	};

	const density: VisualDensity = isDensity(raw["visual.density"]) ? raw["visual.density"] : base.density;
	return {
		preset: base.id,
		layout: isLayout(raw["visual.layout"]) ? raw["visual.layout"] : base.layout,
		density,
		radius: clampNum(raw["visual.radius"], 0, 10, base.radius),
		hairline: clampNum(raw["visual.hairline"], 0.5, 2, base.hairline),
		scale: clampNum(raw["visual.scale"], 0.85, 1.2, base.scale),
		geometry: resolveGeometry(density, base.geometry, raw),
		light: palette("light"),
		dark: palette("dark"),
		fonts: {
			display: cleanFont(raw["visual.font.display"], base.fonts.display),
			body: cleanFont(raw["visual.font.body"], base.fonts.body),
			mono: cleanFont(raw["visual.font.mono"], base.fonts.mono),
			ai: cleanFont(raw["visual.font.ai"], base.fonts.ai),
		},
	};
};

// Namespaced tokens for host components (circuits, Topos, modals) that must never clobber the host app's own
// --muted/--accent/--border.
const circuitPaletteVars = (p: VisualPalette): string[] => [
	`--circuit-ink:${p.fg}`,
	`--circuit-muted:${p.muted}`,
	`--circuit-surface:${p.surface}`,
	`--circuit-surface-2:${p.surface2}`,
	`--circuit-border:${p.border}`,
	`--circuit-accent:${p.accent}`,
	`--circuit-alert:${p.alert}`,
];

const circuitGeometryVars = (g: { radius: number; hairline: number }): string[] => [
	`--circuit-radius:${g.radius}px`,
	`--circuit-hairline:${g.hairline}px`,
];

const layoutGeometryVars = (g: VisualGeometry): string[] => [
	`--visual-min-lane-w:${g.minLaneW}px`,
	`--visual-lane-gap:${g.laneGap}px`,
	`--visual-max-board-w:${g.maxBoardW}px`,
	`--visual-max-chat-w:${g.maxChatW}px`,
	`--visual-rail-w:${g.railW}px`,
];

const composerVars = (id: { density: VisualDensity; radius: number; scale: number; composerPad: number }): string[] => {
	const c = composerMetrics(id);
	return [
		`--visual-composer-pad:${c.pad}px`,
		`--visual-composer-gap:${c.gap}px`,
		`--visual-composer-radius:${c.radius}px`,
		`--visual-composer-inner-radius:${c.innerRadius}px`,
		`--visual-composer-bar-h:${c.barH}px`,
		`--visual-composer-control:${c.control}px`,
	];
};

const hostVisualMetricsVars = (id: VisualIdentity): string[] => {
	const d = densityMetrics(id.density);
	return [
		...composerVars({ ...id, composerPad: id.geometry.composerPad }),
		`--visual-radius:${id.radius}px`,
		`--visual-hairline:${id.hairline}px`,
		`--visual-scale:${id.scale}`,
		`--visual-pad:${d.pad}`,
		`--visual-gap:${d.gap}`,
		`--visual-lh:${d.lineHeight}`,
	];
};

// Semantic model-provider colors shared across Usage, artifacts, live blocks, and host UI.
const providerVars = (p: VisualPalette): string[] =>
	PROVIDER_KEYS.flatMap((k) => [
		`--provider-${k}:${p.providers[k]}`,
		`--provider-${k}-alt:color-mix(in oklab,${p.providers[k]} 62%,#ffffff)`,
	]);

const paletteVars = (p: VisualPalette): string =>
	[
		`--surface:${p.surface}`,
		`--surface-2:${p.surface2}`,
		`--fg:${p.fg}`,
		`--muted:${p.muted}`,
		`--border:${p.border}`,
		`--accent:${p.accent}`,
		`--accent-ink:${p.accentInk}`,
		`--alert:${p.alert}`,
		`--alert-ink:${p.alertInk}`,
		...p.viz.map((c, i) => `--viz-${i + 1}:${c}`),
		...providerVars(p),
		...circuitPaletteVars(p),
		// Map shadcn / @log/ui tokens so React artifacts inherit root identity seamlessly
		`--background:${p.surface}`,
		`--foreground:${p.fg}`,
		`--card:${p.surface}`,
		`--card-foreground:${p.fg}`,
		`--muted-foreground:${p.muted}`,
		`--primary:${p.accent}`,
		`--destructive:${p.alert}`,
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

type Geometry = Omit<VisualIdentity, "preset" | "light" | "dark" | "geometry"> & { geometry?: Partial<VisualGeometry> };

const sharedVars = (id: Geometry): string => {
	const d = densityMetrics(id.density);
	const l = layoutMetrics(id.layout);
	const g = resolveGeometry(id.density, id.geometry);
	return [
		`--font-display:${id.fonts.display}`,
		`--font-body:${id.fonts.body}`,
		`--font-sans:${id.fonts.body}`,
		`--font-mono:${id.fonts.mono}`,
		`--font-ai:${id.fonts.ai}`,
		`--radius:${id.radius}px`,
		`--hairline:${id.hairline}px`,
		...circuitGeometryVars(id),
		...layoutGeometryVars(g),
		...composerVars({ ...id, composerPad: g.composerPad }),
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

const NOT_LIGHT_ROOT = ':root:not(.light):not([data-theme="light"])';

/**
 * Coexisting `[data-scheme="<id>"]` scopes for every registered scheme, each also reachable through its positional
 * rank alias (primary / secondary / tertiary / scheme-<n>) unless an explicit scheme id already claims that alias.
 * The active scheme's scope carries the resolved identity (including `visual.*` overrides).
 */
const schemeScopesCss = (id: VisualIdentity, schemes: readonly VisualScheme[], media: boolean): string[] => {
	const ids = new Set(schemes.map((s) => s.id));
	const out: string[] = [];
	schemes.forEach((scheme, index) => {
		if (!SAFE_SCHEME_ID_RE.test(scheme.id)) return;
		const alias = schemeRankAlias(index);
		const names = ids.has(alias) && alias !== scheme.id ? [scheme.id] : [...new Set([scheme.id, alias])];
		const sel = names.map((n) => `[data-scheme="${n}"]`);
		const s: Geometry & { light: VisualPalette; dark: VisualPalette } = scheme.id === id.preset ? id : scheme;
		const light = paletteVars(s.light);
		const dark = paletteVars(s.dark);
		out.push(
			`:where(${sel.join(",")}){${sharedVars(s)};${light};font-family:var(--font-body);color:var(--fg);background-color:var(--surface)}`,
		);
		if (media)
			out.push(
				`@media (prefers-color-scheme:dark){:where(${sel.map((x) => `${NOT_LIGHT_ROOT} ${x},${NOT_LIGHT_ROOT}${x}`).join(",")}){color-scheme:dark;${dark}}}`,
			);
		out.push(
			`:where(${sel.map((x) => `.dark ${x},[data-theme="dark"] ${x},${x}.dark,${x}[data-theme="dark"]`).join(",")}){color-scheme:dark;${dark}}`,
			`:where(${sel.map((x) => `${x}.light,${x}[data-theme="light"]`).join(",")}){color-scheme:light;${light}}`,
		);
	});
	return out;
};

export type VisualCssScope = "root" | "surface" | "host";

/**
 * Compile the resolved root visual identity into a single CSS token + arrangement sheet.
 * - `scope: "root"` targets `:where(:root)` (for `/api/visual/tokens.css`, chat `live` blocks, and sandboxed artifact frames).
 * - `scope: "surface"` targets `:where([data-visual-surface])` (for Markdown artifacts & Design Kit previews inside the host app).
 * - `scope: "host"` sets only namespaced `--circuit-*` tokens on the host document root (never the host's own
 *   --accent/--muted), for circuits, Topos, artifacts and modals in the host app.
 * With `schemes`, every scheme also gets its coexisting `[data-scheme]` scope and rank alias.
 */
export const renderVisualCss = (
	id: VisualIdentity,
	opts: { scope?: VisualCssScope; schemes?: readonly VisualScheme[] } = {},
): string => {
	const scope = opts.scope ?? "root";
	const common = sharedVars(id);
	const light = paletteVars(id.light);
	const dark = paletteVars(id.dark);
	const schemes = opts.schemes?.length ? schemeScopesCss(id, opts.schemes, scope === "root") : [];

	if (scope === "host") {
		return [
			`:where(:root){${[...circuitPaletteVars(id.light), ...providerVars(id.light), ...circuitGeometryVars(id), ...layoutGeometryVars(id.geometry), ...hostVisualMetricsVars(id)].join(";")}}`,
			`:where(:root.dark,:root[data-theme="dark"]){${[...circuitPaletteVars(id.dark), ...providerVars(id.dark)].join(";")}}`,
			...schemes,
		].join("\n");
	}

	if (scope === "surface") {
		return [
			`:where([data-visual-surface]){${common};${light};font-family:var(--font-body);font-size:calc(14px * var(--visual-scale));line-height:var(--visual-lh);color:var(--fg);background-color:var(--surface)}`,
			`:where(.dark [data-visual-surface],[data-visual-surface][data-theme="dark"]){${dark}}`,
			`:where([data-visual-surface][data-theme="light"]){${light}}`,
			`:where([data-visual-surface] h1,[data-visual-surface] h2,[data-visual-surface] h3){font-family:var(--font-display);font-weight:var(--visual-heading-weight);letter-spacing:var(--visual-heading-tracking);color:var(--fg)}`,
			`:where([data-visual-surface][data-visual-layout="editorial"] h2){border-top:var(--hairline) solid var(--border);padding-top:0.65em}`,
			`:where([data-visual-surface] a){color:var(--accent-ink)}`,
			`:where([data-visual-surface] hr){border:0;border-top:var(--hairline) solid var(--border)}`,
			`:where([data-visual-surface] table){width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}`,
			`:where([data-visual-surface] th){border-bottom:calc(var(--hairline) * 1.5) solid var(--fg);padding:var(--visual-table-py) 8px;text-align:left;font-weight:600}`,
			`:where([data-visual-surface] td){border-bottom:var(--hairline) solid var(--border);padding:var(--visual-table-py) 8px}`,
			`:where([data-visual-surface] code,[data-visual-surface] pre){font-family:var(--font-mono)}`,
			`:where([data-visual-surface] .ai-note,[data-visual-surface] [data-ai-note]){font-family:var(--font-ai);font-size:0.9em;color:var(--muted);border-left:calc(var(--hairline) * 2) solid var(--accent);padding-left:10px}`,
			`:where([data-visual-surface] .alert,[data-visual-surface] [data-alert]){color:var(--alert-ink);border-left:calc(var(--hairline) * 2) solid var(--alert);padding-left:10px}`,
			`:where([data-visual-surface] .source-footer){margin-top:var(--visual-gap);padding-top:8px;border-top:var(--hairline) solid var(--border);font-size:0.78em;color:var(--muted)}`,
			...schemes,
		].join("\n");
	}

	return [
		`:where(:root){color-scheme:light dark;${common};${light}}`,
		`:where(:root.dark,:root[data-theme="dark"]){color-scheme:dark;${dark}}`,
		`:where(:root[data-theme="light"]){color-scheme:light}`,
		`@media (prefers-color-scheme:dark){:where(${NOT_LIGHT_ROOT}){color-scheme:dark;${dark}}}`,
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
		`:where(.alert,[data-alert]){color:var(--alert-ink);border-left:calc(var(--hairline) * 2) solid var(--alert);padding-left:10px}`,
		`:where(.source-footer){margin-top:var(--visual-gap);padding-top:8px;border-top:var(--hairline) solid var(--border);font-size:0.78em;color:var(--muted)}`,
		...schemes,
	].join("\n");
};

/** Plain serializable form of a scheme (no `source`), as stored in `visual.schemes`. */
export const schemeToJson = (s: VisualScheme): Omit<VisualScheme, "source"> => ({
	id: s.id,
	label: s.label,
	...(s.tagline ? { tagline: s.tagline } : {}),
	layout: s.layout,
	density: s.density,
	radius: s.radius,
	hairline: s.hairline,
	scale: s.scale,
	...(s.geometry ? { geometry: { ...s.geometry } } : {}),
	light: { ...s.light, viz: [...s.light.viz] as VizSeries, providers: { ...s.light.providers } },
	dark: { ...s.dark, viz: [...s.dark.viz] as VizSeries, providers: { ...s.dark.providers } },
	fonts: { ...s.fonts },
});

export const DEFAULT_VISUAL_IDENTITY: VisualIdentity = resolveVisualIdentity({});
