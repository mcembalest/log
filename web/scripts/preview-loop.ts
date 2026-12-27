#!/usr/bin/env bun
// Fast local edit-loop preview, diff summary, 8-stage timeline recorder, and real Chrome CDP browser-paint timer.
// Strictly loopback-only (127.0.0.1), per-worktree isolated ports & state, zero external/public servers.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { deriveLoopbackPort, deriveWorktreeStateDir, LOOPBACK_HOST, type PreviewMode } from "../vite-worktree"

export const STAGES = [
  "request",
  "admit",
  "first_edit",
  "preview",
  "check",
  "pr",
  "merge",
  "publication",
] as const

export type StageName = (typeof STAGES)[number]

export type StageTimeline = {
  stages: Partial<Record<StageName, number>>
  deltasMs: Record<string, number>
  totalsMs: {
    requestToPreview?: number
    firstEditToPreview?: number
    requestToPr?: number
    requestToPublication?: number
  }
}

export type PaintResult = {
  route: string
  viewport: string
  width: number
  height: number
  firstPaintMs: number | null
  firstContentfulPaintMs: number | null
  domInteractiveMs: number | null
  appPaintMs: number
  overflowX: boolean
  svgCount: number
  consoleErrors: string[]
  pageErrors: string[]
  shotPath?: string
}

export type DiffSummary = {
  branch: string
  head: string
  changedFiles: string[]
  stat: string
}

export function createStageTimeline(initial: Partial<Record<StageName, number>> = {}): StageTimeline {
  return recomputeTimeline({ ...initial })
}

export function markStage(timeline: StageTimeline, stage: StageName, at: number = Date.now()): StageTimeline {
  return recomputeTimeline({ ...timeline.stages, [stage]: at })
}

export function recomputeTimeline(stages: Partial<Record<StageName, number>>): StageTimeline {
  const deltasMs: Record<string, number> = {}
  let prevName: StageName | null = null
  let prevAt: number | null = null
  for (const name of STAGES) {
    const at = stages[name]
    if (typeof at !== "number" || !Number.isFinite(at)) continue
    if (prevName !== null && prevAt !== null) {
      deltasMs[`${prevName}->${name}`] = Math.max(0, Math.round(at - prevAt))
    }
    prevName = name
    prevAt = at
  }
  const totalsMs: StageTimeline["totalsMs"] = {}
  if (typeof stages.request === "number" && typeof stages.preview === "number") {
    totalsMs.requestToPreview = Math.max(0, Math.round(stages.preview - stages.request))
  }
  if (typeof stages.first_edit === "number" && typeof stages.preview === "number") {
    totalsMs.firstEditToPreview = Math.max(0, Math.round(stages.preview - stages.first_edit))
  }
  if (typeof stages.request === "number" && typeof stages.pr === "number") {
    totalsMs.requestToPr = Math.max(0, Math.round(stages.pr - stages.request))
  }
  if (typeof stages.request === "number" && typeof stages.publication === "number") {
    totalsMs.requestToPublication = Math.max(0, Math.round(stages.publication - stages.request))
  }
  return { stages, deltasMs, totalsMs }
}

export function parseStageArg(raw: string, now: number = Date.now()): { stage: StageName; at: number } | null {
  const eq = raw.indexOf("=")
  if (eq <= 0) return null
  const name = raw.slice(0, eq).trim() as StageName
  if (!STAGES.includes(name)) return null
  const val = raw.slice(eq + 1).trim()
  const at = val === "now" ? now : Number(val)
  if (!Number.isFinite(at)) return null
  return { stage: name, at }
}

export function captureGitDiff(repoRoot: string): DiffSummary {
  const run = (...args: string[]) =>
    spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" }).stdout?.trimEnd() ?? ""
  const branch = run("rev-parse", "--abbrev-ref", "HEAD").trim() || "detached"
  const head = run("rev-parse", "--short", "HEAD").trim() || "unknown"
  const statusRaw = run("status", "--short", "--untracked-files=normal")
  const wtStat = run("diff", "--stat")
  const branchStat = run("diff", "--stat", "main...HEAD")
  const changedSet = new Set<string>()
  for (const line of statusRaw.split("\n").filter(Boolean)) {
    const file = line.slice(3).trim()
    if (file && !file.endsWith("node_modules") && !file.includes("/node_modules")) changedSet.add(file)
  }
  for (const line of run("diff", "--name-only", "main...HEAD").split("\n").filter(Boolean)) {
    changedSet.add(line.trim())
  }
  return {
    branch,
    head,
    changedFiles: [...changedSet].sort(),
    stat: wtStat || branchStat || "(clean working tree)",
  }
}

