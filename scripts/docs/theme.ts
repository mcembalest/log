// The docs' one declarative color and font profile, compiled through Log's own visual identity compiler
// (web/src/lib/visual-tokens.ts). Edit PROFILE, then run `bun run docs:build`. It feeds:
//   - docs/index.html: the light, dark and [data-scheme="secondary"] variables and the font stacks (docsThemeCss)
//   - docs/codemode-map.svg: the headline's palette, since it enlarges the headline (headlineTokens, standaloneTokens)
//   - web/src/components/teach/thread-map.svg: thread-map.template.svg with every {{color.*}} and {{font.*}} resolved
//     to a literal (compileHeadlineSvg), because GitHub renders the README's picture without any site CSS
// Vendor marks and the miniature artifact pictures are literal in the template: they are artwork, not theme.
// Pure: no file, environment or home-folder reads.
import {
	isSafeColor,
	parseVisualSchemes,
	resolveVisualIdentity,
	schemeRankAlias,
	VISUAL_PRESETS,
	visualSchemesProblem,
	type VisualFonts,
	type VisualIdentity,
	type VisualPalette,
} from "../../web/src/lib/visual-tokens.ts";

type Mode = "light" | "dark";
type CorePalette = Pick<VisualPalette, "surface" | "surface2" | "fg" | "muted" | "border" | "accent" | "alert"> & { viz?: string[] };

/** A VisualScheme entry, plus the named colors its publication needs beyond the shared palette. */
export interface PublicationScheme {
	id: string;
	label: string;
	light: CorePalette;
	dark: CorePalette;
	fonts: VisualFonts;
	radius?: number;
	extra: Record<Mode, Record<string, string>>;
}

export interface PublicationProfile {
	/** The docs site, in rank order: the first is :root, the second [data-scheme="secondary"]. */
	docs: readonly PublicationScheme[];
	/** The headline diagram. One look everywhere, so light and dark are the same. */
	headline: PublicationScheme;
}

// The docs wear the app's stock look. Its page chrome is web/src/index.css's :root and .dark, which this file can't read
// (it is pure), so the values are here verbatim and theme.test.ts fails if one drifts:
//   surface --background, surface2 --muted, fg --foreground, muted --muted-foreground, border --border,
//   accent --color-brand-text, alert --destructive, card --card, radius --radius (0.625rem)
// Type is the built-in Studio scheme's, behind the app's Geist where a reader has it: the page embeds no font file.
const STUDIO = VISUAL_PRESETS.studio;
const HIGH_CONTRAST = VISUAL_PRESETS["high-contrast"];
const DOCS_FONTS: VisualFonts = {
	...STUDIO.fonts,
	display: `"Geist Variable", Geist, ${STUDIO.fonts.display}`,
	body: `"Geist Variable", Geist, ${STUDIO.fonts.body}`,
};
// circuit-styles.css's --circuit-accent-soft. Accent text keeps AA on it.
const tint = (accent: string) => `color-mix(in oklab, ${accent} 8%, transparent)`;

const HEADLINE_FONT = "Geist Variable,-apple-system,BlinkMacSystemFont,Segoe UI,Arial,sans-serif";
const HEADLINE_PALETTE: CorePalette = {
	surface: "#ffffff",
	surface2: "#f7f8fa",
	fg: "#24303a",
	muted: "#66707a",
	border: "#8a949b",
	accent: "#0d6e66",
	alert: "#c04a22",
	viz: ["#2b5c8f"],
};
const HEADLINE_EXTRA = {
	// The devices, each with its own wires to the clients, and the private network around them
	phoneEdge: "#9ba9b5",
	laptopEdge: "#74828e",
	desktopEdge: "#a1aab1",
	network: "#f1f6f4",
	networkLine: "#a4b9b2",
	networkMesh: "#99aaa6",
	// Client windows
	windowBar: "#f3f5f7",
	windowPane: "#fafbfc",
	windowLine: "#d5dde4",
	windowLabel: "#52616b",
	// Log itself: warm paper
	log: "#fcfaf7",
	logLine: "#beb6ab",
	logTop: "#a79f95",
	logLabel: "#493b2d",
	mainLine: "#e5e0d9",
	// Rooms and the rooms inside them
	roomLine: "#d6dce1",
	roomTab: "#edf0f3",
	subroom: "#f1f4f6",
	subroomLine: "#ccd5dc",
	subroomTab: "#e9eef2",
	outline: "#5b6874",
	// Time running down each thread
	mainTime: "#c2ccd6",
	roomTime: "#ccd5de",
	subroomTime: "#c4cfd9",
	artifactTime: "#d2dbe3",
	versionTime: "#b8c3cd",
	// Messages
	ownerBubble: "#d7e3ef",
	ownerBubbleLine: "#abc1d8",
	ownerText: "#5d7a96",
	replyBubble: "#eef2f5",
	replyBubbleLine: "#d1d9e1",
	miniBubbleLine: "#cdd6df",
	textLine: "#9aa6b2",
	// The work layer below the threads
	workLayer: "#f0f3f5",
	workLayerLine: "#d0d8de",
	bracket: "#abb7c1",
	// Small glyphs
	glyphLine: "#cdd2d5",
	glyphThread: "#cbd0d3",
};

