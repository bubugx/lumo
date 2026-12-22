import { useMemo } from "react";
import { lumoWork, useLumoReceipts } from "./lumo-work-host";
import type { Session } from "./types";
import { useHub } from "./store";
import { useTaskInbox } from "./task-inbox";
import { useToolDock } from "./tool-dock";
import { restoreToolTab } from "./tool-resources";
import { computerObjectId, computerReference } from "./computer-identity";

import { lumoActivity as activity } from "@lumo/protocol/lumo";
import { lumoWorkNeedsAttention, lumoWorkState, type LumoWork } from "@lumo/protocol/lumo";
export type { LumoWork } from "@lumo/protocol/lumo";
export { lumoWork } from "./lumo-work-host";
export const deletedLumoTaskNotice = "任务已被手动永久删除，原任务入口已关闭。";

const ongoingStates = new Set(["thinking", "running", "accepted", "queued", "pending", "stopping"]);
const recentReplyLimit = 3;
const compactWorkLimit = 3;

const isOngoingWork = (item: LumoWork) => ongoingStates.has(lumoWorkState(item));

/** Select the small set of work that belongs in each desktop Lumo surface. */
export function visibleLumoWork(work: LumoWork[], variant: "compact" | "panel" | "message") {
  if (variant === "message") return work;

  const ongoing = work.filter(isOngoingWork);
  if (variant === "compact") return ongoing.slice(0, compactWorkLimit);

  const attention = work.filter((item) => lumoWorkNeedsAttention(lumoWorkState(item)));
  const recentReplies = work
    .filter((item) => item.kind === "session" && item.hasReply && !isOngoingWork(item))
    .toSorted((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))
    .slice(0, recentReplyLimit);
  const seen = new Set<string>();
  return [...ongoing, ...attention, ...recentReplies].filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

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
  const localId = computerReference(parentId) ? "" : parentId;
  const sessions = useHub((s) => (localId ? s.sessions : undefined));
  const items = useTaskInbox((s) => (localId ? s.page.items : undefined));
  const receipts = useLumoReceipts((s) => s.byParent[parentId]);
  return useMemo(
    () => (sessions && items ? lumoWork(localId, sessions, items, receipts) : receipts || []),
    [localId, sessions, items, receipts],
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
