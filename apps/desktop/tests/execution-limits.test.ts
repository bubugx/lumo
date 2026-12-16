import { expect, it } from "vitest";
import {
  executionInstructions,
  executionMessage,
  executionPrompt,
  parseExecutionCommand,
} from "../src/lib/execution";
import type { TaskExecution } from "../src/lib/types";
it("accepts substantial Chinese objectives and keeps the whole command", () => {
  const objective = "需求说明😀".repeat(12000);
  expect(parseExecutionCommand("/goal " + objective)?.objective).toBe(objective);
  expect(parseExecutionCommand("/loop 5m " + objective)?.objective).toBe(objective);
});
it("reports a useful limit instead of silently truncating the objective", () => {
  expect(() => parseExecutionCommand("/goal " + "需".repeat(100001))).toThrow("100000");
});
it.each(["goal", "loop"] as const)(
  "keeps %s control instructions stable on continuation",
  (kind) => {
    const task: TaskExecution = {
      id: "task",
      kind,
      objective: "完整目标\n核实结果 ✅",
      status: "active",
      createdAt: 1,
      elapsedMs: 0,
      iterations: 0,
    };
    const next = { ...task, iterations: 3 };
    const instructions = executionInstructions(task);
    expect(executionInstructions(next)).toBe(instructions);
    expect(instructions).not.toContain(task.objective);
    for (const turn of [task, next]) {
      const prompt = executionPrompt(turn);
      expect(prompt.split(task.objective)).toHaveLength(2);
      expect(prompt).not.toContain(instructions);
      if (kind === "loop") {
        expect(prompt).toContain(`第 ${turn.iterations + 1} 次执行`);
        expect(instructions).toContain("每次只执行一次");
      } else {
        expect(prompt).not.toContain("<lumo-goal>");
        for (const status of ["complete", "blocked", "continue"])
          expect(instructions).toContain(`<lumo-goal>${status}</lumo-goal>`);
      }
    }
  },
);

it("recognizes goal and loop suffixes without treating URL paths as commands", () => {
  expect(parseExecutionCommand("完成开发和测试/goal")).toMatchObject({
    kind: "goal",
    objective: "完成开发和测试",
  });
  expect(parseExecutionCommand("检查状态 /loop 10s")).toMatchObject({
    kind: "loop",
    objective: "检查状态",
    intervalMs: 10000,
  });
  expect(parseExecutionCommand("/goal 完成测试")).toMatchObject({
    kind: "goal",
    objective: "完成测试",
  });
  expect(parseExecutionCommand("查看 https://example.com/goal")).toBeNull();
  expect(parseExecutionCommand("文档路径 /goal/example")).toBeNull();
  expect(executionMessage("/loop 1s 历史无效命令")).toBeNull();
});
