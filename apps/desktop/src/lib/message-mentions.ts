import type { Root, RootContent } from "hast";

/** Decorate prose only. The stored Markdown and the worker's shared tree stay intact. */
export function highlightMessageMentions(tree: Root, labels: readonly string[] = []): Root {
  const names = [...new Set(labels.filter(Boolean))].sort((a, b) => b.length - a.length);
  const textNodes = (text: string): RootContent[] => {
    const nodes: RootContent[] = [];
    let start = 0;
    for (const match of text.matchAll(/@/g)) {
      const index = match.index;
      // Email addresses, URL credentials, handles inside paths and doubled @ are plain text.
      if (index && /[\p{L}\p{N}_@/\\.:+%-]/u.test(text[index - 1])) continue;
      const rest = text.slice(index + 1);
      const known = names.find(
        (name) => rest.startsWith(name) && !/[\w.-]/.test(rest[name.length] || ""),
      );
      const label =
        known ||
        /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*|[\p{L}\p{N}_][\p{L}\p{N}_.-]*)/u
          .exec(rest)?.[0]
          .replace(/[.-]+$/, "");
      if (!label || /[@/\\]/.test(rest[label.length] || "")) continue;
      if (index > start) nodes.push({ type: "text", value: text.slice(start, index) });
      nodes.push({
        type: "element",
        tagName: "span",
        properties: { className: ["message-mention"], title: `内容引用：${label}` },
        children: [{ type: "text", value: "@" + label }],
      });
      start = index + label.length + 1;
    }
    if (start < text.length) nodes.push({ type: "text", value: text.slice(start) });
    return nodes;
  };
  const visit = (node: RootContent): RootContent[] => {
    if (node.type === "text") return textNodes(node.value);
    if (node.type !== "element" || ["a", "code", "pre", "kbd", "samp"].includes(node.tagName))
      return [node];
    return [{ ...node, children: node.children.flatMap(visit) as typeof node.children }];
  };
  return { ...tree, children: tree.children.flatMap(visit) };
}
