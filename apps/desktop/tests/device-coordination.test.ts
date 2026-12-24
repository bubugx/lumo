import { expect, test, vi } from "vitest";
import {
  DeviceCoordinator,
  deviceTaskStatus,
  type DeviceAssignment,
  type DeviceTask,
} from "@lumo/protocol/coordination";
import type { ConnectionState } from "@lumo/protocol/remote-types";

test("parent admission is durable before remote dispatch and failure never sends the task", async () => {
  const f = fixture();
  const order: string[] = [];
  const request = f.transport.requestToDevice;
  f.transport.requestToDevice = vi.fn(async (...args: Parameters<typeof request>) => {
    order.push("remote");
    return request(...args);
  });
  const coordinator = new DeviceCoordinator(
    f.transport as any,
    f.storage,
    () => crypto.randomUUID(),
    async () => {
      order.push("admitted");
      expect(f.storage.write).toHaveBeenCalled();
    },
  );
  await coordinator.start("单项", [f.assignments[0]], false);
  expect(order).toEqual(["admitted", "remote"]);
  const denied = new DeviceCoordinator(
    f.transport as any,
    { read: async () => null, write: async () => {} },
    () => crypto.randomUUID(),
    async () => {
      throw Error("父执行未落盘");
    },
  );
  f.transport.requestToDevice.mockClear();
  const result = await denied.start("不能派发", [f.assignments[0]], false);
  expect(result.tasks[0].status).toBe("error");
  expect(result.tasks[0].error).toContain("父执行未落盘");
  expect(f.transport.requestToDevice).not.toHaveBeenCalled();
});

