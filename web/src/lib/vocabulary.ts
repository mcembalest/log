// Public names and source locations. Saved IDs, tool names, HTTP routes and storage paths have separate contracts.
export const names = {
  files: "Files",
  folders: "Folders",
  library: "Library",
  topos: "Topos",
  plex: "Multiplexer",
  runtime: "File runtime",
} as const

export const modules = {
  files: { id: "files", title: names.files, dir: "files", former: "artifacts" },
  library: { id: "library", title: names.library, dir: "library", former: "ref" },
  topos: { id: "topos", title: names.topos, dir: "explorer", former: "explorer" },
  runtime: { id: "file-runtime", title: names.runtime, dir: "web/file-runtime", former: "artifact-runtime" },
} as const

// Only exceptions to a simple directory move, keyed by current source path.
export const formerPaths: Readonly<Record<string, string>> = {
  "files/files.ts": "artifacts/artifacts.ts",
  "files/folders.ts": "artifacts/rooms.ts",
  "explorer/threads.ts": "explorer/atlas.ts",
}
