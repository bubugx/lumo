import { expect, it } from "vitest";
import { teamObjectiveContext } from "../src/lib/team-context";
import type { Session } from "../src/lib/types";
it("keeps the full objective but does not copy completed team output into each role template", () => {
  const original = "原始完整目标：" + "需求".repeat(12000) + " END";
  const s = {
    teamRun: { userMessageId: "objective" },
    messages: [
      { id: "before", role: "user", blocks: [{ type: "text", text: "背景".repeat(40000) }] },
      { id: "objective", role: "user", blocks: [{ type: "text", text: original }] },
      {
        id: "work",
        role: "assistant",
        blocks: [{ type: "text", text: "HUGE_REPEATED_TOOL_TRANSCRIPT".repeat(5000) }],
      },
    ],
  } as Session;
  const result = teamObjectiveContext(s);
  expect(result).toContain(original);
  expect(result).not.toContain("HUGE_REPEATED_TOOL_TRANSCRIPT");
  expect(result.length).toBeLessThan(original.length + 12500);
});

it("preserves earlier public decisions for follow-up tasks without hidden reasoning or tool logs", () => {
  const s = {
    teamRun: { userMessageId: "followup" },
    messages: [
      {
        id: "plan",
        role: "assistant",
        blocks: [
          {
            type: "text",
            text: '已确认采用跨平台方案，先实现 Windows 和 macOS。 <lumo-team>{"state":"complete"}</lumo-team>',
          },
          { type: "thought", text: "PRIVATE_REASONING" },
          { type: "tool", text: "LARGE_TOOL_LOG" },
        ],
      },
      { id: "followup", role: "user", blocks: [{ type: "text", text: "按刚才的方案继续开发" }] },
    ],
  } as Session;
  const result = teamObjectiveContext(s);
  expect(result).toContain("采用跨平台方案");
  expect(result).toContain("按刚才的方案继续开发");
  expect(result).not.toContain("PRIVATE_REASONING");
  expect(result).not.toContain("LARGE_TOOL_LOG");
  expect(result).not.toContain("<lumo-team>");
});

it("prioritizes dependency handoffs and latest complete guidance without unrelated tool history", async () => {
  const { teamTaskContext } = await import("../src/lib/team-context");
  const s = {
    teamRun: { id: "g", userMessageId: "objective" },
    messages: [
      { id: "objective", role: "user", blocks: [{ type: "text", text: "完整目标" }] },
      ...Array.from({ length: 100 }, (_, i) => ({
        id: "noise-" + i,
        role: "assistant",
        name: "其他成员",
        time: i,
        teamRunId: "g",
        teamTaskId: "other",
        roleId: "other",
        blocks: [
          { type: "text", text: "UNRELATED".repeat(2000) },
          { type: "tool", text: "PRIVATE_LOG" },
        ],
      })),
      {
        id: "dependency",
        role: "assistant",
        name: "设计师",
        time: 101,
        teamRunId: "g",
        teamTaskId: "design",
        roleId: "designer",
        blocks: [{ type: "text", text: "已确认 API 契约：A → B" }],
      },
      {
        id: "guide",
        role: "user",
        blocks: [{ type: "text", text: "LATEST_COMPLETE_GUIDANCE".repeat(500) }],
      },
    ],
  } as Session;
  const result = teamTaskContext(s, {
    id: "build",
    roleId: "developer",
    phase: "work",
    dependsOn: ["design"],
  } as any);
  expect(result).toContain("API 契约：A → B");
  expect(result).toContain("LATEST_COMPLETE_GUIDANCE".repeat(500));
  expect(result).not.toContain("UNRELATED");
  expect(result).not.toContain("PRIVATE_LOG");
  expect(result.length).toBeLessThan(40000);
});