export function loadOrMergeTimeline(filePath: string, updates: Partial<Record<StageName, number>>): StageTimeline {
  let existing: Partial<Record<StageName, number>> = {}
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as { stages?: Partial<Record<StageName, number>> }
      if (parsed?.stages && typeof parsed.stages === "object") existing = parsed.stages
    } catch {
      existing = {}
    }
  }
  const merged = recomputeTimeline({ ...existing, ...updates })
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(merged, null, 2) + "\n")
  return merged
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter((p): p is string => Boolean(p))

function findChrome(): string {
  for (const c of CHROME_CANDIDATES) {
    if (existsSync(c)) return c
  }
  throw new Error("No local Chrome/Chromium binary found (set CHROME_PATH)")
}

type CdpClient = {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>
  consoleErrors: string[]
  pageErrors: string[]
  close: () => void
}

async function connectChrome(port: number, userDataDir: string): Promise<{ cdp: CdpClient; kill: () => void }> {
  const chrome = findChrome()
  mkdirSync(userDataDir, { recursive: true })
  const proc = Bun.spawn(
    [
      chrome,
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${port}`,
      `--remote-debugging-address=${LOOPBACK_HOST}`,
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  )

  let wsUrl = ""
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://${LOOPBACK_HOST}:${port}/json/list`)
      if (r.ok) {
        const list = (await r.json()) as { type: string; webSocketDebuggerUrl?: string }[]
        const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl
          break
        }
      }
    } catch {
      // wait for DevTools
    }
    await Bun.sleep(100)
  }
  if (!wsUrl) {
    proc.kill()
    throw new Error(`Chrome DevTools did not start on ${LOOPBACK_HOST}:${port}`)
  }

  const cdp = await new Promise<CdpClient>((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let nextId = 1
    const pending = new Map<number, { res: (v: Record<string, unknown>) => void; rej: (e: Error) => void }>()
    const consoleErrors: string[] = []
    const pageErrors: string[] = []

    ws.onopen = () =>
      resolve({
        send(method, params = {}) {
          const id = nextId++
          ws.send(JSON.stringify({ id, method, params }))
          return new Promise((res, rej) => pending.set(id, { res, rej }))
        },
        consoleErrors,
        pageErrors,
        close() {
          ws.close()
        },
      })
    ws.onerror = () => reject(new Error("CDP WebSocket error"))
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number
        result?: Record<string, unknown>
        error?: { message: string }
        method?: string
        params?: Record<string, unknown>
      }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id)!
        pending.delete(msg.id)
        if (msg.error) p.rej(new Error(msg.error.message))
        else p.res(msg.result ?? {})
      } else if (msg.method === "Runtime.exceptionThrown") {
        const details = msg.params?.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined
        pageErrors.push(details?.exception?.description ?? details?.text ?? "uncaught exception")
      } else if (msg.method === "Log.entryAdded") {
        const entry = msg.params?.entry as { level?: string; text?: string } | undefined
        if (entry?.level === "error") consoleErrors.push(entry.text ?? "console error")
      }
    }
  })

  await cdp.send("Page.enable")
  await cdp.send("Runtime.enable")
  await cdp.send("Log.enable")
  return {
    cdp,
    kill() {
      cdp.close()
      proc.kill()
    },
  }
}

async function evalJs<T>(cdp: CdpClient, expression: string): Promise<T> {
  const r = (await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })) as { result?: { value: T }; exceptionDetails?: unknown }
  if (r.exceptionDetails) throw new Error(`CDP eval failed: ${JSON.stringify(r.exceptionDetails)}`)
  return r.result!.value
}

