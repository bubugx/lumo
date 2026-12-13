import { expect, it } from "vitest";
import { applySessionTitle, sessionTitleInstructions } from "../src/lib/session-title";
import type { Session } from "../src/lib/types";
const session = {
  id: "s",
  name: "新的任务",
  titleStatus: "pending",
  messages: [],
} as unknown as Session;
it("accepts an Agent summary once and protects manual/scheduled names", () => {
  const titled = applySessionTitle(session, "客户端架构评审");
  expect(titled.name).toBe("客户端架构评审");
  expect(titled.titleStatus).toBe("generated");
  expect(applySessionTitle(titled, "另一个标题")).toBe(titled);
  for (const protectedSession of [
    { ...session, renamed: true },
    { ...session, scheduleId: "schedule" },
  ]) {
    expect(applySessionTitle(protectedSession, "新标题")).toBe(protectedSession);
    expect(sessionTitleInstructions(protectedSession)).toBe("");
  }
  for (const invalid of ["", "<script>标题</script>", "多行\n标题", "字".repeat(49)])
    expect(applySessionTitle(session, invalid)).toBe(session);
});
it("asks only the coordinator to summarize the whole task without an extra run", () => {
  expect(sessionTitleInstructions(session)).toContain("不照抄首句");
  expect(sessionTitleInstructions(session)).toContain("严格限定输出格式");
  const team = { ...session, teamRun: { coordinatorId: "lead" } } as Session;
  expect(sessionTitleInstructions(team, "worker")).toBe("");
  expect(sessionTitleInstructions(team, "lead")).toContain("<lumo-title>");
});
