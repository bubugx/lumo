import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import type { Root, RootContent } from "hast";

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkRehype, { allowDangerousHtml: true });

/** Same CommonMark/GFM pipeline as react-markdown, executed in a worker. Raw
 * HTML remains literal text; generated Markdown never becomes executable HTML. */
export function parseMarkdown(text: string): Root {
  const tree = processor.runSync(processor.parse(text)) as Root;
  const clean = (node: Root | RootContent) => {
    delete node.position;
    if ("children" in node)
      node.children = node.children.map((child) => {
        if (child.type === "raw") return { type: "text" as const, value: child.value };
        clean(child);
        return child;
      }) as typeof node.children;
  };
  clean(tree);
  return tree;
}
