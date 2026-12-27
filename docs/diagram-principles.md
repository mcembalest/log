# Diagram Principles

Editable directly by Max (`artifact:394447`).

## Core Rules

- Tufte, less is more; no rectangles with one stat per rectangle; proper diagram software over hand-rolled shapes.
- If a symbol feels random or unclear on sight, subtract it.
- Keep the landscape headline even on mobile.
- Headline images: icons ok, words few to none; move detail and legends into `<title>`/`<desc>` and adjacent docs.
- There is a time and place for custom figures vs used figures: use real marks for products Log uses (Earendil Pi, Rex, Chrome, Tailscale, ChatGPT, Claude) and custom geometry for Log's own structure.
- Show one human owner; external AI apps are delegated clients scoped to that human, never principals.
- Learn from Log's mereotopology and organigram viz: obligations live on places and containers (rooms, Topos), not as floating checkmarks on strands.

## Wiring Assertions

- **Devices to apps:** laptop, phone, and Mac mini can each choose any entrypoint (browser web UI or delegated AI apps) via one compact bus.
- **Transport vs application:** Tailscale is network transport at the browser doorway; MCP sits at one boundary aperture on the mesh membrane (do not imply cloud apps sit on the tailnet).
- **Thread access and volume:** owner/browser connects to all threads, not only Main; show Main's higher volume qualitatively (never publish private usage numbers in public SVG or docs).
- **Scoped MCP:** connects only to explicitly authorized endpoints (any granted room, artifact, or Main)—not only Main and never blanket access.
- **Semantics and alignment:** room hierarchy is distinct from runtime traffic; Pi Durable owns thread histories, Rex executes tasks, Topos projects the whole; every wire aligns to exact post-transform endpoints.

## Sources

- Executable explorer grammar: [`web/src/components/explorer/visual-grammar.ts`](../web/src/components/explorer/visual-grammar.ts)
- Headline master: [`web/src/components/teach/thread-map.svg`](../web/src/components/teach/thread-map.svg)
- Teach graphs: [`web/src/components/teach/graphs.ts`](../web/src/components/teach/graphs.ts)
- Docs preview workflow: [`docs/CONTRIBUTING.md`](CONTRIBUTING.md)
