import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Hub } from "../src/lib/hub-types";
import type { Session } from "../src/lib/types";
import { parseWorkflowSuggestion, workflowTranscript } from "../src/lib/workflow-authoring";
import {
  recoverWorkflowCapture,
  runWorkflowCapture,
  stopWorkflowCapture,
  workflowCapturePending,
  workflowUpdateTarget,
} from "../src/lib/workflow-conversation";
import type { Workflow } from "../src/lib/workflows";

const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  call: mock.call,
  errorText: (error: Error) => error.message,
  uid: () => crypto.randomUUID(),
}));

function definition(name = "需求执行工作流") {
  return parseWorkflowSuggestion(
    JSON.stringify({
      workflow: {
        name,
        start: "execute",
        nodes: [
          { id: "execute", name: "执行", kind: "custom", prompt: "执行 {{input}} 并验证结果。" },
        ],
      },
    }),
  ).workflow!;
}
function fixture(library: Workflow[] = []) {
  let state = {
    workspaces: [{ id: "w", path: "/project" }],
    activeWorkspace: "w",
    activeSession: "s",
    page: "workbench",
    libraryRoot: "",
    profiles: [],
    agents: [{ id: "codex", name: "Codex", protocol: "codex" }],
    roles: [],
    resources: [],
    detections: [{ id: "codex", installed: true }],
    plugins: [
      {
        id: "lumo.workflow-studio",
        enabled: true,
        manifest: { permissions: ["storage", "editor.ai"] },
      },
    ],
    sessions: [
      {
        id: "s",
        workspaceId: "w",
        agentId: "codex",
        name: "任务",
        status: "completed",
        messages: [
          {
            id: "original-user",
            role: "user",
            name: "你",
            blocks: [{ id: "b1", type: "text", text: "实现功能" }],
          },
          {
            id: "original-reply",
            role: "assistant",
            name: "Codex",
            status: "completed",
            blocks: [{ id: "b2", type: "text", text: "已经实现并测试。" }],
          },
        ],
      },
    ],
    save: vi.fn(async () => {}),
    update: (values: Partial<Hub>) => {
      state = { ...state, ...values } as Hub;
    },
  } as unknown as Hub;
  const saved: Workflow[] = [];
  let respond = async () => ({ text: JSON.stringify({ workflow: definition() }) });
  mock.call.mockImplementation(async (command: string, args: any) => {
    if (command === "plugin_editor") return args.action === "cancel" ? null : respond();
    if (command === "plugin_database") {
      if (args.action === "list")
        return { items: library.map((value) => ({ key: value.id, value })), total: library.length };
      if (args.action === "get") return library.find((item) => item.id === args.args.key);
      if (args.action === "set") {
        saved.push(args.args.value);
        return null;
      }
    }
    throw Error("Unexpected native call " + command);
  });
  return {
    get: () => state,
    source: () => state.sessions[0],
    saved,
    library,
    respond: (next: typeof respond) => {
      respond = next;
    },
  };
}

