// When a live block's log.send may go out. A ```live block is HTML a thread wrote,
// running in a sandboxed frame (App.tsx LiveBlock). Its send is forwarded only within CLICK_MS of the user's own click or key
// inside that frame, at most once per click, and it goes out marked via "card" (the server prefixes "(via a card) " for
// the model and keeps data.via on the entry). So a block never speaks on load, and never as the user typing.
//
// The parent can't see events inside a cross-origin frame, so it keeps its own record of when one went in (touchedAt):
// - the view's window blurs with the frame as its activeElement: a click (or a tab) just moved focus into the frame;
// - the frame's bridge (BRIDGE in App.tsx, injected by the view ahead of the block's own code) reports a trusted
//   pointerdown or keydown ("log:touch"). A block can post that message itself, so the parent counts it only while its
//   own navigator.userActivation.isActive is true (a trusted click or key in a frame activates its ancestors too, HTML's
//   activation notification, and no script can set it) and the frame holds focus (a click elsewhere in the view moves
//   focus away). A forged touch can therefore only stretch a real click in that frame to the browser's activation
//   window (a few seconds), never make one.
// A send then needs, at that moment: the bridge's own `act` (the frame's navigator.userActivation.isActive), the
// parent's activation, the frame still focused, and touchedAt within CLICK_MS; touchedAt is spent by the send.
// Without navigator.userActivation (an old browser) parentActive is undefined and only the blur record counts.
export const CLICK_MS = 1000

export type Activation = { parentActive: boolean | undefined; focused: boolean }

// A "log:touch" from the frame's bridge: recorded only when the parent's own evidence agrees.
export const touchCounts = ({ parentActive, focused }: Activation): boolean => parentActive === true && focused

export type LiveSendFacts = Activation & {
  act: unknown // the bridge's report: true when the frame had transient activation as it sent
  touchedAt: number | undefined
  now: number
}

export function maySend({ act, parentActive, focused, touchedAt, now }: LiveSendFacts): boolean {
  if (act !== true) return false
  if (parentActive === false) return false
  if (!focused) return false
  return touchedAt !== undefined && now - touchedAt >= 0 && now - touchedAt <= CLICK_MS
}

// A block's log.expand (round 3): laying a block over the whole view is the same kind
// of act as a send, so it needs the same evidence of the user's own click or key in that frame (it doesn't spend the click).
// Putting it back (on: false) and Esc always work; the view's own Expand button needs nothing from the block.
export const mayExpand = (facts: LiveSendFacts): boolean => maySend(facts)

// A block's log.open (clicking an <a href> or calling log.open(href)): same user-activation gate as log.send
// so a block can never navigate or open popups on load or without a real click inside that frame.
export const mayOpen = (facts: LiveSendFacts): boolean => maySend(facts)

const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1):4747$/

// Validates and normalizes an href from a sandboxed live block. Allows only http(s) URLs (and relative/hash URLs
// resolved against baseHref), rejecting javascript:, data:, file:, blob:, vbscript:, etc. Rewrites localhost:4747
// to the page's current origin so links work on phones over Tailscale too.
export function safeLiveHref(raw: unknown, baseHref: string): string | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined
  try {
    const base = new URL(baseHref)
    const u = new URL(trimmed, base)
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined
    if (LOCAL_HOST.test(u.host) && (base.protocol === "http:" || base.protocol === "https:")) {
      return `${base.origin}${u.pathname}${u.search}${u.hash}`
    }
    return u.href
  } catch {
    return undefined
  }
}

// How tall a block may draw in its slot: what it asks for (log:resize, or its measured content), never more than
// LIVE_CAP of the view, and the overflow scrolls inside the frame. The CSS height LiveBlock gives the iframe, and the
// pixel height it comes to for a view of a given height (the bench's check).
export const LIVE_CAP = 0.6
export const MAX_ASK = 100_000 // a number no block needs; keeps a huge or odd ask out of the CSS
export const liveHeight = (asked: number, mobile = false, maxH?: number) => {
  const capped = Math.max(0, Math.min(MAX_ASK, Math.ceil(asked)))
  if (typeof maxH === "number" && Number.isFinite(maxH) && maxH > 0) {
    return `min(${capped}px, ${Math.round(maxH * 100) / 100}px)`
  }
  return `min(${capped}px, ${LIVE_CAP * 100}${mobile ? "dvh" : "vh"})`
}
export const liveHeightPx = (asked: number, viewport: number) => Math.min(Math.max(0, Math.ceil(asked)), Math.floor(LIVE_CAP * viewport))

