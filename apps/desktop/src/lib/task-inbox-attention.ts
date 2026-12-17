import { taskInboxStage, type TaskInboxItem } from "@lumo/protocol/task-inbox";

export function taskInboxNeedsAttention(item: TaskInboxItem) {
  if (item.state === "dismissed" || item.management?.archivedAt) return false;
  if (
    item.management?.error ||
    item.management?.checkpointError ||
    item.management?.workspace?.error
  )
    return true;
  if (item.management?.resumedApproval) return false;
  return (
    ["clarify", "review"].includes(taskInboxStage(item)) ||
    (taskInboxStage(item) === "ready" &&
      (!item.automation?.enabled || item.management?.queueConfirmationRequired)) ||
    !!item.executionWaiting ||
    item.executionStatus === "error"
  );
}
