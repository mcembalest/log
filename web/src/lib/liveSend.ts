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
// Whether a block asks for more height than its slot gives it (the same cap liveHeight draws with), so the rest scrolls
// inside the frame and the view says there is more below.
export const liveOverflows = (asked: number, maxH: number | undefined, viewport: number): boolean => {
  const cap = typeof maxH === "number" && Number.isFinite(maxH) && maxH > 0 ? maxH : LIVE_CAP * viewport
  return Number.isFinite(asked) && Math.ceil(asked) > Math.round(cap) + 1
}

// A pointer event that starts inside a live block (LiveBlock's data-live-block wrapper) is the block's own: the bubble's
// swipe-to-reply and long-press menu leave it alone (Message.tsx useGestures).
export const inLiveBlock = (target: unknown): boolean =>
  !!target && typeof (target as Element).closest === "function" && !!(target as Element).closest("[data-live-block]")

export const liveHeightPx = (asked: number, viewport: number) => Math.min(Math.max(0, Math.ceil(asked)), Math.floor(LIVE_CAP * viewport))

// Injected ahead of every ```live block: Log's light/dark design tokens plus every coexisting `[data-scheme="<id>"]`
// scope and rank alias (`primary`, `secondary`, `tertiary`, ...) so a block can mix schemes per element, clean
// `:where(...)` base styles the block can override freely, compiled layout geometry custom properties (`--log-*`),
// the activation-gated `window.log` bridge (`send`, `open`, `expand`, `resize`, `theme`, `mobile`, `scheme`, `layout`,
// `onTheme`, `onLayout`), link forwarding, auto-sizing, and a quiet inline error note if the block throws.
import type { LogLayoutSnapshot } from "./log-layout-ir.ts"
import { MEDIA_OBSERVER_SCRIPT } from "./media-use.ts"
import { BUILTIN_SCHEMES, DEFAULT_VISUAL_IDENTITY, renderVisualCss, SAFE_SCHEME_ID_RE } from "./visual-tokens.ts"

// A block written without a viewport meta lays out at a phone's 980px default on some engines; give it one unless it has
// its own.
export const LIVE_VIEWPORT_META = `<meta name="viewport" content="width=device-width,initial-scale=1">`
const HAS_VIEWPORT = /<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i
export const withViewportMeta = (html: string): string => (HAS_VIEWPORT.test(html) ? "" : LIVE_VIEWPORT_META)

// The whole srcdoc of a block: its doctype first (if any), a viewport meta when it has none, the bridge, then its own HTML.
export function liveSrcDoc(html: string, opts: Parameters<typeof buildLiveBridge>[0] = {}): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? ""
  return doctype + withViewportMeta(html) + buildLiveBridge(opts) + html.slice(doctype.length)
}

// A narrow frame (a phone, or any frame this wide or less) fits a block wider than itself to its width by scaling, never
// below FIT_MIN; expanded over the whole view it draws 1:1.
export const FIT_MAX_W = 560
export const FIT_MIN = 0.45