// Injected ahead of every ```live block: Log's light/dark design tokens plus every coexisting `[data-scheme="<id>"]`
// scope and rank alias (`primary`, `secondary`, `tertiary`, ...) so a block can mix schemes per element, clean
// `:where(...)` base styles the block can override freely, compiled layout geometry custom properties (`--log-*`),
// the activation-gated `window.log` bridge (`send`, `open`, `expand`, `resize`, `theme`, `mobile`, `scheme`, `layout`,
// `onTheme`, `onLayout`), link forwarding, auto-sizing, and a quiet inline error note if the block throws.
import type { LogLayoutSnapshot } from "./log-layout-ir.ts"
import { MEDIA_OBSERVER_SCRIPT } from "./media-use.ts"
import { BUILTIN_SCHEMES, DEFAULT_VISUAL_IDENTITY, renderVisualCss, SAFE_SCHEME_ID_RE } from "./visual-tokens.ts"

export function buildLiveBridge({
  dark = false,
  mobile = false,
  visualCss,
  layoutCss = "",
  geometry,
  layout,
  density,
  scheme,
}: {
  dark?: boolean
  mobile?: boolean
  visualCss?: string
  /** Compiled `:where(:root){--log-...}` geometry stylesheet from `logLayoutFrameCss`. */
  layoutCss?: string
  /** Compiled responsive geometry snapshot exposed read-only as `window.log.layout`. */
  geometry?: LogLayoutSnapshot
  layout?: string
  density?: string
  /** Active scheme id, exposed read-only as `log.scheme` and `data-active-scheme` on the root. */
  scheme?: string
} = {}): string {
  const initTheme = dark ? "dark" : "light"
  const initMobile = mobile ? "true" : "false"
  const initLayout = layout || DEFAULT_VISUAL_IDENTITY.layout
  const initDensity = density || DEFAULT_VISUAL_IDENTITY.density
  const initScheme = scheme && SAFE_SCHEME_ID_RE.test(scheme) ? scheme : DEFAULT_VISUAL_IDENTITY.preset
  const tokensCss = (
    visualCss || renderVisualCss(DEFAULT_VISUAL_IDENTITY, { scope: "root", schemes: BUILTIN_SCHEMES })
  ).replace(/<\/style/gi, "<\\/style")
  const safeLayoutCss = layoutCss.replace(/<\/style/gi, "<\\/style")
  const initGeometry = geometry ? JSON.stringify(geometry).replace(/</g, "\\u003c") : "null"
  return `<style id="log-visual-tokens">\n${tokensCss}\n</style>
<style id="log-layout-vars">${safeLayoutCss}</style>
<style>
:where(*,*::before,*::after){box-sizing:border-box}
:where(html){background:transparent;color:var(--fg);font:14px/1.4 var(--font-sans);-webkit-font-smoothing:antialiased}
html{overscroll-behavior:auto}
:where(body){margin:0;background:transparent;color:var(--fg)}
:where(svg){max-width:100%;height:auto}
:where(button,input,select){font:inherit;color:inherit}
:where([data-drag],[data-interactive]){touch-action:none;user-select:none;-webkit-user-select:none}
.log-live-err{margin:8px 0 0;padding:6px 10px;border-radius:8px;border:1px solid color-mix(in srgb,var(--viz-2) 35%,transparent);background:color-mix(in srgb,var(--viz-2) 10%,transparent);color:var(--fg);font:12px/1.35 var(--font-mono)}
</style>
<script>
(() => {
  const root = document.documentElement;
  const listeners = new Set();
  const layoutListeners = new Set();
  let theme = ${JSON.stringify(initTheme)};
  let isMobile = ${initMobile};
  let layoutSnap = ${initGeometry};
  root.dataset.visualLayout = ${JSON.stringify(initLayout)};
  root.dataset.visualDensity = ${JSON.stringify(initDensity)};
  root.dataset.activeScheme = ${JSON.stringify(initScheme)};
  const applyTheme = (nextTheme, nextMobile) => {
    theme = nextTheme === "dark" ? "dark" : "light";
    if (typeof nextMobile === "boolean") isMobile = nextMobile;
    root.dataset.theme = theme;
    root.classList.toggle("dark", theme === "dark");
    root.dataset.mobile = isMobile ? "1" : "0";
    for (const fn of listeners) { try { fn(theme, { dark: theme === "dark", mobile: isMobile }); } catch {} }
  };
  applyTheme(theme, isMobile);
  const act = () => !!(navigator.userActivation && navigator.userActivation.isActive);
  const touch = (e) => e.isTrusted && parent.postMessage({ type: "log:touch" }, "*");
  addEventListener("pointerdown", touch, true);
  addEventListener("pointerup", touch, true);
  addEventListener("click", touch, true);
  addEventListener("keydown", touch, true);
  addEventListener("message", (e) => {
    const m = e.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "log:theme") applyTheme(m.dark ? "dark" : "light", typeof m.mobile === "boolean" ? m.mobile : isMobile);
    else if (m.type === "log:visual") {
      if (typeof m.css === "string") {
        const s = document.getElementById("log-visual-tokens");
        if (s) s.textContent = m.css;
      }
      if (typeof m.layoutCss === "string") {
        const ls = document.getElementById("log-layout-vars");
        if (ls) ls.textContent = m.layoutCss;
      }
      if (m.geometry && typeof m.geometry === "object") {
        layoutSnap = m.geometry;
        if (typeof m.geometry.mobile === "boolean") {
          isMobile = m.geometry.mobile;
          root.dataset.mobile = isMobile ? "1" : "0";
        }
        for (const fn of layoutListeners) { try { fn(layoutSnap); } catch {} }
      }
      if (typeof m.layout === "string") root.dataset.visualLayout = m.layout;
      if (typeof m.density === "string") root.dataset.visualDensity = m.density;
      if (typeof m.scheme === "string" && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(m.scheme)) root.dataset.activeScheme = m.scheme;
    }
  });
  addEventListener("click", (e) => {
    if (!e.isTrusted || e.defaultPrevented || e.button !== 0) return;
    const a = e.target && e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    const href = a.getAttribute("href");
    if (!href) return;
    if (href.startsWith("#") && href.length > 1 && document.getElementById(href.slice(1))) return;
    e.preventDefault();
    parent.postMessage({ type: "log:open", href, act: act() }, "*");
  }, false);
  let colorProbe = null;
  const resolveColor = (tokenOrCss, fallback = [128, 128, 128]) => {
    const raw = typeof tokenOrCss === "string" ? tokenOrCss.trim() : "";
    const css = raw.startsWith("--") ? getComputedStyle(root).getPropertyValue(raw).trim() : raw;
    let rgb = fallback;
    if (css) {
      if (!colorProbe) {
        const c = document.createElement("canvas");
        c.width = 1; c.height = 1;
        colorProbe = c.getContext("2d", { willReadFrequently: true });
      }
      if (colorProbe) {
        try {
          colorProbe.clearRect(0, 0, 1, 1);
          colorProbe.fillStyle = "#000";
          colorProbe.fillStyle = css;
          colorProbe.fillRect(0, 0, 1, 1);
          const d = colorProbe.getImageData(0, 0, 1, 1).data;
          rgb = [d[0], d[1], d[2]];
        } catch {}
      }
    }
    const hex = "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
    return { css: css || hex, rgb, hex };
  };
  const onResizeEl = (el, fn) => {
    if (!el || typeof fn !== "function") return () => {};
    const notify = () => {
      const rect = el.getBoundingClientRect();
      const w = rect.width || el.clientWidth || 0;
      const h = rect.height || el.clientHeight || 0;
      if (w < 1 || h < 1) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (el.tagName === "CANVAS") {
        const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
        if (el.width !== pw || el.height !== ph) { el.width = pw; el.height = ph; }
        const ctx = el.getContext && el.getContext("2d");
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      try { fn({ w, h, dpr }); } catch {}
    };
    const ro = new ResizeObserver(notify);
    ro.observe(el);
    notify();
    return () => ro.disconnect();
  };
  const attachDrag = (el, handlers = {}) => {
    if (!el) return () => {};
    el.style.touchAction = "none";
    let state = null;
    const pt = (e) => {
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      const nx = rect.width > 0 ? Math.max(0, Math.min(1, x / rect.width)) : 0;
      const ny = rect.height > 0 ? Math.max(0, Math.min(1, y / rect.height)) : 0;
      return { x, y, nx, ny, rect, pointerType: e.pointerType || "mouse", event: e };
    };
    const down = (e) => {
      if (e.button && e.button !== 0) return;
      try { el.setPointerCapture(e.pointerId); } catch {}
      const p = pt(e);
      state = { id: e.pointerId, x0: p.x, y0: p.y, moved: false };
      if (handlers.onStart) handlers.onStart({ ...p, dx: 0, dy: 0, moved: false });
    };
    const move = (e) => {
      if (!state || e.pointerId !== state.id) return;
      const p = pt(e);
      const dx = p.x - state.x0, dy = p.y - state.y0;
      if (Math.hypot(dx, dy) >= 4) state.moved = true;
      if (handlers.onMove) handlers.onMove({ ...p, dx, dy, moved: state.moved });
    };
    const up = (e) => {
      if (!state || e.pointerId !== state.id) return;
      try { el.releasePointerCapture(e.pointerId); } catch {}
      const p = pt(e);
      const dx = p.x - state.x0, dy = p.y - state.y0, moved = state.moved;
      state = null;
      if (handlers.onEnd) handlers.onEnd({ ...p, dx, dy, moved });
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  };
  window.log = {
    get theme() { return theme; },
    get mobile() { return isMobile; },
    get scheme() { return root.dataset.activeScheme; },
    get layout() { return layoutSnap; },
    get reducedMotion() { return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); },
    onTheme: (fn) => {
      if (typeof fn !== "function") return () => {};
      listeners.add(fn);
      try { fn(theme, { dark: theme === "dark", mobile: isMobile }); } catch {}
      return () => listeners.delete(fn);
    },
    onLayout: (fn) => {
      if (typeof fn !== "function") return () => {};
      layoutListeners.add(fn);
      if (layoutSnap) { try { fn(layoutSnap); } catch {} }
      return () => layoutListeners.delete(fn);
    },
    color: resolveColor,
    onResize: onResizeEl,
    drag: attachDrag,
    send: (text) => parent.postMessage({ type: "log:send", text: String(text), act: act() }, "*"),
    open: (href) => parent.postMessage({ type: "log:open", href: String(href), act: act() }, "*"),
    expand: (on = true) => parent.postMessage({ type: "log:expand", on: !!on, act: act() }, "*"),
    resize: (height) => parent.postMessage({ type: "log:resize", height }, "*"),
  };
  const showErr = (msg) => {
    const mount = () => {
      const host = document.body || document.documentElement;
      if (!host) return;
      let el = document.querySelector(".log-live-err");
      if (!el) { el = document.createElement("div"); el.className = "log-live-err"; host.appendChild(el); }
      el.textContent = "Live UI error: " + String(msg || "unknown error");
    };
    if (document.body) mount(); else addEventListener("DOMContentLoaded", mount, { once: true });
  };
  addEventListener("error", (e) => showErr(e.message || (e.error && e.error.message)));
  addEventListener("unhandledrejection", (e) => showErr(e.reason && (e.reason.message || e.reason)));
})();
new ResizeObserver(() => parent.postMessage({ type: "log:resize", height: Math.ceil(document.documentElement.getBoundingClientRect().height), auto: true }, "*")).observe(document.documentElement);
addEventListener("keydown", (e) => { if (e.key === "Escape") setTimeout(() => e.defaultPrevented || parent.postMessage({ type: "log:escape" }, "*")); });
</script>
${MEDIA_OBSERVER_SCRIPT}
`
}
