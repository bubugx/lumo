import { beforeEach, expect, it, vi } from "vitest";
import type { Hub } from "../src/lib/hub-types";
import type { OnboardingProgress } from "../src/lib/onboarding";
const f = vi.hoisted(() => ({
  hub: {} as Hub,
  progress: {
    version: 1,
    step: "task",
    startedAt: 1,
    selection: { agentId: "claude", profileId: "" },
  } as OnboardingProgress,
  call: vi.fn(),
  saveProgress: vi.fn(),
  send: vi.fn(),
}));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  uid: () => "sample",
  call: f.call,
  errorText: (e: unknown) => String(e),
}));
vi.mock("../src/lib/onboarding", () => ({
  loadOnboardingProgress: async () => {},
  saveOnboardingProgress: f.saveProgress,
  useOnboarding: {
    getState: () => ({ progress: f.progress, loaded: true, error: "" }),
    subscribe: () => () => {},
  },
}));
vi.mock("../src/lib/store", () => ({
  useHub: { getState: () => f.hub, subscribe: () => () => {} },
  patchSession: (id: string, patch: (s: Hub["sessions"][number]) => Hub["sessions"][number]) => {
    f.hub.sessions = f.hub.sessions.map((s) => (s.id === id ? patch(s) : s));
  },
}));
vi.mock("../src/lib/file-preview", () => ({ openArtifact: vi.fn() }));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  f.progress = {
    version: 1,
    step: "task",
    startedAt: 1,
    selection: { agentId: "claude", profileId: "" },
  };
  f.saveProgress.mockImplementation(async (patch: Partial<OnboardingProgress>) => {
    Object.assign(f.progress, patch);
  });
  f.call.mockResolvedValue("/tmp/example");
  f.send.mockResolvedValue(undefined);
  f.hub = {
    agents: [{ id: "claude", name: "Claude", protocol: "claude", command: "claude" }],
    profiles: [],
    detections: [{ id: "claude", installed: true, readiness: "ready" }],
    providerInstances: [],
    sessions: [],
    defaultPermissionMode: "full",
    save: vi.fn().mockResolvedValue(undefined),
    send: f.send,
    update(patch: Partial<Hub>) {
      Object.assign(this, patch);
    },
    newSession(_mode: string, _workspace: string, options: { id: string }) {
      const session = {
        id: options.id,
        messages: [],
        mode: "single",
        permissionMode: "full",
        status: "idle",
      };
      this.sessions.push(session);
      return session;
    },
  } as unknown as Hub;
});
it("durably reserves one sample before dispatch and joins double clicks", async () => {
  const { startFirstTask } = await import("../src/lib/first-task");
  await Promise.all([startFirstTask(), startFirstTask()]);
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.progress.sampleSessionId).toBe("sample");
  expect(f.hub.sessions[0]).toMatchObject({ permissionMode: "ask", titleStatus: "generated" });
  expect(f.hub.defaultPermissionMode).toBe("full");
  expect(f.saveProgress.mock.invocationCallOrder[0]).toBeLessThan(
    f.send.mock.invocationCallOrder[0],
  );
});
it("does not dispatch when durable reservation fails", async () => {
  f.saveProgress.mockRejectedValue(Error("disk unavailable"));
  const { startFirstTask } = await import("../src/lib/first-task");
  await expect(startFirstTask()).rejects.toThrow("disk unavailable");
  expect(f.send).not.toHaveBeenCalled();
});
it("returns to an existing or missing sample record without replaying its request", async () => {
  f.progress.sampleSessionId = "prior";
  const { startFirstTask } = await import("../src/lib/first-task");
  await expect(startFirstTask()).rejects.toThrow("移除");
  expect(f.send).not.toHaveBeenCalled();
  f.hub.sessions.push({ id: "prior", messages: [], status: "idle" } as Hub["sessions"][number]);
  expect(await startFirstTask()).toBe("prior");
  expect(f.send).not.toHaveBeenCalled();
});

it("keeps remote A2A work out of the local file example", async () => {
  f.hub.agents[0].protocol = "a2a";
  const { startFirstTask } = await import("../src/lib/first-task");
  await expect(startFirstTask()).rejects.toThrow("本地 Agent");
  expect(f.hub.sessions).toHaveLength(0);
  expect(f.call).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

function completedSample() {
  f.progress.sampleSessionId = "sample";
  f.progress.sampleRunId = "run";
  f.hub.sessions = [
    {
      id: "sample",
      mode: "single",
      status: "completed",
      directory: "/tmp/example",
      messages: [
        {
          role: "assistant",
          status: "completed",
          runId: "run",
          time: 2,
          blocks: [{ type: "text", text: "已完成 [文件](Lumo-待办清单.md)" }],
        },
      ],
    },
  ] as Hub["sessions"];
}

it("does not treat a claimed file link as an existing artifact", async () => {
  completedSample();
  f.call.mockResolvedValue([]);
  const { verifyFirstTaskArtifact } = await import("../src/lib/first-task");
  await expect(verifyFirstTaskArtifact()).rejects.toThrow("尚未找到示例文件");
  expect(f.progress.sampleCompletedAt).toBeUndefined();
  expect(f.progress.firstSuccessAt).toBeUndefined();
  expect(f.saveProgress).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

it("requires a nonempty readable artifact before recording success", async () => {
  completedSample();
  f.call.mockImplementation(async (method: string) => {
    if (method === "list_session_artifacts") return [{ path: "Lumo-待办清单.md" }];
    if (method === "read_preview_file") throw Error("file unavailable");
  });
  const { verifyFirstTaskArtifact } = await import("../src/lib/first-task");
  await expect(verifyFirstTaskArtifact()).rejects.toThrow("file unavailable");
  expect(f.saveProgress).not.toHaveBeenCalled();

  f.call.mockImplementation(async (method: string) =>
    method === "list_session_artifacts" ? [{ path: "Lumo-待办清单.md" }] : "  ",
  );
  await expect(verifyFirstTaskArtifact()).rejects.toThrow("文件为空");
  expect(f.saveProgress).not.toHaveBeenCalled();

  f.call.mockImplementation(async (method: string) =>
    method === "list_session_artifacts"
      ? [{ path: "Lumo-待办清单.md" }]
      : "# 待办清单\n\n- [ ] 整理本周资料\n",
  );
  await verifyFirstTaskArtifact();
  expect(f.progress).toMatchObject({
    step: "done",
    sampleRunId: "run",
    samplePath: "Lumo-待办清单.md",
    sampleCompletedAt: expect.any(Number),
    firstSuccessAt: expect.any(Number),
  });
  expect(f.progress.artifactOpenedAt).toBeUndefined();
  expect(f.send).not.toHaveBeenCalled();
});

it.each(["error", "cancelled"] as const)(
  "never verifies later success for a %s sample and requires an explicit retry",
  async (status) => {
    completedSample();
    const sample = f.hub.sessions[0];
    sample.messages[0].status = status;
    sample.messages.push({ ...sample.messages[0], runId: "later", status: "completed", time: 3 });
    const { firstTaskState } = await import("../src/lib/first-task-state");
    const { startFirstTask, verifyFirstTaskArtifact } = await import("../src/lib/first-task");
    expect(firstTaskState(f.progress, sample)).toBe("failed");
    await expect(verifyFirstTaskArtifact()).rejects.toThrow("尚未确认示例执行完成");
    expect(f.call).not.toHaveBeenCalled();
    expect(f.saveProgress).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    await startFirstTask(true);
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.progress.sampleRunId).toBeUndefined();
    expect(f.progress.sampleCompletedAt).toBeUndefined();
  },
);
