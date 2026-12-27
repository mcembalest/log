// Shared video/audio playback telemetry helpers for Usage (log_state "use", ev: "media").
// Used by the main web document (web/src/lib/use.ts), sandboxed live/garment frames (liveSend.ts, Clothes.tsx),
// and rendered artifact frames (artifacts/render.ts). Records only normalized media paths/ids and playback timings.

export type MediaKind = "video" | "audio"
export type MediaAction = "play" | "pause" | "ended" | "seek" | "heartbeat"

export type MediaMeta = {
  kind: MediaKind
  action: MediaAction
  pos?: number
  dur?: number
  rate?: number
  muted?: boolean
}

export type MediaMessagePayload = {
  type: "log:media"
  kind: MediaKind
  action: MediaAction
  src?: string
  label?: string
  ms?: number
  pos?: number
  dur?: number
  rate?: number
  muted?: boolean
}

const TARGET_MAX = 200
const LABEL_MAX = 80
const clip = (s: string, max: number): string => (s.length <= max ? s : s.slice(0, max))
const cleanLabel = (s: unknown): string =>
  typeof s === "string" ? clip(s.replace(/\s+/g, " ").trim(), LABEL_MAX) : ""

// Normalize a media URL/src into a compact, secret-free identifier (max 200 chars):
// - `/api/file?path=...` -> `file:<path>` (stripped of version/other query params)
// - `/media/...` (same-origin or relative) -> `/media/...` (no query string)
// - `blob:` / `data:` -> `blob:<label>` / `data:<kind>`
// - external `http(s):` -> `host/pathname` (no query string or credentials)
export function normalizeMediaTarget(rawSrc: unknown, fallbackLabel?: unknown, kind: MediaKind = "video"): string {
  const src = typeof rawSrc === "string" ? rawSrc.trim() : ""
  const label = cleanLabel(fallbackLabel)
  if (!src) return clip(label ? `${kind}:${label}` : `(${kind})`, TARGET_MAX)
  if (src.startsWith("blob:")) return clip(label ? `blob:${label}` : `blob:${kind}`, TARGET_MAX)
  if (src.startsWith("data:")) return clip(label ? `data:${label}` : `data:${kind}`, TARGET_MAX)
  try {
    const u = new URL(src, "http://log.local")
    if (u.pathname === "/api/file") {
      const p = u.searchParams.get("path")?.trim()
      if (p) return clip(`file:${p}`, TARGET_MAX)
    }
    if (u.pathname.startsWith("/media/")) {
      return clip(decodeURIComponent(u.pathname), TARGET_MAX)
    }
    if (u.origin === "http://log.local") {
      return clip(decodeURIComponent(u.pathname) || `(${kind})`, TARGET_MAX)
    }
    return clip(`${u.host}${decodeURIComponent(u.pathname)}`, TARGET_MAX)
  } catch {
    return clip(src.split(/[?#]/)[0] || label || `(${kind})`, TARGET_MAX)
  }
}

export const roundSec = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : Number(v)
  if (!Number.isFinite(n) || n < 0 || n > 7 * 86_400) return undefined
  return Math.round(n * 10) / 10
}

export const roundRate = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : Number(v)
  if (!Number.isFinite(n) || n < 0.1 || n > 16) return undefined
  return Math.round(n * 100) / 100
}

// Self-contained observer injected into sandboxed frames (garments, live blocks, HTML/React artifacts).
// Tracks active playing wall-time per <video>/<audio> element and posts compact `log:media` messages to parent.
export const MEDIA_OBSERVER_SCRIPT = `<script>(()=>{if(window.__logMediaObs)return;window.__logMediaObs=1;const st=new WeakMap();const HEART=30000;const SEEK_GAP=500;const kindOf=(el)=>el.tagName==="AUDIO"?"audio":"video";const srcOf=(el)=>el.currentSrc||el.getAttribute("src")||el.querySelector("source[src]")?.getAttribute("src")||"";const labelOf=(el)=>el.getAttribute("data-use-media")||el.getAttribute("aria-label")||el.getAttribute("title")||document.title||"";const get=(el)=>{let s=st.get(el);if(!s){s={since:0,seekAt:0};st.set(el,s);}return s;};const post=(el,action,ms)=>{try{const d=Number.isFinite(el.duration)?Math.round(el.duration*10)/10:undefined;const p=Number.isFinite(el.currentTime)?Math.round(el.currentTime*10)/10:undefined;const r=Number.isFinite(el.playbackRate)?Math.round(el.playbackRate*100)/100:undefined;parent.postMessage({type:"log:media",kind:kindOf(el),action,src:srcOf(el),label:labelOf(el),ms:Math.max(0,Math.round(ms||0)),pos:p,dur:d,rate:r,muted:!!el.muted},"*");}catch{}};const flush=(el,action,keepPlaying)=>{const s=get(el);const now=Date.now();const ms=s.since?Math.max(0,now-s.since):0;s.since=keepPlaying&&!el.paused&&!el.ended&&document.visibilityState==="visible"?now:0;if(action==="heartbeat"&&ms<1000)return;post(el,action,ms);};const isM=(t)=>t&&(t.tagName==="VIDEO"||t.tagName==="AUDIO");addEventListener("play",(e)=>{const el=e.target;if(!isM(el))return;const s=get(el);s.since=document.visibilityState==="visible"?Date.now():0;post(el,"play",0);},true);addEventListener("pause",(e)=>{const el=e.target;if(!isM(el))return;flush(el,"pause",false);},true);addEventListener("ended",(e)=>{const el=e.target;if(!isM(el))return;flush(el,"ended",false);},true);addEventListener("seeked",(e)=>{const el=e.target;if(!isM(el))return;const s=get(el);const now=Date.now();if(now-s.seekAt<SEEK_GAP)return;s.seekAt=now;flush(el,"seek",!el.paused);},true);const flushAll=(action,keep)=>{document.querySelectorAll("video,audio").forEach((el)=>{const s=st.get(el);if(s&&s.since)flush(el,action,keep);});};setInterval(()=>{if(document.visibilityState==="visible")flushAll("heartbeat",true);},HEART);document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden")flushAll("pause",false);else document.querySelectorAll("video,audio").forEach((el)=>{if(!el.paused&&!el.ended){get(el).since=Date.now();}});});addEventListener("pagehide",()=>flushAll("pause",false));})()</script>`
