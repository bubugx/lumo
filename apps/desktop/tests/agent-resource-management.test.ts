import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useHub } from "../src/lib/store";
import { call } from "../src/lib/bridge";
import { manageAgentResource } from "../src/lib/agent-resource-management";
import { taskInbox } from "../src/lib/task-inbox";
import { scheduleRevision } from "../src/lib/task-center";
import { initScheduleToolBridge } from "../src/lib/schedule-tool-bridge";
import { listen } from "@tauri-apps/api/event";
import type { Plugin, Role, ScheduledTask, Session } from "../src/lib/types";
import type { TaskInboxItem } from "@lumo/protocol/task-inbox";
vi.mock("../src/lib/bridge", async (original) => ({
  ...(await original<typeof import("../src/lib/bridge")>()),
  call: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../src/lib/schedules", () => ({
  isScheduledTaskBusy: () => false,
  scheduledRunResult: () => undefined,
  scheduledRunState: () => ({ status: "idle" }),
  saveScheduledTask: vi.fn(async (task: ScheduledTask) => {
    const hub = useHub.getState();
    hub.update({ schedules: [...(hub.schedules || []).filter((t) => t.id !== task.id), task] });
  }),
  setScheduledTaskEnabled: vi.fn(async (id: string, enabled: boolean) => {
    const hub = useHub.getState();
    hub.update({ schedules: hub.schedules?.map((t) => (t.id === id ? { ...t, enabled } : t)) });
  }),
  deleteScheduledTask: vi.fn(async (id: string) => {
    const hub = useHub.getState();
    hub.update({ schedules: hub.schedules?.filter((t) => t.id !== id) });
  }),
}));
const previous = useHub.getState();
const session = {
  id: "source",
  agentId: "codex",
  profileId: "",
  workspaceId: "project",
  roleIds: [],
  messages: [],
} as unknown as Session;
const run = (method: string, args: Record<string, unknown> = {}) =>
  manageAgentResource(method, args, session.id);
