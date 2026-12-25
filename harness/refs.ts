// A message between threads carries checks, not claims (docs/threads.md): each ref names something the receiver could
// look at itself, and it is checked when sent, so the receiver reads "✓ commit 249751f in ~/Code/log-server" instead of
// taking the sender's word. Kinds: commit:<hash>[@<repo dir>], entry:<log.sqlite id>, todo:<id>, path:<file>, artifact:<id>.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";

const expand = (p: string) => String(p).replace(/^~(?=\/|$)/, homedir());
const REPOS = ["~/Code/log-server", "~/Code/log", "~/Artifacts", "~/Ref"];

const commitIn = (hash: string, dirs: string[]) => {
	for (const d of dirs) {
		try {
			execFileSync("git", ["-C", expand(d), "cat-file", "-e", `${hash}^{commit}`], { stdio: "ignore", timeout: 3000 });
			return d;
		} catch {}
	}
};

export interface CheckedRef {
	ref: string;
	ok: boolean;
	why: string;
}

export interface ArtifactIndexRef {
	root?: number;
	items?: { id: number; title?: string; version?: number; home?: number | null }[];
	rooms?: { id: number; title?: string; home?: number | null }[];
}

const homeLabel = (ix: ArtifactIndexRef, home: number | null | undefined): string => {
	if (home == null || home === ix.root) return "main chat";
	const r = ix.rooms?.find((x) => x.id === home);
	return r ? `room ${r.id} "${r.title ?? ""}"` : `room ${home}`;
};

const hasDurableArtifact = (db: string | undefined, id: number): boolean => {
	if (!db) return false;
	try {
		const h = new DatabaseSync(db, { readOnly: true });
		const row = h.prepare("SELECT 1 AS ok FROM documents WHERE kind = 'rexcel.artifact' AND owner_id = ? LIMIT 1").get(id) as { ok?: number } | undefined;
		h.close();
		return Boolean(row?.ok);
	} catch {
		return false;
	}
};

// refs: strings; todoIds: ids on the user's list (open or done); db: log.sqlite path; artifactIndex: live ArtifactIndex.
export const checkRefs = (
	refs: unknown,
	{ todoIds = new Set<string>(), db, artifactIndex }: { todoIds?: Set<string>; db?: string; artifactIndex?: ArtifactIndexRef } = {},
): CheckedRef[] =>
	(Array.isArray(refs) ? refs : []).slice(0, 12).map((raw) => {
		const s = String(raw).trim();
		const [kind, ...rest] = s.split(":");
		const v = rest.join(":").trim();
		if (kind === "commit") {
			const [hash, repo] = v.split("@");
			if (!/^[0-9a-f]{6,40}$/i.test(hash)) return { ref: s, ok: false, why: "not a commit hash" };
			const where = commitIn(hash, repo ? [repo] : REPOS);
			return where ? { ref: s, ok: true, why: `in ${where}` } : { ref: s, ok: false, why: `not in ${repo ?? REPOS.join(", ")}` };
		}
		if (kind === "entry") {
			const id = Number(v);
			if (!Number.isInteger(id) || !db) return { ref: s, ok: false, why: "not an entry id" };
			try {
				const h = new DatabaseSync(db, { readOnly: true });
				const row = h.prepare("select json_extract(record,'$.kind') k from entries where id = ?").get(id) as { k?: string } | undefined;
				h.close();
				return row ? { ref: s, ok: true, why: String(row.k ?? "") } : { ref: s, ok: false, why: "no such entry" };
			} catch (e: unknown) {
				return { ref: s, ok: false, why: `unreadable (${e instanceof Error ? e.message : String(e)})` };
			}
		}
		if (kind === "todo") return todoIds.has(v) ? { ref: s, ok: true, why: "on the list" } : { ref: s, ok: false, why: "not on the list" };
		if (kind === "path") return existsSync(expand(v)) ? { ref: s, ok: true, why: "exists" } : { ref: s, ok: false, why: "missing" };
		if (kind === "artifact") {
			const id = Number(v.replace(/^a/, ""));
			if (!Number.isInteger(id) || id <= 0) return { ref: s, ok: false, why: "not an artifact id" };
			const item = artifactIndex?.items?.find((i) => i.id === id);
			if (item) {
				const ver = item.version ? ` v${item.version}` : "";
				return { ref: s, ok: true, why: `artifact${ver} "${item.title ?? ""}" in ${homeLabel(artifactIndex!, item.home)}` };
			}
			const room = artifactIndex?.rooms?.find((r) => r.id === id);
			if (room) {
				const where = room.home == null ? "root" : `in ${homeLabel(artifactIndex!, room.home)}`;
				return { ref: s, ok: true, why: `room "${room.title ?? ""}" ${where}` };
			}
			if (hasDurableArtifact(db, id)) return { ref: s, ok: false, why: "deleted (history kept in log)" };
			return { ref: s, ok: false, why: "no such artifact" };
		}
		return { ref: s, ok: false, why: "unknown kind (commit:, entry:, todo:, path:, artifact:)" };
	});

export const refsLine = (checked: CheckedRef[]) => (checked.length ? `\nChecks: ${checked.map((c) => `${c.ok ? "✓" : "✗"} ${c.ref} (${c.why})`).join(" · ")}` : "");
