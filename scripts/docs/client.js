const $ = (s) => document.querySelector(s);
const pages = [...document.querySelectorAll("section")];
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
// Build once on first search. Deep links (including model rows) exist in the HTML.
let index;
function buildIndex() {
	const entries = [];
	function add(id, title, group, text) {
		const key = title.toLowerCase();
		entries.push({ id, title, group, key, haystack: [key, group, text].join(" ").toLowerCase() });
	}
	for (const page of pages) {
		const title = page.querySelector("h1").textContent;
		add(page.id, title, page.querySelector(".eyebrow").textContent, page.querySelector(".lead")?.textContent);
		for (const h of page.querySelectorAll("h2")) {
			let text = "";
			for (let n = h.nextElementSibling; n && n.tagName !== "H2"; n = n.nextElementSibling) {
				if (!["TABLE", "FOOTER"].includes(n.tagName)) text += " " + n.textContent;
			}
			add(h.id, h.textContent, title, text);
		}
		for (const row of page.querySelectorAll("table[data-group] tbody tr")) {
			add(row.id, (row.cells[0].querySelector("a, code") ?? row.cells[0]).textContent, title, [...row.cells].map((c) => c.textContent).join(" "));
		}
	}
	return entries;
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
	activeLink = current;
}
function showPage(page) {
	if (visiblePage === page) return;
	visiblePage = page;
	pages.forEach((p) => (p.hidden = p !== page));
	const title = page.querySelector("h1");
	document.title = title.textContent + " · Log Docs";
	for (const a of nav.querySelectorAll("a")) {
		if (a.hash === "#" + (page.dataset.nav || page.id)) {
			a.setAttribute("aria-current", "page");
			if (a.offsetTop < nav.scrollTop || a.offsetTop + 40 > nav.scrollTop + nav.clientHeight)
				nav.scrollTop = a.offsetTop - 100;
		} else a.removeAttribute("aria-current");
	}
	aside.replaceChildren();
	const headings = page.querySelectorAll("h2");
	outline = [...headings].map((heading) => ({ heading, link: link(heading.textContent, heading.id) }));
	if (headings.length) {
		const label = document.createElement("strong");
		label.textContent = "On this page";
		aside.append(label, ...outline.map((item) => item.link), document.createElement("hr"));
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
function route() {
	const id = location.hash.slice(1);
	const target = document.getElementById(id === "explorer/atlas.ts" ? "explorer/threads.ts" : id);
	const page = target?.closest("section") || pages[0];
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
function search() {
	const q = input.value.trim().toLowerCase();
	const terms = q.split(/\s+/);
	results.replaceChildren();
	index ??= buildIndex();
	const matches = q ? index.filter((item) => terms.every((term) => item.haystack.includes(term))) : index;
	const score = (item) => item.key === q ? 0 : item.key.startsWith(q) ? 1 : item.key.includes(q) ? 2 : 3;
	if (q) matches.sort((a, b) => score(a) - score(b));
	for (const item of matches.slice(0, q ? 60 : 8)) {
		const a = link(item.title, item.id),
			context = document.createElement("small");
		context.textContent = item.group;
		a.prepend(context);
		a.onclick = () => {
			const exportsList = document.getElementById(item.id).closest("article")?.querySelector("details");
			if (exportsList && q && exportsList.textContent.toLowerCase().includes(q)) exportsList.open = true;
			modal.close();
		};
		results.append(a);
	}
	if (!matches.length) results.textContent = "No matches. Try a setting name, model or filename.";
	results.scrollTop = 0;
}
$("#search").onclick = () => {
	input.value = "";
	search();
	modal.showModal();
	input.focus();
};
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
