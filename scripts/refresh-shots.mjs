#!/usr/bin/env node
// Reproducible synthetic screenshot generator & refresh check for docs/shots/*.png.
// Usage:
//   node scripts/refresh-shots.mjs          regenerate all 10 synthetic screenshots + docs/shots/manifest.json
//   node scripts/refresh-shots.mjs --check  verify shots, dimensions, manifest hashes, hero sync & generic public hygiene
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "web", "dist");
const SHOTS = path.join(ROOT, "docs", "shots");
const MANIFEST = path.join(SHOTS, "manifest.json");
const HERO_SVG = path.join(ROOT, "web", "src", "components", "teach", "thread-map.svg");

const EXPECTED = {
  "chat.png": [1280, 800],
  "phone.png": [780, 1688],
  "artifacts.png": [1280, 800],
  "artifact.png": [1280, 800],
  "context.png": [1280, 800],
  "context-map.png": [1280, 820],
  "todos.png": [1280, 800],
  "sheet.png": [1280, 800],
  "teach.png": [1400, 940],
  "wiring.png": [1280, 860],
};

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const pngDims = (buf) => {
  if (buf.length < 24 || buf.toString("ascii", 1, 4) !== "PNG") return null;
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
};

function checkPublicHygiene() {
  const forbidden = [/\baplang\b/, /\brune-www\b/, /\brune-motion-export\b/, /\blambda-desk-api\b/, /\bcomma-marimo\b/, /\bMukund\b/, /\bmondaymeet\b/, /\bGraceland\b/];
  const targets = [
    path.join(ROOT, "README.md"),
    path.join(ROOT, "docs", "Log.md"),
    path.join(ROOT, "web", "src", "components", "services", "Day.tsx"),
    path.join(ROOT, "web", "src", "components", "teach", "graphs.ts"),
    path.join(ROOT, "web", "src", "components", "teach", "parts-more.ts"),
    path.join(ROOT, "web", "src", "components", "teach", "lessons.tsx"),
    path.join(ROOT, "web", "src", "components", "teach", "thread-map.svg"),
    path.join(ROOT, "web", "vite.demo.config.ts"),
  ];
  const hits = [];
  for (const fp of targets) {
    if (!fs.existsSync(fp)) continue;
    const text = fs.readFileSync(fp, "utf8");
    for (const re of forbidden) {
      if (re.test(text)) hits.push(path.relative(ROOT, fp) + " matched " + re);
    }
  }
  return hits;
}

function runCheck() {
  const errs = [];
  if (!fs.existsSync(HERO_SVG)) errs.push("Missing hero SVG: web/src/components/teach/thread-map.svg");
  else {
    const hero = fs.readFileSync(HERO_SVG, "utf8");
    const required = ["<svg", "Main", "rooms", "artifacts", "conversations", "messages", "workers"];
    if (required.some((token) => !hero.includes(token)) || hero.includes("Observations.md")) {
      errs.push("Hero SVG does not appear to be the abstract thread-map diagram");
    }
  }
  if (!fs.existsSync(MANIFEST)) {
    errs.push("Missing docs/shots/manifest.json (run: node scripts/refresh-shots.mjs)");
  } else {
    const m = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    const heroHash = sha256(fs.readFileSync(HERO_SVG));
    if (m.heroSha256 !== heroHash) {
      errs.push("docs/shots/teach.png is stale: thread-map.svg hash changed since manifest was generated");
    }
    for (const [file, [ew, eh]] of Object.entries(EXPECTED)) {
      const fp = path.join(SHOTS, file);
      if (!fs.existsSync(fp)) {
        errs.push("Missing shot: docs/shots/" + file);
        continue;
      }
      const buf = fs.readFileSync(fp);
      const dims = pngDims(buf);
      if (!dims || dims[0] !== ew || dims[1] !== eh) {
        errs.push(`Shot ${file} dimensions ${dims ? dims.join("x") : "invalid"} != expected ${ew}x${eh}`);
      }
      if (!m.shots?.[file] || m.shots[file].sha256 !== sha256(buf)) {
        errs.push(`Shot ${file} hash does not match docs/shots/manifest.json`);
      }
    }
  }
  const hygiene = checkPublicHygiene();
  for (const h of hygiene) errs.push("Public hygiene: " + h);
  if (errs.length) {
    console.error("refresh-shots --check FAILED:\n- " + errs.join("\n- "));
    process.exit(1);
  }
  console.log(`refresh-shots --check passed: ${Object.keys(EXPECTED).length} synthetic shots verified, hero synced, public hygiene clean.`);
}

