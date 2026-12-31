// More of How Log works' parts (the rules every part keeps are in ./parts.ts): the two journeys that change Log or
// leave it, a change going live and a reader's note coming back, and Usage's.
import type { Part } from "./parts.ts"

export const MORE: Part[] = [
  // ---- A change to Log ----
  {
    id: "log/commit",
    name: "git commit",
    sub: "a thread commits its own change",
    lines: ["The thread that made a change commits it with explicit paths; the hook refuses a loose top-level file, a growing file over 1000 lines, a backstory comment, or a failing check."],
    links: [{ file: "scripts/precommit.ts", sym: "BACKSTORY", does: "the hook's refusals" }],
  },
  {
    id: "log/deploy",
    name: "deploy.ts",
    sub: "the commit goes live, or rolls back",
    lines: ["The deployment script stages a release, restarts the server and checks the running version. If verification fails, it attempts to restore the previous release.", "Uncommitted edits never go live."],
    links: [{ file: "scripts/deploy.ts", sym: "finishPromotion", does: "health or roll back" }],
  },
  {
    id: "log/watchdog",
    name: "watchdog",
    sub: "every minute",
    lines: [
      "It asks /api/health each minute and pushes the user after two misses, and beats to a dead-man on Cloudflare that pushes them when the mini itself goes quiet for 15 minutes.",
      "The device custodian reads host pressure, reaps verified orphaned test runners, and reports worktrees or contained folders gone a week stale; only with the operator's custodian.scheduledTidy opt-in (off by default) does it run rexcel tidy's passes, at most daily, while Log is healthy and the host nominal. Scratch is only reported.",
    ],
    links: [{ file: "server/watchdog.ts", sym: "push", does: "the push" }, { file: "deadman/worker.ts", sym: "LATE", does: "the dead-man" }, { file: "server/custodian.ts", sym: "reapCustodian", does: "orphan reaper & host vitals" }],
  },

  // ---- A reader's note ----
  {
    id: "artifacts/share",
    name: "a share",
    sub: "a page others can read",
    lines: ["Share a chosen version of a Log file through a private Cloudflare Pages site. Readers use an email code or a key link."],
    links: [{ file: "server/integrations.ts", sym: "sharingSettings", does: "optional sharing plugin settings" }, { file: "server/optional.ts", sym: "shareLine", does: "active share summary line" }],
  },
  {
    id: "artifacts/reader-note",
    name: "a reader's note",
    sub: "on a block of the page",
    lines: ["A reader’s note waits in Cloudflare KV until Log checks for it. It then appears in the file’s thread as a [feedback] entry."],
    links: [{ file: "usage/feedback.ts", sym: "line", does: "formats the note" }, { file: "usage/feedback.ts", sym: "startFeedback", does: "delivers it" }],
  },
  {
    id: "artifacts/resolve",
    name: "under its block",
    sub: "Resolve, Reopen",
    lines: ["In Log's view each note sits under the block it is about, following the block through rewrites, with Resolve and Reopen."],
    links: [{ file: "web/src/components/DocNotes.tsx", sym: "DocNotes", does: "notes under blocks" }],
  },

  // ---- Usage ----
  {
    id: "usage/view",
    name: "Usage",
    sub: "Today · Health · Lifetime · Workers",
    lines: ["Today separates plan equivalents and metered spend by payer. Select an hour to see its minutes. Health shows cache reads, writes and thread context.", "Lifetime, a toggle away, is every week, day or hour since the first message, with the moments that explain the jumps. Workers compares models, outcomes, time, tokens and cost per job."],
    links: [{ file: "web/src/components/CostExplorer.tsx", sym: "CostModal", does: "the window" }, { file: "usage/overview.ts", sym: "createOverview", does: "Today and Health" }, { file: "usage/costhistory.ts", sym: "dailyCost", does: "its numbers" }, { file: "usage/congestion.ts", sym: "readCongestion", does: "per-owner queues and blockers" }, { file: "usage/shadow-routing.ts", sym: "buildShadowRoutingSnapshot", does: "shadow-only routing plans and four-way funding clarity" }, { part: "usage/causes" }, { part: "usage/pills" }, { part: "usage/gate" }, { file: "usage/reactions.ts", sym: "react", does: "a thread past a Usage line gets the reaction as mail, measured again 7 days on" }],
  },
  {
    id: "usage/causes",
    name: "each dollar's cause",
    lines: ["Output and input, cache reads, and cache writes for a new turn, after an idle hour, or after a compaction."],
    links: [{ file: "usage/costhistory.ts", sym: "CAUSES", does: "the causes" }],
  },
  {
    id: "usage/pills",
    name: "cost pills",
    sub: "only where the user goes looking",
    lines: ["Every job, todo, file and folder has one cost, shown as ¢ to $$$$ in a preview or Info, never in a default list; ! at $100 shows anywhere until acknowledged."],
    links: [{ file: "usage/cost-items.ts", sym: "costItems", does: "one cost per item" }, { file: "web/src/components/CostPill.tsx", sym: "CostPill", does: "the pill" }],
  },
  {
    id: "usage/gate",
    name: "Still worth it?",
    sub: "a todo's first $100",
    lines: ["The first time a todo's work reaches $100, or its cap, the server opens a gate: Keep going, Cap at $N, or Stop. The $100 one opens once."],
    links: [{ file: "usage/cost-items.ts", sym: "costGates", does: "opens it" }, { file: "usage/cost-items.ts", sym: "COST_GATE", does: "its question" }, { part: "todos/holds" }],
  },
  {
    id: "usage/thread",
    name: "the Usage thread",
    sub: "tracks, balances, refactors",
    lines: ["Every number is a named view (usage/views.sql) served at /api/q, its rows a tap away; the Usage thread owns cost, bottleneck concentration, traffic balancing, and refactoring PRs.", "At 06:00 each thread past a rule's line gets that rule's reaction by mail (structural cache, mail, hub-concentration, and Copy: waste alerts route to Usage itself); a week later the same measure is taken again."],
    links: [{ file: "usage/flow.ts", does: "the daily flow reading and its triggers" }, { file: "usage/qcache.ts", sym: "qCached", does: "caches /api/q (today 60 s, past days 1 h)" }, { file: "usage/reactions.ts", sym: "usageOwner", does: "routes structural reactions to Usage instead of the coordinating folder" }, { file: "usage/moments-review.ts", sym: "evaluateMomentsReview", does: "checks daily and weekly freshness of named timeline moments" }, { file: "usage/fkit-promote.ts", sym: "rankPromotionCandidates", does: "ranks repeated bash and codemode clusters for fkit promotion" }, { memo: "~/Artifacts/Log/Usage.md" }],
  },
  {
    id: "usage/calls",
    name: "every thread",
    sub: "each call counted where it is made",
    lines: ["Each model call, in the main chat or any thread, a turn or a compaction, leaves its tokens, and its cost if metered, on its entry, and a span in telemetry.sqlite."],
    links: [{ part: "usage/billing" }, { part: "usage/each-call" }],
  },
  {
    id: "usage/billing",
    name: "dollars or quota",
    sub: "how a harness bills",
    lines: ["Each harness declares how a turn bills: metered calls cost dollars; quota turns count against a plan, so no $0 is ever shown for one."],
    links: [{ file: "harness/harness.ts", sym: "billing", does: "metered unless a harness says otherwise" }, { file: "web/src/components/Telemetry.tsx", sym: "metered", does: "cost shown only when metered" }],
  },
  {
    id: "usage/thread-reads",
    name: "reads all four",
    lines: ["Views read entries, spans, Claude Code's calls (cc-call, cc-otel) and job records by hour, cause, thread and source, each answering ?thread=, ?todo= and a window.", "A job record lists its sessions, which ties each Claude Code call to the job it served."],
    links: [{ part: "usage/thread" }, { file: "usage/flow.ts", sym: "triggers", does: "the 06:00 flow reading, and what wakes the thread" }],
  },
  {
    id: "usage/each-call",
    name: "tokens, cost",
    lines: ["Every pi.assistant entry carries its call's tokens and cost, back to log's first message."],
    links: [{ file: "usage/costhistory.ts", sym: "readAll", does: "reads them" }],
  },
  {
    id: "usage/claude-code",
    name: "Claude Code",
    sub: "workers' and the user's sessions",
    lines: ["Counted from its own session logs, every session on the Mac, each message once, priced from the published table; added into the day's one total, with its own time on the model and in tools.", "The user's laptops send theirs over OpenTelemetry: each model and tool call, never its text."],
    links: [{ file: "usage/claudecode.ts", sym: "claudeCodeCalls", does: "reads and indexes the sessions" }, { file: "usage/claudecode.ts", sym: "PRICES", does: "the prices" }, { file: "usage/otel.ts", sym: "handleOtel", does: "POST /v1/logs from the laptops" }],
  },
  {
    id: "usage/max",
    name: "User",
    sub: "opens and taps",
    lines: ["What you open and tap, and for how long, never what you type; previews and scripts are left out."],
    links: [{ file: "usage/use-api.ts", sym: "handleUse", does: "POST /api/use" }],
  },
  {
    id: "usage/entries",
    name: "entries",
    sub: "pi.assistant",
    lines: ["Each model turn's entry, with its tokens and cost."],
    links: [{ part: "log/entries" }],
  },
  {
    id: "usage/telemetry",
    name: "telemetry.sqlite",
    sub: "a file beside log.sqlite",
    lines: ["Every request as a span, ids and numbers only, never prompt or answer text, kept 90 days: how a turn's time splits between model and tools."],
    links: [{ file: "usage/telemetry.ts", sym: "RETENTION_MS", does: "90 days" }, { file: "usage/telemetry.ts", sym: "openTelemetry", does: "the recorder" }],
  },
  {
    id: "usage/cc-call",
    name: "cc-call",
    sub: "log_state, each Claude Code call",
    lines: ["Claude Code deletes its logs after 30 days, so each call is kept here once read, with the file it came from in cc-file."],
    links: [{ file: "usage/claudecode.ts", sym: "claudeCodeCalls", does: "keeps its own index" }],
  },
  {
    id: "usage/cc-otel",
    name: "cc-otel",
    sub: "log_state, each laptop call",
    lines: ["Claude Code on the user's laptops posts its own model and tool calls to log.server over OTLP; never prompts or code, only model, cost, tokens and time.", "Shown beside the day's total, never in it: the laptops run on AP's key."],
    links: [{ file: "usage/otel.ts", sym: "handleOtel", does: "takes the export" }, { file: "web/src/components/CostToday.tsx", sym: "useLaptops", does: "the laptops line" }],
  },
  {
    id: "usage/use",
    name: "use",
    sub: "log_state",
    lines: ["One line per open, tap, or media watch event (video/audio playback across FileViewer, garments, live blocks and files), read by Usage to see what is used and watched."],
    links: [{ file: "usage/use-api.ts", sym: "handleUse", does: "appends each event" }, { file: "web/src/lib/media-use.ts", sym: "normalizeMediaTarget", does: "normalizes media playback targets and observes embedded players" }, { part: "ui/use" }],
  },
  // ---- The background services ----
  {
    id: "services/launchd",
    name: "service manager",
    sub: "keeps services running",
    lines: ["Each configured service is managed by the host service manager (for example launchd on macOS), kept alive and restarted when it exits; the watchdog runs on a 60 s interval.", "Log reads service status, pid, uptime, ports and health live, and journals changes to services.jsonl."],
    links: [{ file: "server/services.ts", sym: "services", does: "GET /api/services" }, { file: "server/services.ts", sym: "sample", does: "the change journal" }],
  },
  {
    id: "services/tailnet",
    name: "private proxy",
    sub: "remote access",
    lines: ["Optional private reverse proxy (such as Tailscale Serve) routing the app origin to log.server and untrusted frames to the isolated embed origin."],
    links: [{ file: "server/origin.ts", sym: "webOrigins", does: "trusted web origins" }],
  },
  {
    id: "services/embed",
    name: "embed origin",
    sub: "isolated frames",
    lines: ["A separate origin (:4748 locally) serving rendered file frames and active media files so untrusted HTML runs without access to the app's origin or cookies."],
    links: [{ file: "server/origin.ts", sym: "embedServe", does: "embed server handler" }],
  },
]
