// The export's scrub of the user's dated quotes.
// Code: a dated reference to the user (") is cut with its clause:
// its whole parenthesis when it is all the parenthesis holds, else up to the parenthesis' end; a quote it opens that
// runs onto following comment lines is cut up to its closing mark. Punctuation left at the start of a line moves up to
// the line before. Prose (docs/Log.md): every sentence holding a quote of 20+ characters is dropped, a bold label in
// front of it stays, and a principle bullet keeps only its name. Pure functions; scripts/log-server-export.ts runs them.
const DATED = /\(\d+: the user\b|\bMax\b,?\s+(?:(?:20\d\d-)?[01]\d-[0-3]\d|\d{1,2} (?:Nov|Dec)\b)/;
const LEAD = /^(\s*(?:\/\/|#|--|\*|\/\*|\{\/\*|\\\*)\s*)/;

// The index of the ")" closing the "(" at open, skipping quoted text; -1 when it doesn't close on this line.
const closeOf = (line, open) => {
	let depth = 0, q = false;
	for (let i = open; i < line.length; i++) {
		if (line[i] === '"') q = !q;
		if (q) continue;
		if (line[i] === "(") depth++;
		if (line[i] === ")" && --depth === 0) return i;
	}
	return -1;
};
// The unclosed "(" before at, or -1.
const enclosing = (line, at) => {
	let depth = 0;
	for (let i = at - 1; i >= 0; i--) {
		if (line[i] === ")") depth++;
		if (line[i] === "(" && depth-- === 0) return i;
	}
	return -1;
};

// One line: { text, running (a quote still open), paren (an opening "(" was cut with it) }.
const cutLine = (line) => {
	const m = DATED.exec(line);
	if (!m) return { text: line };
	let s = m.index;
	if (line[s] !== "(") while (s > 0 && /[\s;,:]/.test(line[s - 1])) s--;
	const open = line[s] === "(" ? s : line[s - 1] === "(" ? s - 1 : -1;
	const enc = open >= 0 ? open : enclosing(line, s);
	if (open >= 0 || (enc >= 0 && !line.slice(enc + 1, s).trim())) {
		const close = closeOf(line, enc);
		const from = line.slice(0, enc).replace(/\s+$/, "");
		if (close > 0) return cutLine(from + line.slice(close + 1));
		return { text: from, running: (line.slice(enc).match(/"/g) ?? []).length % 2 === 1, paren: true };
	}
	if (enc >= 0) {
		const close = closeOf(line, enc);
		if (close > 0) return cutLine(line.slice(0, s) + line.slice(close));
	}
	if (enc < 0) {
		// a ")" closing a parenthesis opened on an earlier line ends the clause
		let depth = 0, q = false;
		for (let i = s; i < line.length; i++) {
			if (line[i] === '"') q = !q;
			if (q) continue;
			if (line[i] === "(") depth++;
			if (line[i] === ")" && depth-- === 0) return cutLine(line.slice(0, s) + line.slice(i));
		}
	}
	return { text: line.slice(0, s).replace(/[\s:—-]+$/, ""), running: (line.slice(s).match(/"/g) ?? []).length % 2 === 1 };
};

export const unquoteCode = (text) => {
	const out = [];
	let running = false, paren = false, changed = 0;
	// push a changed comment line: leading punctuation goes up to the line before
	const put = (line) => {
		let lead = LEAD.exec(line)?.[1];
		if (lead !== undefined) {
			const body = line.slice(lead.length), p = /^[).;,:\s]+/.exec(body)?.[0] ?? "";
			if (p && out.length) {
				let up = p.replace(/[;,:\s]/g, "");
				if (/[.!?]$/.test(out[out.length - 1].trim())) up = up.replace(/^\./, "");
				if (up) out[out.length - 1] = out[out.length - 1].replace(/[\s,;:]+$/, "") + up;
				if (!body.slice(p.length).trim()) return;
				line = lead.replace(/(\S)$/, "$1 ") + body.slice(p.length);
			}
			if (!body.trim() || !line.slice(lead.length).trim()) return;
		}
		out.push(line);
	};
	for (const line of text.split("\n")) {
		if (running) {
			changed++;
			const lead = LEAD.exec(line)?.[1];
			if (lead === undefined) { running = false; out.push(line); continue; }
			const close = line.indexOf('"');
			if (close < 0) continue;
			running = false;
			let rest = line.slice(close + 1);
			if (paren) {
				paren = false;
				rest = rest.replace(/^[\s;,]+/, "");
				if (rest.startsWith(")")) rest = rest.slice(1);
				else if (rest.trim()) rest = "(" + rest;
			}
			put(lead + rest);
			continue;
		}
		const c = cutLine(line);
		if (c.text === line) { out.push(line); continue; }
		changed++;
		const comment = LEAD.test(line);
		running = !!c.running && comment;
		paren = !!c.paren;
		if (comment) put(c.text);
		else out.push(c.text);
	}
	return { text: out.join("\n"), changed };
};

const QUOTE = /"[^"\n]{20,}"|“[^”\n]{20,}”/g;
export const unquoteProse = (text) => {
	let changed = 0;
	const lines = text.split("\n").flatMap((line) => {
		if (!line.match(QUOTE)) return [line];
		changed++;
		const bullet = /^(\s*[-*] \*\*[^*]+\*\*(?: \([^)]*\))?)[^"]*"/.exec(line);
		if (bullet) return [bullet[1]];
		const quotes = [];
		const masked = line.replace(QUOTE, (q) => `\u0000${quotes.push(q) - 1}\u0000`);
		const kept = masked
			.split(/(?<=[.!?)]|\.\*\*|\u0000)\s+(?=[A-Z*\[`(])/)
			.filter((s) => !s.includes("\u0000"))
			.join(" ")
			.trim();
		return kept ? [kept] : [];
	});
	const undated = lines.map((l) => {
		const u = l.replace(/\s*\([^()]*\bMax\b,?\s+(?:\d{1,2} (?:Nov|Dec)|(?:20\d\d-)?[01]\d-[0-3]\d)[^()]*\)/g, "");
		if (u !== l) changed++;
		return u;
	});
	return { text: undated.join("\n").replace(/\n{3,}/g, "\n\n"), changed };
};

// The user becomes "the user", on the export copy only. A string literal
// that is just "User" (a label or node id) becomes "User"; at a sentence's or a comment's or a string's start it is
// "The user"; elsewhere "the user", possessives "the user's". Identifiers naming them get neutral names.
const IDENTS = [["isUser", "isUser"], ["tellUser", "tellUser"], ["hourUser", "hourUser"]];
export const userify = (text) => {
	let n = 0;
	const count = (to) => () => (n++, to);
	let t = text.replace(/(["'`])the user\1/g, (_, q) => (n++, `${q}User${q}`));
	for (const [from, to] of IDENTS) t = t.replace(new RegExp(`\\b${from}\\b`, "g"), count(to));
	t = t.replace(/\bMax-(?=[a-z])/g, count("user-"));
	t = t.replace(/([{,]\s*)the user(?=\s*:)/g, (_, pre) => (n++, `${pre}User`));
	t = t.replace(/\bMax(?= (?:messages?|turns?|entries|taps?)\b)/g, count("user"));
	t = t.replace(/(^|[.!?]["')]?\s+|^\s*(?:\/\/|#|--|\*|\/\*|\{\/\*|\\\*|[-*] )\s*(?:\*\*)?|["'`[]|\*\*)the user\b/gm, (_, pre) => (n++, `${pre}The user`));
	t = t.replace(/\bMax\b/g, count("the user"));
	// Pronouns for them after "the user", on that line and the next (main 12-04 21:55): singular they, its verb agreeing.
	const lines = t.split("\n");
	const IRREG = { is: "are", was: "were", has: "have", does: "do", goes: "go" };
	const they = (l) =>
		l
			.replace(/\b(H|h)e (\w+)/g, (m, h, v) => (n++, `${h === "H" ? "T" : "t"}hey ${IRREG[v] ?? (/(ss|sh|ch|x|o)es$/.test(v) ? v.slice(0, -2) : /ies$/.test(v) ? v.slice(0, -3) + "y" : /[^s]s$/.test(v) ? v.slice(0, -1) : v)}`))
			.replace(/\bhimself\b/g, count("themselves"))
			.replace(/\bhis\b/g, count("their"))
			.replace(/\bHis\b/g, count("Their"))
			.replace(/\bhim\b/g, count("them"));
	for (let i = 0; i < lines.length; i++) if (/the user/i.test(lines[i]) || (i && /the user/i.test(lines[i - 1]))) lines[i] = they(lines[i]);
	t = lines.join("\n");
	return { text: t, changed: n };
};

// Comments say why, not when or who (main 12-04 22:02): on the export copy, a comment loses its references to this
// instance's history: briefs, dates and times, thread/entry/artifact ids, commit hashes,
// job ids and memo names. A reference in a parenthesis drops with its item (the parenthesis too when emptied); one
// leading its sentence ("BRIEF-x: …", "25 Nov 08:04: …") drops with its colon; "on/since/as of <date>" drops whole.
// Code and strings are left alone; whatever is left is counted for review (instanceLeft).
const MON = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*";
const REF = [
	String.raw`(?:night\/)?briefs\/BRIEF-[\w.-]+?(?:\.md)?(?: §?\d+(?:\.\d+)?)?`,
	String.raw`BRIEF-[\w-]+(?:\.md)?(?:,? -\d+)*(?: §?\d+(?:\.\d+)?)?`,
	String.raw`(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\w* )?(?!2 Jan\b)\d{1,2} ${MON}(?: 20\d\d)?(?:,? \d{1,2}:\d\d)?`,
	String.raw`(?!Jan 2\b)${MON} \d{1,2}(?!\d)(?:,? 20\d\d)?(?:,? \d{1,2}:\d\d)?`,
	// Format examples use a made-up day, 2 January 2030 ("2030-01-02T14:05", "Wed Jan 2", "2 Jan 2030"): not references
	String.raw`20(?!30)\d\d-[01]\d-[0-3]\d(?:[ T]\d\d:\d\d(?::\d\d)?)?`,
	String.raw`(?<![\w.$-])1[012]-[0-3]\d(?: \d\d:\d\d)?(?![\w.¢-])`,
	String.raw`20(?!30)\d{6}-\d{6}-[\w.]+`,
	String.raw`(?:\b(?:thread|threads|conversation|artifact|entry|entries|card|standing|record)\s?#?|\be)\d{4,6}(?:[,/ and]+\d{4,6})*`,
	String.raw`(?<![\w.:/,#$-])(?!160000\b)\d{5,6}(?![\w.:/,-]|\s?(?:tokens|px|ms|bytes))`,
	String.raw`\`?(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,12}\`?(?:\.\.\`?[0-9a-f]{7,12}\`?)?(?![\w-])`,
	String.raw`decisions(?:-history)?\.md|PLAN rev [\d.]+ ?§?[\d.]*(?: rule \d+)?`,
].join("|");
const ANY = new RegExp(REF);
const CUTS = [
	// a parenthesis that tells a story from a dated or numbered start ("", "") drops whole
	[new RegExp(String.raw`\s*\((?:e\.g\.,? )?(?:${REF})[^()]*?:\s[^()]*\)`, "g"), ""],
	// a parenthesis item: "(x; REF)" "(REF, x)" "(REF)"
	[new RegExp(String.raw`(\((?:[^()]*?))(?:[;,]\s*)(?:see |as |from |per |in |for |since |on |after |before |cf\.? )?(?:${REF})(?:[^();,]*?)(?=\))`, "g"), "$1"],
	[new RegExp(String.raw`\((?:see |as |from |per |in |for |since |on |after |before |cf\.? )?(?:${REF})(?:[^();,]*?)(?:[;,]\s*|(?=\)))`, "g"), "("],
	// "(set before REF: …)" keeps what follows the colon; "(23:30)" a bare time drops
	[new RegExp(String.raw`\((?:\w+ ){1,2}(?:before|since|after|until|on) (?:${REF})(?::\s*|(?=\)))`, "g"), "("],
	[/\s*\(\d{1,2}:\d\d\)/g, ""],
	[/\s*\(\s*\)/g, ""],
	// leading clause
	[new RegExp(String.raw`(^|[.;]\s+)(?:\(?(?:${REF})\)?(?:,? (?:and|then) (?:${REF}))?[^.:;()]{0,40}?:\s+)`, "g"), "$1"],
	// on/since/as of/until <date>
	[new RegExp(String.raw`(?:,?\s+|^)(?:[Oo]n|[Ss]ince|[Aa]s of|[Uu]ntil|[Ff]rom|[Bb]y|[Bb]efore|[Aa]fter|[Ii]n|[Aa]t|[Ss]ee)\s+(?:${REF})(?=[\s.,;:)]|$)`, "g"), ""],
	// a trailing "(… REF)" or ", REF" left at the end
	[new RegExp(String.raw`[,;]\s+(?:${REF})(?=[.)]|$)`, "g"), ""],
];
const COMMENT = /^(\s*(?:\/\/|#|--|\*|\/\*|\{\/\*)\s?)(.*)$/;
const TRAIL = /^(.*?[;,)}\]]\s+)(\/\/\s?)(.*)$/;
// names: {id: "Usage"} (organs.ts ORGAN_NAMES): an organ thread's id becomes its name first ("the Usage thread" → "the
// Usage thread", "UI" → "UI"), so the sentence keeps its meaning.
export const unrefComments = (text, names = {}) => {
	let changed = 0, left = 0;
	const fix = (body) => {
		let b = body
			.replace(/\b(?:[Tt]hread|[Aa]rtifact|[Cc]onversation) (\d{3,6})\b/g, (m, id) => (names[id] ? `the ${names[id]} thread` : m))
			.replace(/\b([A-Z][\w ]{1,10}?) (\d{3,6})\b/g, (m, w, id) => (names[id] === w ? w : m))
			.replace(/\bthe the\b/g, "the");
		for (let i = 0; i < 3 && ANY.test(b); i++) for (const [re, to] of CUTS) b = b.replace(re, to);
		const indent = /^\s*/.exec(b)[0];
		b = indent + b.slice(indent.length).replace(/([.!?]\s+)([a-z]+)(?![\w(.])/g, (m, p, w) => (body.includes(m) ? m : p + w[0].toUpperCase() + w.slice(1)))
		if (!/\S\s{2,}\S/.test(body)) b = indent + b.slice(indent.length).replace(/\s{2,}/g, " ")
		b = b.replace(/\s+([,;:)]|\.(?=\s|$))/g, "$1").replace(/\(\s+/g, "(").replace(/^(\s*)[.,;:](?=\s|$)\s*/, "$1").replace(/([.;:])[.;:]+(?=\s|$)/g, "$1");
		if (b && /^[a-z]/.test(b) && /^[a-z]/.test(body) === false) b = b[0].toUpperCase() + b.slice(1);
		return b;
	};
	const out = text.split("\n").map((line) => {
		const m = COMMENT.exec(line) ?? TRAIL.exec(line);
		if (!m) return line;
		const [lead, body] = m.length === 4 ? [m[1] + m[2], m[3]] : [m[1], m[2]];
		if (!ANY.test(body)) return line;
		const b = fix(body);
		if (b !== body) changed++;
		if (ANY.test(b)) (left++, process.env.UNREF_LEFT && console.error(`UNREF ${b.trim()}`));
		if (!/[\w`]/.test(b)) return m.length === 4 ? m[1].replace(/\s+$/, "") : null;
		return (lead + b).replace(/\s+$/, "");
	});
	return { text: out.filter((l) => l !== null).join("\n"), changed, left };
};
