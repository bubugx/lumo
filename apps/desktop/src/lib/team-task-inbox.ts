import { computerObjectId, computerReference } from "./computer-identity";
import {
  collaborationOwnsExecution,
  type CollaborationState,
  type CollaborationTask,
} from "@lumo/protocol/team-collaboration";
import {
  inboxCollaborationTaskId,
  taskInboxCanMove,
  taskInboxStage,
  type TaskInboxItem,
  type TaskInboxStage,
} from "@lumo/protocol/task-inbox";
import { taskInboxNeedsAttention } from "./task-inbox-attention";
import { sharedInboxItem, teamsWithAccess } from "./team-collaboration";

type TeamTaskRow = { task: CollaborationTask; execution?: TaskInboxItem };

export function taskAssignmentRunning(item: TaskInboxItem) {
  return (
    taskInboxStage(item) === "running" ||
    !!item.controlPending ||
    ["queued", "running", "approval"].includes(item.executionStatus || "")
  );
}

export function teamTaskBoardStage(task: CollaborationTask, execution?: TaskInboxItem) {
  if (
    execution &&
    (task.stage === "ready" || task.stage === "clarify") &&
    taskInboxStage(execution) === "running"
  ) {
    return "running";
  }
  return task.stage;
}

export function teamTaskInbox(
  items: TaskInboxItem[],
  snapshot: CollaborationState,
  includeTeams: boolean,
  teamId?: string,
  deviceId?: string,
) {
  const bindings = snapshot.bindings.map((binding) => ({
    ...binding,
    localId: deviceId ? computerObjectId(deviceId, binding.localId) : binding.localId,
  }));
  const boundIds = new Set(bindings.map((binding) => binding.localId));
  const rows = teamId
    ? []
    : items.filter(
        (item) => !boundIds.has(item.id) && inboxCollaborationTaskId(item) === undefined,
      );
  const byRow = new Map<string, TeamTaskRow>();
  if (!includeTeams) return { rows, byRow };
  const accessible = new Set(teamsWithAccess(snapshot).map(({ id }) => id));
  if (!accessible.size) return { rows, byRow };

  const itemsById = new Map(items.map((item) => [item.id, item]));
  const taskBindings = new Map(bindings.map((binding) => [binding.taskId, binding]));
  for (const task of snapshot.tasks) {
    if (!accessible.has(task.teamId)) continue;
    if (
      teamId
        ? task.teamId !== teamId
        : ![task.assignee, task.assigner, task.reviewer].includes(snapshot.memberId)
    )
      continue;

    const binding = taskBindings.get(task.id);
    const execution =
      binding && collaborationOwnsExecution(task, binding, snapshot.memberId)
        ? itemsById.get(binding.localId)
        : undefined;
    const stage = teamTaskBoardStage(task, execution);
    const shared = sharedInboxItem({ ...task, stage }, snapshot);
    const row =
      execution && !teamId
        ? { ...execution, title: task.title, source: shared.source, stage: shared.stage }
        : shared;
    rows.push(row);
    byRow.set(row.id, { task, execution });
  }
  return { rows, byRow };
}

export function collaborationInboxVisibility(snapshot: CollaborationState) {
  const teams = new Set(teamsWithAccess(snapshot).map(({ id }) => id));
  const tasks = new Map(
    snapshot.tasks.filter((task) => teams.has(task.teamId)).map((task) => [task.id, task]),
  );
  const boundIds = new Set(snapshot.bindings.map(({ localId }) => localId));
  const visibleBindings = snapshot.bindings.filter((binding) => {
    const task = tasks.get(binding.taskId);
    return (
      task &&
      (binding.mode === "outgoing" || collaborationOwnsExecution(task, binding, snapshot.memberId))
    );
  });
  const visibleIds = new Set(visibleBindings.map(({ localId }) => localId));
  const version = JSON.stringify([
    snapshot.enabled,
    [...teams].sort(),
    [...tasks.keys()].sort(),
    [...boundIds].sort(),
    [...visibleIds].sort(),
  ]);
  return {
    version,
    hasTeams: teams.size > 0,
    canView(item: TaskInboxItem) {
      if (boundIds.has(item.id)) return visibleIds.has(item.id);
      const taskId = inboxCollaborationTaskId(item);
      return taskId === undefined || tasks.has(taskId);
    },
  };
}

