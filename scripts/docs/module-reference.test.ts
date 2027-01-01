import assert from "node:assert/strict";
import { test } from "node:test";
import { compileReference, previewReference } from "./module-reference.ts";
import { isModule, matchesDocsInput, moduleAliases } from "./inputs.ts";

test("compiler resolves public declarations, overloads, local edges, typed React props and scope without executing source", { timeout: 30_000 }, () => {
	const files = new Map([
		["server/nested/model.ts", `
			throw new Error("must never run this file");
			export function convert(x: string): number;
			export function convert(x: number): string;
			export function convert(x: unknown) { return "PRIVATE_BODY"; }
			export interface Api { readonly ok?: boolean; send(text: string): void }
			export class Gate { private token = "PRIVATE_KEY"; #secret = "private"; open(n: number) { return n + 1 } }
			/** Count queued items. */
			const count = (items: string[]) => items.length;
			export { count };
			/** User: PRIVATE_CHAT. */
			const internal = "PRIVATE_LITERAL";
			export const value = { label: "PRIVATE_DATA" } as const;
			export type Row = { /* PRIVATE_COMMENT */ id: number };
			export const unreadable = absent();
		`],
		["web/src/Panel.tsx", `
			import type { Api } from "../../server/nested/model.ts";
			import { memo } from "react";
			interface Props { api: Api; label?: string; onSelect(id: number): void }
			export const Panel = memo(({ label }: Props) => <strong>{label}</strong>);
		`],
		["web/src/index.ts", `export { Panel as Header } from "@/Panel"; export * from "../../server/nested/model.ts";`],
	]);
	const [server, panel, barrel] = compileReference(files);
	assert.deepEqual(server.declarations.filter(d => d.name === "convert").map(d => d.signature), ["convert(x: string): number", "convert(x: number): string"]);
	const find = (name: string) => server.declarations.find(d => d.name === name)!;
	assert.deepEqual(find("Gate").members?.map(m => m.signature), ["open(n: number): number"]);
	assert.deepEqual(find("Api").members?.map(m => m.signature), ["readonly ok?: boolean", "send(text: string): void"]);
	assert.equal(find("count").note, "Count queued items.");
	assert.equal(find("count").exported, true);
	assert.equal(find("count").signature, "count(items: string[]): number");
	assert.equal(find("internal").exported, false);
	assert.match(find("unreadable").signature, /unresolved/);
	assert.doesNotMatch(JSON.stringify([server, panel, barrel]), /PRIVATE_|must never run/);
	assert.deepEqual(panel.imports, [server.path]);
	const component = panel.declarations.find(d => d.kind === "component")!;
	assert.match(component.signature, /Panel\(props: Props\): Element/);
	assert.deepEqual(component.members?.map(m => m.name), ["api", "label", "onSelect"]);
	assert.equal(barrel.declarations[0].signature, 'export { Panel as Header } from "@/Panel"');
	assert.equal(barrel.declarations[0].target, panel.path);
	assert.ok(barrel.declarations[1].members?.some(m => m.name === "Gate"));
	assert.deepEqual(barrel.reexports, [server.path, panel.path]);
});

test("reference and recursive watcher agree on public inputs", () => {
	for (const p of ["log.ts", "files/files.ts", "files/folders.ts", "library/files.ts", "web/src/lib/vocabulary.ts", "usage/audit/lib.ts", "deadman/worker.ts", "web/src/main.tsx", "web/file-runtime/ui.ts", "web/src/components/ui/button.tsx", "workers/container/egress.mjs"]) {
		assert.ok(isModule(p) && matchesDocsInput(p), p);
	}
	for (const p of ["instance/keys.ts", "server/.private/x.ts", "web/src/x.test.tsx", "web/src/test/x.ts", "usage/audit/dist/x.ts", "server/fixtures/example.ts", "web/src/x.d.ts", "web/src/components/teach/layout.ts"]) {
		assert.equal(isModule(p), false, p);
		assert.equal(matchesDocsInput(p), false, p);
	}
});

test("old reference links point to current modules only, including both files.ts modules", () => {
	const aliases = moduleAliases(["files/files.ts", "files/folders.ts", "files/render.ts", "library/files.ts", "web/file-runtime/ui.ts", "explorer/threads.ts"]);
	assert.deepEqual(aliases, {
		"mod-artifacts": "mod-files", "mod-ref": "mod-library", "mod-explorer": "mod-topos", "mod-artifact-runtime": "mod-file-runtime",
		"artifacts/artifacts.ts": "files/files.ts", "artifacts/rooms.ts": "files/folders.ts", "artifacts/render.ts": "files/render.ts",
		"ref/files.ts": "library/files.ts", "web/artifact-runtime/ui.ts": "web/file-runtime/ui.ts", "explorer/atlas.ts": "explorer/threads.ts",
	});
	for (const path of Object.keys(aliases)) if (path.endsWith(".ts") && !path.startsWith("explorer/")) assert.equal(isModule(path), false);
});

test("preview reuses exact compiler inputs only and agrees with cold generation", { timeout: 30_000 }, () => {
	const files = new Map([["server/a.ts", "export type Item = number;"]]);
	const first = previewReference(files);
	assert.equal(previewReference(new Map(files), first), first);
	files.set("server/a.ts", "export type Item = string;");
	const edit = previewReference(files, first);
	assert.notDeepEqual(edit.refs, first.refs);
	assert.deepEqual(edit.refs, compileReference(files));
	files.set("server/b.ts", files.get("server/a.ts")!);
	files.delete("server/a.ts");
	const rename = previewReference(files, edit);
	assert.deepEqual(rename.refs.map(r => r.path), ["server/b.ts"]);
	files.clear();
	assert.deepEqual(previewReference(files, rename).refs, []);
});
