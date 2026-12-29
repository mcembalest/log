import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { MAX_INLINE_IMAGES, ToolImages, toolImageCaption, toolImageUrlWithRetry } from "@/components/ToolImages"
import { TraceTurn } from "@/components/Trace"
import type { Message, Tool, ToolImage } from "@/lib/chat-types"

describe("toolImageCaption", () => {
  test("prefers explicit label, then path basename from tool summary, then toolName", () => {
    const img: ToolImage = { callId: "c1", toolName: "read", index: 0, src: "/api/tool-image/10/0", mimeType: "image/png" }
    const readTool: Tool = { id: "c1", name: "read", summary: "/tmp/pw-queue-steer/main-390-dark.png" }
    expect(toolImageCaption({ ...img, label: "Mobile dark shot" }, readTool)).toBe("Mobile dark shot")
    expect(toolImageCaption(img, readTool)).toBe("main-390-dark.png")
    expect(toolImageCaption({ ...img, toolName: "codemode" }, { id: "c2", name: "codemode", summary: "await models.generateImages(...)" })).toBe("codemode")
  })
})

describe("toolImageUrlWithRetry", () => {
  test("keeps initial URL clean for immutable cache and appends ?r= / &r= only on retries", () => {
    expect(toolImageUrlWithRetry("/api/tool-image/449177/0", 0)).toBe("/api/tool-image/449177/0")
    expect(toolImageUrlWithRetry("/api/tool-image/449177/0", 1)).toBe("/api/tool-image/449177/0?r=1")
    expect(toolImageUrlWithRetry("/api/tool-image/449177/0?v=1", 3)).toBe("/api/tool-image/449177/0?v=1&r=3")
  })
})

describe("ToolImages", () => {
  test("renders single image card, horizontal wrapping rows for 11-frame sequences, and overflow badge past MAX_INLINE_IMAGES", () => {
    const one = renderToStaticMarkup(
      <ToolImages
        entries={[{
          image: { callId: "c1", toolName: "read", index: 0, src: "/api/tool-image/10/0", mimeType: "image/png" },
          tool: { id: "c1", name: "read", summary: "/tmp/chart.png" },
        }]}
      />,
    )
    expect(one).toContain('data-tool-images="1"')
    expect(one).toContain('data-tool-images-layout="single"')
    expect(one).toContain("/api/tool-image/10/0")
    expect(one).toContain("chart.png")
    expect(one).not.toContain("·")

    const eleven = Array.from({ length: 11 }, (_, index) => ({
      image: { callId: `r${index}`, toolName: "read", index: 0, src: `/api/tool-image/${449177 + index}/0`, mimeType: "image/jpeg" },
      tool: { id: `r${index}`, name: "read", summary: `/tmp/frame-${index + 1}.jpg` },
    }))
    const rowHtml = renderToStaticMarkup(<ToolImages entries={eleven} />)
    expect(rowHtml).toContain('data-tool-images="11"')
    expect(rowHtml).toContain('data-tool-images-layout="row-wrap"')
    expect(rowHtml).toContain("flex-wrap")
    expect(rowHtml).toContain("frame-11.jpg")
    expect(rowHtml).not.toContain("+")
    expect(rowHtml).not.toContain("·")

    const many = Array.from({ length: MAX_INLINE_IMAGES + 3 }, (_, index) => ({
      image: { callId: "c2", toolName: "codemode", index, src: `/api/tool-image/20/${index}`, mimeType: "image/png" },
    }))
    const multi = renderToStaticMarkup(<ToolImages entries={many} />)
    expect(multi).toContain(`data-tool-images="${MAX_INLINE_IMAGES + 3}"`)
    expect(multi).toContain("+3")
    expect(multi).not.toContain("·")
  })
})

describe("TraceTurn inline toolImages", () => {
  test("attaches toolImages to matching tool step and renders orphan toolImages on the spine", () => {
    const messages: Message[] = [
      {
        id: 100,
        role: "assistant",
        text: "",
        tools: [{ id: "call_read_1", name: "read", summary: "/tmp/screenshots/mobile.png" }],
        parts: [{ k: "think", text: "Inspecting mobile screenshot" }, { k: "tool", i: 0 }],
      },
      {
        id: 101,
        role: "assistant",
        text: "",
        tools: [],
        toolImages: [
          { callId: "call_read_1", toolName: "read", index: 0, src: "/api/tool-image/101/0", mimeType: "image/png" },
          { callId: "call_orphan", toolName: "codemode", index: 0, src: "/api/tool-image/101/1", mimeType: "image/webp" },
        ],
      },
    ]
    const html = renderToStaticMarkup(<TraceTurn messages={messages} />)
    expect(html).toContain("/api/tool-image/101/0")
    expect(html).toContain("mobile.png")
    expect(html).toContain("/api/tool-image/101/1")
    expect(html).toContain("codemode")
  })

  test("coalesces consecutive image-reading tool steps into one horizontal wrapping thumbnail row", () => {
    const messages: Message[] = [
      {
        id: 200,
        role: "assistant",
        text: "",
        tools: [
          { id: "c1", name: "read", summary: "/tmp/frames/f01.jpg" },
          { id: "c2", name: "read", summary: "/tmp/frames/f02.jpg" },
          { id: "c3", name: "read", summary: "/tmp/frames/f03.jpg" },
          { id: "c4", name: "read", summary: "/tmp/frames/f04.jpg" },
          { id: "c5", name: "bash", summary: "ls /tmp/frames" },
        ],
        parts: [
          { k: "think", text: "Reading frame sequence" },
          { k: "tool", i: 0 },
          { k: "tool", i: 1 },
          { k: "tool", i: 2 },
          { k: "tool", i: 3 },
          { k: "tool", i: 4 },
        ],
        toolImages: [
          { callId: "c1", toolName: "read", index: 0, src: "/api/tool-image/201/0", mimeType: "image/jpeg" },
          { callId: "c2", toolName: "read", index: 0, src: "/api/tool-image/202/0", mimeType: "image/jpeg" },
          { callId: "c3", toolName: "read", index: 0, src: "/api/tool-image/203/0", mimeType: "image/jpeg" },
          { callId: "c4", toolName: "read", index: 0, src: "/api/tool-image/204/0", mimeType: "image/jpeg" },
        ],
      },
    ]
    const html = renderToStaticMarkup(<TraceTurn messages={messages} />)
    expect(html).toContain('data-trace-image-sequence="4"')
    expect(html).toContain('data-tool-images="4"')
    expect(html).toContain('data-tool-images-layout="row-wrap"')
    expect(html).toContain("4 images")
    expect(html).toContain("f01.jpg")
    expect(html).toContain("f04.jpg")
    // Non-image bash step stays separate
    expect(html).toContain('data-tool-pill="bash"')
    // Only one ToolImages gallery rendered for the 4 consecutive reads
    expect((html.match(/data-tool-images=/g) ?? []).length).toBe(1)
  })
})
