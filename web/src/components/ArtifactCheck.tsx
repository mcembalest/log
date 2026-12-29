// The Check button's state and output, for a file-backed artifact with an executable `check` beside it (files/files.ts).
import { useEffect, useState, type RefObject } from "react";
import { toast } from "sonner";
import type { ArtifactMeta } from "@/components/ArtifactCard";
import { cn } from "@/lib/utils";

type Draft = { text: string; base: number; from: string };
type Args = { artifact: ArtifactMeta; draft?: Draft; setDraft: (d?: Draft) => void; dirty: boolean; edit: (on: boolean) => Promise<void>; editor: RefObject<HTMLTextAreaElement | null> };

export function useCheck({ artifact, draft, setDraft, dirty, edit, editor }: Args) {
  // A file-backed artifact with an executable `check` beside it (files/files.ts): a Check button that saves the draft
  // (staying in Edit) and shows the checker's output under the source. Such an artifact opens straight in Edit.
  const [checkable, setCheckable] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{ code: number; text: string }>();
  useEffect(() => {
    setCheckable(false);
    setChecked(undefined);
    if (!artifact.path) return;
    let live = true;
    fetch(`/api/artifacts/${artifact.id}/check`).then((r) => (r.ok ? r.json() : { has: false })).then(
      (j) => live && setCheckable(!!j.has),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [artifact.id, artifact.path]);
  useEffect(() => {
    if (checkable && !artifact.readOnly && !draft) void edit(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkable]);
  const check = async () => {
    if (checking) return;
    setChecking(true);
    if (draft && dirty) {
      const r = await fetch(`/api/artifacts/${artifact.id}`, {
        method: "POST",
        body: JSON.stringify({ source: draft.text, base: draft.base, message: "edited by the user" }),
        headers: { "content-type": "application/json" },
      }).catch(() => undefined);
      if (!r?.ok) {
        setChecking(false);
        return void toast.error(r?.status === 409 ? "A newer version arrived while you were editing" : "Couldn't save", { description: r ? await r.text() : "Can't reach log." });
      }
      const j = await r.json().catch(() => ({}));
      setDraft({ text: draft.text, base: Number(j.version) || draft.base + 1, from: draft.text });
    }
    const r = await fetch(`/api/artifacts/${artifact.id}/check`, { method: "POST" }).catch(() => undefined);
    setChecked(r?.ok ? await r.json() : { code: -1, text: r ? `Check failed: ${r.status}` : "Can't reach log." });
    setChecking(false);
  };
  const goto = async (line: number) => {
    if (!draft) await edit(true);
    setTimeout(() => {
      const ta = editor.current;
      if (!ta) return;
      const lines = ta.value.split("\n");
      const start = lines.slice(0, line - 1).reduce((s, l) => s + l.length + 1, 0);
      ta.focus();
      ta.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
      const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
      ta.closest(".overflow-auto")?.scrollTo({ top: Math.max(0, (line - 4) * lh) });
    }, 60);
  };
  return { checkable, checking, checked, check, goto };
}

// The checker's output under the source: a summary line, then the output with each `file:line:col:` a link to that line;
// a goal's line is amber, an error's red.
export function CheckOutput({ result, onLine }: { result: { code: number; text: string }; onLine: (line: number) => void }) {
  const lines = result.text.split("\n");
  const goals = lines.filter((l) => /^\S+:\d+:\d+: goal\b/.test(l)).length;
  const errors = lines.filter((l) => /^\S+:\d+:\d+: (?!goal\b)/.test(l)).length;
  const ok = result.code === 0 && !goals && !errors;
  return (
    <div className="max-h-[45%] min-h-24 shrink-0 overflow-auto border-t bg-muted/30 font-mono text-xs leading-relaxed" data-check-output>
      <div className={cn("sticky top-0 border-b bg-background/95 px-4 py-1.5 font-sans text-sm font-medium", ok ? "text-emerald-600 dark:text-emerald-400" : errors || result.code !== 0 ? "text-destructive" : "text-amber-600 dark:text-amber-400")}>
        {ok ? "✓ Checks" : [errors && `${errors} error${errors > 1 ? "s" : ""}`, goals && `${goals} open goal${goals > 1 ? "s" : ""}`].filter(Boolean).join(" · ") || `Failed (exit ${result.code})`}
      </div>
      <div className="px-4 py-2 whitespace-pre-wrap">
        {lines.map((l, i) => {
          const m = l.match(/^(\S+):(\d+):(\d+): (.*)$/);
          if (!m) return <div key={i} className="text-foreground/90">{l || "\u00a0"}</div>;
          const goal = m[4].startsWith("goal");
          return (
            <button key={i} type="button" onClick={() => onLine(Number(m[2]))} className={cn("mt-2 block w-full text-left font-semibold hover:underline first:mt-0", goal ? "text-amber-700 dark:text-amber-400" : "text-destructive")}>
              line {m[2]}: {m[4]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

