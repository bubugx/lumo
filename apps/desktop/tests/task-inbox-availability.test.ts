import { describe, expect, it } from "vitest";
import {
  taskInboxAgentOptions,
  taskInboxExecutionUnavailable,
} from "../src/lib/task-inbox-availability";
import { AGENTS } from "../src/lib/hub-defaults";

const context = () => ({
  agents: [{ id: "codex", command: "codex" }],
  detections: [{ id: "codex", installed: true, readiness: "ready" as const }],
  workspaces: [{ id: "project", hidden: false }],
  profiles: [{ id: "custom" }],
  sessions: [{ id: "session", inboxId: "task" }],
});
const task = {
  id: "task",
  state: "pending" as "pending" | "started",
  agentId: "codex",
  workspaceId: "project",
  profileId: "",
};

describe("task executor options", () => {
  it("lists installed built-in and custom Agents in configuration order", () => {
    const agents = [...AGENTS, { id: "custom", name: "自定义执行器", command: "custom-cli" }];
    const options = taskInboxAgentOptions(agents, [
      { id: "custom", installed: true },
      { id: "cursor", installed: true },
      { id: "claude", installed: true },
      { id: "codex", installed: false },
      { id: "removed", installed: true },
    ]);
    expect(options.map((option) => option.value)).toEqual(["claude", "cursor", "custom"]);
  });

  it("adds an Agent once detected and removes it when uninstalled", () => {
    const agents = AGENTS.filter((agent) => ["codex", "claude"].includes(agent.id));
    expect(taskInboxAgentOptions(agents, [])).toEqual([]);
    const ready = taskInboxAgentOptions(agents, [{ id: "codex", installed: true }]);
    expect(ready).toMatchObject([{ value: "codex", description: "已安装", disabled: false }]);
    expect(taskInboxAgentOptions(agents, [{ id: "codex", installed: false }])).toEqual([]);
  });

  it("retains readiness and launch configuration checks for detected Agents", () => {
    const options = taskInboxAgentOptions(
      [{ id: "empty", name: "未配置", command: "  " }, ...AGENTS.slice(0, 2)],
      [
        { id: "empty", installed: true },
        { id: "codex", installed: true, readiness: "unavailable" },
        { id: "claude", installed: true, readiness: "login_required" },
      ],
    );
    expect(options[0]).toMatchObject({ description: "未配置启动命令", disabled: true });
    expect(options[1]).toMatchObject({ description: "当前不可用", disabled: true });
    expect(options[2]).toMatchObject({ description: "CLI 账号未登录", disabled: false });
  });
});

describe("task execution preflight", () => {
  it("permits a new task with CLI default model and no existing session", () => {
    expect(taskInboxExecutionUnavailable(task, { ...context(), sessions: [] })).toBe("");
    expect(taskInboxExecutionUnavailable({ ...task, workspaceId: "" }, context())).toBe("");
  });

  it("disables execution when the selected adapter is missing, unconfigured, or unavailable", () => {
    expect(taskInboxExecutionUnavailable(task, { ...context(), agents: [] })).toContain(
      "执行器已移除",
    );
    expect(
      taskInboxExecutionUnavailable(task, {
        ...context(),
        agents: [{ id: "codex", command: "  " }],
      }),
    ).toContain("启动命令");
    expect(taskInboxExecutionUnavailable(task, { ...context(), detections: [] })).toContain(
      "未安装",
    );
    expect(
      taskInboxExecutionUnavailable(task, {
        ...context(),
        detections: [{ id: "codex", installed: true, readiness: "unavailable" }],
      }),
    ).toContain("当前不可用");
  });

  it("rejects deleted or hidden projects and deleted explicit model profiles", () => {
    expect(taskInboxExecutionUnavailable(task, { ...context(), workspaces: [] })).toContain(
      "关联项目已移除",
    );
    expect(
      taskInboxExecutionUnavailable(task, {
        ...context(),
        workspaces: [{ id: "project", hidden: true }],
      }),
    ).toContain("关联项目已移除");
    expect(taskInboxExecutionUnavailable({ ...task, profileId: "deleted" }, context())).toContain(
      "模型配置已移除",
    );
    expect(taskInboxExecutionUnavailable({ ...task, profileId: "custom" }, context())).toBe("");
  });

  it("requires the original verified session when resuming or reworking execution", () => {
    const resumed = { ...task, state: "started" as const, sessionId: "session" };
    expect(taskInboxExecutionUnavailable(resumed, context())).toBe("");
    expect(taskInboxExecutionUnavailable(resumed, { ...context(), sessions: [] })).toContain(
      "关联执行会话暂不可用",
    );
    expect(
      taskInboxExecutionUnavailable(resumed, {
        ...context(),
        sessions: [{ id: "session", inboxId: "other-task" }],
      }),
    ).toContain("无法在其他会话中继续");
  });

  it("requires incompatible custom model settings to be corrected before execution", () => {
    const cursor = {
      ...context(),
      agents: [{ id: "codex", command: "cursor-agent", protocol: "acp" as const }],
    };
    expect(taskInboxExecutionUnavailable({ ...task, profileId: "custom" }, cursor)).toContain(
      "不支持自定义模型",
    );
    expect(taskInboxExecutionUnavailable(task, cursor)).toBe("");
  });

  it("prevents a second execution while native stopping is pending", () => {
    expect(
      taskInboxExecutionUnavailable({ ...task, controlPending: "stop-command" }, context()),
    ).toContain("正在停止");
  });
  it("allows a host-verified link to an existing conversation and still rejects a missing one", () => {
    const followed = {
      ...task,
      state: "started" as const,
      sessionId: "original",
      executionLinked: true,
    };
    expect(
      taskInboxExecutionUnavailable(followed, {
        ...context(),
        sessions: [{ id: "original", inboxId: undefined }],
      }),
    ).toBe("");
    expect(taskInboxExecutionUnavailable(followed, { ...context(), sessions: [] })).toContain(
      "关联执行会话暂不可用",
    );
    expect(
      taskInboxExecutionUnavailable(
        { ...followed, executionSessionMissing: true },
        { ...context(), sessions: [] },
      ),
    ).toBe("");
  });
});
