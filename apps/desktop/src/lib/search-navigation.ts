import { useHub } from "./store";
import { useToolDock } from "./tool-dock";
import { pluginContributions, resolvePluginSurface } from "./plugin-surfaces";
import type { SearchTarget } from "./global-search";

export function openSearchTarget(target: SearchTarget) {
  const hub = useHub.getState();
  if (target.kind === "settings") {
    hub.update({ page: "settings", archiveWorkspaceId: undefined, settingsTarget: target.target });
  } else if (target.kind === "session") {
    const session = hub.sessions.find((item) => item.id === target.id);
    if (!session) return;
    hub.update({
      page: "workbench",
      activeSession: session.id,
      activeWorkspace: session.workspaceId,
    });
    if (hub.activeWorkspace !== session.workspaceId) void hub.scan();
  } else if (target.kind === "inbox") {
    hub.update({ page: "inbox" });
  } else if (target.kind === "schedule") {
    hub.update({ page: "schedules", scheduleTargetId: target.id });
  } else if (target.kind === "new-chat") hub.newSession();
  else if (target.kind === "tool") {
    // ToolPanel resolves the session directory before creating file/terminal tabs.
    hub.update({ page: "workbench", tool: target.tool, pluginId: "", pluginSurface: "" });
  } else {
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