const role = { name: "Reviewer", identity: "Review changes" };
const definition = {
  version: 1,
  id: "flow",
  name: "Review",
  description: "",
  start: "one",
  maxSteps: 10,
  knowledgeIds: [],
  nodes: [
    {
      id: "one",
      name: "Review",
      kind: "task",
      prompt: "review",
      roleId: "",
      agentId: "",
      skillIds: [],
      mcpIds: [],
      knowledgeIds: [],
      next: "",
      pass: "",
      fail: "",
      x: 0,
      y: 0,
    },
  ],
};
test("native bridge returns a real persisted role receipt and rejects expired requests", async () => {
  vi.mocked(call).mockResolvedValue(undefined);
  await initScheduleToolBridge();
  const handler = vi
    .mocked(listen)
    .mock.calls.find(([name]) => name === "schedule-agent-tool")![1] as unknown as (event: {
    payload: object;
  }) => Promise<void>;
  await handler({
    payload: {
      id: "request",
      expiresAt: Date.now() + 60000,
      sessionId: session.id,
      method: "role_create",
      args: { id: "bridge-role", role },
    },
  });
  expect(useHub.getState().roles).toHaveLength(1);
  expect(call).toHaveBeenCalledWith("schedule_tool_reply", {
    id: "request",
    result: expect.objectContaining({ role: expect.objectContaining({ id: "bridge-role" }) }),
  });
  await handler({
    payload: {
      id: "expired",
      expiresAt: Date.now() - 1,
      sessionId: session.id,
      method: "role_create",
      args: { id: "late-role", role },
    },
  });
  expect(useHub.getState().roles).toHaveLength(1);
  expect(call).toHaveBeenCalledWith("schedule_tool_reply", {
    id: "expired",
    error: expect.stringContaining("已过期"),
  });
});
let records: Map<string, unknown>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("window", new EventTarget());
  records = new Map();
  vi.mocked(call).mockImplementation(async (command, payload) => {
    if (command !== "plugin_database") throw Error(`Unexpected command ${command}`);
    const args = payload!.args as Record<string, unknown>,
      id = String(args.key);
    if (payload!.action === "get") return records.get(id) ?? null;
    if (payload!.action === "list")
      return { items: [...records].map(([key, value]) => ({ key, value })), total: records.size };
    if (
      "expectedValue" in args &&
      JSON.stringify(args.expectedValue) !== JSON.stringify(records.get(id) ?? null)
    )
      throw Error("记录已更新");
    if (payload!.action === "set") records.set(id, args.value);
    if (payload!.action === "delete") records.delete(id);
    return { ok: true };
  });
  useHub.setState(
    {
      ...previous,
      sessions: [session],
      roles: [],
      profiles: [],
      resources: [],
      detections: [{ id: "codex", installed: true }],
      workspaces: [{ id: "project", name: "Project", path: "/fixture" }],
      schedules: [],
      save: vi.fn(async () => {}),
      plugins: [
        {
          id: "lumo.workflow-studio",
          enabled: true,
          manifest: { permissions: ["storage"] },
        } as Plugin,
      ],
    },
    true,
  );
});
afterEach(() => {
  useHub.setState(previous, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("roles roundtrip with inherited settings, conflict protection, archive, and delete", async () => {
  const created = (await run("role_create", { id: "reviewer", role })) as {
    role: Role;
    revision: string;
  };
  expect(created.role).toMatchObject({ ...role, agentId: "codex", configurationVersion: 1 });
  const list = (await run("role_list")) as { items: object[] };
  expect(JSON.stringify(list)).not.toContain("Review changes");
  await expect(run("role_create", { id: "reviewer", role })).rejects.toThrow("已存在");
  const read = (await run("role_get", { id: "reviewer" })) as typeof created;
  const updated = (await run("role_update", {
    id: "reviewer",
    revision: read.revision,
    role: { identity: "New duty" },
    archived: true,
  })) as typeof created;
  expect(updated.role).toMatchObject({
    name: "Reviewer",
    identity: "New duty",
    configurationVersion: 2,
  });
  expect(updated.role.archivedAt).toBeGreaterThan(0);
  await expect(run("role_delete", { id: "reviewer", revision: read.revision })).rejects.toThrow(
    "已更新",
  );
  vi.spyOn(taskInbox, "listAll").mockResolvedValue({
    items: [],
    total: 0,
    counts: { pending: 0, started: 0, dismissed: 0 },
  });
  await expect(run("role_delete", { id: "reviewer", revision: updated.revision })).resolves.toEqual(
    { deleted: true },
  );
  expect(useHub.getState().roles).toEqual([]);
});

test("failed role save rolls back and invalid Agent settings do not persist", async () => {
  vi.mocked(useHub.getState().save).mockRejectedValueOnce(Error("disk full"));
  await expect(run("role_create", { id: "reviewer", role })).rejects.toThrow("disk full");
  expect(useHub.getState().roles).toEqual([]);
  await expect(
    run("role_create", { id: "reviewer", role: { ...role, agentId: "missing" } }),
  ).rejects.toThrow("不可用");
  expect(useHub.getState().roles).toEqual([]);
});

test("roles used by conversations are archived instead of deleted", async () => {
  const created = (await run("role_create", { id: "reviewer", role })) as { revision: string };
  useHub.getState().update({ sessions: [{ ...session, roleIds: ["reviewer"] }] });
  await expect(run("role_delete", { id: "reviewer", revision: created.revision })).rejects.toThrow(
    "请归档",
  );
  expect(useHub.getState().roles).toHaveLength(1);
});

test("a role can be archived after its Agent was removed", async () => {
  const created = (await run("role_create", { id: "reviewer", role })) as { revision: string };
  useHub.getState().update({ detections: [], resources: [] });
  const archived = (await run("role_update", {
    id: "reviewer",
    revision: created.revision,
    archived: true,
  })) as { role: Role };
  expect(archived.role.archivedAt).toBeGreaterThan(0);
});

test("workflow CRUD shares graph validation and conditional native storage writes", async () => {
  const created = (await run("workflow_create", { definition })) as { revision: string };
  await expect(run("workflow_create", { definition })).rejects.toThrow("已存在");
  const read = (await run("workflow_get", { id: "flow" })) as {
    revision: string;
    definition: object;
  };
  expect(read.revision).toBe(created.revision);
  expect(await run("workflow_list")).toMatchObject({
    total: 1,
    items: [{ id: "flow", name: "Review" }],
  });
  const updated = (await run("workflow_update", {
    id: "flow",
    revision: read.revision,
    definition: { ...definition, name: "Updated" },
  })) as { revision: string };
  await expect(
    run("workflow_update", {
      id: "flow",
      revision: updated.revision,
      definition: { ...definition, nodes: [{ ...definition.nodes[0], roleId: "missing-role" }] },
    }),
  ).rejects.toThrow("角色已移除");
  await expect(run("workflow_delete", { id: "flow", revision: read.revision })).rejects.toThrow(
    "已更新",
  );
  await expect(
    run("workflow_update", {
      id: "flow",
      revision: updated.revision,
      definition: { ...definition, start: "missing" },
    }),
  ).rejects.toThrow();
  expect(records.size).toBe(1);
  await expect(run("workflow_delete", { id: "flow", revision: updated.revision })).resolves.toEqual(
    { deleted: true },
  );
  expect(records.size).toBe(0);
  expect(
    vi
      .mocked(call)
      .mock.calls.some(([, p]) => p?.action === "set" && "expectedValue" in (p.args as object)),
  ).toBe(true);
});

test("tasks keep resource bindings and caller revision when edited, and lists omit instructions", async () => {
  const item = {
    id: "task",
    title: "Task",
    instruction: "private instruction",
    note: "",
    revision: 7,
    state: "pending",
    mentionIds: ["skill"],
    attachments: [],
    parameters: {},
    agentId: "codex",
    profileId: "",
    workspaceId: "project",
    permissionMode: "ask",
  } as TaskInboxItem;
  vi.spyOn(taskInbox, "get").mockResolvedValue(item);
  const update = vi.spyOn(taskInbox, "update").mockResolvedValue(item);
  const action = vi.spyOn(taskInbox, "action").mockResolvedValue(item);
  await run("task_inbox_update", {
    id: "task",
    revision: 7,
    action: "edit",
    patch: { note: "new note" },
  });
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 7 }),
    "edit",
    expect.objectContaining({
      note: "new note",
      instruction: "private instruction",
      mentionIds: ["skill"],
    }),
  );
  await expect(
    run("task_inbox_update", { id: "task", revision: 6, action: "delete" }),
  ).rejects.toThrow("已更新");
  await run("task_inbox_update", { id: "task", revision: 7, action: "delete" });
  expect(action).toHaveBeenCalledWith(item, { action: "delete" });
  vi.mocked(call).mockResolvedValueOnce({ items: [item], total: 1 });
  expect(JSON.stringify(await run("task_inbox_list"))).not.toContain("private instruction");
});