// Pure helpers the bridge runs inside the frame (as source, so a test can run the very same code: live-mobile-fit.test.ts).
// - liveFitScale: the scale that fits natural width natW into availW (1 when it already fits, within 2px).
// - liveScaledHeight: the visual height of natH at scale s, what the frame reports while scaled.
// - measureLiveContentHeight: how tall the block's content is, from layout (offset*) values so a fit transform doesn't
//   change it, and from body's own box and its children's bottoms, never documentElement.scrollHeight (which never
//   drops below the frame's own height, so a block could only grow). A block whose roots are height: 100% measures as
//   the frame, and keeps its height.
export const LIVE_FIT_JS = String.raw`
const liveFitScale = (natW, availW, min = ${FIT_MIN}) =>
  natW > 0 && availW > 0 && natW > availW + 2 ? Math.max(min, availW / natW) : 1;
const liveScaledHeight = (natH, s) => Math.ceil(Math.max(0, natH) * (s > 0 && s < 1 ? s : 1));
const measureLiveContentHeight = (doc) => {
  const root = doc.documentElement, body = doc.body, view = doc.defaultView;
  if (!body) return Math.ceil(root ? root.getBoundingClientRect().height : 0);
  const px = (v) => parseFloat(v) || 0;
  const bs = view.getComputedStyle(body);
  let h = px(bs.marginTop) + body.offsetHeight + px(bs.marginBottom);
  const tail = px(bs.paddingBottom) + px(bs.borderBottomWidth) + px(bs.marginBottom);
  for (const el of body.children) {
    const cs = view.getComputedStyle(el);
    if (cs.display === "none" || cs.position === "fixed") continue;
    const top = typeof el.offsetTop === "number" ? el.offsetTop : el.getBoundingClientRect().top + view.scrollY;
    const height = typeof el.offsetHeight === "number" ? el.offsetHeight : el.getBoundingClientRect().height;
    h = Math.max(h, top + height + px(cs.marginBottom) + tail);
  }
  return Math.ceil(h);
};
`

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
:where(body){margin:0;background:transparent;color:var(--fg);overflow-wrap:anywhere}
:where(svg){max-width:100%;height:auto}
:where(canvas,img,video){max-width:100%;height:auto}
:where(pre,table){max-width:100%;overflow-x:auto}
html.log-fit-w{overflow-x:hidden}
html.log-fit-pan{overflow-x:auto}
html.log-fit-w body{width:var(--log-fit-w)!important;max-width:none!important}
html.log-fit body{transform:scale(var(--log-fit-s));transform-origin:0 0;margin-bottom:var(--log-fit-mb,0px)!important}
html.log-fit-fill body{height:var(--log-fit-h)!important}
:where(button,input,select){font:inherit;color:inherit}
:where([data-drag],[data-interactive]){touch-action:none;user-select:none;-webkit-user-select:none}
.log-live-err{margin:8px 0 0;padding:6px 10px;border-radius:8px;border:1px solid color-mix(in srgb,var(--viz-2) 35%,transparent);background:color-mix(in srgb,var(--viz-2) 10%,transparent);color:var(--fg);font:12px/1.35 var(--font-mono)}
</style>
<script>
(() => {
${LIVE_FIT_JS}
  const root = document.documentElement;
  let fitS = 1; // the scale the block is drawn at to fit a narrow frame (1: native)
  let expanded = false;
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
    if (m.type === "log:theme") { applyTheme(m.dark ? "dark" : "light", typeof m.mobile === "boolean" ? m.mobile : isMobile); schedule(); }
    else if (m.type === "log:expand-state") { expanded = !!m.expanded; schedule(); }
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
          schedule();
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
      // In layout px: a fit scale on body shrinks the rect, not the element's own drawing space.
      const rect = el.getBoundingClientRect();
      const w = rect.width / fitS || el.clientWidth || 0;
      const h = rect.height / fitS || el.clientHeight || 0;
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
      // x, y in the element's own layout px (exact under a fit scale too); nx, ny as fractions of it.
      const x = (e.clientX - rect.left) / fitS, y = (e.clientY - rect.top) / fitS;
      const nx = rect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0;
      const ny = rect.height > 0 ? Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)) : 0;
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
    // resize(h): this tall (in the block's own px; scaled with it when fit). resize(): measure the content now and size
    // to it, going back to auto-sizing.
    resize: (height) => {
      if (typeof height === "number" && Number.isFinite(height)) parent.postMessage({ type: "log:resize", height: Math.ceil(height * fitS) }, "*");
      else update(true);
    },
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
  // Auto-sizing and fit-to-width, once a frame after a load, a resize (of the frame, body, or a top-level child) or a DOM
  // change. Each pass first drops any fit, so it measures the block's natural width and height; reports only changes.
  let lastSent = -1, lastS = 1, raf = 0;
  const update = (reset) => {
    raf = 0;
    const body = document.body;
    if (!body) return;
    root.classList.remove("log-fit", "log-fit-w", "log-fit-fill", "log-fit-pan");
    const availW = root.clientWidth || innerWidth;
    let s = 1;
    if (!expanded && (innerWidth <= ${FIT_MAX_W} || isMobile)) {
      const natW = Math.max(body.scrollWidth, root.scrollWidth);
      s = liveFitScale(natW, availW);
      if (s < 1) {
        root.style.setProperty("--log-fit-w", natW + "px");
        root.classList.add("log-fit-w");
        // Still too wide at the smallest scale: let the rest be panned to, not clipped.
        if (natW * s > availW + 2) root.classList.add("log-fit-pan");
      }
    }
    const natH = measureLiveContentHeight(document);
    let h = natH;
    if (s < 1) {
      // Content that follows the frame's height (height: 100% roots, 100vh) would shrink by s on every pass; once it is
      // seen tracking the height it was given, fill the frame with it instead of resizing the frame again.
      const tied = lastS < 1 && Math.abs(natH - innerHeight) <= 1 && Math.abs(lastSent - innerHeight) <= 1;
      if (tied) {
        root.style.setProperty("--log-fit-h", innerHeight / s + "px");
        root.classList.add("log-fit-fill");
        h = innerHeight;
      } else h = liveScaledHeight(natH, s);
      root.style.setProperty("--log-fit-s", String(s));
      root.style.setProperty("--log-fit-mb", (tied ? innerHeight / s : natH) * (s - 1) + "px");
      root.classList.add("log-fit");
    }
    fitS = s;
    lastS = s;
    if (reset || Math.abs(h - lastSent) >= 1) {
      lastSent = h;
      parent.postMessage({ type: "log:resize", height: h, auto: true, reset: !!reset }, "*");
    }
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(() => update(false)); };
  const ro = new ResizeObserver(schedule);
  ro.observe(root);
  const watchBody = () => {
    if (!document.body) return;
    ro.observe(document.body);
    for (const el of document.body.children) ro.observe(el);
  };
  // Attributes on html are ours (fit classes and properties, theme, scheme): not the block changing, and watching them
  // would make every pass schedule the next.
  new MutationObserver((records) => {
    if (records.every((r) => r.type === "attributes" && r.target === root)) return;
    if (records.some((r) => r.type === "childList" && r.target === document.body)) watchBody();
    schedule();
  }).observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
  addEventListener("DOMContentLoaded", () => { watchBody(); schedule(); });
  addEventListener("load", schedule);
  document.addEventListener("load", schedule, true); // an image or other element inside it loaded
  addEventListener("resize", schedule);
  addEventListener("error", (e) => showErr(e.message || (e.error && e.error.message)));
  addEventListener("unhandledrejection", (e) => showErr(e.reason && (e.reason.message || e.reason)));
})();
addEventListener("keydown", (e) => { if (e.key === "Escape") setTimeout(() => e.defaultPrevented || parent.postMessage({ type: "log:escape" }, "*")); });
</script>
${MEDIA_OBSERVER_SCRIPT}
`
}