test("stop transport receipt cannot claim termination while target is still busy", async () => {
  const f = fixture();
  const run = await f.coordinator.start("停止核对", [f.assignments[0]], false);
  const task = run.tasks[0];
  await f.coordinator.stop(task.id);
  expect(task.stopStatus).toBe("requested");
  f.complete(task, "cancelled");
  await f.coordinator.sync();
  expect(task.stopStatus).toBe("confirmed");
});
function fixture() {
  const states = new Map<string, ConnectionState>(
    ["a", "b"].map((id) => [
      id,
      {
        status: "connected",
        error: "",
        snapshot: {
          capabilities: ["device_tasks"],
          agents: [{ id: "codex", name: "Codex" }],
          workspaces: [{ id: "project", name: id }],
          sessions: [],
          updated: 1,
        },
      },
    ]),
  );
  let saved: string | null = null,
    counter = 0;
  const listeners = new Set<() => void>();
  const storage = {
    read: vi.fn(async () => saved),
    write: vi.fn(async (value: string) => {
      saved = value;
    }),
  };
  const transport = {
    snapshotFor: (id: string) => states.get(id),
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    requestToDevice: vi.fn(async (id: string, method: string, args: any) => {
      if (method === "dispatch_device_task") return { id: `${id}-${args.taskId}` };
      if (method === "find_device_task") return { id: `${id}-${args.taskId}` };
      if (method === "device_task_result") return { text: `${id} 完整结果`, nextOffset: null };
      return {};
    }),
  };
  const coordinator = new DeviceCoordinator(
    transport as any,
    storage,
    () => `task-number-${++counter}`,
  );
  const assignments: DeviceAssignment[] = ["a", "b"].map((deviceId) => ({
    deviceId,
    deviceName: `电脑 ${deviceId}`,
    workspaceId: "project",
    agentId: "codex",
    instruction: `执行 ${deviceId}`,
  }));
  const complete = (task: DeviceTask, status = "completed") => {
    states.get(task.deviceId)!.snapshot.sessions.push({
      id: task.sessionId!,
      name: "task",
      status: "idle",
      mode: "single",
      agentId: "codex",
      workspaceId: "project",
      created: 1,
      deviceTask: { id: task.id },
      messages: [
        {
          id: "reply",
          role: "assistant",
          name: "Codex",
          text: "截取的快照",
          time: 2,
          status,
        },
      ],
    });
  };
  return {
    states,
    storage,
    transport,
    coordinator,
    assignments,
    complete,
    emit: () => listeners.forEach((fn) => fn()),
    saved: () => saved,
  };
}
test("parallel dispatch is durable first and acknowledges admission only; exact device handles stay isolated", async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: string[] = [];
  f.transport.requestToDevice.mockImplementation(async (id, method, args) => {
    expect(
      JSON.parse(f.saved()!)
        .flatMap((r: any) => r.tasks)
        .some((t: any) => t.id === args.taskId),
    ).toBe(true);
    seen.push(id);
    await gate;
    return { id: `${id}-session` };
  });
  const job = f.coordinator.start("协作", f.assignments, false);
  await vi.waitFor(() => expect(seen).toEqual(["a", "b"]));
  await expect(f.coordinator.start("再次", f.assignments)).rejects.toThrow("未结束");
  release();
  const run = await job;
  expect(run.tasks.map((task) => [task.deviceId, task.sessionId, task.status])).toEqual([
    ["a", "a-session", "running"],
    ["b", "b-session", "running"],
  ]);
});
test("one failed computer does not terminate the other; aggregate uses full fetched results and distinguishes failures", async () => {
  const f = fixture(),
    run = await f.coordinator.start("协作", f.assignments);
  f.complete(run.tasks[0], "error");
  await f.coordinator.sync();
  expect(run.tasks.map((task) => task.status)).toEqual(["error", "running"]);
  expect(run.summary).toBeUndefined();
  f.complete(run.tasks[1]);
  await f.coordinator.sync();
  expect(run.summary?.deviceId).toBe("b");
  expect(run.summary?.commandId).toBe(run.summary?.id);
  expect(run.summary?.attemptId).not.toBe(run.tasks[1].attemptId);
  expect(run.summary?.contextSnapshot?.taskId).toBe(run.summary?.id);
  expect(run.summary?.contextSnapshot?.intent.instruction).toBe(run.summary?.instruction);
  expect(run.summary?.instruction).toContain("执行失败");
  expect(run.summary?.instruction).toContain("b 完整结果");
  expect(run.summary?.instruction).not.toContain("截取的快照");
  await f.coordinator.sync();
  expect(
    f.transport.requestToDevice.mock.calls.filter(
      ([, method]) => method === "dispatch_device_task",
    ),
  ).toHaveLength(3);
  f.complete(run.summary!);
  await f.coordinator.sync();
  expect(run.summary?.status).toBe("completed");
  expect(f.coordinator.report(run)).toContain("汇总：");
});
test("lost acknowledgement is reconciled by identity without resending, including after restart", async () => {
  const f = fixture();
  f.transport.requestToDevice.mockRejectedValueOnce(new Error("回包丢失"));
  const run = await f.coordinator.start("协作", [f.assignments[0]], false);
  expect(run.tasks[0].status).toBe("uncertain");
  const restarted = new DeviceCoordinator(f.transport as any, f.storage, () => "never-new");
  await restarted.restore();
  await restarted.reconcile(run.tasks[0].id);
  expect(restarted.runs[0].tasks[0].status).toBe("running");
  expect(
    f.transport.requestToDevice.mock.calls.filter(
      ([, method]) => method === "dispatch_device_task",
    ),
  ).toHaveLength(1);
  expect(f.transport.requestToDevice.mock.calls.at(-1)?.[1]).toBe("find_device_task");
});
test("an interrupted durable dispatch becomes uncertain; missing identity is failed, never automatically restarted", async () => {
  const f = fixture();
  const run = await f.coordinator.start("协作", [f.assignments[0]], false);
  run.tasks[0].status = "dispatching";
  delete run.tasks[0].sessionId;
  await f.storage.write(JSON.stringify([run]));
  const restored = new DeviceCoordinator(f.transport as any, f.storage, () => "unused");
  await restored.restore();
  expect(restored.runs[0].tasks[0].status).toBe("uncertain");
  f.transport.requestToDevice.mockResolvedValueOnce(null as any);
  await restored.reconcile(run.tasks[0].id);
  expect(restored.runs[0].tasks[0].status).toBe("error");
  expect(
    f.transport.requestToDevice.mock.calls.filter(
      ([, method]) => method === "dispatch_device_task",
    ),
  ).toHaveLength(1);
});
test("failed initial storage makes no side effect and can be retried; read failures do not poison restore", async () => {
  const f = fixture();
  f.storage.read.mockRejectedValueOnce(Error("disk"));
  await expect(f.coordinator.restore()).rejects.toThrow("恢复");
  await f.coordinator.restore();
  f.storage.write.mockRejectedValueOnce(Error("disk"));
  await expect(f.coordinator.start("协作", f.assignments)).rejects.toThrow("保存");
  expect(f.transport.requestToDevice).not.toHaveBeenCalled();
  expect(f.coordinator.runs).toHaveLength(0);
  await f.coordinator.start("协作", f.assignments, false);
  expect(f.transport.requestToDevice).toHaveBeenCalledTimes(2);
});
test("invalid stored summary is rejected without overwriting original records", async () => {
  const f = fixture();
  const run = await f.coordinator.start("协作", f.assignments, false);
  await f.storage.write(JSON.stringify([{ ...run, summary: { id: "broken" } }]));
  f.storage.write.mockClear();
  const restored = new DeviceCoordinator(f.transport as any, f.storage, () => "unused");
  await expect(restored.restore()).rejects.toThrow("原数据未覆盖");
  expect(f.storage.write).not.toHaveBeenCalled();
});
test("summary storage failure sends nothing; later observation retries its durable preparation exactly once", async () => {
  const f = fixture(),
    run = await f.coordinator.start("协作", f.assignments);
  f.complete(run.tasks[0]);
  f.complete(run.tasks[1]);
  f.storage.write.mockRejectedValueOnce(Error("disk"));
  await f.coordinator.sync();
  expect(run.summary).toBeUndefined();
  expect(f.coordinator.error).toContain("保存");
  expect(
    f.transport.requestToDevice.mock.calls.filter(
      ([, method]) => method === "dispatch_device_task",
    ),
  ).toHaveLength(2);
  await f.coordinator.sync();
  await f.coordinator.sync();
  expect(run.summary?.status).toBe("running");
  expect(
    f.transport.requestToDevice.mock.calls.filter(
      ([, method]) => method === "dispatch_device_task",
    ),
  ).toHaveLength(3);
});
test("events arriving during result fetch are observed before sync finishes", async () => {
  const f = fixture(),
    run = await f.coordinator.start("协作", f.assignments, false);
  f.complete(run.tasks[0]);
  f.transport.requestToDevice.mockImplementationOnce(async () => {
    f.complete(run.tasks[1]);
    f.emit();
    return { text: "a full", nextOffset: null } as any;
  });
  await f.coordinator.sync();
  expect(run.tasks.map((task) => task.status)).toEqual(["completed", "completed"]);
});
test("bounded result pages and failed fetches explicitly label truncation; approvals and offline states stay visible", async () => {
  const f = fixture(),
    run = await f.coordinator.start("协作", f.assignments, false);
  f.complete(run.tasks[0]);
  f.transport.requestToDevice.mockImplementation(async (_id, method, args) =>
    method === "device_task_result"
      ? { text: "x".repeat(32000), nextOffset: args.offset + 32000 }
      : ({} as any),
  );
  await f.coordinator.sync();
  expect(run.tasks[0].result).toHaveLength(32000);
  expect(run.tasks[0].resultTruncated).toBe(true);
  f.complete(run.tasks[1]);
  f.states.get("b")!.snapshot.sessions[0].status = "approval";
  await f.coordinator.sync();
  expect(run.tasks[1].status).toBe("approval");
  expect(deviceTaskStatus(run.tasks[1], f.states.get("b"))).toBe("等待审批");
  f.states.get("b")!.status = "offline";
  expect(deviceTaskStatus(run.tasks[1], f.states.get("b"))).toContain("重新上线");
  f.states.get("b")!.status = "connected";
  f.states.get("b")!.snapshot.sessions[0].status = "idle";
  f.transport.requestToDevice.mockRejectedValueOnce(Error("offline"));
  await f.coordinator.sync();
  expect(run.tasks[1].resultTruncated).toBe(true);
  expect(f.coordinator.report(run)).toContain("结果已截取");
});
test("duplicate devices, unavailable projects and outdated hosts are rejected before dispatch", async () => {
  const f = fixture();
  await expect(f.coordinator.start("任务", [f.assignments[0], f.assignments[0]])).rejects.toThrow(
    "每台设备",
  );
  await expect(
    f.coordinator.start("任务", [{ ...f.assignments[0], workspaceId: "foreign" }]),
  ).rejects.toThrow("无效");
  f.states.get("a")!.snapshot.capabilities = [];
  await expect(f.coordinator.start("任务", [f.assignments[0]])).rejects.toThrow("更新客户端");
  expect(f.transport.requestToDevice).not.toHaveBeenCalled();
});

test("conversation tasks preserve source identity on both computers and allow independent child jobs", async () => {
  const f = fixture();
  const origin = {
    sessionId: "source-session",
    userMessageId: "user-message",
    sessionName: "当前设计任务",
    deviceName: "主电脑",
  };
  const [a, b] = await Promise.all([
    f.coordinator.start("子任务A", [f.assignments[0]], false, origin),
    f.coordinator.start("子任务B", [f.assignments[1]], false, origin),
  ]);
  expect(a.origin).toEqual(origin);
  expect(b.origin).toEqual(origin);
  expect(
    f.transport.requestToDevice.mock.calls
      .filter((c) => c[1] === "dispatch_device_task")
      .map((c) => c[2].origin),
  ).toEqual([origin, origin]);
  expect(JSON.parse(f.saved()!).every((r: any) => r.origin.sessionId === origin.sessionId)).toBe(
    true,
  );
  f.complete(a.tasks[0]);
  f.complete(b.tasks[0]);
  await f.coordinator.sync();
  expect(a.tasks[0].result).toContain("a 完整结果");
  expect(b.tasks[0].result).toContain("b 完整结果");
  expect(a.summary).toBeUndefined();
});
