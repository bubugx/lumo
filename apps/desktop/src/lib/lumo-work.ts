import { useMemo } from "react";
import { useLumoReceipts } from "./lumo-work-host";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import type { Session } from "./types";
import { useHub } from "./store";
import { useTaskInbox } from "./task-inbox";
import { useToolDock } from "./tool-dock";
import { restoreToolTab } from "./tool-resources";

export type LumoWork = {
  id: string;
  kind: "task" | "session";
  title: string;
  sessionId?: string;
  sourceRunId?: string;
  status: string;
  agentId: string;
  roleId?: string;
  reason?: string;
  taskId?: string;
};
export function lumoWork(
  parentId: string,
  sessions: Session[],
  tasks: TaskInboxItem[],
  receipts: LumoWork[] = [],
): LumoWork[] {
  const children = sessions.filter((s) => s.lumoDelegation?.parentSessionId === parentId);
  const result: LumoWork[] = tasks
    .filter((t) => t.source.id === `lumo:${parentId}` && t.state !== "dismissed")
    .map((t) => {
      const child = sessions.find((s) => s.id === t.sessionId);
      let evidence: { runId?: string; reason?: string } = {};
      try {
        evidence = JSON.parse(t.source.evidence || "{}");
      } catch {
        /* Older tasks have a plain-text source. */
      }
      return {
        id: t.id,
        kind: "task",
        title: t.title,
        sessionId: t.sessionId,
        taskId: t.id,
        sourceRunId: child?.lumoDelegation?.sourceRunId || evidence?.runId,
        status: t.executionWaiting
          ? "approval"
          : t.executionStatus || (t.state === "pending" ? "queued" : "idle"),
        agentId: child?.agentId || t.agentId,
        roleId: child?.lumoDelegation?.roleId || t.management?.role?.id,
        reason: child?.lumoDelegation?.reason || evidence?.reason,
      };
    });
  for (const child of children) {
    if (result.some((item) => item.sessionId === child.id)) continue;
    result.push({
      id: child.inboxId || child.id,
      kind: child.lumoDelegation!.kind,
      title: child.name,
      sessionId: child.id,
      taskId: child.inboxId,
      sourceRunId: child.lumoDelegation?.sourceRunId,
      status:
        child.status === "approval"
          ? "approval"
          : !!child.queuedMessages?.length || child.messages.some((m) => m.queuePending)
            ? child.queuePaused
              ? "paused"
              : "queued"
            : child.status,
      agentId: child.agentId,
      roleId: child.lumoDelegation?.roleId,
      reason: child.lumoDelegation?.reason,
    });
  }
  for (const receipt of receipts) {
    const index = result.findIndex(
      (item) =>
        item.id === receipt.id || (receipt.sessionId && item.sessionId === receipt.sessionId),
    );
    if (index < 0) result.push(receipt);
    else result[index] = { ...result[index], ...receipt };
  }
  return result;
}
export function useLumoWork(parentId: string) {
  const sessions = useHub((s) => s.sessions);
  const items = useTaskInbox((s) => s.page.items);
  const receipts = useLumoReceipts((s) => s.byParent[parentId]);
  return useMemo(
    () => lumoWork(parentId, sessions, items, receipts),
    [parentId, sessions, items, receipts],
  );
}
export function openLumoWork(parentId: string, item: LumoWork) {
  const hub = useHub.getState();
  const dock = useToolDock.getState();
  dock.activateContext(parentId);
  if (!item.sessionId || !hub.sessions.some((s) => s.id === item.sessionId)) {
    if (item.taskId) {
      const tab = dock.open(
        "task",
        { sessionId: parentId, taskId: item.taskId, title: item.title },
        dock.tabs.find(
          (t) => t.kind === "task" && t.sessionId === parentId && t.taskId === item.taskId,
        )?.id,
      );
      restoreToolTab(tab);
    }
    return;
  }
  const tab = dock.open(
    "side-chat",
    { sessionId: parentId, sideSessionId: item.sessionId, title: item.title },
    dock.tabs.find(
      (t) =>
        t.kind === "side-chat" && t.sessionId === parentId && t.sideSessionId === item.sessionId,
    )?.id,
  );
  restoreToolTab(tab);
}
export function lumoWorkStatus(status: string) {
  if (["thinking", "running", "accepted"].includes(status)) return "执行中";
  if (["completed", "succeeded"].includes(status)) return "已完成";
  if (["error", "failed", "interrupted"].includes(status)) return "执行失败";
  if (status === "cancelled") return "已停止";
  if (status === "approval") return "待你处理";
  if (status === "stopping") return "停止中";
  if (status === "paused") return "已暂停";
  if (status === "idle") return "未开始";
  return "排队中";
}
