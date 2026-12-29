// Shared 24x24 pure-SVG product marks aligned with web/src/components/teach/thread-map.svg
// and native Topos / Mesh / Organigram / Timeline surfaces.
// Product names (ChatGPT, Claude, Log, Rex, Chrome) stay strictly separate from personal
// grant IDs, accounts, and human principals.
import { useId } from "react"
import { inferClientBrand, type BrandMarkName, type InferredClientBrand } from "@/components/explorer/visual-grammar"

export { inferClientBrand, type BrandMarkName, type InferredClientBrand }

const MARK_TITLES: Record<BrandMarkName, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  log: "Log",
  rex: "Rex",
  chrome: "Chrome (web UI)",
  tailscale: "Tailscale (private mesh)",
  user: "User",
}

const CLAUDE_PATH =
  "M12 12V2.5M12 12L16.6 4M12 12L20.2 7.2M12 12H21.5M12 12L19.8 16.6M12 12L16.8 20.2M12 12V21M12 12L7.3 20M12 12L3.8 16.7M12 12H2.5M12 12L4.3 7.5M12 12L7.2 3.8"

const CHATGPT_PATH =
  "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"

// Official Rex app icon by Superlogical (https://www.superlogical.com/Icon@2x.webp, 128x128 WebP).
const REX_ICON_DATA_URI =
  "data:image/webp;base64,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"

// Monochrome silhouette matching the official Superlogical Rex dino head (rounded snout, 5 soft crests, oval eye, smile).
const REX_MONO_PATH =
  "M10.4 20.2C8.1 20.2 6.6 18.8 6.1 17.1C5.0 16.9 4.5 16.0 5.1 15.1C5.4 14.6 5.5 14.1 5.1 13.7C4.0 13.1 3.8 12.0 4.8 11.4C5.4 11.0 5.6 10.3 5.1 9.6C4.1 8.8 4.2 7.6 5.5 7.4C6.3 7.3 6.7 6.7 6.5 5.9C6.2 4.8 7.0 4.1 8.1 4.6C8.8 4.9 9.4 4.6 9.6 3.7C9.9 2.7 10.9 2.7 11.5 3.6L12.0 4.3C14.7 3.7 17.9 4.7 19.6 7.1C21.1 9.2 20.6 12.2 18.1 14.0C17.1 14.7 15.9 15.1 14.8 15.3L11.2 15.9L14.5 16.7C14.0 18.9 12.4 20.2 10.4 20.2ZM10.4 10.7a1.15 1.55 0 1 0 0 3.1a1.15 1.55 0 1 0 0-3.1Z"

