// Thread-made changes: each commit without a Job: trailer, priced by its thread's turns since the previous commit or the user's ask. bun usage/changes.ts FROM TO
import { Database } from "bun:sqlite";
const db = new Database(process.env.HOME + "/.log/log.sqlite", { readonly: true });
const from = process.argv[2] ?? "2026-12-01", to = process.argv[3] ?? "2026-12-15";
const git = Bun.spawnSync(["git", "-C", process.env.HOME + "/Code/log", "log", `--since=${from}`, `--until=${to}`, "--format=%h%x09%ct%x09%(trailers:only,unfold,separator=;)"]).stdout.toString().trim().split("\n");
const commits = git.map(l => { const [h, t, tr] = l.split("\t"); return { h, t: +t * 1000, job: /Job:/.test(tr || "") }; }).filter(c => !c.job);
const rows: any[] = db.query(`select id, conversation_id c, json_extract(record,'$.kind') k, record r from entries where id >= 150000 and json_extract(record,'$.kind') in ('pi.tool-result','pi.assistant','log.user')`).all();
const byConv = new Map<number, any[]>();
for (const r of rows) { (byConv.get(r.c) ?? byConv.set(r.c, []).get(r.c)!).push(r); }
const out: any[] = [];
const lastCommitIdx = new Map<number, number>();
const found = commits.map(c => {
  const hit = rows.find(r => { if (r.k !== "pi.tool-result" || !r.r.includes(c.h)) return false; const ts = JSON.parse(r.r).model?.[0]?.timestamp ?? 0; return ts >= c.t - 5000 && ts <= c.t + 600000; });
  return { ...c, hit };
}).sort((a, b) => (a.hit?.id ?? 0) - (b.hit?.id ?? 0));
for (const c of found) {
  if (!c.hit) { out.push({ h: c.h, conv: null }); continue; }
  const list = byConv.get(c.hit.c)!;
  const i = list.findIndex(r => r.id === c.hit.id);
  let ask = -1; for (let j = i; j >= 0; j--) if (list[j].k === "log.user") { ask = j; break; }
  const prev = lastCommitIdx.get(c.hit.c) ?? -1;
  const start = Math.max(ask, prev);
  let cost = 0; for (let j = start + 1; j <= i; j++) if (list[j].k === "pi.assistant") cost += JSON.parse(list[j].r).model?.[0]?.usage?.cost?.total ?? 0;
  const askAt = ask >= 0 ? JSON.parse(list[ask].r).data?.at : null;
  lastCommitIdx.set(c.hit.c, i);
  out.push({ h: c.h, conv: c.hit.c, maxAsk: ask >= 0 && ask > prev, min: askAt ? (c.t - askAt) / 60000 : null, cost });
}
const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))]; };
const sum = (g: any[], name: string) => { const m = g.filter(x => x.min != null).map(x => x.min), k = g.map(x => x.cost); console.log(name, "n", g.length, "median min", q(m, .5)?.toFixed(1), "p90", q(m, .9)?.toFixed(0), "mean $", (k.reduce((a, b) => a + b, 0) / g.length).toFixed(2), "median $", q(k, .5)?.toFixed(2)); };
console.log("no-Job commits", commits.length, "matched", out.filter(o => o.conv).length);
const m = out.filter(o => o.conv);
sum(m, "all"); sum(m.filter(o => o.maxAsk), "first after the user ask"); sum(m.filter(o => !o.maxAsk), "follow-on/autonomous");
const tot = m.reduce((a, b) => a + b.cost, 0); console.log("total $", tot.toFixed(0));
