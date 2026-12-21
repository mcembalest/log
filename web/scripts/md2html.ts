// Markdown on stdin to static HTML on stdout, rendered as the artifact view renders it (react-markdown + remark-gfm,
// KaTeX math, and its sanitized raw HTML: src/lib/htmlSchema.ts). Lives in web/ so its imports resolve from
// web/node_modules. Used by pdf.ts (an artifact's Download PDF).
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { htmlRemarkRehype, htmlSchema, rehypeFragmentLinks, rehypeToc } from "../src/lib/htmlSchema.ts";
import { remarkLatex } from "../src/lib/remark-latex.ts";

let md = "";
for await (const c of process.stdin) md += c;
process.stdout.write(
	renderToStaticMarkup(
		React.createElement(
			Markdown,
			{
				remarkPlugins: [remarkGfm, [remarkMath, { singleDollarTextMath: false }], remarkLatex],
				rehypePlugins: [
					rehypeRaw,
					[rehypeSanitize, htmlSchema],
					[rehypeKatex, { throwOnError: false, strict: "ignore" }],
					rehypeFragmentLinks,
					rehypeToc,
				],
				remarkRehypeOptions: htmlRemarkRehype,
			},
			md,
		),
	),
);
