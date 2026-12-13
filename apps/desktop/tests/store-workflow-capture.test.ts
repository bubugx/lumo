import { expect, it, vi } from "vitest";
import type { Session } from "../src/lib/types";
const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  call: mock.call,
  uid: () => crypto.randomUUID(),
  errorText: (error: Error) => error.message,
  chooseDirectory: vi.fn(),
  chooseFile: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));
import { useHub } from "../src/lib/store";
import { WORKFLOW_CAPTURE } from "../src/lib/workflow-authoring";

it("keeps capture in chat and prevents a normal send from entering the native queue during capture", async () => {
  const source = {
    id: "capture-source",
    workspaceId: "project",
    name: "来源会话",
    agentId: "codex",
    profileId: "",
    mode: "single",
    roleIds: [],
    status: "completed",
    nativeIds: {},
    created: 1,
    messages: [
      {
        id: "original",
        role: "assistant",
        name: "Codex",
        status: "completed",
        time: 1,
        blocks: [{ id: "text", type: "text", text: "已执行并验证" }],
      },
    ],
  } as Session;
  useHub.setState({
    sessions: [source],
    activeSession: source.id,
    activeWorkspace: "project",
    page: "workbench",
    workspaces: [{ id: "project", name: "项目", path: "/project" }],
    ready: true,
    plugins: [
      {
        id: "lumo.workflow-studio",
        enabled: true,
        manifest: { permissions: ["storage", "editor.ai"] },
      },
    ] as never,
    detections: [{ id: "codex", installed: true }],
    profiles: [],
    roles: [],
    resources: [],
  });
  let release!: () => void;
  mock.call.mockImplementation(async (command: string, args: any) => {
    if (command === "plugin_database")
      return args.action === "list" ? { items: [], total: 0 } : null;
    if (command === "plugin_editor")
      return new Promise((resolve) => {
        release = () =>
          resolve({
            text: JSON.stringify({
              workflow: {
                name: "整理产物",
                start: "run",
                nodes: [{ id: "run", name: "执行", kind: "custom", prompt: "执行并验证" }],
              },
            }),
          });
      });
  });
  const capture = useHub.getState().send("整理当前会话", [], { mentionIds: [WORKFLOW_CAPTURE] });
  await vi.waitFor(() => expect(release).toBeDefined());
  try {
    expect(useHub.getState().page).toBe("workbench");
    await expect(useHub.getState().send("另一项任务")).rejects.toThrow("正在整理需求");
    expect(
      mock.call.mock.calls.some(([command]) =>
        ["host_queue_enqueue", "run_agent"].includes(command),
      ),
    ).toBe(false);
  } finally {
    release();
    await capture;
  }
  expect(useHub.getState().sessions[0].messages.at(-1)?.workflowArtifact?.name).toBe("整理产物");
});
