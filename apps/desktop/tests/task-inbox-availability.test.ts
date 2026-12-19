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
  it("keeps every configured built-in and custom Agent visible instead of filtering by installation", () => {
    const agents = [...AGENTS, { id: "custom", name: "自定义执行器", command: "custom-cli" }];
    const options = taskInboxAgentOptions(agents, [
      { id: "claude", installed: true },
      { id: "cursor", installed: true },
      { id: "codebuddy", installed: true },
      { id: "codex", installed: false },
    ]);
    expect(options.map((option) => option.value)).toEqual(agents.map((agent) => agent.id));
    expect(options.find((option) => option.value === "codex")).toMatchObject({
      label: "Codex",
      description: "未安装",
      disabled: true,
    });
    expect(options.find((option) => option.value === "custom")).toMatchObject({
      label: "自定义执行器",
      description: "尚未检测",
      disabled: true,
    });
    expect(options.find((option) => option.value === "cursor")?.disabled).toBe(false);
  });

  it("updates pending and installed states without losing the selected Agent", () => {
    const agents = AGENTS.filter((agent) => ["codex", "claude"].includes(agent.id));
    const pending = taskInboxAgentOptions(agents, [{ id: "claude", installed: true }], true);
    expect(pending[0]).toMatchObject({ value: "codex", description: "检测中…", disabled: true });
    expect(pending[1].disabled).toBe(false);
    const ready = taskInboxAgentOptions(agents, [{ id: "codex", installed: true }]);
    expect(ready[0]).toMatchObject({ value: "codex", description: "已安装", disabled: false });
  });

  it("keeps unavailable and unconfigured Agents visible while preserving login and execution rules", () => {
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
    expect(options[2]).toMatchObject({ description: "需要登录", disabled: false });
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
  });
});
