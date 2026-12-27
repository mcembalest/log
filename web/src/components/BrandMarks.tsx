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

const REX_PATH =
  "M7 21.5L7.6 18.6L3.8 18.2L6 15.2L2.6 13.2L5.8 11.2L3.8 7.8L7.6 7.6L7.8 3.8L11 5.6C12.2 4.4 14 4 15.8 4.4C19.4 5.2 21.6 7.6 21.6 10.4C21.6 12.6 20 13.8 17.8 13.8H14.6L15.4 15.4H19C18.4 17.4 16.8 18.4 14.6 18.4C14.4 19.6 14.8 20.6 15.4 21.5ZM13.4 8.8a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0Z"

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
        stroke={mono ? "currentColor" : "#D97757"}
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
    return <path fill="currentColor" fillRule="evenodd" d={REX_PATH} />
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
