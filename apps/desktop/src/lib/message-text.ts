// Cursor model-routing notices are transport metadata, not assistant answers.
export function messageText(text: string) {
  return text
    .replace(/(?:^|\n|\s+>\s*)\s*>?\s*Auto routed to [^\r\n]+/gi, "")
    .trimStart();
}
