import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ToolImages, toolImageCaption } from "@/components/ToolImages"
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

describe("ToolImages", () => {
  test("renders single image card, multi-image gallery, and overflow badge without middots", () => {
    const one = renderToStaticMarkup(
      <ToolImages
        entries={[{
          image: { callId: "c1", toolName: "read", index: 0, src: "/api/tool-image/10/0", mimeType: "image/png" },
          tool: { id: "c1", name: "read", summary: "/tmp/chart.png" },
        }]}
      />,
    )
    expect(one).toContain('data-tool-images="1"')
    expect(one).toContain("/api/tool-image/10/0")
    expect(one).toContain("chart.png")
    expect(one).not.toContain("·")

    const many = Array.from({ length: 8 }, (_, index) => ({
      image: { callId: "c2", toolName: "codemode", index, src: `/api/tool-image/20/${index}`, mimeType: "image/png" },
    }))
    const multi = renderToStaticMarkup(<ToolImages entries={many} />)
    expect(multi).toContain('data-tool-images="8"')
    expect(multi).toContain("+2")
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
})