export const PROFILE: PublicationProfile = {
	docs: [
		{
			id: "docs",
			label: "Log app",
			light: {
				surface: "oklch(1 0 0)",
				surface2: "oklch(0.97 0 0)",
				fg: "oklch(0.145 0 0)",
				muted: "oklch(0.535 0 0)",
				border: "oklch(0.922 0 0)",
				accent: "#006adc",
				alert: "oklch(0.577 0.245 27.325)",
			},
			dark: {
				surface: "oklch(0.145 0 0)",
				surface2: "oklch(0.269 0 0)",
				fg: "oklch(0.985 0 0)",
				muted: "oklch(0.708 0 0)",
				border: "oklch(1 0 0 / 10%)",
				accent: "#3d9bff",
				alert: "oklch(0.704 0.191 22.216)",
			},
			fonts: DOCS_FONTS,
			radius: 10,
			extra: { light: { tint: tint("#006adc"), card: "oklch(1 0 0)" }, dark: { tint: tint("#3d9bff"), card: "oklch(0.205 0 0)" } },
		},
		{
			// The built-in High-Contrast scheme, for figures that benefit from crisp blue and red separation. Its surfaces
			// are the app's own white and near-black, so these figures sit on the page like the others.
			id: "docs-contrast",
			label: "High-Contrast",
			light: HIGH_CONTRAST.light,
			dark: HIGH_CONTRAST.dark,
			fonts: DOCS_FONTS,
			extra: {
				light: { tint: tint(HIGH_CONTRAST.light.accent), card: HIGH_CONTRAST.light.surface },
				dark: { tint: tint(HIGH_CONTRAST.dark.accent), card: HIGH_CONTRAST.dark.surface2 },
			},
		},
	],
	headline: {
		id: "headline",
		label: "Headline diagram",
		light: HEADLINE_PALETTE,
		dark: HEADLINE_PALETTE,
		fonts: { display: HEADLINE_FONT, body: HEADLINE_FONT, mono: "ui-monospace, monospace", ai: HEADLINE_FONT },
		extra: { light: HEADLINE_EXTRA, dark: HEADLINE_EXTRA },
	},
};

/** Why a profile can't be published, or undefined. The shared strict scheme validation, then the extra colors. */
export function profileProblem(profile: PublicationProfile): string | undefined {
	if (profile.docs.length !== 2) return "docs needs exactly a primary and a secondary scheme";
	const all = [...profile.docs, profile.headline];
	const problem = visualSchemesProblem(all);
	if (problem) return problem;
	for (const s of profile.docs) for (const mode of ["light", "dark"] as const) for (const k of ["tint", "card"]) if (!s.extra[mode][k]) return `${s.id}: extra.${mode}.${k} is missing`;
	for (const s of all)
		for (const mode of ["light", "dark"] as const)
			for (const [k, c] of Object.entries(s.extra[mode])) if (!isSafeColor(c)) return `${s.id}: extra.${mode}.${k} is not a color`;
	return undefined;
}

type Resolved = { identity: VisualIdentity; extra: PublicationScheme["extra"] };

function resolve(profile: PublicationProfile, scheme: PublicationScheme): Resolved {
	const problem = profileProblem(profile);
	if (problem) throw new Error(`scripts/docs/theme.ts: ${problem}`);
	return { identity: resolveVisualIdentity({ "visual.preset": scheme.id }, parseVisualSchemes([scheme])), extra: scheme.extra };
}

