// Use the web lockfile's stable compiler API. The server typecheck uses a different TS major.
// Only compiler libraries and the supplied public source map exist in the compiler's file system.
import ts from "../../web/node_modules/typescript/lib/typescript.js";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";

export type Member = { name: string; signature: string; note?: string; inferred?: boolean };
export type Declaration = Member & {
	kind: string; exported: boolean; members?: Member[]; target?: string;
};
export type ModuleRef = { path: string; declarations: Declaration[]; imports: string[]; reexports: string[] };

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const unsafe = /(?:https?:|[\\/]Users[\\/]|[\\/]home[\\/]|~\/|\b(?:Max|user says|assistant says|prompt|bearer|password|secret)\b|@|\d{5,}|sk-[\w-]+|[A-Za-z0-9_-]{52,})/i;
const printer = ts.createPrinter({ removeComments: true });
const syntax = (n: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, n, n.getSourceFile());
const typeText = (s: string) => {
	const text = clean(s);
	if (unsafe.test(text) || /(?:user|assistant|system)\s*:/i.test(text) || /["'`][^"'\n`]{65,}["'`]|=>\s*\{\s*return\b/.test(text)) return "[type omitted]";
	return text.length > 260 ? text.slice(0, 254) + " …" : text;
};
function comment(node: ts.Node) {
	// Only attached JSDoc prose; omit tags, samples, quotations, snippets and dialogue.
	const doc = ts.getJSDocCommentsAndTags(node).find(ts.isJSDoc);
	if (typeof doc?.comment !== "string") return;
	const first = clean(doc.comment.split(/\n\s*\n|(?<=[.!?])\s/)[0]);
	if (first.length < 12 || first.length > 175 || unsafe.test(first) || /[<>{}`"“”]|\s·\s|^(?:TODO|FIXME|User|Assistant|System)\b/i.test(first)) return;
	return first;
}
// The same source snapshot is used both for preview equality and compilation.
function referenceSources(files: Map<string, string>) {
	const sources = new Map([...files].map(([path, s]) => ["/src/" + path, s]));
	const web = join(import.meta.dirname, "../../web/node_modules");
	const lib = join(web, "typescript/lib");
	for (const file of readdirSync(lib).sort()) {
		if (/^lib\.[\w.]+\.d\.ts$/.test(file)) sources.set("/lib/" + file, readFileSync(join(lib, file), "utf8"));
	}
	for (const file of ["index", "jsx-runtime", "global"]) {
		sources.set("/react/" + file + ".d.ts", readFileSync(join(web, "@types/react", file + ".d.ts"), "utf8"));
	}
	return sources;
}

function programFor(files: Map<string, string>, sources = referenceSources(files)) {
	if (ts.version !== "5.8.3") throw new Error("Revalidate module reference against the pinned web TypeScript version");
	const options: ts.CompilerOptions = {
		target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX,
		strict: true, noEmit: true, skipLibCheck: true, types: [], allowJs: true,
		moduleResolution: ts.ModuleResolutionKind.Bundler, allowImportingTsExtensions: true,
	};
	const resolve = (id: string, from: string) => {
		if (id === "./" && from.startsWith("/react/")) return "/react/index.d.ts";
		if (id === "react" || id === "react/jsx-runtime") return "/react/" + (id === "react" ? "index" : "jsx-runtime") + ".d.ts";
		if (!id.startsWith(".") && !id.startsWith("@/")) return;
		const path = id.startsWith("@/") ? "/src/web/src/" + id.slice(2) : posix.resolve(posix.dirname(from), id);
		const stem = path.replace(/\.jsx?$/, "");
		return [path, stem + ".ts", stem + ".tsx", path + "/index.ts", path + "/index.tsx"].find(p => sources.has(p));
	};
	const host: ts.CompilerHost = {
		getCurrentDirectory: () => "/", getDefaultLibFileName: () => "/lib/lib.es2023.full.d.ts",
		getCanonicalFileName: f => f, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
		fileExists: f => sources.has(f), readFile: f => sources.get(f),
		getSourceFile: (name, lang) => sources.has(name) ? ts.createSourceFile(name, sources.get(name)!, lang, true) : undefined,
		writeFile: () => { throw new Error("Unexpected module emit"); },
		resolveModuleNames: (names, from) => names.map(id => {
			const resolvedFileName = resolve(id, from);
			return resolvedFileName ? { resolvedFileName } : undefined;
		}),
	};
	const program = ts.createProgram([...files.keys()].map(p => "/src/" + p), options, host);
	return { program, resolve };
}

const isExport = (node: ts.Node) => ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
const safeName = (s: string) => /^[A-Za-z_$][\w$-]*$/.test(s) || ["default", "*", "(call)", "[index]"].includes(s);
const nameOf = (n: ts.PropertyName | undefined) => n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n)) ? n.text : undefined;
const typeParams = (n: { typeParameters?: readonly ts.TypeParameterDeclaration[] }) =>
	n.typeParameters?.length ? "<" + n.typeParameters.map(t => typeText(syntax(t))).join(", ") + ">" : "";