beforeEach(() => vi.clearAllMocks());
describe("conversation workflow capture", () => {
  it("recovers an interrupted capture after reload and preserves its update target for retry", async () => {
    const f = fixture([{ ...definition("发布流程"), id: "release" }]);
    const authoring = { request: "更新发布流程", targetId: "release", history: [] };
    const interrupted = {
      ...f.source(),
      status: "thinking",
      messages: [
        ...f.source().messages,
        {
          id: "capture-user",
          role: "user",
          name: "你",
          time: 1,
          mentionIds: ["workflow-authoring:capture"],
          blocks: [{ id: "request", type: "text", text: "更新发布流程" }],
        },
        {
          id: "capture-reply",
          role: "assistant",
          name: "需求整理",
          time: 1,
          status: "thinking",
          workflowAuthoring: authoring,
          blocks: [{ id: "progress", type: "text", text: "正在梳理会话中的执行过程…" }],
        },
      ],
    } as Session;
    const recovered = recoverWorkflowCapture(interrupted);
    expect(recovered.status).toBe("cancelled");
    expect(recovered.messages.at(-1)).toMatchObject({
      status: "cancelled",
      workflowAuthoring: authoring,
      blocks: [{ text: expect.stringContaining("可以重试") }],
    });
    expect(recoverWorkflowCapture(recovered)).toBe(recovered);
    f.get().update({ sessions: [recovered] });
    await runWorkflowCapture(f.get, f.source(), "更新发布流程", { retryMessageId: "capture-user" });
    expect(f.saved[0].id).toBe("release");
    expect(f.source().status).toBe("completed");
  });

  it("accepts omitted terminal links, creates a real workflow and keeps the original chat open", async () => {
    const f = fixture();
    const accepted = vi.fn();
    await runWorkflowCapture(f.get, f.source(), "整理当前任务", { onAccepted: accepted });
    expect(accepted).toHaveBeenCalledOnce();
    expect(f.get().page).toBe("workbench");
    expect(f.saved).toHaveLength(1);
    expect(f.saved[0].nodes[0]).toMatchObject({ next: "", pass: "", fail: "" });
    expect(f.source().messages.at(-1)).toMatchObject({
      status: "completed",
      workflowArtifact: { id: f.saved[0].id, updated: false },
    });
    expect(workflowTranscript(f.source())).toBe(
      "user · 你 · 实现功能\nassistant · Codex · completed · 已经实现并测试。",
    );
  });

  it("updates an explicitly named workflow and handles 'do not create a new workflow'", async () => {
    const current = { ...definition(), id: "existing" };
    const f = fixture([current]);
    await runWorkflowCapture(
      f.get,
      f.source(),
      "不要新建工作流，整理执行过程，更新到现在的需求执行工作流中",
    );
    expect(f.saved).toHaveLength(1);
    expect(f.saved[0].id).toBe("existing");
    expect(f.source().messages.at(-1)?.workflowArtifact?.updated).toBe(true);
    expect(
      mock.call.mock.calls.find(
        ([command, args]) => command === "plugin_editor" && args.action === "workflow",
      )?.[1].args.text,
    ).toContain('"id":"existing"');
  });

  it("asks about an ambiguous update, restores the question from saved messages and continues in chat", async () => {
    const f = fixture([definition("发布流程"), definition("审核流程")]);
    await runWorkflowCapture(f.get, f.source(), "更新之前的工作流");
    expect(f.saved).toHaveLength(0);
    expect(workflowCapturePending(f.source())?.request).toContain("更新");
    const restored = JSON.parse(JSON.stringify(f.source())) as Session;
    f.get().update({ sessions: [restored] });
    await runWorkflowCapture(f.get, f.source(), "审核流程");
    expect(f.saved[0].id).toBe(f.library[1].id);
    expect(f.source().messages.at(-1)?.workflowArtifact?.updated).toBe(true);
    expect(workflowUpdateTarget("更新发布流程与审核流程\n审核流程", f.library).target?.name).toBe(
      "审核流程",
    );
  });

  it("can leave a clarification in chat without generating a workflow", async () => {
    const f = fixture([definition("发布流程")]);
    await runWorkflowCapture(f.get, f.source(), "更新之前的工作流");
    expect(workflowCapturePending(f.source())).toBeDefined();
    await runWorkflowCapture(f.get, f.source(), "取消整理");
    expect(workflowCapturePending(f.source())).toBeUndefined();
    expect(f.source().messages.at(-1)?.blocks[0].text).toContain("可以继续当前会话");
    expect(mock.call.mock.calls.some(([command]) => command === "plugin_editor")).toBe(false);
    expect(f.saved).toHaveLength(0);
  });

  it("allows navigation during generation while protecting the actual source and concurrent workflow edits", async () => {
    const f = fixture();
    f.respond(async () => {
      f.get().update({ activeSession: "another", activeWorkspace: "another", page: "plugin" });
      return { text: JSON.stringify({ workflow: definition() }) };
    });
    await runWorkflowCapture(f.get, f.source(), "整理任务");
    expect(f.saved).toHaveLength(1);
    const changed = fixture();
    changed.respond(async () => {
      changed.get().update({ sessions: [{ ...changed.source(), workspaceId: "changed" }] });
      return { text: JSON.stringify({ workflow: definition() }) };
    });
    await runWorkflowCapture(changed.get, changed.source(), "整理任务");
    expect(changed.saved).toHaveLength(0);
    expect(changed.source().messages.at(-1)).toMatchObject({
      status: "error",
      blocks: [{ text: expect.stringContaining("来源会话或项目已变化") }],
    });
    const edited = fixture([definition()]);
    edited.respond(async () => {
      edited.library[0] = { ...edited.library[0], description: "Concurrent edit" };
      return { text: JSON.stringify({ workflow: definition() }) };
    });
    await runWorkflowCapture(edited.get, edited.source(), "更新需求执行工作流");
    expect(edited.saved).toHaveLength(0);
    expect(edited.source().messages.at(-1)?.blocks[0].text).toContain("整理期间已被修改");
  });

  it("cancels an in-flight generation and never saves its late result", async () => {
    const f = fixture();
    let release!: () => void;
    f.respond(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ text: JSON.stringify({ workflow: definition() }) });
        }),
    );
    const run = runWorkflowCapture(f.get, f.source(), "整理任务");
    await vi.waitFor(() => expect(release).toBeDefined());
    const stopping = stopWorkflowCapture("s");
    release();
    expect(await stopping).toBe(true);
    await run;
    expect(f.saved).toHaveLength(0);
    expect(f.source().messages.at(-1)?.status).toBe("cancelled");
    expect(mock.call).toHaveBeenCalledWith(
      "plugin_editor",
      expect.objectContaining({ action: "cancel" }),
    );
  });

  it("keeps the existing workflow target when a clarification reply fails and is retried", async () => {
    const f = fixture([{ ...definition("发布流程"), id: "release" }]);
    await runWorkflowCapture(f.get, f.source(), "更新之前的工作流");
    f.respond(async () => {
      throw Error("Connection interrupted");
    });
    await runWorkflowCapture(f.get, f.source(), "发布流程");
    expect(f.saved).toHaveLength(0);
    const retryId = f.source().messages.at(-2)!.id;
    expect(f.source().messages.at(-1)?.workflowAuthoring?.targetId).toBe("release");
    f.respond(async () => ({ text: JSON.stringify({ workflow: definition("发布流程") }) }));
    await runWorkflowCapture(f.get, f.source(), "发布流程", { retryMessageId: retryId });
    expect(f.saved).toHaveLength(1);
    expect(f.saved[0].id).toBe("release");
    expect(f.source().messages.filter((message) => message.id === retryId)).toHaveLength(1);
    expect(workflowTranscript(f.source())).not.toContain("Connection interrupted");
    expect(workflowTranscript(f.source())).not.toContain("发布流程");
  });

  it("rejects actual source edits and cannot overwrite a new task after its reply was removed", async () => {
    const f = fixture();
    f.respond(async () => {
      f.get().update({
        sessions: [
          {
            ...f.source(),
            status: "thinking",
            messages: [
              ...f.source().messages.slice(0, -1),
              {
                id: "new-task",
                role: "assistant",
                name: "Codex",
                time: 1,
                status: "thinking",
                blocks: [],
              },
            ],
          },
        ],
      });
      return { text: JSON.stringify({ workflow: definition() }) };
    });
    await runWorkflowCapture(f.get, f.source(), "整理任务");
    expect(f.saved).toHaveLength(0);
    expect(f.source().status).toBe("thinking");
    expect(f.source().messages.at(-1)?.id).toBe("new-task");
  });
});
