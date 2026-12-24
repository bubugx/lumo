import { beforeEach, expect, test, vi } from "vitest";
import type { LumoSettingsView } from "@lumo/protocol/lumo";
import type { MobileSession } from "@lumo/protocol/remote-types";
import { isLumoAppearanceImage, lumoActivity } from "@lumo/protocol/lumo";
import { mobileLumoWork } from "../../mobile/lumo-state";

const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  call: mock.call,
  desktop: false,
  uid: () => crypto.randomUUID(),
  chooseDirectory: vi.fn(),
  errorText: (e: Error) => e.message,
}));
import { useHub, patchSession } from "../src/lib/store";
import { dispatchRemote, useRemote } from "../src/lib/remote";
import { computerSessionIndex } from "../src/lib/computer-session-index";
import { emptyInboxPage, useTaskInbox } from "../src/lib/task-inbox";
import { useRemoteAccess } from "../src/lib/remote-access";
import { invalidateModelCatalogs } from "../src/lib/agent-models";
import { lumoAppearances } from "../src/lib/lumo-appearance";

const seed = useHub.getState();
const request = (method: string, args = {}) => dispatchRemote({ type: "request", method, args });
beforeEach(() => {
  useRemoteAccess.setState({ access: { id: "test-access", accepting: true } });
  invalidateModelCatalogs();
  mock.call.mockReset().mockResolvedValue({ items: [] });
  useTaskInbox.setState({ page: emptyInboxPage });
  useHub.setState({
    ...seed,
    sessions: [],
    lumoSettings: {},
    detections: [{ id: "codex", installed: true } as never],
    roles: [{ id: "reviewer", name: "验收角色", agentId: "codex" } as never],
    activeSession: "desktop-chat",
    activeWorkspace: "desktop-project",
    save: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
  });
  useRemote.setState({ approved: true });
});

test("opening the phone concierge is idempotent and leaves the computer's selection intact", async () => {
  const first = await request("lumo_open");
  const second = await request("lumo_open");
  expect(second.id).toBe(first.id);
  expect(useHub.getState().sessions).toHaveLength(1);
  expect(first.snapshot.sessions[0]).toMatchObject({ id: first.id, kind: "lumo", workspaceId: "" });
  expect(first.snapshot.capabilities).toContain("lumo");
  expect(useHub.getState()).toMatchObject({
    activeSession: "desktop-chat",
    activeWorkspace: "desktop-project",
  });
  expect(useHub.getState().save).toHaveBeenCalledTimes(2);
});

test("the phone restores an archived concierge and keeps its history", async () => {
  const { id } = await request("lumo_open");
  patchSession(id, (s) => ({
    ...s,
    archivedAt: 123,
    messages: [
      {
        id: "history",
        role: "user",
        name: "你",
        time: 1,
        blocks: [{ id: "text", type: "text", text: "原管家记录" }],
      },
    ],
  }));
  expect((await request("lumo_open")).id).toBe(id);
  expect(useHub.getState().sessions[0].archivedAt).toBeUndefined();
  expect(useHub.getState().sessions[0].messages[0].id).toBe("history");
});

test("an unavailable host cannot create a pretend concierge", async () => {
  useHub.setState({ detections: [] });
  await expect(request("lumo_open")).rejects.toThrow("Agent");
  expect(useHub.getState().sessions).toHaveLength(0);
});

test("mobile messages enter the real concierge session and use the existing host send path", async () => {
  const { id } = await request("lumo_open");
  await request("send_message", { sessionId: id, text: "修复 Lumo 项目的移动端问题" });
  expect(useHub.getState().send).toHaveBeenCalledWith(
    "修复 Lumo 项目的移动端问题",
    [],
    expect.objectContaining({ sessionId: id }),
  );
  expect(useHub.getState().sessions.find((s) => s.id === id)?.kind).toBe("lumo");
});

