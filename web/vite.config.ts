import { cpSync, existsSync, readFileSync, realpathSync } from "fs"
import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import { worktreeServerConfig } from "./vite-worktree"

// pdf.js fetches these at run time, only for a PDF that needs them (scanned JBIG2/JPEG 2000 images, unembedded fonts,
// CJK text): its wasm decoders, the 14 standard fonts and the character maps. Copied into dist/pdfjs on each build.
const pdfjsAssets = (): Plugin => ({
  name: "pdfjs-assets",
  apply: "build",
  closeBundle() {
    for (const d of ["wasm", "standard_fonts", "cmaps"])
      cpSync(path.resolve(__dirname, "node_modules/pdfjs-dist", d), path.resolve(__dirname, "dist/pdfjs", d), { recursive: true })
  },
})

// How Log works' "how small" numbers (components/teach/log), counted from the repo at build time: non-blank lines per
// file and the dependencies of the server and the view. Counted on each build, so they are always the code as built.
const aboutStats = () => {
  const repo = path.resolve(__dirname, "..")
  const lines = (f: string) => {
    try {
      return readFileSync(path.join(repo, f), "utf8").split("\n").filter((l) => l.trim()).length
    } catch {
      return 0
    }
  }
  const deps = (f: string): string[] => {
    try {
      return Object.keys(JSON.parse(readFileSync(f, "utf8")).dependencies ?? {})
    } catch {
      return []
    }
  }
  // The server's files: log.ts and every relative module it imports or runs as a child, followed (no list to keep up).
  const server: string[] = []
  const follow = (f: string) => {
    if (server.includes(f)) return
    let src: string
    try {
      src = readFileSync(path.join(repo, f), "utf8")
    } catch {
      return
    }
    server.push(f)
    for (const m of src.matchAll(/from "(\.\.?\/[\w/-]+\.m?[jt]s)"|join\(dir, "([\w/-]+\.m?[jt]s)"\)/g))
      follow(m[1] ? path.posix.join(path.posix.dirname(f), m[1]) : m[2])
  }
  follow("log.ts")
  const sheet = ["workers/runner.ts", "workers/jobs-worktree.ts", "workers/cli"]
  return {
    server: server.map((file) => ({ file, lines: lines(file) })),
    sheet: sheet.map((file) => ({ file, lines: lines(file) })),
    ui: lines("web/src/App.tsx"),
    app: lines("app/log.swift"),
    serverDeps: deps(path.resolve(repo, "../package.json")),
    webDeps: deps(path.resolve(__dirname, "package.json")).length,
  }
}

// Frontend bundles stay 100% generic; focusRooms are served at runtime from the active instance's ui.json.
const wt = worktreeServerConfig(path.resolve(__dirname, ".."), "live")
const fsAllow = [__dirname, path.resolve(__dirname, "..")]
const nmPath = path.resolve(__dirname, "node_modules")
if (existsSync(nmPath)) fsAllow.push(realpathSync(nmPath))
export default defineConfig({
  cacheDir: wt.cacheDir,
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  define: { __FOCUS_ROOMS__: "[]", __ABOUT_STATS__: JSON.stringify(aboutStats()) },
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  server: {
    host: wt.host,
    port: wt.port,
    strictPort: wt.strictPort,
    fs: { allow: fsAllow },
    proxy: { "/api": "http://127.0.0.1:4747", "/media": "http://127.0.0.1:4747" },
  },
  preview: { host: wt.host, port: wt.port + 1, strictPort: wt.strictPort },
  // log keeps images it shows in chat in dist/media; a build replaces only its own files (the build script clears
  // dist/assets first) and leaves those alone.
  build: { emptyOutDir: false },
})
