// Data only in publication-data.ts. The renderer separately checks every source, section and target.
export type Guide = {
	id: string;
	title: string;
	source: "scoped-mcp" | "instances" | "account-routing" | "mcp-gateway" | "mcp-tsnet-edge";
	sections: readonly { heading: string; id: string; title?: string }[];
	links: readonly { target: string; label: string }[];
};

export interface Publication {
	profile: "public";
	chapters: readonly { id: string; title: string; parts?: readonly string[]; figures?: readonly ("headline" | "overview" | "codemode")[] }[];
	guides: readonly Guide[];
	llms: readonly LlmsSection[];
}

export interface LlmsEntry {
	/** Repo-relative markdown file. */
	source: string;
	title: string;
	note: string;
}

export interface LlmsSection {
	title: string;
	entries: readonly LlmsEntry[];
}
