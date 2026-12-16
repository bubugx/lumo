const controlTags = ["lumo-team", "lumo-goal", "lumo-title", "lumo-task"];
const openingTags = controlTags.map((name) => `<${name}>`);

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
