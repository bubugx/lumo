import { expect, it } from "vitest";
import { parseExecutionCommand } from "../src/lib/execution";
it("accepts substantial Chinese objectives and keeps the whole command", () => {
  const objective = "需求说明😀".repeat(12000);
  expect(parseExecutionCommand("/goal " + objective)?.objective).toBe(objective);
  expect(parseExecutionCommand("/loop 5m " + objective)?.objective).toBe(objective);
});
it("reports a useful limit instead of silently truncating the objective", () => {
  expect(() => parseExecutionCommand("/goal " + "需".repeat(100001))).toThrow("100000");
});
