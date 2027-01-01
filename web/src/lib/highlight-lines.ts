// Splits highlight.js HTML into self-contained per-line HTML strings by closing and reopening
// open <span ...> tags across line breaks (so multiline strings and comments highlight cleanly per row).
export function splitHighlightedLines(html: string): string[] {
  const rawLines = html.split("\n")
  const out: string[] = []
  const stack: string[] = []
  const tagRe = /<\/?span\b[^>]*>/g
  for (const line of rawLines) {
    const prefix = stack.join("")
    let m: RegExpExecArray | null
    tagRe.lastIndex = 0
    while ((m = tagRe.exec(line)) !== null) {
      if (m[0].startsWith("</")) stack.pop()
      else stack.push(m[0])
    }
    const suffix = "</span>".repeat(stack.length)
    out.push(prefix + line + suffix)
  }
  return out
}
