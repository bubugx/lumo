import type { CollaborationState, CollaborationTask } from "@lumo/protocol/team-collaboration";
import { taskInboxStage, type TaskInboxItem } from "@lumo/protocol/task-inbox";
import { taskInboxNeedsAttention } from "./task-inbox-attention";
import { sharedInboxItem } from "./team-collaboration";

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
) {
  const boundIds = new Set(snapshot.bindings.map((binding) => binding.localId));
  const rows = teamId ? [] : items.filter((item) => !boundIds.has(item.id));
  const byRow = new Map<string, { task: CollaborationTask; execution?: TaskInboxItem }>();
  if (!snapshot.enabled || !includeTeams) return { rows, byRow };

  const itemsById = new Map(items.map((item) => [item.id, item]));
  const executionIds = new Map(
    snapshot.bindings
      .filter((binding) => binding.mode === "execution")
      .map((binding) => [binding.taskId, binding.localId]),
  );
  for (const task of snapshot.tasks) {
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
