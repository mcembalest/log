import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { payerQueryName, QuotaStrip, quotaBarTone, UsageTable } from "@/components/UsageTable"
import type { Overview, PayerRow } from "@/lib/usageOverview"

describe("UsageTable helpers", () => {
  test("quotaBarTone uses Anthropic provider orange below warning thresholds", () => {
    expect(quotaBarTone(0.16)).toBe("bg-provider-anthropic")
    expect(quotaBarTone(0.74)).toBe("bg-provider-anthropic")
    expect(quotaBarTone(0.75)).toBe("bg-amber-500")
    expect(quotaBarTone(0.9)).toBe("bg-rose-500")
  })

  test("payerQueryName maps personal Gemini API and pi Helium workers to live Num views", () => {
    expect(payerQueryName("anthropic-threads")).toBe("thread-cost")
    expect(payerQueryName("anthropic-threads-personal")).toBe("thread-cost")
    expect(payerQueryName("google-api")).toBe("thread-cost")
    expect(payerQueryName("google-api-personal")).toBe("thread-cost")
    expect(payerQueryName("anthropic-cc")).toBe("cc")
    expect(payerQueryName("anthropic-cc-personal")).toBe("cc")
    expect(payerQueryName("google-helium")).toBe("pi-jobs")
    expect(payerQueryName("google-helium-personal")).toBe("pi-jobs")
    expect(payerQueryName("google-decision")).toBeUndefined()
  })
})

describe("UsageTable and QuotaStrip rendering", () => {
  test("renders Claude quota bar in Anthropic orange and UsageTable without middot chains", () => {
    const overview = {
      at: 1_700_000_000_000,
      quota: {
        anthropic: {
          windows: {
            "5h": { utilization: 0.25, resetsAt: 1_700_003_600_000 },
            "7d": { utilization: 0.16 },
          },
        },
      },
    } as unknown as Overview

    const quotaHtml = renderToStaticMarkup(<QuotaStrip overview={overview} />)
    expect(quotaHtml).toContain("bg-provider-anthropic")
    expect(quotaHtml).not.toContain("bg-viz-model")
    expect(quotaHtml).not.toContain("·")

    const payers: PayerRow[] = [
      {
        id: "google-api-personal",
        label: "Gemini API Neon",
        model: "gemini-4-neon",
        who: "Personal",
        billing: "Metered",
        harness: "pi",
        metered: true,
        fundingCategory: "credit_funded",
        turns: 12,
        tokens: { input: 10_000, output: 2_000, cacheRead: 80_000, cacheWrite: 0 },
        cacheHitRate: 0.88,
        usd: 1.25,
      },
      {
        id: "google-helium",
        label: "Gemini API Helium",
        model: "gemini-4-helium",
        who: "AP",
        billing: "Metered",
        harness: "pi",
        metered: true,
        fundingCategory: "credit_funded",
        turns: 4,
        tokens: { input: 5_000, output: 1_000, cacheRead: 0, cacheWrite: 0 },
        cacheHitRate: 0,
        usd: 0.42,
      },
    ]

    const tableHtml = renderToStaticMarkup(<UsageTable payers={payers} dayName="2026-12-29" />)
    expect(tableHtml).toContain('data-q="thread-cost"')
    expect(tableHtml).toContain('data-q="pi-jobs"')
    expect(tableHtml).toContain("Credits (val.)")
    expect(tableHtml).not.toContain("·")
  })
})
