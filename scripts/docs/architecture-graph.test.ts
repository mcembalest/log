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

const ROOT = resolve(import.meta.dirname, "../..");

const ORIGINAL_PUBLIC_QUOTES = [
	"Threads are an important abstraction where I as the owner mentally factor my work into threads, rooms, etc. The threads must be able to communicate and must be focused and oriented on their own goals.",
	"It seems that what we really want is rooms which can contain artifacts (each of which has a durable thread) and the room itself then has a durable thread",
	"codemode makes code a connective tissue between an agent's thoughts, a wonderful design upgrade over the context-heavy 'tool usage' paradigm in agent design.",
	"Ideally all organs would be designed with ‘orient, select, coordinate, adapt, record’ right?",
	"Thus we have main chat corresponding to the overall “room” if you will, then all other rooms are implicitly inside this outer room",
	"I think something like an artifact can only concretely exist in one room but its existence can be referenced in all rooms, and ownership can indeed be shared when necessary",
	"Are you able to drop a message into the artifact thread with these updates?",
	"Third person is what i want to clarify, and an instance of third person is when you, log, reach into an artifact thread and drop a message from yourself.",
	"I am a massive believer in the value of context accumulation on disk",
	"Context should be short term active working memory understanding, and Memory long term memory and file curation on disk.",
	"I want to emphasize the power of codemode is out of context processing for everything until a model needs to make the next judgment itself. If it already knows the known unknowns it can still express that in a block of code.",
	"We need to be clear that the goal of a thread harness is to be the most efficient thing yet most observant and recollective. These goals are in tension and we must be cost conscious while realizing where investment produces insanely valuable compounding returns.",
	"Yeah so a very productive harmony should exist between rexcel as a worker substrate, artifacts as my products, and todos as the important high level tracking system, scheduling and overnight work should obviously exist in the interplay between these systems.",
	"In general, when threads are proactive because they are just clearly reacting to context and suggesting work & ideas that clearly align with my goals, really anything that literally ‘aligns with my goals’ is in the spirit of goal orientation.",
	"Often i would prefer a bunch of ready-but-hidden-by-default extra detail and explanation for the choices that need my attention, i will often lack context",
];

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
});

test("every quote in README.md and docs/Log.md is an exact contiguous substring of the original public quotes", () => {
	const currentQuotes = [...extractQuotes("README.md"), ...extractQuotes("docs/Log.md")];
	assert.equal(currentQuotes.length, ORIGINAL_PUBLIC_QUOTES.length);
	for (let i = 0; i < currentQuotes.length; i++) {
		const quote = currentQuotes[i];
		const core = quote.replace(/^…/, "").replace(/…$/, "");
		assert.ok(core.length > 0, `quote #${i + 1} must not be empty`);
		assert.ok(
			ORIGINAL_PUBLIC_QUOTES[i].includes(core),
			`quote #${i + 1} is not an exact contiguous substring of original:\n  got:  ${core}\n  orig: ${ORIGINAL_PUBLIC_QUOTES[i]}`,
		);
		const trimmed = core !== ORIGINAL_PUBLIC_QUOTES[i];
		if (trimmed) {
			assert.ok(
				quote.startsWith("…") || quote.endsWith("…"),
				`abridged quote #${i + 1} must be transparently marked with ellipsis`,
			);
		}
	}
});
