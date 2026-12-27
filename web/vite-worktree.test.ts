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
