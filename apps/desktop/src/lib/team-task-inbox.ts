import { computerObjectId } from "./computer-identity";
import type { CollaborationState, CollaborationTask } from "@lumo/protocol/team-collaboration";
import {
  inboxCollaborationTaskId,
  taskInboxStage,
  type TaskInboxItem,
} from "@lumo/protocol/task-inbox";
import { taskInboxNeedsAttention } from "./task-inbox-attention";
import { sharedInboxItem, teamsWithAccess } from "./team-collaboration";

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
  const byRow = new Map<string, { task: CollaborationTask; execution?: TaskInboxItem }>();
  if (!includeTeams) return { rows, byRow };
  const accessible = new Set(teamsWithAccess(snapshot).map(({ id }) => id));
  if (!accessible.size) return { rows, byRow };

  const itemsById = new Map(items.map((item) => [item.id, item]));
  const executionIds = new Map(
    bindings
      .filter((binding) => binding.mode === "execution")
      .map((binding) => [binding.taskId, binding.localId]),
  );
  for (const task of snapshot.tasks) {
    if (!accessible.has(task.teamId)) continue;
    if (
      teamId
        ? task.teamId !== teamId
        : ![task.assignee, task.assigner, task.reviewer].includes(snapshot.memberId)
    )
      continue;

    const localId = executionIds.get(task.id);
    const execution =
      task.assignee === snapshot.memberId && localId ? itemsById.get(localId) : undefined;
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
  const taskIds = new Set(
    snapshot.tasks.filter((task) => teams.has(task.teamId)).map(({ id }) => id),
  );
  const bindings = new Map(snapshot.bindings.map(({ localId, taskId }) => [localId, taskId]));
  const version = JSON.stringify([
    snapshot.enabled,
    [...teams].sort(),
    [...taskIds].sort(),
    [...bindings].sort(([a], [b]) => a.localeCompare(b)),
  ]);
  return {
    version,
    hasTeams: teams.size > 0,
    canView(item: TaskInboxItem) {
      const taskId = bindings.get(item.id) ?? inboxCollaborationTaskId(item);
      return taskId === undefined || taskIds.has(taskId);
    },
  };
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
