import { useHub } from "./store";
import { useToolDock } from "./tool-dock";
import { useDesignFocus } from "./design-focus";
export function revealDesignReference(sessionId: string, referenceId: string) {
  const hub = useHub.getState();
  const reference = hub.sessions
    .find((s) => s.id === sessionId)
    ?.pluginContexts?.find((r) => r.id === referenceId);
  if (
    !reference?.scope.projectId ||
    !hub.plugins.some((p) => p.id === reference.pluginId && p.enabled)
  ) {
    hub.notify("设计引用已失效或插件已停用");
    return;
  }
  const dock = useToolDock.getState();
  const tab = dock.open(
    "plugin",
    { sessionId, pluginId: reference.pluginId, title: "Design" },
    dock.tabs.find(
      (t) =>
        t.kind === "plugin" &&
        t.pluginId === reference.pluginId &&
        t.sessionId === sessionId,
    )?.id,
  );
  dock.select(tab.id);
  hub.update({
    activeSession: sessionId,
    page: "workbench",
    tool: "files",
    pluginId: reference.pluginId,
    pluginSurface: "tool",
  });
  useDesignFocus.setState({
    pluginId: reference.pluginId,
    sessionId,
    projectId: reference.scope.projectId,
    nodeId: reference.scope.nodeId,
    revision: useDesignFocus.getState().revision + 1,
  });
}
