// Log's one public look: a declarative color, font and geometry scheme, compiled through Log's own visual identity compiler
// (web/src/lib/visual-tokens.ts). Edit PROFILE.docs[0], then run `bun run docs:build`: the page and every picture on it
// change together, because each is compiled from that same scheme:
//   - docs/index.html: the light, dark and [data-scheme="secondary"] variables and the font stacks (docsThemeCss)
//   - web/src/components/teach/thread-map.svg: thread-map.template.svg with every {{color.*}} and {{font.*}} resolved
//     to a literal (compileHeadlineSvg), because GitHub renders the README's picture without any site CSS
//   - docs/codemode-map.svg: the same colors, since it enlarges that picture (headlineTokens, standaloneTokens)
//   - the Code Mode detail as the page draws it inline: the same roles again, as --d-* variables mixed from the page's
//     own (diagramRolesCss), so it follows light, dark and the scheme around it like every other figure there
// The two standalone pictures have no palette of their own: DIAGRAM names what each color is for and mixes it from the
// scheme's light colors. Vendor marks and the miniature artifact pictures are literal in the template: they are artwork,
// not theme. Pure: no file, environment or home-folder reads.
import {
	isSafeColor,
	parseVisualSchemes,
	resolveVisualIdentity,
	schemeRankAlias,
	VISUAL_PRESETS,
	visualSchemesProblem,
	type VisualDensity,
	type VisualFonts,
	type VisualIdentity,
	type VisualLayout,
	type VisualPalette,
} from "../../web/src/lib/visual-tokens.ts";

type Mode = "light" | "dark";
type CorePalette = Pick<VisualPalette, "surface" | "surface2" | "fg" | "muted" | "border" | "accent" | "alert"> & Partial<Pick<VisualPalette, "viz" | "providers">>;

/** A VisualScheme entry: the shape an instance's own "visual.schemes" takes. */
export interface PublicationScheme {
	id: string;
	label: string;
	layout?: VisualLayout;
	density?: VisualDensity;
	light: CorePalette;
	dark: CorePalette;
	fonts: VisualFonts;
	radius?: number;
	hairline?: number;
	scale?: number;
}

export interface PublicationProfile {
	/** In rank order: the first is :root and both standalone pictures, the second [data-scheme="secondary"]. */
	docs: readonly PublicationScheme[];
}

const HIGH_CONTRAST = VISUAL_PRESETS["high-contrast"];
// The reader's own system faces: SF Pro and SF Mono on Apple devices. No font file to load, on the page or on GitHub.
const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace';
const FONTS: VisualFonts = {
	display: '-apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif',
	body: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
	mono: MONO,
	ai: MONO,
};

export const PROFILE: PublicationProfile = {
	docs: [
		{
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
				alert: "#c81e1e",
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
				alert: "#ff6b6b",
				viz: ["#25FAA1", "#11A271", "#DCF7EA", "#9CBBAE", "#BEBFB0", "#25FAA1", "#11A271"],
				providers: { gemini: "#66a3ff", anthropic: "#ff8a4c", openai: "#34d399", local: "#c084fc" },
			},
			fonts: FONTS,
			radius: 8,
			hairline: 1,
			scale: 0.85,
		},
		{
			// The built-in High-Contrast scheme, for figures that benefit from crisp blue and red separation
			id: "docs-contrast",
			label: "High-Contrast",
			light: HIGH_CONTRAST.light,
			dark: HIGH_CONTRAST.dark,
			fonts: FONTS,
		},
	],
};

// What the diagrams mix: the primary scheme's light colors, which must be plain hex, because a standalone SVG has no
// color-mix() to lean on everywhere GitHub shows it.
const HEX = /^#[0-9a-f]{6}$/i;
const MIXED = ["surface", "surface2", "fg", "muted", "border", "accent", "alert"] as const;
const PROVIDERS = ["gemini", "anthropic"] as const;

/** Why a profile can't be published, or undefined. The shared strict scheme validation, then what the diagrams need. */
export function profileProblem(profile: PublicationProfile): string | undefined {
	if (profile.docs.length !== 2) return "docs needs exactly a primary and a secondary scheme";
	const problem = visualSchemesProblem([...profile.docs]);
	if (problem) return problem;
	const { id, light } = profile.docs[0];
	for (const k of MIXED) if (!HEX.test(light[k])) return `${id}: light.${k} must be #rrggbb, because the diagrams mix it`;
	for (const k of PROVIDERS) if (!HEX.test(light.providers?.[k] ?? "")) return `${id}: light.providers.${k} must be #rrggbb, because the diagrams mix it`;
	return undefined;
}

