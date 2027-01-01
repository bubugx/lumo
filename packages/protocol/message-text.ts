const controlTags = ["lumo-team", "lumo-goal", "lumo-title", "lumo-task", "lumo-related"];
const openingTags = controlTags.map((name) => `<${name}>`);

type FailureMessage = {
  id?: string;
  role: string;
  name?: string;
  status?: string;
  removedFromConversation?: boolean;
  sendError?: string;
  text?: string;
  blocks?: readonly { type: string; text: string; status?: string }[];
  attachments?: readonly unknown[];
  fileChanges?: readonly unknown[];
  artifacts?: readonly unknown[];
};

export function isLumoReceiptMessage(message: { id?: string; role?: string }) {
  return message.role === "user" && message.id?.startsWith("lumo-result-") === true;
}

/** The executor has exited while accepted output and its terminal record drain. */
export function stoppedPendingRecord(message?: {
  status?: string;
  agentHealth?: { state: string };
}) {
  return (
    !!message &&
    ["thinking", "approval"].includes(message.status || "") &&
    message.agentHealth?.state === "stopped_pending_record"
  );
}

/** The host's diagnostic is separate from any partial Agent response. */
export function messageFailureText(
  message: Pick<FailureMessage, "status" | "sendError" | "blocks">,
) {
  if (message.status !== "error") return undefined;
  return (
    message.sendError?.trim() ||
    message.blocks
      ?.filter((block) => block.type === "text" && block.status === "error")
      .at(-1)
      ?.text.trim() ||
    undefined
  );
}

/** Older hosts recorded a launch failure on both the Agent and a Lumo row.
 * Keep one diagnostic within a user turn without changing stored history. */
export function visibleConversationMessages<T extends FailureMessage>(messages: T[]): T[] {
  const failures = new Map<string, { message: T; text: string }>();
  let visible: T[] | undefined;
  const diagnostic = (text: string) => text.trim().replace(/^(?:Error:\s*)+/, "");
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    if (isLumoReceiptMessage(message)) {
      visible ??= messages.slice(0, index);
      continue;
    }
    const removed = message.removedFromConversation;
    if (removed) visible ??= messages.slice(0, index);
    if (message.role === "user") failures.clear();
    // Normal streaming output can be large. Only inspect text on rows that
    // could participate in the legacy failure pair.
    if (
      !(message.role === "assistant" && message.status === "error") &&
      !(message.role === "system" && message.name === "Lumo")
    ) {
      if (!removed) visible?.push(message);
      continue;
    }
    const textBlocks = message.blocks?.filter((block) => block.type === "text") || [];
    const text = message.blocks?.length
      ? textBlocks.map((block) => block.text).join("\n")
      : message.text || "";
    const duplicate =
      message.role === "system" &&
      message.name === "Lumo" &&
      !message.blocks?.some((block) => block.type !== "text") &&
      !message.attachments?.length &&
      !message.fileChanges?.length &&
      !message.artifacts?.length &&
      !!diagnostic(text) &&
      failures.has(diagnostic(text));
    if (duplicate) {
      visible ??= messages.slice(0, index);
      const source = failures.get(diagnostic(text))!;
      if (!messageFailureText(source.message)) {
        const position = visible.indexOf(source.message);
        // Legacy launch failures had only a body block. Once the duplicate
        // identifies that diagnostic, present it in the same error notice as
        // current hosts while preserving the original history object.
        if (position >= 0) visible[position] = { ...source.message, sendError: source.text.trim() };
      }
    } else if (!removed) visible?.push(message);
    if (message.role === "assistant" && message.status === "error") {
      for (const failure of [
        message.sendError || "",
        ...textBlocks.map((block) => block.text),
        text,
      ])
        if (diagnostic(failure)) failures.set(diagnostic(failure), { message, text: failure });
    }
  }
  return visible || messages;
}

