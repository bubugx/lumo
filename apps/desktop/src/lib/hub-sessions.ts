import { sessionProjectDirectories } from "./projects";
import type { Hub } from "./hub-types";
import type { Session } from "./types";
import { agentSelection, lastAgentSelection } from "./agent-selection";
import { lumoSelection } from "./lumo-settings";
import { uid } from "./bridge";
import {
  canRemoveConversationMessage,
  forkSessionSnapshot,
  isTeamReply,
  sessionBusy,
  sessionResult,
} from "./sessions";
import { withViewedSessionResult } from "./remote-session-version";
import { defaultLaunchSelection, inspectLaunchSelection, canStartLaunch } from "./launch-selection";
import { inspectRoleAssignment } from "./role-mode";

type SessionActions = Pick<
  Hub,
  | "newSession"
  | "removeSession"
  | "pinSession"
  | "archiveSession"
  | "renameSession"
  | "forkSession"
  | "removeMessages"
  | "markSessionViewed"
>;
export function sessionActions(
  get: () => Hub,
  patchSession: (id: string, fn: (session: Session) => Session) => void,
): SessionActions {
  return {
    newSession(mode = "single", workspaceId = "", options = {}) {
      const s = get();
      if (options.id && s.sessions.some((session) => session.id === options.id)) return null;
      const fixedRole = options.fixedRoleId
        ? s.roles.find((role) => role.id === options.fixedRoleId)
        : undefined;
      const project = s.workspaces.find((entry) => entry.id === workspaceId);
      if (options.fixedRoleId) {
        if (mode !== "single" || options.kind || options.skydive)
          throw Error("请选择单角色会话以绑定执行角色");
        if (!fixedRole) throw Error("该角色已移除，请重新选择");
        if (workspaceId && (!project || project.hidden))
          throw Error("项目已移除或不可用，请重新选择");
        const status = inspectRoleAssignment(s, fixedRole);
        if (!canStartLaunch(status)) throw Error(status.reason);
      } else if (options.selection) {
        const status = inspectLaunchSelection(s, options.selection);
        if (!canStartLaunch(status)) throw Error(status.reason);
      }
      const recommended =
        fixedRole ||
        options.selection ||
        (mode === "single" && !options.kind
          ? defaultLaunchSelection(
              s,
              Object.fromEntries(s.agents.map((agent) => [agent.id, agentSelection(agent.id)])),
              lastAgentSelection(),
            )
          : undefined);
      const agentId =
        recommended?.agentId ||
        (mode === "single" && !options.kind
          ? ""
          : s.detections.find(
              (d) =>
                d.installed &&
                (options.kind !== "lumo" ||
                  s.agents.find((a) => a.id === d.id)?.protocol !== "a2a"),
            )?.id || "codex");
      const remembered = recommended || agentSelection(agentId);
      const session: Session = {
        id: options.id || uid(),
        kind: options.kind,
        skydive: options.skydive,
        fixedRoleId: fixedRole?.id,
        workspaceId: s.workspaces.some((w) => w.id === workspaceId) ? workspaceId : "",
        ...(project?.roots
          ? {
              directory: project.path || undefined,
              projectDirectories: sessionProjectDirectories(project),
              projectRevision: project.revision,
            }
          : {}),
        name: options.kind === "lumo" ? "Lumo" : mode === "team" ? "新的角色任务" : "新的任务",
        renamed: options.kind === "lumo" ? true : undefined,
        titleStatus: "pending",
        agentId,
        nativeModel: remembered.nativeModel,
        reasoningEffort: remembered.reasoningEffort,
        providerInstanceId: remembered.providerInstanceId,
        profileId: s.profiles.some((p) => p.id === remembered.profileId)
          ? remembered.profileId
          : "",
        mode,
        roleIds: fixedRole ? [fixedRole.id] : [],
        permissionMode: options.skydive ? "full" : s.defaultPermissionMode || "auto",
        contextIds: [],
        status: "idle",
        messages: [],
        nativeIds: {},
        created: Date.now(),
        ...(options.kind === "lumo" ? lumoSelection(s.lumoSettings || {}) : {}),
      };
      s.update({
        sessions: [session, ...s.sessions],
        ...(options.activate === false || options.skydive
          ? {}
          : {
              activeSession: session.id,
              activeWorkspace: session.workspaceId,
              page: "workbench" as const,
            }),
      });
      return session;
    },
    removeSession(id) {
      const session = get().sessions.find((s) => s.id === id);
      if (session && sessionBusy(session)) {
        get().notify("请先停止任务再删除会话");
        return;
      }
      get().update({
        sessions: get().sessions.filter((s) => s.id !== id),
        activeSession: get().activeSession === id ? "" : get().activeSession,
        activeWorkspace: get().activeSession === id ? "" : get().activeWorkspace,
      });
    },
    pinSession(id) {
      patchSession(id, (session) => ({
        ...session,
        pinnedAt: session.pinnedAt ? undefined : Date.now(),
      }));
    },
    archiveSession(id, archived = true) {
      const s = get();
      if (
        archived &&
        s.sessions.some((session) => session.id === id && session.workflowInProgress)
      ) {
        s.notify("请先停止工作流再归档会话");
        return;
      }
      s.update({
        sessions: s.sessions.map((t) =>
          t.id === id ? { ...t, archivedAt: archived ? Date.now() : undefined } : t,
        ),
        ...(archived && s.activeSession === id ? { activeSession: "", activeWorkspace: "" } : {}),
      });
    },
    renameSession(id, name) {
      const value = name.trim();
      if (!value || value.length > 120) {
        get().notify("会话名称需为 1–120 个字符");
        return;
      }
      patchSession(id, (session) => ({
        ...session,
        name: value,
        renamed: true,
      }));
    },
    removeMessages(id, messageIds) {
      const s = get(),
        source = s.sessions.find((t) => t.id === id);
      if (!source) return;
      const requested = new Set(messageIds);
      const matches = source.messages.filter(
        (message) => requested.has(message.id) && !message.removedFromConversation,
      );
      if (!matches.length) return;
      if (matches.some((message) => !canRemoveConversationMessage(source, message))) {
        s.notify("请先停止相关执行或恢复归档会话，再移除消息");
        return;
      }
      const teamReplies = new Set(matches.filter(isTeamReply).map((message) => message.id));
      const removed = new Set(
        matches.filter((message) => !teamReplies.has(message.id)).map((message) => message.id),
      );
      patchSession(id, (t) => ({
        ...t,
        messages: t.messages
          .filter((m) => !removed.has(m.id))
          .map((m) => (teamReplies.has(m.id) ? { ...m, removedFromConversation: true } : m)),
        ...(removed.size > 0 && {
          removedDeviceTaskIds: [
            ...new Set([
              ...(t.removedDeviceTaskIds || []),
              ...matches.flatMap((message) =>
                removed.has(message.id) && message.deviceExecution
                  ? [message.deviceExecution.taskId]
                  : [],
              ),
            ]),
          ],
          nativeIds: {},
          teamRun: undefined,
          execution: undefined,
          checkpointRestore: undefined,
        }),
      }));
    },
    markSessionViewed(id, resultId) {
      const source = get().sessions.find((session) => session.id === id);
      const result = source && sessionResult(source);
      if (!result || (resultId !== undefined && resultId !== result.id)) return false;
      if (!result.viewed)
        patchSession(id, (session) => withViewedSessionResult(session, result.id));
      return true;
    },
    forkSession(id, range) {
      const s = get(),
        source = s.sessions.find((t) => t.id === id);
      if (!source) return null;
      if (
        range &&
        (!source.messages.some((m) => m.id === range.toMessageId) ||
          (range.fromMessageId && !source.messages.some((m) => m.id === range.fromMessageId)))
      )
        return null;
      const fork = forkSessionSnapshot(source, range);
      s.update({
        sessions: [fork, ...s.sessions],
        activeSession: fork.id,
        activeWorkspace: fork.workspaceId,
        page: "workbench",
      });
      return fork;
    },
  };
}
