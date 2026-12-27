import {
  isLumoReceiptMessage,
  lumoRelatedMessageId,
  visibleAssistantText,
} from "./message-text.ts";
import type { LumoWork } from "./lumo.ts";
import type { ToolBlock } from "./activity.ts";
import { chineseCopy, type Translate } from "./localization.ts";

type DiscussionBlock = Pick<ToolBlock, "id" | "type" | "text" | "phase" | "status"> & {
  textReference?: { sessionId: string; messageId?: string };
};

type DiscussionMessage = {
  id: string;
  role: string;
  time: number;
  text?: string;
  blocks?: readonly DiscussionBlock[];
  status?: string;
  finishedAt?: number;
  segmentClosed?: boolean;
  runId?: string;
  lumoProgress?: boolean;
  lumoReplyTo?: string;
  lumoRelatedMessageId?: string;
  lumoWorkIds?: readonly string[];
};

export function lumoMessageTime(message: DiscussionMessage) {
  return message.role === "assistant" && !message.segmentClosed
    ? Math.max(message.time, message.finishedAt ?? message.time)
    : message.time;
}

export function lumoStoppedReplyText(
  { id, runId }: Pick<DiscussionMessage, "id" | "runId">,
  translate: Translate = chineseCopy,
) {
  // The host schedules a separate reply to summarize completed child work.
  return id.startsWith("lumo-answer-") || runId?.startsWith("lumo-resume-")
    ? translate("结果汇总已停止。", "Result summary stopped.")
    : translate("这次处理已停止。", "This run was stopped.");
}

export function earlierLumoReplies(messages: readonly DiscussionMessage[]) {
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

export function isRoutineLumoProgress(message: DiscussionMessage) {
  if (!message.lumoProgress || !message.id.startsWith("lumo-progress-")) return false;
  const text = message.blocks?.find((block) => block.type === "text")?.text ?? message.text ?? "";
  return /^「[^\n]*」(?:已经开工，我会跟进结果。|已交付，等你验收。(?:结果就在下方任务里。)?|已经完成。|已经完成，结果可以在下方打开。)(?: \[查看结果\]\(lumo:\/\/open\/(?:task|session)\/[^)]+\))?$/.test(
    text.trim(),
  );
}

export function lumoWorkByMessage(
  messages: readonly DiscussionMessage[],
  work: readonly LumoWork[],
  earlier?: ReadonlyMap<string, string>,
) {
  const byMessage = new Map<string, LumoWork[]>();
  if (!work.length) return byMessage;
  const dispatches = new Map<string, string>();
  const references = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant" || isRoutineLumoProgress(message)) continue;
    const reply = earlier?.get(message.id) ?? message.id;
    if (message.runId && !dispatches.has(message.runId)) dispatches.set(message.runId, reply);
    for (const id of message.lumoWorkIds ?? []) if (!references.has(id)) references.set(id, reply);
  }
  // Older or partially loaded histories can lack the dispatch reply.
  for (const item of new Map(work.map((item) => [item.id, item])).values()) {
    const dispatch = item.sourceRunId ? dispatches.get(item.sourceRunId) : undefined;
    const reply = dispatch ?? references.get(item.id);
    if (!reply) continue;
    const items = byMessage.get(reply);
    if (items) items.push(item);
    else byMessage.set(reply, [item]);
  }
  return byMessage;
}

const legacyWorkNoticeSuffixes = [
  "打开下方工作可以查看问题并继续。",
  "可以打开下方工作，核对请求后决定是否允许。",
  "请打开下方工作查看。",
  "请在下方任务里补充。",
  "结果就在下方任务里。",
  "可以打开下方工作查看详情。",
];

export function lumoSummary(
  message: DiscussionMessage,
  segments?: readonly DiscussionMessage[],
  streaming = false,
) {
  const blocks = (segments ?? [message]).flatMap<DiscussionBlock>((segment) =>
    segment.blocks?.length
      ? segment.blocks
      : segment.text
        ? [{ id: segment.id, type: "text", text: segment.text }]
        : [],
  );
  // Unmarked prose is only safe to select after the turn has settled.
  let fallbackFrom = blocks.length;
  if (
    !streaming &&
    !blocks.some((block) => block.type === "text" && block.phase === "final_answer")
  ) {
    while (fallbackFrom > 0) {
      const type = blocks[fallbackFrom - 1].type;
      if (type === "tool" || type === "plan") break;
      fallbackFrom--;
    }
  }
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
  const summary = visibleAssistantText([...answers.values()].join("\n\n"), streaming).trim();
  if (message.lumoProgress && message.id.startsWith("lumo-progress-")) {
    const suffix = legacyWorkNoticeSuffixes.find((text) => summary.endsWith(text));
    if (suffix) return summary.slice(0, -suffix.length);
    if (summary.endsWith("已经完成，结果可以在下方打开。"))
      return summary.replace(/已经完成，结果可以在下方打开。$/, "已经完成。");
  }
  return summary;
}

export function lumoDiscussions<T extends DiscussionMessage>(
  sessionId: string,
  messages: readonly T[],
  work: readonly LumoWork[],
) {
  const earlier = earlierLumoReplies(messages);
  const origins = new Map<string, string>();
  const parents = new Map<string, string>();
  const rows = new Map<string, T>();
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
      const reference = message.blocks?.find(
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
        const text =
          message.blocks?.reduce(
            (last, block) => (block.type === "text" ? block.text : last),
            message.text,
          ) ?? message.text;
        if (text?.includes("<lumo-related>")) link(message.id, lumoRelatedMessageId(text));
      }
      for (const id of message.lumoWorkIds || []) {
        const source = workOrigins.get(id);
        if (source) link(message.id, source);
        else workOrigins.set(id, message.id);
      }
    }
  }
  const groups = new Map<string, T[]>();
  for (const message of rows.values()) {
    // Keep links through older status messages, including user replies quoting them.
    if (isRoutineLumoProgress(message)) continue;
    const key = root(message.id);
    const group = groups.get(key);
    if (group) group.push(message);
    else groups.set(key, [message]);
  }
  const related = new Map<string, T[]>();
  for (const group of groups.values()) {
    // A single question and answer already sit together in the main timeline.
    if (group.length < 3 && group.filter((message) => message.role === "assistant").length < 2)
      continue;
    group.sort((left, right) => lumoMessageTime(left) - lumoMessageTime(right));
    for (const message of group) related.set(message.id, group);
  }
  return related;
}
