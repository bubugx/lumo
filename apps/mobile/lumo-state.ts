import { lumoActivity, type LumoWork } from "@lumo/protocol/lumo";
import type { MobileSession } from "./connection-types";

export function mobileLumoWork(parentId: string, sessions: MobileSession[], receipts: LumoWork[]) {
  const items = new Map<string, LumoWork>();
  for (const s of sessions) {
    if (!parentId || s.lumoDelegation?.parentSessionId !== parentId) continue;
    const item: LumoWork = {
      id: s.inboxId || s.id,
      taskId: s.inboxId,
      kind: s.lumoDelegation.kind,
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
    items.set(receipt.id, { ...existing, ...receipt });
  }
  return [...items.values()];
}

export { lumoActivity };
export const lumoWorkActive = (item: LumoWork) =>
  [
    "thinking",
    "running",
    "accepted",
    "pending",
    "queued",
    "approval",
    "paused",
    "stopping",
  ].includes(item.status);
