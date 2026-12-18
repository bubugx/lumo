const controlTags = ["lumo-team", "lumo-goal", "lumo-title", "lumo-task"];
const openingTags = controlTags.map((name) => `<${name}>`);

/** Inline references in prose. Callers keep links, code and assistant output literal. */
export function splitMessageMentions(text: string, labels: readonly string[] = []) {
  const names = [...new Set(labels.filter(Boolean))].sort((a, b) => b.length - a.length);
  const parts: { text: string; mention?: string }[] = [];
  let start = 0;
  for (const match of text.matchAll(/@/g)) {
    const index = match.index;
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
    if (index > start) parts.push({ text: text.slice(start, index) });
    parts.push({ text: "@" + label, mention: label });
    start = index + label.length + 1;
  }
  if (start < text.length) parts.push({ text: text.slice(start) });
  return parts;
}

/** Visible assistant prose. Lumo control blocks belong to the host state machine,
 * not Markdown. Keep quoted code intact; never infer execution state from prose. */
export function visibleAssistantText(text: string): string {
  let visible = "";
  for (let index = 0; index < text.length;) {
    const rest = text.slice(index);
    const code = /^(?:`+|~{3,})/.exec(rest)?.[0];
    if (code) {
      const end = text.indexOf(code, index + code.length);
      if (end < 0) {
        visible += rest;
        break;
      }
      visible += text.slice(index, end + code.length);
      index = end + code.length;
      continue;
    }
    const tag =
      rest.startsWith("<lumo-") && controlTags.find((name) => rest.startsWith(`<${name}>`));
    if (tag) {
      const closing = `</${tag}>`;
      const end = text.indexOf(closing, index + tag.length + 2);
      // A streaming control block is hidden until its closing tag arrives.
      if (end < 0) break;
      index = end + closing.length;
      continue;
    }
    if (rest.startsWith("<lumo-") && openingTags.some((tag) => tag.startsWith(rest))) break;
    visible += text[index++];
  }
  return visible.trimEnd();
}
