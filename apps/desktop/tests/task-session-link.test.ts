import { expect, it } from "vitest";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { taskLinkSessions, type TaskLinkSession } from "../src/lib/task-session-link";

const task = { id: "task", workspaceId: "project", projectRequired: false } as TaskInboxItem;
const session = (id: string, patch: Partial<TaskLinkSession> = {}): TaskLinkSession => ({
  id,
  name: id,
  workspaceId: "project",
  agentId: "codex",
  mode: "single",
  status: "idle",
  created: 1,
  ...patch,
});

it("offers active and completed single conversations, preferring available sessions in the task project", () => {
  const result = taskLinkSessions(
    [
      session("other", { workspaceId: "another", created: 10 }),
      session("old"),
      session("running", { busy: true, status: "thinking", activity: 2 }),
      session("archived", { archivedAt: 1 }),
      session("team", { mode: "team" }),
    ],
    [],
    task,
  );
  expect(result.map((entry) => entry.id)).toEqual(["running", "old", "other"]);
});

it("keeps occupied sessions visible with a concrete reason and rejects project-free sessions when required", () => {
  const result = taskLinkSessions(
    [
      session("assigned"),
      session("owned", { inboxId: "other" }),
      session("no-project", { workspaceId: "" }),
    ],
    [{ id: "other", state: "started", title: "原有任务", sessionId: "assigned" } as TaskInboxItem],
    { ...task, projectRequired: true },
  );
  expect(result.find((entry) => entry.id === "assigned")?.unavailable).toContain("原有任务");
  expect(result.find((entry) => entry.id === "owned")?.unavailable).toContain("其他任务");
  expect(result.find((entry) => entry.id === "no-project")?.unavailable).toContain("绑定项目");
});
