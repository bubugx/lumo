import { closeHistory } from "@tiptap/pm/history";
/** Shared, serializable document operations. Media bytes stay in the host store. */
export const emptyDocument = () => ({
  type: "doc",
  content: [{ type: "paragraph" }],
});
export function safeUrl(value, media = false) {
  try {
    const u = new URL(value);
    return (media
      ? ["https:", "http:"]
      : ["https:", "http:", "mailto:"]
    ).includes(u.protocol)
      ? u.href
      : null;
  } catch {
    return null;
  }
}
export function plainText(node) {
  if (!node) return "";
  if (node.type === "text") return node.text || "";
  if (node.type === "roleMention") return "@" + (node.attrs?.label || "角色");
  if (node.type === "hardBreak") return "\n";
  const value = (node.content || []).map(plainText).join("");
  return (
    value +
    (["paragraph", "heading", "codeBlock"].includes(node.type) ? "\n" : "")
  );
}
export function moveDocumentBlock(doc, from, to) {
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to < 0 ||
    from >= doc.content.length ||
    to >= doc.content.length
  )
    throw Error("块位置已变化");
  const result = structuredClone(doc),
    [block] = result.content.splice(from, 1);
  result.content.splice(to, 0, block);
  return result;
}
export function documentIndex(doc) {
  let text = "";
  const positions = [];
  function walk(node, start) {
    if (node.isText) {
      for (let i = 0; i < node.text.length; i++) {
        positions.push(start + i);
        text += node.text[i];
      }
      return;
    }
    if (node.type.name === "roleMention") {
      const label = "@" + (node.attrs.label || "角色");
      for (let i = 0; i < label.length; i++) {
        positions.push(start);
        text += label[i];
      }
      return;
    }
    if (node.type.name === "hardBreak") {
      positions.push(start);
      text += "\n";
      return;
    }
    node.forEach((child, offset) => walk(child, start + 1 + offset));
    if (["paragraph", "heading", "codeBlock"].includes(node.type.name)) {
      positions.push(start + node.nodeSize - 1);
      text += "\n";
    }
  }
  walk(doc, -1);
  return { text, positions };
}
export function selectedAnchor(doc, from, to) {
  if (from === to) return null;
  const { text, positions } = documentIndex(doc),
    indices = positions.flatMap((p, i) => (p >= from && p < to ? [i] : []));
  if (!indices.length) return null;
  const a = indices[0],
    b = indices.at(-1) + 1,
    quote = text.slice(a, b);
  return quote.trim() ? { from: a, to: b, quote } : null;
}
export function blockRanges(doc) {
  const rows = [];
  doc.forEach((node, pos, index) =>
    rows.push({ node, pos, index, end: pos + node.nodeSize }),
  );
  return rows;
}
export function moveBlock(editor, from, to) {
  const rows = blockRanges(editor.state.doc),
    a = rows[from],
    b = rows[to];
  if (!a || !b || from === to) return;
  const tr = closeHistory(editor.state.tr).delete(a.pos, a.end);
  const pos = from < to ? b.end - a.node.nodeSize : b.pos;
  tr.insert(pos, a.node);
  editor.view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
}
