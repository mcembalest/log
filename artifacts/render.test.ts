import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeRenderer } from "./render.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

describe("artifacts/render @log/ui support", () => {
	test("maps @log/ui into the importmap, enables dark-mode listener, and compiles design-kit classes", async () => {
		const { frame } = makeRenderer(ROOT);
		const src = `
import { MetricStrip, StatusRow, CompactTable, SplitSurface, PanelHeader } from "@log/ui";
export default function Demo() {
  return (
    <div className="p-4">
      <PanelHeader title="Demo" meta="v1" />
      <MetricStrip items={[{ label: "Cost", value: "$1.23" }]} />
      <StatusRow label="Build" state="done" frac={1} metric="ok" />
      <CompactTable rows={[{ id: "a", n: 1 }]} columns={[{ key: "id", label: "ID", render: (r) => r.id }]} rowKey={(r) => r.id} />
      <SplitSurface primary={<div>A</div>} secondary={<div>B</div>} />
    </div>
  );
}
`;
		const html = await frame("react", src);
		assert.ok(html, "expected compiled HTML frame");
		assert.ok(html.includes('"@log/ui":"__ARTIFACT_ORIGIN__/artifact-runtime/ui.js"'));
		assert.ok(html.includes('"@/design-kit":"__ARTIFACT_ORIGIN__/artifact-runtime/ui.js"'));
		assert.ok(html.includes('"@/design-kit/MetricStrip":"__ARTIFACT_ORIGIN__/artifact-runtime/ui.js"'));
		assert.ok(html.includes("prefers-color-scheme: dark"));
		assert.ok(html.includes("tabular-nums"));
		assert.ok(html.includes("--color-brand"));
	});

	test("plain React artifacts without @log/ui or shadcn keep lightweight Tailwind without dark script", async () => {
		const { frame } = makeRenderer(ROOT);
		const html = await frame("react", `export default function Plain() { return <div className="p-2">hi</div>; }`);
		assert.ok(html, "expected compiled HTML frame");
		assert.ok(!html.includes("prefers-color-scheme: dark"));
	});

	test("react, html, and svg artifact frames inherit /api/visual/tokens.css and live log:visual sync", async () => {
		const { frame } = makeRenderer(ROOT);
		const reactHtml = await frame("react", `export default function A() { return <div />; }`);
		const rawHtml = await frame("html", `<h1>Report</h1>`);
		const svgHtml = await frame("svg", `<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`);
		for (const doc of [reactHtml, rawHtml, svgHtml]) {
			assert.ok(doc, "expected rendered frame");
			assert.ok(doc.includes('href="__ARTIFACT_ORIGIN__/api/visual/tokens.css"'));
			assert.ok(doc.includes('d.type==="log:visual"'));
		}
	});
});
