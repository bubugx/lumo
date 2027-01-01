import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../src/lib/types";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
import { lumoWorkState, lumoWorkStatus, type LumoWork } from "@lumo/protocol/lumo";
import { lumoSelection, normalizeLumoSettings } from "../src/lib/lumo-settings";
import { computerObjectId } from "../src/lib/computer-identity";
const mock = vi.hoisted(() => ({ update: vi.fn(), sessions: [] as Session[] }));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => mock } }));
vi.mock("../src/lib/task-inbox", () => ({ useTaskInbox: vi.fn() }));
import { useToolDock } from "../src/lib/tool-dock";
import { lumoActivity, lumoWork, openLumoWork, visibleLumoWork } from "../src/lib/lumo-work";
const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id,
  name: id,
  mode: "single",
  workspaceId: "project",
  agentId: "codex",
  profileId: "",
  messages: [],
  status: "completed",
  nativeIds: {},
  created: 1,
  lumoDelegation: { parentSessionId: "manager", kind: "session", sourceRunId: "dispatching-reply" },
  ...patch,
});
const task = (patch: Partial<TaskInboxItem> = {}): TaskInboxItem =>
  ({
    id: "task",
    title: "项目验收",
    instruction: "完成后提交验收",
    state: "started",
    revision: 1,
    requiredParameters: [],
    agentId: "codex",
    sessionId: "child",
    executionStatus: "running",
    source: { id: "lumo:manager" },
    ...patch,
  }) as TaskInboxItem;
const workItem = (patch: Partial<LumoWork> = {}): LumoWork =>
  ({
    id: "work",
    kind: "session",
    title: "工作会话",
    agentId: "codex",
    status: "completed",
    ...patch,
  }) as LumoWork;
beforeEach(() => {
  vi.clearAllMocks();
  mock.sessions = [];
  useToolDock.setState({ context: "manager", tabs: [], activeId: "", selected: {} });
});

it("keeps a running child active when a follow-up is queued behind its current run", () => {
  const child = session("child", {
    status: "thinking",
    queuedMessages: [{ id: "follow-up" } as Session["messages"][number]],
  });
  expect(lumoWork("manager", [child], [])[0].status).toBe("thinking");
});

it("keeps management surfaces focused on current work and recent conversation replies", () => {
  const work = [
    workItem({ id: "old-reply", hasReply: true, updatedAt: 1 }),
    workItem({ id: "running", status: "running" }),
    workItem({ id: "approval", status: "approval" }),
    workItem({ id: "new-reply", hasReply: true, updatedAt: 3 }),
    workItem({ id: "middle-reply", hasReply: true, updatedAt: 2 }),
    workItem({ id: "expired-reply", hasReply: true, updatedAt: 0 }),
    workItem({ id: "stale", updatedAt: 5 }),
    workItem({ id: "task-done", kind: "task", stage: "done", hasReply: true, updatedAt: 4 }),
  ];
  expect(visibleLumoWork(work, "compact").map((item) => item.id)).toEqual(["running"]);
  expect(visibleLumoWork(work, "panel").map((item) => item.id)).toEqual([
    "running",
    "approval",
    "new-reply",
    "middle-reply",
    "old-reply",
  ]);
  expect(visibleLumoWork(work, "message")).toEqual(work);
});

it("marks delegated sessions with assistant output as reply-ready work", () => {
  const child = session("child", {
    messages: [
      {
        id: "reply",
        role: "assistant",
        name: "Lumo",
        time: 4,
        blocks: [{ id: "text", type: "text", text: "已完成检查" }],
      },
    ],
  });
  expect(lumoWork("manager", [child], [])[0]).toMatchObject({ hasReply: true, updatedAt: 4 });
});

it("uses a permanent deletion receipt even while the previous task and execution are cached", () => {
  const old = task({ revision: 9 });
  const deleted = {
    id: old.id,
    kind: "task" as const,
    title: "已删除任务",
    status: "deleted",
    agentId: "",
    sourceRunId: "original-dispatch",
    notice: "任务已被手动永久删除，原任务入口已关闭。",
  };
  const [shown] = lumoWork("manager", [session("child", { inboxId: old.id })], [old], [deleted]);
  expect(shown).toEqual(deleted);
  expect(lumoWorkStatus(lumoWorkState(shown))).toBe("已删除");
  expect(lumoActivity(session("manager"), [shown])).toBeUndefined();
  openLumoWork("manager", shown);
  expect(useToolDock.getState().tabs).toEqual([]);
});

it("keeps the manager active while delegated work runs after its own reply has finished", () => {
  const manager = session("manager", { kind: "lumo", lumoDelegation: undefined });
  const child = session("child", { status: "thinking" });
  expect(lumoActivity(manager, lumoWork("manager", [manager, child], []))).toMatchObject({
    state: "running",
    label: "执行中",
  });
  expect(lumoActivity({ ...manager, status: "thinking" }, [])?.state).toBe("running");
  expect(lumoActivity(manager, lumoWork("other", [manager, child], []))).toBeUndefined();
  expect(lumoActivity(manager, lumoWork("manager", [manager], []))).toBeUndefined();
  expect(lumoActivity(undefined, [])).toBeUndefined();
});

