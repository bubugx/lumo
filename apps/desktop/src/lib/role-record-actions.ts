import { useHub } from "./store";
import { emptyRoleRecords, type RoleRecordsState } from "./role-records";
import type { Role } from "./types";
import { fixedConversationRoleId } from "./role-mode";
import { setComputerScope, useComputerWorkspace } from "./computer-workspace";
import { openSearchTarget } from "./search-navigation";
import { sessionActivity } from "./sessions";
import type { Hub } from "./hub-types";
import type { DraftReference } from "./text-references";

let writes: Promise<void> = Promise.resolve();
const openingReferences = new Map<string, DraftReference>();

export function takeOpeningRoleReference(sessionId: string) {
  const reference = openingReferences.get(sessionId);
  openingReferences.delete(sessionId);
  return reference;
}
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

export function recentRoleConversation(
  roleId: string,
  workspaceId: string,
  { roleRecords, sessions }: Pick<Hub, "roleRecords" | "sessions">,
) {
  const legacyIds = new Set(
    roleRecords?.conversations
      .filter((entry) => entry.roleId === roleId && entry.workspaceId === workspaceId)
      .map((entry) => entry.sessionId),
  );
  return sessions
    .filter(
      (session) =>
        session.workspaceId === workspaceId &&
        session.mode === "single" &&
        !session.kind &&
        !session.inboxId &&
        !session.lumoDelegation &&
        !session.archivedAt &&
        (session.fixedRoleId === roleId || (!session.fixedRoleId && legacyIds.has(session.id))),
    )
    .map((session) => ({
      session,
      activity: sessionActivity(session, session.messages, false).activity,
    }))
    .sort((left, right) => right.activity - left.activity)[0]?.session;
}

/** Navigation never sends a message or copies a team's private execution context. */
export async function openRoleConversation(
  role: Role,
  workspaceId: string,
  options: { newTopic?: boolean; reference?: DraftReference } = {},
) {
  let targetSession = "";
  let createdSession = "";
  try {
    await updateRoleRecords((records) => {
      const hub = useHub.getState();
      if (workspaceId && !hub.workspaces.some((workspace) => workspace.id === workspaceId))
        throw Error("项目已移除，请重新选择");
      const configured = hub.roles.find((item) => item.id === role.id);
      if (!configured) throw Error("该角色已移除，请刷新角色目录");
      const link =
        !options.newTopic &&
        !options.reference &&
        recentRoleConversation(role.id, workspaceId, hub);
      if (link) {
        targetSession = link.id;
        return records;
      }
      const session = hub.newSession("single", workspaceId, {
        activate: false,
        fixedRoleId: role.id,
      });
      if (!session) throw Error("无法创建角色对话，请重试");
      targetSession = session.id;
      createdSession = session.id;
      useHub.getState().update({
        sessions: useHub
          .getState()
          .sessions.map((item) =>
            item.id === session.id ? { ...item, name: `与${configured.name}对话` } : item,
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
  const hub = useHub.getState();
  const target = hub.sessions.find((item) => item.id === targetSession);
  if (
    !target ||
    target.archivedAt ||
    target.workspaceId !== workspaceId ||
    fixedConversationRoleId(target, hub.roleRecords) !== role.id
  )
    throw Error("角色会话已移除或变更，请重新选择");
  if (!["local", "all"].includes(useComputerWorkspace.getState().scopes.sessions))
    setComputerScope("sessions", "local");
  if (options.reference) openingReferences.set(targetSession, options.reference);
  openSearchTarget({ kind: "session", id: targetSession });
}
