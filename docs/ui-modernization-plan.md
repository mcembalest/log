# UI Modernization Plan: Design Kit & Per-Thread Mount Layer

Historical rollout plan. The default sidebar now has six surfaces (**Todos**, **Files**, **Plex**, **Library**, **System**, **Usage**); the original milestones below record the earlier four-surface design.

## 1. Coherent Evolving Design Component Library

Today, shared UI primitives live across `web/src/components/ui/*` (shadcn/Radix), custom domain components (`CostPill`, `Num`, `FileIcon`, `Fold`, `Peek`), and `web/file-runtime/ui.ts` (which re-exports shadcn components to React artifacts). Custom per-thread panels often bypass these primitives by injecting raw HTML and ad-hoc CSS strings into `log.clothes`.

### Target structure
- **Canonical token contract (`web/src/index.css`):** keep one semantic surface/ink/accent/status/typography token table (`--background`, `--foreground`, `--muted`, `--border`, `--brand`, `--destructive`, `--viz-*`) as the single source of truth for main views, modals, artifacts, and thread garments in both light and dark mode.
- **Versioned primitive registry (`web/src/design-kit/`):** export curated, layout-tested composite primitives built on `components/ui/*` for repeated Log patterns:
  - `MetricStrip` (tabular figures + optional `<Num>` drill-in)
  - `StatusRow` (state dot, progress bar, label, metric, action)
  - `CompactTable` (sortable, sticky hairline headers, tabular alignment)
  - `SplitSurface` (responsive container-query split pane)
  - `PanelHeader` (icon, title, meta, segmented switcher, actions)
- **Shared file runtime (`@log/ui`):** extend `web/file-runtime/ui.ts` so React artifacts and custom thread views can import `@log/ui` composites directly alongside `@/components/ui/*`, inheriting theme and typography updates automatically without re-bundling custom CSS.
- **Living showcase in `System → Design Kit`:** every primitive in `web/src/design-kit/` renders a live interactive specimen in `UiStudio.tsx` under light and dark mode so visual regressions and contrast drift surface immediately.

## 2. Modernized Per-Thread UI Mount Layer (Clothes v2)

`files/clothes.ts` and `web/src/components/Clothes.tsx` allow any thread to wear garments (`top`, `stage`, `side`, `bottom`, `float`), theme overrides, CSS, and split layouts. Raw `html` garments inside `srcDoc` iframes and unscoped `css` overrides have two recurring failure modes: double-mounts on computed-style measurement and gradual theme drift when core tokens evolve.

### Target mount contract
1. **Declarative typed blocks first:** expand the structured `live` garment schema into a small, versioned set of theme-native declarative blocks rendered directly inside React (no iframe reload, instant SSE patching, automatic dark/light parity):
   - `live` (progress rows, status, expiry TTL — already live)
   - `metrics` (compact Tufte figure strip with optional sparkbars and `<Num>` links)
   - `cards` (collage/option grid with one-tap `log.send(...)` actions)
   - `table` (bounded tabular data with filter/sort)
   - `artifact` / `cel` / `view` (existing native mounts)
2. **Scoped slots & container queries:** mount garments inside explicit named slots (`top`, `stage`, `side`, `bottom`, `float`) wrapped in `@container` boundaries so every garment adapts to drawer, split-pane, and mobile widths without viewport assumptions.
3. **Structured theme tokens over raw CSS:** prefer declarative `theme` fields (`background`, `foreground`, `accent`, `font`, `radius`, `density`) derived via `color-mix()` in `Dress`; restrict arbitrary `css` to an explicit opt-in escape hatch scoped to `[data-dress="<id>"]`.
4. **Live delta patches over SSE:** support incremental `patch` operations on active garment IDs (updating progress rows or metric values in place without replacing the entire `log.clothes` document or resetting scroll/collapsed state).
5. **Backwards compatibility:** retain `html` and `svg` sandboxed iframe garments as a compatibility layer so existing thread outfits keep working while new panels default to declarative blocks or React artifacts using `@log/ui`.

## 3. Incremental Rollout
- **PR 1 (current):** 4-surface sidebar (`Todos`, `Library`, `System`, `Usage`), unified shells, generic `System → Design Kit` with zero hardcoded private IDs.
- **PR 2:** Extract `web/src/design-kit/` composites, expose `@log/ui` in `web/file-runtime/ui.ts`, and render interactive primitive specimens in `System → Design Kit`.
- **PR 3:** Add Clothes v2 declarative blocks (`metrics`, `cards`, `table`) and in-place garment `patch` support in `files/clothes.ts` + `web/src/components/Clothes.tsx`, with unit and Playwright dark/light/mobile regression tests.
