import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
	buildViewpointCircuit,
	CAPABILITIES,
	GRAPH_EDGES,
	GRAPH_NODES,
	renderSystemMapTable,
	verifyArchitectureGraph,
	VIEWPOINTS,
	viewpointFigure,
	type ViewpointId,
} from "./architecture-graph.ts";
import { codemodeMapSvg } from "./codemode-wiring.ts";

const ROOT = resolve(import.meta.dirname, "../..");

interface CanonicalPassage {
	id: string;
	original: string;
	/** Substantive qualifiers, modality, or conditionality that abridgment must preserve. */
	requiredQualifiers?: readonly string[];
	/** True when the source passage is a question; abridgment must not turn it into an imperative. */
	isQuestion?: boolean;
}

const CANONICAL_PUBLIC_PASSAGES: readonly CanonicalPassage[] = [
	{
		id: "threads-abstraction",
		original:
			"Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.",
		requiredQualifiers: ["must be able to communicate", "must be focused"],
	},
	{
		id: "rooms-durable-threads",
		original:
			"It seems that what we really want is rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread",
	},
	{
		id: "codemode-connective-tissue",
		original:
			"codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.",
	},
	{
		id: "organs-loop",
		original: "Ideally all organs would be designed with ‘orient, select, coordinate, adapt, record’ right?",
		requiredQualifiers: ["Ideally"],
	},
	{
		id: "main-outer-room",
		original:
			"Thus we have main chat corresponding to the overall “room” if you will, then all other rooms are implicitly inside this outer room",
		requiredQualifiers: ["if you will", "implicitly"],
	},
	{
		id: "artifact-single-room",
		original:
			"I think something like an artifact can only concretely exist in one room but its existence can be referenced in all rooms, and ownership can indeed be shared when necessary",
		requiredQualifiers: ["when necessary"],
	},
	{
		id: "mail-drop-question",
		original: "Are you able to drop a message into the artifact thread with these updates?",
		requiredQualifiers: ["Are you able to"],
		isQuestion: true,
	},
	{
		id: "third-person-mail",
		original:
			"Third person is what i want to clarify, and an instance of third person is when you, log, reach into an artifact thread and drop a message from yourself.",
	},
	{
		id: "context-on-disk",
		original: "I am a massive believer in the value of context accumulation on disk",
	},
	{
		id: "context-vs-memory",
		original:
			"Context should be short term active working memory understanding, and Memory long term memory and file curation on disk.",
		requiredQualifiers: ["should be"],
	},
	{
		id: "codemode-out-of-context",
		original:
			"I want to emphasize the power of codemode is out of context processing for everything until a model needs to make the next judgment itself. If it already knows the known unknowns it can still express that in a block of code.",
		requiredQualifiers: ["until a model needs to make the next judgment itself", "If it already knows"],
	},
	{
		id: "harness-tension",
		original:
			"We need to be clear that the goal of a thread harness is to be the most efficient thing yet most observant and recollective. These goals are in tension and we must be cost conscious while realizing where investment produces insanely valuable compounding returns.",
		requiredQualifiers: ["in tension", "must be cost conscious"],
	},
	{
		id: "harmony-rexcel-artifacts-todos",
		original:
			"Yeah so a very productive harmony should exist between rexcel as a worker substrate, artifacts as my products, and todos as the important high level tracking system, scheduling and overnight work should obviously exist in the interplay between these systems.",
		requiredQualifiers: ["should exist", "should obviously exist"],
	},
	{
		id: "proactive-goal-orientation",
		original:
			"In general, when threads are proactive because they are just clearly reacting to context and suggesting work & ideas that clearly align with my goals, really anything that literally ‘aligns with my goals’ is in the spirit of goal orientation.",
		requiredQualifiers: ["In general"],
	},
	{
		id: "hidden-by-default-detail",
		original:
			"Often i would prefer a bunch of ready-but-hidden-by-default extra detail and explanation for the choices that need my attention, i will often lack context",
		requiredQualifiers: ["Often", "would prefer"],
	},
];

const verifyQuoteProvenance = (
	quote: string,
	passages: readonly CanonicalPassage[] = CANONICAL_PUBLIC_PASSAGES,
): CanonicalPassage => {
	const hasLeading = quote.startsWith("…");
	const hasTrailing = quote.endsWith("…");
	const core = quote.replace(/^…/, "").replace(/…$/, "");
	assert.ok(core.length > 0, "quote must not be empty");
	const matches = passages.filter((p) => p.original.includes(core));
	assert.equal(
		matches.length,
		1,
		matches.length === 0
			? `quote is not an exact contiguous substring of any canonical passage:\n  got: ${core}`
			: `quote ambiguously matches multiple canonical passages (${matches.map((m) => m.id).join(", ")}):\n  got: ${core}`,
	);
	const passage = matches[0];
	const start = passage.original.indexOf(core);
	const trimmedStart = start > 0;
	const trimmedEnd = start + core.length < passage.original.length;
	assert.equal(
		hasLeading,
		trimmedStart,
		`quote (${passage.id}) leading ellipsis mismatch (trimmedStart=${trimmedStart}): ${quote}`,
	);
	assert.equal(
		hasTrailing,
		trimmedEnd,
		`quote (${passage.id}) trailing ellipsis mismatch (trimmedEnd=${trimmedEnd}): ${quote}`,
	);
	for (const qualifier of passage.requiredQualifiers ?? []) {
		assert.ok(
			core.includes(qualifier),
			`abridged quote (${passage.id}) dropped substantive qualifier "${qualifier}":\n  got: ${quote}`,
		);
	}
	if (passage.isQuestion) {
		assert.ok(
			core.endsWith("?"),
			`abridged question (${passage.id}) must remain a question instead of converting into an imperative:\n  got: ${quote}`,
		);
	}
	return passage;
};

