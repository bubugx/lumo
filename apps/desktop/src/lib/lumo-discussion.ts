import {
  isLumoReceiptMessage,
  lumoRelatedMessageId,
  visibleAssistantText,
} from "@lumo/protocol/message-text";
import type { LumoWork } from "@lumo/protocol/lumo";
import type { Message } from "./types";

export function lumoMessageTime(message: Message) {
  return message.role === "assistant" && !message.segmentClosed
    ? Math.max(message.time, message.finishedAt ?? message.time)
    : message.time;
}

export function earlierLumoReplies(messages: Message[]) {
  const latest = new Map<string, string>();
  const earlier = new Map<string, string>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const { role, runId, id, segmentClosed } = messages[index];
    if (role !== "assistant" || !runId) continue;
    const reply = latest.get(runId);
    if (!reply) latest.set(runId, id);
    else if (segmentClosed) earlier.set(id, reply);
  }
  return earlier;
}

export function lumoSummary(message: Message, segments?: Message[], streaming = false) {
  const blocks = segments?.flatMap((segment) => segment.blocks) ?? message.blocks;
  // Unmarked prose is only safe to select after the turn has settled.
  const fallbackFrom =
    !streaming && !blocks.some((block) => block.type === "text" && block.phase === "final_answer")
      ? blocks.findLastIndex((block) => block.type === "tool" || block.type === "plan") + 1
      : blocks.length;
  const answers = new Map<string | number, string>();
  for (const [index, block] of blocks.entries()) {
    if (block.type !== "text" || block.status === "error" || block.phase === "commentary") continue;
    if (block.phase === "partial_answer" || block.phase === "final_answer") {
      // A user message can split deltas for one item across rows. Its final
      // snapshot replaces those fragments with the full text.
      const prefix = block.status === "completed" ? "" : (answers.get(block.id) ?? "");
      answers.set(block.id, prefix + block.text);
    } else if (index >= fallbackFrom) {
      answers.set(index, block.text);
    }
  }
  return visibleAssistantText([...answers.values()].join("\n\n"), streaming).trim();
}

export function lumoDiscussions(sessionId: string, messages: Message[], work: readonly LumoWork[]) {
  const earlier = earlierLumoReplies(messages);
  const origins = new Map<string, string>();
  const parents = new Map<string, string>();
  const rows = new Map<string, Message>();
  for (const message of messages) {
    if (isLumoReceiptMessage(message) || message.role === "system" || earlier.has(message.id))
      continue;
    rows.set(message.id, message);
    if (message.runId && message.role === "assistant" && !origins.has(message.runId))
      origins.set(message.runId, message.id);
  }
  const root = (id: string) => {
    while (parents.has(id)) {
      const parent = parents.get(id)!;
      const next = parents.get(parent);
      if (next) parents.set(id, next);
      id = parent;
    }
    return id;
  };
  const link = (id: string, related?: string) => {
    if (!related) return;
    const target = earlier.get(related) || related;
    if (!rows.has(target)) return;
    const own = root(earlier.get(id) || id),
      source = root(target);
    if (own !== source) parents.set(own, source);
  };
  const workOrigins = new Map(work.map((item) => [item.id, origins.get(item.sourceRunId || "")]));
  const runUsers = new Map<string, string | undefined>();
  let previousUser: string | undefined;
  for (const message of messages) {
    if (isLumoReceiptMessage(message)) {
      previousUser = undefined;
      continue;
    }
    if (message.role === "user") {
      previousUser = message.id;
      const reference = message.blocks.find(
        (block) => block.textReference?.sessionId === sessionId && block.textReference.messageId,
      )?.textReference;
      link(message.id, reference?.messageId);
    } else if (message.role === "assistant") {
      const origin = message.runId ? origins.get(message.runId) : undefined;
      if (message.runId && !runUsers.has(message.runId)) runUsers.set(message.runId, previousUser);
      link(message.id, origin);
      link(
        message.id,
        message.lumoReplyTo ||
          (message.lumoProgress
            ? undefined
            : message.runId
              ? runUsers.get(message.runId)
              : previousUser),
      );
      link(message.id, message.lumoRelatedMessageId);
      if (message.status === "completed" || message.status === undefined) {
        const lastText = message.blocks.findLast((block) => block.type === "text");
        if (lastText?.text.includes("<lumo-related>"))
          link(message.id, lumoRelatedMessageId(lastText.text));
      }
      for (const id of message.lumoWorkIds || []) {
        const source = workOrigins.get(id);
        if (source) link(message.id, source);
        else workOrigins.set(id, message.id);
      }
    }
  }
  const groups = new Map<string, Message[]>();
  for (const message of rows.values()) {
    const key = root(message.id);
    const group = groups.get(key);
    if (group) group.push(message);
    else groups.set(key, [message]);
  }
  const related = new Map<string, Message[]>();
  for (const group of groups.values()) {
    // A single question and answer already sit together in the main timeline.
    if (group.length < 3 && group.filter((message) => message.role === "assistant").length < 2)
      continue;
    group.sort((left, right) => lumoMessageTime(left) - lumoMessageTime(right));
    for (const message of group) related.set(message.id, group);
  }
  return related;
}
