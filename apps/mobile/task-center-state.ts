import { localize } from "./mobile-copy";
import { taskInboxStage, type TaskInboxItem, type TaskInboxStage } from "@lumo/protocol/task-inbox";
import type { ConnectionState } from "@lumo/protocol/remote-types";

export function taskCenterSupport(state: ConnectionState): boolean | undefined {
  if (state.status !== "connected" || state.authorization === "revoked") return;
  if (state.snapshotReady) return state.snapshot.capabilities?.includes("task_center") === true;
  if (state.taskCenterBootstrap) return true;
}

export type TaskFilter = "all" | TaskInboxStage | "archived";
export const taskFilters: { id: TaskFilter; label: string }[] = [
  {
    id: "all",
    get label() {
      return localize("全部", "All");
    },
  },
  {
    id: "clarify",
    get label() {
      return localize("待澄清", "Needs clarification");
    },
  },
  {
    id: "ready",
    get label() {
      return localize("待执行", "Ready to run");
    },
  },
  {
    id: "running",
    get label() {
      return localize("执行中", "Running");
    },
  },
  {
    id: "review",
    get label() {
      return localize("待审核", "Awaiting review");
    },
  },
  {
    id: "done",
    get label() {
      return localize("已完成", "Completed");
    },
  },
  {
    id: "archived",
    get label() {
      return localize("已归档", "Archived");
    },
  },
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
  (["clarify", "ready"].includes(taskInboxStage(item)) ||
    (!!item.executionLinked &&
      !!item.executionSessionMissing &&
      ["review", "done"].includes(taskInboxStage(item))));
