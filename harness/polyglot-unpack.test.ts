import test from "node:test";
import assert from "node:assert/strict";
import { parseBashSubcircuit } from "../web/src/lib/bash-subcircuit.ts";
import { parsePythonSubcircuit } from "../web/src/lib/python-subcircuit.ts";
import { parseSqlToPlan, type SqlPlanNode } from "../web/src/lib/sql-plan.ts";

const flattenOps = (n: SqlPlanNode): string[] => [n.op, ...n.children.flatMap(flattenOps)];

test("parses SELECT/JOIN/WHERE/GROUP BY/ORDER BY/LIMIT/UNION/DML into relational-algebra SqlPlans", () => {
	const sel = parseSqlToPlan(
		`WITH recent AS (SELECT id, kind FROM entries)
       SELECT e.kind, COUNT(*) AS n
       FROM entries e
       LEFT JOIN threads t ON e.thread = t.id
       WHERE e.id > 1000
       GROUP BY e.kind
       ORDER BY n DESC
       LIMIT 25`,
		"sqlite",
	);
	assert.ok(sel);
	const ops = flattenOps(sel.root);
	for (const expected of ["scan", "join", "filter", "agg", "sort", "project"]) {
		assert.ok(ops.includes(expected), `expected ${expected} in ${ops.join(",")}`);
	}

	const unionPlan = parseSqlToPlan("SELECT id FROM a WHERE x = 1 UNION ALL SELECT id FROM b WHERE y = 2", "duckdb");
	assert.equal(unionPlan?.root.op, "union");
	assert.equal(unionPlan?.root.children.length, 2);

	const upd = parseSqlToPlan("UPDATE todos SET status = 'done' WHERE id = 'x'", "sqlite");
	assert.equal(upd?.root.label, "UPDATE todos");
	assert.deepEqual(flattenOps(upd!.root), ["op", "filter", "scan"]);

	const del = parseSqlToPlan("DELETE FROM entries WHERE id < 10", "sqlite");
	assert.equal(del?.root.label, "DELETE entries");
	assert.deepEqual(flattenOps(del!.root), ["op", "filter", "scan"]);
});

test("unpacks nested Python heredoc with con.execute SQL inside for-loops and nested if/for blocks", () => {
	const cmd = `python3 - <<'PY'
import sqlite3, json
con = sqlite3.connect('/Users/test/.log-server/log.sqlite')
for eid, raw in con.execute("SELECT id, record FROM entries WHERE kind = 'log.assistant' ORDER BY id DESC LIMIT 400"):
    d = json.loads(raw)
    for part in d.get("parts", []):
        if part.get("type") == "tool-call":
            print(eid, part.get("name"))
for eid, raw in con.execute("SELECT id, record FROM entries WHERE kind = 'pi.toolResult' ORDER BY id DESC LIMIT 200"):
    d = json.loads(raw)
    if d.get("isError"):
        print("err", eid)
PY`;

	const stages = parseBashSubcircuit(cmd);
	assert.ok(stages);
	const sqlStages = stages.filter((s) => !!s.sqlPlan);
	assert.equal(sqlStages.length, 2);

	for (const s of sqlStages) {
		const ops = flattenOps(s.sqlPlan!.root);
		for (const expected of ["scan", "filter", "sort", "project"]) {
			assert.ok(ops.includes(expected), `expected ${expected} in ${ops.join(",")}`);
		}
	}

	const firstSqlIdx = stages.indexOf(sqlStages[0]);
	const firstForIdx = stages.findIndex((s) => s.kind === "loop" && s.opLabel.includes("eid"));
	assert.ok(firstForIdx > firstSqlIdx);
	assert.ok(stages[firstForIdx].from.includes(firstSqlIdx));
	assert.equal(stages[firstForIdx].edgeLabel, "rows");
	assert.ok((stages[firstForIdx].loopBodyIdxs?.length ?? 0) >= 3);

	const nestedForIdx = stages.findIndex((s) => s.kind === "loop" && s.opLabel.includes("part"));
	assert.ok(nestedForIdx > firstForIdx);
	assert.ok(stages[firstForIdx].loopBodyIdxs?.includes(nestedForIdx));
	assert.ok((stages[nestedForIdx].loopBodyIdxs?.length ?? 0) >= 1);
});

test("resolves Python SQL string variables passed into cur.execute(q) and handles >3 loops without cap", () => {
	const py = `
q = """
SELECT thread_id, COUNT(*) AS cnt
FROM entries
WHERE kind = 'log.user'
GROUP BY thread_id
ORDER BY cnt DESC
LIMIT 10
"""
rows = cur.execute(q).fetchall()
for i in range(4):
    print(i)
for j in ['a', 'b']:
    print(j)
for k in range(3):
    print(k)
for m in range(2):
    print(m)
`;
	const stages = parsePythonSubcircuit(py);
	const sql = stages.find((s) => !!s.sqlPlan);
	assert.ok(sql);
	assert.equal(sql.varName, "rows");
	assert.ok(flattenOps(sql.sqlPlan!.root).includes("agg"));
	const loops = stages.filter((s) => s.kind === "loop");
	assert.equal(loops.length, 4);
	assert.equal(loops[0].staticIterations, 4);
	assert.equal(loops[1].staticIterations, 2);
});

test("recursively unpacks direct sqlite3/duckdb CLI calls and nested bash -c loops containing SQL", () => {
	const direct = parseBashSubcircuit(
		`sqlite3 ~/.log-server/log.sqlite "SELECT id, kind FROM entries WHERE id > 50 ORDER BY id DESC LIMIT 10"`,
	);
	assert.ok(direct);
	assert.ok(direct.some((s) => !!s.sqlPlan && s.sqlPlan.engine === "sqlite"));

	const nested = parseBashSubcircuit(
		`bash -c 'for id in 10 20 30; do duckdb -c "SELECT * FROM events WHERE id = $id LIMIT 5"; done'`,
	);
	assert.ok(nested);
	const loop = nested.find((s) => s.kind === "loop");
	const sql = nested.find((s) => !!s.sqlPlan);
	assert.equal(loop?.staticIterations, 3);
	assert.equal(sql?.sqlPlan?.engine, "duckdb");
	assert.ok(loop?.loopBodyIdxs?.includes(nested.indexOf(sql!)));
});

test("dedupes SQL plans so loop headers and stdout gather nodes never duplicate embedded SQL", () => {
	const cmd = `python3 - <<'PY'
import sqlite3, json
con = sqlite3.connect('log.sqlite')
for eid, raw in con.execute("SELECT id, record FROM entries WHERE kind = 'log.user' LIMIT 50"):
    r = json.loads(raw)
    if r.get("ok"):
        print(eid)
    else:
        print("no", eid)
PY`;
	const stages = parseBashSubcircuit(cmd);
	assert.ok(stages);
	const sqlStages = stages.filter((s) => !!s.sqlPlan);
	assert.equal(sqlStages.length, 1);
	assert.equal(sqlStages[0].kind, "transform");
	assert.ok(stages.every((s) => s.kind !== "loop" || !s.sqlPlan));
	assert.ok(stages.every((s) => s.opClass !== "gather" || !s.sqlPlan));
});