if (process.argv.includes("--check")) {
  runCheck();
  process.exit(0);
}

// ---- Synthetic public fixture (zero personal content) ----
const NOW = Date.UTC(2026, 11, 24, 18, 0, 0);
const rooms = [
  { id: 1, title: "Main", home: null, updatedAt: NOW },
  { id: 101, title: "Research", home: 1, updatedAt: NOW - 300_000 },
  { id: 102, title: "Fieldwork", home: 101, updatedAt: NOW - 180_000 },
  { id: 103, title: "Product", home: 1, updatedAt: NOW - 600_000 },
];
const artifacts = [
  { id: 201, title: "Observations.md", type: "markdown", version: 3, home: 102, updatedAt: NOW - 120_000, path: "~/Workspace/Research/Fieldwork/Observations.md" },
  { id: 202, title: "Sources.md", type: "markdown", version: 1, home: 101, updatedAt: NOW - 900_000, path: "~/Workspace/Research/Sources.md" },
  { id: 203, title: "Launch.md", type: "markdown", version: 2, home: 103, updatedAt: NOW - 500_000, path: "~/Workspace/Product/Launch.md" },
  { id: 204, title: "Latency chart", type: "svg", version: 2, home: 102, updatedAt: NOW - 400_000 },
];
const meta201 = {
  id: 201,
  title: "Observations.md",
  type: "markdown",
  version: 3,
  path: "~/Workspace/Research/Fieldwork/Observations.md",
  versions: [
    { n: 1, at: NOW - 7200_000, message: "Initial field notes" },
    { n: 2, at: NOW - 3600_000, message: "Add cold-open measurements" },
    { n: 3, at: NOW - 120_000, message: "Cross-check launch milestones" },
  ],
};
const source201 = [
  "# Field Observations",
  "",
  "Persistent notes collected across laptop and phone sessions.",
  "",
  "## Summary",
  "",
  "- Every folder and file in the tree keeps its own conversation history.",
  "- Short-lived workers run benchmarks in parallel and return verified figures to this thread.",
  "- Cross-branch updates keep `Product / Launch.md` aligned without duplicating context.",
  "",
  "## Measurements",
  "",
  "| Surface | Cold open | Repeat open |",
  "| --- | ---: | ---: |",
  "| Main chat (24 turns) | 410 ms | 180 ms |",
  "| Artifact panel | 145 ms | 42 ms |",
  "| Mobile navigation | 0 px drift | 0 px drift |",
].join("\n");

const codemodeScript = [
  "// Join open issues with recent commits in DuckDB, score 12 items in parallel, update triage note",
  "const rows = await tools.sql({ query: 'SELECT i.id, i.title, count(c.sha) AS touches FROM issues i JOIN commits c ON c.issue = i.id GROUP BY 1,2 ORDER BY touches DESC LIMIT 12' });",
  "const scored = await Promise.all(rows.rows.map((r) => models.classify('decision-fast', { state: r, questions: { risk: { type: 'choice', instructions: 'Release risk', criteria: { low: 'safe', medium: 'review', high: 'block' } }, needs_human: { type: 'bool', instructions: 'Needs review', criteria: { true: 'yes', false: 'no' } } } })));",
  "const flagged = rows.rows.filter((_, i) => scored[i].answers.needs_human.value);",
  "await tools.artifact({ action: 'update', id: 201, edits: [{ oldText: 'pending', newText: String(flagged.length) + ' flagged' }] });",
  "return { checked: rows.rows.length, flagged: flagged.length };",
].join("\n");

