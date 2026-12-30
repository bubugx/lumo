import type { CollaborationState, CollaborationTask } from "@lumo/protocol/team-collaboration";
import {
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
) {
  const boundIds = new Set(snapshot.bindings.map((binding) => binding.localId));
  const rows = teamId ? [] : items.filter((item) => !boundIds.has(item.id));
  const byRow = new Map<string, TeamTaskRow>();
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
  if (!execution)
    return snapshot.bindings.some(({ taskId, mode }) => taskId === task.id && mode === "execution")
      ? "execute"
      : undefined;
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
