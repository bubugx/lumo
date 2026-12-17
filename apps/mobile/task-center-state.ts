import { taskInboxStage, type TaskInboxItem, type TaskInboxStage } from "@lumo/protocol/task-inbox";

export type TaskFilter = "all" | TaskInboxStage | "archived";
export const taskFilters: { id: TaskFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "clarify", label: "待澄清" },
  { id: "ready", label: "待执行" },
  { id: "running", label: "执行中" },
  { id: "review", label: "待审核" },
  { id: "done", label: "已完成" },
  { id: "archived", label: "已归档" },
];
export const taskArchived = (item: TaskInboxItem) =>
  item.state === "dismissed" || !!item.management?.archivedAt;
export const taskMatches = (item: TaskInboxItem, filter: TaskFilter, query = "") => {
  if (filter === "archived" ? !taskArchived(item) : taskArchived(item)) return false;
  if (filter !== "all" && filter !== "archived" && taskInboxStage(item) !== filter) return false;
  const needle = query.trim().toLocaleLowerCase();
  return (
    !needle ||
    `${item.title}\n${item.instruction}\n${item.note}`.toLocaleLowerCase().includes(needle)
  );
};
export const taskFilterCounts = (items: TaskInboxItem[]) =>
  Object.fromEntries(
    taskFilters.map(({ id }) => [id, items.filter((item) => taskMatches(item, id)).length]),
  ) as Record<TaskFilter, number>;
export const taskCanStart = (item: TaskInboxItem) =>
  !taskArchived(item) &&
  !item.controlPending &&
  !item.recordedStage &&
  ["clarify", "ready"].includes(taskInboxStage(item));
