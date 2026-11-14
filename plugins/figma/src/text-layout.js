import { canvasFontFamily } from "./document.js";

let context;
export function textLines(node) {
  const size = node.fontSize || 16;
  if (typeof document !== "undefined") {
    context ||= document.createElement("canvas").getContext("2d");
    if (context)
      context.font = `${node.fontWeight || 400} ${size}px ${canvasFontFamily(node.fontFamily)}`;
  }
  const measure = (text) =>
    context
      ? context.measureText(text).width
      : [...text].reduce(
          (w, c) => w + size * (/[^\x00-\xff]/.test(c) ? 1 : 0.56),
          0,
        );
  const lines = [];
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
  return lines;
}

export function textHeight(node) {
  return (
    (node.fontSize || 16) *
    (1 + Math.max(0, textLines(node).length - 1) * (node.lineHeight || 1.2))
  );
}
