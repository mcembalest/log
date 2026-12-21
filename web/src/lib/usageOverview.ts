// Shared client hook and types for GET /api/usage/overview?day=YYYY-MM-DD (usage/overview.ts).
import { useEffect, useState } from "react"

export type Tok = { input: number; cacheRead: number; cacheWrite: number; output: number }

export type PayerRow = {
  id: string
  label: string
  model: string
  who: string
  billing: string
  harness: string
  metered: boolean
  turns: number
  tokens: Tok
  usd: number
  cacheHitRate: number
}

export type HourRow = {
  hour: number
  start: number
  anthropic: number
  claudeCode: number
  geminiApi: number
  geminiPro: number
  cacheRead: number
  cacheWrite: number
  io: number
  tokens: number
  calls: number
}

export type ThreadRow = {
  id: number
  title: string
  calls: number
  usd: number
  avgContext: number
  cacheHitRate: number
  coldUsd: number
  busts: number
}

export type ReactionRow = {
  key: string
  rule: string
  thread: number
  title: string
  at: number
  value: number
  after?: number
  line: string
  reaction: string
}

export type Overview = {
  at: number
  day: string
  isToday: boolean
  from: number
  to: number
  summary: {
    totalUsd: number
    planEquivUsd: number
    meteredUsd: number
    yesterdayTotalUsd: number
    cacheHitRate: number
    calls: number
    tokens: Tok
    laptops: { usd: number; ap: number; mbp: number; other: number; calls: number }
  }
  quota: {
    anthropic?: {
      windows?: Record<"5h" | "7d" | "overage", { utilization?: number; status?: string; resetsAt?: number }>
      overageInUse?: boolean
    } | null
    agy?: {
      lastExhaustion?: { plan: string; at: number; resetsAt?: number }
      plans?: { pro?: { tokens: Tok; turns: number } }
    } | null
  }
  payers: PayerRow[]
  hourly: HourRow[]
  threads: ThreadRow[]
  health: {
    windowDays: number
    totalUsd: number
    calls: number
    cacheHitRate: number
    anatomy: {
      cacheWriteColdUsd: number
      cacheWriteBustUsd: number
      cacheWriteTurnUsd: number
      cacheReadUsd: number
      outputUsd: number
      inputUsd: number
      bustCount: number
      coldCount: number
    }
    threads: ThreadRow[]
    decisions: {
      recall: { runs: number; filtered: number; poolTotal: number; keptTotal: number; avgClsMs: number; cost: number }
      mail: { total: number; deferred: number; delivered: number; cost: number }
    }
    reactions: ReactionRow[]
  }
}

// Keep the last loaded overview visible while switching days so the view never flashes blank.
export function useOverview(day?: string) {
  const [state, setState] = useState<{ key: string; data: Overview | null; loading: boolean }>({ key: "", data: null, loading: true })
  const key = day ?? ""
  useEffect(() => {
    let gone = false
    const url = key ? `/api/usage/overview?day=${encodeURIComponent(key)}` : "/api/usage/overview"
    const load = () =>
      fetch(url)
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (d) => !gone && setState({ key, data: d, loading: false }),
          () => !gone && setState((s) => ({ ...s, key, loading: false })),
        )
    setState((s) => ({ ...s, loading: true }))
    load()
    const timer = setInterval(load, 30_000)
    return () => {
      gone = true
      clearInterval(timer)
    }
  }, [key])
  return state
}
