import { create } from "zustand";
import type { Hub } from "./hub-types";
import { deviceCoordinator, devices } from "./devices";
import { revealHistoryMessage } from "./message-focus";
import { useToolDock } from "./tool-dock";
import { collaborationDeviceTasks, collaborationRequests } from "./collaboration-data";
import { t } from "./i18n";

export type CollaborationAction = {
  action: string;
  taskId?: string;
  attemptId?: string;
  requestId?: string;
  path?: string;
};
export interface CollaborationTarget {
  sessionId: string;
  taskId: string;
  attemptId: string;
  roleId?: string;
  label: string;
  deviceId?: string;
  remoteSessionId?: string;
}
export const useCollaborationNavigation = create<{
  targets: Record<string, CollaborationTarget>;
  remote?: {
    sessionId: string;
    taskId: string;
    deviceId: string;
    deviceName: string;
    remoteSessionId: string;
    view: "session" | "changes";
  };
  inspection?: import("../components/CollaborationInspection").CollaborationInspectionTarget;
  recovery?: { sessionId: string; taskId: string };
  roleManagement?: { sessionId: string; roleId: string };
}>(() => ({ targets: {} }));

export function clearCollaborationTarget(sessionId: string) {
  useCollaborationNavigation.setState((state) => {
    const targets = { ...state.targets };
    delete targets[sessionId];
    return { targets };
  });
}
export function resolveCollaborationTarget(hub: Hub, target: CollaborationTarget) {
  const session = hub.sessions.find((s) => s.id === target.sessionId);
  if (!session || session.archivedAt) throw Error("原会话已移除或归档，草稿已保留");
  if (target.deviceId && target.deviceId !== "local") {
    const task = deviceCoordinator.runs
      .filter((r) => r.origin?.sessionId === session.id)
      .flatMap((r) => r.tasks)
      .find((t) => t.id === target.attemptId);
    if (!task || task.id !== target.taskId || task.sessionId !== target.remoteSessionId)
      throw Error("远端任务目标已变化，请重新选择，草稿已保留");
    if (!["running", "approval"].includes(task.status) || task.stopStatus)
      throw Error("原执行已结束或待核对，请先检查原现场再安排接续，草稿已保留");
    if (devices.snapshotFor(task.deviceId)?.status !== "connected")
      throw Error("目标电脑离线，请先核对原任务，草稿已保留");
    return { session, task, remote: true as const };
  }
  const task = session.teamRun?.tasks.find((t) => t.id === target.taskId);
  const current =
    session.teamRun?.collaboration?.attempts.filter((a) => a.taskId === target.taskId).at(-1)
      ?.attemptId || session.messages.find((m) => m.id === task?.messageId)?.runId;
  if (
    !task ||
    current !== target.attemptId ||
    !["running", "pending"].includes(task.status) ||
    session.teamRun?.status !== "active"
  )
    throw Error("任务已结束、暂停或改派，请重新选择补充目标，草稿已保留");
  return { session, task, remote: false as const };
}

export function focusCollaborationMessage(
  hub: Hub,
  sessionId: string,
  messageId: string,
  approval = false,
) {
  const session = hub.sessions.find((item) => item.id === sessionId);
  if (!session || session.archivedAt)
    throw Error(t("原会话已移除或归档", "The source conversation was removed or archived"));
  const message = session.messages.find((item) => item.id === messageId);
  if (!message)
    throw Error(t("原执行记录暂不可用", "The original execution record is unavailable"));
  if (session.collaborationView === "summary")
    hub.update({
      sessions: hub.sessions.map((item) =>
        item === session ? { ...item, collaborationView: "full" } : item,
      ),
    });
  revealHistoryMessage(
    sessionId,
    messageId,
    approval && message.approval ? { approvalId: message.approval.id } : "message",
  );
}

/** Navigation and draft targeting only. No model run, approval or file mutation
 * may be triggered merely by reading the collaboration plugin. */