it("distinguishes queued and paused work from approval and execution", () => {
  const manager = session("manager");
  const [work] = lumoWork("manager", [], [task()]);
  expect(lumoActivity(manager, [{ ...work, status: "queued" }])?.state).toBe("queued");
  expect(lumoActivity(manager, [{ ...work, status: "approval" }, work])?.state).toBe("approval");
  expect(lumoActivity({ ...manager, status: "approval" }, [])?.state).toBe("approval");
  const pending = { id: "pending", queuePending: true } as Session["messages"][number];
  expect(lumoActivity({ ...manager, messages: [pending] }, [])?.state).toBe("queued");
  expect(lumoActivity({ ...manager, messages: [pending], queuePaused: true }, [])?.state).toBe(
    "paused",
  );
  for (const status of ["cancelled", "failed", "error", "idle"])
    expect(lumoActivity(manager, [{ ...work, status }])).toBeUndefined();
  expect(lumoActivity(manager, [{ ...work, status: "succeeded", stage: "review" }])?.state).toBe(
    "approval",
  );
  expect(lumoActivity(manager, [{ ...work, status: "succeeded", stage: "done" }])).toBeUndefined();
});

it("keeps executor selection separate from routing preferences", () => {
  expect(
    lumoSelection({
      agentId: "claude",
      profileId: "",
      permissionMode: "ask",
      confirmDispatch: true,
      roleIds: ["reviewer"],
      instructions: "先验证",
    }),
  ).toEqual({ agentId: "claude", profileId: "", permissionMode: "ask" });
  expect(lumoSelection({})).toEqual({});
});
it("drops legacy limits without losing executor settings or the selected role scope", () => {
  const legacy = {
    agentId: "codex",
    instructions: "持续检查",
    confirmDispatch: true,
    roleIds: ["reviewer"],
    maxTasks: 0,
    maxElapsedMs: 1,
    maxTokens: 1,
    maxToolCalls: 1,
    maxContinuations: 1,
    maxCostUsd: 0.01,
  };
  expect(normalizeLumoSettings(legacy)).toEqual({
    agentId: "codex",
    instructions: "持续检查",
    confirmDispatch: true,
    roleIds: ["reviewer"],
  });
});
it("enables all automatic roles by default and preserves an explicit opt-out", () => {
  expect(normalizeLumoSettings()).toEqual({});
  expect(normalizeLumoSettings({ roleIds: undefined }).roleIds).toBeUndefined();
  expect(normalizeLumoSettings({ roleIds: [] })).toEqual({ roleIds: [] });
  expect(normalizeLumoSettings({ roleIds: ["reviewer"] }).roleIds).toEqual(["reviewer"]);
});
it("clears the previous model and account when the manager changes agents", () => {
  const selected = {
    agentId: "codex",
    providerInstanceId: "old-account",
    nativeModel: "old-model",
    reasoningEffort: "high",
    ...lumoSelection({
      agentId: "claude",
      profileId: "",
      providerInstanceId: undefined,
      nativeModel: undefined,
      reasoningEffort: undefined,
    }),
  };
  expect(selected).toEqual({
    agentId: "claude",
    profileId: "",
    providerInstanceId: undefined,
    nativeModel: undefined,
    reasoningEffort: undefined,
  });
});
it("merges task and session dispatches once, scopes them to their parent and preserves pending reply links", () => {
  const child = session("child", {
    lumoDelegation: {
      parentSessionId: "manager",
      kind: "task",
      sourceRunId: "dispatching-reply",
      roleId: "reviewer",
    },
  });
  const work = lumoWork(
    "manager",
    [
      child,
      session("query"),
      session("foreign", {
        lumoDelegation: { parentSessionId: "other", kind: "session", sourceRunId: "other" },
      }),
    ],
    [
      task(),
      task({
        id: "pending",
        state: "pending",
        sessionId: undefined,
        executionStatus: undefined,
        source: {
          id: "lumo:manager",
          evidence: JSON.stringify({ runId: "later-reply", reason: "需要持续验收" }),
        } as TaskInboxItem["source"],
      }),
      task({ id: "other", source: { id: "lumo:other" } as TaskInboxItem["source"] }),
    ],
  );
  expect(work.map((w) => [w.id, w.kind, w.sourceRunId])).toEqual([
    ["task", "task", "dispatching-reply"],
    ["pending", "task", "later-reply"],
    ["query", "session", "dispatching-reply"],
  ]);
  expect(work[0].roleId).toBe("reviewer");
  expect(work[1].status).toBe("queued");
});
it("shows the specified role before launch and preserves one concierge row after reassignment", () => {
  const pending = task({
    state: "pending",
    sessionId: undefined,
    automation: { roleMode: "specified", roleId: "reviewer", rules: "", dependencies: [] },
    source: {
      id: "lumo:manager",
      evidence: JSON.stringify({ requestedRole: { id: "reviewer", name: "审阅者", version: 2 } }),
    } as TaskInboxItem["source"],
  });
  expect(lumoWork("manager", [], [pending])[0]).toMatchObject({
    roleId: "reviewer",
    roleName: "审阅者",
    roleVersion: 2,
  });
  const receipt = {
    id: pending.id,
    kind: "task",
    status: "running",
    title: pending.title,
    agentId: pending.agentId,
    roleId: "architect",
    revision: pending.revision + 1,
  } as const;
  const replacement = lumoWork("manager", [], [pending], [receipt])[0];
  expect(replacement.roleId).toBe("architect");
  expect(replacement.roleName).toBeUndefined();
  expect(replacement.roleVersion).toBeUndefined();
  const old = session("previous", { inboxId: "task", archivedAt: 2 });
  const current = session("child", { inboxId: "task" });
  expect(lumoWork("manager", [old, current], [task()]).map((item) => item.sessionId)).toEqual([
    "child",
  ]);
});
it("keeps approvals, paused conversations and failed work visible with accurate labels", () => {
  const pending = { id: "message", queuePending: true } as Session["messages"][number];
  const work = lumoWork(
    "manager",
    [
      session("approval", { status: "approval", messages: [pending] }),
      session("paused", { queuePaused: true, messages: [pending] }),
      session("failed", { status: "error" }),
    ],
    [
      task({
        executionWaiting: "permission",
        source: { id: "lumo:manager", evidence: "legacy plain text" } as TaskInboxItem["source"],
      }),
    ],
  );
  expect(work.map((w) => lumoWorkStatus(lumoWorkState(w)))).toEqual([
    "等待授权",
    "待你处理",
    "已暂停",
    "执行失败",
  ]);
  expect(lumoWorkStatus("succeeded")).toBe("已完成");
  expect(lumoWorkStatus("cancelled")).toBe("已停止");
});
it("opens task details even with a running child and ordinary work directly as a side conversation", () => {
  mock.sessions = [session("child"), session("query")];
  const [work, query] = lumoWork("manager", mock.sessions, [task()]);
  openLumoWork("manager", work);
  const first = useToolDock.getState().tabs[0];
  expect(first).toMatchObject({
    kind: "task",
    sessionId: "manager",
    taskId: "task",
    title: "项目验收",
  });
  expect(useToolDock.getState().activeId).toBe(first.id);
  expect(mock.update).toHaveBeenLastCalledWith({
    tool: "files",
    pluginId: "",
    pluginSurface: "",
    page: "workbench",
  });
  openLumoWork("manager", work);
  expect(useToolDock.getState().tabs).toHaveLength(1);
  expect(useToolDock.getState().activeId).toBe(first.id);
  openLumoWork("manager", { ...work, sessionId: undefined });
  expect(useToolDock.getState().tabs).toHaveLength(1);
  openLumoWork("manager", query);
  expect(useToolDock.getState().tabs[1]).toMatchObject({
    kind: "side-chat",
    sessionId: "manager",
    sideSessionId: "query",
  });
});