function resolve(profile: PublicationProfile, scheme: PublicationScheme): VisualIdentity {
	const problem = profileProblem(profile);
	if (problem) throw new Error(`scripts/docs/theme.ts: ${problem}`);
	return resolveVisualIdentity({ "visual.preset": scheme.id }, parseVisualSchemes([scheme]));
}

// circuit-styles.css's --circuit-accent-soft. Accent text keeps AA on it.
const tint = (accent: string) => `color-mix(in oklab, ${accent} 8%, transparent)`;

// The names style.css reads, from the shared palette.
const docsVars = (identity: VisualIdentity, mode: Mode): string[] => {
	const p = identity[mode];
	return [
		`--bg: ${p.surface}`,
		`--ink: ${p.fg}`,
		`--muted: ${p.muted}`,
		`--panel: ${p.surface2}`,
		`--line: ${p.border}`,
		`--accent: ${p.accent}`,
		`--tint: ${tint(p.accent)}`,
		`--alert: ${p.alert}`,
		// What a diagram draws the owner's asks and MCP in (DIAGRAM's anthropic and gemini)
		`--owner: ${p.providers.anthropic}`,
		`--mcp: ${p.providers.gemini}`,
		`color-scheme: ${mode}`,
	];
};
// Named apart from the compiler's --font-body and --font-mono, which circuit-styles.css would pick up from :root.
const fontVars = ({ fonts }: VisualIdentity): string[] => [
	`--font-text: ${fonts.body}`,
	`--font-label: ${fonts.display}`,
	`--font-code: ${fonts.mono}`,
];
const rule = (selector: string, decls: string[]) => `${selector} {\n${decls.map((d) => `\t${d};\n`).join("")}}\n`;

/** The variable blocks scripts/docs/style.css builds on; build-docs.ts puts them ahead of it in docs/index.html. */
export function docsThemeCss(profile: PublicationProfile = PROFILE): string {
	const [primary, secondary] = profile.docs.map((s) => resolve(profile, s));
	// The page's one geometry, and the paper the headline picture is drawn on (light in both modes, like the picture).
	// The hairline is the scheme's 1px, written out in style.css because the figure planner measures against it.
	const page = [`--radius: ${primary.radius}px`, `--scale: ${primary.scale}`, `--paper: ${primary.light.surface}`];
	// The page's hairline, which a figure's frame keeps when its drawing takes the secondary scheme.
	const frame = (mode: Mode) => `--frame: ${primary[mode].border}`;
	const scoped = `[data-scheme="${schemeRankAlias(1)}"]`;
	return [
		rule(":root", [...docsVars(primary, "light"), ...fontVars(primary), ...page, frame("light")]),
		rule(":root.dark", [...docsVars(primary, "dark"), frame("dark")]),
		rule(scoped, [...docsVars(secondary, "light"), ...fontVars(secondary)]),
		rule(`:root.dark ${scoped}`, docsVars(secondary, "dark")),
	].join("");
}

/** `amount` of the way from one hex color to another, as hex: a standalone SVG carries only literals. */
const mix = (from: string, to: string, amount: number): string =>
	`#${[1, 3, 5].map((i) => {
		const [a, b] = [from, to].map((c) => Number.parseInt(c.slice(i, i + 2), 16));
		return Math.round(a + (b - a) * amount).toString(16).padStart(2, "0");
	}).join("")}`;

/** The colors a diagram's roles are mixed from: the scheme's paper, its second surface, ink and lines, and its accents. */
type Inputs = { paper: string; white: string; fg: string; muted: string; border: string; accent: string; alert: string; gemini: string; anthropic: string };
type Mix = (from: string, to: string, amount: number) => string;

/** What each color in the diagrams is for. Asks and the owner are warm (alert, anthropic), what comes back is the accent
 * green, MCP is blue, and everything else is ink, paper and the lines between. One table, mixed two ways: to hex from the
 * primary scheme's light colors for the standalone pictures (headlineTokens), and to CSS from the page's own variables
 * for a picture drawn inline, so it follows light, dark and any scheme scope (diagramRolesCss). */
