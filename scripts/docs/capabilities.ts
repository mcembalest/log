import { PUBLICATION } from "./publication-data.ts";
// The #system-map capabilities table: what Log can do, implemented or proposed, each row's sources and the tokens that
// ground it in live code. The rows are data in capabilities-data.ts; this file is the checker and the renderer.
// build-docs.ts renders it (renderSystemMapTable) and --check proves every source and grounding token still exists,
// both badges stay, external apps stay delegated clients (never principals), and no middot chains.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CAPABILITIES } from "./capabilities-data.ts";

export { CAPABILITIES };

export type CapabilityStatus = "implemented" | "proposed";
export interface GroundingCheck {
	file: string;
	token: string;
}
export interface CapabilitySpec {
	id: string;
	name: string;
	status: CapabilityStatus;
	mode: "default" | "opt-in" | "design";
	sources: string[];
	anchor?: string;
	inputs: string;
	outputs: string;
	invariants: string;
	grounding?: GroundingCheck[];
}

const REPO = "https://github.com/mcembalest/log";
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Every source file exists and every grounding token is in its file, so a row can't outlive the code it describes.
export function verifyCapabilities(root: string): string[] {
	const errors: string[] = [];
	for (const cap of CAPABILITIES) {
		for (const src of cap.sources) if (!existsSync(join(root, src))) errors.push(`capability ${cap.id}: source ${src} doesn't exist`);
		for (const g of cap.grounding ?? []) {
			const abs = join(root, g.file);
			if (!existsSync(abs)) errors.push(`capability ${cap.id}: grounding file ${g.file} doesn't exist`);
			else if (!readFileSync(abs, "utf8").includes(g.token)) errors.push(`capability ${cap.id}: "${g.token}" not found in ${g.file}`);
		}
	}
	if (!CAPABILITIES.some((c) => c.status === "implemented") || !CAPABILITIES.some((c) => c.status === "proposed")) errors.push("capabilities: the table needs both implemented and proposed rows");
	return errors;
}

export function renderSystemMapTable(anchors?: ReadonlySet<string>): string {
	const rows = CAPABILITIES.map((cap) => {
		const badge =
			cap.status === "implemented"
				? `<span class="status-tag status-impl">implemented${cap.mode === "opt-in" ? " (opt-in)" : ""}</span>`
				: `<span class="status-tag status-prop">proposed</span>`;
		const links = cap.sources.map((src) => {
			const guide = PUBLICATION.guides.find(g => src === "docs/" + g.source + ".md");
			return guide ? `<a href="#${esc(guide.id)}">${esc(guide.title)}</a>` : `<a href="${REPO}/blob/main/${esc(src)}"><code>${esc(src)}</code></a>`;
		}).join(" ");
		const titleCell =
			cap.anchor && (!anchors || anchors.has(cap.anchor))
				? `<a href="#${esc(cap.anchor)}"><strong>${esc(cap.name)}</strong></a>`
				: `<strong>${esc(cap.name)}</strong>`;
		return `<tr id="cap-${esc(cap.id)}"><td><div class="cap-head">${titleCell} ${badge}</div><details class="cap-evidence"><summary>Sources (${cap.sources.length})</summary><div class="cap-sources">${links}</div></details></td><td><div class="cap-io"><span class="cap-k">In</span> ${esc(cap.inputs)}</div><div class="cap-io"><span class="cap-k">Out</span> ${esc(cap.outputs)}</div></td><td>${esc(cap.invariants)}</td></tr>`;
	}).join("\n");
	return `<div class="table-scroll"><table class="system-map" data-group="capability"><thead><tr><th>Capability &amp; source</th><th>Inputs / Outputs</th><th>Invariants</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
