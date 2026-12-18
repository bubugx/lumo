import type { Root, RootContent } from "hast";
import { splitMessageMentions } from "@lumo/protocol/message-text";

/** Decorate prose only. The stored Markdown and the worker's shared tree stay intact. */
export function highlightMessageMentions(tree: Root, labels: readonly string[] = []): Root {
  const textNodes = (text: string): RootContent[] =>
    splitMessageMentions(text, labels).map((part) =>
      part.mention
        ? {
            type: "element",
            tagName: "span",
            properties: { className: ["message-mention"], title: `内容引用：${part.mention}` },
            children: [{ type: "text", value: part.text }],
          }
        : { type: "text", value: part.text },
    );
  const visit = (node: RootContent): RootContent[] => {
    if (node.type === "text") return textNodes(node.value);
    if (node.type !== "element" || ["a", "code", "pre", "kbd", "samp"].includes(node.tagName))
      return [node];
    return [{ ...node, children: node.children.flatMap(visit) as typeof node.children }];
  };
  return { ...tree, children: tree.children.flatMap(visit) };
}