async function measureRoute(
  cdp: CdpClient,
  baseUrl: string,
  route: string,
  vp: { name: string; width: number; height: number },
  shotDir: string | null,
): Promise<PaintResult> {
  cdp.consoleErrors.length = 0
  cdp.pageErrors.length = 0
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 2,
    mobile: vp.width < 500,
  })
  await cdp.send("Page.navigate", { url: "about:blank" })
  await Bun.sleep(60)

  const targetUrl = route.startsWith("/") ? `${baseUrl}${route}` : `${baseUrl}/${route}`
  const tNavStart = performance.now()
  await cdp.send("Page.navigate", { url: targetUrl })

  const metrics = await evalJs<{
    firstPaintMs: number | null
    firstContentfulPaintMs: number | null
    domInteractiveMs: number | null
    overflowX: boolean
    svgCount: number
  }>(
    cdp,
    `(async () => {
      const deadline = performance.now() + 8000;
      while (performance.now() < deadline) {
        const root = document.getElementById("root") || document.body;
        const txt = (document.body.innerText || "").trim();
        const loadingFallback = /Loading (Timeline|Organigram|Files|Explorer)/i.test(txt);
        const hydrated = document.readyState !== "loading" && root && root.children.length > 0 && txt.length > 0 && !loadingFallback;
        if (hydrated) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const fcpDeadline = performance.now() + 500;
      while (performance.now() < fcpDeadline) {
        if (performance.getEntriesByType("paint").some((e) => e.name === "first-contentful-paint")) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      const paints = performance.getEntriesByType("paint");
      const fp = paints.find((e) => e.name === "first-paint");
      const fcp = paints.find((e) => e.name === "first-contentful-paint");
      const nav = performance.getEntriesByType("navigation")[0];
      return {
        firstPaintMs: fp ? Math.round(fp.startTime) : null,
        firstContentfulPaintMs: fcp ? Math.round(fcp.startTime) : null,
        domInteractiveMs: nav ? Math.round(nav.domInteractive) : null,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 2,
        svgCount: document.querySelectorAll("svg").length,
      };
    })()`,
  )
  const appPaintMs = Math.round(performance.now() - tNavStart)

  let shotPath: string | undefined
  if (shotDir) {
    mkdirSync(shotDir, { recursive: true })
    const safeRoute = route.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "home"
    shotPath = path.join(shotDir, `${safeRoute}-${vp.name}.png`)
    const shot = (await cdp.send("Page.captureScreenshot", { format: "png" })) as { data?: string }
    if (shot.data) writeFileSync(shotPath, Buffer.from(shot.data, "base64"))
  }

  return {
    route,
    viewport: vp.name,
    width: vp.width,
    height: vp.height,
    ...metrics,
    appPaintMs,
    consoleErrors: [...cdp.consoleErrors],
    pageErrors: [...cdp.pageErrors],
    ...(shotPath && { shotPath }),
  }
}

function startStaticServer(dir: string, port: number, proxyLive: boolean) {
  const srv = Bun.serve({
    hostname: LOOPBACK_HOST,
    port,
    async fetch(req) {
      const u = new URL(req.url)
      if (proxyLive && (u.pathname.startsWith("/api/") || u.pathname.startsWith("/media/"))) {
        const target = `http://${LOOPBACK_HOST}:4747${u.pathname}${u.search}`
        const hdrs = new Headers(req.headers)
        hdrs.delete("accept-encoding")
        hdrs.delete("host")
        const res = await fetch(target, { method: req.method, headers: hdrs })
        const out = new Headers(res.headers)
        out.delete("content-encoding")
        out.delete("content-length")
        return new Response(res.body, { status: res.status, headers: out })
      }
      const rel = u.pathname === "/" ? "/index.html" : u.pathname
      const resolved = path.resolve(dir, "." + rel)
      if (resolved.startsWith(path.resolve(dir))) {
        const f = Bun.file(resolved)
        if (await f.exists()) return new Response(f)
      }
      return new Response(Bun.file(path.join(dir, "index.html")))
    },
  })
  return {
    url: `http://${LOOPBACK_HOST}:${srv.port}`,
    stop: () => srv.stop(true),
  }
}

async function startViteDev(webDir: string, mode: PreviewMode, port: number) {
  const args =
    mode === "demo"
      ? ["x", "vite", "-c", "vite.demo.config.ts", "--host", LOOPBACK_HOST, "--port", String(port)]
      : ["x", "vite", "--host", LOOPBACK_HOST, "--port", String(port)]
  const proc = Bun.spawn([process.execPath, ...args], {
    cwd: webDir,
    stdout: "pipe",
    stderr: "pipe",
  })
  const url = `http://${LOOPBACK_HOST}:${port}`
  const deadline = performance.now() + 15_000
  while (performance.now() < deadline) {
    try {
      const r = await fetch(url)
      if (r.ok) return { url, stop: () => proc.kill() }
    } catch {
      // wait for vite
    }
    await Bun.sleep(60)
  }
  proc.kill()
  throw new Error(`Vite dev server did not become ready on ${url}`)
}

