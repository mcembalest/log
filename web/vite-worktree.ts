// Per-worktree loopback port and isolated state/cache derivation for local UI dev & demo previews.
// Strictly bound to 127.0.0.1 (never public 0.0.0.0) so parallel worktrees never collide on ports or Vite caches.
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import path from "node:path"

export type PreviewMode = "live" | "demo" | "docs"

export const LOOPBACK_HOST = "127.0.0.1" as const

const PORT_BASE: Record<PreviewMode, number> = {
  live: 4810,
  demo: 5810,
  docs: 6810,
}

const PORT_SPAN = 900

export function worktreeHash(worktreeRoot: string): string {
  const normalized = path.resolve(worktreeRoot)
  return createHash("sha256").update(normalized).digest("hex").slice(0, 10)
}

export function deriveLoopbackPort(
  worktreeRoot: string,
  mode: PreviewMode,
  env: Record<string, string | undefined> = process.env,
): number {
  const envKey = mode === "demo" ? "LOG_DEMO_PORT" : mode === "docs" ? "LOG_DOCS_PORT" : "LOG_WEB_PORT"
  const raw = env[envKey]
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number(raw)
    if (parsed >= 1024 && parsed <= 65535) return parsed
  }
  const h = worktreeHash(worktreeRoot)
  const offset = parseInt(h.slice(0, 6), 16) % PORT_SPAN
  return PORT_BASE[mode] + offset
}

export function deriveWorktreeStateDir(worktreeRoot: string, mode: PreviewMode, baseTmp: string = tmpdir()): string {
  const h = worktreeHash(worktreeRoot)
  return path.join(baseTmp, "log-preview-state", `${h}-${mode}`)
}

export function deriveViteCacheDir(worktreeRoot: string, mode: PreviewMode, baseTmp: string = tmpdir()): string {
  const h = worktreeHash(worktreeRoot)
  return path.join(baseTmp, "log-vite-cache", `${h}-${mode}`)
}

export function worktreeServerConfig(
  worktreeRoot: string,
  mode: PreviewMode,
  env: Record<string, string | undefined> = process.env,
) {
  return {
    host: LOOPBACK_HOST,
    port: deriveLoopbackPort(worktreeRoot, mode, env),
    strictPort: false,
    cacheDir: deriveViteCacheDir(worktreeRoot, mode),
    stateDir: deriveWorktreeStateDir(worktreeRoot, mode),
  }
}
