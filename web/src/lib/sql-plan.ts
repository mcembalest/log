// Shared pure-TypeScript SQL clause -> relational-algebra AST parser (zero Node/DOM deps).
// Used by both server (`harness/sql.ts`) and browser (`web/src/lib/bash-subcircuit.ts`, `python-subcircuit.ts`,
// `js-dataflow-runtime.ts`, `SqlWiring.tsx`) so embedded SQL inside Python, Bash, or JS unpacks into full SqlPlan DAGs.

export type SqlOpKind = "scan" | "filter" | "join" | "agg" | "project" | "sort" | "limit" | "union" | "op";

export type SqlPlanNode = {
	id: string;
	op: SqlOpKind;
	sym: string;
	label: string;
	detail?: string;
	rows?: number;
	bytes?: number;
	ms?: number;
	children: SqlPlanNode[];
};

export type SqlPlan = {
	engine: "duckdb" | "sqlite";
	source: "profile" | "ast";
	query: string;
	totalMs?: number;
	bytesScanned?: number;
	outPath?: string;
	root: SqlPlanNode;
};

const shortFile = (p: string) => {
	const clean = p.replace(/^['"]|['"]$/g, "");
	const parts = clean.split("/");
	return parts.length > 2 ? parts.slice(-2).join("/") : clean;
};

const stripComments = (sql: string) =>
	sql
		.replace(/--[^\n]*/g, " ")
		.replace(/\/\*[\s\S]*?\*\//g, " ")
		.replace(/\s+/g, " ")
		.trim();

/** Parse a single SELECT / WITH query body into a relational-algebra operator tree. */
function parseSelectTree(cleaned: string, nid: () => string): SqlPlanNode {
	// Handle top-level UNION / UNION ALL / INTERSECT / EXCEPT outside parentheses
	const setParts = splitTopLevelSetOp(cleaned);
	if (setParts.length > 1) {
		const children = setParts.map((p) => parseSelectTree(p.sql, nid));
		const opName = setParts[1].op.toUpperCase();
		return { id: nid(), op: "union", sym: "∪", label: opName, detail: opName, children };
	}

	// Collect CTE alias names (WITH a AS (...), b AS (...)) so CTE references aren't double-counted as extra base scans.
	const cteNames = new Set<string>();
	for (const m of cleaned.matchAll(/(?:\bwith(?:\s+recursive)?|,)\s*([a-zA-Z_]\w*)\s+as\s*\(/gi)) {
		cteNames.add(m[1].toLowerCase());
	}

	const fromMatches = [...cleaned.matchAll(/\bfrom\s+([\w."'\/~-]+(?:\([^)]*\))?)(?:\s+(?:as\s+)?(\w+))?/gi)];
	const joinMatches = [
		...cleaned.matchAll(
			/\b((?:left|right|inner|outer|full|cross)?\s*join)\s+([\w."'\/~-]+(?:\([^)]*\))?)(?:\s+(?:as\s+)?(\w+))?(?:\s+on\s+([^;]+?)(?=\b(?:left|right|inner|outer|full|cross)?\s*join\b|\bwhere\b|\bgroup\s+by\b|\border\s+by\b|\blimit\b|\bhaving\b|$))?/gi,
		),
	];

	const scans: SqlPlanNode[] = [];
	const seen = new Set<string>();
	for (const m of fromMatches) {
		const raw = m[1].replace(/^['"]|['"]$/g, "");
		if (cteNames.has(raw.toLowerCase())) continue;
		const lbl = shortFile(raw);
		if (!seen.has(lbl)) {
			seen.add(lbl);
			scans.push({ id: nid(), op: "scan", sym: "R", label: lbl, detail: m[0].trim(), children: [] });
		}
	}
	if (!scans.length) scans.push({ id: nid(), op: "scan", sym: "R", label: "input", children: [] });

	let cur: SqlPlanNode = scans[0];
	for (let i = 1; i < scans.length; i++) {
		cur = { id: nid(), op: "join", sym: "⋈", label: "join", children: [cur, scans[i]] };
	}
	for (const jm of joinMatches) {
		const jt = (jm[1] || "join").toLowerCase().replace(/\s+/g, " ").trim();
		const rawTbl = jm[2].replace(/^['"]|['"]$/g, "");
		if (cteNames.has(rawTbl.toLowerCase())) continue;
		const tbl = shortFile(rawTbl);
		const cond = (jm[4] || "").trim();
		const right: SqlPlanNode = { id: nid(), op: "scan", sym: "R", label: tbl, detail: jm[0].trim(), children: [] };
		cur = {
			id: nid(),
			op: "join",
			sym: "⋈",
			label: cond ? `${jt.replace(/\s*join$/, "") || "inner"} · ${cond}` : jt,
			detail: jm[0].trim(),
			children: [cur, right],
		};
	}

	const whereM = /\bwhere\s+(.+?)(?=\bgroup\s+by\b|\border\s+by\b|\blimit\b|\bhaving\b|\bunion\b|\bintersect\b|\bexcept\b|;|$)/i.exec(cleaned);
	if (whereM) {
		cur = { id: nid(), op: "filter", sym: "σ", label: whereM[1].trim(), detail: `WHERE ${whereM[1].trim()}`, children: [cur] };
	}

	const groupM = /\bgroup\s+by\s+(.+?)(?=\bhaving\b|\border\s+by\b|\blimit\b|\bunion\b|;|$)/i.exec(cleaned);
	const selM = /\bselect\s+(?:distinct\s+)?(.+?)\bfrom\b/i.exec(cleaned);
	const hasAgg = selM && /\b(count|sum|avg|min|max|string_agg|array_agg|json_group_array|group_concat)\s*\(/i.test(selM[1]);
	if (groupM || hasAgg) {
		const gTxt = groupM ? `by ${groupM[1].trim()}` : "aggregate";
		cur = { id: nid(), op: "agg", sym: "γ", label: gTxt, detail: selM ? `SELECT ${selM[1].trim()}` : gTxt, children: [cur] };
	}

	const havingM = /\bhaving\s+(.+?)(?=\border\s+by\b|\blimit\b|\bunion\b|;|$)/i.exec(cleaned);
	if (havingM) {
		cur = { id: nid(), op: "filter", sym: "σ", label: `HAVING ${havingM[1].trim()}`, detail: `HAVING ${havingM[1].trim()}`, children: [cur] };
	}

	const orderM = /\border\s+by\s+(.+?)(?=\blimit\b|\boffset\b|;|$)/i.exec(cleaned);
	const limitM = /\blimit\s+(\d+)/i.exec(cleaned);
	if (orderM || limitM) {
		const bits = [orderM?.[1]?.trim(), limitM && `top ${limitM[1]}`].filter(Boolean);
		cur = { id: nid(), op: orderM ? "sort" : "limit", sym: "τ", label: bits.join(" · "), detail: bits.join(" · "), children: [cur] };
	}

	if (selM && !/^[\s*]+$/.test(selM[1])) {
		const cols = selM[1].trim();
		if (cols.length <= 120) {
			cur = { id: nid(), op: "project", sym: "π", label: cols, detail: `SELECT ${cols}`, children: [cur] };
		}
	}

	return cur;
}

function splitTopLevelSetOp(sql: string): Array<{ op: string; sql: string }> {
	const out: Array<{ op: string; sql: string }> = [];
	let depth = 0;
	let quote = "";
	let start = 0;
	let lastOp = "";
	for (let i = 0; i < sql.length; i++) {
		const ch = sql[i];
		if (quote) {
			if (ch === "\\" && i + 1 < sql.length) {
				i++;
				continue;
			}
			if (ch === quote) quote = "";
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === "(") depth++;
		else if (ch === ")" && depth > 0) depth--;
		else if (depth === 0 && (i === 0 || /\s/.test(sql[i - 1]))) {
			const m = /^(union\s+all|union|intersect|except)(?=\s)/i.exec(sql.slice(i));
			if (m) {
				const part = sql.slice(start, i).trim();
				if (part) out.push({ op: lastOp, sql: part });
				lastOp = m[1].replace(/\s+/g, " ");
				i += m[0].length;
				start = i;
			}
		}
	}
	const tail = sql.slice(start).trim();
	if (tail) out.push({ op: lastOp, sql: tail });
	return out;
}

/**
 * Parse a SQL query string (`SELECT`, `WITH`, `INSERT`, `UPDATE`, `DELETE`, `EXPLAIN`) into a relational-algebra SqlPlan.
 * Returns undefined if the string is not a recognizable SQL statement.
 */
export function parseSqlToPlan(sql: string, engine: "duckdb" | "sqlite" = "sqlite"): SqlPlan | undefined {
	const cleaned = stripComments(sql).replace(/;+\s*$/, "").trim();
	if (!cleaned) return undefined;

	let seq = 0;
	const nid = () => `a${++seq}`;

	// EXPLAIN [QUERY PLAN] <inner>
	const expM = /^explain(?:\s+analyze)?(?:\s+query\s+plan)?\s+([\s\S]+)$/i.exec(cleaned);
	if (expM) {
		const inner = parseSqlToPlan(expM[1], engine);
		if (!inner) return undefined;
		return {
			engine,
			source: "ast",
			query: cleaned,
			root: { id: nid(), op: "op", sym: "?", label: "EXPLAIN", detail: cleaned, children: [inner.root] },
		};
	}

	// SELECT / WITH
	if (/^(select|with)\b/i.test(cleaned)) {
		return { engine, source: "ast", query: cleaned, root: parseSelectTree(cleaned, nid) };
	}

	// INSERT [OR ...] INTO <table> ... [SELECT ...]
	const insM = /^insert(?:\s+or\s+\w+)?\s+into\s+([\w."'\/~-]+)([\s\S]*)$/i.exec(cleaned);
	if (insM) {
		const tbl = shortFile(insM[1]);
		const selIdx = insM[2].search(/\b(select|with)\b/i);
		const child: SqlPlanNode =
			selIdx >= 0
				? parseSelectTree(insM[2].slice(selIdx), nid)
				: { id: nid(), op: "scan", sym: "R", label: "VALUES", detail: insM[2].trim().slice(0, 80), children: [] };
		return {
			engine,
			source: "ast",
			query: cleaned,
			root: { id: nid(), op: "op", sym: "↓", label: `INSERT ${tbl}`, detail: cleaned, children: [child] },
		};
	}

	// UPDATE [OR ...] <table> SET <set> [WHERE <cond>]
	const updM = /^update(?:\s+or\s+\w+)?\s+([\w."'\/~-]+)\s+set\s+([\s\S]+)$/i.exec(cleaned);
	if (updM) {
		const tbl = shortFile(updM[1]);
		let cur: SqlPlanNode = { id: nid(), op: "scan", sym: "R", label: tbl, detail: `UPDATE ${tbl}`, children: [] };
		const whereM = /\bwhere\s+(.+?)(?=;|$)/i.exec(updM[2]);
		if (whereM) {
			cur = { id: nid(), op: "filter", sym: "σ", label: whereM[1].trim(), detail: `WHERE ${whereM[1].trim()}`, children: [cur] };
		}
		const setPart = updM[2].replace(/\bwhere\s+[\s\S]*$/i, "").trim();
		return {
			engine,
			source: "ast",
			query: cleaned,
			root: { id: nid(), op: "op", sym: "✎", label: `UPDATE ${tbl}`, detail: `SET ${setPart}`, children: [cur] },
		};
	}

	// DELETE FROM <table> [WHERE <cond>]
	const delM = /^delete\s+from\s+([\w."'\/~-]+)([\s\S]*)$/i.exec(cleaned);
	if (delM) {
		const tbl = shortFile(delM[1]);
		let cur: SqlPlanNode = { id: nid(), op: "scan", sym: "R", label: tbl, detail: `FROM ${tbl}`, children: [] };
		const whereM = /\bwhere\s+(.+?)(?=;|$)/i.exec(delM[2]);
		if (whereM) {
			cur = { id: nid(), op: "filter", sym: "σ", label: whereM[1].trim(), detail: `WHERE ${whereM[1].trim()}`, children: [cur] };
		}
		return {
			engine,
			source: "ast",
			query: cleaned,
			root: { id: nid(), op: "op", sym: "✕", label: `DELETE ${tbl}`, detail: cleaned, children: [cur] },
		};
	}

	// Fallback: string containing a SELECT / WITH clause after PRAGMA/ATTACH setup statements
	const embeddedSel = cleaned.match(/\b((?:with(?:\s+recursive)?\s+\w+\s+as\s*\([\s\S]+?\)\s*)?select\s+[\s\S]+)$/i);
	if (embeddedSel && /\bfrom\b/i.test(embeddedSel[1])) {
		return { engine, source: "ast", query: embeddedSel[1].trim(), root: parseSelectTree(embeddedSel[1].trim(), nid) };
	}

	return undefined;
}

const SQL_START_RE = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:select|with(?:\s+recursive)?|insert(?:\s+or\s+\w+)?\s+into|update(?:\s+or\s+\w+)?\s+\w+\s+set|delete\s+from|explain(?:\s+analyze)?(?:\s+query\s+plan)?)\b/i;

/** Returns true if a string literal looks like an actual SQL statement (not casual prose). */
export function looksLikeSql(s: string): boolean {
	const t = s.trim();
	if (t.length < 10) return false;
	if (!SQL_START_RE.test(t)) return false;
	if (/^\s*select\b/i.test(t) && !/\b(from|where|union|values|pragma|\(\))\b/i.test(t) && !/\bselect\s+[\w.*()'"]+$/i.test(t)) {
		return false;
	}
	return true;
}

/** Extract all string literals (triple-quoted Python, single/double quotes, JS template literals) from a snippet. */
export function extractStringLiterals(src: string): string[] {
	const out: string[] = [];
	for (let i = 0; i < src.length; ) {
		const ch = src[i];
		// Skip optional Python raw/f-string prefix (f, r, b, u, fr, rf)
		if ((ch === "'" || ch === '"' || ch === "`") && i >= 0) {
			const tri = src.slice(i, i + 3);
			if (tri === '"""' || tri === "'''") {
				const end = src.indexOf(tri, i + 3);
				if (end >= 0) {
					out.push(src.slice(i + 3, end));
					i = end + 3;
					continue;
				}
			}
			const q = ch;
			let j = i + 1;
			let buf = "";
			while (j < src.length) {
				const c = src[j];
				if (c === "\\" && j + 1 < src.length) {
					const nxt = src[j + 1];
					buf += nxt === "n" ? "\n" : nxt === "t" ? "\t" : nxt === "r" ? "\r" : nxt;
					j += 2;
					continue;
				}
				if (c === q) break;
				buf += c;
				j++;
			}
			if (j < src.length && src[j] === q) {
				out.push(buf);
				i = j + 1;
				continue;
			}
		}
		i++;
	}
	return out;
}

/** Extract the first valid SqlPlan embedded in any code expression (Python, JS, or Bash). */
export function extractFirstSqlPlan(
	expr: string,
	defaultEngine: "duckdb" | "sqlite" = "sqlite",
	varSql?: Map<string, string>,
): SqlPlan | undefined {
	const engine: "duckdb" | "sqlite" = /\bduckdb\b/i.test(expr) ? "duckdb" : /\bsqlite/i.test(expr) ? "sqlite" : defaultEngine;
	// 1. Check direct string literals inside the expression
	for (const lit of extractStringLiterals(expr)) {
		if (!looksLikeSql(lit)) continue;
		const plan = parseSqlToPlan(lit, engine);
		if (plan) return plan;
	}
	// 2. Check variable reference passed to execute(q) / sql(query) / read_sql(sql, con)
	if (varSql && varSql.size > 0) {
		const callM = /\b(?:execute|executemany|executescript|sql|query|prepare|read_sql(?:_query)?)\s*\(\s*([A-Za-z_]\w*)/i.exec(expr);
		if (callM) {
			const bound = varSql.get(callM[1]);
			if (bound && looksLikeSql(bound)) {
				const plan = parseSqlToPlan(bound, engine);
				if (plan) return plan;
			}
		}
	}
	return undefined;
}
