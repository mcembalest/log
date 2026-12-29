// Reusable sandboxed iframe for HTML/React/SVG artifacts that stays synced with Log's root visual identity
// and dark/light theme in-place via postMessage without reloading the frame.
import { useEffect, useRef } from "react"
import { useLogLayout } from "@/lib/use-log-layout"
import { syncFrameVisual, useVisualIdentity } from "@/lib/visual"

type Props = {
  title: string
  srcDoc: string
  className?: string
  dataArtifactFrame?: boolean
  tabIndex?: number
  ariaHidden?: boolean
}

export function VisualArtifactFrame({ title, srcDoc, className, dataArtifactFrame, tabIndex, ariaHidden }: Props) {
  const ref = useRef<HTMLIFrameElement>(null)
  const visual = useVisualIdentity()
  const layout = useLogLayout()

  useEffect(() => {
    const push = () => {
      const dark = document.documentElement.classList.contains("dark")
      syncFrameVisual(ref.current, visual, dark, layout)
    }
    push()
    const obs = new MutationObserver(push)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    const el = ref.current
    el?.addEventListener("load", push)
    return () => {
      obs.disconnect()
      el?.removeEventListener("load", push)
    }
  }, [visual, layout, srcDoc])

  return (
    <iframe
      ref={ref}
      {...(dataArtifactFrame ? { "data-artifact-frame": "" } : {})}
      title={title}
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      tabIndex={tabIndex}
      aria-hidden={ariaHidden || undefined}
      className={className}
    />
  )
}