test("snapshot and paginated index preserve delegation links for project execution", async () => {
  useHub.setState({
    roles: [
      ...useHub.getState().roles,
      { id: "retired", name: "已归档角色", agentId: "codex", archivedAt: 1 } as never,
    ],
  });
  const { id } = await request("lumo_open");
  const child = useHub.getState().newSession("single", "", { activate: false })!;
  patchSession(child.id, (s) => ({
    ...s,
    workspaceId: "lumo-project",
    inboxId: "task",
    lumoDelegation: { parentSessionId: id, kind: "task", sourceRunId: "turn", roleId: "reviewer" },
  }));
  const snapshot = await request("snapshot");
  expect(snapshot.roles.map((role: { id: string }) => role.id)).toEqual(["reviewer"]);
  const expected = {
    inboxId: "task",
    lumoDelegation: { parentSessionId: id, kind: "task", sourceRunId: "turn", roleId: "reviewer" },
  };
  expect(snapshot.sessions.find((s: MobileSession) => s.id === child.id)).toMatchObject(expected);
  expect(
    computerSessionIndex(useHub.getState().sessions).items.find((s) => s.id === child.id),
  ).toMatchObject(expected);
});

test("work receipts include pending tasks without sessions and preserve durable status", async () => {
  const { id } = await request("lumo_open");
  mock.call.mockResolvedValue({
    items: [
      {
        id: "queued",
        kind: "task",
        title: "修复移动端",
        agentId: "codex",
        status: "approval",
        workspaceIds: ["lumo-project"],
      },
    ],
  });
  const page = await request("lumo_work_list", { parentId: id });
  expect(mock.call).toHaveBeenCalledWith("lumo_work_list", { parentId: id });
  expect(page.items).toEqual([
    expect.objectContaining({
      id: "queued",
      taskId: "queued",
      workspaceId: "lumo-project",
      status: "approval",
    }),
  ]);
  await expect(request("lumo_work_list", { parentId: "missing" })).rejects.toThrow("已移除");
});

test("appearance versions update without putting built-in or uploaded images in snapshots", async () => {
  const entries = new Set<string>();
  let previous: string | undefined;
  for (const { id, image } of lumoAppearances) {
    useHub.setState({ lumoAppearance: id });
    const snapshot = await request("snapshot");
    const version = snapshot.lumoAppearanceVersion;
    expect(version).toBeTruthy();
    expect(version).not.toBe(previous);
    expect((await request("snapshot")).lumoAppearanceVersion).toBe(version);
    expect(JSON.stringify(snapshot)).not.toContain("data:image");
    const view = await request("lumo_appearance_get", { version });
    expect(view).toEqual({ version, image });
    expect(isLumoAppearanceImage(view.image)).toBe(true);
    entries.add(view.image);
    previous = version;
  }
  expect(entries.size).toBe(lumoAppearances.length);

  const upload = lumoAppearances[0].image;
  useHub.setState({ lumoAppearance: upload });
  const { lumoAppearanceVersion: version } = await request("snapshot");
  await expect(request("lumo_appearance_get", { version: previous })).rejects.toThrow("已更新");
  await expect(request("lumo_appearance_get", { version })).resolves.toEqual({
    version,
    image: upload,
  });

  useHub.setState({ lumoAppearance: "https://example.com/remote.png" });
  const fallback = (await request("snapshot")).lumoAppearanceVersion;
  const view = await request("lumo_appearance_get", { version: fallback });
  expect(view.image).toBe(lumoAppearances[0].image);
});

test("settings are shared with the computer and clear previous account, model and native context", async () => {
  const { id } = await request("lumo_open");
  patchSession(id, (s) => ({
    ...s,
    nativeModel: "old",
    providerInstanceId: "old-account",
    reasoningEffort: "high",
    nativeIds: { codex: "old-thread" },
  }));
  const view: LumoSettingsView = await request("lumo_settings_get");
  const saved = await request("lumo_settings_save", {
    revision: view.revision,
    settings: {
      agentId: "codex",
      permissionMode: "ask",
      confirmDispatch: true,
      roleIds: [],
      instructions: "完成后汇报验收",
    },
  });
  expect(saved.settings).toMatchObject({
    agentId: "codex",
    confirmDispatch: true,
    roleIds: [],
    instructions: "完成后汇报验收",
  });
  expect(useHub.getState().sessions.find((s) => s.id === id)).toMatchObject({
    agentId: "codex",
    permissionMode: "ask",
    nativeIds: {},
    nativeModel: undefined,
    providerInstanceId: undefined,
    reasoningEffort: undefined,
  });
  expect(useHub.getState().lumoSettings).toEqual(saved.settings);
  await expect(
    request("lumo_settings_save", { revision: view.revision, settings: saved.settings }),
  ).rejects.toThrow("已更新");
});

