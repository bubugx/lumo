import {
  taskInboxStage,
  taskInboxWorkspaceIds,
  taskInboxWorkspaceMode,
  type TaskInboxDraft,
  type TaskInboxItem,
} from "@lumo/protocol/task-inbox";
import { t } from "./i18n";

export const taskExecutionActionsCapability = "task_execution_actions_v1";

export function followUpTaskDraft(item: TaskInboxItem): TaskInboxDraft {
  const roleId = item.automation?.roleMode === "specified" ? item.automation.roleId : undefined;
  return {
    manualDispatch: true,
    title: t("后续任务 · {0}", "Follow-up · {0}", item.title).slice(0, 160),
    instruction: item.instruction,
    note: "",
    workspaceId: item.workspaceId,
    workspaceIds: taskInboxWorkspaceIds(item),
    workspaceMode:
      item.workspaceId &&
      (item.management?.workspace?.kind === "worktree" ||
        taskInboxWorkspaceMode(item) === "worktree")
        ? "worktree"
        : "project",
    agentId: item.agentId,
    profileId: item.profileId,
    nativeModel: item.nativeModel,
    reasoningEffort: item.reasoningEffort,
    permissionMode: "default",
    parameters: {},
    automation: {
      roleMode: roleId ? "specified" : "auto",
      roleId,
      dependencies: [],
      rules: "",
    },
  };
}

export function taskExecutionActions(item: TaskInboxItem) {
  const hasExecution = !!item.sessionId && item.executionLinked && !item.recordedStage;
  const stage = taskInboxStage(item);
  const ready = item.management?.workspace?.status;
  const settled =
    (stage === "ready" || stage === "review" || stage === "done") &&
    !item.controlPending &&
    !item.executionWaiting &&
    !["queued", "running", "approval", "uncertain"].includes(item.executionStatus || "") &&
    !item.management?.workspaceCleanupRequested &&
    (!ready || ready === "ready") &&
    !item.executionSessionMissing &&
    !item.management?.archivedAt;
  return {
    hasExecution,
    canStop:
      hasExecution &&
      !item.controlPending &&
      !item.executionSessionMissing &&
      !item.management?.archivedAt &&
      ["queued", "running", "approval", "uncertain"].includes(item.executionStatus || ""),
    canContinue: hasExecution && settled,
    canReassign:
      hasExecution &&
      settled &&
      !!item.management?.workspace &&
      ["completed", "error", "cancelled", "interrupted", "stopped"].includes(
        item.executionStatus || "",
      ),
    needsInstruction: stage !== "ready",
  };
}
