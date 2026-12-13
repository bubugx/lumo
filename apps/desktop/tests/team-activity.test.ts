import { describe, expect, it } from "vitest";
import { teamActivities, taskWaitReason, taskWaitTargets } from "../src/lib/team-activity";
import type { Session, TeamTask, Role, Message } from "../src/lib/types";
const task = (
  id: string,
  roleId: string,
  status: TeamTask["status"] = "pending",
  extra: Partial<TeamTask> = {},
): TeamTask => ({
  id,
  roleId,
  status,
  title: id,
  instruction: "private",
  access: "read",
  paths: [],
  dependsOn: [],
  phase: "work",
  ...extra,
});
const roles: Role[] = ["lead", "a", "b", "idle"].map((id) => ({
  id,
  name: id,
  identity: "private",
  agentId: "codex",
  profileId: "",
  color: "gray",
}));
const session = (tasks: TeamTask[], messages: Message[] = []): Session => ({
  id: "s",
  name: "协作",
  workspaceId: "w",
  mode: "team",
  agentId: "codex",
  roleIds: roles.map((r) => r.id),
  profileId: "",
  nativeIds: {},
  created: 1,
  status: "thinking",
  messages,
  teamRun: {
    id: "team",
    userMessageId: "u",
    coordinatorId: "lead",
    status: "active",
    tasks,
  },
});
const message = (extra: Partial<Message> = {}): Message => ({
  id: "m",
  role: "assistant",
  name: "a",
  roleId: "a",
  time: 1,
  status: "thinking",
  teamRunId: "team",
  teamTaskId: "a",
  blocks: [],
  ...extra,
});
describe("team role activity projection", () => {
  it("shows plan repair reasons and members waiting for allocation", () => {
    const s = session(
      [task("a", "a", "running", { phase: "plan" })],
      [message({ blocks: [{ id: "t", type: "text", text: "计划已说明" }] })],
    );
    s.teamRun!.detail = "技术评审分工不完整；自动修正团队流程，保留成员产物。";
    expect(teamActivities(s, roles).find((a) => a.roleId === "a")).toMatchObject({
      label: "正在修正规划",
      detail: s.teamRun!.detail,
    });
    expect(teamActivities(s, roles).find((a) => a.roleId === "idle")).toMatchObject({
      state: "waiting",
      label: "等待分工",
    });
  });
  it("does not call old text an ongoing stream and identifies control submission", () => {
    const m = message({
      agentLastOutputAt: 1000,
      blocks: [{ id: "t", type: "text", text: "正在安排 <lumo-team>{" }],
    });
    const s = session([task("a", "a", "running", { phase: "plan" })], [m]);
    expect(teamActivities(s, roles, 2000).find((a) => a.roleId === "a")).toMatchObject({
      label: "正在生成可执行分工",
      detail: expect.stringContaining("等待本轮结束后校验并调度"),
    });
    expect(teamActivities(s, roles, 12000).find((a) => a.roleId === "a")).toMatchObject({
      state: "thinking",
      label: "正在生成可执行分工",
      detail: expect.stringContaining("等待 Agent 继续输出"),
    });
    m.blocks.push({ id: "tool", type: "tool", text: "{}", status: "running", title: "检查项目" });
    expect(teamActivities(s, roles, 12000).find((a) => a.roleId === "a")?.state).toBe("working");
  });
  it("includes idle roles and distinguishes dependency, scope lock and concurrency waiting", () => {
    const s = session([task("a", "a", "running"), task("b", "b", "pending", { dependsOn: ["a"] })]);
    const activity = teamActivities(s, roles);
    expect(activity.find((a) => a.roleId === "idle")).toMatchObject({
      state: "idle",
      total: 0,
    });
    expect(activity.find((a) => a.roleId === "b")).toMatchObject({
      state: "waiting",
      detail: "等待前置：a",
    });
    s.teamRun!.tasks[1].waitingReason = "等待文件范围释放：a";
    expect(taskWaitReason(s.teamRun!.tasks[1], s.teamRun!)).toBe("等待文件范围释放：a");
    s.teamRun!.status = "paused";
    expect(taskWaitReason(s.teamRun!.tasks[1], s.teamRun!)).toBe("团队已暂停");
  });
  it("shows real active tool and approval without labeling completed calls as running", () => {
    const m = message({
      agentReadyAt: 2,
      blocks: [
        {
          id: "tool",
          type: "tool",
          text: '{"type":"commandExecution","command":"pnpm test"}',
          status: "inProgress",
        },
      ],
    });
    const s = session([task("a", "a", "running")], [m]);
    expect(teamActivities(s, roles).find((a) => a.roleId === "a")).toMatchObject({
      state: "working",
      label: "运行命令",
      detail: "pnpm test",
    });
    m.approval = {
      id: "approval",
      title: "需要允许执行",
      input: null,
      question: false,
    };
    expect(teamActivities(s, roles).find((a) => a.roleId === "a")).toMatchObject({
      state: "approval",
      detail: "需要允许执行",
    });
    m.approval = undefined;
    m.blocks[0].status = "completed";
    m.blocks.push({ id: "think", type: "thought", text: "核对结果" });
    expect(teamActivities(s, roles).find((a) => a.roleId === "a")).toMatchObject({
      state: "thinking",
      label: "正在思考",
    });
  });
  it("keeps previous workflows and superseded tasks out of current member state", () => {
    const s = session(
      [task("a", "a", "running"), task("old", "b", "error"), task("removed", "b", "superseded")],
      [
        message({
          teamRunId: "old",
          approval: { id: "old", title: "old", input: null, question: false },
        }),
      ],
    );
    expect(teamActivities(s, roles).find((a) => a.roleId === "a")).toMatchObject({
      state: "connecting",
    });
    expect(teamActivities(s, roles).find((a) => a.roleId === "b")).toMatchObject({
      state: "error",
      total: 1,
    });
    s.teamRun!.status = "error";
    expect(teamActivities(s, roles).find((a) => a.roleId === "a")).toMatchObject({
      state: "paused",
      label: "正在停止",
    });
  });
  it("uses the latest segment after guidance and restores task message IDs", () => {
    const s = session(
      [task("a", "a", "running", { messageId: "m" })],
      [
        message({
          id: "closed",
          segmentClosed: true,
          blocks: [{ id: "old", type: "tool", text: "{}", status: "running" }],
        }),
        message({
          id: "new",
          blocks: [{ id: "t", type: "text", text: "收到新要求" }],
        }),
      ],
    );
    expect(teamActivities(s, roles).find((a) => a.roleId === "a")).toMatchObject({
      state: "working",
      label: "正在输出",
      messageId: "new",
    });
  });
});