function MarkGlyph({
  name,
  mono,
  gradId,
}: {
  name: BrandMarkName
  mono: boolean
  gradId: string
}) {
  if (name === "claude") {
    return (
      <path
        fill="none"
        stroke={mono ? "currentColor" : "var(--provider-anthropic, #D97757)"}
        strokeWidth={2}
        strokeLinecap="round"
        d={CLAUDE_PATH}
      />
    )
  }
  if (name === "chatgpt") {
    return <path fill="currentColor" d={CHATGPT_PATH} />
  }
  if (name === "rex") {
    if (mono) {
      return <path fill="currentColor" fillRule="evenodd" d={REX_MONO_PATH} />
    }
    return <image href={REX_ICON_DATA_URI} x={0} y={0} width={24} height={24} preserveAspectRatio="xMidYMid meet" />
  }
  if (name === "tailscale") {
    // Clean 3x3 Tailscale private-mesh dot grid (center row + center column emphasized).
    const dots: [number, number, number][] = [
      [5.5, 5.5, 0.32], [12, 5.5, 0.32], [18.5, 5.5, 0.32],
      [5.5, 12, 1], [12, 12, 1], [18.5, 12, 1],
      [5.5, 18.5, 0.32], [12, 18.5, 1], [18.5, 18.5, 0.32],
    ]
    return (
      <g fill="currentColor">
        {dots.map(([cx, cy, op], i) => (
          <circle key={i} cx={cx} cy={cy} r={2.2} opacity={op} />
        ))}
      </g>
    )
  }
  if (name === "user") {
    return (
      <g fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round">
        <circle cx={12} cy={7.5} r={3.6} />
        <path d="M5.2 20.5c.8-3.8 3.3-5.6 6.8-5.6s6 1.8 6.8 5.6" />
      </g>
    )
  }
  if (name === "chrome") {
    if (mono) {
      return (
        <g fill="none" stroke="currentColor" strokeWidth={1.7}>
          <circle cx={12} cy={12} r={9.2} />
          <circle cx={12} cy={12} r={4} />
          <path d="M12 8H20.6M8.5 14L4.2 6.8M15.5 14L11.2 21.1" />
        </g>
      )
    }
    return (
      <g>
        <path fill="#EA4335" d="M3.34 7A10 10 0 0 1 20.66 7H12A5 5 0 0 0 7.67 14.5Z" />
        <path fill="#FBBC04" d="M20.66 7A10 10 0 0 1 12 22L16.33 14.5A5 5 0 0 0 12 7Z" />
        <path fill="#34A853" d="M12 22A10 10 0 0 1 3.34 7L7.67 14.5A5 5 0 0 0 16.33 14.5Z" />
        <circle cx={12} cy={12} r={5} fill="#ffffff" />
        <circle cx={12} cy={12} r={4} fill="#4285F4" />
      </g>
    )
  }
  // Log mark: monochrome simplified geometry below 20px, native web/public/log.svg geometry at >=20px.
  if (mono) {
    return (
      <g transform="scale(0.375)">
        <path
          d="M8 18 L31.08 18 L33.08 32 L35.08 18 L43.13 18 L45.13 32 L47.13 18 L52.00 18 L54.00 32 L56.00 18 L57 18 Q62 18 62 23 V41 Q62 46 57 46 L8 46 A6 14 0 0 0 8 18 Z"
          fill="currentColor"
        />
        <ellipse cx={8} cy={32} rx={4.4} ry={12.4} fill="none" stroke="currentColor" strokeWidth={3.2} />
        <ellipse cx={8} cy={32} rx={1.8} ry={3} fill="currentColor" />
      </g>
    )
  }
  return (
    <g transform="scale(0.375)">
      <defs>
        <radialGradient id={gradId} cx="0.5" cy="0.5" r="0.55">
          <stop offset="0" stopColor="#f6dcae" />
          <stop offset="1" stopColor="#d9a466" />
        </radialGradient>
      </defs>
      <circle cx={32} cy={32} r={32} fill="#f4e8d4" />
      <g transform="translate(32 32) rotate(-10) scale(1.04) translate(-32.5 -33)">
        <path d="M13 23 H54 Q58 23 58 29 V37 Q58 43 54 43 H13 Z" fill="#5e3a22" />
        <path d="M21 28.5 H51" stroke="#3f2616" strokeWidth={0.9} strokeLinecap="round" opacity={0.7} />
        <path d="M24 33 H47" stroke="#3f2616" strokeWidth={0.9} strokeLinecap="round" opacity={0.7} />
        <path d="M27 37.5 H43" stroke="#3f2616" strokeWidth={0.9} strokeLinecap="round" opacity={0.7} />
        <path d="M20.40 23 L21.50 32.00 L22.60 23 Z" fill="#f0cf98" />
        <path d="M29.88 23 L30.98 27.50 L32.08 23 Z" fill="#f0cf98" />
        <path d="M35.43 23 L36.53 27.50 L37.63 23 Z" fill="#f0cf98" />
        <path d="M39.36 23 L40.46 27.50 L41.56 23 Z" fill="#f0cf98" />
        <path d="M42.42 23 L43.52 29.50 L44.62 23 Z" fill="#f0cf98" />
        <path d="M44.91 23 L46.01 27.50 L47.11 23 Z" fill="#f0cf98" />
        <path d="M47.02 23 L48.12 27.50 L49.22 23 Z" fill="#f0cf98" />
        <path d="M48.85 23 L49.95 27.50 L51.05 23 Z" fill="#f0cf98" />
        <path d="M50.46 23 L51.56 27.50 L52.66 23 Z" fill="#f0cf98" />
        <path d="M51.90 23 L53.00 32.00 L54.10 23 Z" fill="#f0cf98" />
        <ellipse cx={13} cy={33} rx={6.2} ry={10} fill={`url(#${gradId})`} stroke="#5e3a22" strokeWidth={1.6} />
        <ellipse cx={12.7} cy={33.4} rx={1.92} ry={3.2} fill="none" stroke="#a8693a" strokeWidth={1} />
        <ellipse cx={12.7} cy={33.4} rx={3.72} ry={6.2} fill="none" stroke="#a8693a" strokeWidth={1} />
        <ellipse cx={12.7} cy={33.4} rx={0.8} ry={1.2} fill="#8a5530" />
      </g>
    </g>
  )
}

/** Standalone SVG mark for HTML surfaces (badges, headers, inspectors, mobile sheets). */
export function BrandMark({
  name,
  size = 20,
  mono = false,
  standalone = false,
  className,
}: {
  name: BrandMarkName
  size?: number
  mono?: boolean
  standalone?: boolean
  className?: string
}) {
  const gradId = useId()
  const useMono = mono || (name === "log" && size < 20)
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={className}
      aria-hidden={standalone ? undefined : true}
      role={standalone ? "img" : undefined}
    >
      {standalone && <title>{MARK_TITLES[name]}</title>}
      <MarkGlyph name={name} mono={useMono} gradId={gradId} />
    </svg>
  )
}

/** Inline `<g>` mark for embedding inside a parent SVG canvas at `(x, y)` with width/height `size`. */
export function BrandMarkSvg({
  name,
  x,
  y,
  size = 20,
  mono = false,
  color,
}: {
  name: BrandMarkName
  x: number
  y: number
  size?: number
  mono?: boolean
  color?: string
}) {
  const gradId = useId()
  const useMono = mono || (name === "log" && size < 20)
  const scale = size / 24
  return (
    <g
      transform={`translate(${x}, ${y}) scale(${scale})`}
      style={color ? { color } : undefined}
      aria-hidden="true"
    >
      <MarkGlyph name={name} mono={useMono} gradId={gradId} />
    </g>
  )
}