test.each([
  { instructions: "x".repeat(4001) },
  { roleIds: ["missing"] },
  { roleIds: "all" },
  { permissionMode: "invalid" },
  { confirmDispatch: "yes" },
  { agentId: "missing" },
])("rejects invalid remote concierge settings: %o", async (patch) => {
  const view = await request("lumo_settings_get");
  await expect(
    request("lumo_settings_save", {
      revision: view.revision,
      settings: { agentId: "codex", ...patch },
    }),
  ).rejects.toThrow();
  expect(useHub.getState().lumoSettings).toEqual({});
});

test("revoked connections cannot read or mutate concierge state", async () => {
  useRemote.setState({ approved: false });
  for (const method of [
    "lumo_open",
    "lumo_work_list",
    "lumo_appearance_get",
    "lumo_settings_get",
    "lumo_settings_save",
  ])
    await expect(request(method)).rejects.toThrow("确认连接");
  expect(useHub.getState().sessions).toHaveLength(0);
});

test("revocation during model lookup prevents a settings write", async () => {
  const view = await request("lumo_settings_get");
  mock.call.mockImplementation(async () => {
    useRemote.setState({ approved: false });
    return [
      { id: "qa", isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "high" }] },
    ];
  });
  await expect(
    request("lumo_settings_save", {
      revision: view.revision,
      settings: { agentId: "codex", reasoningEffort: "high" },
    }),
  ).rejects.toThrow("授权已失效");
  expect(useHub.getState().lumoSettings).toEqual({});
});

test("mobile work merges only the chosen parent's work and follows authoritative queue receipts", () => {
  const child = {
    id: "child",
    name: "项目修复",
    agentId: "codex",
    workspaceId: "project",
    status: "completed",
    messages: [],
    inboxId: "task",
    lumoDelegation: { parentSessionId: "manager", sourceRunId: "turn", kind: "task" },
  } as MobileSession;
  const work = mobileLumoWork(
    "manager",
    [
      child,
      {
        ...child,
        id: "foreign",
        lumoDelegation: { ...child.lumoDelegation!, parentSessionId: "other" },
      },
    ],
    [
      {
        id: "task",
        sessionId: "child",
        title: "项目修复",
        agentId: "codex",
        kind: "task",
        status: "running",
      },
    ],
  );
  expect(work).toHaveLength(1);
  expect(lumoActivity({ status: "completed" }, work)?.label).toBe("执行中");
  expect(
    lumoActivity(
      { status: "completed" },
      work.map((s) => ({ ...s, status: "approval" })),
    )?.label,
  ).toBe("待你处理");
  expect(
    lumoActivity(
      { status: "completed" },
      work.map((item) => ({ ...item, stage: "review" })),
    ),
  ).toMatchObject({ state: "approval" });
  expect(
    lumoActivity(
      { status: "completed" },
      work.map((item) => ({ ...item, stage: "done" })),
    ),
  ).toBeUndefined();
  expect(mobileLumoWork("", [child], [])).toEqual([]);
  const [deleted] = mobileLumoWork(
    "manager",
    [child],
    [
      {
        id: "task",
        title: "已删除任务",
        kind: "task",
        status: "deleted",
        agentId: "",
        notice: "任务已被手动永久删除，原任务入口已关闭。",
      },
    ],
  );
  expect(deleted).toMatchObject({ status: "deleted", sessionId: undefined, taskId: undefined });
  expect(lumoActivity({ status: "completed" }, [deleted])).toBeUndefined();
});
