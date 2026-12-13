import { canvasFontFamily } from "./document.ts";

let context;
const layouts = new WeakMap();
let fontRevision = 0;
if (typeof document !== "undefined")
  document.fonts?.addEventListener("loadingdone", () => {
    fontRevision++;
  });
export function textLines(node) {
  const key: any[] = [
    node.text,
    node.width,
    node.fontFamily,
    node.fontSize,
    node.fontWeight,
    fontRevision,
  ];
  const cached = layouts.get(node);
  if (cached && key.every((value, index) => value === cached.key[index])) return cached.lines;
  const size = node.fontSize || 16;
  if (typeof document !== "undefined") {
    context ||= document.createElement("canvas").getContext("2d");
    if (context)
      context.font = `${node.fontWeight || 400} ${size}px ${canvasFontFamily(node.fontFamily)}`;
  }
  const measure = (text) =>
    context
      ? context.measureText(text).width
      : [...text].reduce((w, c) => w + size * (c.codePointAt(0) > 0xff ? 1 : 0.56), 0);
  const lines: any[] = [];
  for (const paragraph of (node.text || "").split("\n")) {
    let line = "";
    for (const char of paragraph) {
      if (line && measure(line + char) > Math.max(1, node.width)) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
    lines.push(line);
  }
  layouts.set(node, { key, lines });
  return lines;
}

export function textHeight(node) {
  return (
    (node.fontSize || 16) * (1 + Math.max(0, textLines(node).length - 1) * (node.lineHeight || 1.2))
  );
}
