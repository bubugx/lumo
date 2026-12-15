import { taskInboxStage, type TaskInboxItem } from "@lumo/protocol/task-inbox";

export function taskInboxNeedsAttention(item: TaskInboxItem) {
  if (item.state === "dismissed") return false;
  return (
    ["clarify", "ready", "review"].includes(taskInboxStage(item)) ||
    !!item.executionWaiting ||
    item.executionStatus === "error"
  );
}
