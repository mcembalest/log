// Shared chat transcript & tool types (extracted from App.tsx to eliminate circular component imports).
export type Tool = {
  id?: string
  name: string
  summary: string
  artifact?: { action?: string; id?: number | string; text?: string; call: string }
}

export type ToolCall = {
  id: string
  name: string
  arguments: Record<string, unknown>
  result?: {
    isError: boolean
    durationMs?: number
    content: ({ type: "text"; text: string } | { type: "image"; src: string })[]
  }
}

export type ReplyTo = { id: number; author: "log" | "me" | "event"; excerpt: string }

export type Queued = {
  id: string | number
  mode: "steer" | "followUp"
  text: string
  replyTo?: ReplyTo
  event?: boolean
  by?: string
  images?: string[]
}

export type Part = { k: "think"; text: string } | { k: "text"; text: string } | { k: "tool"; i: number }

export type ToolImage = {
  callId?: string
  toolName?: string
  index: number
  src: string
  mimeType?: string
  label?: string
}

export type Message = {
  id: number
  role: "user" | "assistant" | "event" | "third"
  text: string
  at?: number
  from?: string
  by?: string
  tools?: Tool[]
  toolImages?: ToolImage[]
  stopped?: boolean
  error?: string
  replyTo?: ReplyTo
  images?: string[]
  cost?: number
  parts?: Part[]
}
