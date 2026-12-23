import type { LumoLinkTarget } from "@lumo/protocol/lumo-links";
import { computerObjectId, computerReference } from "./computer-identity";
import { setComputerScope, useComputerWorkspace } from "./computer-workspace";
import { devices } from "./devices";
import { openProjectEditor } from "./project-editor";
import { openSearchTarget } from "./search-navigation";
import { settingsGroups } from "./settings-navigation";
import { useHub } from "./store";

export function openLumoLink(target: LumoLinkTarget, deviceId?: string) {
  const hub = useHub.getState();
  if (
    deviceId &&
    !useComputerWorkspace
      .getState()
      .computers.some((item) => item.id === deviceId && item.authorized !== false)
  ) {
    hub.notify("来源电脑的连接已移除或授权已失效。");
    return;
  }
  if (target.kind === "task-defaults") {
    if (deviceId) {
      const connection = devices.snapshotFor(deviceId);
      if (connection?.status !== "connected") {
        hub.notify("请连接来源电脑后再打开任务默认设置。");
        return;
      }
      if (!connection.snapshot.capabilities?.includes("task_defaults_v1")) {
        hub.notify("来源电脑的版本不支持全局任务默认设置。");
        return;
      }
    }
    setComputerScope("tasks", deviceId || "local");
    hub.update({ page: "inbox", inboxTargetId: undefined, inboxShowDefaults: true });
    return;
  }
  // The conversation owns the destination. The link text cannot select another computer.
  const id = target.id && deviceId ? computerObjectId(deviceId, target.id) : target.id;
  if (!deviceId && computerReference(id)) {
    hub.notify("这条链接的来源电脑无法确认。");
    return;
  }
  if (target.kind === "task") {
    setComputerScope("tasks", deviceId || "local");
    openSearchTarget({ kind: "inbox", id });
  } else if (target.kind === "schedule") {
    setComputerScope("schedules", deviceId || "local");
    openSearchTarget({ kind: "schedule", id });
  } else if (target.kind === "session") {
    if (id && (deviceId || hub.sessions.some((item) => item.id === target.id)))
      openSearchTarget({ kind: "session", id });
    else hub.notify("这个会话可能已被移除。");
  } else if (deviceId) {
    hub.notify("请在来源电脑上的 Lumo 查看这项内容。");
  } else if (target.kind === "role") {
    if (!target.id || hub.roles.some((item) => item.id === target.id))
      openSearchTarget({ kind: "settings", target: { tab: "roles", itemId: target.id } });
    else hub.notify("这个角色可能已被移除。");
  } else if (target.kind === "project") {
    if (hub.workspaces.some((item) => item.id === target.id && !item.hidden))
      void openProjectEditor(target.id);
    else hub.notify("这个项目已归档或移除。");
  } else if (target.kind === "settings") {
    const tab = settingsGroups
      .flatMap((group) => group.tabs)
      .find((item) => item.id === target.tab);
    if (tab) openSearchTarget({ kind: "settings", target: { tab: tab.id, itemId: target.id } });
    else hub.notify("找不到这项设置。");
  }
}