test("schedule get, update, enable and delete use current revision and preserve executor", async () => {
  const task: ScheduledTask = {
    id: "plan",
    name: "Daily",
    prompt: "Check",
    workspaceId: "project",
    agentId: "codex",
    profileId: "",
    permissionMode: "ask",
    frequency: "daily",
    time: "09:00",
    intervalMinutes: 60,
    enabled: true,
    nextRun: 1,
    runs: [],
  };
  useHub.getState().update({ schedules: [task] });
  const read = (await run("schedule_get", { id: "plan" })) as { revision: string };
  await run("schedule_update", { id: "plan", revision: read.revision, patch: { time: "10:00" } });
  expect(useHub.getState().schedules![0]).toMatchObject({
    time: "10:00",
    agentId: "codex",
    permissionMode: "ask",
  });
  await expect(run("schedule_delete", { id: "plan", revision: read.revision })).rejects.toThrow(
    "已更新",
  );
  await run("schedule_update", {
    id: "plan",
    revision: scheduleRevision(useHub.getState().schedules![0]),
    enabled: false,
  });
  expect(useHub.getState().schedules![0].enabled).toBe(false);
  await run("schedule_delete", {
    id: "plan",
    revision: scheduleRevision(useHub.getState().schedules![0]),
  });
  expect(useHub.getState().schedules).toEqual([]);
});
