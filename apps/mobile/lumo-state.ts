import {
  lumoActivity,
  lumoWorkNeedsAttention,
  lumoWorkState,
  type LumoWork,
} from "@lumo/protocol/lumo";
import {
  earlierLumoReplies,
  lumoDiscussions,
  lumoMessageTime,
  lumoWorkByMessage,
  isRoutineLumoProgress,
} from "@lumo/protocol/lumo-discussion";
import type { MobileSession } from "./connection-types";

type Message = MobileSession["messages"][number];

export function mobileLumoConversation(sessionId: string, history: Message[], work: LumoWork[]) {
  const earlier = earlierLumoReplies(history);
  const runs = new Map<string, Message[]>();
  for (const message of history) {
    if (message.role !== "assistant" || !message.runId) continue;
    const segments = runs.get(message.runId);
    if (segments) segments.push(message);
    else runs.set(message.runId, [message]);
  }
  return {
    messages: history
      .filter((message) => !earlier.has(message.id) && !isRoutineLumoProgress(message))
      .sort((left, right) => lumoMessageTime(left) - lumoMessageTime(right)),
    earlier,
    runs,
    related: lumoDiscussions(sessionId, history, work),
    messageWork: lumoWorkByMessage(history, work, earlier),
  };
}

export function mobileLumoWork(parentId: string, sessions: MobileSession[], receipts: LumoWork[]) {
  const items = new Map<string, LumoWork>();
  for (const s of sessions) {
    if (!parentId || s.lumoDelegation?.parentSessionId !== parentId) continue;
    const item: LumoWork = {
      id: s.inboxId || s.id,
      taskId: s.inboxId,
      kind: s.lumoDelegation.kind,
      teamId: s.lumoDelegation.teamId,
      title: s.name,
      sessionId: s.id,
      sourceRunId: s.lumoDelegation.sourceRunId,
      status:
        s.status === "approval"
          ? "approval"
          : s.busy
            ? "running"
            : s.queueCount
              ? s.queuePaused
                ? "paused"
                : "queued"
              : s.status,
      agentId: s.agentId,
      roleId: s.lumoDelegation.roleId,
      reason: s.lumoDelegation.reason,
      workspaceId: s.workspaceId,
    };
    items.set(item.id, item);
  }
  for (const receipt of receipts) {
    const existing = [...items.values()].find(
      (item) => item.sessionId && item.sessionId === receipt.sessionId,
    );
    if (existing && existing.id !== receipt.id) items.delete(existing.id);
    items.set(
      receipt.id,
      receipt.status === "deleted"
        ? { ...receipt, taskId: undefined, sessionId: undefined }
        : { ...existing, ...receipt },
    );
  }
  return [...items.values()];
}

export { lumoActivity };
export const lumoWorkActive = (item: LumoWork) => {
  const state = lumoWorkState(item);
  return (
    lumoWorkNeedsAttention(state) ||
    ["thinking", "running", "accepted", "pending", "queued", "paused", "stopping"].includes(state)
  );
};
