import { beforeEach, expect, test, vi } from "vitest";
const fixture = vi.hoisted(() => ({
  hub: {} as any,
  states: new Map<string, any>(),
  devices: [] as any[],
  runs: [] as any[],
}));
vi.mock("../src/lib/store", () => ({ useHub: { getState: () => fixture.hub } }));
vi.mock("../src/lib/devices", () => ({
  devices: {
    get state() {
      return { devices: fixture.devices };
    },
    snapshotFor: (id: string) => fixture.states.get(id),
    subscribe: vi.fn(),
  },
  deviceCoordinator: {
    get runs() {
      return fixture.runs;
    },
    subscribe: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  },
}));
vi.mock("../src/lib/bridge", () => ({ call: vi.fn(async () => ({ name: "主电脑" })) }));
import { deviceTargets, projectDeviceRun, handleDeviceTool } from "../src/lib/device-conversation";
import type { CoordinationRun } from "@lumo/protocol/coordination";
import type { Session } from "../src/lib/types";
const session = () =>
  ({
    id: "local",
    name: "任务",
    workspaceId: "local-project",
    agentId: "codex",
    mode: "single",
    status: "idle",
    messages: [
      { id: "u1", role: "user", blocks: [{ id: "b", type: "text", text: "任务1" }] },
      { id: "u2", role: "user", blocks: [{ id: "b2", type: "text", text: "后续任务" }] },
    ],
  }) as Session;
beforeEach(() => {
  fixture.hub = { workspaces: [{ id: "local-project", name: "应用" }], sessions: [session()] };
  fixture.devices = [{ id: "remote", name: "工作电脑" }];
  fixture.states.clear();
  fixture.runs = [];
  fixture.states.set("remote", {
    status: "connected",
    snapshot: {
      capabilities: ["device_tasks"],
      workspaces: [
        { id: "remote-project", name: "应用" },
        { id: "other-project", name: "其他" },
      ],
      agents: [{ id: "codex", name: "Codex" }],
      sessions: [],
    },
  });
});
test("matches remote project by name without leaking local project IDs, explicit mapping wins", () => {
  expect(deviceTargets(session())[0]).toMatchObject({
    workspaceId: "remote-project",
    agentId: "codex",
    enabled: false,
  });
  const s = session();
  s.deviceTargets = [{ deviceId: "remote", workspaceId: "other-project", agentId: "codex" }];
  expect(deviceTargets(s)[0]).toMatchObject({ workspaceId: "other-project", enabled: true });
  fixture.states.get("remote").snapshot.workspaces[0].name = "不同项目";
  expect(deviceTargets(session())[0].workspaceId).toBe("");
});
test("projects one stable result next to its source turn, keeps later history and result provenance", () => {
  const run = {
    id: "run",
    created: 123,
    origin: { sessionId: "local", userMessageId: "u1", sessionName: "任务", deviceName: "主电脑" },
    tasks: [
      {
        id: "task",
        deviceId: "remote",
        deviceName: "工作电脑",
        agentId: "codex",
        workspaceId: "remote-project",
        instruction: "执行",
        status: "completed",
        sessionId: "remote-session",
        result: "远程验证通过",
      },
    ],
    aggregate: false,
  } as CoordinationRun;
  const result = projectDeviceRun(session(), run);
  expect(result.messages.map((m) => m.id)).toEqual(["u1", "device-task-task", "u2"]);
  expect(result.messages[1]).toMatchObject({
    status: "completed",
    deviceExecution: { deviceName: "工作电脑", sessionId: "remote-session" },
  });
  expect(result.messages[1].blocks[0].text).toBe("远程验证通过");
  expect(projectDeviceRun(result, run)).toBe(result);
  expect(
    projectDeviceRun(session(), { ...run, origin: { ...run.origin!, sessionId: "another" } }),
  ).toEqual(session());
});
test("tools cannot dispatch unconfigured computers or read another session task, remote workers cannot relay again", async () => {
  await expect(
    handleDeviceTool("local", "device_dispatch", { deviceId: "remote", instruction: "执行" }),
  ).rejects.toThrow("尚未加入");
  await expect(
    handleDeviceTool("local", "device_wait", { taskId: "someone-else" }),
  ).rejects.toThrow("不属于");
  fixture.hub.sessions[0].deviceTask = { id: "upstream" };
  await expect(handleDeviceTool("local", "device_list", {})).rejects.toThrow("不能调度");
});

test("removed remote results are not resurrected on device reconnect", () => {
  const s = session();
  s.removedDeviceTaskIds = ["task"];
  const run = {
    id: "run",
    created: 123,
    origin: { sessionId: "local", userMessageId: "u1", sessionName: "任务", deviceName: "主电脑" },
    tasks: [
      {
        id: "task",
        deviceId: "remote",
        deviceName: "工作电脑",
        agentId: "codex",
        workspaceId: "remote-project",
        instruction: "执行",
        status: "completed",
        result: "结果",
      },
    ],
    aggregate: false,
  } as CoordinationRun;
  expect(projectDeviceRun(s, run)).toBe(s);
});
