// Micromark / remark extension for unambiguous LaTeX delimiters: \(...\) (inline) and \[...\] (display).
// Paired with remarkMath({ singleDollarTextMath: false }) so $$...$$ works and single $ stays plain text (e.g. currency).
// Runs inside micromark's tokenizer, so code fences, inline code spans, and \\ escapes follow CommonMark natively.
import type { Extension, State, Tokenizer } from "micromark-util-types"
import type { Extension as FromMarkdownExtension } from "mdast-util-from-markdown"
import type { Processor } from "unified"

const BACKSLASH = 92 // \
const LPAREN = 40    // (
const RPAREN = 41    // )
const LBRACK = 91    // [
const RBRACK = 93    // ]
const SPACE = 32
const TAB = 9

// Tokenize `\( ... \)` or `\[ ... \]` in text or flow position. Returns nok if unclosed so CommonMark handles `\` normally.
function bracketTokenizer(openChar: number, closeChar: number, outer: string, dataType: string, flow = false): Tokenizer {
  return function tokenize(effects, ok, nok) {
    let seen = false
    let indent = 0
    let dataOpen = false

    const start: State = (code) => {
      if (flow && (code === SPACE || code === TAB) && indent < 3) {
        indent++
        effects.consume(code)
        return start
      }
      if (code !== BACKSLASH) return nok(code)
      effects.enter(outer as any)
      effects.enter("latexMathMarker" as any)
      effects.consume(code)
      return afterOpenSlash
    }

    const afterOpenSlash: State = (code) => {
      if (code !== openChar) return nok(code)
      effects.consume(code)
      effects.exit("latexMathMarker" as any)
      return body
    }

    const body: State = (code) => {
      if (code === null) return nok(code)
      if (code === BACKSLASH) {
        if (dataOpen) {
          effects.exit(dataType as any)
          dataOpen = false
        }
        return effects.check({ tokenize: closeDelimiter }, afterClose, literalBackslash)(code)
      }
      if (!dataOpen) {
        effects.enter(dataType as any)
        dataOpen = true
      }
      seen = true
      effects.consume(code)
      return body
    }

    const literalBackslash: State = (code) => {
      effects.enter(dataType as any)
      dataOpen = true
      seen = true
      effects.consume(code)
      return afterBodySlash
    }

    // Consume the character after `\` (e.g. `\\`, `\to`, `\{`) as part of the same data run so `\\)` isn't misread as `\)`.
    const afterBodySlash: State = (code) => {
      if (code === null) return nok(code)
      effects.consume(code)
      return body
    }

    const closeDelimiter: Tokenizer = (e, okClose, nokClose) => (code) => {
      if (code !== BACKSLASH) return nokClose(code)
      e.consume(code)
      return (next) => {
        if (next !== closeChar) return nokClose(next)
        e.consume(next)
        return okClose
      }
    }

    const afterClose: State = (code) => {
      if (!seen) return nok(code)
      effects.enter("latexMathMarker" as any)
      effects.consume(code)
      return (next) => {
        effects.consume(next)
        effects.exit("latexMathMarker" as any)
        effects.exit(outer as any)
        return flow ? trailingSpace : ok
      }
    }

    // In flow mode, only match if nothing non-whitespace follows `\]` on the closing line.
    const trailingSpace: State = (code) => {
      if (code === SPACE || code === TAB) {
        effects.consume(code)
        return trailingSpace
      }
      if (code === null || code === -4 || code === -3 || code === -5) return ok(code)
      return nok(code)
    }

    return start
  }
}

const latexSyntax = (): Extension => {
  const flowDisplay = {
    name: "latexMathFlow",
    tokenize: bracketTokenizer(LBRACK, RBRACK, "latexMathFlow", "latexMathData", true),
  }
  const textInline = {
    name: "latexMathInline",
    tokenize: bracketTokenizer(LPAREN, RPAREN, "latexMathInline", "latexMathData"),
  }
  const textDisplay = {
    name: "latexMathDisplay",
    tokenize: bracketTokenizer(LBRACK, RBRACK, "latexMathDisplay", "latexMathData"),
  }
  return {
    flow: {
      [BACKSLASH]: flowDisplay,
      [SPACE]: flowDisplay,
    },
    text: {
      [BACKSLASH]: [textInline, textDisplay],
    },
  }
}

const latexFromMarkdown = (): FromMarkdownExtension => ({
  enter: {
    latexMathFlow(token) {
      const code = { type: "element", tagName: "code", properties: { className: ["language-math", "math-display"] }, children: [] }
      this.enter({ type: "math", meta: null, value: "", data: { hName: "pre", hChildren: [code] } } as any, token)
      this.buffer()
    },
    latexMathInline(token) {
      this.enter({ type: "inlineMath", value: "", data: { hName: "code", hProperties: { className: ["language-math", "math-inline"] }, hChildren: [] } } as any, token)
      this.buffer()
    },
    latexMathDisplay(token) {
      this.enter({ type: "inlineMath", value: "", data: { hName: "code", hProperties: { className: ["language-math", "math-display"] }, hChildren: [] } } as any, token)
      this.buffer()
    },
  },
  exit: {
    latexMathData(token) {
      this.config.enter.data.call(this, token)
      this.config.exit.data.call(this, token)
    },
    latexMathFlow(token) {
      const value = this.resume().replace(/^\n+|\n+$/g, "")
      const node = this.stack[this.stack.length - 1] as any
      node.value = value
      node.data.hChildren[0].children = [{ type: "text", value }]
      this.exit(token)
    },
    latexMathInline(token) {
      const value = this.resume()
      const node = this.stack[this.stack.length - 1] as any
      node.value = value
      node.data.hChildren = [{ type: "text", value }]
      this.exit(token)
    },
    latexMathDisplay(token) {
      const value = this.resume().trim()
      const node = this.stack[this.stack.length - 1] as any
      node.value = value
      node.data.hChildren = [{ type: "text", value }]
      this.exit(token)
    },
  },
})

export function remarkLatex(this: Processor) {
  const data = this.data() as Record<string, unknown[]>
  ;(data.micromarkExtensions ??= []).push(latexSyntax())
  ;(data.fromMarkdownExtensions ??= []).push(latexFromMarkdown())
}
