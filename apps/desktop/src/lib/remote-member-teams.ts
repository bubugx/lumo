import {
  collaborationOwnsExecution,
  matchesCollaborationTask,
  memberTeamTaskPageSize,
  type CollaborationCommandInput,
  type CollaborationState,
  type CollaborationTaskFilter,
  type CollaborationTaskSummary,
  type RemoteCollaborationPage,
  type RemoteCollaborationReceipt,
  type RemoteCollaborationTask,
} from "@lumo/protocol/team-collaboration";
import { call } from "./bridge";
import { setCollaborationEnabled, teamsWithAccess } from "./team-collaboration";

const actions = new Set([
  "create-team",
  "join",
  "leave-team",
  "create-task",
  "assign",
  "withdraw",
  "delete-task",
  "accept",
  "decline",
  "progress",
  "deliver",
  "review",
  "comment",
  "reply-comment",
  "discuss",
  "discuss-in-chat",
  "reply",
  "resolve",
]);

function taskView(state: CollaborationState, id: unknown): RemoteCollaborationTask | undefined {
  if (!state.enabled) return;
  const accessible = new Set(teamsWithAccess(state).map(({ id }) => id));
  const task = state.tasks.find((entry) => entry.id === id && accessible.has(entry.teamId));
  if (!task) return;
  const { contexts: _contexts, ...visible } = task;
  const parent = state.tasks.find(
    (entry) => entry.id === task.parentId && entry.teamId === task.teamId,
  );
  return {
    task: visible,
    parent: parent && { id: parent.id, title: parent.title },
    children: state.tasks
      .filter((entry) => entry.parentId === task.id && entry.teamId === task.teamId)
      .map(({ id, title, stage, assignee }) => ({ id, title, stage, assignee })),
    localId: state.bindings.find((binding) =>
      collaborationOwnsExecution(task, binding, state.memberId),
    )?.localId,
  };
}

export async function manageRemoteMemberTeams(method: string, args: Record<string, unknown>) {
  if (method === "member_team_delivery_draft" || method === "member_team_delivery_file") {
    return call("team_collaboration_delivery_access", {
      request: {
        action:
          method === "member_team_delivery_draft"
            ? "draft"
            : args.preview === true
              ? "preview"
              : "read",
        taskId: args.taskId,
        artifact: args.artifact,
        offset: args.offset,
      },
    });
  }
  if (method === "member_teams_set_enabled") {
    if (typeof args.enabled !== "boolean") throw Error("团队协作设置无效");
    await setCollaborationEnabled(args.enabled);
    return { enabled: args.enabled };
  }
  if (method === "member_teams_command") {
    const request = args.request as
      (CollaborationCommandInput & { commandId?: string }) | undefined;
    if (!request || !actions.has(request.action) || typeof request.commandId !== "string")
      throw Error("不支持的远程团队操作");
    if (
      args.localId !== undefined &&
      (request.action !== "create-task" || typeof args.localId !== "string")
    )
      throw Error("分派来源任务无效");
    const { result, state } = await call<{
      result: Omit<RemoteCollaborationReceipt, "detail">;
      state: CollaborationState;
    }>("team_collaboration_command", { request, localId: args.localId });
    return result.taskId ? { ...result, detail: taskView(state, result.taskId) } : result;
  }
  if (method !== "member_teams_list" && method !== "member_team_task_get")
    throw Error("不支持的远程团队操作");
  const state = await call<CollaborationState>("team_collaboration_state", {
    refreshNow: method === "member_teams_list" && args.refresh === true,
  });
  const teams = state.enabled
    ? state.teams.filter((team) => team.members.some((member) => member.id === state.memberId))
    : [];
  if (method === "member_team_task_get") {
    const detail = taskView(state, args.id);
    if (!detail) throw Error("无法查看该团队任务");
    return detail;
  }
  const offset = args.offset ?? 0;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    throw Error("任务页码无效");
  const filter = (args.filter ?? "all") as CollaborationTaskFilter;
  if (!["all", "assigned", "sent", "action"].includes(filter)) throw Error("任务筛选无效");
  const team = teams.find((entry) => entry.id === args.teamId) ?? teams[0];
  const accessDisabled = team?.members.find(
    (member) => member.id === state.memberId,
  )?.accessDisabled;
  const tasks = state.tasks
    .filter(
      (task) =>
        !accessDisabled &&
        task.teamId === team?.id &&
        matchesCollaborationTask(task, state.memberId, filter),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return {
    enabled: state.enabled,
    connected: state.connected,
    memberId: state.memberId,
    profileName: state.profile?.name,
    error: state.error,
    teams: teams.map(({ id, name }) => ({ id, name })),
    team: team && {
      ...team,
      members: team.members
        .filter((member) => !accessDisabled || member.id === state.memberId)
        .map(({ avatar: _avatar, ...member }) => member),
    },
    accessDisabled,
    tasks: tasks
      .slice(offset, offset + memberTeamTaskPageSize)
      .map(
        ({
          id,
          teamId,
          parentId,
          title,
          group,
          type,
          assigner,
          assignee,
          reviewer,
          stage,
          revision,
          updatedAt,
          summaryOnly,
        }): CollaborationTaskSummary => ({
          id,
          teamId,
          parentId,
          title,
          group,
          type,
          assigner,
          assignee,
          reviewer,
          stage,
          revision,
          updatedAt,
          summaryOnly,
        }),
      ),
    total: tasks.length,
  } satisfies RemoteCollaborationPage;
}
