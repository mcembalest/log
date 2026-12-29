import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { resolveDuckDB, sqlTool, tempDirStmt } from "./sql.ts";

test("tempDirStmt quotes and escapes SQL temp_directory path", () => {
	assert.equal(tempDirStmt("/tmp/log-sql-abc"), "SET temp_directory = '/tmp/log-sql-abc';");
	assert.equal(tempDirStmt("/tmp/o'reilly/sql"), "SET temp_directory = '/tmp/o''reilly/sql';");
});

test("DuckDB honors an executable absolute override and rejects invalid paths or directories", () => {
	const dir = mkdtempSync(join(tmpdir(), "log-duckdb-bin-"));
	try {
		const file = join(dir, "duckdb");
		writeFileSync(file, "#!/bin/sh\n", { mode: 0o700 });
		assert.equal(resolveDuckDB({ LOG_DUCKDB_BIN: file }), file);
		assert.equal(resolveDuckDB({ LOG_DUCKDB_BIN: "./duckdb" }), undefined);
		assert.equal(resolveDuckDB({ LOG_DUCKDB_BIN: dir }), undefined);
		chmodSync(file, 0o600);
		assert.equal(resolveDuckDB({ LOG_DUCKDB_BIN: file }), undefined);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

const HAS_DUCKDB = !!resolveDuckDB();

test("sqlTool routes DuckDB temp_directory into per-query os.tmpdir and cleans up without touching cwd/.tmp", { skip: !HAS_DUCKDB }, async () => {
	const prevCwd = process.cwd();
	const sandboxCwd = mkdtempSync(join(tmpdir(), "log-sql-cwd-"));
	try {
		process.chdir(sandboxCwd);
		const tool = sqlTool({ defaultDb: "" });
		const res = await tool.execute(
			{
				query: "SELECT current_setting('temp_directory') AS td",
			},
			{} as any,
			undefined as any,
		);
		const rows = (res as any).structuredOutput?.rows ?? [];
		assert.equal(rows.length, 1);
		const td = String(rows[0].td);
		assert.ok(td.includes("log-sql-"), `expected per-query temp dir, got: ${td}`);
		assert.notEqual(td, ".tmp");
		assert.equal(existsSync(td), false, "per-query temp dir should be cleaned up after query");
		assert.equal(existsSync(join(sandboxCwd, ".tmp")), false, "must not create .tmp in cwd");

		// Force a spill under a tight memory limit and verify zero cwd/.tmp creation.
		const spillRes = await tool.execute(
			{
				query:
					"SET threads = 1; SET memory_limit = '16MB'; SELECT count(*) AS n FROM (SELECT range AS k, repeat('x', 512) AS v FROM range(40000) ORDER BY md5(CAST(range AS VARCHAR)))",
			},
			{} as any,
			undefined as any,
		);
		const spillRows = (spillRes as any).structuredOutput?.rows ?? [];
		assert.equal(Number(spillRows[0]?.n), 40000);
		assert.equal(existsSync(join(sandboxCwd, ".tmp")), false, "spill must not create .tmp in cwd");
	} finally {
		process.chdir(prevCwd);
		rmSync(sandboxCwd, { recursive: true, force: true });
	}
});