async function main() {
  const args = process.argv.slice(2)
  const flag = (name: string, fallback?: string) => {
    const i = args.indexOf(name)
    return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback
  }
  const has = (name: string) => args.includes(name)

  const mode = (flag("--mode", "demo") as PreviewMode)
  const serve = flag("--serve", "static") as "static" | "dev"
  const webDir = path.resolve(import.meta.dir, "..")
  const repoRoot = path.resolve(webDir, "..")
  const stateDir = deriveWorktreeStateDir(repoRoot, mode)
  const port = Number(flag("--port", String(deriveLoopbackPort(repoRoot, mode))))
  const routes = (flag("--routes", mode === "docs" ? "/" : "/,/#topos/timeline,/#topos/organigram") ?? "/")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  const wantShots = has("--shots")
  const skipBuild = has("--no-build")
  const vpSet = (flag("--viewports", "desktop,phone") ?? "desktop,phone").split(",")
  const viewports = vpSet
    .map((v) =>
      v === "phone"
        ? { name: "phone-390", width: 390, height: 844 }
        : { name: "desktop-1440", width: 1440, height: 900 },
    )

  const stageUpdates: Partial<Record<StageName, number>> = {}
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--stage" && args[i + 1]) {
      const parsed = parseStageArg(args[i + 1])
      if (parsed) stageUpdates[parsed.stage] = parsed.at
    }
  }

  const tLoopStart = performance.now()
  let buildMs = 0

  if (serve === "static" && !skipBuild) {
    const tB0 = performance.now()
    if (mode === "demo") {
      const r = spawnSync(process.execPath, ["run", "build:demo"], { cwd: webDir, encoding: "utf8" })
      if (r.status !== 0) throw new Error(`build:demo failed:\n${r.stdout}\n${r.stderr}`)
    } else if (mode === "docs") {
      const r = spawnSync(process.execPath, ["scripts/build-docs.ts"], { cwd: repoRoot, encoding: "utf8" })
      if (r.status !== 0) throw new Error(`docs:build failed:\n${r.stdout}\n${r.stderr}`)
    }
    buildMs = Math.round(performance.now() - tB0)
  }

  const tSrv0 = performance.now()
  const server =
    serve === "dev"
      ? await startViteDev(webDir, mode, port)
      : startStaticServer(
          mode === "docs"
            ? path.join(repoRoot, "docs")
            : mode === "live"
              ? path.join(webDir, "dist")
              : path.join(webDir, "dist-demo"),
          port,
          mode === "live",
        )
  const serverReadyMs = Math.round(performance.now() - tSrv0)

  const cdpPort = port + 2000
  const userDataDir = path.join(stateDir, `chrome-${Date.now()}`)
  const shotDir = wantShots ? path.join(stateDir, "shots") : null
  const paints: PaintResult[] = []

  const chrome = await connectChrome(cdpPort, userDataDir)
  try {
    for (const vp of viewports) {
      for (const route of routes) {
        paints.push(await measureRoute(chrome.cdp, server.url, route, vp, shotDir))
      }
    }
  } finally {
    chrome.kill()
    server.stop()
    rmSync(userDataDir, { recursive: true, force: true })
  }

  stageUpdates.preview = Date.now()
  const timeline = loadOrMergeTimeline(path.join(stateDir, "timeline.json"), stageUpdates)
  const diff = captureGitDiff(repoRoot)
  const totalLoopMs = Math.round(performance.now() - tLoopStart)

  const report = {
    mode,
    serve,
    host: LOOPBACK_HOST,
    port,
    previewUrl: server.url,
    stateDir,
    buildMs,
    serverReadyMs,
    totalLoopMs,
    paints,
    diff,
    timeline,
  }
  console.log(JSON.stringify(report, null, 2))

  const hasErrors = paints.some((p) => p.consoleErrors.length > 0 || p.pageErrors.length > 0 || p.overflowX)
  if (hasErrors) process.exit(1)
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(String(err))
    process.exit(1)
  })
}
