import { useState } from "react"
import { Check, ChevronRight, Copy, Laptop, MonitorSmartphone, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { change, refreshConfig, useConfig } from "@/components/settings/config"
import { toast } from "sonner"

const providers = [
  { name: "Claude (primary)", id: "Opus:ap", login: "anthropic" },
  { name: "Claude (personal)", id: "Opus:personal", login: "anthropic-personal" },
  { name: "ChatGPT", id: "GPT", login: "openai" },
]

// Only mounted in an empty, connected main chat. Reuse the host's model picker and config write path.
// A listed account is evidence of local configuration, never a successful model call.
export function FirstRun() {
  const pick = useConfig()?.picks?.threads
  const [choice, choose] = useState<string>()
  const [copied, setCopied] = useState(false)
  const [checked, setChecked] = useState(false)
  const [saving, setSaving] = useState(false)
  if (!pick) return null
  const selected = pick.options.find(o => o.id === pick.current)
  const available = providers.find(p => pick.options.some(o => o.id === p.id && o.ready !== false))
  const provider = providers.find(p => p.id === choice) ?? available ?? providers[0]
  const option = pick.options.find(o => o.id === provider.id)
  const command = "bun scripts/login.ts " + provider.login
  const configured = selected && selected.ready !== false
  const checkAccount = async () => {
    if (saving) return
    setSaving(true)
    if (await refreshConfig()) setChecked(true)
    else toast.error("Couldn’t reach the host. Check your connection and try again.")
    setSaving(false)
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
    } catch {
      toast.error("Select the command and copy it manually.")
    }
  }
  const useModel = async () => {
    if (!option || saving) return
    setSaving(true)
    try { await change(option.set) } finally { setSaving(false) }
  }
  return (
    <section aria-label="Get started" className="mx-auto my-3 sm:my-[clamp(8px,7vh,96px)] w-full max-w-lg px-1 sm:px-3">
      <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="size-2 rounded-full bg-green-500" />
        Connected to Log
      </div>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{configured ? "Start a conversation" : "Connect a model"}</h1>
      {configured ? (
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {selected.label} is selected. Send your first message below to check access. Your plan’s usage limits and charges apply.
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Sign in on the host. Connected devices share its configured models.
          </p>
          <div className="mt-5 flex rounded-lg bg-muted p-1" role="group" aria-label="Model provider">
            {providers.map(p => (
              <Button key={p.id} variant="ghost" aria-pressed={p.id === provider.id}
                className="flex-1 rounded-md aria-pressed:bg-background aria-pressed:shadow-sm"
                disabled={saving} onClick={() => { choose(p.id); setCopied(false); setChecked(false) }}>{p.name}</Button>
            ))}
          </div>
          {option && option.ready !== false ? (
            <div className="my-5">
              <p className="mb-3 text-sm">{provider.name} is configured on this host. Make it the default for threads.</p>
              <Button disabled={saving} onClick={useModel}>Use {option.label}</Button>
            </div>
          ) : (
            <div className="my-5 space-y-3">
              <p className="flex items-center gap-2 text-sm font-medium"><Laptop className="size-4" /> On the host, in the Log folder</p>
              <p className="text-sm leading-relaxed text-muted-foreground">In a second terminal, run this command and follow the sign-in prompts.</p>
              <div className="flex items-center gap-1 rounded-lg border bg-muted/40 py-1 pl-3 pr-1">
                <code className="min-w-0 flex-1 select-all break-all text-xs sm:text-sm">{command}</code>
                <Button variant="ghost" size="icon" aria-label={copied ? "Command copied" : "Copy command"} onClick={copy}>
                  {copied ? <Check /> : <Copy />}
                </Button>
              </div>
              <Button variant="outline" disabled={saving} onClick={checkAccount}><RefreshCw /> Check account</Button>
              {checked && <p role="status" className="text-sm">No usable sign-in found for {provider.name}. Finish signing in as the user running Log, then check again.</p>}
            </div>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground">For Gemini, other models and account settings, open System → Settings → Threads.</p>
        </>
      )}
      <details className="group mt-5 border-t pt-4 text-sm" onToggle={e => {
        if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: "nearest" })
      }}>
        <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
          <MonitorSmartphone className="size-4" /> Connect another device
          <ChevronRight className="ml-auto size-4 transition-transform group-open:rotate-90" />
        </summary>
        <p className="mt-3 leading-relaxed text-muted-foreground">
          Join the same private network and open the host owner’s HTTPS link. On a host using Tailscale Serve, run <code className="text-xs">tailscale serve status</code>.
        </p>
        <a className="mt-2 inline-block underline underline-offset-4" href="https://mcembalest.github.io/log/#set-up-private-access" target="_blank" rel="noreferrer">Set up private access</a>
      </details>
    </section>
  )
}