const codemodeToolDetail = {
  id: "cm_1",
  name: "codemode",
  arguments: { code: codemodeScript },
  result: {
    isError: false,
    durationMs: 1260,
    content: [{ type: "text", text: JSON.stringify({ checked: 12, flagged: 3 }) }],
  },
  summary: {
    outBytes: 4_200_000,
    inBytes: 128,
    outTokens: 1_050_000,
    inTokens: 32,
    wallMs: 1260,
    t0: NOW - 1260,
    t1: NOW,
    reads: 1,
    writes: 1,
    models: 12,
    errors: 0,
    modelCostUsd: 0.002,
    machineCostUsd: 0,
  },
  calls: [
    {
      id: 1,
      name: "sql",
      args: '{"query":"SELECT ..."}',
      status: "ok",
      durationMs: 185,
      start: NOW - 1260,
      end: NOW - 1075,
      outputBytes: 14_300,
      effect: "read",
      sourceLine: 2,
      sqlPlan: {
        engine: "duckdb",
        source: "profile",
        query: "SELECT i.id, i.title, count(c.sha) AS touches FROM issues i JOIN commits c ON c.issue = i.id GROUP BY 1,2 ORDER BY touches DESC LIMIT 12",
        totalMs: 185,
        bytesScanned: 4_200_000,
        root: {
          id: "n0",
          op: "limit",
          sym: "τ",
          label: "TOP_N",
          rows: 12,
          ms: 0.6,
          children: [{
            id: "n1",
            op: "project",
            sym: "π",
            label: "PROJECTION",
            rows: 318,
            ms: 0.8,
            children: [{
              id: "n2",
              op: "join",
              sym: "⋈",
              label: "HASH_JOIN",
              rows: 318,
              ms: 3.4,
              children: [
                { id: "n3", op: "filter", sym: "σ", label: "FILTER", rows: 318, ms: 1.9, children: [{ id: "n5", op: "scan", sym: "R", label: "issues.parquet", rows: 14_000, ms: 4.1, children: [] }] },
                { id: "n4", op: "agg", sym: "γ", label: "HASH_GROUP_BY", rows: 1_800, ms: 1.8, children: [{ id: "n6", op: "scan", sym: "R", label: "commits.parquet", rows: 4_200, ms: 2.0, children: [] }] },
              ],
            }],
          }],
        },
      },
    },
    ...Array.from({ length: 12 }, (_, idx) => {
      const riskChoice = idx < 5 ? "low" : idx < 9 ? "medium" : "high";
      const probs = riskChoice === "low" ? { low: 0.84, medium: 0.12, high: 0.04 } : riskChoice === "medium" ? { low: 0.18, medium: 0.62, high: 0.2 } : { low: 0.05, medium: 0.17, high: 0.78 };
      const pHuman = idx >= 9 ? 0.86 : idx >= 7 ? 0.48 : 0.09;
      return {
        id: 2 + idx,
        name: "models.classify",
        args: JSON.stringify({ model: "decision-fast", state: { issue: idx + 1 } }),
        status: "ok",
        durationMs: 320 + (idx % 4) * 35,
        start: NOW - 1070 + (idx % 3) * 15,
        end: NOW - 720 + (idx % 4) * 45,
        outputBytes: 280,
        effect: "model",
        sourceLine: 3,
        sys1: {
          model: "decision-fast",
          hasImages: false,
          imageCount: 0,
          stateBytes: 420,
          inputTokens: 280,
          costUsd: 0.00016,
          questions: {
            risk: { type: "choice", instructions: "Release risk", labels: ["low", "medium", "high"] },
            needs_human: { type: "bool", instructions: "Needs review" },
          },
          answers: {
            risk: { type: "choice", choice: riskChoice, confidence: probs[riskChoice], probabilities: probs },
            needs_human: { type: "bool", probability: pHuman, confidence: Math.max(pHuman, 1 - pHuman) },
          },
        },
      };
    }),
    {
      id: 14,
      name: "artifact",
      args: '{"action":"update","id":201}',
      status: "ok",
      durationMs: 125,
      start: NOW - 260,
      end: NOW - 135,
      outputBytes: 64,
      effect: "write",
      sourceLine: 5,
    },
  ],
};

