import { expect, test, vi } from "vitest";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { createTaskInboxClient } from "../src/lib/task-inbox";
import { executionVerificationStatus } from "@lumo/protocol/execution-site";
import { followUpTaskDraft, taskExecutionActions } from "../src/lib/task-execution-actions";

const current: TaskInboxItem = {
  id: "existing",
  title: "先核对已交付内容",
  instruction: "完成剩余交付",
  note: "Do not copy private notes",
  revision: 5,
  source: { kind: "manual", id: "manual", name: "Manual", eventId: "existing" },
  state: "started",
  createdAt: 1,
  updatedAt: 2,
  workspaceId: "p",
  workspaceIds: ["p", "support"],
  workspaceMode: "worktree",
  agentId: "codex",
  profileId: "",
  permissionMode: "bypass",
  parameters: { local: "sensitive env" },
  projectRequired: true,
  requiredParameters: [],
  sessionId: "current-session",
  runId: "current-run",
  executionLinked: true,
  executionStatus: "completed",
  stage: "review",
  automation: {
    roleMode: "specified",
    roleId: "reviewer",
    dependencies: ["another-task"],
    columnId: "release",
    rules: "old",
  },
  management: {
    attempt: 3,
    rulesSnapshot: "",
    workspace: {
      status: "ready",
      source: "/repo",
      path: "/old/worktree",
      kind: "worktree",
      outputRoot: "/old/out",
    },
  },
};

test("execution actions require a settled real run and preserve independently linked chats", () => {
  expect(taskExecutionActions(current)).toMatchObject({
    canContinue: true,
    canReassign: true,
    needsInstruction: true,
  });
  const waiting = { ...current, executionStatus: "uncertain" };
  expect(taskExecutionActions(waiting)).toMatchObject({ canContinue: false, canReassign: false });
  const stopping = { ...current, controlPending: "stop-in-flight" };
  expect(taskExecutionActions(stopping)).toMatchObject({ canContinue: false, canReassign: false });
  expect(taskExecutionActions({ ...current, management: undefined })).toMatchObject({
    canContinue: true,
    canReassign: false,
  });
});

test("new work inherits task goal and project but has no old execution or private configuration data", () => {
  const draft = followUpTaskDraft(current);
  expect(draft).toMatchObject({
    manualDispatch: true,
    instruction: current.instruction,
    workspaceIds: current.workspaceIds,
    workspaceMode: "worktree",
    permissionMode: "default",
    note: "",
    parameters: {},
    automation: { roleMode: "specified", roleId: "reviewer", dependencies: [], rules: "" },
  });
  expect(draft).not.toHaveProperty("runId");
  expect(draft).not.toHaveProperty("sessionId");
  expect(draft).not.toHaveProperty("management");
  expect(draft).not.toHaveProperty("workspacePath");
  expect(draft.automation).not.toHaveProperty("columnId");
});

test("a running queue receipt indicates preparation", () => {
  expect(executionVerificationStatus("running", undefined, "queue")).toBe("准备执行");
});

test("an execution operation carries the original run and revision with a reusable command ID", async () => {
  const request = vi.fn().mockResolvedValue({
    ...current,
    runId: "new-run",
    executionStatus: "queued",
    revision: 6,
  });
  const synchronizeConfiguration = vi.fn().mockResolvedValue(undefined);
  const client = createTaskInboxClient({ request, synchronizeConfiguration });
  await client.action(current, {
    action: "reassign-role",
    note: "next-role",
    commandId: "stable-command",
  });
  expect(synchronizeConfiguration).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith("task_inbox_action", {
    request: {
      id: current.id,
      revision: current.revision,
      runId: current.runId,
      action: "reassign-role",
      commandId: "stable-command",
      note: "next-role",
    },
  });
});