export function teamDeliveryBlockers(task: CollaborationTask, tasks: CollaborationTask[]) {
  const blockingDiscussion = task.threads.some((thread) => thread.blocking && !thread.resolved);
  const pendingChildren = tasks.some(
    (child) => child.parentId === task.id && child.stage !== "done",
  );
  return { blockingDiscussion, pendingChildren, blocked: blockingDiscussion || pendingChildren };
}

export function teamTaskBoardMove(
  { task, execution }: TeamTaskRow,
  snapshot: CollaborationState,
  target: TaskInboxStage,
): "accept" | "execute" | "deliver" | "review" | undefined {
  if (
    !snapshot.enabled ||
    task.summaryOnly ||
    task.stage === target ||
    !teamsWithAccess(snapshot).some(({ id }) => id === task.teamId)
  )
    return;
  if (task.stage === "review")
    return target === "done" &&
      task.reviewer === snapshot.memberId &&
      task.deliveries.length &&
      !teamDeliveryBlockers(task, snapshot.tasks).blocked
      ? "review"
      : undefined;
  if (task.assignee !== snapshot.memberId || task.stage === "done") return;
  if (task.stage === "offered") return target === "ready" ? "accept" : undefined;
  const binding = snapshot.bindings.find((entry) => entry.taskId === task.id);
  if (binding && !collaborationOwnsExecution(task, binding, snapshot.memberId)) return;
  if (execution && binding?.localId !== (computerReference(execution.id)?.id ?? execution.id))
    return;
  if (
    execution?.state === "dismissed" ||
    execution?.controlPending ||
    execution?.management?.archivedAt
  )
    return;
  if (target === "review")
    return (!execution || !taskAssignmentRunning(execution)) &&
      !teamDeliveryBlockers(task, snapshot.tasks).blocked
      ? "deliver"
      : undefined;
  if (!(
    target === "ready" ||
    (target === "clarify" && task.stage === "ready") ||
    (target === "running" && task.stage !== "running")
  ))
    return;
  if (!execution) return binding ? "execute" : undefined;
  const native = taskInboxStage(execution);
  if (native === "review" || native === "done") return;
  if (taskAssignmentRunning(execution) && native !== "running") return;
  // Allow the usual configuration prompt when the assignee has yet to select an executor.
  return native === target ||
    (target === "running" && native === "ready") ||
    taskInboxCanMove(execution, target)
    ? "execute"
    : undefined;
}

export function teamTaskNeedsAttention(
  task: CollaborationTask,
  memberId: string,
  execution?: TaskInboxItem,
) {
  if (task.summaryOnly || task.stage === "done") return false;
  if (task.stage === "review") return task.reviewer === memberId;
  return (
    task.assignee === memberId &&
    (task.stage === "offered" ||
      teamTaskBoardStage(task, execution) === "clarify" ||
      teamTaskReworkPending(task, execution) ||
      teamTaskDeliveryPending(task, execution) ||
      (!!execution && taskInboxNeedsAttention(execution)))
  );
}

export function teamTaskReworkPending(task: CollaborationTask, execution?: TaskInboxItem) {
  return (
    (task.stage === "running" || task.stage === "ready") &&
    task.deliveries.at(-1)?.verdict === "rework" &&
    (!execution || ["clarify", "ready"].includes(taskInboxStage(execution)))
  );
}

export function teamTaskDeliveryPending(task: CollaborationTask, execution?: TaskInboxItem) {
  return (
    !!execution &&
    ["ready", "clarify", "running"].includes(task.stage) &&
    taskInboxStage(execution) === "review"
  );
}
