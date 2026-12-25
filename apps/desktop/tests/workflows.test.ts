import { describe, expect, it, vi } from "vitest";
import {
  bindWorkflow,
  workflowResources,
  executeWorkflow,
  parseWorkflow,
  runWorkflowGraph,
  type WorkflowNode,
} from "../src/lib/workflows";
import type { Hub } from "../src/lib/hub-types";
import type { Session } from "../src/lib/types";

function node(id: string, properties: Partial<WorkflowNode> = {}): WorkflowNode {
  return {
    id,
    name: id,
    kind: "task",
    prompt: "work",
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
    ...properties,
  };
}

function graph(nodes: WorkflowNode[], maxSteps = 20) {
  return parseWorkflow({
    version: 1,
    id: "qa",
    name: "QA",
    description: "",
    start: "draft",
    maxSteps,
    nodes,
    knowledgeIds: [],
  });
}

const review = node("review", { kind: "review", fail: "draft", pass: "deliver" });
const cycle = [node("draft", { next: "review" }), review, node("deliver")];

describe("workflow graph", () => {
  it("expands mixed-case output and shared keys without folding case", async () => {
    const flow = graph([
      node("draft", { outputKey: "reportText", shareKey: "API_RESULT", next: "deliver" }),
      node("deliver", {
        prompt: "{{outputs.reportText}} / {{ context.API_RESULT }} / {{outputs.reporttext}}",
      }),
    ]);
    const prompts: string[] = [];
    await executeWorkflow(
      flow,
      async (visit) => {
        prompts.push(visit.prompt!);
        return "summary";
      },
      vi.fn(),
      () => false,
    );
    expect(prompts[1]).toBe("summary / summary / （outputs.reporttext 尚无值）");
  });

  it("passes results and review feedback between visits, and traverses the selected branches", async () => {
    const seen = vi.fn(async ({ node, attempt }) =>
      node.kind === "review"
        ? attempt === 1
          ? "more evidence\nWORKFLOW_DECISION: FAIL"
          : "verified\nWORKFLOW_DECISION: PASS"
        : `output of ${node.name} attempt ${attempt}`,
    );
    const decision = vi.fn();
    await expect(executeWorkflow(graph(cycle), seen, decision, () => false)).resolves.toBe(5);
    expect(seen.mock.calls.map(([visit]) => visit.node.id)).toEqual([
      "draft",
      "review",
      "draft",
      "review",
      "deliver",
    ]);
    expect(seen.mock.calls[2][0]).toMatchObject({ review: "more evidence", attempt: 2 });
    expect(seen.mock.calls[4][0]).toMatchObject({
      previous: { name: "draft", output: "output of draft attempt 2" },
      review: "verified",
    });
    expect(decision.mock.calls.map(([, passed, next]) => [passed, next.id])).toEqual([
      [false, "draft"],
      [true, "deliver"],
    ]);
  });

  it("runs parallel branches together and joins all selected inputs exactly once", async () => {
    const workflow = graph([
      node("draft", { routes: { next: ["review", "fast"] } }),
      node("review", { kind: "review", pass: "join", fail: "skipped" }),
      node("fast", { next: "join" }),
      node("skipped", { next: "join" }),
      node("join", { prompt: "{{previous}}" }),
    ]);
    expect(workflow.version).toBe(3);
    let releaseReview!: () => void;
    let fastStarted!: () => void;
    const review = new Promise<void>((resolve) => {
      releaseReview = resolve;
    });
    const fast = new Promise<void>((resolve) => {
      fastStarted = resolve;
    });
    const seen: string[] = [];
    const result = runWorkflowGraph(
      workflow,
      new Map(),
      "",
      async (visit) => {
        seen.push(visit.node.id);
        if (visit.node.id === "review") {
          await review;
          return "review result\nWORKFLOW_DECISION: PASS";
        }
        if (visit.node.id === "fast") fastStarted();
        if (visit.node.id === "join") {
          expect(visit.prompt).toContain("review result");
          expect(visit.prompt).toContain("fast result");
        }
        return visit.node.id + " result";
      },
      vi.fn(),
      () => false,
    );
    await fast;
    expect(seen).toEqual(["draft", "review", "fast"]);
    releaseReview();
    await expect(result).resolves.toMatchObject({ steps: 4, output: "join result" });
    expect(seen).toEqual(["draft", "review", "fast", "join"]);
  });

  it("requires a correct decision and stops within the configured step limit", async () => {
    const execute = vi.fn(async ({ node }) =>
      node.kind === "review" ? "needs revision\nWORKFLOW_DECISION: FAIL" : "draft",
    );
    await expect(executeWorkflow(graph(cycle, 3), execute, vi.fn(), () => false)).rejects.toThrow(
      "3 步运行上限",
    );
    expect(execute).toHaveBeenCalledTimes(3);
    await expect(
      executeWorkflow(
        graph(cycle),
        async () => "no decision",
        vi.fn(),
        () => false,
      ),
    ).rejects.toThrow("未返回有效结论");
    await expect(
      executeWorkflow(
        graph([node("draft", { next: "review" }), { ...review, pass: "", fail: "" }]),
        async () => "WORKFLOW_DECISION: FAIL",
        vi.fn(),
        () => false,
      ),
    ).rejects.toThrow("未通过");
  });

  it("does not start a successor after cancellation even if the current node returns a successful result", async () => {
    let stopped = false;
    const execute = vi.fn(async () => {
      stopped = true;
      return "done";
    });
    await expect(
      executeWorkflow(graph(cycle), execute, vi.fn(), () => stopped),
    ).resolves.toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("settles unselected choice branches before a parallel join", async () => {
    const workflow = graph([
      node("draft", { routes: { next: ["choose", "fast"] } }),
      node("choose", {
        kind: "ask",
        askMode: "choice",
        choices: [
          { id: "preview", label: "预览", next: "preview" },
          { id: "production", label: "生产", next: "production" },
        ],
      }),
      node("fast", { next: "join" }),
      node("preview", { next: "join" }),
      node("production", { next: "join" }),
      node("join", { prompt: "{{previous}}" }),
    ]);
    const execute = vi.fn(async ({ node, prompt }) => (node.id === "join" ? prompt : node.id));
    const decision = vi.fn();
    const run = (choiceIds: string[]) =>
      runWorkflowGraph(
        workflow,
        new Map(),
        "",
        execute,
        decision,
        () => false,
        undefined,
        async () => ({ text: "预览", choiceIds }),
      );
    await expect(run(["preview"])).resolves.toMatchObject({
      steps: 5,
      output: expect.stringContaining("preview"),
    });
    expect(decision.mock.calls[0][4]).toBe("预览");
    expect(execute.mock.calls.map(([visit]) => visit.node.id)).not.toContain("production");
    await expect(run(["preview", "production"])).rejects.toThrow("有效的工作流选项");
    await expect(run(["missing"])).rejects.toThrow("有效的工作流选项");
  });

  it("rejects missing links, unreachable nodes and graphs without a successful exit", () => {
    expect(() => graph([node("draft", { next: "lost" })])).toThrow("不存在");
    expect(() => graph([node("draft"), node("unreachable")])).toThrow("无法到达");
    expect(() => graph([node("draft", { next: "draft" })])).toThrow("完成工作流");
  });

  it("merges shared knowledge with node bindings and rejects a resource outside the current project", () => {
    const workflow = graph([
      node("draft", {
        roleId: "writer",
        agentId: "other",
        skillIds: ["skill"],
        mcpIds: ["mcp"],
        knowledgeIds: ["node"],
      }),
    ]);
    workflow.knowledgeIds = ["shared"];
    const session = { workspaceId: "project", agentId: "default" } as Session;
    const role = { id: "writer", agentId: "default" };
    const state = {
      workspaces: [{ id: "project", path: "/project" }],
      libraryRoot: "/library",
      agents: [{ id: "other" }],
      detections: [{ id: "other", installed: true }],
      roles: [role],
      resources: [
        { id: "skill", path: "/project/skill", kind: "skill" },
        { id: "mcp", path: "/project/mcp", kind: "mcp" },
        { id: "node", path: "/project/k", kind: "knowledge" },
        { id: "shared", path: "/library/k", kind: "knowledge" },
      ],
    } as Hub;
    expect(bindWorkflow(workflow, state, session).get("draft")).toEqual({
      agentId: "other",
      role,
      resourceIds: ["skill", "mcp", "shared", "node"],
    });
    expect(() => bindWorkflow(workflow, state, { ...session, workspaceId: "another" })).toThrow(
      "Skill",
    );
  });

  it("binds Windows resources from all mounts, the project home and the global library", () => {
    const state = {
      activeWorkspace: "other",
      workspaces: [
        {
          id: "project",
          name: "Project",
          path: "D:\\web",
          homePath: "D:\\data\\projects\\p",
          roots: [
            { id: "web", name: "Web", path: "D:\\web\\" },
            { id: "api", name: "API", path: "E:/api" },
          ],
        },
        { id: "other", name: "Other", path: "D:\\other", homePath: "D:\\data\\projects\\other" },
      ],
      libraryRoot: "D:\\data\\",
      agents: [{ id: "codex" }],
      detections: [{ id: "codex", installed: true }],
      roles: [],
      resources: [
        { id: "skill", kind: "skill", path: "d:\\WEB\\skills\\example.md" },
        { id: "mcp", kind: "mcp", path: "\\\\?\\E:\\api\\.mcp.json" },
        { id: "local", kind: "knowledge", path: "D:\\data\\projects\\p\\knowledge\\doc.md" },
        { id: "shared", kind: "knowledge", path: "D:\\data\\knowledge\\common.md" },
        { id: "other", kind: "knowledge", path: "D:\\data\\projects\\other\\knowledge\\doc.md" },
        { id: "neighbor", kind: "knowledge", path: "E:/api-old/knowledge/doc.md" },
      ],
    } as Hub;
    const session = { workspaceId: "project", agentId: "codex" };
    const workflow = graph([
      node("draft", { skillIds: ["skill"], mcpIds: ["mcp"], knowledgeIds: ["local", "shared"] }),
    ]);
    expect(bindWorkflow(workflow, state, session).get("draft")?.resourceIds).toEqual([
      "skill",
      "mcp",
      "local",
      "shared",
    ]);
    expect(workflowResources(state, session).map((r) => r.id)).toEqual([
      "skill",
      "mcp",
      "local",
      "shared",
    ]);
    expect(workflowResources(state).map((r) => r.id)).toEqual(["shared", "other"]);
    expect(workflowResources(state, { workspaceId: "" }).map((r) => r.id)).toEqual(["shared"]);
  });

  it("keeps a node model tied to its execution Agent when a role changes", () => {
    const model = { agentId: "codex", id: "fixture-model" };
    const workflow = graph([node("draft", { kind: "role", roleId: "writer", model })]);
    expect(workflow.nodes[0].model).toEqual(model);
    const session = { agentId: "other", providerInstanceId: "session-account" } as Session;
    const state = {
      workspaces: [],
      resources: [],
      agents: [{ id: "codex" }, { id: "other" }],
      detections: [
        { id: "codex", installed: true },
        { id: "other", installed: true },
      ],
      roles: [{ id: "writer", agentId: "codex", providerInstanceId: "role-account" }],
    } as Hub;
    expect(bindWorkflow(workflow, state, session).get("draft")).toMatchObject({
      agentId: "codex",
      providerInstanceId: "role-account",
    });
    state.roles[0].agentId = "other";
    expect(() => bindWorkflow(workflow, state, session)).toThrow("模型不属于当前执行 Agent");
    expect(() => graph([node("draft", { agentId: "other", model })])).toThrow("执行模型需要绑定");
    expect(graph([node("draft")]).nodes[0].model).toBeUndefined();
  });
});
