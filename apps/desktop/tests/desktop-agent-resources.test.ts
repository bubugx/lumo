import { beforeEach, expect, it, vi } from "vitest";
import type { AgentEvent, Session } from "../src/lib/types";

const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/lib/bridge", () => ({
  desktop: true,
  uid: () => crypto.randomUUID(),
  chooseDirectory: vi.fn(),
  chooseFile: vi.fn(),
  errorText: (error: unknown) => String(error),
  call: mock.call,
}));
vi.mock("../src/lib/diagnostics", () => ({ diagnostic: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
  emit: vi.fn(async () => {}),
}));
import { handleEvent, useHub } from "../src/lib/store";
const seed = useHub.getState();

beforeEach(() => {
  vi.clearAllMocks();
  useHub.setState({
    ...seed,
    ready: true,
    workspaces: [{ id: "project", name: "Fixture", path: "/fixture" }],
    activeWorkspace: "project",
    activeSession: "session",
  });
  mock.call.mockImplementation(async (command, args) => {
    if (command !== "run_agent") return;
    const event = (kind: AgentEvent["kind"], data: AgentEvent["data"]) =>
      handleEvent({ runId: args.request.runId, sessionId: "session", kind, data });
    queueMicrotask(() => {
      event("text", { id: "reply", text: "Fixture reply" });
      event("done", { status: "completed" });
    });
  });
});

it.each(
  ["hermes", "cline", "kimi", "kimi-code", "pi-roam"]
    .filter((id) => seed.agents.some((agent) => agent.id === id))
    .flatMap((id) => [
      { id, selected: true },
      { id, selected: false },
    ]),
)(
  "passes MCP and skill resources to $id (explicit selection: $selected)",
  async ({ id, selected }) => {
    const session: Session = {
      id: "session",
      name: "Fixture",
      agentId: id,
      workspaceId: "project",
      profileId: "",
      mode: "single",
      roleIds: [],
      nativeIds: {},
      status: "idle",
      messages: [],
      created: 1,
      contextIds: selected ? ["skill"] : [],
    };
    useHub.setState({
      sessions: [session],
      detections: [{ id, installed: true }],
      resources: [
        {
          id: "skill",
          name: "resource-probe",
          kind: "skill",
          path: "/fixture/.lumo/skills/resource-probe/SKILL.md",
          content: "SKILL_DEPENDENCY_INSTRUCTION",
          enabled: !selected,
        },
        {
          id: "mcp",
          name: "resource-probe",
          kind: "mcp",
          path: "/fixture/.lumo/mcp/probe.json",
          content: JSON.stringify({
            mcpServers: { resource_probe: { command: "fixture-only", args: ["--read-only"] } },
          }),
          enabled: true,
        },
      ],
    });
    await useHub.getState().send("Use the resource-probe skill and MCP tool.");
    const request = mock.call.mock.calls.find(([command]) => command === "run_agent")?.[1].request;
    expect(request.agent.id).toBe(id);
    expect(request.mcpServers).toContainEqual({
      name: "resource_probe",
      command: "fixture-only",
      args: ["--read-only"],
    });
    expect(request.instructions).toContain("/fixture/.lumo/skills/resource-probe/SKILL.md");
    if (selected) expect(request.instructions).toContain("SKILL_DEPENDENCY_INSTRUCTION");
    else {
      expect(request.instructions).toContain("可用 Skills");
      expect(request.instructions).not.toContain("SKILL_DEPENDENCY_INSTRUCTION");
    }
  },
);
