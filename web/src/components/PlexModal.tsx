// Plex: where the workers live. The live Workers sheet (components/Sheet): every cel, job and background run, and
// each one's Rex terminal. Opens at #plex and #plex/<cel>; the legacy #sheet, #workers and #system/workers land here
// too (lib/modals). How the workers are set up (models, accounts, limits: config Nix defines) stays in System /
// Settings, one click away from the header, so the line between the config and the live runtime is plain.
import { lazy, Suspense } from "react"
import { SlidersHorizontal } from "lucide-react"
import { Modal } from "@/components/Modal"
import { Multiplexer } from "@/components/SidebarIcon"
import { Button } from "@/components/ui/button"
import type { CelTarget } from "@/lib/cels"
import { useMobile } from "@/lib/mobile"
import { openModal } from "@/lib/modals"
import { PLEX_SUBTITLE } from "@/lib/sidebar-config"
import { names } from "@/lib/vocabulary"

const SheetViewer = lazy(() => import("@/components/Sheet"))

export function PlexModal({ cel, onClose }: { cel?: CelTarget; onClose: () => void }) {
  const mobile = useMobile()
  const config = (
    <Button
      asChild
      variant="outline"
      size="sm"
      className="h-7 shrink-0 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground"
    >
      <a
        href="#system/settings"
        data-plex-config
        title="How the workers are set up (models, accounts, limits) is config, in System / Settings"
        onClick={(e) => {
          e.preventDefault()
          openModal({ kind: "system", tab: "settings" })
        }}
      >
        <SlidersHorizontal className="size-3.5" />
        {mobile ? "Config" : "Worker config"}
      </a>
    </Button>
  )
  return (
    <Modal
      wide
      fill
      title={names.plex}
      sub={PLEX_SUBTITLE}
      icon={<Multiplexer className="size-4" />}
      lesson="workers"
      actions={config}
      onClose={onClose}
      data-modal="sheet"
      data-plex
    >
      <Suspense fallback={<div className="grid h-40 place-items-center text-xs text-muted-foreground">Loading the workers…</div>}>
        <SheetViewer target={{ cel }} onClose={onClose} embedded />
      </Suspense>
    </Modal>
  )
}