// The names style.css reads, from the shared palette.
const docsVars = ({ identity, extra }: Resolved, mode: Mode): string[] => {
	const p = identity[mode];
	return [
		`--bg: ${p.surface}`,
		`--ink: ${p.fg}`,
		`--muted: ${p.muted}`,
		`--panel: ${p.surface2}`,
		`--line: ${p.border}`,
		`--accent: ${p.accent}`,
		`--tint: ${extra[mode].tint}`,
		`--card: ${extra[mode].card}`,
		`--alert: ${p.alert}`,
		`color-scheme: ${mode}`,
	];
};
// Named apart from the compiler's --font-body and --font-mono, which circuit-styles.css would pick up from :root.
const fontVars = ({ identity: { fonts } }: Resolved): string[] => [
	`--font-text: ${fonts.body}`,
	`--font-label: ${fonts.display}`,
	`--font-code: ${fonts.mono}`,
];
const rule = (selector: string, decls: string[]) => `${selector} {\n${decls.map((d) => `\t${d};\n`).join("")}}\n`;

/** The variable blocks scripts/docs/style.css builds on; build-docs.ts puts them ahead of it in docs/index.html. */
export function docsThemeCss(profile: PublicationProfile = PROFILE): string {
	const [primary, secondary] = profile.docs.map((s) => resolve(profile, s));
	// The page's one geometry, and the paper the headline picture is drawn on (light in both modes, like the picture).
	const page = [`--radius: ${primary.identity.radius}px`, `--paper: ${profile.headline.light.surface}`];
	// The page's hairline, which a figure's frame keeps when its drawing takes the secondary scheme.
	const frame = (mode: Mode) => `--frame: ${primary.identity[mode].border}`;
	const scoped = `[data-scheme="${schemeRankAlias(1)}"]`;
	return [
		rule(":root", [...docsVars(primary, "light"), ...fontVars(primary), ...page, frame("light")]),
		rule(":root.dark", [...docsVars(primary, "dark"), frame("dark")]),
		rule(scoped, [...docsVars(secondary, "light"), ...fontVars(secondary)]),
		rule(`:root.dark ${scoped}`, docsVars(secondary, "dark")),
	].join("");
}

/** The headline's palette under circuit-styles.css's names, for docs/codemode-map.svg: like the headline, one look in light and dark. */
export function standaloneTokens(profile: PublicationProfile = PROFILE): string {
	const { light: p, fonts } = resolve(profile, profile.headline).identity;
	return `:root{--fg:${p.fg};--muted-foreground:${p.muted};--surface:${p.surface};--surface-2:${p.surface2};--border:${p.border};--accent-ink:${p.accent};--alert:${p.alert};--font-body:${fonts.body};--font-mono:${fonts.mono};color:${p.fg};color-scheme:light}`;
}

/** Every value thread-map.template.svg may name. */
export function headlineTokens(profile: PublicationProfile = PROFILE): Record<string, string> {
	const { identity, extra } = resolve(profile, profile.headline);
	const p = identity.light;
	const colors = {
		surface: p.surface,
		room: p.surface2,
		ink: p.fg,
		muted: p.muted,
		edge: p.border,
		request: p.alert,
		return: p.accent,
		mcp: p.viz[0],
		...extra.light,
	};
	return { ...Object.fromEntries(Object.entries(colors).map(([k, v]) => [`color.${k}`, v])), "font.body": identity.fonts.body };
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** thread-map.template.svg to the self-contained thread-map.svg: literal values only, nothing left to resolve. */
export function compileHeadlineSvg(template: string, profile: PublicationProfile = PROFILE): string {
	const tokens = headlineTokens(profile);
	const svg = template.replace(/\{\{([^{}]*)\}\}/g, (_, name: string) => {
		if (!Object.hasOwn(tokens, name)) throw new Error(`thread-map.template.svg: unknown token {{${name}}}`);
		return attr(tokens[name]);
	});
	for (const left of ["{{", "}}", "var("]) if (svg.includes(left)) throw new Error(`thread-map.svg: "${left}" left unresolved`);
	return svg;
}
