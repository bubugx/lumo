import { messageFailureText, stoppedPendingRecord } from "@lumo/protocol/message-text";
import { findBlockKey } from "./conversation-find-context";
import type { ConversationSource, ConversationTextBlock } from "./conversation-source";
import type { FindBatch, FindBatchResult, FindBlock, FindGroup } from "./conversation-find.worker";
import { lumoSummary } from "./lumo-discussion";
import { canReadFullMessage } from "./message-text";
import { deliverySegments } from "./sessions";
import { readSearchBlocks } from "./snapshot-pages";
import { visibleTeamBlocks } from "./team-control";
import type { Message, Session } from "./types";

type MatchGroup = FindGroup & { start: number };
export type FindResults = {
  query: string;
  total: number;
  groups: MatchGroup[];
  byKey: Map<string, MatchGroup>;
  incomplete: boolean;
};

export type FindHistory = {
  session: Session;
  messages: readonly Message[];
  source?: ConversationSource;
};

export function findResultAt(results: FindResults, index: number) {
  let low = 0;
  let high = results.groups.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const group = results.groups[middle];
    if (group.start + group.count <= index) low = middle + 1;
    else high = middle;
  }
  const group = results.groups[low];
  return group && { key: group.key, messageId: group.messageId, occurrence: index - group.start };
}

function messageBlocks(message: Message, session: Session): ConversationTextBlock[] {
  if (message.role === "assistant" && session.kind === "lumo" && !message.pluginPush) {
    const settled =
      message.status === undefined || ["completed", "error", "cancelled"].includes(message.status);
    const streaming = !settled && !message.approval && !stoppedPendingRecord(message);
    const text =
      settled || streaming
        ? lumoSummary(
            message,
            (deliverySegments(message, session) || [message]).map((segment) => ({
              id: segment.id,
              role: segment.role,
              time: segment.time,
              blocks: readSearchBlocks(segment),
            })),
            streaming,
          )
        : "";
    return text ? [{ id: "", type: "text", text }] : [];
  }
  const stored = readSearchBlocks(message);
  const blocks = message.teamRunId ? visibleTeamBlocks(stored) : stored;
  const failure = messageFailureText({
    status: message.status,
    sendError: message.sendError,
    blocks,
  });
  return blocks.filter(
    (block) =>
      block.type === "text" &&
      (message.role !== "user" || (!block.textReference && !!block.text.trim())) &&
      (!failure || block.text.trim() !== failure),
  );
}

export function createConversationFinder() {
  let worker: Worker | undefined;
  let sequence = 0;
  const dispose = () => {
    worker?.terminate();
    worker = undefined;
  };
  const match = (query: string, blocks: FindBlock[], signal: AbortSignal) => {
    signal.throwIfAborted();
    const active = (worker ??= new Worker(
      new URL("./conversation-find.worker.ts", import.meta.url),
      {
        type: "module",
      },
    ));
    const id = ++sequence;
    return new Promise<FindBatchResult>((resolve, reject) => {
      const clean = () => {
        active.removeEventListener("message", receive);
        active.removeEventListener("error", fail);
        signal.removeEventListener("abort", cancel);
      };
      const receive = ({ data }: MessageEvent<FindBatchResult>) => {
        if (data.id !== id) return;
        clean();
        resolve(data);
      };
      const fail = () => {
        clean();
        dispose();
        reject(Error("会话查找暂不可用"));
      };
      const cancel = () => {
        clean();
        reject(signal.reason);
      };
      active.addEventListener("message", receive);
      active.addEventListener("error", fail);
      signal.addEventListener("abort", cancel, { once: true });
      active.postMessage({ id, query, blocks } satisfies FindBatch);
    });
  };
  return {
    dispose,
    async scan(query: string, history: FindHistory, signal: AbortSignal): Promise<FindResults> {
      const { messages, session, source } = history;
      const results: FindResults = {
        query,
        total: 0,
        groups: [],
        byKey: new Map(),
        incomplete: false,
      };
      let blocks: FindBlock[] = [];
      let size = 0;
      let deadline = performance.now() + 5;
      const flush = async () => {
        if (blocks.length) {
          const batch = await match(query, blocks, signal);
          for (const entry of batch.groups) {
            const group = { ...entry, start: results.total };
            results.total += group.count;
            results.groups.push(group);
            results.byKey.set(group.key, group);
          }
          results.incomplete ||= batch.incomplete;
        } else {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        blocks = [];
        size = 0;
        deadline = performance.now() + 5;
        signal.throwIfAborted();
      };
      for (const message of messages) {
        if (performance.now() >= deadline) await flush();
        signal.throwIfAborted();
        let body: ConversationTextBlock[];
        try {
          body = messageBlocks(message, session);
        } catch {
          results.incomplete = true;
          continue;
        }
        for (const block of body) {
          const key = findBlockKey(message.id, block.id || undefined);
          const truncated = source && block.id && canReadFullMessage(block);
          let text = block.text;
          let complete = !truncated;
          if (source && truncated) {
            let full = source.messageText.cached(message.id, block);
            if (full === undefined && source.online)
              full = await source.messageText.read(message.id, block).catch(() => undefined);
            signal.throwIfAborted();
            if (full !== undefined) {
              text = full;
              complete = true;
            } else results.incomplete = true;
          }
          blocks.push({
            key,
            messageId: message.id,
            text,
            assistant: message.role === "assistant" && !message.pluginPush,
            truncated: !complete,
          });
          size += text.length;
          if (size >= 64 * 1024 || blocks.length >= 32 || performance.now() >= deadline)
            await flush();
        }
      }
      if (blocks.length) await flush();
      return results;
    },
  };
}
