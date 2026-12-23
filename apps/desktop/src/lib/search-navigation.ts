import { useHub } from "./store";
import { useToolDock } from "./tool-dock";
import { pluginContributions, resolvePluginSurface } from "./plugin-surfaces";
import type { SearchTarget } from "./global-search";
import { computerReference } from "./computer-identity";
import {
  leaveComputerSession,
  newComputerSession,
  openComputerSession,
  setComputerScope,
} from "./computer-workspace";

export function openSearchTarget(target: SearchTarget) {
  const hub = useHub.getState();
  if (target.kind === "settings") {
    hub.update({ page: "settings", archiveWorkspaceId: undefined, settingsTarget: target.target });
  } else if (target.kind === "session") {
    const remote = computerReference(target.id);
    if (remote) {
      openComputerSession(remote.deviceId, remote.id);
      return;
    }
    leaveComputerSession();
    const session = hub.sessions.find((item) => item.id === target.id);
    if (!session) return;
    hub.update({
      page: "workbench",
      activeSession: session.id,
      activeWorkspace: session.workspaceId,
    });
    if (hub.activeWorkspace !== session.workspaceId) void hub.scan();
  } else if (target.kind === "inbox") {
    hub.update({ page: "inbox", inboxTargetId: target.id });
  } else if (target.kind === "schedule") {
    const remote = computerReference(target.id);
    if (remote) setComputerScope("schedules", remote.deviceId);
    hub.update({ page: "schedules", scheduleTargetId: target.id });
  } else if (target.kind === "new-chat") newComputerSession();
  else if (target.kind === "tool") {
    leaveComputerSession();
    // ToolPanel resolves the session directory before creating file/terminal tabs.
    hub.update({ page: "workbench", tool: target.tool, pluginId: "", pluginSurface: "" });
  } else {
    leaveComputerSession();
    const plugin = hub.plugins.find((item) => item.id === target.id);
    if (!plugin) return;
    const surface = resolvePluginSurface(plugin, "sidebar");
    if (!surface) {
      hub.update({ page: "settings", settingsTarget: { tab: "plugins", itemId: plugin.id } });
    } else if (surface === "sidebar") {
      hub.update({ page: "plugin", pluginId: plugin.id, pluginSurface: "sidebar", tool: null });
    } else {
      const dock = useToolDock.getState();
      dock.activateContext(hub.activeSession);
      const existing = dock.tabs.find(
        (tab) =>
          tab.kind === "plugin" &&
          tab.pluginId === plugin.id &&
          tab.sessionId === hub.activeSession,
      );
      dock.open(
        "plugin",
        {
          sessionId: hub.activeSession,
          pluginId: plugin.id,
          title: pluginContributions(plugin)!.tool!.label,
        },
        existing?.id,
      );
      hub.update({ page: "workbench", pluginId: plugin.id, pluginSurface: "tool", tool: "files" });
    }
  }
}