export async function navigateCollaboration(hub: Hub, args: CollaborationAction) {
  const session = hub.sessions.find((s) => s.id === hub.activeSession);
  if (!session) throw Error("请先打开协作会话");
  const remoteTasks = collaborationDeviceTasks(session, deviceCoordinator.runs);
  const remote = remoteTasks.find(
    (item) =>
      item.id === (args.attemptId || args.taskId) && (!args.taskId || item.id === args.taskId),
  );
  const task = session.teamRun?.tasks.find((t) => t.id === args.taskId);
  const attempt = session.teamRun?.collaboration?.attempts.find(
    (a) => a.attemptId === args.attemptId && a.taskId === task?.id,
  );
  const message = remote
    ? session.messages.findLast((item) => item.deviceExecution?.taskId === remote.id)
    : task && args.attemptId
      ? session.messages.findLast(
          (item) =>
            item.role === "assistant" &&
            item.runId === args.attemptId &&
            ((item.teamRunId === session.teamRun?.id && item.teamTaskId === task.id) ||
              (item.id === task.messageId && !item.teamRunId && !item.teamTaskId)),
        )
      : session.messages.find((item) => item.id === task?.messageId);

  if (args.action === "focus" && args.requestId) {
    const request = collaborationRequests(session, hub.roles, remoteTasks).find(
      (item) =>
        item.id === args.requestId &&
        item.kind !== "reconcile" &&
        (!args.taskId || item.taskId === args.taskId) &&
        (!args.attemptId || item.attemptId === args.attemptId),
    );
    if (!request)
      throw Error(
        t("该请求已处理或有更新，请刷新后重试", "This request has changed. Refresh and try again."),
      );
    if (request.deviceId !== "local")
      return navigateCollaboration(hub, {
        action: "source-session",
        taskId: request.taskId,
        attemptId: request.attemptId,
      });
    if (request.messageId) {
      focusCollaborationMessage(hub, session.id, request.messageId, true);
    } else {
      const card = document.querySelector<HTMLElement>(
        `.conversation[data-session-id="${CSS.escape(session.id)}"] [data-team-request-id="${CSS.escape(request.id)}"]`,
      );
      if (!card || !card.getClientRects().length)
        throw Error(
          t(
            "确认卡暂不可用，请打开原会话后重试",
            "Open the source conversation to view this request.",
          ),
        );
      card.scrollIntoView({ block: "nearest" });
      card.focus({ preventScroll: true });
    }
    return { opened: true };
  }
  if (!remote && !task) throw Error("任务不属于当前会话或已被调整，请刷新");
  if (args.action === "reconcile") {
    if (!remote) throw Error("此任务没有待核对的远端派发");
    if (remote.execution?.isolated) {
      useCollaborationNavigation.setState({
        recovery: { sessionId: session.id, taskId: remote.id },
      });
      return { opened: true };
    }
    await deviceCoordinator.reconcile(remote.id);
    return { reconciled: true };
  }
  if (args.action === "manage-role") {
    const roleId = remote?.execution?.roleId || task?.roleId || message?.roleId;
    if (!roleId || !hub.roles.some((role) => role.id === roleId))
      throw Error("原角色已移除，当前记录仍可查看");
    useCollaborationNavigation.setState({ roleManagement: { sessionId: session.id, roleId } });
    return { opened: true };
  }
  if (args.action === "supplement") {
    const target: CollaborationTarget = remote
      ? {
          sessionId: session.id,
          taskId: remote.id,
          attemptId: remote.id,
          roleId: remote.execution?.roleId,
          label: `${remote.execution?.roleName || "协作任务"} · ${remote.deviceName}`,
          deviceId: remote.deviceId,
          remoteSessionId: remote.sessionId,
        }
      : {
          sessionId: session.id,
          taskId: task!.id,
          attemptId: args.attemptId || message?.runId || "",
          roleId: task!.roleId,
          label: `${hub.roles.find((r) => r.id === task!.roleId)?.name || "成员"} · ${task!.title}`,
          deviceId: "local",
        };
    resolveCollaborationTarget(hub, target);
    const previous = useCollaborationNavigation.getState().targets[session.id];
    if (previous && previous.attemptId !== target.attemptId)
      throw Error("输入框已有补充目标，请先移除原目标再选择");
    useCollaborationNavigation.setState((s) => ({
      targets: { ...s.targets, [session.id]: target },
    }));
    window.dispatchEvent(new CustomEvent("lumo:collaboration-compose"));
    return { targeted: true };
  }
  if (remote && ["source-session", "changes", "artifact"].includes(args.action)) {
    if (!remote.sessionId) throw Error("尚未收到远端会话回执，请先核对任务");
    const imported = session.teamRun?.collaboration?.imports
      ?.filter((item) => item.source.deviceTaskId === remote.id)
      .at(-1);
    useCollaborationNavigation.setState({
      inspection: {
        sessionId: session.id,
        taskId: remote.id,
        deviceId: remote.deviceId,
        deviceName: remote.deviceName,
        remoteSessionId: remote.sessionId,
        manifestId: imported?.manifest.id,
        path: args.path,
        view: args.action === "source-session" ? "session" : "changes",
      },
    });
    return { opened: true };
  }
  if (args.action === "changes" && task) {
    const manifest = session.teamRun?.collaboration?.manifests
      .filter((m) => m.taskId === task.id && (!args.attemptId || m.attemptId === args.attemptId))
      .at(-1);
    if (!manifest) {
      if (!message)
        throw Error(t("原执行记录暂不可用", "The original execution record is unavailable"));
      focusCollaborationMessage(hub, session.id, message.id);
      hub.notify("该次执行没有不可变成果快照，已定位原执行记录查看现场变更");
      return { opened: true, immutable: false };
    }
    useCollaborationNavigation.setState({
      inspection: {
        sessionId: session.id,
        taskId: task.id,
        deviceId: "local",
        deviceName: "本机",
        workflowId: session.teamRun!.id,
        manifestId: manifest.id,
        path: args.path,
        view: "changes",
      },
    });
    return { opened: true, immutable: true };
  }
  if (args.action === "artifact" && args.path && task) {
    const artifact = session.teamRun?.governance?.artifacts
      .filter(
        (item) =>
          item.taskId === task.id &&
          item.path === args.path &&
          (!args.attemptId || !item.attemptId || item.attemptId === args.attemptId),
      )
      .at(-1);
    const owned =
      !!artifact ||
      session.teamRun?.collaboration?.manifests.some(
        (m) =>
          m.taskId === task.id &&
          m.attemptId === attempt?.attemptId &&
          m.files.some((f) => f.path === args.path),
      );
    if (!owned) throw Error("该成果不属于当前任务");
    const cwd =
      artifact?.workingDirectory ||
      attempt?.workingDirectory ||
      hub.workspaces.find((w) => w.id === session.workspaceId)?.path;
    useToolDock.getState().openFile({ path: args.path, cwd, sessionId: session.id });
    hub.update({ tool: "files", pluginId: "", pluginSurface: "" });
    return { opened: true };
  }
  if (args.action === "source-session" || args.action === "focus") {
    if (!message)
      throw Error(t("原执行记录暂不可用", "The original execution record is unavailable"));
    focusCollaborationMessage(hub, session.id, message.id);
    return { opened: true };
  }
  throw Error(t("当前任务不支持该操作", "This action is unavailable for the current task"));
}

export function openTeamConsole(hub: Hub) {
  const plugin = hub.plugins.find((p) => p.id === "lumo.team-console" && p.enabled);
  if (!plugin) {
    hub.notify("请先在插件管理中启用团队执行台");
    return;
  }
  const dock = useToolDock.getState();
  dock.open(
    "plugin",
    { pluginId: plugin.id, title: "团队执行台", sessionId: hub.activeSession },
    dock.tabs.find((t) => t.pluginId === plugin.id && t.sessionId === hub.activeSession)?.id,
  );
  hub.update({ tool: "files", pluginId: plugin.id, pluginSurface: "tool" });
}