const DIAGRAM = ({ paper, white, fg, muted, border, accent, alert, gemini, anthropic }: Inputs, mix: Mix) => ({
	paper,
	surface: white,
	room: mix(paper, white, 0.5),
	ink: fg,
	muted,
	edge: mix(border, muted, 0.4),
	request: alert,
	return: accent,
	mcp: gemini,
	// The devices, each with its own wires to the clients, and the private network around them
	phoneEdge: mix(border, muted, 0.2),
	laptopEdge: mix(border, muted, 0.55),
	desktopEdge: mix(border, muted, 0.1),
	network: mix(white, accent, 0.06),
	networkLine: mix(border, accent, 0.35),
	networkMesh: mix(border, accent, 0.5),
	// Client windows
	windowBar: mix(paper, border, 0.12),
	windowPane: mix(white, paper, 0.7),
	windowLine: mix(paper, border, 0.7),
	windowLabel: muted,
	// Log itself: the paper, a shade deeper
	log: mix(paper, border, 0.14),
	logLine: border,
	logTop: mix(border, muted, 0.25),
	logLabel: mix(fg, muted, 0.5),
	mainLine: mix(paper, border, 0.5),
	// Rooms and the rooms inside them
	roomLine: mix(paper, border, 0.75),
	roomTab: mix(paper, border, 0.24),
	subroom: mix(paper, border, 0.08),
	subroomLine: mix(paper, border, 0.85),
	subroomTab: mix(paper, border, 0.32),
	outline: mix(muted, fg, 0.2),
	// Time running down each thread
	mainTime: border,
	roomTime: mix(paper, border, 0.8),
	subroomTime: mix(paper, border, 0.9),
	artifactTime: mix(paper, border, 0.7),
	versionTime: mix(border, muted, 0.08),
	// Messages
	ownerBubble: mix(white, anthropic, 0.14),
	ownerBubbleLine: mix(white, anthropic, 0.42),
	ownerText: anthropic,
	replyBubble: mix(paper, border, 0.14),
	replyBubbleLine: mix(paper, border, 0.8),
	miniBubbleLine: mix(paper, border, 0.8),
	textLine: mix(border, muted, 0.3),
	// The work layer below the threads
	workLayer: mix(paper, border, 0.2),
	workLayerLine: mix(paper, border, 0.85),
	bracket: mix(border, muted, 0.15),
	// Small glyphs
	glyphLine: border,
	glyphThread: border,
});
type DiagramRole = keyof ReturnType<typeof DIAGRAM>;

/** The literal table, from the primary scheme's light palette. */
const diagramHex = ({ surface, surface2, fg, muted, border, accent, alert, providers: { gemini, anthropic } }: VisualPalette) =>
	DIAGRAM({ paper: surface, white: surface2, fg, muted, border, accent, alert, gemini, anthropic }, mix);

// The same table over the page's variables (docsVars), mixed by the browser.
const cssMix: Mix = (from, to, amount) => `color-mix(in oklab, ${from}, ${to} ${Math.round(amount * 100)}%)`;
const PAGE: Inputs = { paper: "var(--bg)", white: "var(--panel)", fg: "var(--ink)", muted: "var(--muted)", border: "var(--line)", accent: "var(--accent)", alert: "var(--alert)", gemini: "var(--mcp)", anthropic: "var(--owner)" };

/** The CSS variable a role is drawn with inline: diagramRolesCss defines it. */
export const roleVar = (role: string) => `var(--d-${role})`;
/** Every diagram role as a --d-* variable over the page's own, on the element that holds an inline picture. Declared
 * there, not on :root, so they resolve against that element's scheme and mode. */
export function diagramRolesCss(selector = '[data-roles="diagram"]'): string {
	const roles = DIAGRAM(PAGE, cssMix);
	return rule(selector, Object.entries(roles).map(([k, v]) => `--d-${k}: ${v}`));
}
export const DIAGRAM_ROLES = Object.keys(DIAGRAM(PAGE, cssMix)) as DiagramRole[];

/** The diagrams' colors under circuit-styles.css's names, for docs/codemode-map.svg: like the headline, one look in light
 * and dark. Its circuits sit on the white cards, so white is their --surface and the paper --surface-2. */
export function standaloneTokens(profile: PublicationProfile = PROFILE): string {
	const { light: p, fonts } = resolve(profile, profile.docs[0]);
	return `:root{--fg:${p.fg};--muted-foreground:${p.muted};--surface:${p.surface2};--surface-2:${p.surface};--border:${p.border};--accent-ink:${p.accent};--alert:${p.alert};--font-body:${fonts.body};--font-mono:${fonts.mono};color:${p.fg};color-scheme:light}`;
}

/** Every value thread-map.template.svg may name. */
export function headlineTokens(profile: PublicationProfile = PROFILE): Record<string, string> {
	const { light, fonts } = resolve(profile, profile.docs[0]);
	return { ...Object.fromEntries(Object.entries(diagramHex(light)).map(([k, v]) => [`color.${k}`, v])), "font.body": fonts.body };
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