/** Inline references in prose. Callers keep links, code and assistant output literal. */
export function splitMessageMentions(text: string, labels: readonly string[] = []) {
  const names = [...new Set(labels.filter(Boolean))].sort((a, b) => b.length - a.length);
  const parts: { text: string; mention?: string }[] = [];
  let start = 0;
  for (const match of text.matchAll(/@/g)) {
    const index = match.index;
    if (index < start) continue;
    if (index && /[\p{L}\p{N}_@/\\.:+%-]/u.test(text[index - 1])) continue;
    const rest = text.slice(index + 1);
    const known = names.find(
      (name) => rest.startsWith(name) && !/^(?:[\w-]|\.[\w.-])/.test(rest.slice(name.length)),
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

export function escapeMentionAttribute(value: string) {
  return value.replace(/[&"\]\r\n]/g, (char) => `&#${char.charCodeAt(0)};`);
}

export function unescapeMentionAttribute(value: string) {
  return value.replace(/&#(10|13|34|38|93);/g, (_, code) => String.fromCharCode(Number(code)));
}

export function readMentionShortcode(token: string) {
  const attributes = Object.fromEntries(
    [...token.matchAll(/\b(id|label|escaped)="([^"]*)"/g)].map(([, name, value]) => [name, value]),
  );
  const decode = (value?: string) =>
    value !== undefined && attributes.escaped === "true" ? unescapeMentionAttribute(value) : value;
  return { id: decode(attributes.id), label: decode(attributes.label) };
}

/** Visible assistant prose with control blocks and provider thinking tags removed. */
export function visibleAssistantText(text: string, streaming = false): string {
  return parseAssistantText(text, undefined, streaming);
}

export function lumoRelatedMessageId(text: string): string | undefined {
  let id: string | undefined;
  parseAssistantText(text, (tag, value) => {
    if (tag === "lumo-related" && value.length <= 160) id = value.trim() || undefined;
  });
  return id;
}

function parseAssistantText(
  text: string,
  onControl?: (tag: string, value: string) => void,
  streaming = false,
): string {
  let visible = "";
  const markup = /[<`~]/g;
  for (let index = 0; index < text.length;) {
    const char = text[index];
    if (char !== "<" && char !== "`" && char !== "~") {
      markup.lastIndex = index + 1;
      const next = markup.exec(text)?.index ?? text.length;
      visible += text.slice(index, next);
      index = next;
      continue;
    }

    const rest = text.slice(index);
    const code = char === "<" ? undefined : /^(?:`+|~{3,})/.exec(rest)?.[0];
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
    if (char === "<") {
      const thinking = /^<(\/?)(think(?::[0-9a-f]{1,64})?)>/i.exec(rest);
      if (thinking) {
        if (thinking[1]) {
          // Older stopped streams can contain a closing marker by itself.
          index += thinking[0].length;
          continue;
        }
        const closing = new RegExp(`</${thinking[2]}>`, "ig");
        closing.lastIndex = index + thinking[0].length;
        const end = closing.exec(text);
        if (!end) break;
        index = closing.lastIndex;
        continue;
      }
      if (/^<\/?think(?::[0-9a-f]{0,64})?$/i.test(rest)) break;
      if (
        streaming &&
        rest.length < "</think>".length &&
        ["<think>", "</think>"].some((tag) => tag.startsWith(rest.toLowerCase()))
      )
        break;
    }
    const tag =
      rest.startsWith("<lumo-") && controlTags.find((name) => rest.startsWith(`<${name}>`));
    if (tag) {
      const closing = `</${tag}>`;
      const end = text.indexOf(closing, index + tag.length + 2);
      // A streaming control block is hidden until its closing tag arrives.
      if (end < 0) break;
      onControl?.(tag, text.slice(index + tag.length + 2, end));
      index = end + closing.length;
      continue;
    }
    if (
      rest[0] === "<" &&
      (streaming || rest.startsWith("<lumo-")) &&
      openingTags.some((tag) => tag.startsWith(rest))
    )
      break;
    visible += text[index++];
  }
  return visible.trimEnd();
}
