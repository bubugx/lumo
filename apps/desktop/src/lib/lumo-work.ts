import { useMemo } from "react";
import { lumoWork, useLumoReceipts } from "./lumo-work-host";
import type { Session } from "./types";
import { useHub } from "./store";
import { useTaskInbox } from "./task-inbox";
import { useToolDock } from "./tool-dock";
import { restoreToolTab } from "./tool-resources";

import { lumoActivity as activity } from "@lumo/protocol/lumo";
import type { LumoWork } from "@lumo/protocol/lumo";
export type { LumoWork } from "@lumo/protocol/lumo";
export { lumoWork } from "./lumo-work-host";
export { lumoWorkStatus } from "@lumo/protocol/lumo";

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