const mainMessages = [
  {
    id: 1001,
    role: "user",
    text: "Start a parallel benchmark worker for Research / Fieldwork and update Observations.md when it finishes.",
    at: NOW - 900_000,
    from: "Laptop",
  },
  {
    id: 1002,
    role: "assistant",
    text: "Started a background worker (`bench-latency`) and linked its output back to **Observations.md**. I also sent a short cross-branch note to **Product / Launch.md** so the release checklist reflects the new timings.",
    tools: [
      { id: "t1", name: "bash", summary: "rexcel run 'bun test bench/latency.ts' --key latency-v3 --heavy" },
      { id: "t2", name: "artifact", summary: "update · Observations.md", artifact: { id: 201, title: "Observations.md", type: "markdown", version: 3, action: "update" } },
    ],
    at: NOW - 880_000,
    cost: 0.014,
  },
  {
    id: 1003,
    role: "event",
    text: "[job · bench-latency · DONE · 0 px scroll drift across 25 streaming ticks]",
    at: NOW - 420_000,
  },
  {
    id: 1004,
    role: "user",
    text: "What's waiting on me before we tag the release?",
    at: NOW - 180_000,
    from: "Phone",
  },
  {
    id: 1005,
    role: "assistant",
    text: "Two things:\n\n- **One decision in Todos:** whether to include the mobile latency appendix in `Product / Launch.md` (two tables from `Observations.md`).\n- **Workers:** `bench-latency` finished cleanly and returned its summary to `Observations.md`; one doc-check worker is wrapping up.\n\nEverything else is verified and waiting in the thread.",
    at: NOW - 165_000,
    cost: 0.009,
  },
];

const wiringMessages = [
  {
    id: 2001,
    role: "user",
    text: "Check which open issues touched recent commits and flag the ones that need review.",
    at: NOW - 60_000,
    from: "Laptop",
  },
  {
    id: 2002,
    role: "assistant",
    text: "Checked 12 active issues against recent commits in DuckDB and scored them in parallel: 3 need human review, updated in **Observations.md**.",
    tools: [
      { id: "cm_1", name: "codemode", summary: "Join open issues with recent commits in DuckDB, score 12 items in parallel, update triage note" },
    ],
    at: NOW - 55_000,
    cost: 0.004,
  },
];

const thread201Messages = [
  { id: 3001, role: "user", text: "Add the cold-open and repeat-open latency table from the latest worker run.", at: NOW - 3600_000, from: "Laptop" },
  { id: 3002, role: "assistant", text: "Added the measurements section in v2 and verified zero horizontal overflow at 390px.", tools: [{ id: "at1", name: "artifact", summary: "update · v2" }], at: NOW - 3580_000, cost: 0.006 },
  { id: 3003, role: "user", text: "Cross-check the launch checklist in Product / Launch.md too.", at: NOW - 180_000, from: "Phone" },
  { id: 3004, role: "assistant", text: "Updated v3 with the cross-branch summary and sent a note to **Launch.md** so both files agree.", tools: [{ id: "at2", name: "artifact", summary: "update · v3" }], at: NOW - 120_000, cost: 0.005 },
];

const todos = [
  {
    id: "latency-appendix",
    text: "Include mobile latency appendix in Launch.md",
    status: "active",
    who: "max",
    gate: "Include the mobile latency appendix in Launch.md?",
    choices: ["Include appendix", "Keep Launch.md brief"],
    detail: "Adds two measured tables from Research / Fieldwork / Observations.md.",
    owner: 201,
    at: NOW - 1800_000,
  },
  { id: "sync-docs", text: "Verify public docs build and screenshot manifest", status: "active", who: "log", next: "Run check-public.sh and refresh-shots --check", owner: 103, at: NOW - 3600_000 },
  { id: "stream-perf", text: "Isolate cross-thread streaming updates in the UI", status: "active", who: "log", next: "Verify zero cross-thread rerenders during SSE live ticks", owner: 101, at: NOW - 5400_000 },
  { id: "hero-diagram", text: "Replace README hero with filesystem conversation map", status: "done", who: "log", outcome: "Integrated thread-map.svg", owner: 103, at: NOW - 7200_000 },
];