function hasJsx(node: ts.Node): boolean {
	return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node) || !!ts.forEachChild(node, hasJsx);
}
function unwrap(n?: ts.Expression): ts.FunctionExpression | ts.ArrowFunction | undefined {
	if (!n) return;
	if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return n;
	if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n)) return unwrap(n.expression);
	if (ts.isCallExpression(n) && /^(?:React\.)?(?:memo|forwardRef)$/.test(n.expression.getText())) return unwrap(n.arguments[0]);
}
/** Strict type errors in `check` alone, compiled with the rest of `files`. An import outside `files` is unresolved in its importer. */
export function typeErrors(files: Map<string, string>, check: readonly string[]): string[] {
	const { program } = programFor(files);
	return check.flatMap(path => {
		const file = program.getSourceFile("/src/" + path);
		if (!file) return [`${path}: not compiled`];
		return [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
			.map(d => `${path}: TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
	});
}

export type PreviewReference = { key: string; refs: ModuleRef[] };

// Preview only. Include the actual compiler, extractor and declarations, even
// for a same-size edit or a path-only change. No timestamps or disk cache.
export function previewReference(files: Map<string, string>, previous?: PreviewReference): PreviewReference {
	const sources = referenceSources(files);
	const hash = createHash("sha256");
	const add = (data: string | Buffer) => hash.update(String(Buffer.byteLength(data)) + ":").update(data);
	add(readFileSync(import.meta.filename));
	add(readFileSync(join(import.meta.dirname, "../../web/node_modules/typescript/lib/typescript.js")));
	for (const [path, text] of sources) {
		add(path);
		add(text);
	}
	const key = hash.digest("hex");
	return previous?.key === key ? previous : { key, refs: compileReference(files, sources) };
}

export function compileReference(files: Map<string, string>, sources = referenceSources(files)): ModuleRef[] {
	const { program, resolve } = programFor(files, sources);
	const checker = program.getTypeChecker();
	const inferred = (t?: ts.Type): string => {
		if (!t || t.flags & ts.TypeFlags.Any) return "[unresolved]";
		if (t.isStringLiteral()) return "string";
		if (t.isNumberLiteral()) return "number";
		const value = checker.typeToString(t, undefined, ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope);
		if (/\bany\b|import\(|__type|\/src\//.test(value)) return "[unresolved]";
		// Literal values from initializers are not documentation.
		return typeText(value.replace(/"(?:[^"\\]|\\.)*"/g, "string").replace(/'(?:[^'\\]|\\.)*'/g, "string"));
	};
	const typed = (n: ts.Node & { type?: ts.TypeNode }) => n.type ? typeText(syntax(n.type)) : inferred(checker.getTypeAtLocation(n));
	function signature(n: ts.SignatureDeclaration, name: string, component = false): Member {
		const args = n.parameters.map((p, i) => {
			const label = ts.isIdentifier(p.name) ? p.name.text : component && !i ? "props" : "arg" + (i+1);
			return (p.dotDotDotToken ? "..." : "") + label + (p.questionToken || p.initializer ? "?" : "") + ": " + typed(p);
		});
		const sig = checker.getSignatureFromDeclaration(n);
		const noResult = ts.isConstructorDeclaration(n) || ts.isSetAccessorDeclaration(n);
		const result = noResult ? "" : ": " + (n.type ? typed(n) : inferred(sig?.getReturnType()));
		return { name, signature: name + typeParams(n) + "(" + args.join(", ") + ")" + result,
			...((!n.type && !noResult) || n.parameters.some(p => !p.type) ? { inferred: true } : {}) };
	}
	function member(n: ts.ClassElement | ts.TypeElement): Member | undefined {
		const mods = ts.canHaveModifiers(n) ? ts.getModifiers(n) ?? [] : [];
		if (mods.some(m => m.kind === ts.SyntaxKind.PrivateKeyword) || n.name && ts.isPrivateIdentifier(n.name)) return;
		const prefix = mods.filter(m => [ts.SyntaxKind.StaticKeyword, ts.SyntaxKind.ReadonlyKeyword, ts.SyntaxKind.ProtectedKeyword].includes(m.kind)).map(m => m.getText() + " ").join("");
		const name = nameOf(n.name) ?? (ts.isConstructorDeclaration(n) ? "constructor" : ts.isCallSignatureDeclaration(n) ? "(call)" : ts.isConstructSignatureDeclaration(n) ? "new" : ts.isIndexSignatureDeclaration(n) ? "[index]" : undefined);
		if (!name || !safeName(name)) return;
		const label = name + ("questionToken" in n && n.questionToken ? "?" : "");
		const note = comment(n);
		if (ts.isMethodDeclaration(n) && n.body && checker.getSymbolAtLocation(n.name)?.declarations?.some(d => ts.isMethodDeclaration(d) && !d.body)) return;
		if (ts.isIndexSignatureDeclaration(n)) return { name, signature: typeText(syntax(n)), note };
		if (ts.isMethodDeclaration(n) || ts.isMethodSignature(n) || ts.isConstructorDeclaration(n) || ts.isCallSignatureDeclaration(n) || ts.isConstructSignatureDeclaration(n) || ts.isAccessor(n)) {
			const item = signature(n, ts.isCallSignatureDeclaration(n) ? "" : label);
			return { ...item, name, signature: prefix + (ts.isGetAccessor(n) ? "get " : ts.isSetAccessor(n) ? "set " : "") + item.signature, note };
		}
		if (ts.isPropertyDeclaration(n) || ts.isPropertySignature(n)) return { name, signature: prefix + label + ": " + typed(n), note, ...(!n.type && { inferred: true }) };
	}
	function props(param?: ts.ParameterDeclaration): Member[] {
		if (!param) return [];
		return checker.getTypeAtLocation(param).getProperties().flatMap(sym => {
			const node = sym.declarations?.[0];
			if (!node || !node.getSourceFile().fileName.startsWith("/src/") || !ts.isTypeElement(node)) return [];
			const item = member(node);
			return item ? [item] : [];
		});
	}
	const result: ModuleRef[] = [];
	for (const path of [...files.keys()].sort()) {
		const sf = program.getSourceFile("/src/" + path)!;
		const declarations: Declaration[] = [];
		const imports = new Set<string>(), reexports = new Set<string>();
		const module = checker.getSymbolAtLocation(sf);
		const exported = new Set<ts.Symbol>();
		if (module) for (const symbol of checker.getExportsOfModule(module)) {
			const local = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
			// A renamed export exposes the alias, not the local binding's original name.
			if (local.name === symbol.name) exported.add(local);
		}
		for (const st of sf.statements) {
			const note = comment(st);
			const add = (name: string, kind: string, data: Partial<Declaration>, id?: ts.Node) => {
				if (!name || !safeName(name)) return;
				const symbol = id && checker.getSymbolAtLocation(id);
				declarations.push({ name, kind, exported: !!isExport(st) || !!symbol && exported.has(symbol), signature: name, note, ...data });
			};
			if (ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) {
				const spec = st.moduleSpecifier;
				const dest = spec && ts.isStringLiteral(spec) ? resolve(spec.text, sf.fileName) : undefined;
				const target = dest?.startsWith("/src/") ? dest.slice(5) : undefined;
				const from = spec && ts.isStringLiteral(spec) && /^[@a-zA-Z0-9._/-]{1,120}$/.test(spec.text) && !spec.text.startsWith("/") ?
					' from "' + spec.text + '"' : "";
				if (target) (ts.isImportDeclaration(st) ? imports : reexports).add(target);
				if (ts.isExportDeclaration(st)) {
					const clause = st.exportClause;
					if (clause && ts.isNamedExports(clause)) for (const el of clause.elements) {
						if (!spec && !el.propertyName) {
							const local = checker.getExportSpecifierLocalTargetSymbol(el)?.declarations?.[0];
							if (!local || !(ts.isImportSpecifier(local) || ts.isImportClause(local))) continue;
						}
						const name = el.name.text;
						const original = el.propertyName?.text ?? name;
						if (!safeName(original)) continue;
						add(name, spec ? "re-export" : "alias", { exported: true, signature: "export " + (st.isTypeOnly || el.isTypeOnly ? "type " : "") + "{ " + original + (name === original ? "" : " as " + name) + " }" + from, target });
					}
					else if (spec) {
						const symbol = target && checker.getSymbolAtLocation(spec);
						const members = symbol && !clause ? checker.getExportsOfModule(symbol)
							.filter(s => s.name !== "default" && safeName(s.name))
							.map(s => ({ name: s.name, signature: "export { " + s.name + " }" })) : [];
						add(clause?.name.text ?? "*", "re-export", { exported: true, signature: "export " + (clause ? syntax(clause) : "*") + from, target, ...(members.length && { members }) });
					}
				}
				continue;
			}
			if (ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) {
				const name = st.name?.text ?? "default";
				const kind = ts.isClassDeclaration(st) ? "class" : ts.isInterfaceDeclaration(st) ? "interface" : "type";
				const alias = ts.isTypeAliasDeclaration(st);
				const items = alias ? ts.isTypeLiteralNode(st.type) ? st.type.members : [] : st.members;
				const members = items.map(member).filter((m): m is Member => !!m);
				const tail = alias ? " = " + (items.length ? "{ … }" : typed(st)) :
					(st.heritageClauses ?? []).map(c => " " + (c.token === ts.SyntaxKind.ExtendsKeyword ? "extends " : "implements ") + c.types.map(t => ts.isIdentifier(t.expression) || ts.isPropertyAccessExpression(t.expression) ? typeText(syntax(t)) : "[expression]").join(", ")).join("");
				add(name, kind, { signature: kind + " " + name + typeParams(st) + tail, ...(members.length && { members }) }, st.name);
			} else if (ts.isEnumDeclaration(st)) {
				add(st.name.text, "enum", { signature: "enum " + st.name.text, members: st.members.map(m => nameOf(m.name)).filter((n): n is string => !!n && !unsafe.test(n)).map(name => ({ name, signature: name })) }, st.name);
			} else if (ts.isFunctionDeclaration(st) || ts.isVariableStatement(st) || ts.isExportAssignment(st)) {
				const nodes = ts.isVariableStatement(st) ? st.declarationList.declarations : [st];
				for (const n of nodes) {
					const id = ts.isExportAssignment(n) ? undefined : n.name;
					const name = id && ts.isIdentifier(id) ? id.text : "default";
					const fn = ts.isFunctionDeclaration(n) ? n : unwrap(ts.isExportAssignment(n) ? n.expression : n.initializer);
					if (fn) {
						if (ts.isFunctionDeclaration(fn) && fn.body && fn.name && checker.getSymbolAtLocation(fn.name)?.declarations?.some(d => ts.isFunctionDeclaration(d) && !d.body)) continue;
						const component = path.endsWith(".tsx") && (/^[A-Z]/.test(name) || name === "default") &&
							(hasJsx(fn) || (ts.isVariableDeclaration(n) && !!n.type && /^(?:React\.)?(?:FC|FunctionComponent)\b/.test(syntax(n.type))));
						const members = component ? props(fn.parameters[0]) : [];
						add(name, component ? "component" : "function", { ...signature(fn, name, component), ...(members.length && { members }) }, id);
					} else if (ts.isVariableDeclaration(n)) {
						const values = (binding: ts.BindingName): void => {
							if (!ts.isIdentifier(binding)) {
								for (const el of binding.elements) if (ts.isBindingElement(el)) values(el.name);
								return;
							}
							const explicit = n.type && binding === id;
							const printed = explicit ? typed(n) : inferred(checker.getTypeAtLocation(binding));
							const kind = n.parent.flags & ts.NodeFlags.Const ? "const" : n.parent.flags & ts.NodeFlags.Let ? "let" : "var";
							add(binding.text, kind, { signature: kind + " " + binding.text + ": " + printed, ...(!explicit && { inferred: true }) }, binding);
						};
						values(n.name);
					} else if (ts.isExportAssignment(n)) add("default", "default", { exported: true, signature: "default: " + inferred(checker.getTypeAtLocation(n.expression)), inferred: true });
				}
			}
		}
		result.push({ path, declarations, imports: [...imports].sort(), reexports: [...reexports].sort() });
	}
	return result;
}