it("wait actions link actual dependencies, occupied member approvals and missing records", () => {
  const a = task("a", "a", "running"),
    b = task("b", "b", "pending", { dependsOn: ["a", "missing"] });
  const s = session(
    [a, b],
    [
      message({
        approval: {
          id: "approval",
          title: "执行命令",
          input: null,
          question: false,
        },
      }),
    ],
  );
  expect(taskWaitTargets(b, s)).toEqual([
    { label: "查看前置任务：a", taskId: "a" },
    { label: "前置记录缺失：missing，请联系协调者补齐", taskId: undefined },
  ]);
  b.dependsOn = [];
  b.roleId = "a";
  expect(taskWaitTargets(b, s)[0]).toMatchObject({
    taskId: "a",
    messageId: "m",
    label: "处理成员当前审批：执行命令",
  });
  expect(taskWaitTargets(a, s)[0].messageId).toBe("m");
  s.teamRun!.status = "paused";
  expect(taskWaitTargets(b, s)[0].label).toContain("继续按钮");
});

it("distinguishes provider retries, model waits and safe handoffs from working tools", () => {
  const m = message({
    agentHealth: { state: "retrying", detail: "模型连接中断，正在重试", at: 1000, idleMs: 120000 },
  });
  const s = session([task("a", "a", "running")], [m]);
  expect(teamActivities(s, roles, 12000).find((a) => a.roleId === "a")).toMatchObject({
    state: "thinking",
    label: "模型连接重试中",
  });
  m.agentHealth!.state = "checkpoint";
  expect(teamActivities(s, roles, 12000).find((a) => a.roleId === "a")?.label).toBe("正在阶段交接");
  m.approval = { id: "permission", title: "确认写入", input: {}, question: false };
  expect(teamActivities(s, roles, 12000).find((a) => a.roleId === "a")?.state).toBe("approval");
});

it("shows a long tool wait without mislabeling it as a model wait", () => {
  const m = message({
    agentHealth: {
      state: "tool_wait",
      detail: "工具尚未返回新进展，执行仍保留",
      at: 1000,
      idleMs: 180000,
    },
    blocks: [{ id: "build", type: "tool", text: "{}", title: "build", status: "inProgress" }],
  });
  expect(
    teamActivities(session([task("a", "a", "running")], [m]), roles).find((a) => a.roleId === "a"),
  ).toMatchObject({ state: "working", label: "等待工具返回", detail: m.agentHealth!.detail });
});
