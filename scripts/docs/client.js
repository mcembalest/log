const $ = (s) => document.querySelector(s);
const pages = [...document.querySelectorAll("main > section")];
const nav = $("nav"),
	aside = $("aside"),
	menu = $("#menu");
const modal = $("dialog"),
	input = $("input"),
	results = $("#results");
const root = document.documentElement;
try {
	root.classList.toggle("dark", (localStorage.getItem("log-docs-theme") || "dark") === "dark");
} catch {}
$("#theme").onclick = () => {
	const dark = root.classList.toggle("dark");
	try {
		localStorage.setItem("log-docs-theme", dark ? "dark" : "light");
	} catch {}
};
function toggleMenu(open) {
	nav.classList.toggle("open", open);
	menu.setAttribute("aria-expanded", String(open));
}
menu.onclick = () => toggleMenu(!nav.classList.contains("open"));
document.addEventListener("click", (e) => {
	if (!menu.contains(e.target) && (!nav.contains(e.target) || e.target.closest("a"))) toggleMenu(false);
});
function link(label, id) {
	const a = document.createElement("a");
	a.href = "#" + id;
	a.textContent = label;
	return a;
}
// Each module is an inert JSON record in the standalone document. Keep just one
// expanded module, even after following a long chain of imports and re-exports.
const records = new Map([...document.querySelectorAll("script[data-module]")].map(n => [n.dataset.module, n]));
const view = document.createElement("div");
view.hidden = true;
const element = (tag, text, css) => {
	const node = document.createElement(tag);
	if (text) node.textContent = text;
	if (css) node.className = css;
	return node;
};
const symbolId = (path, name) => path + "::" + name;
function renderModule(path) {
	if (view.dataset.file === path) return;
	const [entries, imports, reexports] = JSON.parse(records.get(path).textContent);
	const system = document.getElementById(path).closest("section");
	const crumbs = element("div", "", "module-trail");
	crumbs.append(link("Modules", "module-reference"), " / ", link(system.querySelector(".part-title").textContent, system.id));
	view.replaceChildren(crumbs, element("h2", path.slice(path.lastIndexOf("/") + 1)), element("code", path, "module-path"));
	document.getElementById(path).after(view);
	view.dataset.file = path;
	view.className = "module-view";
	const seen = new Set();
	function heading(text, suffix) {
		const h = element("h2", text);
		h.id = path + ":" + suffix;
		view.append(h);
	}
	function anchor(node, name, text) {
		const id = symbolId(path, name);
		if (!seen.has(id)) node.id = id;
		seen.add(id);
		return link(text, id);
	}
	function describe(box, [name, signature, note, inferred], owner) {
		if (owner) box.append(anchor(box, owner + "." + name, name));
		const sig = element("code", signature, "module-signature");
		box.append(sig);
		if (inferred) box.append(element("small", "Includes inferred types", "module-note"));
		if (note) box.append(element("p", note));
	}
	const external = entries.filter(e => e[5]);
	const internal = entries.filter(e => !e[5]);
	if (!external.length) view.append(element("p", "No named exports. See internal declarations or module dependencies."));
	for (const [title, key, group] of [
		["Exported components", "components", external.filter(e => e[4] === "component")],
		["Exported API", "exports", external.filter(e => e[4] !== "component")],
		["Internal declarations", "internal", internal],
	]) {
		if (!group.length) continue;
		heading(title, key);
		const parent = key === "internal" ? element("details") : view;
		if (parent !== view) {
			parent.open = group.length < 12;
			parent.append(element("summary", group.length + " internal declarations"));
			view.append(parent);
		}
		for (const entry of group) {
			const [name, , , , kind, , members, target] = entry;
			const box = element("article");
			const label = element("h3");
			label.append(anchor(box, name, name), element("small", kind, "module-kind"));
			box.append(label);
			describe(box, entry);
			if (target) box.append(link(target, target));
			if (members?.length) {
				const list = element("details");
				list.open = members.length <= 8;
				list.append(element("summary", (kind === "component" ? "Props" : "Members") + " (" + members.length + ")"));
				for (const member of members) {
					const item = element("div", "", "module-member");
					describe(item, member, name);
					list.append(item);
				}
				box.append(list);
			}
			parent.append(box);
		}
	}
	for (const [label, key, files] of [["Re-exports", "reexports", reexports], ["Imports", "imports", imports]]) {
		if (!files.length) continue;
		heading(label, key);
		const list = element("div", "", "module-list");
		for (const file of files) list.append(link(file, file));
		view.append(list);
	}
	const footer = element("footer");
	const source = link("View source", "");
	source.href = "https://github.com/mcembalest/log/blob/main/" + path;
	footer.append(link("All modules", "module-reference"), source);
	view.append(footer);
}
function indexModules(add) {
	for (const [path, record] of records) {
		add(path, path, "Module", "");
		const [entries] = JSON.parse(record.textContent);
		for (const [name, , , , kind, exported, members] of entries) {
			const group = path + " / " + (exported ? "Exported " : "Internal ") + kind;
			add(symbolId(path, name), name, group, "");
			for (const [member] of members || []) add(symbolId(path, name + "." + member), member, path + " / " + name, "");
		}
	}
}

