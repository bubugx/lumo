import { useHub } from "./store";
import { resolvePluginSurface } from "./plugin-surfaces";
import { usePluginResourceFocus, type SessionDelivery } from "./session-deliveries";
import { previewTaskDelivery } from "./task-artifact-preview";

export function openSessionDelivery(resource: SessionDelivery, sessionId: string) {
  const hub = useHub.getState();
  const plugin = hub.plugins.find((p) => p.id === resource.pluginId);
  const surface = plugin && resolvePluginSurface(plugin, "tool");
  if (!surface) throw Error("对应插件已停用或不可用，请在插件中心检查");
  if (!plugin.manifest.contributes?.resourceNavigation)
    throw Error(`请先更新${plugin.manifest.name}插件，以打开这份成果的准确位置`);
  const session = hub.sessions.find((s) => s.id === sessionId);
  if (!session) throw Error("会话已移除");
  usePluginResourceFocus.setState((s) => ({
    sessionId,
    pluginId: resource.pluginId,
    key: resource.key,
    revision: s.revision + 1,
  }));
  if (hub.page === "inbox" && previewTaskDelivery({ sessionId, resource })) return;
  hub.update({
    activeSession: sessionId,
    activeWorkspace: session.workspaceId || "",
    pluginId: plugin.id,
    pluginSurface: surface,
    page: surface === "tool" ? "workbench" : "plugin",
    tool: "files",
  });
}
