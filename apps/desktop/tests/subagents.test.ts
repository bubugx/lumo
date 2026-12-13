import { describe, expect, it, vi } from "vitest";
import { expandedSubagent, sessionSubagents } from "../src/lib/subagents";
import type { Message, ToolBlock } from "../src/lib/types";

const tool = (id: string, data: Record<string, unknown>): ToolBlock => ({
  id,
  type: "tool",
  text: JSON.stringify(data),
  status: String(data.status || ""),
});
const message = (blocks: ToolBlock[], fields: Partial<Message> = {}): Message => ({
  id: "parent",
  role: "assistant",
  name: "Codex",
  time: 1,
  status: "thinking",
  runId: "run",
  blocks,
  ...fields,
});
const collab = (id: string, toolName: string, data: Record<string, unknown> = {}) =>
  tool(id, {
    type: "collabAgentToolCall",
    tool: toolName,
    status: "completed",
    senderThreadId: "parent-thread",
    receiverThreadIds: ["child-1"],
    ...data,
  });
describe("session subagents", () => {
  it("hides the section for missing sessions, ordinary chats, configured roles and failed spawns without a child", () => {
    expect(sessionSubagents()).toEqual([]);
    expect(
      sessionSubagents({
        messages: [
          message([
            tool("ordinary", { type: "mcpToolCall", tool: "Task" }),
            collab("failed", "spawnAgent", { status: "failed", receiverThreadIds: [] }),
            collab("list", "listAgents", { receiverThreadIds: [], agentsStates: {} }),
          ]),
        ],
      }),
    ).toEqual([]);
    expect(
      sessionSubagents({ messages: [message([collab("fake", "spawnAgent")], { role: "user" })] }),
    ).toEqual([]);
  });
  it("counts unique native children across dispatch, wait, followup and multiple parent turns", () => {
    const agents = sessionSubagents({
      messages: [
        message([
          collab("spawn", "spawnAgent", {
            prompt: "检查生命周期",
            model: "gpt-test",
            reasoningEffort: "high",
          }),
        ]),
        message(
          [
            collab("wait", "wait", {
              receiverThreadIds: ["child-1", "child-2"],
              agentsStates: {
                "child-1": { status: "completed", message: "检查完成" },
                "child-2": { status: "errored", message: "依赖不可用" },
              },
            }),
            collab("followup", "followupTask", {
              prompt: "重新检查恢复逻辑",
              agentsStates: { "child-1": { status: "running", message: null } },
            }),
          ],
          { id: "second" },
        ),
      ],
    });
    expect(agents).toHaveLength(2);
    expect(agents[0]).toMatchObject({
      state: "running",
      task: "重新检查恢复逻辑",
      result: "",
      model: "gpt-test",
      reasoningEffort: "high",
    });
    expect(agents[1]).toMatchObject({ state: "error", result: "依赖不可用" });
  });
  it("does not confuse completed spawn/wait calls or an ended parent with a completed child", () => {
    const blocks = [collab("spawn", "spawnAgent"), collab("wait", "wait")];
    expect(sessionSubagents({ messages: [message(blocks)] })[0].state).toBe("running");
    for (const status of ["completed", "cancelled", "error"] as const)
      expect(sessionSubagents({ messages: [message(blocks, { status })] })[0].state).toBe(
        "unknown",
      );
    expect(
      sessionSubagents({
        messages: [
          message(blocks, { status: "completed", segmentClosed: true }),
          message([], { id: "continuation" }),
        ],
      })[0].state,
    ).toBe("running");
  });
  it("preserves explicit interruptions, closure, errors and unknown child IDs without including the parent", () => {
    const agents = sessionSubagents({
      messages: [
        message([
          collab("states", "wait", {
            receiverThreadIds: ["parent-thread", "interrupted", "closed", "error", "missing"],
            agentsStates: {
              interrupted: { status: "interrupted" },
              closed: { status: "shutdown" },
              error: { status: "errored" },
              missing: { status: "notFound" },
            },
          }),
        ]),
      ],
    });
    expect(agents.map((a) => a.state)).toEqual(["interrupted", "closed", "error", "unknown"]);
  });
  it("merges new Codex subAgentActivity records with the same native child", () => {
    const agents = sessionSubagents({
      messages: [
        message([
          collab("spawn", "spawnAgent", { prompt: "审查日志" }),
          tool("activity", {
            type: "subAgentActivity",
            agentThreadId: "child-1",
            agentPath: "/root/log",
            kind: "completed",
          }),
        ]),
      ],
    });
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ name: "log", task: "审查日志", state: "completed" });
  });
  it("handles Claude delegated Task results and does not claim a background dispatch has finished", () => {
    const agents = sessionSubagents({
      messages: [
        message([
          tool("task", {
            type: "tool_use",
            name: "Task",
            status: "completed",
            input: { description: "检查布局", prompt: "检查窄窗口" },
            output: [{ type: "text", text: "已通过" }],
          }),
          tool("background", {
            type: "tool_use",
            name: "Agent",
            status: "completed",
            input: { prompt: "后台任务", run_in_background: true },
          }),
        ]),
      ],
    });
    expect(agents[0]).toMatchObject({ name: "检查布局", state: "completed", result: "已通过" });
    expect(agents[1].state).toBe("unknown");
  });
  it("loads full archived task/result text while retaining the selected identity", () => {
    const full = collab("spawn", "spawnAgent", {
      prompt: "完整任务".repeat(500),
      agentsStates: { "child-1": { status: "completed", message: "完整结果".repeat(500) } },
    });
    const preview = { ...collab("spawn", "spawnAgent", { prompt: "摘要" }), textSource: "hash" };
    const agent = sessionSubagents({ messages: [message([preview])] })[0];
    expect(expandedSubagent(agent, [full])).toMatchObject({
      id: agent.id,
      task: "完整任务".repeat(500),
      result: "完整结果".repeat(500),
    });
  });
  it("recognizes ACP and Zcode delegated task records, preserving partial updates and errors", () => {
    for (const format of ["acp", "zcode"]) {
      const input = { subagent_type: "explore", description: "检查恢复", prompt: "检查恢复行为" };
      const agents = sessionSubagents({
        messages: [
          message([
            tool(
              "task",
              format === "acp"
                ? {
                    sessionUpdate: "tool_call_update",
                    title: "task",
                    rawInput: input,
                    rawOutput: [{ type: "content", content: { type: "text", text: "依赖错误" } }],
                    status: "failed",
                  }
                : {
                    name: "Task",
                    input,
                    result: { content: [{ type: "text", text: "依赖错误" }] },
                    status: "failed",
                  },
            ),
            tool("ordinary", { title: "Task", input: { prompt: "普通任务管理工具" } }),
          ]),
        ],
      });
      expect(agents).toHaveLength(1);
      expect(agents[0]).toMatchObject({
        name: "检查恢复",
        task: "检查恢复行为",
        state: "error",
        result: "依赖错误",
      });
    }
  });
  it("counts Claude resume calls as the same child using the native result agent ID", () => {
    const input = { prompt: "初次任务", description: "恢复检查" };
    const agents = sessionSubagents({
      messages: [
        message(
          [
            tool("spawn", {
              type: "tool_use",
              name: "Agent",
              status: "completed",
              input,
              result: { agentId: "claude-child" },
              output: "初次结果",
            }),
          ],
          { status: "completed" },
        ),
        message(
          [
            tool("resume", {
              type: "tool_use",
              name: "Agent",
              status: "completed",
              input: { ...input, resume: "claude-child", prompt: "继续检查" },
              output: "最终结果",
            }),
          ],
          { id: "next", runId: "next-run", status: "completed" },
        ),
      ],
    });
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ task: "继续检查", result: "最终结果", state: "completed" });
    expect(expandedSubagent(agents[0], agents[0].records).result).toBe("最终结果");
  });
  it("skips unrelated large tool output and tolerates malformed records", () => {
    const blocks = [
      tool("command", { type: "commandExecution", aggregatedOutput: "x".repeat(2_000_000) }),
      { ...tool("bad", {}), text: '{"type":"collabAgentToolCall"' },
    ];
    const parse = vi.spyOn(JSON, "parse");
    try {
      expect(sessionSubagents({ messages: [message(blocks)] })).toEqual([]);
      expect(parse).toHaveBeenCalledTimes(1);
    } finally {
      parse.mockRestore();
    }
  });
});