const contextPayload = {
  now: 64200,
  estimated: 64200,
  compactAt: 400000,
  limit: 400000,
  model: { provider: "anthropic", modelId: "claude-opus-5-6" },
  parts: [
    {
      key: "prompt:pinned",
      group: "rules",
      label: "pinned",
      tokens: 3200,
      n: 2,
      items: [
        { label: "workspace-conventions", tokens: 1450, source: { kind: "memory", topic: "workspace-conventions" } },
        { label: "benchmark-protocol", tokens: 1750, source: { kind: "memory", topic: "benchmark-protocol" } },
      ],
    },
    { key: "prompt:standing", group: "rules", label: "standing", tokens: 2400, n: 4 },
    { key: "prompt:harness", group: "rules", label: "harness", tokens: 1800, n: 1 },
    { key: "prompt:keys", group: "rules", label: "keys", tokens: 1100, n: 3 },
    { key: "tools:defs", group: "tools", label: "Tool definitions", tokens: 6800, n: 7 },
    { key: "conv:replies", group: "conversation", label: "Assistant replies", tokens: 12400, n: 18 },
    { key: "conv:thinking", group: "conversation", label: "Reasoning trace", tokens: 9300, n: 14 },
    { key: "conv:user", group: "conversation", label: "User messages", tokens: 7200, n: 16 },
    { key: "res:codemode", group: "results", label: "codemode", tokens: 11200, n: 9 },
    { key: "res:read", group: "results", label: "read", tokens: 5600, n: 12 },
    { key: "res:bash", group: "results", label: "bash", tokens: 3200, n: 6 },
  ],
  calls: Array.from({ length: 64 }, (_, i) => ({
    at: NOW - (64 - i) * 600_000,
    tokens: 24_000 + ((i * 23_000) % 350_000),
  })),
};

const memoryPayload = {
  inMind: [
    { id: "prompt", label: "The prompt", how: "always", tokens: 5300, desc: "harness, standing asks, keys" },
    { id: "memory:workspace-conventions", label: "workspace-conventions", path: "memory:workspace-conventions", pinned: true, how: "always", tokens: 1450, mtime: NOW - 3600_000, desc: "Folder conventions and review rules" },
    { id: "memory:benchmark-protocol", label: "benchmark-protocol", path: "memory:benchmark-protocol", pinned: true, how: "always", tokens: 1750, mtime: NOW - 7200_000, desc: "Isolated timing and synthetic fixtures" },
  ],
  onDisk: [
    { id: "memory:projects/field-methods", label: "projects/field-methods", path: "memory:projects/field-methods", group: "projects", how: "on demand", tokens: 980, mtime: NOW - 10800_000, desc: "Measurement checklist for mobile and desktop" },
    { id: "memory:projects/launch-checklist", label: "projects/launch-checklist", path: "memory:projects/launch-checklist", group: "projects", how: "on demand", tokens: 840, mtime: NOW - 14400_000, desc: "Public release verification steps" },
    { id: "memory:me/preferences", label: "me/preferences", path: "memory:me/preferences", group: "me", how: "on demand", tokens: 620, mtime: NOW - 28800_000, desc: "Typography, density, and mobile navigation" },
    { id: "memory:decisions/architecture", label: "decisions/architecture", path: "memory:decisions/architecture", group: "decisions", how: "on demand", tokens: 740, mtime: NOW - 43200_000, desc: "Single SQLite record and isolated workers" },
  ],
  commits: [],
  pinBudget: { used: 3200, cap: 16000, skipped: [] },
};