const extractQuotes = (rel: string): string[] =>
	readFileSync(resolve(ROOT, rel), "utf8")
		.replace(/\r\n/g, "\n")
		.split("\n")
		.filter((line) => line.startsWith("> "))
		.map((line) => line.slice(2).trim());

test("architecture graph verifies every source file and live code symbol", () => {
	assert.doesNotThrow(() => verifyArchitectureGraph(ROOT));
	assert.ok(CAPABILITIES.some((c) => c.status === "implemented"));
	assert.ok(CAPABILITIES.some((c) => c.status === "proposed"));
});

test("all four viewpoint circuits project deterministically from the single canonical graph", () => {
	const ids: ViewpointId[] = ["thread-worker", "pi-vs-durable", "room-artifact", "mcp-rex-tailscale"];
	for (const id of ids) {
		assert.ok(VIEWPOINTS[id], `missing viewpoint ${id}`);
		const first = buildViewpointCircuit(id);
		const second = buildViewpointCircuit(id);
		assert.deepEqual(first, second, `viewpoint ${id} must be deterministic`);
		const html = viewpointFigure(id);
		assert.ok(html.includes("<svg "), `viewpoint ${id} renders SVG`);
		assert.ok(html.includes("<figcaption>"), `viewpoint ${id} renders caption`);
	}
	assert.ok(Object.keys(GRAPH_NODES).length >= 20);
	assert.ok(GRAPH_EDGES.length >= 20);
});

test("system map table marks implemented vs proposed and respects principal vs delegated client vocabulary", () => {
	const table = renderSystemMapTable();
	assert.ok(table.includes("implemented"));
	assert.ok(table.includes("proposed"));
	assert.ok(table.includes("delegated clients, never principals"));
	assert.doesNotMatch(table, /external (?:agent|app|client)s? (?:are|as) principals/i);
	assert.ok(!table.includes("·"), "system map table must not use middot separator chains");
});

test("architecture graph nodes and rendered #system-map avoid middot separator chains and boilerplate headings", () => {
	for (const node of Object.values(GRAPH_NODES)) {
		assert.ok(!node.title.includes("·"), `node ${node.id} title must not use middot separator: ${node.title}`);
		assert.ok(!node.detail.includes("·"), `node ${node.id} detail must not use middot separator: ${node.detail}`);
	}
	const html = readFileSync(resolve(ROOT, "docs/index.html"), "utf8");
	const sysMap = html.match(/<section id="system-map"[\s\S]*?<\/section>/)?.[0] ?? "";
	assert.ok(sysMap.length > 0, "rendered docs/index.html must contain #system-map section");
	assert.ok(!sysMap.includes("Modular capabilities"), "#system-map must not include boilerplate heading");
	assert.ok(!sysMap.includes("Canonical provider-neutral map"), "#system-map must not include boilerplate lead");
	assert.ok(!sysMap.includes("·"), "#system-map must not include middot-separated chains");
});

test("README pairs multithread and generated Code Mode SVG without separator chains", () => {
	const svg = readFileSync(resolve(ROOT, "docs/codemode-map.svg"), "utf8");
	assert.equal(svg, codemodeMapSvg(), "docs/codemode-map.svg must match canonical codemode-wiring.ts output");
	assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'), "standalone SVG must declare xmlns");
	assert.ok(svg.includes("prefers-color-scheme: dark"), "standalone SVG must support dark mode");
	assert.ok(svg.includes("OUTSIDE THREAD CONTEXT"), "standalone SVG must show the context boundary");
	const readme = readFileSync(resolve(ROOT, "README.md"), "utf8");
	assert.ok(readme.includes("(web/src/components/teach/thread-map.svg)"), "README must render thread-map.svg");
	assert.ok(readme.includes("(docs/codemode-map.svg)"), "README must render generated docs/codemode-map.svg");
	assert.ok(!readme.includes("·"), "README must not use middot separator chains");
});

test("every quote in README.md and docs/Log.md matches a canonical passage without distortion (omission and reordering allowed)", () => {
	const currentQuotes = [...extractQuotes("README.md"), ...extractQuotes("docs/Log.md")];
	assert.ok(currentQuotes.length > 0, "docs should retain at least one canonical quote");
	const matchedIds = new Set<string>();
	for (const quote of currentQuotes) {
		const passage = verifyQuoteProvenance(quote);
		assert.ok(
			!matchedIds.has(passage.id),
			`canonical passage "${passage.id}" is quoted more than once across README.md and docs/Log.md`,
		);
		matchedIds.add(passage.id);
	}
	assert.ok(
		!matchedIds.has("mail-drop-question"),
		"redundant question excerpt mail-drop-question should stay omitted",
	);
});

test("quote provenance guard rejects paraphrases, unmarked trims, dropped qualifiers, and question-to-imperative shifts", () => {
	assert.throws(
		() => verifyQuoteProvenance("…drop a message into the artifact thread…"),
		/dropped substantive qualifier|must remain a question/,
	);
	assert.throws(
		() => verifyQuoteProvenance("…all organs would be designed with ‘orient, select, coordinate, adapt, record’…"),
		/dropped substantive qualifier "Ideally"/,
	);
	assert.throws(
		() =>
			verifyQuoteProvenance(
				"rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread",
			),
		/leading ellipsis mismatch/,
	);
	assert.throws(
		() => verifyQuoteProvenance("Context should be short-term active working memory"),
		/not an exact contiguous substring/,
	);
});
