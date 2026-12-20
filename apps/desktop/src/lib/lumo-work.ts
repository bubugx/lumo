import { useMemo } from "react";
import { lumoWork, useLumoReceipts } from "./lumo-work-host";
import type { Session } from "./types";
import { useHub } from "./store";
import { useTaskInbox } from "./task-inbox";
import { useToolDock } from "./tool-dock";
import { restoreToolTab } from "./tool-resources";
import { computerObjectId, computerReference } from "./computer-identity";

import { lumoActivity as activity } from "@lumo/protocol/lumo";
import type { LumoWork } from "@lumo/protocol/lumo";
export type { LumoWork } from "@lumo/protocol/lumo";
export { lumoWork } from "./lumo-work-host";

export function lumoActivity(parent: Session | undefined, work: LumoWork[]) {
  return activity(
    parent && {
      status: parent.status,
      queuePaused: parent.queuePaused,
      queueCount:
        (parent.queuedMessages?.length || 0) + parent.messages.filter((m) => m.queuePending).length,
    },
    work,
  );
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
  if (item.status === "deleted") return;
  const deviceId = computerReference(parentId)?.deviceId;
  const relatedId = (id: string) => (deviceId ? computerObjectId(deviceId, id) : id);
  const dock = useToolDock.getState();
  const contextTabs = dock.tabs.filter((tab) => tab.sessionId === parentId);
  if (item.kind === "task") {
    const taskId = relatedId(item.taskId || item.id);
    dock.activateContext(parentId);
    restoreToolTab(
      dock.open(
        "task",
        { sessionId: parentId, taskId, title: item.title },
        contextTabs.find((tab) => tab.kind === "task" && tab.taskId === taskId)?.id,
      ),
    );
    return;
  }
  if (!item.sessionId) return;
  if (!deviceId && !useHub.getState().sessions.some((session) => session.id === item.sessionId))
    return;
  const sideSessionId = relatedId(item.sessionId);
  dock.activateContext(parentId);
  restoreToolTab(
    dock.open(
      "side-chat",
      { sessionId: parentId, sideSessionId, title: item.title },
      contextTabs.find((tab) => tab.kind === "side-chat" && tab.sideSessionId === sideSessionId)
        ?.id,
    ),
  );
}