const sheetPayload = {
  revision: 4,
  at: NOW,
  windows: [
    {
      id: "w0",
      label: "workspace",
      active: true,
      cels: [
        { block: "0.0", rect: [0, 0, 50, 50], layer: "main" },
        { block: "0.1", rect: [50, 0, 50, 50], layer: "main" },
        { block: "1.0", rect: [0, 50, 50, 50], layer: "main" },
        { block: "1.1", rect: [50, 50, 50, 50], layer: "main" },
      ],
    },
  ],
  blocks: {
    "0.0": {
      label: "0.0",
      state: "working",
      since: NOW - 45_000,
      program: "bun",
      cwd: "~/Workspace/Research",
      worker: "bench-latency",
      title: "Latency benchmark (mobile + desktop)",
      line: "Running 25 SSE streaming ticks across 390px and 1280px viewports…",
      job: { id: "run-01", name: "bench-latency", title: "Run mobile & scroll latency check", todo: "stream-perf", start: NOW - 45_000, cost: 0.14, contained: true },
    },
    "0.1": {
      label: "0.1",
      state: "idle",
      since: NOW - 180_000,
      program: "duckdb",
      cwd: "~/Workspace/Research",
      worker: "duckdb-agg",
      title: "Aggregate cold-open timings",
      done: "0 px drift across 25 ticks; 11 -> 7 artifact fetches",
      job: { id: "run-02", name: "duckdb-agg", title: "Aggregate cold-open timings", todo: "stream-perf", start: NOW - 240_000, end: NOW - 180_000, outcome: "done", cost: 0.08, result: "0 px drift; 11 -> 7 fetches" },
    },
    "1.0": {
      label: "1.0",
      state: "needs",
      since: NOW - 120_000,
      program: "claude",
      cwd: "~/Workspace/Product",
      worker: "docs-check",
      title: "Verify public docs preview",
      choices: { question: "Overwrite dist/docs preview from yesterday?", options: [{ n: 1, label: "Yes" }, { n: 2, label: "Keep previous" }] },
      job: { id: "run-03", name: "docs-check", title: "Verify public docs bundle", todo: "sync-docs", start: NOW - 120_000, cost: 0.19, contained: true },
    },
    "1.1": {
      label: "1.1",
      state: "idle",
      since: NOW - 600_000,
      program: "zsh",
      cwd: "~/Workspace",
      title: "Shell · ~/Workspace",
    },
  },
  structuredRuns: [
    { id: "run-01", name: "bench-latency", kind: "shell", shell: true, heavy: true, status: "running", started: NOW - 45_000, thread: 201, todo: "stream-perf", place: "0.0", result: "Measuring scroll drift during SSE live ticks", cost: 0.14 },
    { id: "run-02", name: "duckdb-agg", kind: "shell", shell: true, status: "done", started: NOW - 240_000, ended: NOW - 180_000, thread: 201, todo: "stream-perf", place: "0.1", result: "0 px drift across 25 ticks; 11 -> 7 fetches", cost: 0.08 },
    { id: "run-03", name: "docs-check", kind: "agent", status: "blocked", started: NOW - 120_000, thread: 103, todo: "sync-docs", place: "1.0", result: "Waiting on confirmation to refresh preview", cost: 0.19 },
  ],
};

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };

let activeMessages = mainMessages;
const sseList = new Set();

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/api/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    sseList.add(res);
    res.write("data: " + JSON.stringify({ type: "artifact:list", artifacts, rooms, open: null }) + "\n\n");
    res.write("data: " + JSON.stringify({ type: "reset", messages: activeMessages, more: false, busy: false, text: "", todos, queue: [] }) + "\n\n");
    req.on("close", () => sseList.delete(res));
    return;
  }
  if (url.pathname === "/api/artifacts/open" && req.method === "POST") {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const { id } = JSON.parse(b || "{}");
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      if (id === 201) {
        setTimeout(() => {
          for (const s of sseList) {
            s.write("data: " + JSON.stringify({ type: "artifact:meta", id: 201, artifact: meta201 }) + "\n\n");
            s.write("data: " + JSON.stringify({ type: "artifact:reset", id: 201, messages: thread201Messages, more: false, busy: false, text: "", queue: [] }) + "\n\n");
          }
        }, 20);
      }
    });
    return;
  }
  if (url.pathname === "/api/artifacts/201") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...meta201, n: 3, source: source201 }));
    return;
  }
  if (url.pathname === "/api/tool" || url.pathname.startsWith("/api/tool/")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(codemodeToolDetail));
    return;
  }
  if (url.pathname === "/api/context" || url.pathname.endsWith("/context")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(contextPayload));
    return;
  }
  if (url.pathname === "/api/memory") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(memoryPayload));
    return;
  }
  if (url.pathname === "/api/sheet") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(sheetPayload));
    return;
  }
  if (url.pathname === "/api/runs") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ runs: sheetPayload.structuredRuns }));
    return;
  }
  if (url.pathname === "/api/clothes") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"garments":[]}');
    return;
  }
  if (url.pathname === "/api/cost/items") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ artifacts: { "1": { week: 1.85, lifetime: 4.2 }, "201": { week: 0.72, lifetime: 1.4 }, "203": { week: 0.48, lifetime: 0.9 } }, rooms: { "101": { week: 0.94, lifetime: 2.1 }, "102": { week: 0.72, lifetime: 1.4 }, "103": { week: 0.55, lifetime: 1.1 } }, jobs: {}, todos: {} }));
    return;
  }
  if (url.pathname === "/api/view") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  if (url.pathname.startsWith("/api/share/")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  let fp = path.join(DIST, url.pathname === "/" ? "index.html" : url.pathname);
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) fp = path.join(DIST, "index.html");
  const ext = path.extname(fp);
  res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(fp).pipe(res);
});

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_PATH,
    path.join(process.env.HOME || "", "Workers/tests/pw/node_modules/playwright-core/index.mjs"),
    "playwright-core",
    "playwright",
  ].filter(Boolean);
  for (const c of candidates) {
    try { return await import(c); } catch {}
  }
  throw new Error("playwright-core not found; set PLAYWRIGHT_PATH");
}

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const cache = path.join(process.env.HOME || "", "Library/Caches/ms-playwright");
  if (fs.existsSync(cache)) {
    for (const d of fs.readdirSync(cache).sort().reverse()) {
      const p = path.join(cache, d, "chrome-headless-shell-mac-arm64", "chrome-headless-shell");
      if (fs.existsSync(p)) return p;
    }
  }
  return undefined;
}

