import { existsSync, readdirSync, readFileSync, realpathSync } from "fs"
import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import { worktreeServerConfig } from "./vite-worktree"

// pdf.js fetches these at run time, only for a PDF that needs them (scanned JBIG2/JPEG 2000 images, unembedded fonts,
// CJK text): its wasm decoders, the 14 standard fonts and the character maps.
// Let Rollup honor --outDir and write: false for these assets too.
const pdfjsAssets = (): Plugin => ({
  name: "pdfjs-assets",
  apply: "build",
  generateBundle() {
    for (const dir of ["wasm", "standard_fonts", "cmaps"]) {
      const root = path.resolve(__dirname, "node_modules/pdfjs-dist", dir)
      for (const name of readdirSync(root))
        this.emitFile({ type: "asset", fileName: `pdfjs/${dir}/${name}`, source: readFileSync(path.join(root, name)) })
    }
  },
})

const wt = worktreeServerConfig(path.resolve(__dirname, ".."), "live")
const fsAllow = [__dirname, path.resolve(__dirname, "..")]
const nmPath = path.resolve(__dirname, "node_modules")
if (existsSync(nmPath)) fsAllow.push(realpathSync(nmPath))
export default defineConfig({
  cacheDir: wt.cacheDir,
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  define: { __FOCUS_ROOMS__: "[]" },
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
