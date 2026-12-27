import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	MAIN,
	ROLES,
	TODO_ORGAN_ROLES,
	membraneThreadsFor,
	todoOrganThreadsFor,
} from "./organs.ts";

describe("server/organs explicit TODO_ORGAN_ROLES allowlist", () => {
	it("allowlists only the existing internal todo-using organs and stays a subset of ROLES", () => {
		const roleSet = new Set<string>(ROLES);
		for (const r of TODO_ORGAN_ROLES) assert.equal(roleSet.has(r), true, `unknown role in TODO_ORGAN_ROLES: ${r}`);
		assert.deepEqual(
			[...TODO_ORGAN_ROLES].sort(),
			["artifacts", "log", "memory", "ref", "room", "todos", "ui", "usage", "workers"],
		);
		assert.equal(TODO_ORGAN_ROLES.has("mesh"), false);
	});

	it("grants zero auto-granted todo access to any new/unlisted organ role by default (fail-closed)", () => {
		const organs = {
			log: 17437,
			workers: 16685,
			todos: 16694,
			artifacts: 16700,
			ref: 16712,
			usage: 16720,
			ui: 25243,
			memory: 16730,
			room: 16670,
			mesh: 328368,
			canary: 7777,
			bridge: 8888,
		};

		const membrane = membraneThreadsFor(organs);
		const hasTodo = todoOrganThreadsFor(organs, membrane);

		// Existing allowlisted organs keep todo access intact.
		for (const id of [17437, 16685, 16694, 16700, 16712, 16720, 25243, 16730, 16670]) {
			assert.equal(hasTodo.has(id), true, `expected allowlisted organ ${id} in todoOrganThreadsFor`);
			assert.equal(membrane.has(id), false, `did not expect allowlisted organ ${id} in membraneThreadsFor`);
		}

		// Mesh and any unlisted/new organ roles are excluded fail-closed and placed in membraneThreadsFor for NO_TODO stripping.
		for (const id of [328368, 7777, 8888]) {
			assert.equal(hasTodo.has(id), false, `expected non-allowlisted organ ${id} excluded from todoOrganThreadsFor`);
			assert.equal(membrane.has(id), true, `expected non-allowlisted organ ${id} included in membraneThreadsFor`);
		}

		// Even without passing an explicit blocked set, todoOrganThreadsFor still excludes non-allowlisted roles.
		const direct = todoOrganThreadsFor(organs);
		assert.equal(direct.has(328368), false);
		assert.equal(direct.has(7777), false);
		assert.equal(direct.has(8888), false);
		assert.equal(direct.has(17437), true);
	});

	it("excludes MCP send-allowlisted threads and aliased non-allowlisted organ IDs fail-closed, never MAIN", () => {
		const organs = { log: 17437, ui: 25243, mesh: 25243, room: 16670, extra: MAIN };
		const mcpSend = new Set([MAIN, 17437, 555]);

		const membrane = membraneThreadsFor(organs, mcpSend);
		const hasTodo = todoOrganThreadsFor(organs, membrane);

		assert.equal(membrane.has(MAIN), false);
		assert.equal(membrane.has(17437), true); // MCP send overrides allowlist fail-closed
		assert.equal(membrane.has(25243), true); // aliased to mesh overrides allowlist fail-closed
		assert.equal(membrane.has(555), true);
		assert.equal(hasTodo.has(17437), false);
		assert.equal(hasTodo.has(25243), false);
		assert.equal(hasTodo.has(555), false);
		assert.equal(hasTodo.has(16670), true);
	});
});