if (!fs.existsSync(path.join(DIST, "index.html"))) {
  console.error("web/dist is missing; run (cd web && bun run build) first.");
  process.exit(1);
}

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const baseUrl = "http://127.0.0.1:" + server.address().port;
const { chromium } = await loadPlaywright();
const execPath = findChrome();
const browser = await chromium.launch({ headless: true, ...(execPath ? { executablePath: execPath } : {}) });
fs.mkdirSync(SHOTS, { recursive: true });

async function shot(file, { width, height, scale = 1, mobile = false, hash = "", messages = mainMessages, after }) {
  activeMessages = messages;
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    colorScheme: "dark",
    isMobile: mobile,
    hasTouch: mobile,
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(baseUrl + "/" + hash, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(550);
  if (after) await after(page);
  await page.waitForTimeout(250);
  const outPath = path.join(SHOTS, file);
  await page.screenshot({ path: outPath });
  await ctx.close();
  if (errs.length) throw new Error(`Page errors capturing ${file}: ${errs.join("; ")}`);
  const buf = fs.readFileSync(outPath);
  const dims = pngDims(buf);
  return { file, bytes: buf.length, width: dims[0], height: dims[1], sha256: sha256(buf) };
}

try {
  const results = {};
  const jobs = [
    ["chat.png", { width: 1280, height: 800 }],
    ["phone.png", { width: 390, height: 844, scale: 2, mobile: true }],
    ["artifacts.png", {
      width: 1280, height: 800, hash: "#artifacts",
      after: async (p) => {
        await p.locator('[data-col-item="101"]').dispatchEvent("click");
        await p.waitForTimeout(100);
        await p.locator('[data-col-item="102"]').dispatchEvent("click");
        await p.waitForTimeout(100);
        await p.locator('[data-col-item="201"]').dispatchEvent("click");
        await p.waitForTimeout(250);
      },
    }],
    ["artifact.png", { width: 1280, height: 800, hash: "#artifact/201" }],
    ["context.png", { width: 1280, height: 800, hash: "#memory" }],
    ["context-map.png", {
      width: 1280, height: 820, hash: "#memory",
      after: async (p) => {
        await p.locator('[data-memory-tabs] button', { hasText: /Token Map/i }).click();
        await p.waitForTimeout(300);
      },
    }],
    ["todos.png", { width: 1280, height: 800, hash: "#todos" }],
    ["sheet.png", { width: 1280, height: 800, hash: "#sheet" }],
    ["teach.png", { width: 1400, height: 940, hash: "#teach/log" }],
    ["wiring.png", {
      width: 1280, height: 860, messages: wiringMessages,
      after: async (p) => {
        await p.locator("button", { hasText: /codemode/i }).first().waitFor({ timeout: 2500 }).catch(() => {});
        if (!(await p.locator("[data-codemode-box]").count())) {
          await p.locator("button", { hasText: /codemode/i }).first().click().catch(() => {});
        }
        await p.waitForTimeout(450);
      },
    }],
  ];
  for (const [file, opts] of jobs) {
    const info = await shot(file, opts);
    results[file] = { width: info.width, height: info.height, bytes: info.bytes, sha256: info.sha256 };
    console.log(`captured ${file.padEnd(16)} ${info.width}x${info.height} (${Math.round(info.bytes / 1024)} KB)`);
  }
  const manifest = {
    version: 1,
    heroSha256: sha256(fs.readFileSync(HERO_SVG)),
    shots: results,
  };
  fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  runCheck();
} finally {
  await browser.close();
  server.close();
}
