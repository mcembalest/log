// The docs' icons: the app's own set (lucide-react in web/package.json), as inline SVG with Lucide's defaults (24px grid,
// 2px round strokes, currentColor). Only the few the docs use, so a build needs no install. Pure.
// Path data: Lucide 1.64.0, ISC License, Copyright (c) Lucide Icons and Contributors, https://lucide.dev/license
const ICONS = {
	search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
	menu: '<path d="M4 5h16"/><path d="M4 12h16"/><path d="M4 19h16"/>',
	sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
	moon: '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>',
	"arrow-up-right": '<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
	"arrow-right": '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
	"arrow-left": '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
	"chevron-right": '<path d="m9 18 6-6-6-6"/>',
} as const;
export type IconName = keyof typeof ICONS;

/** An icon in the page, decorative: the control around it carries the name. */
export const icon = (name: IconName, size = 16): string =>
	`<svg class="icon icon-${name}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// The icons style.css draws itself (::before and ::after), as masks filled with currentColor.
const MASKS: readonly IconName[] = ["arrow-up-right", "chevron-right"];
export const iconCss = (): string =>
	`:root {\n${MASKS.map((n) => `\t--icon-${n}: url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>`)}");\n`).join("")}}\n`;
