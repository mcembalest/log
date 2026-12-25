// The demo build: the real view, with a scripted fixture behind it (demo/), as a static folder.
// `bun run build:demo` writes it to DEMO_OUT (default: web/dist-demo). The live build (vite.config.ts, web/dist) never sees demo/: the shim exists only here.
import { copyFileSync } from "fs"
import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import live from "./vite.config"

const OUT = process.env.DEMO_OUT ?? path.resolve(__dirname, "dist-demo")

// Replace local launchd prefixes in the static demo bundle without touching web/src.
const SCRUB: [string | RegExp, string][] = [
  ["local.log.", "com.example."],
]
const ROOMS: [string | RegExp, string][] = []
// A part modal's code and memo links open the repo's files, which the demo doesn't have ("Not found"): left out.
// Its other links (parts, tabs, commits) stay. If PartModal.tsx changes these lines, the build says so.
const NO_FILES: [string, string][] = [
  ['const code = links.filter((l): l is Extract<Link, { file: string }> => "file" in l)', "const code = [] as Extract<Link, { file: string }>[]"],
  ['const memos = links.filter((l): l is { memo: string } => "memo" in l)', "const memos = [] as { memo: string }[]"],
]
const scrub = (code: string, pairs: [string | RegExp, string][]) => pairs.reduce((c, [a, b]) => (typeof a === "string" ? c.split(a).join(b) : c.replace(a, b)), code)

// The view assumes it is served at the site root (/log.svg). Under a subpath, the mark is ./log.svg.
const subpath = (): Plugin => ({
  name: "demo-subpath",
  enforce: "pre",
  transform(code, id) {
    // Tailwind scans from the root (demo/ here); point it at the view's sources as the live build sees them.
    if (id.endsWith("/web/src/index.css")) return `${code}\n@source ".";\n`
    if (!id.includes("/web/src/")) return
    let out = scrub(code.split('"/log.svg"').join('"./log.svg"'), SCRUB)
    if (id.includes("/web/src/components/teach/")) out = scrub(out, ROOMS)
    if (id.endsWith("/web/src/components/teach/PartModal.tsx"))
      for (const [a, b] of NO_FILES) {
        if (!out.includes(a)) throw new Error(`demo-subpath: PartModal.tsx no longer has: ${a}`)
        out = out.replace(a, b)
      }
    return out === code ? undefined : out
  },
  closeBundle() {
    copyFileSync(path.resolve(__dirname, "public/log.svg"), path.join(OUT, "log.svg"))
  },
})

export default defineConfig({
  root: path.resolve(__dirname, "demo"),
  base: "./",
  publicDir: false,
  plugins: [subpath(), react(), tailwindcss()],
  define: { ...live.define, __FOCUS_ROOMS__: "[]" },
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "./src") },
      // No PDFs in the demo: leave pdf.js (and its 1 MB worker) out.
      { find: /^pdfjs-dist(\/.*)?$/, replacement: path.resolve(__dirname, "demo/pdfjs-stub.ts") },
    ],
  },
  build: { outDir: OUT, emptyOutDir: true, chunkSizeWarningLimit: 2000 },
})