// Build the guide index independently from the symbol index.
let index;
function buildIndex() {
	const entries = [];
	let parent = "api-reference";
	function add(id, title, group, text) {
		const key = title.toLowerCase();
		entries.push({ id, title, group, key, root: parent, haystack: [key, group, text].join(" ").toLowerCase() });
	}
	for (const page of pages) {
		parent = page.id;
		const title = page.querySelector("h1").textContent;
		add(page.id, title, page.dataset.group, page.querySelector(".lead")?.textContent);
		for (const part of page.querySelectorAll(":scope > [data-doc-part]")) add(part.dataset.docPart, part.querySelector(".part-title").textContent, title, "");
		for (const h of page.querySelectorAll("h2[id]")) {
			if (view.contains(h)) continue;
			let text = "";
			for (let n = h.nextElementSibling; n && !n.matches("h2, [data-doc-part]"); n = n.nextElementSibling) {
				if (!["TABLE", "FOOTER"].includes(n.tagName)) text += " " + n.textContent;
			}
			add(h.id, h.textContent, title, text);
		}
		for (const row of page.querySelectorAll("table[data-group] tbody tr")) {
			add(row.id, (row.cells[0].querySelector("a, code") ?? row.cells[0]).textContent, title, [...row.cells].map((c) => c.textContent).join(" "));
		}
	}
	parent = "api-reference";
	return { entries, add };
}
let visiblePage, outline = [], activeLink, frame;
function updateOutline() {
	frame = undefined;
	let current;
	// Headings are ordered vertically. Only measure the few needed to locate the active one.
	let low = 0, high = outline.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (outline[mid].heading.getBoundingClientRect().top < 120) low = mid + 1;
		else high = mid;
	}
	current = outline[low - 1]?.link;
	if (current === activeLink) return;
	activeLink?.classList.remove("active");
	current?.classList.add("active");
	if (current && aside.clientWidth && (current.offsetTop < aside.scrollTop || current.offsetTop + current.offsetHeight > aside.scrollTop + aside.clientHeight))
		aside.scrollTop = current.offsetTop - aside.clientHeight / 3;
	activeLink = current;
}
function showPage(page) {
	if (visiblePage === page) return;
	visiblePage = page;
	pages.forEach((p) => (p.hidden = p !== page));
	const title = page.querySelector("h1");
	document.title = title.textContent + " · Log Docs";
	for (const a of nav.querySelectorAll("a")) {
		if (a.hash === "#" + page.id) {
			a.setAttribute("aria-current", "page");
			if (a.offsetTop < nav.scrollTop || a.offsetTop + 40 > nav.scrollTop + nav.clientHeight)
				nav.scrollTop = a.offsetTop - 100;
		} else a.removeAttribute("aria-current");
	}
	aside.replaceChildren();
	const headings = page.querySelectorAll(":scope > h2[id], :scope > [data-doc-part] > .part-title, :scope > [data-doc-part] > h2[id]");
	outline = [...headings].map(heading => {
		const a = link(heading.textContent, heading.id || heading.parentElement.dataset.docPart);
		if (heading.id && heading.closest("[data-doc-part]")) a.className = "nested";
		return { heading, link: a };
	});
	if (outline.length) {
		aside.append(element("strong", "On this page"), ...outline.map(item => item.link), element("hr"));
		if (!page.querySelector(".local-toc")) {
			const toc = element("details", "", "local-toc");
			toc.append(element("summary", "On this page"), ...outline.map(item => item.link.cloneNode(true)));
			toc.onclick = e => { if (e.target.closest("a")) toc.open = false; };
			title.after(toc);
		}
	}
	const source = link("View source", "");
	source.className = "ext";
	source.href =
		"https://github.com/mcembalest/log/" +
		(page.dataset.file.includes(".") ? "blob" : "tree") +
		"/main/" +
		page.dataset.file;
	aside.append(source);
	aside.scrollTop = 0;
}
const aliases = new Map(Object.entries(JSON.parse($("#module-aliases").textContent)));
let moduleFocus;
function route() {
	let id = location.hash.slice(1);
	try { id = decodeURIComponent(id); } catch {}
	const requested = id.split(":")[0];
	const path = aliases.get(requested) ?? requested;
	id = path + id.slice(requested.length);
	if (view.dataset.file) document.getElementById(view.dataset.file).setAttribute("aria-expanded", "false");
	view.hidden = !records.has(path);
	if (!view.hidden) {
		renderModule(path);
		document.getElementById(path).setAttribute("aria-expanded", "true");
	}
	const target = records.has(path) ? (id === path ? view : document.getElementById(id) || view) : document.getElementById(id);
	for (let n = target; n; n = n.parentElement) if (n.tagName === "DETAILS") n.open = true;
	const page = target?.closest("main > section") || pages[0];
	// A lazy declaration may not exist when the browser computes :target.
	moduleFocus?.classList.remove("module-focus");
	moduleFocus = view.contains(target) && target !== view ? target : undefined;
	moduleFocus?.classList.add("module-focus");
	showPage(page);
	if (target && target !== page && page.contains(target)) target.scrollIntoView();
	else window.scrollTo(0, 0);
	updateOutline();
}
window.addEventListener("hashchange", route);
window.addEventListener("scroll", () => {
	if (frame === undefined && aside.clientWidth) frame = requestAnimationFrame(updateOutline);
}, { passive: true });
window.addEventListener("resize", updateOutline);
route();
let searchRoot;
function search() {
	const q = input.value.trim().toLowerCase();
	const terms = q.split(/\s+/);
	results.replaceChildren();
	index ??= buildIndex();
	if (q && !index.modules) {
		indexModules(index.add);
		index.modules = true;
	}
	const matches = index.entries.filter(item => (!searchRoot || item.root === searchRoot) &&
		(!q || terms.every(term => item.haystack.includes(term))));
	const score = (item) => item.key === q ? 0 : item.key.startsWith(q) ? 1 : item.key.includes(q) ? 2 : 3;
	if (q) matches.sort((a, b) => score(a) - score(b));
	for (const item of matches.slice(0, q ? 60 : 8)) {
		const a = link(item.title, item.id),
			context = document.createElement("small");
		context.textContent = item.group;
		a.prepend(context);
		a.onclick = () => {
			const exportsList = document.getElementById(item.id)?.closest("article")?.querySelector("details");
			if (exportsList && q && exportsList.textContent.toLowerCase().includes(q)) exportsList.open = true;
			modal.close();
		};
		results.append(a);
	}
	if (!matches.length) results.textContent = "No matches. Try a setting name, model or filename.";
	results.scrollTop = 0;
}
const placeholder = input.placeholder;
function openSearch(scope) {
	searchRoot = scope;
	input.placeholder = scope ? "Search " + document.getElementById(scope).querySelector("h1").textContent : placeholder;
	input.value = "";
	search();
	modal.showModal();
	input.focus();
}
$("#search").onclick = () => openSearch();
for (const button of document.querySelectorAll("[data-find]")) button.onclick = () => openSearch(button.dataset.find);
// Re-open a collapsed section even when its URL has not changed.
document.addEventListener("click", e => {
	const a = e.target.closest("a[href^='#']");
	if (a && a.hash === location.hash) route();
});
if (!/Mac|iPhone|iPad/.test(navigator.platform)) $("kbd").textContent = "Ctrl K";
input.oninput = search;
modal.onclick = (e) => {
	if (e.target === modal) modal.close();
};
document.addEventListener("keydown", (e) => {
	if ((e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !modal.open)) {
		e.preventDefault();
		$("#search").click();
	}
	if (e.key === "Escape") {
		toggleMenu(false);
		if (modal.open) {
			e.preventDefault();
			modal.close();
		}
		return;
	}
	if (!modal.open) return;
	if (e.key === "Enter" && e.target === input) results.firstElementChild?.click();
	if (["ArrowUp", "ArrowDown"].includes(e.key)) {
		e.preventDefault();
		const choices = [input, ...results.children];
		choices[(choices.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length].focus();
	}
});
for (const btn of document.querySelectorAll("[data-copy]")) {
	btn.onclick = async () => {
		const code = btn.closest(".snippet").querySelector("code");
		try {
			await navigator.clipboard.writeText(code.textContent);
			btn.textContent = "Copied";
		} catch {
			window.getSelection().selectAllChildren(code);
			btn.textContent = "Selected";
		}
		setTimeout(() => (btn.textContent = "Copy"), 1600);
	};
}
// Code Mode figures: Both | Diagram | Code. The figure's data-mode picks the panes (style.css), aria-pressed the button.
for (const fig of document.querySelectorAll("figure[data-mode]")) {
	const buttons = [...fig.querySelectorAll(".fig-views button")];
	for (const btn of buttons) {
		btn.onclick = () => {
			fig.dataset.mode = btn.dataset.view;
			for (const b of buttons) b.setAttribute("aria-pressed", String(b === btn));
		};
	}
}
