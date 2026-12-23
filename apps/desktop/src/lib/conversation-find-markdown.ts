import type { ElementContent, Root, RootContent, Text } from "hast";
import { isMermaid } from "@lumo/protocol/mermaid";

export function conversationFindPattern(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

function visitText(node: Root | RootContent, visit: (text: Text) => void) {
  if (node.type === "text") {
    visit(node);
    return;
  }
  if (node.type === "element" && node.tagName === "pre") {
    const code = node.children[0];
    if (code?.type === "element") {
      const classes = code.properties.className;
      const language = (Array.isArray(classes) ? classes[0] : classes) || "";
      const source = code.children[0];
      if (
        source?.type === "text" &&
        isMermaid(source.value, String(language).replace(/^language-/, ""))
      )
        return;
    }
  }
  if ("children" in node) for (const child of node.children) visitText(child, visit);
}

export function conversationFindText(tree: Root) {
  const parts: string[] = [];
  visitText(tree, (node) => parts.push(node.value));
  return parts.join("");
}

export function markConversationMatches(tree: Root, query: string, active?: number): Root {
  const spans: { node: Text; start: number; end: number }[] = [];
  let position = 0;
  visitText(tree, (node) => {
    if (node.value) spans.push({ node, start: position, end: (position += node.value.length) });
  });
  const text = spans.map(({ node }) => node.value).join("");
  const pattern = conversationFindPattern(query);
  const marks = new Map<Text, { start: number; end: number; active: boolean }[]>();
  // Keep very common terms from creating thousands of DOM nodes in one reply.
  const decorationLimit = 500;
  const firstDecoration = Math.max(0, (active ?? 0) - decorationLimit / 2);
  const lastDecoration = firstDecoration + decorationLimit;
  let spanIndex = 0;
  for (let occurrence = 0; occurrence < lastDecoration; occurrence++) {
    const match = pattern.exec(text);
    if (!match) break;
    if (occurrence < firstDecoration) continue;
    const end = match.index + match[0].length;
    while (spanIndex < spans.length && spans[spanIndex].end <= match.index) spanIndex++;
    for (let i = spanIndex; i < spans.length && spans[i].start < end; i++) {
      const span = spans[i];
      let entries = marks.get(span.node);
      if (!entries) marks.set(span.node, (entries = []));
      entries.push({
        start: Math.max(0, match.index - span.start),
        end: Math.min(span.node.value.length, end - span.start),
        active: occurrence === active,
      });
    }
  }
  if (!marks.size) return tree;
  const decorate = (node: ElementContent): ElementContent[] => {
    if (node.type !== "text")
      return node.type === "element"
        ? [{ ...node, children: node.children.flatMap(decorate) }]
        : [node];
    const entries = marks.get(node);
    if (!entries) return [node];
    const children: ElementContent[] = [];
    const slice = (from: number, to?: number): Text => ({
      type: "text",
      value: node.value.slice(from, to),
    });
    let offset = 0;
    for (const entry of entries) {
      if (entry.start > offset) children.push(slice(offset, entry.start));
      children.push({
        type: "element",
        tagName: "mark",
        properties: {
          className: ["conversation-find-match"],
          ...(entry.active ? { dataConversationFindActive: "" } : {}),
        },
        children: [slice(entry.start, entry.end)],
      });
      offset = entry.end;
    }
    if (offset < node.value.length) children.push(slice(offset));
    return children;
  };
  return {
    ...tree,
    children: tree.children.flatMap<RootContent>((node) =>
      node.type === "doctype" ? [node] : decorate(node),
    ),
  };
}
