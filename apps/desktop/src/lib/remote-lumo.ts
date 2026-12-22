import type {
  LumoAppearanceView,
  LumoSettings,
  LumoSettingsView,
  LumoWork,
} from "@lumo/protocol/lumo";
import type { RemoteAgentSelection } from "@lumo/protocol/remote-types";
import { call } from "./bridge";
import { lumoAppearanceMedia } from "./lumo-appearance";
import { lumoSelection, normalizeLumoSettings } from "./lumo-settings";
import { lumoWork } from "./lumo-work";
import { remoteContentVersion } from "./remote-session-version";
import { patchSession, useHub } from "./store";
import { useTaskInbox } from "./task-inbox";

let appearance: { selection?: string; view: LumoAppearanceView } | undefined;

export function remoteLumoAppearance(selection?: string): LumoAppearanceView {
  if (!appearance || appearance.selection !== selection) {
    appearance = {
      selection,
      view: { version: crypto.randomUUID(), image: lumoAppearanceMedia(selection).image },
    };
  }
  return appearance.view;
}

const revision = () => {
  const settings = useHub.getState().lumoSettings;
  return settings ? remoteContentVersion(settings) : "default";
};
const agentIds = () => {
  const hub = useHub.getState();
  return hub.agents
    .filter((a) => a.protocol !== "a2a" && hub.detections.some((d) => d.id === a.id && d.installed))
    .map((a) => a.id);
};
const settingsView = (): LumoSettingsView => {
  const hub = useHub.getState();
  const parent = hub.sessions.find((s) => s.kind === "lumo");
  return {
    settings: normalizeLumoSettings({ ...lumoSelection(parent || {}), ...hub.lumoSettings }),
    revision: revision(),
    agentIds: agentIds(),
  };
};

// The caller checks the same approved remote connection as all other phone controls.
export async function manageRemoteLumo(
  method: string,
  args: Record<string, unknown>,
  selection: (value: Record<string, unknown>) => Promise<RemoteAgentSelection>,
) {
  const hub = useHub.getState();
  if (method === "lumo_appearance_get") {
    const view = remoteLumoAppearance(hub.lumoAppearance);
    if (args.version !== view.version) throw Error("管家形象已更新，请重新同步");
    return view;
  }
  if (method === "lumo_open") {
    let session = hub.sessions.find((s) => s.kind === "lumo");
    if (!session) {
      if (!agentIds().length) throw Error("请先在电脑端安装并配置管家可用的 Agent");
      session = hub.newSession("single", "", { kind: "lumo", activate: false }) || undefined;
    }
    if (!session) throw Error("无法打开 Lumo 管家");
    if (session.archivedAt) patchSession(session.id, (s) => ({ ...s, archivedAt: undefined }));
    await useHub.getState().save();
    return { id: session.id };
  }
  if (method === "lumo_work_list") {
    const parent = hub.sessions.find((s) => s.id === args.parentId);
    if (!parent) throw Error("管家会话已移除，请重新打开");
    const page = await call<{ items: LumoWork[] }>("lumo_work_list", { parentId: parent.id });
    const latest = useHub.getState();
    const items = lumoWork(
      parent.id,
      latest.sessions,
      useTaskInbox.getState().page.items,
      page.items.map((item) => ({
        ...item,
        taskId: item.kind === "task" && item.status !== "deleted" ? item.id : undefined,
      })),
    ).map((item) => ({
      ...item,
      workspaceId:
        latest.sessions.find((s) => s.id === item.sessionId)?.workspaceId ||
        item.workspaceIds?.[0] ||
        item.workspaceId,
    }));
    return { items };
  }
  if (method === "lumo_settings_get") return settingsView();
  if (method !== "lumo_settings_save") throw Error("管家操作无效");
  if (args.revision !== revision()) throw Error("管家设置已更新，请重新载入后修改");
  if (!args.settings || typeof args.settings !== "object" || Array.isArray(args.settings))
    throw Error("管家设置无效");
  const value = args.settings as LumoSettings;
  if (!value.agentId || !agentIds().includes(value.agentId)) throw Error("管家 Agent 不可用");
  if (
    value.instructions !== undefined &&
    (typeof value.instructions !== "string" || value.instructions.length > 4000)
  )
    throw Error("工作偏好不能超过 4000 字");
  if (value.confirmDispatch !== undefined && typeof value.confirmDispatch !== "boolean")
    throw Error("派发确认设置无效");
  if (value.allowPluginWake !== undefined && typeof value.allowPluginWake !== "boolean")
    throw Error("插件唤醒设置无效");
  if (value.permissionMode !== undefined && !["auto", "ask", "full"].includes(value.permissionMode))
    throw Error("执行权限无效");
  if (
    value.roleIds !== undefined &&
    (!Array.isArray(value.roleIds) ||
      value.roleIds.some(
        (id) => typeof id !== "string" || !hub.roles.some((r) => r.id === id && !r.archivedAt),
      ))
  )
    throw Error("可选派的角色已更新，请重新载入");
  const selected = await selection({ ...value });
  if (args.revision !== revision()) throw Error("管家设置已更新，请重新载入后修改");
  const settings = normalizeLumoSettings({ ...value, ...selected });
  const latest = useHub.getState();
  latest.update({
    lumoSettings: settings,
    sessions: latest.sessions.map((s) =>
      s.kind === "lumo"
        ? { ...s, ...lumoSelection({ ...settings, ...selected }), nativeIds: {} }
        : s,
    ),
  });
  await useHub.getState().save();
  return settingsView();
}
