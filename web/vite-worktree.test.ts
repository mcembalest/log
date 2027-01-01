import { build } from "vite"
import live from "./vite.config"
import runtime from "./vite.artifact.config"
import { describe, expect, test } from "bun:test"
import {
  deriveLoopbackPort,
  deriveViteCacheDir,
  deriveWorktreeStateDir,
  LOOPBACK_HOST,
  worktreeHash,
  worktreeServerConfig,
} from "./vite-worktree"

describe("per-worktree loopback port and state derivation", () => {
  test("always binds strictly to loopback 127.0.0.1", () => {
    const cfg = worktreeServerConfig("/tmp/wt-alpha", "demo", {})
    expect(cfg.host).toBe("127.0.0.1")
    expect(cfg.host).toBe(LOOPBACK_HOST)
  })

  test("derives distinct deterministic ports and state/cache dirs per worktree and mode", () => {
    const aLive = worktreeServerConfig("/tmp/wt-alpha", "live", {})
    const aDemo = worktreeServerConfig("/tmp/wt-alpha", "demo", {})
    const bDemo = worktreeServerConfig("/tmp/wt-beta", "demo", {})

    expect(aLive.port).not.toBe(aDemo.port)
    expect(aDemo.port).not.toBe(bDemo.port)
    expect(aDemo.cacheDir).not.toBe(bDemo.cacheDir)
    expect(aDemo.stateDir).not.toBe(bDemo.stateDir)
    expect(worktreeHash("/tmp/wt-alpha")).toBe(worktreeHash("/tmp/wt-alpha/"))
  })

  test("respects explicit env port overrides within valid range", () => {
    expect(deriveLoopbackPort("/tmp/wt-alpha", "demo", { LOG_DEMO_PORT: "6123" })).toBe(6123)
    expect(deriveLoopbackPort("/tmp/wt-alpha", "live", { LOG_WEB_PORT: "5123" })).toBe(5123)
    expect(deriveViteCacheDir("/tmp/wt-alpha", "demo", "/tmp")).toContain("log-vite-cache")
    expect(deriveWorktreeStateDir("/tmp/wt-alpha", "demo", "/tmp")).toContain("log-preview-state")
  })
})

// Exercise the actual Vite plugins against a tiny entry. An out-of-band copy in
// closeBundle can't satisfy an in-memory build or a preview with a custom outDir.
test("preview assets are part of the Rollup output", async () => {
  for (const [config, paths] of [
    [live, ["pdfjs/wasm/", "pdfjs/standard_fonts/", "pdfjs/cmaps/"]],
    [runtime, ["xyflow.css"]],
  ] as const) {
    const result = await build({
      ...config, configFile: false, envFile: false, publicDir: false, logLevel: "silent",
      build: { write: false, rollupOptions: { input: "data:text/javascript,export default 0" } },
    })
    if (Array.isArray(result) || !("output" in result)) throw Error("Expected one in-memory bundle")
    const files = result.output.filter(file => file.type === "asset").map(file => file.fileName)
    for (const path of paths) expect(files.some(name => name.startsWith(path))).toBe(true)
  }
})