it("keeps a task on its source computer when opening its details from a remote concierge", () => {
  const [work] = lumoWork("manager", [], [task()]);
  const parent = computerObjectId("peer", "manager");
  openLumoWork(parent, work);
  expect(useToolDock.getState().tabs[0]).toMatchObject({
    kind: "task",
    sessionId: parent,
    taskId: computerObjectId("peer", "task"),
  });
});

it("follows review, rework and acceptance as the inbox changes between receipt polls", () => {
  const receipt = lumoWork("manager", [], [task()])[0];
  const checked = (changes: Partial<TaskInboxItem>) =>
    lumoWork("manager", [], [task(changes)], [receipt]).map((work) =>
      lumoWorkStatus(lumoWorkState(work)),
    );
  expect(checked({ executionWaiting: "question" })).toEqual(["等待回答"]);
  expect(checked({ stage: "review", executionStatus: "completed" })).toEqual(["待审核"]);
  expect(checked({ stage: "running", revision: 2, executionStatus: "queued" })).toEqual(["排队中"]);
  expect(checked({ stage: "done", revision: 3, executionStatus: "completed" })).toEqual(["已完成"]);
  expect(
    lumoWorkState(
      lumoWork("manager", [], [task()], [{ ...receipt, stage: "done", revision: 3 }])[0],
    ),
  ).toBe("completed");
});

it("prefers durable delegation receipts after reconnect over a stale session projection", () => {
  const receipt = {
    id: "query",
    kind: "session" as const,
    title: "查询项目",
    sessionId: "query",
    agentId: "codex",
    status: "cancelled",
    sourceRunId: "dispatching-reply",
  };
  const work = lumoWork("manager", [session("query", { status: "idle" })], [], [receipt]);
  expect(work).toHaveLength(1);
  expect(lumoWorkStatus(work[0].status)).toBe("已停止");
  expect(work[0].sourceRunId).toBe("dispatching-reply");
});
