import { useHub } from "./store";
import { emptyRoleRecords, type RoleRecordsState } from "./role-records";
import type { Role } from "./types";

let writes: Promise<void> = Promise.resolve();
export function updateRoleRecords(change: (state: RoleRecordsState) => RoleRecordsState) {
  const operation = writes.then(async () => {
    const hub = useHub.getState();
    const previous = hub.roleRecords;
    const next = change(previous || emptyRoleRecords());
    if (next === previous) return;
    hub.update({ roleRecords: next });
    try {
      await hub.save();
    } catch (error) {
      if (useHub.getState().roleRecords === next)
        useHub.getState().update({ roleRecords: previous || emptyRoleRecords() });
      throw error;
    }
  });
  writes = operation.catch(() => {});
  return operation;
}

/** Navigation never sends a message or copies a team's private execution context. */
export async function openRoleConversation(role: Role, workspaceId: string) {
  let targetSession = "";
  let createdSession = "";
  try {
    await updateRoleRecords((records) => {
      const hub = useHub.getState();
      if (!hub.workspaces.some((workspace) => workspace.id === workspaceId))
        throw Error("请先选择一个项目，再与角色对话");
      const configured = hub.roles.find((item) => item.id === role.id);
      if (!configured) throw Error("该角色已移除，请刷新角色目录");
      if (configured.archivedAt) throw Error("该角色已归档；可查看旧记录，恢复后再开始新对话");
      if (!hub.detections.some((item) => item.id === configured.agentId && item.installed))
        throw Error("该角色的 Agent 尚未就绪，请先检查角色配置");
      const link = [...records.conversations]
        .reverse()
        .find(
          (item) =>
            item.roleId === role.id &&
            item.workspaceId === workspaceId &&
            hub.sessions.some(
              (session) =>
                session.id === item.sessionId &&
                session.workspaceId === workspaceId &&
                session.mode === "single" &&
                !session.archivedAt,
            ),
        );
      if (link) {
        targetSession = link.sessionId;
        return records;
      }
      const session = hub.newSession("single", workspaceId, { activate: false });
      if (!session) throw Error("无法创建角色对话，请重试");
      targetSession = session.id;
      createdSession = session.id;
      useHub.getState().update({
        sessions: useHub.getState().sessions.map((item) =>
          item.id === session.id
            ? {
                ...item,
                name: `与${configured.name}对话`,
                renamed: true,
                titleStatus: "generated",
                agentId: configured.agentId,
                profileId: configured.profileId,
                nativeModel: configured.nativeModel,
                reasoningEffort: configured.reasoningEffort,
                providerInstanceId: configured.providerInstanceId,
                roleIds: [role.id],
              }
            : item,
        ),
      });
      return {
        ...records,
        conversations: [
          ...records.conversations,
          {
            roleId: role.id,
            workspaceId,
            sessionId: session.id,
            createdAt: Date.now(),
          },
        ],
      };
    });
  } catch (error) {
    const hub = useHub.getState();
    if (
      createdSession &&
      hub.sessions.some((session) => session.id === createdSession && !session.messages.length)
    )
      hub.update({ sessions: hub.sessions.filter((session) => session.id !== createdSession) });
    throw error;
  }
  useHub
    .getState()
    .update({ activeSession: targetSession, activeWorkspace: workspaceId, page: "workbench" });
}
